import test from 'node:test';
import assert from 'node:assert/strict';
import { sceneTools } from '../src/scenes.js';
import { callTool } from '../src/tools.js';
import { createGeekTools, hubSocketUrl } from '../src/geek.js';

const homeId = '100', ownerUid = '200', actorUid = '201', did = 'demo-switch';
const model = 'example.switch.v1';
const urn = 'urn:miot-spec-v2:device:switch:00000003:example-v1:1';
const device = { did, model, spec_type: urn, home_id: homeId, name: '示例开关' };
const property = { siid: 2, piid: 1, format: 'bool', name: 'on', access: ['read','write'] };

function fixture() {
  const writes = [];
  const client = {
    async listHomes() { return [{ id: homeId, uid: ownerUid }]; },
    async deviceSpec(query) {
      assert.deepEqual(query, { homeId, did });
      return { device, properties: [property], actions: [] };
    },
  };
  const requests = [];
  const transport = {
    async request(path, body, mode) {
      const method = path.split('/').at(-1);
      requests.push(method);
      if (method === 'GetSimpleSceneList') {
        assert.equal(body.owner_uid, ownerUid);
        const lists = { manual_scene_info_list: [], auto_scene_info_list: [] };
        writes.forEach((b, i) => {
          const manual = b.scene_trigger.triggers[0].src === 'user';
          lists[manual ? 'manual_scene_info_list' : 'auto_scene_info_list'].push({
            scene_id: String(i + 1), name: b.name, home_id: homeId
          });
        });
        return lists;
      }
      if (method === 'GetSceneList') {
        assert.equal(mode?.mutation, undefined);
        return { data: { scene_info_list: writes.map((b, i) => ({
          ...b, scene_id: String(i + 1), scene_trigger: JSON.stringify(b.scene_trigger),
          scene_action: JSON.stringify({ ...b.scene_action, actions: b.scene_action.actions.map(a => ({
            ...a, id: a.id + 20, payload_json: JSON.stringify(a.payload_json)
          })) })
        })) } };
      }
      if (method === 'GetSceneTCAConfigV3') {
        assert.deepEqual(body.home_data_list, [{ home_id: homeId, owner_uid: ownerUid, did: [did] }]);
        const card = { name: '打开', sa_id: 1, protocol_type: 2, type: 0,
          payload: { command: 'set_properties', value: [{ siid: 2, piid: 1, value: true }] } };
        const sensor = { name: '单击', sc_id: 2, protocol_type: 2, src: 'device', key: 'event.'+model+'.2.1', value_type: 5 };
        const condition = { name: '已开启', name_if: '已开启', sc_id: 3, protocol_type: 2, src: 'device',
          is_condition_only: true, can_sustained: true, key: 'prop.'+model+'.2.1', value_type: 4, value: true };
        return { TCA_list: { model_TCA_list: [
          { model, dids: ['other-switch'], value: { action_list: [{ ...card, name: 'other' }] } },
          { model, dids: [did], value: { action_list: [card, { ...card, name: 'blocked', black_dids: [did] }], launch: [sensor, condition] } },
        ] } };
      }
      assert.equal(method, 'Edit');
      assert.deepEqual(mode, { mutation: true });
      writes.push(body);
      return { scene_id: String(writes.length) };
    },
  };
  return { account: { client, transport, getActorUid: async () => actorUid }, writes, requests };
}

test('manual, timer and device-triggered APP scenes use fresh device cards and the signed-in actor', async () => {
  const { account, writes } = fixture();
  const cards = await sceneTools['scene.cards'](account, { homeId, did });
  assert.equal(cards.actions.length, 1);
  assert.equal(cards.triggers.length, 1);
  const args = { homeId, name: '例一', actions: [{ did, cardId: cards.actions[0].cardId, delaySeconds: 3 }] };
  const created = await sceneTools['scene.create'](account, args);
  assert.equal(created.sceneId, '1');
  assert.equal(created.confirmed, true);
  assert.equal(writes[0].uid, actorUid);
  assert.equal(writes[0].scene_trigger.triggers[0].key, 'user.click');
  assert.deepEqual(writes[0].scene_action.actions[0].payload_json, {
    command: 'set_properties', delay_time: 3, device_name: device.name, did, model, uid: ownerUid,
    value: [{ did, siid: 2, piid: 1, value: true }],
  });
  await assert.rejects(sceneTools['scene.create'](account, args), /already exists/);
  await sceneTools['automation.create'](account, { ...args, name: '例二', trigger: { type: 'daily', at: '07:05' } });
  const daily = writes[1].scene_trigger.triggers[0];
  assert.equal(daily.value_json, '0 5 7 * * * *');
  assert.equal(daily.extra_json.time_zone, 'Asia/Shanghai');
  await sceneTools['automation.create'](account, { ...args, name: '例三', trigger: { type: 'device', did, cardId: cards.triggers[0].cardId } });
  assert.equal(writes[2].scene_trigger.triggers[0].key, 'event.2.1');
  assert.equal(writes[2].scene_trigger.triggers[0].extra_json.did, did);
});

