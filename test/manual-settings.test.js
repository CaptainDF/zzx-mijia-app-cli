import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../src/tools.js';

const target = { homeId: '100', sceneId: '81' };
const voice = { use_title: 0, alias: ['开始看电影'], private: 'hidden' };
const extra = { voice_alias: JSON.stringify(voice), other: 7 };
const trigger = { src: 'user', key: 'user.click', extra_json: JSON.stringify(extra) };
const original = {
  home_id: target.homeId, scene_id: target.sceneId, name: '客厅观影', scene_version: 3,
  owner_uid: '200', uid: 'private-actor', enable: true, enable_push: true, icon_url: 'private-icon',
  room_id: '0', common_use: true, common_used_roomIds: [12, '11'],
  scene_trigger: JSON.stringify({ express: 1, triggers: [trigger] }),
  scene_action: JSON.stringify({ mode: 1, actions: [{ type: 2, payload_json: { scene_id: '80', delay_time: 4, uid: 'private' } }] }),
  scene_condition: { express: 0, conditions: [] }, scene_else_action: null, timewindow: { time_zone: 'Asia/Shanghai' },
};

function fixture() {
  const state = { row: structuredClone(original), kind: 'manual', writes: [] };
  const account = {
    getActorUid: async () => '201',
    client: { listHomes: async () => [{ id: target.homeId, uid: 200, roomlist: ['11','12','13'].map(id => ({ id })) }] },
    transport: { async request(path, body, mode) {
      assert.equal(body.home_id, target.homeId);
      assert.equal(body.owner_uid, '200');
      const { row } = state;
      if (path.endsWith('/GetSimpleSceneList')) {
        const summary = { scene_id: row.scene_id, name: state.name ?? row.name };
        const list = { manual_scene_info_list: [], auto_scene_info_list: [{ scene_id: '90', name: '定时关灯' }] };
        list[state.kind + '_scene_info_list'].push(summary);
        if (state.ambiguous) list.auto_scene_info_list.push(summary);
        return list;
      }
      if (path.endsWith('/GetSceneList')) return { data: { scene_info_list: [structuredClone(row)] } };
      assert.ok(path.endsWith('/Edit'));
      assert.deepEqual(mode, { mutation: true });
      state.writes.push(structuredClone(body));
      state.row = structuredClone(body);
      state.afterWrite?.(state.row);
      return { data: { scene_id: body.scene_id } };
    } },
  };
  const call = (name, args) => callTool(name, args, () => account);
  const get = () => call('scene.get', target);
  const input = async settings => {
    const { name, version } = await get();
    return { ...target, name, version, settings };
  };
  return { state, call, get, input, update: args => call('scene.update', args) };
}

test('preview and edit independent whole-home and room pages on the original manual scene', async () => {
  const { state, call, get, input, update } = fixture();
  const before = await get();
  assert.deepEqual(before.settings, { display: { wholeHome: true, roomIds: ['11','12'] },
    aliases: voice.alias, enablePush: true, iconKey: null });
  assert.doesNotMatch(JSON.stringify(before), /private|hidden|owner_uid/);
  const args = await input({ display: { wholeHome: false } });
  const preview = await call('scene.update.preview', args);
  assert.deepEqual(preview.before.settings, before.settings);
  assert.deepEqual(preview.settings.display, { wholeHome: false, roomIds: ['11','12'] });
  assert.deepEqual(preview.changes, ['settings.display']);
  assert.equal(state.writes.length, 0);
  const saved = await update(args);
  assert.equal(saved.confirmed, true);
  assert.equal(saved.changed, true);
  assert.notEqual(saved.version, before.version);
  assert.deepEqual(state.writes[0], { ...original, common_use: false, app_version: 19, edit_from: 1, value_format: 1, uid: '201' });
  await assert.rejects(update(args), { code: 'SCENE_SETTINGS_CHANGED' });
  const noop = await update(await input({ display: { roomIds: ['12','11','12'] } }));
  assert.equal(noop.changed, false);
  assert.equal(state.writes.length, 1);
  state.afterWrite = row => row.common_used_roomIds.reverse();
  assert.equal((await update(await input({ display: { roomIds: ['13','11'] } }))).confirmed, true);
  assert.equal(state.row.common_use, false);
  assert.deepEqual(state.writes[1].common_used_roomIds, ['11','13']);
  await update(await input({ display: { wholeHome: true, roomIds: [] } }));
  assert.deepEqual((await get()).settings.display, { wholeHome: true, roomIds: [] });
});

