import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/mivibe.js', import.meta.url));

async function unlockTestVault(agent) {
  const result = await agent.callTool({ name: 'account_unlock', arguments: {} });
  const url = result.content[0].text.match(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+/)[0];
  const form = await fetch(url);
  assert.equal(form.headers.get('referrer-policy'), 'same-origin');
  assert.match(await form.text(), /设置凭证加密口令/);
  for (const origin of ['null', 'https://example.invalid']) {
    const rejected = await fetch(url, { method: 'POST', headers: { origin }, body: new URLSearchParams() });
    assert.equal(rejected.status, 403);
  }
  const passphrase = randomUUID();
  const response = await fetch(url, {
    method: 'POST', headers: { origin: new URL(url).origin },
    body: new URLSearchParams({ passphrase, confirmation: passphrase })
  });
  assert.equal(response.status, 200);
  assert.match(await response.text(), /已解锁/);
}

test('a new agent can discover the same tools via CLI and MCP and share its local account directory', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mivibe-agent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = { ...process.env, XDG_CONFIG_HOME: dir };
  async function command(...args) {
    const { stdout } = await run(process.execPath, [cli, ...args], { env });
    return JSON.parse(stdout);
  }

  const config = (await command('mcp-config')).mcpServers.mivibe;
  assert.equal(config.env.XDG_CONFIG_HOME, dir);
  const agent = new Client({ name: 'example-agent', version: '1.0.0' });
  const transport = new StdioClientTransport({ ...config, stderr: 'pipe' });
  const messages = [];
  transport.stderr.on('data', chunk => messages.push(chunk));
  await agent.connect(transport);
  t.after(() => agent.close());
  const tools = (await agent.listTools()).tools;
  assert.deepEqual(tools.map(t => t.name).sort(), (await command('tools')).map(t => t.name.replaceAll('.', '_')).sort());
  assert.deepEqual(tools.find(t => t.name === 'automation_create').inputSchema, (await command('tools', 'automation.create')).inputSchema);
  for (const name of ['device_move', 'scene_preview', 'automation_preview', 'scene_update', 'scene_update_preview']) {
    assert.deepEqual(tools.find(t => t.name === name).inputSchema, (await command('tools', name.replaceAll('_', '.'))).inputSchema);
  }
  const locked = await agent.callTool({ name: 'account_status', arguments: {} });
  assert.equal(JSON.parse(locked.content[0].text).code, 'VAULT_LOCKED');
  await unlockTestVault(agent);
  const status = await agent.callTool({ name: 'account_status', arguments: {} });
  assert.deepEqual(JSON.parse(status.content[0].text), { authenticated: false });
  const storage = await command('encryption');
  assert.equal(storage.mode, 'encrypted');
  assert.equal(storage.unlocked, true);
  const resumed = await agent.callTool({ name: 'account_unlock', arguments: {} });
  assert.deepEqual(JSON.parse(resumed.content[0].text), storage);
  assert.deepEqual(await command('call', 'account.status'), { authenticated: false });
  const invalid = await agent.callTool({ name: 'device_set', arguments: { homeId: '1' } });
  assert.equal(invalid.isError, true);
  assert.match(JSON.parse(invalid.content[0].text).message, /required/);
  assert.deepEqual(await command('lock'), { locked: true });
  const relocked = await agent.callTool({ name: 'account_status', arguments: {} });
  assert.equal(JSON.parse(relocked.content[0].text).code, 'VAULT_LOCKED');
  assert.equal(Buffer.concat(messages).toString(), '');
});

test('MCP allows explicit plain storage and requires the original secret to disable encryption', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mivibe-choice-'));
  const env = { ...process.env, XDG_CONFIG_HOME: dir };
  const agent = new Client({ name: 'storage-test', version: '1.0.0' });
  await agent.connect(new StdioClientTransport({ command: process.execPath, args: [cli, 'mcp'], env }));
  t.after(async () => {
    await agent.close();
    await run(process.execPath, [cli, 'lock'], { env });
    await rm(dir, { recursive: true, force: true });
  });
  const call = async (name, args = {}) => (await agent.callTool({ name, arguments: args })).content[0].text;
  const prompt = async (name, args) => (await call(name, args)).match(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]+/)[0];
  const submit = async (url, data) => fetch(url, {
    method: 'POST', headers: { origin: new URL(url).origin }, body: new URLSearchParams(data)
  });
  const choose = await prompt('account_unlock');
  assert.match(await (await fetch(choose)).text(), /确认以明文保存/);
  assert.equal((await submit(choose, { mode: 'plain' })).status, 200);
  const plain = { mode: 'plain', unlocked: true };
  assert.deepEqual(JSON.parse(await call('account_unlock')), plain);
  assert.deepEqual(JSON.parse((await run(process.execPath, [cli, 'encryption'], { env })).stdout), plain);
  const encrypt = await prompt('account_encryption', { enabled: true });
  const passphrase = randomUUID();
  assert.equal((await submit(encrypt, { mode: 'plain' })).status, 409);
  assert.equal((await submit(encrypt, { passphrase, confirmation: passphrase })).status, 200);
  const disable = await prompt('account_encryption', { enabled: false });
  assert.equal((await submit(disable, { mode: 'plain', passphrase: randomUUID() })).status, 400);
  assert.equal(JSON.parse(await call('account_storage')).mode, 'encrypted');
  assert.equal((await submit(disable, { mode: 'plain', passphrase })).status, 200);
  assert.deepEqual(JSON.parse(await call('account_storage')), plain);
  assert.deepEqual(JSON.parse(await call('account_lock')), { locked: false });
});

test('MCP login start returns an image and a local browser preview link', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mivibe-login-mcp-'));
  const setup = join(dir, 'mock-cloud.mjs');
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(setup, `
globalThis.fetch = async input => {
  const pathname = new URL(input).pathname;
  if (pathname === '/pass/serviceLogin') return Response.json({ code: 1, location: 'https://account.xiaomi.com/test/session' });
  if (pathname === '/longPolling/loginUrl') return Response.json({ code: 0, lp: 'https://account.xiaomi.com/test/poll', qr: 'https://account.xiaomi.com/test/image', loginUrl: 'https://account.xiaomi.com/test/scan' });
  if (pathname === '/test/poll') return new Promise(() => {});
  throw new Error('Unexpected request in test: ' + pathname);
};
`);
  const agent = new Client({ name: 'qr-display-test', version: '1.0.0' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [cli, 'mcp'],
    env: { ...process.env, XDG_CONFIG_HOME: dir, NODE_OPTIONS: `--import=${pathToFileURL(setup).href}` },
    stderr: 'pipe',
  });
  await agent.connect(transport);
  t.after(() => agent.close());
  await unlockTestVault(agent);
  const result = await agent.callTool({ name: 'account_login_start', arguments: {} });
  const textResult = result.content.find(item => item.type === 'text')?.text;
  const imageResult = result.content.find(item => item.type === 'image');
  const previewUrl = textResult.match(/http:\/\/127\.0\.0\.1:\d+\/[a-f0-9]{48}/)?.[0];
  assert.ok(previewUrl);
  assert.equal(imageResult.mimeType, 'image/png');
  assert.equal(Buffer.from(imageResult.data, 'base64').toString('ascii', 1, 4), 'PNG');
  const preview = await fetch(previewUrl);
  assert.equal(preview.status, 200);
  assert.match(await preview.text(), /米家扫码授权/);
  await agent.callTool({ name: 'account_logout', arguments: {} });
});
