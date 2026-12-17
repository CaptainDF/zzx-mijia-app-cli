import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneTools } from '../src/scenes.js';

const homeId = '100', ownerUid = '200', actorUid = '201';
const parentDid = 'lumi.panel.1', panelModel = 'lumi.switch.n3acn3';

function switches(c) {
  return [{ siid: 2, piid: 1, name: 'on', format: 'bool', access: ['read', 'write', 'notify'] },
    { siid: 3, piid: 1, name: 'on', format: 'bool', access: ['read', 'write', 'notify'] }].slice(0, c);
}

function fixture() {
  const writes = [];
  const requests = [];
  const client = {
    async listHomes() { return [{ id: homeId, uid: ownerUid }]; },
    async deviceSpec(query) {
      const channel = /\.s(\d+)$/.exec(query.did);
      const props = switches(2);
      const name = channel ? `通道${channel[1]}` : '客厅餐厅面板';
      return { device: { did: query.did, model: panelModel, home_id: homeId, name, room: '客厅' }, properties: props, actions: [] };
    },
  };
  const transport = {
    async request(path, body, mode) {
      const method = path.split('/').at(-1);
      requests.push(method);
      if (method === 'GetSimpleSceneList') {
        return { manual_scene_info_list: writes.map((b, i) => ({ scene_id: String(i + 1), name: b.name, home_id: homeId })), auto_scene_info_list: [] };
      }
      if (method === 'GetSceneList') {
        return { data: { scene_info_list: writes.map((b, i) => ({
          ...b, scene_id: String(i + 1), scene_trigger: JSON.stringify(b.scene_trigger),
          scene_action: JSON.stringify({ ...b.scene_action, actions: b.scene_action.actions.map(a => ({ ...a, id: a.id + 20, payload_json: JSON.stringify(a.payload_json) })) })
        })) } };
      }
      if (method === 'GetSceneTCAConfigV3') {
        const states = ['on', 'off', 'toggle'];
        const labels = ['开', '关', '开/关'];
        const sides = ['左', '右'];
        const cards = [];
        for (let ch = 0; ch < 2; ch++) for (let s = 0; s < 3; s++) {
          cards.push({ name: `${labels[s]}${sides[ch]}键灯`, sa_id: 4830 + ch * 3 + s, type: 0, protocol_type: 1,
            payload: { command: panelModel + '.toggle_ctrl_neutral', value: [`channel_${ch}`, states[s]] } });
        }
        cards.push({ name: '未知厂商指令', sa_id: 4900, type: 0, protocol_type: 1,
          payload: { command: panelModel + '.unknown_vendor_cmd', value: ['channel_0', 'on'] } });
        return { TCA_list: { model_TCA_list: [{ model: panelModel, dids: body.home_data_list[0].did, value: { action_list: cards } }] } };
      }
      assert.equal(method, 'Edit');
      assert.deepEqual(mode, { mutation: true });
      writes.push(body);
      return { scene_id: String(writes.length) };
    },
  };
  return { account: { client, transport, getActorUid: async () => actorUid }, writes };
}

test('scene.cards decodes vendor toggle_ctrl_neutral cards and wires them with protocol_type 1', async () => {
  const { account, writes } = fixture();
  const cards = await sceneTools['scene.cards'](account, { homeId, did: parentDid });
  assert.deepEqual(cards.actions.map(c => c.name), ['开左键灯', '关左键灯', '开/关左键灯', '开右键灯', '关右键灯', '开/关右键灯']);
  const off = cards.actions.find(c => c.name === '关左键灯');
  assert.equal(off.channel, 'channel_0');
  assert.deepEqual(off.value, ['channel_0', 'off']);

  const preview = await sceneTools['scene.preview'](account, { homeId, name: '面板验证', actions: [{ did: parentDid, cardId: off.cardId }] });
  assert.equal(preview.canCreate, true);
  assert.deepEqual(preview.actions[0], {
    order: 1, name: '关左键灯', delaySeconds: 0, did: parentDid, device: '客厅餐厅面板', room: '客厅',
    channel: 'channel_0', state: 'off',
  });

  const created = await sceneTools['scene.create'](account, { homeId, name: '面板验证', actions: [{ did: parentDid, cardId: off.cardId }] });
  assert.equal(created.confirmed, true);
  const action = writes[0].scene_action.actions[0];
  assert.equal(action.protocol_type, 1);
  assert.equal(action.sa_id, 4831);
  assert.equal(action.from, 1);
  assert.deepEqual(action.payload_json, {
    command: 'toggle_ctrl_neutral', delay_time: 0, device_name: '客厅餐厅面板', did: parentDid, model: panelModel,
    value: ['channel_0', 'off'],
  });
});

test('scene.cards scopes vendor cards to the queried channel did and writes the parent panel did', async () => {
  const { account, writes } = fixture();
  const channelDid = parentDid + '.s3';
  const cards = await sceneTools['scene.cards'](account, { homeId, did: channelDid });
  assert.deepEqual(cards.actions.map(c => c.name), ['开右键灯', '关右键灯', '开/关右键灯']);
  assert.ok(cards.actions.every(c => c.channel === 'channel_1'));
  const created = await sceneTools['scene.create'](account, {
    homeId, name: '通道验证', actions: [{ did: channelDid, cardId: cards.actions.find(c => c.name === '开右键灯').cardId }],
  });
  assert.equal(created.confirmed, true);
  assert.deepEqual(writes[0].scene_action.actions[0].payload_json, {
    command: 'toggle_ctrl_neutral', delay_time: 0, device_name: '通道3', did: parentDid, model: panelModel, value: ['channel_1', 'on'],
  });
  assert.equal(writes[0].scene_action.actions[0].protocol_type, 1);
});

test('unknown vendor commands are skipped and do not block valid vendor cards', async () => {
  const { account } = fixture();
  const cards = await sceneTools['scene.cards'](account, { homeId, did: parentDid });
  assert.ok(!cards.actions.some(c => c.name === '未知厂商指令'));
});
