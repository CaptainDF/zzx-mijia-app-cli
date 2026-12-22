import test from 'node:test';
import assert from 'node:assert/strict';
import { callTool } from '../src/tools.js';

const target = { homeId: '100', sceneId: '81' };

// 两个真实形态的动作：一个调用场景，一个标准 set_properties（含云端生成的 id/group_id/sa_id）。
const actionSceneCall = {
  group_id: 6, id: 1, order: 1, type: 2, name: '调用场景', payload: '',
  payload_json: { scene_id: '80', delay_time: 4 }, protocol_type: 2, sa_id: 0, from: 0,
  device_group_id: 0, nested_scene_info: null, std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0,
};
const actionProperty = {
  group_id: 6, id: 1, order: 2, type: 0, name: '关灯', payload: '',
  payload_json: { command: 'set_properties', delay_time: 0, device_name: '吊灯', did: '888902616',
    model: 'tnv.switch.sw3d01', protocol_type: 2, type: 0,
    value: [{ did: '888902616', piid: 1, siid: 2, value: false }] },
  protocol_type: 2, sa_id: 79635, from: 1, device_group_id: 0, nested_scene_info: null,
  std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0,
};
// lumi 厂商指令卡：protocol_type 1 + 原 sa_id，重建会被云端拒绝（-401300020），必须原样保留。
const actionVendor = {
  group_id: 0, id: 4838, order: 3, type: 0, name: '主卧灯带', payload: '',
  payload_json: { command: 'toggle_ctrl_neutral', delay_time: 0, device_name: '主卧灯带',
    did: 'lumi.158d0007eeeb80', model: 'lumi.switch.n3acn3', value: ['channel_1', 'on'] },
  protocol_type: 1, sa_id: 4838, from: 1, device_group_id: 0, nested_scene_info: null,
  std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0,
};

const deviceTrigger = {
  id: 0, order: 1, src: 'device', key: 'prop.2.1078', extra: '', name: '感应有人', value: '',
  value_type: 3, extra_json: { device_name: '厨房人体传感器', did: 'blt.3.1nnjbah7scc00', model: 'linp.sensor_occupy.es2' },
  value_json: { max: 255, min: 1 }, protocol_type: 2, sc_id: 49492, from: 1, value_operation: 0,
  std_sc_id: '', duration: 0, option_ids: [], data_ver: 0, need_fill: 0,
};
// 「低于」类条件：阈值在 max 里，不是 min。
const luxCondition = {
  id: 0, order: 1, src: 'device', key: 'prop.2.1005', extra: '', name: '环境光照度低于', value: '',
  value_type: 3, extra_json: { device_name: '厨房人体传感器', did: 'blt.3.1nnjbah7scc00', model: 'linp.sensor_occupy.es2' },
  value_json: { max: 50, min: 0 }, protocol_type: 2, sc_id: 49492, from: 1, value_operation: 0,
  std_sc_id: '', duration: 0, option_ids: [], data_ver: 0, need_fill: 0,
};

function makeRow(kind) {
  return {
    home_id: target.homeId, scene_id: target.sceneId, name: '规则A', scene_version: 3,
    owner_uid: '200', uid: 'private-actor', enable: true, enable_push: false, icon_url: '',
    room_id: '0', common_use: false, common_used_roomIds: [], type: kind === 'auto' ? 1 : 0,
    scene_trigger: kind === 'auto'
      ? JSON.stringify({ express: 1, triggers: [deviceTrigger] })
      : JSON.stringify({ express: 1, triggers: [{ src: 'user', key: 'user.click', extra_json: { voice_alias: { alias: [], use_title: 1 } } }] }),
    scene_condition: JSON.stringify({ express: 0, conditions: kind === 'auto' ? [luxCondition] : [] }),
    scene_action: JSON.stringify({ mode: 1, actions: [actionSceneCall, actionProperty, actionVendor] }),
    scene_else_action: null,
    timewindow: { from: '0 0 0 * * * *', to: '0 0 0 * * * *', filter: '', extra: '', time_zone: 'Asia/Shanghai' },
  };
}

