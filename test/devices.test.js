import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CloudClient } from '@eyaeya/xgg-core';
import { assertPropertyValue, deviceTools, inventoryTransport } from '../src/devices.js';
import { callTool } from '../src/tools.js';

// A small, synthetic home behind the published SDK. No credentials or network.
const target = { homeId: '1', did: 'example-fan' };
const specType = 'urn:miot-spec-v2:device:fan:example';
const speed = { siid: 2, piid: 1 };
function account() {
  const fan = { did: target.did, name: '示例风扇', model: 'example.fan', spec_type: specType, isOnline: true };
  let value = 3;
  const writes = [];
  const transport = {
    async getSpec(type) {
      assert.equal(type, specType);
      return {
        type, description: 'Fan', services: [{
          iid: 2, type: 'urn:miot-spec-v2:service:fan', description: 'Fan',
          properties: [{
            iid: 1, type: 'urn:miot-spec-v2:property:fan-level', description: 'Speed',
            format: 'uint8', access: ['read', 'write'], 'value-range': [1, 5, 2]
          }],
          actions: [{ iid: 1, type: 'urn:miot-spec-v2:action:start', description: 'Start', in: [1] }]
        }]
      };
    },
    async request(path, body, options) {
      if (options?.mutation) writes.push({ path, body });
      switch (path) {
        case '/v2/homeroom/gethome_merged':
          return { homelist: [{ id: 1, uid: 42, name: '示例家庭', roomlist: [{ id: 2, name: '书房', dids: [fan.did] }] }] };
        case '/home/home_device_list':
          assert.equal(body.home_id, 1);
          return { device_info: [{ ...fan, token: 'discard-this-field' }] };
        case '/miotspec/prop/get':
          assert.equal(body.datasource, 2);
          return [{ ...body.params[0], code: 0, value }];
        case '/miotspec/prop/set':
          value = body.params[0].value;
          return [{ ...body.params[0], code: 0 }];
        case '/miotspec/action':
          return { ...body.params, code: 1 };
        case '/device/rename':
          assert.equal(body.did, fan.did);
          fan.name = body.newName;
          return true;
        default: throw new Error('Unexpected call ' + path);
      }
    }
  };
  return { client: new CloudClient(inventoryTransport(transport)), transport, writes };
}

test('discover, select, read, write, invoke and rename through the public SDK', async () => {
  const ctx = account();
  const homes = await deviceTools['home.list'](ctx, {});
  assert.deepEqual(homes, [{ homeId: '1', name: '示例家庭', rooms: [{ roomId: '2', name: '书房', dids: ['example-fan'] }] }]);
  const [device] = await deviceTools['device.list'](ctx, target);
  assert.deepEqual(device, { ...target, name: '示例风扇', model: 'example.fan', roomId: '2', room: '书房', online: true });
  const spec = await deviceTools['device.spec'](ctx, target);
  assert.deepEqual(spec.device, device);
  assert.equal(spec.properties[0].access.includes('write'), true);
  assert.equal(spec.actions[0].inputs[0].piid, speed.piid);
  const get = () => deviceTools['device.get'](ctx, { ...target, ...speed, source: 'device' });
  assert.equal((await get()).value, 3);
  assert.equal((await deviceTools['device.set'](ctx, { ...target, ...speed, value: 5 })).confirmed, true);
  assert.equal((await get()).value, 5);
  const action = await deviceTools['device.action'](ctx, { ...target, siid: 2, aiid: 1, inputs: [5] });
  assert.equal(action.status, 'accepted');
  assert.equal(action.confirmed, false);
  const renamed = { ...target, name: '桌面风扇' };
  assert.deepEqual(await deviceTools['device.rename'](ctx, renamed), { ...renamed, changed: true, confirmed: true });
  assert.equal((await deviceTools['device.rename'](ctx, renamed)).changed, false);
  assert.deepEqual(ctx.writes.map(write => write.path), ['/miotspec/prop/set', '/miotspec/action', '/device/rename']);
});

test('unsuitable values, inputs and targets fail before sending any mutation', async () => {
  const ctx = account();
  await assert.rejects(deviceTools['device.set'](ctx, { ...target, ...speed, value: 2 }), /step/);
  await assert.rejects(deviceTools['device.action'](ctx, { ...target, siid: 2, aiid: 1 }), /count/);
  await assert.rejects(deviceTools['device.rename'](ctx, { ...target, homeId: '2', name: '改名' }), /not found/);
  assert.deepEqual(ctx.writes, []);
});

test('a lost rename reply is verified without replaying the write', async () => {
  const ctx = account();
  const write = ctx.transport.request.bind(ctx.transport);
  ctx.transport.request = async (...args) => {
    const result = await write(...args);
    if (args[0] === '/device/rename') throw Object.assign(new Error('Lost reply'), { code: 'NOT_CONFIRMED' });
    return result;
  };
  assert.equal((await deviceTools['device.rename'](ctx, { ...target, name: '桌面风扇' })).confirmed, true);
  assert.equal(ctx.writes.length, 1);
});

