import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneTools } from '../src/scenes.js';

const homeId = '100', ownerUid = '200', actorUid = '201', roomId = '11';
const chA = 'lumi.panel.s2', chB = 'lumi.panel.s3', chC = 'lumi.panel.s4', chKey = 'tnv.panel.s5';
const room = { id: roomId, name: '客厅', dids: [chA, chB, chC, chKey] };

function fixture() {
  const writes = [];
  const account = {
    client: { async listHomes() { return [{ id: homeId, uid: ownerUid, roomlist: [room] }]; } },
    transport: {
      async request(path, body, mode) {
        const method = path.split('/').at(-1);
        if (method === 'GetSimpleSceneList') {
          const lists = { manual_scene_info_list: [], auto_scene_info_list: [] };
          writes.forEach((b, i) => {
            const manual = b.scene_trigger.triggers[0].src === 'user';
            lists[manual ? 'manual_scene_info_list' : 'auto_scene_info_list'].push({ scene_id: String(i + 1), name: b.name, home_id: homeId });
          });
          return { data: lists };
        }
        if (method === 'GetSceneList') {
          return { data: { scene_info_list: writes.map((b, i) => ({ ...b, scene_id: String(i + 1),
            scene_trigger: JSON.stringify(b.scene_trigger), scene_action: JSON.stringify(b.scene_action) })) } };
        }
        assert.equal(method, 'Edit');
        assert.deepEqual(mode, { mutation: true });
        writes.push(body);
        return { scene_id: String(writes.length) };
      },
    },
    getActorUid: async () => actorUid,
  };
  return { account, writes };
}

test('preview describes a room light-group action with exclude list and effective channels', async () => {
  const { account } = fixture();
  const p = await sceneTools['scene.preview'](account, {
    homeId, name: '客厅-就餐', actions: [
      { roomLight: { roomId, command: 'close' } },
      { roomLight: { roomId, command: 'open', excludeDids: [chA, chB], delaySeconds: 1 } },
    ],
  });
  assert.equal(p.canCreate, true);
  const [close, open] = p.actions;
  assert.equal(close.roomId, roomId);
  assert.equal(close.room, '客厅');
  assert.equal(close.command, 'light-close');
  assert.deepEqual(close.excludeDids, []);
  assert.deepEqual(close.actualDids, [chA, chB, chC, chKey]);
  assert.equal(open.command, 'light-open');
  assert.equal(open.delaySeconds, 1);
  assert.deepEqual(open.excludeDids, [chA, chB]);
  assert.deepEqual(open.actualDids, [chC, chKey]);
});

test('room light-group action rejects a room outside the home or dids outside that room', async () => {
  const { account, writes } = fixture();
  await assert.rejects(sceneTools['scene.preview'](account, {
    homeId, name: '坏房间', actions: [{ roomLight: { roomId: '99', command: 'close' } }],
  }), /房间/);
  await assert.rejects(sceneTools['scene.preview'](account, {
    homeId, name: '坏排除', actions: [{ roomLight: { roomId, command: 'open', excludeDids: ['other-room.s2'] } }],
  }), /排除/);
  assert.equal(writes.length, 0);
});

test('create wires special_command room light-group actions and confirms from readback', async () => {
  const { account, writes } = fixture();
  const created = await sceneTools['scene.create'](account, {
    homeId, name: '客厅-就餐', actions: [
      { roomLight: { roomId, command: 'close' } },
      { roomLight: { roomId, command: 'open', excludeDids: [chA], delaySeconds: 1 } },
    ],
  });
  assert.equal(created.confirmed, true);
  const [close, open] = writes[0].scene_action.actions;
  assert.equal(close.type, 4);
  assert.equal(close.protocol_type, 2);
  assert.equal(close.from, 4);
  assert.equal(close.sa_id, 0);
  assert.deepEqual(close.payload_json, {
    command: 'special_command', delay_time: 0, device_name: '客厅照明（灯光和开关）',
    value: { command_type: 'light-close', filter_dids: [], room_id: Number(roomId), sub_command_list: [] },
  });
  assert.deepEqual(open.payload_json.value, {
    command_type: 'light-open', filter_dids: [chA], room_id: Number(roomId), sub_command_list: [],
  });
  assert.equal(open.payload_json.delay_time, 1);
});

test('preview hides non-light room members from actual channels when device specs are available', async () => {
  const { account } = fixture();
  account.client.listDevices = async () => [
    { did: chA, name: '灯A', model: 'lumi.switch.n3acn3' },
    { did: chB, name: '灯B', model: 'lumi.switch.n3acn3' },
    { did: chC, name: '灯C', model: 'lumi.switch.n3acn3' },
    { did: chKey, name: '全关按键', model: 'tnv.switch.sw4f01' },
    { did: 'cam-1', name: '客厅摄像头', model: 'chuangmi.camera.069a01' },
  ];
  account.client.listHomes = async () => [{ id: homeId, uid: ownerUid, roomlist: [{ ...room, dids: [...room.dids, 'cam-1'] }] }];
  const p = await sceneTools['scene.preview'](account, {
    homeId, name: '预演', actions: [{ roomLight: { roomId, command: 'open', excludeDids: [chA] } }],
  });
  assert.deepEqual(p.actions[0].actualDids, [chB, chC, chKey]);
});

test('automation.create accepts room light-group actions and duplicate detection compares excludes', async () => {
  const { account, writes } = fixture();
  const first = await sceneTools['automation.create'](account, {
    homeId, name: '定时请客灯', trigger: { type: 'daily', at: '18:00' },
    actions: [{ roomLight: { roomId, command: 'open', excludeDids: [chA] } }],
  });
  assert.equal(first.confirmed, true);
  const trigger = writes[0].scene_trigger.triggers[0];
  assert.equal(trigger.value_json, '0 0 18 * * * *');
  await assert.rejects(sceneTools['automation.create'](account, {
    homeId, name: '定时请客灯2', trigger: { type: 'daily', at: '18:00' },
    actions: [{ roomLight: { roomId, command: 'open', excludeDids: [chA] } }],
  }), { code: 'DUPLICATE_SCENE' });
  // 不同的排除列表不算重复
  const dupFilter = await sceneTools['automation.preview'](account, {
    homeId, name: '定时请客灯3', trigger: { type: 'daily', at: '18:00' },
    actions: [{ roomLight: { roomId, command: 'open', excludeDids: [chB] } }],
  });
  assert.equal(dupFilter.duplicates.length, 0);
  assert.equal(dupFilter.canCreate, true);
});