function fixture(kind = 'manual') {
  const state = { row: makeRow(kind), kind, writes: [] };
  const account = {
    getActorUid: async () => '201',
    client: { listHomes: async () => [{ id: target.homeId, uid: 200, roomlist: [{ id: '11', name: '房间11' }] }] },
    transport: { async request(path, body, mode) {
      if (path.endsWith('/GetSimpleSceneList')) {
        const list = { manual_scene_info_list: [], auto_scene_info_list: [] };
        list[state.kind + '_scene_info_list'].push({ scene_id: state.row.scene_id, name: state.row.name });
        return list;
      }
      if (path.endsWith('/GetSceneList')) return { data: { scene_info_list: [structuredClone(state.row)] } };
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
  const base = async () => {
    const { name, version } = await get();
    return { ...target, name, version };
  };
  return { state, call, get, base };
}

const actions = row => JSON.parse(row.scene_action).actions;

test('scene.update keeps existing steps verbatim and can reorder them', async () => {
  const { state, call, base } = fixture('manual');
  const args = await base();
  assert.ok(args.version, '手动场景应可编辑');

  // 预览：倒序保留三步，不应产生写入。
  const preview = await call('scene.update.preview', { ...args, actions: [{ keep: 2 }, { keep: 1 }, { keep: 0 }] });
  assert.deepEqual(preview.changes, ['actions']);
  assert.equal(state.writes.length, 0);

  const saved = await call('scene.update', { ...args, actions: [{ keep: 2 }, { keep: 1 }, { keep: 0 }] });
  assert.equal(saved.confirmed, true);
  const list = actions(state.writes[0]);
  assert.equal(list.length, 3);
  // 厂商指令卡必须原样保留：protocol_type 1 + 原 sa_id + 原 value。
  assert.equal(list[0].protocol_type, 1);
  assert.equal(list[0].sa_id, 4838);
  assert.deepEqual(list[0].payload_json.value, ['channel_1', 'on']);
  // order 按提交顺序重排，但 id / group_id / sa_id 一律不动。
  assert.deepEqual(list.map(a => a.order), [1, 2, 3]);
  assert.deepEqual(list.map(a => a.sa_id), [4838, 79635, 0]);
});

test('scene.update can change a kept step delay without rebuilding it', async () => {
  const { state, call, base } = fixture('manual');
  const saved = await call('scene.update', { ...(await base()), actions: [{ keep: 0, delaySeconds: 9 }, { keep: 1 }, { keep: 2 }] });
  assert.equal(saved.confirmed, true);
  const list = actions(state.writes[0]);
  assert.equal(list[0].payload_json.delay_time, 9);
  // 改延时不等于重建：厂商卡的 sa_id / protocol_type 仍然原样。
  assert.equal(list[2].sa_id, 4838);
  assert.equal(list[2].protocol_type, 1);
});

test('scene.update reports no change when the kept steps are identical', async () => {
  const { state, call, base } = fixture('manual');
  const result = await call('scene.update', { ...(await base()), actions: [{ keep: 0 }, { keep: 1 }, { keep: 2 }] });
  assert.equal(result.changed, false);
  assert.equal(state.writes.length, 0, '无变更不应提交');
});

test('scene.update rejects out-of-range and duplicate keeps before writing', async () => {
  const { state, call, base } = fixture('manual');
  const args = await base();
  await assert.rejects(call('scene.update', { ...args, actions: [{ keep: 0 }, { keep: 0 }] }), /不能保留两次/);
  await assert.rejects(call('scene.update', { ...args, actions: [{ keep: 0 }, { keep: 9 }] }), /序号 9 不存在/);
  assert.equal(state.writes.length, 0);
});

test('scene.update refuses automations so trigger semantics are never edited by the wrong tool', async () => {
  const { call, base } = fixture('auto');
  await assert.rejects(call('scene.update', { ...(await base()), settings: { enablePush: false } }), { code: 'INVALID' });
});

test('automation.update keeps triggers and conditions verbatim', async () => {
  const { state, call, base } = fixture('auto');
  const args = await base();
  assert.ok(args.version, '自动化也应拿到版本保护');

  const saved = await call('automation.update', { ...args, trigger: [{ keep: 0 }], conditions: [{ keep: 0 }] });
  assert.equal(saved.changed, false, '原样保留不应算变更');
  assert.equal(state.writes.length, 0);

  // 只改条件持续时间：触发必须原样保留。
  const changed = await call('automation.update', { ...args, trigger: [{ keep: 0 }], conditions: [{ keep: 0, durationSeconds: 30 }] });
  assert.equal(changed.confirmed, true);
  const written = JSON.parse(state.writes[0].scene_condition).conditions[0];
  assert.equal(written.duration, 30);
  // 条件阈值不能被改动：「低于」类的阈值在 max 里。
  assert.deepEqual(written.value_json, { max: 50, min: 0 });
  const trigger = JSON.parse(state.writes[0].scene_trigger).triggers[0];
  assert.equal(trigger.sc_id, 49492);
  assert.deepEqual(trigger.value_json, { max: 255, min: 1 });
});

test('automation.update replaces actions while keeping the vendor card intact', async () => {
  const { state, call, base } = fixture('auto');
  const saved = await call('automation.update', { ...(await base()), actions: [{ keep: 2 }, { keep: 0 }] });
  assert.equal(saved.confirmed, true);
  const list = actions(state.writes[0]);
  assert.deepEqual(list.map(a => a.order), [1, 2]);
  assert.equal(list[0].sa_id, 4838);
  assert.equal(list[0].protocol_type, 1);
});

test('automation.update leaves untouched sections alone', async () => {
  const { state, call, base } = fixture('auto');
  // 只提交动作，触发/条件/时段都不传。
  await call('automation.update', { ...(await base()), actions: [{ keep: 0 }, { keep: 2 }, { keep: 1 }] });
  const written = state.writes[0];
  assert.deepEqual(JSON.parse(written.scene_trigger).triggers, [deviceTrigger]);
  assert.deepEqual(JSON.parse(written.scene_condition).conditions, [luxCondition]);
  assert.equal(written.timewindow.from, '0 0 0 * * * *');
});

test('automation.update rejects a stale version and never writes', async () => {
  const { state, call, base } = fixture('auto');
  const args = await base();
  await assert.rejects(call('automation.update', { ...args, version: 'stale', actions: [{ keep: 0 }] }),
    { code: 'SCENE_SETTINGS_CHANGED' });
  assert.equal(state.writes.length, 0);
});

test('automation.update refuses manual scenes', async () => {
  const { call, base } = fixture('manual');
  await assert.rejects(call('automation.update', { ...(await base()), actions: [{ keep: 0 }] }), /只能编辑自动化/);
});

test('scene.update can change a kept property action value in place', async () => {
  const { state, call, base } = fixture('manual');
  // actionProperty 是标准 set_properties（value 为单元素数组），可原地改取值。
  const saved = await call('scene.update', { ...(await base()), actions: [{ keep: 0 }, { keep: 1, value: true }, { keep: 2 }] });
  assert.equal(saved.confirmed, true);
  const list = actions(state.writes[0]);
  // 第 2 步（index 1）的取值由 false 改为 true，其余结构不动。
  assert.equal(list[1].payload_json.value[0].value, true);
  assert.equal(list[1].payload_json.value[0].siid, 2);
  assert.equal(list[1].payload_json.value[0].piid, 1);
  assert.equal(list[1].sa_id, 79635, 'sa_id 不应变化');
});

test('scene.update refuses to change the value of a vendor card', async () => {
  const { state, call, base } = fixture('manual');
  await assert.rejects(
    call('scene.update', { ...(await base()), actions: [{ keep: 0 }, { keep: 1 }, { keep: 2, value: true }] }),
    /厂商指令卡请删除后重新添加/);
  assert.equal(state.writes.length, 0);
});

test('scene.update can change the delay of any kept step', async () => {
  const { state, call, base } = fixture('manual');
  await call('scene.update', { ...(await base()), actions: [{ keep: 0, delaySeconds: 3 }, { keep: 1 }, { keep: 2, delaySeconds: 7 }] });
  const list = actions(state.writes[0]);
  assert.equal(list[0].payload_json.delay_time, 3);
  assert.equal(list[2].payload_json.delay_time, 7);
  // 厂商卡改延时不影响其指令内容。
  assert.deepEqual(list[2].payload_json.value, ['channel_1', 'on']);
});
