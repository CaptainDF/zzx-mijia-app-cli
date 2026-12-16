import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneTools } from '../src/scenes.js';

const homeId = '100', ownerUid = '200', sceneId = '7';

function accountWith({ manual = [], automation = [], rows }) {
  const account = {
    client: {
      async listHomes() { return [{ id: homeId, uid: ownerUid, roomlist: [] }]; },
    },
    transport: {
      async request(path) {
        const method = path.split('/').at(-1);
        if (method === 'GetSimpleSceneList') {
          return { data: { manual_scene_info_list: manual, auto_scene_info_list: automation } };
        }
        if (method === 'GetSceneList') return { data: { scene_info_list: rows } };
        throw new Error('unexpected method ' + method);
      },
    },
  };
  return account;
}

test('scene.get keeps room light-group filter_dids on special_command steps', async () => {
  const row = {
    scene_id: sceneId, name: '客厅-就餐', home_id: homeId, enable: true,
    scene_trigger: { express: 0, triggers: [{ id: 0, order: 1, src: 'user', key: 'user.click', name: '', value: '', value_type: 5, extra_json: null, value_json: null, protocol_type: 2, sc_id: 0, from: 0, duration: 0, option_ids: [], data_ver: 0 }] },
    scene_condition: { express: 0, conditions: [] },
    scene_action: { mode: 1, actions: [
      { group_id: 0, id: 0, order: 1, type: 4, name: '关闭', protocol_type: 2, sa_id: 0, from: 4,
        payload_json: { command: 'special_command', delay_time: 0, device_name: '客厅照明（灯光和开关）',
          value: { command_type: 'light-close', filter_dids: [], room_id: 108001393747, sub_command_list: [] } } },
      { group_id: 0, id: 0, order: 2, type: 4, name: '打开', protocol_type: 2, sa_id: 0, from: 4,
        payload_json: { command: 'special_command', delay_time: 1, device_name: '客厅照明（灯光和开关）',
          value: { command_type: 'light-open', filter_dids: ['lumi.158d0007ef0f38.s2', '2001348383.s3'], room_id: 108001393747, sub_command_list: [] } } },
    ] },
    timewindow: { from: '0 0 0 * * * *', to: '0 0 0 * * * *', filter: '', extra: '', time_zone: 'Asia/Shanghai' },
  };
  const account = accountWith({ manual: [{ scene_id: sceneId, name: '客厅-就餐', home_id: homeId }], rows: [row] });
  const scene = await sceneTools['scene.get'](account, { homeId, sceneId });
  const openStep = scene.definition.scene_action.actions[1];
  assert.deepEqual(openStep.payload_json.value.filter_dids, ['lumi.158d0007ef0f38.s2', '2001348383.s3']);
  assert.deepEqual(openStep.payload_json.value.sub_command_list, []);
  assert.equal(openStep.payload_json.value.command_type, 'light-open');
});

test('scene.get tolerates legacy "[(null)]" nested extra values instead of failing', async () => {
  const row = {
    scene_id: sceneId, name: '主卫自动开灯', home_id: homeId, enable: true,
    scene_trigger: JSON.stringify({ express: 0, triggers: [
      { id: 0, order: 1, src: 'device', key: 'prop.2.1078', name: '有人', value: '', value_type: 3, duration: 0,
        protocol_type: 2, sc_id: 1, from: 1, value_operation: 0, option_ids: [], data_ver: 0,
        extra_json: JSON.stringify({ device_name: '小米人在传感器', did: 'blt.3.x', extra: '[(null)]', model: 'xiaomi.sensor_occupy.03' }),
        value_json: 1 },
    ] }),
    scene_condition: { express: 0, conditions: [] },
    scene_action: { mode: 1, actions: [
      { group_id: 0, id: 1, order: 1, type: 0, name: '打开设备', protocol_type: 2, sa_id: 1, from: 1,
        payload_json: JSON.stringify({ command: 'set_properties', delay_time: 0, device_name: '主卫扣板灯', did: '1129836648', value: [{ did: '1129836648', siid: 7, piid: 1, value: true }] }) },
    ] },
    timewindow: { from: '0 0 0 * * * *', to: '0 0 0 * * * *', filter: '', extra: '', time_zone: 'Asia/Shanghai' },
  };
  const account = accountWith({ automation: [{ scene_id: sceneId, name: '主卫自动开灯', home_id: homeId }], rows: [row] });
  const scene = await sceneTools['scene.get'](account, { homeId, sceneId });
  assert.equal(scene.definition.scene_trigger.triggers[0].extra_json.extra, '[(null)]');
  assert.equal(scene.definition.scene_trigger.triggers[0].extra_json.device_name, '小米人在传感器');
  assert.equal(scene.definition.scene_action.actions[0].payload_json.device_name, '主卫扣板灯');
});