test('alias edits preserve nested JSON, use_title, custom fields and actions, even after a lost reply', async () => {
  const { state, input, update } = fixture();
  state.afterWrite = () => { throw Object.assign(new Error('lost'), { code: 'NOT_CONFIRMED' }); };
  const args = await input({ aliases: [' 小爱同学，打开影院 ', '打开影院', '看电影'] });
  const saved = await update(args);
  assert.equal(saved.confirmed, true);
  assert.equal(state.writes.length, 1);
  assert.deepEqual(saved.settings.aliases, ['打开影院','看电影']);
  assert.deepEqual(state.row.common_used_roomIds, original.common_used_roomIds);
  assert.equal(state.row.scene_action, original.scene_action);
  const readExtra = () => JSON.parse(JSON.parse(state.row.scene_trigger).triggers[0].extra_json);
  assert.deepEqual(readExtra(), { ...extra, voice_alias: JSON.stringify({ ...voice, alias: saved.settings.aliases }) });
  const cleared = await update(await input({ aliases: [] }));
  assert.deepEqual(cleared.settings.aliases, []);
  assert.deepEqual(JSON.parse(readExtra().voice_alias), { ...voice, alias: [] });
});

test('rename, notification and preset icon retain the same ID and reject conflicting names', async () => {
  const { state, input, update } = fixture();
  const args = await input({ iconKey: 'video', enablePush: false });
  await assert.rejects(update({ ...args, newName: ' 定时关灯 ' }), { code: 'DUPLICATE_SCENE' });
  const result = await update({ ...args, newName: ' 客厅电影 ' });
  assert.equal(result.confirmed, true);
  assert.equal(result.name, '客厅电影');
  assert.equal(result.settings.iconKey, 'video');
  assert.equal(state.writes.length, 1);
  assert.equal(state.row.scene_id, target.sceneId);
  assert.equal(state.row.enable_push, false);
  assert.match(state.row.icon_url, /\/x_video\.png$/);
  assert.equal(state.row.scene_trigger, original.scene_trigger);
  assert.equal((await update(await input({ iconKey: 'default' }))).confirmed, true);
  assert.equal(state.row.icon_url, '');
});

test('reject invalid, stale, ambiguous and non-manual targets before Edit', async () => {
  const { state, input, update } = fixture();
  const args = await input({ aliases: ['观影'] });
  for (const settings of [{}, { display: {} }, { display: { roomIds: ['99'] } }, { display: { roomIds: ['0'] } },
    { aliases: ['小爱同学！'] }, { aliases: ['开灯\n关灯'] }, { enablePush: 1 }, { iconKey: 'https://invalid/' }, { actions: [] }]) {
    await assert.rejects(update({ ...args, settings }));
  }
  await assert.rejects(update({ ...args, name: '另一个名称' }));
  await assert.rejects(update({ ...args, sceneId: '0' }));
  state.ambiguous = true;
  await assert.rejects(update(args));
  state.ambiguous = false;
  state.kind = 'auto';
  await assert.rejects(update(args));
  state.kind = 'manual';
  state.name = '名称不一致';
  await assert.rejects(update(args));
  state.name = undefined;
  for (const patch of [{ scene_version: 4 }, { home_id: '101' }, { owner_uid: '201' }, { scene_action: null },
    { scene_trigger: { triggers: [{ src: 'timer' }] } }, { scene_trigger: { triggers: [trigger, trigger] } },
    { scene_trigger: { triggers: [{ ...trigger, extra_json: 'bad JSON' }] } }, { common_used_roomIds: [Number.MAX_VALUE] }]) {
    state.row = { ...original, ...patch };
    await assert.rejects(update(args));
  }
  assert.equal(state.writes.length, 0);
});

test('readback detects dropped settings and unexpected behavior changes, concurrent edits never replay', async () => {
  const { state, input, update } = fixture();
  const args = await input({ display: { roomIds: ['13'] } });
  state.afterWrite = row => {
    row.common_used_roomIds = [];
    row.scene_action = { actions: [] };
    row.enable_push = false;
  };
  const pending = update(args);
  await assert.rejects(update(args), { code: 'SCENE_BUSY' });
  const result = await pending;
  assert.equal(result.confirmed, false);
  assert.equal(result.status, 'accepted');
  assert.equal(result.readback, 'mismatch');
  assert.deepEqual(result.differences, ['settings.display','settings.enablePush','scene_action']);
  assert.equal(state.writes.length, 1);
});

test('a lost receipt without a matching readback stays unconfirmed and never retries the write', async () => {
  const { state, input, update } = fixture();
  state.afterWrite = () => {
    state.row = structuredClone(original);
    throw Object.assign(new Error('lost'), { code: 'NOT_CONFIRMED' });
  };
  await assert.rejects(update(await input({ aliases: [] })), { code: 'NOT_CONFIRMED' });
  assert.equal(state.writes.length, 1);
});