test('manual creation previews normalized settings, verifies them and keeps duplicate detection based on behavior', async () => {
  const { account, writes } = fixture();
  account.client.listHomes = async () => [{ id: homeId, uid: ownerUid, roomlist: [{ id: '11' }] }];
  const call = (name, args) => callTool(name, args, () => account);
  const { actions: [card] } = await call('scene.cards', { homeId, did });
  const args = { homeId, name: '回家', actions: [{ did, cardId: card.cardId }],
    settings: { display: { wholeHome: false, roomIds: ['11','11'] }, aliases: ['小爱同学，我回来了'], enablePush: true, iconKey: 'home' } };
  const preview = await call('scene.preview', args);
  assert.deepEqual(preview.settings, { display: { wholeHome: false, roomIds: ['11'] }, aliases: ['我回来了'], enablePush: true, iconKey: 'home' });
  await assert.rejects(call('automation.create', { ...args, trigger: { type: 'daily', at: '07:30' } }));
  assert.equal(writes.length, 0);
  const saved = await call('scene.create', args);
  assert.equal(saved.confirmed, true);
  assert.equal(writes[0].app_version, 19);
  assert.equal(writes[0].edit_from, 1);
  assert.equal(writes[0].scene_trigger.triggers[0].extra_json.voice_alias.use_title, 1);
  assert.deepEqual((await call('scene.get', { homeId, sceneId: saved.sceneId })).settings, preview.settings);
  await assert.rejects(call('scene.create', { ...args, name: '另一条', settings: { aliases: [] } }), { code: 'DUPLICATE_SCENE' });

  const request = account.transport.request;
  account.transport.request = async (path, ...rest) => {
    const response = await request(path, ...rest);
    if (path.endsWith('/GetSceneList')) response.data.scene_info_list.at(-1).common_used_roomIds = [];
    return response;
  };
  const result = await call('scene.create', { ...args, name: '延时回家', actions: [{ ...args.actions[0], delaySeconds: 2 }] });
  assert.equal(result.confirmed, false);
  assert.deepEqual(result.differences, ['settings.display']);
  assert.equal(writes.length, 2);
});

test('the agent combines alternative triggers, state conditions and an else branch using discovered IDs', async () => {
  const { account, writes } = fixture();
  const call = (name, args) => callTool(name, args, () => account);
  const { actions, triggers, conditions } = await call('scene.cards', { homeId, did });
  const action = { did, cardId: actions[0].cardId };
  const args = { homeId, name: '示例条件规则', actions: [action], elseActions: [{ ...action, delaySeconds: 20 }],
    trigger: [{ type: 'device', did, cardId: triggers[0].cardId }, { type: 'daily', at: '08:30' }],
    conditions: [{ did, cardId: conditions[0].cardId, durationSeconds: 5 }], conditionMode: 'any',
    activeWindow: { from: '22:30', to: '06:00', weekdays: [5, 1] } };
  const preview = await call('automation.preview', args);
  assert.equal(preview.canCreate, true);
  assert.equal(preview.triggers[1].at, '08:30');
  assert.equal(preview.conditions[0].durationSeconds, 5);
  assert.equal(preview.elseActions[0].delaySeconds, 20);
  assert.deepEqual(preview.activeWindow, args.activeWindow);
  assert.equal(writes.length, 0);
  assert.equal((await call('automation.create', args)).confirmed, true);
  const [rule] = writes;
  assert.deepEqual(rule.scene_trigger.triggers.map(t => [t.key, t.order]), [['event.2.1', 1], ['timer.crontab', 2]]);
  assert.equal(rule.scene_condition.express, 1);
  assert.equal(rule.scene_condition.conditions[0].duration, 5);
  assert.equal(rule.scene_condition.conditions[0].value_json, true);
  assert.equal(rule.scene_else_action.actions[0].payload_json.delay_time, 20);
  assert.equal(rule.scene_action.actions[0].payload_json.delay_time, 0);
  assert.equal(rule.timewindow.from, '0 30 22 * * 1,5 *');
  assert.equal(rule.timewindow.to, '0 0 6 * * * *');
  const { conditions: unused, ...noCondition } = args;
  await assert.rejects(call('automation.create', noCondition), /状态条件/);
  assert.equal(writes.length, 1);
});

