import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../src/tools.js';
import { readVoiceAccess, iconCatalog, presetIconKey } from '../src/manual-settings.js';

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
  const state = { row: structuredClone(original), kind: 'manual', writes: [], others: [] };
  const account = {
    getActorUid: async () => '201',
    client: { listHomes: async () => [{ id: target.homeId, uid: 200, roomlist: ['11','12','13'].map(id => ({ id, name: '房间' + id })) }] },
    transport: { async request(path, body, mode) {
      assert.equal(body.home_id, target.homeId);
      assert.equal(body.owner_uid, '200');
      const { row } = state;
      if (path.endsWith('/GetSimpleSceneList')) {
        // 列表接口返回存储本名；展示名（房间前缀）只出现在 GetSceneList。
        const summary = { scene_id: row.scene_id, name: state.name ?? state.baseName ?? row.name };
        const list = { manual_scene_info_list: [], auto_scene_info_list: [{ scene_id: '90', name: '定时关灯' }] };
        list[state.kind + '_scene_info_list'].push(summary);
        // 其他房间的同名场景：列表给本名，定义给展示名。
        for (const other of state.others) list.manual_scene_info_list.push({ scene_id: other.scene_id, name: other.baseName ?? other.name, home_id: target.homeId });
        // 只出现在列表、定义接口读不到的场景（归属未知）。
        for (const other of state.listOnly ?? []) list.manual_scene_info_list.push({ scene_id: other.scene_id, name: other.baseName ?? other.name, home_id: target.homeId });
        if (state.ambiguous) list.auto_scene_info_list.push(summary);
        return list;
      }
      if (path.endsWith('/GetSceneList')) {
        return { data: { scene_info_list: [structuredClone(row), ...state.others.map(o => structuredClone(o))] } };
      }
      assert.ok(path.endsWith('/Edit'));
      assert.deepEqual(mode, { mutation: true });
      state.writes.push(structuredClone(body));
      state.row = structuredClone(body);
      state.baseName = body.name;
      // 云端按所属房间把本名拼成展示名后回存，模拟真实行为。
      const room = ['11','12','13'].map(id => ({ id, name: '房间' + id })).find(r => String(r.id) === String(body.room_id));
      if (room) state.row.name = `${room.name}-${body.name}`;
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

// 房间页场景：GetSceneList 的 name 是「房间名-本名」展示名，GetSimpleSceneList 才是本名。
test('room-page scenes are editable and always submit the stored name, never the display name', async () => {
  const { state, call, get, input, update } = fixture();
  // 云端已按所属房间拼好展示名；列表接口仍给本名。
  state.row = { ...structuredClone(original), room_id: '11', name: '房间11-客厅观影' };
  state.baseName = '客厅观影';

  const before = await get();
  assert.equal(before.name, '客厅观影', 'scene.get 返回本名而非展示名');
  assert.ok(before.version, '房间页场景应可编辑');

  // 只改设置：提交体里的 name 必须是本名，否则云端会再叠一层前缀。
  const saved = await update(await input({ enablePush: false }));
  assert.equal(saved.confirmed, true);
  assert.equal(saved.changed, true);
  assert.equal(state.writes[0].name, '客厅观影');
  assert.equal(state.writes[0].room_id, '11');
  assert.equal(state.row.name, '房间11-客厅观影', '云端回存仍是展示名');

  // 改名：按本名去重，回读时展示名换算后应匹配。
  const { name, version } = await get();
  const renamed = await update({ ...target, name, version, newName: '客厅电影' });
  assert.equal(renamed.confirmed, true);
  assert.equal(renamed.name, '客厅电影');
  assert.equal(state.writes[1].name, '客厅电影');
  assert.equal(state.row.name, '房间11-客厅电影');
  assert.equal((await get()).name, '客厅电影');

  // 判重仍按本名：与已有自动化同名应被拒，不会因为前缀放过。
  const current = await get();
  await assert.rejects(update({ ...target, name: current.name, version: current.version, newName: ' 定时关灯 ' }),
    { code: 'DUPLICATE_SCENE' });
  assert.equal(state.writes.length, 2);
});

// 米家允许同一模板在各房间并存同名场景（展示名不同），本地只在同房间内判重。
test('same stored names may coexist in different rooms, but not within one room', async () => {
  const { state, get, update } = fixture();
  state.row = { ...structuredClone(original), room_id: '11', name: '房间11-灯全关' };
  state.baseName = '灯全关';
  // 主卧/次卧已有同名场景（本名相同、归属不同房间）。
  state.others = [
    { ...structuredClone(original), scene_id: '82', room_id: '12', name: '房间12-灯全关', baseName: '灯全关' },
    { ...structuredClone(original), scene_id: '83', room_id: '13', name: '房间13-灯全关', baseName: '灯全关' },
  ];

  // 跨房间同名：允许，提交体仍是本名。
  const { name, version } = await get();
  assert.equal(name, '灯全关');
  const renamed = await update({ ...target, name, version, newName: '灯全关' });
  assert.equal(renamed.confirmed, true);
  assert.equal(renamed.changed, false, '本名未变，无需写入');
  assert.equal(state.writes.length, 0);

  // 改成另一个名字验证写入体用的是本名。
  const second = await get();
  const written = await update({ ...target, name: second.name, version: second.version, newName: '关灯' });
  assert.equal(written.confirmed, true);
  assert.equal(state.writes[0].name, '关灯');
  assert.equal(state.writes[0].room_id, '11');

  // 同房间同名：拒绝。
  state.writes = [];
  state.others = [{ ...structuredClone(original), scene_id: '84', room_id: '11', name: '房间11-灯全关', baseName: '灯全关' }];
  state.row = { ...structuredClone(original), room_id: '11', name: '房间11-关灯' };
  state.baseName = '关灯';
  const again = await get();
  await assert.rejects(update({ ...target, name: again.name, version: again.version, newName: '灯全关' }),
    { code: 'DUPLICATE_SCENE' });
  assert.equal(state.writes.length, 0);

  // 列表里有同名场景但定义接口读不到（归属未知）：按冲突处理，不能因读不到就放过。
  state.others = [];
  state.listOnly = [{ scene_id: '85', baseName: '未知归属' }];
  state.row = { ...structuredClone(original), room_id: '11', name: '房间11-关灯' };
  state.baseName = '关灯';
  const third = await get();
  await assert.rejects(update({ ...target, name: third.name, version: third.version, newName: '未知归属' }),
    { code: 'DUPLICATE_SCENE' });
  assert.equal(state.writes.length, 0);
});

test('scenes whose display name cannot be derived from the room stay protected', async () => {
  const { state, get, update } = fixture();
  // 所属房间已被删除：无法还原展示名，不能确认定义与列表一致，拒绝编辑。
  state.row = { ...structuredClone(original), room_id: '99', name: '房间99-客厅观影' };
  state.baseName = '客厅观影';
  assert.equal((await get()).version, undefined);
  await assert.rejects(update({ ...target, name: '客厅观影', version: 'any', settings: { enablePush: false } }),
    { code: 'SCENE_SETTINGS_CHANGED' });
  assert.equal(state.writes.length, 0);

  // 展示名与「房间名-本名」对不上（云端返回无法解释的名称），同样拒绝。
  state.row = { ...structuredClone(original), room_id: '11', name: '无法解释的名称' };
  state.baseName = '客厅观影';
  assert.equal((await get()).version, undefined);
  await assert.rejects(update({ ...target, name: '客厅观影', version: 'any', settings: { enablePush: false } }),
    { code: 'SCENE_SETTINGS_CHANGED' });
  assert.equal(state.writes.length, 0);
});

// voice_alias.dids 是排除名单：is_allow:false = 禁止该音箱，未出现的音箱即允许。
// 依据实测：主卧-晚安 dids 列了客厅/次卧/未知设备，缺席的正是被授权的主卧音箱。
const withVoice = (voiceAlias) => ({
  ...structuredClone(original),
  scene_trigger: JSON.stringify({ express: 1, triggers: [{ ...trigger, extra_json: JSON.stringify({ voice_alias: voiceAlias }) }] }),
});

test('voice access reports blocked speakers as an exclusion list, not an allow list', () => {
  // 真实形态：主卧-晚安只授权主卧音箱，dids 列出的是被排除的三台。
  const access = readVoiceAccess(withVoice({
    alias: ['主卧晚安'], use_title: 1,
    dids: [
      { is_allow: false, scene_id: '1585998233560862720', uid: '88370977', voice_dev_id: '425549105' },
      { is_allow: false, scene_id: '1585998233560862720', uid: '88370977', voice_dev_id: '114984917' },
      { is_allow: false, scene_id: '1585998233560862720', uid: '88370977', voice_dev_id: '627705153' },
    ],
  }));
  assert.equal(access.configured, true);
  assert.deepEqual(access.aliases, ['主卧晚安']);
  assert.deepEqual(access.blockedVoiceDeviceIds, ['114984917', '425549105', '627705153']);
  assert.equal(access.allowedVoiceDeviceIds, undefined, '没有显式 is_allow:true 时不臆造允许列表');

  // 别名列表为空但结构存在：算已配置（App 里能看到语音入口）。
  assert.deepEqual(readVoiceAccess(withVoice({ alias: [], use_title: 1 })), {
    configured: true, aliases: [], blockedVoiceDeviceIds: [],
  });

  // 显式 is_allow:true 如实保留，不猜测它与排除名单的优先级。
  const explicit = readVoiceAccess(withVoice({ alias: ['x'], use_title: 1, dids: [
    { is_allow: true, voice_dev_id: '111' }, { is_allow: false, voice_dev_id: '222' },
  ] }));
  assert.deepEqual(explicit.allowedVoiceDeviceIds, ['111']);
  assert.deepEqual(explicit.blockedVoiceDeviceIds, ['222']);
});

test('voice access distinguishes never-configured scenes and survives malformed data', () => {
  // extra_json 为 null：从没配过语音，App 里找不到语音入口。
  const never = structuredClone(original);
  never.scene_trigger = JSON.stringify({ express: 1, triggers: [{ ...trigger, extra_json: null }] });
  assert.deepEqual(readVoiceAccess(never), { configured: false, aliases: [], blockedVoiceDeviceIds: [] });

  // 非手动触发（自动化）没有语音入口概念。
  const auto = structuredClone(original);
  auto.scene_trigger = JSON.stringify({ express: 1, triggers: [{ src: 'timer', key: 'timer.crontab', extra_json: null }] });
  assert.equal(readVoiceAccess(auto), null);

  // dids 不是数组：无法判断范围，返回 null 而不是谎报“无限制”。
  assert.equal(readVoiceAccess(withVoice({ alias: ['x'], dids: 'oops' })), null);
  assert.equal(readVoiceAccess(withVoice({ alias: [1, 2] })), null);
});

test('scene.get exposes voiceAccess without polluting the writable settings', async () => {
  const { state, get, update } = fixture();
  state.row = withVoice({ alias: ['主卧晚安'], use_title: 1,
    dids: [{ is_allow: false, voice_dev_id: '425549105' }] });
  const scene = await get();
  assert.deepEqual(scene.voiceAccess, { configured: true, aliases: ['主卧晚安'], blockedVoiceDeviceIds: ['425549105'] });
  // settings 必须保持可原样回传：schema 禁止额外字段，混入只读字段会让 scene.update 报参数错误。
  assert.deepEqual(Object.keys(scene.settings).sort(), ['aliases', 'display', 'enablePush', 'iconKey']);
  const saved = await update({ ...target, name: scene.name, version: scene.version, settings: { aliases: ['主卧晚安'] } });
  assert.equal(saved.confirmed, true);
});

// 自动化没有 settings，图标只能来自 icon_url；且只认米家预设地址，非预设地址不外泄。
test('scene.get reports preset icons and never leaks custom icon URLs', async () => {
  const { state, get } = fixture();
  const preset = 'https://cnbj1.fds.api.xiaomi.com/scenetemplate/user_scene/x_video.png';

  // 预设图标：给出 iconKey 与原始地址，供界面直接显示。
  state.row = { ...structuredClone(original), icon_url: preset };
  let scene = await get();
  assert.equal(scene.iconKey, 'video');
  assert.equal(scene.iconUrl, preset);

  // 自定义/私有地址：只报 iconKey 为空，原始地址不出现在返回里。
  state.row = { ...structuredClone(original), icon_url: 'https://private.example/secret-path/custom.png' };
  scene = await get();
  assert.equal(scene.iconKey, undefined);
  assert.equal(scene.iconUrl, undefined);
  assert.doesNotMatch(JSON.stringify(scene), /private\.example|secret-path/);

  // 无图标：两个字段都不出现。
  state.row = { ...structuredClone(original), icon_url: '' };
  scene = await get();
  assert.equal(scene.iconKey, undefined);
  assert.equal(scene.iconUrl, undefined);

  // 自动化同样能拿到图标（自动化没有 settings）。
  state.kind = 'auto';
  state.row = { ...structuredClone(original), icon_url: preset };
  scene = await get();
  assert.equal(scene.kind, 'automation');
  assert.equal(scene.settings, undefined, '自动化没有 settings');
  assert.equal(scene.iconKey, 'video');
});

test('icon catalog maps keys to filenames and rejects unknown URLs', () => {
  const catalog = iconCatalog();
  assert.equal(catalog.video, 'x_video.png');
  assert.equal(catalog.lighton, 'q_lighton.png');
  assert.equal(catalog.default, '', 'default 是空图标');
  // 预设目录是固定的 18 项（17 个图标 + default 空图标）。
  assert.equal(Object.keys(catalog).length, 18);

  assert.equal(presetIconKey('https://cnbj1.fds.api.xiaomi.com/scenetemplate/user_scene/x_video.png'), 'video');
  assert.equal(presetIconKey('https://cnbj1.fds.api.xiaomi.com/scenetemplate/user_scene/j_rice.png'), 'rice');
  // 只认完整地址：同文件名但换了域名不算预设，避免伪造。
  assert.equal(presetIconKey('https://evil.example/scenetemplate/user_scene/x_video.png'), null);
  assert.equal(presetIconKey('x_video.png'), null);
  assert.equal(presetIconKey(''), null);
  assert.equal(presetIconKey(null), null);
  assert.equal(presetIconKey(undefined), null);
});
