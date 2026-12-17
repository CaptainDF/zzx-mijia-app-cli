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
    protocol: item.protocol_type, valueType: item.value_type, card: item.sc_id
  };
}

function actionKey(item, index) {
  const payload = section(item.payload_json);
  const value = section(payload?.value);
  return {
    order: item.order ?? index + 1, type: item.type, protocol: item.protocol_type,
    group: item.group_id ?? 0, card: item.sa_id, model: payload?.model,
    delay: payload?.delay_time ?? 0, command: payload?.command, did: payload?.did,
    sceneId: payload?.scene_id == null ? undefined : String(payload.scene_id),
    value, options: item.option_ids ?? []
  };
}

function actionGroup(raw) {
  const group = section(raw);
  if (group == null || group === '') return null;
  if (!Array.isArray(group.actions)) throw new Error('米家返回的动作列表不完整。');
  if (!group.actions.length) return null;
  return { mode: group.mode, actions: group.actions.map(actionKey).sort((a, b) => a.order - b.order) };
}

function ruleKey(row) {
  const trigger = section(row.scene_trigger);
  const condition = section(row.scene_condition);
  const window = section(row.timewindow);
  const conditions = condition?.conditions ?? [];
  return {
    triggers: Array.isArray(trigger?.triggers) && { mode: trigger.express, items: trigger.triggers.map(eventKey) },
    conditions: (!condition || Array.isArray(condition.conditions)) &&
      { mode: conditions.length ? condition.express : 0, items: conditions.map(eventKey) },
    actions: actionGroup(row.scene_action), elseActions: actionGroup(row.scene_else_action),
    activeWindow: window && {
      from: window.from, to: window.to, timeZone: window.time_zone,
      filter: section(window.filter) || '', extra: section(window.extra) || ''
    }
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