test('scene create reports ambiguous ACKs without replay and preserves definite rejections', async () => {
  const { account, writes } = fixture();
  const { actions } = await sceneTools['scene.cards'](account, { homeId, did });
  const args = { homeId, name: '例四', actions: [{ did, cardId: actions[0].cardId }] };
  const request = account.transport.request;
  account.transport.request = async (path, ...rest) => {
    if (path.endsWith('/GetSimpleSceneList')) return { manual_scene_info_list: [] };
    const response = await request(path, ...rest);
    return path.endsWith('/Edit') ? { scene_id: 'invalid' } : response;
  };
  await assert.rejects(sceneTools['scene.create'](account,args), { code: 'NOT_CONFIRMED' });
  assert.equal(writes.length, 1);
  account.transport.request = async (path, ...rest) => {
    if (path.endsWith('/Edit')) throw Object.assign(new Error('denied'), { code: 'GATEWAY' });
    return request(path, ...rest);
  };
  const changed = { ...args, name: '例五', actions: [{ ...args.actions[0], delaySeconds: 5 }] };
  await assert.rejects(sceneTools['scene.create'](account, changed), { code: 'GATEWAY' });
  assert.equal(writes.length, 1);
});

test('preview reports same-name and equivalent rules without editing or exposing the account', async () => {
  const { account, writes, requests } = fixture();
  const call = (name, args) => callTool(name, args, () => account);
  const { actions: [card] } = await call('scene.cards', { homeId, did });
  const args = { homeId, name: '开灯', actions: [{ did, cardId: card.cardId }] };
  const preview = await call('scene.preview', args);
  assert.equal(preview.actions[0].device, device.name);
  assert.equal(preview.actions[0].value, true);
  assert.equal(preview.canCreate, true);
  assert.doesNotMatch(JSON.stringify(preview), /uid|owner_uid|payload_json/i);
  assert.equal(requests.includes('Edit'), false);
  assert.equal((await call('scene.create', args)).confirmed, true);
  for (const [name, reason] of [[' 开灯 ', 'name'], ['另一个名称', 'behavior']]) {
    const next = { ...args, name };
    const result = await call('scene.preview', next);
    assert.equal(result.canCreate, false);
    assert.deepEqual(result.duplicates, [{ sceneId: '1', name: args.name, kind: 'manual', reason }]);
    await assert.rejects(call('scene.create', next), { code: 'DUPLICATE_SCENE', duplicates: result.duplicates });
  }
  const changed = { ...args, name: '延时开灯', actions: [{ ...args.actions[0], delaySeconds: 1 }] };
  assert.equal((await call('scene.preview', changed)).canCreate, true);
  assert.equal(writes.length, 1);
});

test('a lost scene receipt can be confirmed by an exact new definition without replay', async () => {
  const { account, writes } = fixture();
  const { actions: [card] } = await sceneTools['scene.cards'](account, { homeId, did });
  const request = account.transport.request;
  account.transport.request = async (path, ...rest) => {
    const reply = await request(path, ...rest);
    if (path.endsWith('/Edit')) throw Object.assign(new Error('Lost reply'), { code: 'NOT_CONFIRMED' });
    return reply;
  };
  const args = { homeId, name: '定时开灯', actions: [{ did, cardId: card.cardId }], trigger: { type: 'daily', at: '11:00' } };
  const result = await sceneTools['automation.create'](account, args);
  assert.equal(result.status, 'confirmed');
  assert.equal(result.sceneId, '1');
  await assert.rejects(sceneTools['automation.create'](account, { ...args, name: '重复' }), { code: 'DUPLICATE_SCENE' });
  assert.equal(writes.length, 1);
});