test('room changes use the owner, verify fresh membership and skip repeated moves', async () => {
  const ctx = account();
  const request = ctx.transport.request;
  const rooms = [{ id: 2, name: '书房', dids: [target.did] }, { id: 3, name: '客厅', dids: [] }];
  const writes = [];
  ctx.transport.request = async (path, body, options) => {
    if (path === '/v2/homeroom/gethome_merged') {
      return { homelist: [{ id: 1, uid: 42, name: '示例家庭', roomlist: rooms }] };
    }
    if (path !== '/homeroom/bind_device_to_room') return request(path, body, options);
    assert.equal(options.mutation, true);
    writes.push(body);
    for (const room of rooms) room.dids = String(room.id) === body.id ? [body.did] : [];
    if (writes.length === 1) throw Object.assign(new Error('Lost reply'), { code: 'NOT_CONFIRMED' });
    return true;
  };
  const move = (fromRoomId, roomId) => callTool('device.move', { ...target, roomId, fromRoomId }, () => ctx);
  await assert.rejects(move('2', '999'), /目标房间/);
  await assert.rejects(move('', '3'), /已变化/);
  rooms[1].dids.push(target.did);
  await assert.rejects(move('2', '3'), /冲突/);
  rooms[1].dids = [];
  assert.equal(writes.length, 0);
  assert.deepEqual(await move('2', '3'), { ...target, previousRoomId: '2', roomId: '3', room: '客厅', confirmed: true, changed: true });
  assert.equal((await move('2', '3')).changed, false);
  assert.equal((await move('3', '')).roomId, '');
  assert.equal((await move('', '2')).room, '书房');
  assert.deepEqual(writes, ['3', '1', '2'].map(id => ({ id, did: target.did, home_owner: 42 })));
});

test('a room write without matching membership is not repeated or reported as confirmed', async () => {
  const ctx = account();
  let writes = 0;
  const request = ctx.transport.request;
  ctx.transport.request = async (path, ...args) => {
    if (path === '/homeroom/bind_device_to_room') { writes++; return true; }
    return request(path, ...args);
  };
  await assert.rejects(deviceTools['device.move'](ctx, { ...target, roomId: '' }), { code: 'NOT_CONFIRMED' });
  assert.equal(writes, 1);
});

test('a lost property receipt is reconciled with live reads, never another write', async () => {
  const ctx = account();
  const request = ctx.transport.request;
  let reads = 0;
  ctx.transport.request = async (path, ...args) => {
    const reply = await request(path, ...args);
    if (path === '/miotspec/prop/set') throw Object.assign(new Error('Lost reply'), { code: 'NOT_CONFIRMED' });
    if (path === '/miotspec/prop/get' && ++reads === 1) reply[0].value = 3;
    return reply;
  };
  const result = await deviceTools['device.set'](ctx, { ...target, ...speed, value: 5 });
  assert.equal(result.readback, 'matched');
  assert.equal(result.value, 5);
  assert.equal(reads, 2);
  assert.equal(ctx.writes.length, 1);
});

test('write-only properties stay unconfirmed and a conflicting live value is reported', async () => {
  const ctx = account();
  const args = { ...target, ...speed, value: 5 };
  const spec = ctx.transport.getSpec;
  ctx.transport.getSpec = async type => {
    const result = await spec(type);
    result.services[0].properties[0].access = ['write'];
    return result;
  };
  let reads = 0;
  ctx.client.getProperty = async () => { reads++; return { confirmed: true, value: 3 }; };
  const accepted = await deviceTools['device.set'](ctx, args);
  assert.equal(accepted.confirmed, false);
  assert.equal(accepted.readback, 'not_readable');
  assert.equal(reads, 0);
  ctx.transport.getSpec = spec;
  ctx.client.clearCache();
  await assert.rejects(deviceTools['device.set'](ctx, args), { code: 'NOT_CONFIRMED', message: /不一致/ });
  assert.equal(reads, 2);
  assert.equal(ctx.writes.length, 2);
});

test('empty device page requires independent household membership evidence', async () => {
  for (const dids of [[], ['example-fan'], undefined]) {
    const transport = inventoryTransport({
      request: async path => path === '/v2/homeroom/gethome_merged'
        ? { homelist: [{ id: '1', uid: 42, name: 'Home', dids, roomlist: [] }] }
        : { device_info: null, has_more: false }
    });
    const result = new CloudClient(transport).listDevices('1');
    if (dids?.length === 0) assert.deepEqual(await result, []);
    else await assert.rejects(result, { code: 'SCHEMA' });
  }
});

test('scene values follow MIoT type, range, enumeration and step', () => {
  const property = { format: 'float', valueRange: [0, 1, 0.1] };
  assertPropertyValue(property, 0.3);
  for (const value of [0.35, '0.3', NaN, 2]) assert.throws(() => assertPropertyValue(property, value));
  assert.throws(() => assertPropertyValue({ format: 'uint8' }, 256));
  assert.throws(() => assertPropertyValue({ format: 'uint8' }, -1));
  assert.throws(() => assertPropertyValue({ format: 'int8' }, -129));
  assert.throws(() => assertPropertyValue({ format: 'bool' }, 1));
  assert.throws(() => assertPropertyValue({ format: 'string', valueList: [{ value: 'auto' }] }, 'other'));
});
