import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneTools } from '../src/scenes.js';
import { compareWith } from '../src/scene-review.js';

const homeId = '100', ownerUid = '200', actorUid = '201', did = 'demo-switch', model = 'example.switch.v1';
const device = { did, model, spec_type: 'urn', home_id: homeId, name: '示例开关' };
const property = { siid: 2, piid: 1, format: 'bool', name: 'on', access: ['read', 'write'] };
const card = { name: '打开', sa_id: 1, protocol_type: 2, type: 0,
  payload: { command: 'set_properties', value: [{ siid: 2, piid: 1, value: true }] } };

// 米家 App 手动建的标准形态：生成字段与工具 scene.create 不同
// （sc_id 0、express 0、action mode 0、group_id 1、sa_id 0、无 timewindow）。
function appScene(overrides = {}) {
  return {
    scene_id: '900', home_id: homeId, name: '回家', enable: true,
    scene_trigger: { express: 0, triggers: [{ id: 0, order: 1, src: 'user', key: 'user.click', extra: '', name: '',
      value: '', value_type: 5, extra_json: { voice_alias: { alias: [], use_title: 1 } }, value_json: null,
      protocol_type: 2, sc_id: 0, from: 0, value_operation: 0, std_sc_id: '', duration: 0, option_ids: [], data_ver: 0 }] },
    scene_condition: { express: 0, conditions: [] },
    scene_action: { mode: 0, actions: [{ group_id: 1, id: 1, order: 1, type: 0, name: '打开', payload: '',
      payload_json: { command: 'set_properties', delay_time: 0, device_name: '示例开关', did, model,
        value: [{ did, siid: 2, piid: 1, value: true }] },
      protocol_type: 2, sa_id: 0, from: 1, device_group_id: 0, option_ids: [], data_ver: 0 }] },
    ...overrides,
  };
}

function fixture(rows) {
  let edits = 0;
  const account = {
    client: {
      async listHomes() { return [{ id: homeId, uid: ownerUid, roomlist: [] }]; },
      async deviceSpec(query) {
        assert.deepEqual(query, { homeId, did });
        return { device, properties: [property], actions: [] };
      },
    },
    transport: {
      async request(path, body) {
        const method = path.split('/').at(-1);
        if (method === 'GetSimpleSceneList') {
          const lists = { manual_scene_info_list: [], auto_scene_info_list: [] };
          rows.forEach(row => {
            const list = row.scene_trigger.triggers[0].src === 'user' ? 'manual_scene_info_list' : 'auto_scene_info_list';
            lists[list].push({ scene_id: row.scene_id, name: row.name, home_id: homeId });
          });
          return { data: lists };
        }
        if (method === 'GetSceneList') {
          return { data: { scene_info_list: rows.map(row => ({
            ...row,
            scene_trigger: JSON.stringify(row.scene_trigger),
            scene_condition: JSON.stringify(row.scene_condition),
            scene_action: JSON.stringify(row.scene_action),
            ...(row.timewindow ? { timewindow: JSON.stringify(row.timewindow) } : {}),
          })) } };
        }
        if (method === 'GetSceneTCAConfigV3') {
          return { TCA_list: { model_TCA_list: [{ model, dids: [did], value: { action_list: [card] } }] } };
        }
        edits++;
        throw new Error('preview must not edit');
      },
    },
    getActorUid: async () => actorUid,
  };
  return { account, edits: () => edits };
}

async function preview(account, name, action) {
  const { actions: [actionCard] } = await sceneTools['scene.cards'](account, { homeId, did });
  return sceneTools['scene.preview'](account, {
    homeId, name, actions: [action ?? { did, cardId: actionCard.cardId }],
  });
}

test('duplicate detection matches an App-created manual scene despite generated IDs, mode, group and missing timewindow', async () => {
  const { account, edits } = fixture([appScene()]);
  const result = await preview(account, '新回家');
  assert.equal(result.canCreate, false);
  assert.deepEqual(result.duplicates, [{ sceneId: '900', name: '回家', kind: 'manual', reason: 'behavior' }]);
  assert.equal(edits(), 0);
});

test('duplicate detection treats all-day windows with stray spaces as the same as a missing timewindow', async () => {
  const allDay = (from, to) => ({ from, to, filter: '', extra: '', time_zone: 'Asia/Shanghai' });
  const { account } = fixture([appScene({ timewindow: allDay('0 0 0 * * * * ', '0 0 0 * * * * ') })]);
  const result = await preview(account, '带时段');
  assert.equal(result.canCreate, false);
  assert.equal(result.duplicates[0].reason, 'behavior');
});

test('duplicate detection still separates scenes with different active windows or actions', async () => {
  const night = { from: '0 0 0 * * * *', to: '0 0 0 * * * *', filter: '', extra: 'night', time_zone: 'Asia/Shanghai' };
  const { account: nightAccount } = fixture([appScene({ name: '夜间回家', timewindow: night })]);
  const nightResult = await preview(nightAccount, '全天回家');
  assert.deepEqual(nightResult.duplicates, []);

  const { account: otherAccount } = fixture([appScene({ name: '回家关灯', scene_action: {
    mode: 1, actions: [{ ...appScene().scene_action.actions[0], group_id: 0,
      payload_json: { command: 'set_properties', delay_time: 1, device_name: '示例开关', did, model,
        value: [{ did, siid: 2, piid: 1, value: true }] } }],
  } })]);
  const delayed = await preview(otherAccount, '延时回家');
  assert.deepEqual(delayed.duplicates, []);
});

test('legacy light-group step without filter fields equals the generated one regardless of exclude order', () => {
  const row = value => ({
    scene_trigger: JSON.stringify({ express: 0, triggers: [{ src: 'user', key: 'user.click', sc_id: 0,
      value_json: null, value_type: 5, protocol_type: 2, extra_json: null }] }),
    scene_condition: null,
    scene_action: { mode: 0, actions: [{ order: 1, type: 4, protocol_type: 2, sa_id: 0, group_id: 1,
      payload_json: { command: 'special_command', delay_time: 0,
        value } }] },
  });
  const planned = row({ command_type: 'light-open', room_id: 108001393747,
    filter_dids: ['b.s2', 'a.s2'], sub_command_list: [] });
  const legacy = row({ command_type: 'light-open', room_id: '108001393747', filter_dids: ['a.s2', 'b.s2'] });
  assert.deepEqual(compareWith(planned)(legacy), []);
  const missing = row({ command_type: 'light-close', room_id: 108001393747 });
  assert.notDeepEqual(compareWith(planned)(missing), []);
});