test('readback flags changed actions and enabled state, concurrent creates cannot both submit', async () => {
  const { account, writes } = fixture();
  const { actions: [card] } = await sceneTools['scene.cards'](account, { homeId, did });
  const args = { homeId, name: '回读', actions: [{ did, cardId: card.cardId }] };
  const request = account.transport.request;
  account.transport.request = async (path, ...rest) => {
    const reply = await request(path, ...rest);
    if (path.endsWith('/GetSceneList')) {
      Object.assign(reply.data.scene_info_list[0], { enable: false, scene_action: { mode: 1, actions: [] } });
    }
    return reply;
  };
  const pending = sceneTools['scene.create'](account, args);
  await assert.rejects(sceneTools['scene.create'](account, args), { code: 'SCENE_BUSY' });
  const result = await pending;
  assert.equal(result.confirmed, false);
  assert.equal(result.readback, 'mismatch');
  assert.deepEqual(result.differences, ['actions', 'enabled']);
  assert.equal(writes.length, 1);
});

test('daily and native geek graphs travel through rule validation and the chosen hub', async () => {
  const { account } = fixture();
  const gatewayDid = 'demo-hub';
  const hub = { did: gatewayDid, home_id: homeId, model: 'example.gateway.v1' };
  account.client.listDevices = async () => [device, hub];
  account.transport.getSpec = async () => ({ type: urn, services: [{ iid: 2, properties: [{ iid: 1, format: 'bool', access: ['read','write'] }] }] });
  const saved = new Map();
  let closed = 0;
  const tools = createGeekTools(async (_account, gateway) => {
    assert.equal(gateway, gatewayDid);
    return {
      async request(method, body) {
        if (method === '/api/getDevList') return { devList: { [gatewayDid]: hub, [did]: { model, urn, specV2Access: true } } };
        if (method === '/api/getVarScopeList') return { scopes: [] };
        if (method === '/api/getGraphList') return [...saved.values()].map(g => g.cfg);
        if (method === '/api/getGraph') return saved.get(body.id);
        assert.equal(method, '/api/setGraph');
        saved.set(body.id, structuredClone(body));
      },
      async stop() { closed++; },
    };
  });
  const scope = { homeId, gatewayDid };
  const start = { ...scope, name: '早晨', at: '08:00', actions: [{ did, siid: 2, piid: 1, value: false }] };
  const result = await tools['geek.create'](account, start);
  const graph = await tools['geek.get'](account, { ...scope, ruleId: result.ruleId });
  assert.deepEqual(graph.nodes[1].props, { did, siid: 2, piid: 1, value: false });
  assert.equal(graph.nodes[0].props.hour, 8);
  await assert.rejects(tools['geek.graph.create'](account, { ...scope, graph }), /already exists/);
  const clone = structuredClone(graph);
  clone.cfg.id = clone.id = 'ruleCopy';
  clone.cfg.userData.name = '另一个规则';
  await tools['geek.graph.create'](account, { ...scope, graph: clone });
  assert.equal((await tools['geek.list'](account, scope)).length, 2);
  clone.nodes[1].props.did = 'other-home-device';
  await assert.rejects(tools['geek.graph.create'](account, { ...scope, graph: clone }), /not available/);
  await assert.rejects(tools['geek.create'](account, { ...start, gatewayDid: 'other-home-hub' }), /Select an available/);
  assert.equal(closed, 6);
  assert.equal(saved.size, 2);
});

test('cloud-returned hub links retain the origin and use the Central Hub protocol path', () => {
  assert.equal(hubSocketUrl('https://demo.invalid:1234/editor/index.html?mode=geek#view'), 'wss://demo.invalid:1234/centrallinkws/');
  assert.throws(() => hubSocketUrl('https://user@demo.invalid/'), /Invalid/);
  assert.throws(() => hubSocketUrl('file:///tmp/demo'), /Invalid/);
});

