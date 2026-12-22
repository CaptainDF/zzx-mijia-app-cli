import { isDeepStrictEqual } from 'node:util';

// Some cloud responses serialize each section and its payload separately.
export function section(raw) {
  if (typeof raw === 'string' && raw.trim() === 'null') return null;
  if (typeof raw !== 'string' || !['{','['].includes(raw.trim()[0])) return raw;
  try { return JSON.parse(raw); }
  catch { throw new Error('米家返回的场景配置无法解析。'); }
}

// Compare executable fields, ignoring generated IDs, labels and account data.
// Keep literal MIoT inputs intact, including text that looks like JSON.
function eventKey(item) {
  const extra = section(item.extra_json);
  return {
    src: item.src, key: item.key, did: extra?.did, model: extra?.model, timeZone: extra?.time_zone,
    value: section(item.value_json), operation: item.value_operation ?? 0,
    options: item.option_ids ?? [], duration: item.duration ?? 0,
    protocol: item.protocol_type, valueType: item.value_type,
    // 手动点击触发（src 'user'）没有卡片身份语义：App 建的 sc_id 为 0，本工具生成的是 1。
    card: item.src === 'user' ? undefined : item.sc_id
  };
}

// 房间灯组步骤：旧数据可能缺 filter_dids / sub_command_list，按空列表补齐；
// 排除列表是集合语义（顺序不影响灯组行为），比较前排序。
function actionValue(command, value) {
  if (command !== 'special_command' || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  const filter = value.filter_dids ?? [];
  return {
    command_type: value.command_type,
    room_id: value.room_id == null ? undefined : String(value.room_id),
    filter_dids: (Array.isArray(filter) ? filter : []).map(String).sort(),
    sub_command_list: value.sub_command_list ?? []
  };
}

function actionKey(item, index) {
  const payload = section(item.payload_json);
  const value = actionValue(payload?.command, section(payload?.value));
  return {
    order: item.order ?? index + 1, type: item.type, protocol: item.protocol_type,
    model: payload?.model, delay: payload?.delay_time ?? 0, command: payload?.command, did: payload?.did,
    sceneId: payload?.scene_id == null ? undefined : String(payload.scene_id),
    value, options: item.option_ids ?? []
  };
}

function actionGroup(raw) {
  const group = section(raw);
  if (group == null || group === '') return null;
  if (!Array.isArray(group.actions)) throw new Error('米家返回的动作列表不完整。');
  if (!group.actions.length) return null;
  // group_id（App 分组序号）与 mode（App 旧场景 0、工具 1）不参与行为比较，动作语义在 actions 内容里。
  return { actions: group.actions.map(actionKey).sort((a, b) => a.order - b.order) };
}

// 只读导出：按行为语义比较两段动作列表是否一致。
// 云端会重排 id / group_id / sa_id / order，逐字段深比较会把「原样保留」误判成不一致。
export function actionGroupDifferences(expected, actual) {
  const left = actionGroup(expected), right = actionGroup(actual);
  if (left === null && right === null) return [];
  if (left === null || right === null) return ['scene_action'];
  return isDeepStrictEqual(left, right) ? [] : ['scene_action'];
}

// 缺省/空时段与“全天”cron 等价；App 旧数据里 cron 可能带尾随空格，比较前先归一化。
const ALL_DAY = '0 0 0 * * * *';
function activeWindowKey(window) {
  if (!window) return { allDay: true };
  const from = String(window.from ?? '').trim();
  const to = String(window.to ?? '').trim();
  const filter = section(window.filter) || '';
  const extra = section(window.extra) || '';
  if (from === ALL_DAY && to === ALL_DAY && !filter && !extra) return { allDay: true };
  return { from, to, timeZone: window.time_zone, filter, extra };
}

function ruleKey(row) {
  const trigger = section(row.scene_trigger);
  const condition = section(row.scene_condition);
  const window = section(row.timewindow);
  const conditions = condition?.conditions ?? [];
  const triggerItems = trigger?.triggers;
  return {
    // 单条触发/条件时 express 无“全部/任意”语义：App 建的为 0，本工具写 1。
    triggers: Array.isArray(triggerItems) && {
      mode: triggerItems.length > 1 ? trigger.express : 0, items: triggerItems.map(eventKey)
    },
    conditions: (!condition || Array.isArray(condition.conditions)) &&
      { mode: conditions.length > 1 ? condition.express : 0, items: conditions.map(eventKey) },
    actions: actionGroup(row.scene_action), elseActions: actionGroup(row.scene_else_action),
    activeWindow: activeWindowKey(window)
  };
}

export function compareWith(expected) {
  const planned = ruleKey(expected);
  return row => {
    const actual = ruleKey(row);
    return Object.keys(planned).filter(key => !isDeepStrictEqual(planned[key], actual[key]));
  };
}

export function describePlan({ home, kind, body, catalogs, duplicates, settings, devices }, args) {
  const deviceInfo = did => {
    const { name, room } = catalogs.get(did).device;
    return { did, device: name, room };
  };
  // Room light-group steps act on the room's light/switch channels only; when
  // the device list is available, hide unrelated room members (locks, cameras…).
  const deviceByDid = devices ? new Map(devices.map(device => [String(device.did), device])) : null;
  const multiChannelParents = deviceByDid
    ? new Set([...deviceByDid.keys()].filter(did => did.includes('.s')).map(did => did.slice(0, did.indexOf('.s'))))
    : null;
  const channelDids = room => (room?.dids || []).map(String).filter(did => {
    if (!deviceByDid) return true;
    const device = deviceByDid.get(did);
    return Boolean(device && !multiChannelParents.has(did) &&
      /\.(?:switch|light)\.|^giot\.plug\./i.test(String(device.model || '')));
  });
  function event(ref, card) {
    return {
      ...deviceInfo(ref.did), name: card.name, key: card.key, operator: card.operator,
      value: ref.value ?? card.input?.fixedValue ?? card.value, unit: card.input?.unit ?? card.unit,
      durationSeconds: ref.durationSeconds
    };
  }
  function action({ name, order, payload_json: payload }) {
    const common = { order, name, delaySeconds: payload.delay_time };
    if (payload.scene_id) return { ...common, sceneId: payload.scene_id };
    if (payload.command === 'special_command') {
      const value = payload.value || {};
      const room = (home.rooms || []).find(item => String(item.id) === String(value.room_id));
      const channels = channelDids(room);
      const excludeDids = (value.filter_dids || []).map(String);
      const excluded = new Set(excludeDids);
      return { ...common, roomId: String(value.room_id), room: room?.name, command: value.command_type,
        excludeDids, actualDids: channels.filter(did => !excluded.has(did)) };
    }
    const target = { ...common, ...deviceInfo(payload.did) };
    if (payload.command === 'action') {
      const { siid, aiid, in: inputs } = payload.value;
      return { ...target, siid, aiid, inputs: inputs.map(({ piid, value }) => ({ piid, value })) };
    }
    if (payload.command === 'toggle_ctrl_neutral') {
      const [channel, state] = payload.value;
      return { ...target, channel, state };
    }
    const [{ siid, piid, value }] = payload.value;
    return { ...target, siid, piid, value };
  }
  const triggers = args.trigger ? [args.trigger].flat().map(ref => ref.type === 'daily'
    ? { type: 'daily', at: ref.at }
    : { type: 'device', ...event(ref, catalogs.get(ref.did).triggers.get(ref.cardId)) })
    : [{ type: 'manual' }];
  return {
    status: 'preview', homeId: home.homeId, kind, name: body.name, timeZone: body.timewindow.time_zone,
    ...(settings ? { settings } : {}), triggers, conditionMode: args.conditionMode ?? 'all',
    conditions: (args.conditions ?? []).map(ref => event(ref, catalogs.get(ref.did).conditions.get(ref.cardId))),
    actions: body.scene_action.actions.map(action), elseActions: body.scene_else_action?.actions.map(action) ?? [],
    activeWindow: args.activeWindow ?? {}, duplicates, canCreate: duplicates.length === 0
  };
}