test('sensor thresholds pin the chosen operator, valid range, step and option IDs', async () => {
  const { account, writes } = fixture();
  const request = account.transport.request;
  const propCard = { src: 'device', key: 'prop.' + model + '.3.1', name: '温度', sc_id: 10,
    protocol_type: 2, value_type: 3, value_operation: 2, data_ver: 3 };
  account.transport.request = async (path, ...rest) => {
    const result = await request(path, ...rest);
    if (path.endsWith('/GetSceneTCAConfigV3')) {
      result.TCA_list.model_TCA_list.at(-1).value.launch = [
        { ...propCard, attr_new: { attr_id: 9, params: { min_val: -20, max_val: 60, interval: 0.5, degree: '°C',
          opt_list: [{ opt: '>', id: 30 }, { opt: '<', id: 31 }, { opt: '=', id: 32 }] } } },
        { ...propCard, value_type: 99 },
        { ...propCard, value_type: 6, value: { sub_props: { attr: [{ key: 'parameter' }] } } },
        { ...propCard, value_type: 6, value: { sub_props: { attr: [{ key: 'parameter', value: 0 }] } } },
      ];
    }
    return result;
  };
  const cards = await sceneTools['scene.cards'](account, { homeId, did });
  assert.equal(cards.triggers.length, 4);
  const make = (card, val, name) => ({
    homeId, name, actions: [{ did, cardId: cards.actions[0].cardId }],
    trigger: { type: 'device', did, cardId: card.cardId, ...(val === undefined ? {} : { value: val }) },
  });
  for (const [i, [op, expected]] of [['>', { min: 20.5, max: 60 }], ['<', { min: -20, max: 20.5 }], ['=', 20.5]].entries()) {
    const card = cards.triggers.find(c => c.operator === op);
    assert.deepEqual(card.range, [-20,60,0.5]);
    await sceneTools['automation.create'](account, make(card, 20.5, '温度' + op));
    const wire = writes[i].scene_trigger.triggers[0];
    assert.equal(wire.value_operation, 2);
    assert.equal(wire.data_ver, 3);
    assert.equal(wire.value_type, op === '=' ? 2 : 3);
    assert.deepEqual(wire.option_ids, [{ kid: 9, vid: 30+i }]);
    assert.deepEqual(wire.value_json, expected);
  }
  for (const val of [-21, 20.2, undefined]) {
    await assert.rejects(sceneTools['automation.create'](account, make(cards.triggers[0], val, '不合规')), /range or step/);
  }
  const fixed = cards.triggers.find(c => !c.operator);
  await assert.rejects(sceneTools['automation.create'](account, make(fixed, 2, '不合规')), /fixed/);
  await sceneTools['automation.create'](account, make(fixed, undefined, '值为零'));
  assert.deepEqual(writes.at(-1).scene_trigger.triggers[0].value_json, { sub_props: { attr: [{ key: 'parameter', value: 0 }] } });
  assert.equal(writes.length, 4);
});

test('a daily automation can run a verified manual scene, and scene.get returns only its behavior', async () => {
  const { account, writes } = fixture();
  const request = account.transport.request;
  let summaries = { manual_scene_info_list: [{ scene_id: '8', name: '书房准备', home_id: homeId }],
    auto_scene_info_list: [{ scene_id: '9', name: '已有自动化', home_id: homeId }] };
  let returnedHome = homeId;
  account.transport.request = async (path, ...rest) => {
    if (path.endsWith('/GetSimpleSceneList')) return summaries;
    if (path.endsWith('/GetSceneList')) return { data: { scene_info_list: [
      { scene_id: '7', name: 'other-private-name' },
      { scene_id: '9', home_id: returnedHome, name: '已有自动化', enable: true, uid: 'private-actor', owner_uid: 'private-owner',
        scene_action: JSON.stringify({ mode: 1, actions: [
          { type: 2, name: '书房准备', payload_json: JSON.stringify({ scene_id: '8', uid: 'private-payload-actor', delay_time: 7 }),
            nested_scene_info: { full_scene: 'other-private-scene' } },
        ] }), scene_else_action: 'null', scene_condition: JSON.stringify({ express: 0, conditions: [] }),
      },
    ] } };
    return request(path, ...rest);
  };
  const args = { homeId, name: '每日准备', trigger: { type: 'daily', at: '07:30' }, actions: [{ sceneId: '8', delaySeconds: 7 }] };
  await sceneTools['automation.create'](account, args);
  assert.deepEqual(writes[0].scene_action.actions[0], {
    group_id: 0, id: 1, order: 1, type: 2, name: '书房准备', payload: '',
    payload_json: { scene_id: '8', delay_time: 7 }, protocol_type: 2, sa_id: 0, from: 0,
    device_group_id: 0, nested_scene_info: null, std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0,
  });
  const scene = await sceneTools['scene.get'](account, { homeId, sceneId: '9' });
  assert.equal(scene.kind, 'automation');
  assert.deepEqual(scene.definition.scene_action.actions[0], { type: 2, name: '书房准备', payload_json: { scene_id: '8', delay_time: 7 } });
  assert.equal(scene.definition.scene_else_action, null);
  assert.ok(!JSON.stringify(scene).includes('private'));
  for (const invalid of ['9','1000']) {
    await assert.rejects(sceneTools['automation.create'](account, { ...args, actions: [{ sceneId: invalid }] }), /existing manual scene/);
  }
  returnedHome = 'other-home';
  await assert.rejects(sceneTools['scene.get'](account, { homeId, sceneId: '9' }), /selected home/);
  summaries = { manual_scene_info_list: [{ scene_id: '8', name: 'another', home_id: 'other-home' }] };
  await assert.rejects(sceneTools['automation.create'](account, args), /Unexpected scene identity/);
  assert.equal(writes.length, 1);
});

test('panels that only publish vendor commands fall back to their writable on/off properties', async () => {
  const panelDid = 'lumi.panel.1.s4', parentDid = 'lumi.panel.1', panelModel = 'lumi.switch.n3acn3';
  const properties = [2, 3, 4].map(siid => ({ siid, piid: 1, format: 'bool', name: 'on', access: ['read', 'write', 'notify'] }));
  const panel = { did: panelDid, model: panelModel, home_id: homeId, name: '客厅餐厅灯' };
  const writes = [];
  const client = {
    async listHomes() { return [{ id: homeId, uid: ownerUid }]; },
    async deviceSpec(query) {
      assert.deepEqual(query, { homeId, did: panelDid });
      return { device: panel, properties, actions: [] };
    },
  };
  const transport = {
    async request(path, body, mode) {
      const method = path.split('/').at(-1);
      if (method === 'GetSimpleSceneList') {
        return { manual_scene_info_list: writes.map((b, i) => ({ scene_id: String(i + 1), name: b.name, home_id: homeId })),
          auto_scene_info_list: [] };
      }
      if (method === 'GetSceneList') {
        return { data: { scene_info_list: writes.map((b, i) => ({
          ...b, scene_id: String(i + 1), scene_trigger: JSON.stringify(b.scene_trigger),
          scene_action: JSON.stringify({ ...b.scene_action, actions: b.scene_action.actions.map(a => ({
            ...a, id: a.id + 20, payload_json: JSON.stringify(a.payload_json)
          })) })
        })) } };
      }
      if (method === 'GetSceneTCAConfigV3') {
        const vendor = Array.from({ length: 9 }, (_, i) => ({
          name: '开关键' + i, sa_id: 4830 + i, type: 0, protocol_type: 1,
          payload: { command: panelModel + '.toggle_ctrl_neutral', value: ['channel_0', i % 2 ? 'on' : 'off'] },
        }));
        return { TCA_list: { model_TCA_list: [{ model: panelModel, dids: [panelDid], value: { action_list: vendor } }] } };
      }
      assert.equal(method, 'Edit');
      assert.deepEqual(mode, { mutation: true });
      writes.push(body);
      return { scene_id: String(writes.length) };
    },
  };
  const account = { client, transport, getActorUid: async () => actorUid };
  const cards = await sceneTools['scene.cards'](account, { homeId, did: panelDid });
  assert.deepEqual(cards.actions.map(c => c.name), ['打开按键3', '关闭按键3']);
  const off = cards.actions.find(c => c.name === '关闭按键3');
  assert.deepEqual(off, { cardId: off.cardId, name: '关闭按键3', siid: 4, piid: 1, value: false });
  const created = await sceneTools['scene.create'](account, {
    homeId, name: '面板验证', actions: [{ did: panelDid, cardId: off.cardId }],
  });
  assert.equal(created.confirmed, true);
  assert.equal(writes[0].scene_action.actions[0].sa_id, 0);
  assert.deepEqual(writes[0].scene_action.actions[0].payload_json, {
    command: 'set_properties', delay_time: 0, device_name: panel.name, did: parentDid, model: panelModel, uid: ownerUid,
    value: [{ did: parentDid, siid: 4, piid: 1, value: false }],
  });
});
