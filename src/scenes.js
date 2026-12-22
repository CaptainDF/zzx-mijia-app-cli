import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { assertPropertyValue } from './devices.js';
import { decodeConditions, describeCondition, wireCondition } from './conditions.js';
import { geekSchemas, geekTools } from './geek.js';
import { applySettings, displayName, editDifferences, presetIconKey, readSettings, readVoiceAccess, settingsDifferences, settingsSchema } from './manual-settings.js';
import { actionGroupDifferences, compareWith, describePlan, section } from './scene-review.js';
import { readBack, unconfirmed, writeOnce } from './write-confirmation.js';

const service = '/appgateway/miot/appsceneservice/AppSceneService/';
const id = { type: 'string', minLength: 1 };
const name = { type: 'string', minLength: 1, maxLength: 100 };
const at = { type: 'string', pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' };
const object = (properties, required = Object.keys(properties)) => ({
  type: 'object', properties, required, additionalProperties: false,
});
const tool = (description, inputSchema) => ({ description, inputSchema });
const delaySeconds = { type: 'integer', minimum: 0, description: 'Seconds from scene start.' };
const cardAction = object({
  did: id, cardId: id, value: { type: 'number' },
  inputs: { type: 'array', items: { anyOf: [{ type: 'number' }, { type: 'boolean' }, { type: 'string' }] },
    description: 'Values for scene.cards inputs, in the listed order. Fixed inputs are supplied by the card.' },
  delaySeconds,
}, ['did', 'cardId']);
const actionRef = { oneOf: [cardAction, object({
  sceneId: { ...id, description: 'ID of a manual scene returned by scene.list in this home.' }, delaySeconds,
}, ['sceneId']),
object({
  roomLight: {
    type: 'object', additionalProperties: false,
    description: 'Room light-group action: runs the room’s 照明（灯光和开关） group. excludeDids are room channels left untouched (the rest are switched).',
    properties: {
      roomId: { ...id, description: '房间 ID，来自 home.list。' },
      command: { enum: ['close', 'open'], description: 'close = 关灯组全部；open = 打开灯组，排除 excludeDids 后剩下的通道。' },
      excludeDids: { type: 'array', items: id, maxItems: 64, description: '不参与本次动作的通道 did（必须是该房间下的通道，如 <面板>.s2）。' },
      delaySeconds,
    },
    required: ['roomId', 'command'],
  },
}, ['roomLight'])] };
const definition = {
  homeId: id, name, actions: { type: 'array', items: actionRef, minItems: 1, maxItems: 64 },
  timeZone: { type: 'string', description: 'IANA timezone, defaults to Asia/Shanghai.' },
};
const trigger = { oneOf: [
  object({ type: { const: 'daily' }, at }),
  object({ type: { const: 'device' }, did: id, cardId: id, value: { type: 'number' } }, ['type','did','cardId']),
] };

const condition = object({
  did: id, cardId: id,
  value: { anyOf: [{ type: 'number' }, { type: 'array', minItems: 2, maxItems: 2, items: { type: 'number' } }] },
  durationSeconds: { type: 'integer', minimum: 0, maximum: 86400 },
}, ['did','cardId']);
const automation = {
  ...definition,
  trigger: { anyOf: [trigger, { type: 'array', minItems: 1, maxItems: 64, items: trigger }], description: '任一触发器发生时评估条件。' },
  conditions: { type: 'array', minItems: 1, maxItems: 64, items: condition },
  conditionMode: { enum: ['all', 'any'], default: 'all' },
  elseActions: { ...definition.actions, description: '触发后条件未满足时执行的动作。' },
  activeWindow: object({
    from: at, to: at,
    weekdays: { type: 'array', minItems: 1, maxItems: 7, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 6 }, description: '0 为星期日，1 为星期一。' },
  }, []),
};

const manualInput = object({ ...definition, settings: settingsSchema }, ['homeId','name','actions']);
const automaticInput = object(automation, ['homeId','name','actions','trigger']);

// 编辑现有规则：「保留原条目」按序号引用云端已有项，原样回写。
// 现有动作可能来自 App 手工创建或厂商指令卡（protocol_type 1 + 原 sa_id），
// 重新按卡片编译会丢失这些字段，甚至被云端拒绝（-401300020），因此默认保留。
const keepIndex = what => ({ type: 'integer', minimum: 0, description: `保留当前规则第 N 个${what}（从 0 起，按 scene.get 的顺序），原样保留不重建。` });
const keepAction = object({
  keep: keepIndex('动作步骤'),
  delaySeconds,
  // 原地改取值：不重建动作，只改已落库结构里的字段。
  // App 手工写的 set_properties 在卡片目录里没有对应卡片，删掉重加走不通，只能原地改。
  value: { description: '改写 set_properties 的目标值（开/关或数值）。仅适用于标准属性动作。' },
  // 改房间灯组：换房间、换开/关方向、增减排除通道。
  roomLight: {
    type: 'object', additionalProperties: false,
    description: '改写房间灯组动作：省略的字段保持原值。',
    properties: {
      roomId: { ...id, description: '房间 ID，来自 home.list。' },
      command: { enum: ['close', 'open'] },
      excludeDids: { type: 'array', items: id, maxItems: 64, description: '整组替换排除列表。' },
    },
  },
  // 改调用场景的目标。
  sceneId: { ...id, description: '改写被调用的手动场景 ID。' },
}, ['keep']);
const keepTrigger = object({ keep: keepIndex('触发') }, ['keep']);
const keepCondition = object({ keep: keepIndex('条件'), durationSeconds: { type: 'integer', minimum: 0, maximum: 86400 } }, ['keep']);
const editableActionRef = { oneOf: [...actionRef.oneOf, keepAction] };
const editableTrigger = { oneOf: [...trigger.oneOf, keepTrigger] };
const editableCondition = { oneOf: [condition, keepCondition] };

const updateInput = {
  ...object({
    homeId: id, sceneId: { type: 'string', pattern: '^[1-9][0-9]*$' },
    name: { ...id, description: 'scene.get 返回的原名称。' },
    version: { ...id, description: 'scene.get 返回的当前版本，场景发生变化时需重新核对。' },
    newName: { ...name, description: '仅在改名时提供新名称。' },
    settings: settingsSchema,
    actions: { type: 'array', items: editableActionRef, minItems: 1, maxItems: 64,
      description: '完整替换动作步骤（整组替换，不是追加）。默认保留原有步骤时传 { keep: 序号 }。' },
  }, ['homeId','sceneId','name','version']),
  minProperties: 5,
};

// 自动化更新：动作与触发/条件分开，便于只改其中一段。
const automationUpdateInput = {
  ...object({
    homeId: id, sceneId: { type: 'string', pattern: '^[1-9][0-9]*$' },
    name: { ...id, description: 'scene.get 返回的原名称。' },
    version: { ...id, description: 'scene.get 返回的当前版本，规则发生变化时需重新核对。' },
    actions: { type: 'array', items: editableActionRef, minItems: 1, maxItems: 64,
      description: '完整替换动作步骤（整组替换）。默认保留原有步骤时传 { keep: 序号 }。' },
    trigger: { anyOf: [editableTrigger, { type: 'array', minItems: 1, maxItems: 64, items: editableTrigger }],
      description: '完整替换触发（整组替换）。默认保留原有触发时传 { keep: 序号 }。' },
    conditions: { type: 'array', items: editableCondition, maxItems: 64,
      description: '完整替换状态条件（整组替换）。默认保留原有条件时传 { keep: 序号 }。' },
    conditionMode: { enum: ['all', 'any'], default: 'all' },
    activeWindow: object({ from: at, to: at, weekdays: { type: 'array', minItems: 1, maxItems: 7, uniqueItems: true, items: { type: 'integer', minimum: 0, maximum: 6 } } }, []),
    timeZone: { type: 'string' },
  }, ['homeId','sceneId','name','version']),
  minProperties: 5,
};

export const sceneSchemas = {
  'scene.list': tool('List manual scenes, automations and voice scenes in this home.', object({ homeId: id })),
  'scene.get': tool('读取场景规则和启用状态。可编辑的手动场景另返回 settings 和 version，供 scene.update 使用；另返回只读的 voiceAccess（哪些小爱音箱被排除触发）与 iconUrl（原始图标地址），均不要回传给 scene.update。', object({ homeId: id, sceneId: id })),
  'scene.update.preview': tool('只读预览现有手动场景的属性变更。参数与 scene.update 相同。', updateInput),
  'scene.update': tool('按原 ID 修改手动场景名称、全屋和房间页、小爱别名、执行结果通知、图标或动作步骤。先用 scene.get 读取原名称和版本，提供 newName、settings 或 actions，保存后回读。', updateInput),
  'automation.update.preview': tool('只读预览现有自动化的触发、条件、动作、生效时段变更。参数与 automation.update 相同。', automationUpdateInput),
  'automation.update': tool('按原 ID 修改现有自动化的触发、条件、动作或生效时段。先用 scene.get 读取原名称和版本，保存后回读。省略的段保持原样。', automationUpdateInput),
  'scene.cards': tool('读取设备可用的触发、状态条件和动作卡，返回创建规则所需的 cardId。', object({ homeId: id, did: id })),
  'scene.preview': tool('只读预览手动场景的设置、设备、动作、延时和重复项。参数与 scene.create 相同。', manualInput),
  'automation.preview': tool('只读预览自动化的触发、条件、动作、否则分支、生效时段和重复项。参数与 automation.create 相同。', automaticInput),
  'scene.create': tool('创建手动场景并回读配置，可设置显示位置、小爱别名、通知和图标。遇到重复项时停止，未确认时请用 scene.get 核对。', manualInput),
  'automation.create': tool('创建定时或设备触发的自动化并回读配置。支持组合条件、否则动作及生效时段，遇到重复项时停止。', automaticInput),
  'scene.run': tool('Run a manual scene by its ID in the selected home.', object({ homeId: id, sceneId: id })),
  ...geekSchemas,
};

async function resolveHome(account, homeId) {
  const matches = (await account.client.listHomes()).filter(home => home.id === homeId);
  if (matches.length !== 1 || matches[0].uid == null) throw new Error('Select one home from home.list.');
  return { homeId, ownerUid: String(matches[0].uid), rooms: matches[0].roomlist };
}

async function listScenes(account, home) {
  const result = await account.transport.request(service + 'GetSimpleSceneList', {
    app_version: 20, get_type: 2, home_id: home.homeId, owner_uid: home.ownerUid,
  });
  const raw = result?.data ?? result;
  const kinds = { manual_scene_info_list: 'manual', auto_scene_info_list: 'automation', voice_scene_info_list: 'voice' };
  if (!Object.keys(kinds).some(key => Array.isArray(raw?.[key]))) throw new Error('Unrecognized scene list.');
  return Object.entries(kinds).flatMap(([key, kind]) => {
    if (raw[key] === undefined) return [];
    if (!Array.isArray(raw[key])) throw new Error('Incomplete scene list.');
    return raw[key].map(row => {
      if (!row || !sceneIdentity(row.scene_id) || typeof row.name !== 'string' ||
          (row.home_id != null && String(row.home_id) !== home.homeId)) {
        throw new Error('Unexpected scene identity in cloud response.');
      }
      return { sceneId: String(row.scene_id), name: row.name, kind };
    });
  });
}

function sceneIdentity(value) {
  return Number.isSafeInteger(value) && value > 0 || typeof value === 'string' && value.trim().length > 0;
}

const behaviorKeys = new Set([
  'express','triggers','conditions','actions','mode','order','type','src','key','name','id','duration','from',
  'value','value_type','value_operation','protocol_type','sc_id','sa_id','option_ids','kid','vid','data_ver',
  'extra_json','value_json','payload_json','group_id','did','device_name','model','sub_props','attr',
  'min','max','siid','piid','eiid','aiid','in','command','command_type','delay_time','scene_id','room_id',
  'filter_dids','sub_command_list',
  'title','desc','to','filter','extra','time_zone','std_sa_id','std_sc_id','use_title','alias','voice_alias',
]);

// Room light-group steps carry a filter_dids list; the cloud sometimes stores
// legacy non-JSON strings such as "[(null)]" in nested extra fields. Keep the
// raw string instead of failing the whole scene read.
function safeSection(raw) {
  try { return section(raw); } catch { return raw; }
}

function behavior(value) {
  if (Array.isArray(value)) return value.map(behavior);
  if (value === null || typeof value !== 'object') return value;
  const visible = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!behaviorKeys.has(key)) continue;
    const nested = key.endsWith('_json') || ['value','filter','extra','voice_alias'].includes(key);
    visible[key] = behavior(nested ? safeSection(raw) : raw);
  }
  return visible;
}

async function definitions(account, home) {
  const result = await account.transport.request(service + 'GetSceneList', {
    app_version: 20, get_type: 2, home_id: home.homeId, owner_uid: home.ownerUid,
  });
  const raw = result?.data ?? result;
  const list = Array.isArray(raw) ? raw : raw?.scene_info_list;
  if (!Array.isArray(list)) throw new Error('Unrecognized scene definition list.');
  const byId = new Map();
  for (const row of list) {
    if (!sceneIdentity(row?.scene_id) || byId.has(String(row.scene_id)) ||
        (row.home_id != null && String(row.home_id) !== home.homeId)) {
      throw new Error('Scene definition unavailable in the selected home.');
    }
    byId.set(String(row.scene_id), row);
  }
  return byId;
}

async function readScene(account, home, sceneId) {
  const scenes = await listScenes(account, home);
  const matches = scenes.filter(s => s.sceneId === sceneId);
  if (matches.length !== 1) throw new Error('Select a unique scene from scene.list in this home.');
  const row = (await definitions(account, home)).get(sceneId);
  if (!row) throw new Error('Scene definition unavailable in the selected home.');
  const [summary] = matches;
  const settings = summary.kind === 'manual' ? readSettings(row) : null;
  const actions = section(row.scene_action)?.actions;
  // 存储本名以列表接口为准；GetSceneList 的 name 是按所属房间拼出的展示名，
  // 还原不出（房间已删除等）说明定义与列表对不上，按不可编辑处理。
  const shown = displayName(row, home, summary.name);
  // 自动化没有 settings，但同样需要版本保护：动作非空 + 名称对得上 + 归属正确即可编辑。
  const editable = Array.isArray(actions) && actions.length > 0 && /^[1-9]\d*$/.test(sceneId) && shown === row.name &&
    (row.owner_uid == null || String(row.owner_uid) === home.ownerUid) &&
    (summary.kind !== 'manual' || Boolean(settings));
  const version = editable ? createHash('sha256').update(JSON.stringify([home.homeId, home.ownerUid, row])).digest('base64url') : undefined;
  return { scenes, summary, row, settings, version };
}

async function getScene(account, { homeId, sceneId }) {
  const home = await resolveHome(account, homeId);
  const { summary, row, settings, version } = await readScene(account, home, sceneId);
  const definition = {};
  for (const key of ['scene_trigger','scene_condition','scene_action','scene_else_action','timewindow']) {
    if (row[key] != null && row[key] !== '') {
      const parsed = section(row[key]);
      if (parsed !== null && (typeof parsed !== 'object' || Array.isArray(parsed))) throw new Error('Unrecognized behavior section.');
      definition[key] = behavior(parsed);
    }
  }
  // voiceAccess 是只读说明（哪些音箱被排除），与可回写的 settings 分开，避免被原样传回 scene.update。
  const voiceAccess = summary.kind === 'manual' ? readVoiceAccess(row) : null;
  // 图标只认米家预设目录内的地址（只读）：自动化没有 settings，只能从这里拿图标。
  // 非预设地址（自定义上传等）可能带私有路径，不原样外泄，iconUrl 留空由界面回退显示。
  const iconKey = presetIconKey(row.icon_url);
  // version 对手动场景与自动化都提供：两者都需要「原 ID + 原名称 + 原版本」才能安全改写。
  return { ...summary, ...(version ? { version } : {}), ...(settings ? { settings } : {}),
    ...(voiceAccess ? { voiceAccess } : {}),
    ...(iconKey ? { iconKey, iconUrl: row.icon_url } : {}),
    ...(row.enable != null ? { enabled: row.enable === true || row.enable === 1 || row.enable === '1' } : {}), definition };
}

function applies(card, device) {
  return card && (!card.model || card.model === device.model)
    && [card.black_dids, card.white_dids].every(ids => ids == null || Array.isArray(ids))
    && !card.black_dids?.some(id => String(id) === device.did)
    && (!card.white_dids?.length || card.white_dids.some(id => String(id) === device.did));
}

function decodeAction(card, spec) {
  const { device } = spec;
  const payload = card?.payload;
  if (!applies(card, device) || !card.name || Number(card.type) !== 0 ||
      !Number.isSafeInteger(Number(card.sa_id)) || Number(card.sa_id) <= 0 || typeof payload?.command !== 'string') return;
  const prefix = device.model + '.';
  const command = payload.command.startsWith(prefix) ? payload.command.slice(prefix.length) : payload.command;
  if (Number(card.protocol_type) === 1) {
    // lumi 等面板只下发 protocol_type 1 的厂商指令卡片（toggle_ctrl_neutral）：
    // 按 App 原生结构落库 = protocol_type 1 + 原 sa_id + command + value ['channel_N','on|off|toggle']。
    if (command !== 'toggle_ctrl_neutral' || payload.plug_id || payload.attr) return;
    const value = payload.value;
    if (!Array.isArray(value) || value.length !== 2) return;
    const [channel, state] = value;
    const slot = typeof channel === 'string' && /^channel_(\d+)$/.exec(channel);
    if (!slot || !['on', 'off', 'toggle'].includes(state)) return;
    const switches = (spec.properties ?? [])
      .filter(p => p.name === 'on' && p.format === 'bool' && Array.isArray(p.access) && p.access.includes('write'))
      .sort((a, b) => a.siid - b.siid);
    const property = switches[Number(slot[1])];
    if (!property) return;
    const channelDid = /\.s(\d+)$/.exec(device.did);
    if (channelDid && Number(channelDid[1]) !== property.siid) return;
    return { name: card.name, saId: Number(card.sa_id), command, protocol: 1, siid: property.siid, channel, state };
  }
  if (Number(card.protocol_type) !== 2) return;
  if (command === 'action') {
    const slot = payload.value;
    if (payload.attr || !Array.isArray(slot?.in)) return;
    const action = spec.actions.find(a => a.siid === slot.siid && a.aiid === slot.aiid);
    if (!action || action.inputs.length !== slot.in.length ||
        (card.spec_info?.pea_name && card.spec_info.pea_name !== action.name) ||
        (card.spec_info?.service_name && card.spec_info.service_name !== action.serviceName)) return;
    if (payload.plug_id && !['set_then_param', 'SceneTTS'].includes(payload.plug_id)) return;
    if (payload.plug_id === 'SceneTTS' && (action.name !== 'play-text' || action.inputs.length !== 1 ||
        action.inputs[0].format !== 'string')) return;
    const fields = [];
    for (const [i, property] of action.inputs.entries()) {
      const input = slot.in[i];
      if (input?.piid !== property.piid) return;
      if (!payload.plug_id && input.value != null && !(property.format === 'string' && input.value === '')) {
        try { assertPropertyValue(property, input.value); } catch { return; }
        fields.push({ property, fixed: input.value });
      } else {
        fields.push({ property });
      }
    }
    const virtualEvent = payload.plug_id === 'set_then_param' && action.name === 'emit-virtual-event' &&
      action.serviceName === 'virtual-service' && fields.length === 1 && fields[0].property.format === 'string';
    if (virtualEvent || payload.plug_id === 'SceneTTS') fields[0].textLimit = 500;
    return { name: card.name, saId: Number(card.sa_id), command, siid: slot.siid, aiid: slot.aiid, fields, virtualEvent };
  }
  if (command !== 'set_properties' || payload.plug_id || !Array.isArray(payload.value) || payload.value.length !== 1) return;
  const [slot] = payload.value;
  const property = spec.properties.find(p => p.siid === slot?.siid && p.piid === slot.piid && p.access.includes('write'));
  if (!property) return;
  const base = { name: card.name, saId: Number(card.sa_id), command, siid: slot.siid, piid: slot.piid, property };
  if (!payload.attr) {
    try { assertPropertyValue(property, slot.value); } catch { return; }
    return { ...base, value: slot.value };
  }
  const params = payload.attr.params;
  if (payload.attr.attr_id !== 2001 || params?.json_val_tag !== 'equal' ||
      ![params.min_val, params.max_val, params.interval].every(Number.isFinite) || params.min_val > params.max_val || params.interval < 0) return;
  return { ...base, range: [params.min_val, params.max_val, params.interval] };
}

function decodeTrigger(card, device) {
  if (!applies(card, device) || card.src !== 'device' || !Number.isSafeInteger(Number(card.sc_id)) ||
      Number(card.sc_id) <= 0 || card.need_fill || card.is_condition_only || card.only_condition || card.is_trigger === false) return [];
  if (typeof card.key !== 'string') return [];
  const key = card.key.replace('event.' + device.model + '.', 'event.').replace('prop.' + device.model + '.', 'prop.');
  const protocol = Number(card.protocol_type);
  const valueType = Number(card.value_type);
  if (!/^(prop|event)\.\d+\.\d+$/.test(key) || !Number.isInteger(protocol) || protocol <= 0 || !Number.isInteger(valueType)) return [];
  const name = card.name_when_v2 || card.name_when || card.name;
  if (typeof name !== 'string' || !name.trim()) return [];
  const base = { name, key, valueType, scId: Number(card.sc_id), protocol,
    operation: Number(card.value_operation || 0), version: Number(card.data_ver || 0) };
  const attr = [card.attr_new, card.attr].find(a => a && Object.keys(a).length);
  if (attr) {
    const p = attr.params;
    if (!p || ![p.min_val,p.max_val,p.interval].every(Number.isFinite) || p.min_val > p.max_val || p.interval < 0) return [];
    const range = [p.min_val, p.max_val, p.interval];
    const unit = p.degree || '';
    const choices = p.opt_list ?? attr.opt_list;
    if (Array.isArray(choices)) {
      if (!Number.isInteger(attr.attr_id)) return [];
      return choices.filter(o => o && ['>','<','='].includes(o.opt) && o.id != null && Number.isInteger(Number(o.id)))
        .map(o => ({ ...base, range, unit, operator: o.opt, optionIds: [{ kid: attr.attr_id, vid: Number(o.id) }] }));
    }
    const operator = { equal: '=', min: '<', max: '>' }[p.json_val_tag];
    return operator ? [{ ...base, range, unit, operator, optionIds: [] }] : [];
  }
  const value = card.value;
  const attributes = value?.sub_props?.attr;
  const fixed = valueType === 5 || [1,2,4].includes(valueType) && (typeof value === 'boolean' || Number.isFinite(value)) ||
    valueType === 3 && Number.isFinite(value?.min) && Number.isFinite(value?.max) && value.min <= value.max ||
    valueType === 6 && Array.isArray(attributes) && attributes.length && attributes.every(a => a?.key && a.value != null);
  return !card.plug_id && fixed ? [{ ...base, value: value ?? '' }] : [];
}

function checkRange(value, [min, max, step]) {
  if (!Number.isFinite(value) || value < min || value > max ||
      step > 0 && Math.abs((value - min) / step - Math.round((value - min) / step)) > 1e-7) {
    throw new Error('Value outside scene card range or step.');
  }
}

function cardId(device, card) {
  return createHash('sha256').update(JSON.stringify([device.did, device.model, card])).digest('hex').slice(0, 24);
}

function fallbackActions(device, spec) {
  const properties = (spec.properties ?? []).filter(p =>
    p.format === 'bool' && p.piid === 1 && Array.isArray(p.access) && p.access.includes('write'));
  if (!properties.length) return;
  const channel = /^(.+)\.s(\d+)$/.exec(device.did);
  const siid = channel ? Number(channel[2]) : undefined;
  const scoped = siid === undefined ? properties : properties.filter(p => p.siid === siid);
  const selected = scoped.length ? scoped : properties;
  const parent = channel && scoped.length ? { ...device, did: channel[1] } : device;
  const cards = [];
  for (const property of selected) {
    const suffix = properties.length > 1 ? '按键' + (properties.indexOf(property) + 1) : '';
    for (const value of [true, false]) {
      cards.push({ name: (value ? '打开' : '关闭') + suffix, saId: 0, command: 'set_properties',
        siid: property.siid, piid: property.piid, property, value });
    }
  }
  return { device: parent, cards };
}

async function catalogue(account, home, did) {
  const spec = await account.client.deviceSpec({ homeId: home.homeId, did });
  const device = spec.device;
  if (device.did !== did || device.home_id !== home.homeId) throw new Error('Device does not belong to the selected home.');
  const actions = new Map(), triggers = new Map(), conditions = new Map(), seen = new Set();
  let vendorOnly = 0;
  const done = () => {
    if (!actions.size && vendorOnly) {
      const fallback = fallbackActions(device, spec);
      if (fallback) {
        for (const card of fallback.cards) actions.set(cardId(fallback.device, card), card);
        return { device: fallback.device, actions, triggers, conditions };
      }
    }
    return { device, actions, triggers, conditions };
  };
  let cursor = {};
  for (let page = 0; page < 100; page++) {
    const data = await account.transport.request(service + 'GetSceneTCAConfigV3', {
      app_version: 13, query_type: 1, with_spec: 1, limit: 20, status_filter: 1,
      home_data_list: [{ home_id: home.homeId, owner_uid: home.ownerUid, did: [did] }], ...cursor,
    });
    const groups = data?.TCA_list?.model_TCA_list;
    if (!Array.isArray(groups)) throw new Error('Unrecognized scene card catalogue.');
    for (const group of groups) {
      if (group?.model !== device.model) continue;
      if (group.dids != null && !(Array.isArray(group.dids) && group.dids.some(d => String(d?.did ?? d) === did))) continue;
      for (const raw of Array.isArray(group.value?.action_list) ? group.value.action_list : []) {
        const card = decodeAction(raw, spec);
        if (card) actions.set(cardId(device, card), card);
        else if (Number(raw?.protocol_type) === 1) vendorOnly++;
      }
      for (const raw of Array.isArray(group.value?.launch) ? group.value.launch : []) {
        if (!applies(raw, device)) continue;
        for (const card of decodeTrigger(raw, device)) triggers.set(cardId(device, card), card);
        for (const card of decodeConditions(raw, device, spec)) conditions.set(cardId(device, ['condition', card]), card);
      }
    }
    if (!data.has_more) return done();
    cursor = { max_home_id: data.max_home_id, max_did: data.max_did };
    const key = JSON.stringify(cursor);
    if (seen.has(key)) break;
    seen.add(key);
  }
  throw new Error('Incomplete scene card catalogue.');
}

function actionDelay(ref) {
  const delay = ref.delaySeconds ?? 0;
  if (!Number.isSafeInteger(delay) || delay < 0) throw new Error('delaySeconds must be a nonnegative whole number.');
  return delay;
}

function sceneCall(ref, index, scenes) {
  const matches = scenes.filter(s => s.sceneId === ref.sceneId);
  if (matches.length !== 1 || matches[0].kind !== 'manual') {
    throw new Error('Select an existing manual scene from scene.list in this home.');
  }
  const scene = matches[0], order = index + 1;
  return { group_id: 0, id: order, order, type: 2, name: scene.name, payload: '',
    payload_json: { scene_id: scene.sceneId, delay_time: actionDelay(ref) }, protocol_type: 2, sa_id: 0, from: 0,
    device_group_id: 0, nested_scene_info: null, std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0 };
}

function wireRoomLight(ref, index, home) {
  const { roomId, command, excludeDids = [], delaySeconds: delay } = ref.roomLight;
  const room = (home.rooms || []).find(room => String(room.id) === String(roomId));
  if (!room) throw new Error('请从 home.list 选择当前家庭的有效房间。');
  if (!['open', 'close'].includes(command)) throw new Error('房间灯组动作只支持 open 或 close。');
  const channels = new Set((room.dids || []).map(String));
  const exclude = [...new Set(excludeDids.map(String))];
  if (exclude.some(did => !channels.has(did))) throw new Error('排除列表必须来自该房间下的通道。');
  const order = index + 1;
  const delaySeconds = actionDelay({ delaySeconds: delay });
  return { group_id: 0, id: order, order, type: 4, name: command === 'open' ? '打开' : '关闭', payload: '',
    payload_json: { command: 'special_command', delay_time: delaySeconds, device_name: `${room.name}照明（灯光和开关）`,
      value: { command_type: command === 'open' ? 'light-open' : 'light-close', filter_dids: exclude,
        room_id: Number(roomId), sub_command_list: [] } },
    protocol_type: 2, sa_id: 0, from: 4, device_group_id: 0, nested_scene_info: null, std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0 };
}

function wireAction({ device, actions }, ref, index, uid) {
  const card = actions.get(ref.cardId);
  if (!card) throw new Error('Action card unavailable. Read scene.cards again.');
  if (card.range) {
    checkRange(ref.value, card.range);
    assertPropertyValue(card.property, ref.value);
  } else if (ref.value !== undefined) throw new Error('This action card has a fixed value.');
  const delay = actionDelay(ref);
  const { did, model, name: device_name } = device;
  if (card.protocol === 1) {
    if (ref.inputs !== undefined) throw new Error('Property cards do not take action inputs.');
    // lumi 等厂商指令：按 App 原生结构落库，did 用面板父设备，protocol_type 1 + 原始 sa_id。
    const panelDid = did.replace(/\.s\d+$/, '');
    return { group_id: 0, id: index + 1, order: index + 1, type: 0, name: card.name, payload: '',
      payload_json: { command: card.command, delay_time: delay, device_name, did: panelDid, model, value: [card.channel, card.state] },
      protocol_type: 1, sa_id: card.saId, from: 1, device_group_id: 0, nested_scene_info: null,
      std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0 };
  }
  let value;
  if (card.command === 'action') {
    const inputs = ref.inputs ?? [];
    const variableCount = card.fields.filter(field => !Object.hasOwn(field, 'fixed')).length;
    if (!Array.isArray(inputs) || inputs.length !== variableCount) throw new Error('Action inputs must match the fields from scene.cards.');
    let next = 0;
    const args = card.fields.map(({ property, fixed, textLimit }) => {
      const selected = fixed !== undefined ? fixed : inputs[next++];
      assertPropertyValue(property, selected);
      if (textLimit && (!selected.trim() || selected.length > textLimit)) throw new Error('This text card requires 1–500 characters.');
      return { did, piid: property.piid, ...(card.virtualEvent ? { siid: 0 } : {}), value: selected };
    });
    value = { did, siid: card.siid, aiid: card.aiid, in: args };
  } else {
    if (ref.inputs !== undefined) throw new Error('Property cards do not take action inputs.');
    value = [{ did, siid: card.siid, piid: card.piid, value: card.range ? ref.value : card.value }];
  }
  return { group_id: 0, id: index + 1, order: index + 1, type: 0, name: card.name, payload: '',
    payload_json: { command: card.command, delay_time: delay, device_name, did, model, uid, value },
    protocol_type: 2, sa_id: card.saId, from: 1, device_group_id: 0, nested_scene_info: null,
    std_sa_id: '', option_ids: [], data_ver: 0, need_fill: 0 };
}

function wireTrigger(input, catalogs, timeZone) {
  const base = { id: 0, order: 1, extra: '', name: '', value: '', value_type: 5, protocol_type: 2, from: 0,
    value_operation: 0, std_sc_id: '', duration: 0, option_ids: [], data_ver: 0, need_fill: 0 };
  if (!input) return { ...base, src: 'user', key: 'user.click', sc_id: 1, extra_json: { voice_alias: { alias: [], use_title: 1 } }, value_json: null };
  if (input.type === 'daily') {
    if (!new RegExp(at.pattern).test(input.at)) throw new Error('Daily time must be HH:MM.');
    const [hour, minute] = input.at.split(':').map(Number);
    return { ...base, src: 'timer', key: 'timer.crontab', sc_id: 12, extra_json: { time_zone: timeZone }, value_json: '0 ' + minute + ' ' + hour + ' * * * *' };
  }
  const data = catalogs.get(input.did);
  const card = data?.triggers.get(input.cardId);
  if (input.type !== 'device' || !card) throw new Error('Trigger card unavailable. Read scene.cards again.');
  let value = card.value, valueType = card.valueType;
  if (card.range) {
    checkRange(input.value, card.range);
    const [min,max] = card.range;
    valueType = card.operator === '=' ? (Number.isInteger(input.value) ? 1 : 2) : 3;
    value = card.operator === '=' ? input.value : card.operator === '>' ? { min: input.value, max } : { min, max: input.value };
  } else if (input.value !== undefined) throw new Error('This trigger card has a fixed value.');
  return { ...base, src: 'device', key: card.key, sc_id: card.scId, from: 1, name: card.name,
    extra_json: { did: input.did, model: data.device.model, device_name: data.device.name },
    value_type: valueType, value_json: value, protocol_type: card.protocol, value_operation: card.operation, data_ver: card.version, option_ids: card.optionIds || [] };
}

function timeWindow({ from, to, weekdays } = {}, timeZone) {
  if ((from === undefined) !== (to === undefined) || (from !== undefined && from === to)) {
    throw new Error('生效时段需要不同的开始和结束时间。只设置重复日期时可省略两个时间。');
  }
  const cron = (clock, days) => {
    const [hour, minute] = (clock ?? '00:00').split(':').map(Number);
    return ['0', minute, hour, '*', '*', days, '*'].join(' ');
  };
  const days = weekdays?.length && weekdays.length < 7 ? [...weekdays].sort().join(',') : '*';
  return { from: cron(from, days), to: cron(to, '*'), filter: '', extra: '', time_zone: timeZone };
}

// ── 编辑现有规则：按序号保留云端已有条目 ──────────────────────────────
// 现有动作可能来自 App 手工创建或厂商指令卡（protocol_type 1 + 原 sa_id）。
// 重新按卡片编译会丢掉这些字段，甚至被云端拒绝（-401300020），因此默认原样保留。
const ALL_DAY_CRON = '0 0 0 * * * *';
const encodeLike = (raw, value) => typeof raw === 'string' ? JSON.stringify(value) : value;

// keep 条目允许原地改写：延时、取值、房间灯组、调用目标。
// 不重建动作，所以厂商指令卡（protocol_type 1 + 原 sa_id）也不会丢字段。
function keepActionItem(existing, ref, home, scenes) {
  const item = existing[ref.keep];
  if (!item) throw new Error(`要保留的动作序号 ${ref.keep} 不存在，请重新读取 scene.get。`);
  const cloned = structuredClone(item);
  const payload = section(cloned.payload_json);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('该动作无法修改。');

  if (ref.delaySeconds !== undefined) payload.delay_time = actionDelay(ref);

  if (ref.value !== undefined) {
    // 标准属性动作：value 是单元素数组 [{did, siid, piid, value}]。
    if (payload.command !== 'set_properties' || !Array.isArray(payload.value) || payload.value.length !== 1) {
      throw new Error('只有标准属性动作（set_properties）可以改取值；厂商指令卡请删除后重新添加。');
    }
    const slot = payload.value[0];
    if (!slot || typeof slot !== 'object') throw new Error('该动作的取值结构异常，无法修改。');
    slot.value = ref.value;
  }

  if (ref.roomLight !== undefined) {
    const current = payload.value;
    if (payload.command !== 'special_command' || !current || typeof current !== 'object' || Array.isArray(current)) {
      throw new Error('只有房间灯组动作可以改房间、方向或排除列表。');
    }
    const { roomId, command, excludeDids } = ref.roomLight;
    if (roomId !== undefined) {
      const room = (home.rooms || []).find(entry => String(entry.id) === String(roomId));
      if (!room) throw new Error('请从 home.list 选择当前家庭的有效房间。');
      current.room_id = Number(roomId);
      // 换房间后排除列表必须来自新房间，交给 wireRoomLight 的同一套校验。
      const channels = new Set((room.dids || []).map(String));
      const next = excludeDids !== undefined ? [...new Set(excludeDids.map(String))] : (current.filter_dids ?? []).map(String);
      if (next.some(did => !channels.has(did))) throw new Error('排除列表必须来自该房间下的通道。');
      current.filter_dids = next;
    } else if (excludeDids !== undefined) {
      const room = (home.rooms || []).find(entry => String(entry.id) === String(current.room_id));
      const channels = new Set((room?.dids || []).map(String));
      const next = [...new Set(excludeDids.map(String))];
      if (next.some(did => !channels.has(did))) throw new Error('排除列表必须来自该房间下的通道。');
      current.filter_dids = next;
    }
    if (command !== undefined) {
      if (!['open', 'close'].includes(command)) throw new Error('房间灯组动作只支持 open 或 close。');
      current.command_type = command === 'open' ? 'light-open' : 'light-close';
    }
    // 房间灯组的显示名跟随房间与方向，避免名实不符。
    const room = (home.rooms || []).find(entry => String(entry.id) === String(current.room_id));
    if (room) {
      payload.device_name = `${room.name}照明（灯光和开关）`;
      cloned.name = current.command_type === 'light-open' ? '打开' : '关闭';
    }
  }

  if (ref.sceneId !== undefined) {
    if (!payload.scene_id) throw new Error('只有调用场景动作可以改调用目标。');
    const matches = scenes.filter(scene => scene.sceneId === ref.sceneId);
    if (matches.length !== 1 || matches[0].kind !== 'manual') {
      throw new Error('请选择本家庭现有的手动场景。');
    }
    payload.scene_id = ref.sceneId;
    cloned.name = matches[0].name;
  }

  cloned.payload_json = encodeLike(item.payload_json, payload);
  return cloned;
}

function keepEventItem(existing, ref, label) {
  const item = existing[ref.keep];
  if (!item) throw new Error(`要保留的${label}序号 ${ref.keep} 不存在，请重新读取 scene.get。`);
  const cloned = structuredClone(item);
  if (ref.durationSeconds !== undefined) {
    if (!Number.isInteger(ref.durationSeconds) || ref.durationSeconds < 0 || ref.durationSeconds > 86400) {
      throw new Error('持续时间必须是 0–86400 的整数秒。');
    }
    cloned.duration = ref.durationSeconds;
  }
  return cloned;
}

// 只为「新加的条目」读卡片目录；keep / sceneId / roomLight 不需要。
async function loadCatalogs(account, home, refs) {
  const ids = new Set((refs ?? [])
    .filter(ref => ref && !Object.hasOwn(ref, 'keep') && !Object.hasOwn(ref, 'sceneId') && !Object.hasOwn(ref, 'roomLight') && ref.did)
    .map(ref => ref.did));
  const catalogs = new Map();
  for (const did of ids) {
    const catalog = await catalogue(account, home, did);
    catalogs.set(did, catalog);
    if (!catalogs.has(catalog.device.did)) catalogs.set(catalog.device.did, catalog);
    const panelDid = String(catalog.device.did).replace(/\.s\d+$/, '');
    if (!catalogs.has(panelDid)) catalogs.set(panelDid, catalog);
  }
  return catalogs;
}

function buildActionList(refs, { existing, catalogs, scenes, home }) {
  const used = new Set();
  return refs.map((ref, index) => {
    let item;
    if (Object.hasOwn(ref, 'keep')) {
      if (used.has(ref.keep)) throw new Error('同一个动作步骤不能保留两次。');
      used.add(ref.keep);
      item = keepActionItem(existing, ref, home, scenes);
    } else if (Object.hasOwn(ref, 'sceneId')) item = sceneCall(ref, index, scenes);
    else if (Object.hasOwn(ref, 'roomLight')) item = wireRoomLight(ref, index, home);
    else item = wireAction(catalogs.get(ref.did), ref, index, home.ownerUid);
    // 顺序以提交顺序为准；保留项的 id / group_id / sa_id 一律不动。
    return { ...item, order: index + 1 };
  });
}

function buildEventList(refs, existing, label, compile) {
  const used = new Set();
  return refs.map((ref, index) => {
    if (!Object.hasOwn(ref, 'keep')) return { ...compile(ref, index), order: index + 1 };
    if (used.has(ref.keep)) throw new Error(`同一个${label}不能保留两次。`);
    used.add(ref.keep);
    return { ...keepEventItem(existing, ref, label), order: index + 1 };
  });
}

async function findDuplicates(account, { home, scenes, kind, body, compare }) {
  const conflicts = scenes.filter(scene => scene.name.trim().normalize() === body.name.normalize());
  if (conflicts.length) return conflicts.map(scene => ({ ...scene, reason: 'name' }));
  const candidates = scenes.filter(scene => scene.kind === kind);
  if (!candidates.length) return [];
  const rows = await definitions(account, home);
  const duplicates = [];
  for (const scene of candidates) {
    const row = rows.get(scene.sceneId);
    if (!row) throw new Error('米家场景清单与详情不一致，无法完成重复检查，请稍后重新读取。');
    if (!compare(row).length) duplicates.push({ ...scene, reason: 'behavior' });
  }
  return duplicates;
}

async function prepareScene(account, args, automatic) {
  const home = await resolveHome(account, args.homeId);
  if (automatic && args.settings !== undefined) throw new Error('仅手动场景支持 settings。');
  if (typeof args.name !== 'string' || !args.name.trim() || args.name.length > 100 ||
      !Array.isArray(args.actions) || !args.actions.length || args.actions.length > 64 || automatic !== Boolean(args.trigger)) {
    throw new Error('Invalid scene name, trigger or actions.');
  }
  const name = args.name.trim();
  const timeZone = args.timeZone ?? 'Asia/Shanghai';
  new Intl.DateTimeFormat('en', { timeZone });
  const triggerRefs = Array.isArray(args.trigger) ? args.trigger : [args.trigger];
  const conditionRefs = args.conditions ?? [];
  if ((args.elseActions || args.conditionMode) && !conditionRefs.length) {
    throw new Error('请为条件分支选择至少一个状态条件。');
  }
  const refs = [...args.actions, ...(args.elseActions ?? []), ...conditionRefs, ...triggerRefs.filter(t => t?.type === 'device')];
  const ids = new Set(refs.filter(ref => !Object.hasOwn(ref, 'sceneId') && !Object.hasOwn(ref, 'roomLight')).map(ref => ref.did));
  const catalogs = new Map();
  for (const did of ids) {
    const catalog = await catalogue(account, home, did);
    catalogs.set(did, catalog);
    if (!catalogs.has(catalog.device.did)) catalogs.set(catalog.device.did, catalog);
    const panelDid = String(catalog.device.did).replace(/\.s\d+$/, '');
    if (!catalogs.has(panelDid)) catalogs.set(panelDid, catalog);
  }
  const scenes = await listScenes(account, home);
  let devices;
  if (refs.some(ref => Object.hasOwn(ref, 'roomLight')) && typeof account.client.listDevices === 'function') {
    devices = await account.client.listDevices(home.homeId);
  }
  const actionGroup = list => ({ mode: 1, actions: list.map((ref,i) => Object.hasOwn(ref, 'sceneId')
    ? sceneCall(ref, i, scenes) : Object.hasOwn(ref, 'roomLight') ? wireRoomLight(ref, i, home)
    : wireAction(catalogs.get(ref.did), ref, i, home.ownerUid)) });
  const triggers = triggerRefs.map((ref,i) => ({ ...wireTrigger(ref, catalogs, timeZone), order: i + 1 }));
  const conditions = conditionRefs.map((ref,i) => {
    const catalogue = catalogs.get(ref.did);
    const card = catalogue.conditions.get(ref.cardId);
    if (!card) throw new Error('状态条件卡已变化，请重新读取 scene.cards。');
    return wireCondition(card, catalogue.device, ref, i);
  });
  const base = {
    scene_id: '0', home_id: home.homeId, owner_uid: home.ownerUid, name, type: 0, local_dev: '',
    enable: true, enable_push: false, common_use: false, sub_usIds: [], no_record_log: false, parent_usId: '0',
    scene_id_v1: '0', room_id: '0', common_used_roomIds: [], tags: {}, extra: null, icon_url: '', enable_consist: false,
    scene_version: 0, temporary: false, data_type: 0, hm_extra_info: null, template_id: '0', value_format: 1,
    scene_trigger: { express: 1, triggers }, scene_condition: { express: args.conditionMode === 'any' ? 1 : 0, conditions },
    scene_else_action: args.elseActions ? actionGroup(args.elseActions) : null, scene_action: actionGroup(args.actions),
    timewindow: timeWindow(args.activeWindow, timeZone),
  };
  const body = args.settings ? applySettings(base, args.settings, home) : base;
  const kind = automatic ? 'automation' : 'manual';
  const settings = args.settings ? readSettings(body) : undefined;
  const plan = { home, kind, body, catalogs, scenes, settings, devices, compare: compareWith(body) };
  return { ...plan, duplicates: await findDuplicates(account, plan) };
}

async function sendEdit(account, home, body) {
  const uid = await account.getActorUid();
  if (!uid) throw new Error('Account identity unavailable. Sign in again.');
  return writeOnce(() => account.transport.request(service + 'Edit', {
    ...body, home_id: home.homeId, owner_uid: home.ownerUid, uid,
  }, { mutation: true }));
}

async function submitScene(account, { home, kind, body, scenes, duplicates, compare, settings }) {
  if (duplicates.length) {
    throw Object.assign(new Error('A scene with this name or behavior already exists. Inspect it with scene.get.'),
      { code: 'DUPLICATE_SCENE', duplicates });
  }
  const ack = await sendEdit(account, home, body);
  const id = ack?.scene_id ?? ack?.data?.scene_id;
  const ackId = sceneIdentity(id) && /^[1-9]\d*$/.test(String(id)) ? String(id) : undefined;
  const { name } = body;
  const result = { homeId: home.homeId, name, kind };
  const previousIds = new Set(scenes.map(scene => scene.sceneId));
  let differences = [];
  const verifiedId = await readBack(async () => {
    const current = await listScenes(account, home);
    const matches = current.filter(scene => ackId ? scene.sceneId === ackId : scene.name === name && scene.kind === kind);
    if (matches.length !== 1) return;
    const [summary] = matches;
    const { sceneId } = summary;
    if (!/^[1-9]\d*$/.test(sceneId) || previousIds.has(sceneId) ||
        current.filter(scene => scene.sceneId === sceneId).length !== 1) return;
    const row = (await definitions(account, home)).get(sceneId);
    if (!row) return;
    differences = compare(row);
    if (settings) differences.push(...settingsDifferences(settings, readSettings(row)));
    if (summary.kind !== kind) differences.push('kind');
    // 新建场景 room_id 为 '0'，两接口名称一致；仍按展示名换算，兼容云端建后自动归属房间的情况。
    if (summary.name !== name || (row.name != null && row.name !== name && displayName(row, home, name) !== row.name)) differences.push('name');
    if (![true, 1, '1'].includes(row.enable)) differences.push('enabled');
    if (!differences.length) return sceneId;
  });
  if (verifiedId) return { ...result, sceneId: verifiedId, status: 'confirmed', confirmed: true, readback: 'matched' };
  if (ackId && !previousIds.has(ackId)) {
    return { ...result, sceneId: ackId, status: 'accepted', confirmed: false,
      readback: differences.length ? 'mismatch' : 'unavailable', differences,
      message: '米家已返回场景 ID，尚未确认配置一致。请用 scene.get 核对，勿重复创建。' };
  }
  throw unconfirmed('未能确认场景创建结果，请用 scene.list 和 scene.get 核对，勿重复创建。');
}

async function updateScene(account, args, preview) {
  const { homeId, sceneId, name, version } = args;
  const home = await resolveHome(account, homeId);
  const current = await readScene(account, home, sceneId);
  // scene.update 只改手动场景；自动化走 automation.update（触发/条件/动作语义不同）。
  if (current.summary.kind !== 'manual') {
    throw Object.assign(new Error('只能编辑手动场景；自动化请用 automation.update。'), { code: 'INVALID' });
  }
  if (!current.version || version !== current.version || current.summary.name !== name) {
    throw Object.assign(new Error('手动场景已变化或无法安全编辑，请用 scene.get 重新核对。'), { code: 'SCENE_SETTINGS_CHANGED' });
  }
  const edited = applySettings(current.row, args.settings ?? {}, home);
  // row.name 是展示名（房间页场景带「房间-」前缀），回写前先还原成本名，否则云端会再叠一层前缀。
  edited.name = name;
  if (args.newName !== undefined) {
    edited.name = args.newName.trim();
    if (!edited.name) throw new Error('场景名称不能为空。');
    if (edited.name !== name) {
      // 云端允许同一模板在各房间并存同名场景（展示名不同），本地只在同房间内判重。
      // 读不到定义的场景按冲突处理，避免在未知归属时制造歧义。
      const rows = await definitions(account, home);
      const ownRoom = String(current.row.room_id ?? '');
      const duplicates = current.scenes.filter(s => s.sceneId !== sceneId && s.name.trim().normalize() === edited.name.normalize())
        .filter(s => { const other = rows.get(s.sceneId); return !other || String(other.room_id ?? '') === ownRoom; });
      if (duplicates.length) throw Object.assign(new Error('已有同名场景。'), { code: 'DUPLICATE_SCENE', duplicates });
    }
  }
  // 动作步骤整组替换：keep 引用云端原条目，其余按卡片重新编译。
  const actionChanged = Array.isArray(args.actions);
  if (actionChanged) {
    const existing = section(current.row.scene_action)?.actions ?? [];
    const catalogs = await loadCatalogs(account, home, args.actions);
    const scenes = await listScenes(account, home);
    const items = buildActionList(args.actions, { existing, catalogs, scenes, home });
    // mode / group_id 是 App 的分组语义，重建时不动：只在原组上替换 actions 内容。
    const group = section(current.row.scene_action) ?? {};
    edited.scene_action = encodeLike(current.row.scene_action, { ...group, actions: items });
  }
  const settings = readSettings(edited);
  const changes = settingsDifferences(settings, current.settings);
  if (edited.name !== name) changes.push('name');
  if (actionChanged && actionGroupDifferences(edited.scene_action, current.row.scene_action).length) changes.push('actions');
  const target = { homeId, sceneId, kind: 'manual', name: edited.name };
  if (preview) {
    const before = section(current.row.scene_action)?.actions ?? [];
    return { ...target, status: 'preview', before: { name, settings: current.settings, actions: before },
      settings, changes, ...(actionChanged ? { actions: section(edited.scene_action)?.actions ?? [] } : {}) };
  }
  if (!changes.length) return { ...target, status: 'confirmed', confirmed: true, changed: false, settings, version };

  const ack = await sendEdit(account, home, edited);
  const ackId = ack?.scene_id ?? ack?.data?.scene_id;
  let differences = [];
  const saved = await readBack(async () => {
    const after = await readScene(account, home, sceneId);
    differences = [...settingsDifferences(settings, after.settings),
      ...editDifferences(edited, after.row, home, actionChanged ? ['scene_action'] : [])];
    if (actionChanged) differences.push(...actionGroupDifferences(edited.scene_action, after.row.scene_action));
    if (after.summary.kind !== 'manual') differences.push('kind');
    if (after.summary.name !== edited.name && !differences.includes('name')) differences.push('name');
    if (ackId != null && String(ackId) !== sceneId) differences.push('sceneId');
    if (after.version && !differences.length) return after;
  });
  if (saved) return { ...target, status: 'confirmed', confirmed: true, changed: true, readback: 'matched',
    settings: saved.settings, version: saved.version };
  if (ack == null) throw unconfirmed('未能确认修改结果，请用 scene.get 核对原场景，勿重复修改。');
  return { ...target, status: 'accepted', confirmed: false, readback: differences.length ? 'mismatch' : 'unavailable',
    differences, message: '尚未确认修改结果，请用 scene.get 核对原场景，勿重复修改。' };
}

// Concurrent MCP calls must not both pass the same preflight before Edit.
const writing = new Set();
async function withSceneWrite(homeId, write) {
  if (writing.has(homeId)) {
    throw Object.assign(new Error('该家庭正在保存场景，请稍后核对 scene.list。'), { code: 'SCENE_BUSY' });
  }
  writing.add(homeId);
  try {
    return await write();
  } finally {
    writing.delete(homeId);
  }
}

function createScene(account, args, automatic) {
  return withSceneWrite(args.homeId, async () => submitScene(account, await prepareScene(account, args, automatic)));
}

// 修改已有自动化：触发、条件、动作、生效时段可分别替换，省略的段保持原样。
// 现有条目用 { keep: 序号 } 原样保留，其余按卡片重新编译。
async function updateAutomation(account, args, preview) {
  const { homeId, sceneId, name, version } = args;
  const home = await resolveHome(account, homeId);
  const current = await readScene(account, home, sceneId);
  if (current.summary.kind !== 'automation') throw new Error('只能编辑自动化。');
  if (!current.version || version !== current.version || current.summary.name !== name) {
    throw Object.assign(new Error('自动化已变化或无法安全编辑，请用 scene.get 重新核对。'), { code: 'SCENE_SETTINGS_CHANGED' });
  }
  const timeZone = args.timeZone ?? current.row.timewindow?.time_zone ?? 'Asia/Shanghai';
  new Intl.DateTimeFormat('en', { timeZone });
  const row = current.row;
  const existingActions = section(row.scene_action)?.actions ?? [];
  const existingTriggers = section(row.scene_trigger)?.triggers ?? [];
  const existingConditions = section(row.scene_condition)?.conditions ?? [];
  const triggerRefs = args.trigger === undefined ? null : (Array.isArray(args.trigger) ? args.trigger : [args.trigger]);
  const conditionRefs = args.conditions ?? null;

  const catalogs = await loadCatalogs(account, home, [
    ...(args.actions ?? []), ...(triggerRefs ?? []), ...(conditionRefs ?? []),
  ]);
  // 场景列表在两种情况下需要：新建调用场景动作，或原地改写调用目标。
  const needsScenes = (args.actions ?? []).some(ref => Object.hasOwn(ref, 'sceneId')
    || (Object.hasOwn(ref, 'keep') && ref.sceneId !== undefined));
  const scenes = needsScenes ? await listScenes(account, home) : [];

  const edited = { ...row, app_version: 19, edit_from: 1, value_format: 1 };
  // 展示名还原成本名，避免云端再叠一层房间前缀。
  edited.name = name;
  const changes = [];

  if (args.actions !== undefined) {
    const items = buildActionList(args.actions, { existing: existingActions, catalogs, scenes, home });
    const group = section(row.scene_action) ?? {};
    edited.scene_action = encodeLike(row.scene_action, { ...group, actions: items });
    if (actionGroupDifferences(edited.scene_action, row.scene_action).length) changes.push('actions');
  }
  if (triggerRefs) {
    const items = buildEventList(triggerRefs, existingTriggers, '触发', (ref, index) => wireTrigger(ref, catalogs, timeZone));
    const group = section(row.scene_trigger) ?? {};
    // 多条触发时 express 表示「任一」；单条无此语义，统一按现有值保留。
    const express = items.length > 1 ? (group.express ?? 1) : group.express;
    edited.scene_trigger = encodeLike(row.scene_trigger, { ...group, express, triggers: items });
    if (!isSameSection(edited.scene_trigger, row.scene_trigger)) changes.push('trigger');
  }
  if (conditionRefs) {
    const items = buildEventList(conditionRefs, existingConditions, '条件', (ref, index) => {
      const catalogue = catalogs.get(ref.did);
      const card = catalogue?.conditions.get(ref.cardId);
      if (!card) throw new Error('状态条件卡已变化，请重新读取 scene.cards。');
      return wireCondition(card, catalogue.device, ref, index);
    });
    const group = section(row.scene_condition) ?? {};
    const express = args.conditionMode ? (args.conditionMode === 'any' ? 1 : 0) : (group.express ?? 0);
    edited.scene_condition = encodeLike(row.scene_condition, { ...group, express, conditions: items });
    if (!isSameSection(edited.scene_condition, row.scene_condition)) changes.push('conditions');
  }
  if (args.activeWindow !== undefined) {
    const next = args.activeWindow === null
      ? { from: ALL_DAY_CRON, to: ALL_DAY_CRON, filter: '', extra: '', time_zone: timeZone }
      : timeWindow(args.activeWindow, timeZone);
    edited.timewindow = encodeLike(row.timewindow, next);
    if (!isSameSection(edited.timewindow, row.timewindow)) changes.push('activeWindow');
  }

  const target = { homeId, sceneId, kind: 'automation', name };
  if (preview) {
    return { ...target, status: 'preview', changes,
      before: { triggers: existingTriggers, conditions: existingConditions, actions: existingActions,
        activeWindow: section(row.timewindow) ?? null },
      after: { triggers: section(edited.scene_trigger)?.triggers ?? [], conditions: section(edited.scene_condition)?.conditions ?? [],
        actions: section(edited.scene_action)?.actions ?? [], activeWindow: section(edited.timewindow) ?? null } };
  }
  if (!changes.length) return { ...target, status: 'confirmed', confirmed: true, changed: false, version };

  const ack = await sendEdit(account, home, edited);
  const ackId = ack?.scene_id ?? ack?.data?.scene_id;
  let differences = [];
  const saved = await readBack(async () => {
    const after = await readScene(account, home, sceneId);
    const skip = [];
    for (const [field, key] of [['scene_action', 'actions'], ['scene_trigger', 'trigger'], ['scene_condition', 'conditions'], ['timewindow', 'activeWindow']]) {
      if (!changes.includes(key)) continue;
      if (field === 'scene_action') { differences.push(...actionGroupDifferences(edited.scene_action, after.row.scene_action)); continue; }
      if (!isSameSection(edited[field], after.row[field])) differences.push(key);
    }
    differences.push(...editDifferences(edited, after.row, home, skip));
    if (after.summary.kind !== 'automation') differences.push('kind');
    if (after.summary.name !== name && displayName(after.row, home, name) !== after.row.name) differences.push('name');
    if (ackId != null && String(ackId) !== sceneId) differences.push('sceneId');
    if (after.version && !differences.length) return after;
  });
  if (saved) return { ...target, status: 'confirmed', confirmed: true, changed: true, readback: 'matched', version: saved.version };
  if (ack == null) throw unconfirmed('未能确认修改结果，请用 scene.get 核对原自动化，勿重复修改。');
  return { ...target, status: 'accepted', confirmed: false, readback: differences.length ? 'mismatch' : 'unavailable',
    differences, message: '尚未确认修改结果，请用 scene.get 核对原自动化，勿重复修改。' };
}

// 触发/条件/时段按行为语义比较：云端会重排 id / order / sc_id，逐字段深比较会误判。
function isSameSection(expected, actual) {
  const left = section(expected), right = section(actual);
  const normalize = value => {
    if (value == null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(normalize);
    const { id, order, ...rest } = value;
    return Object.fromEntries(Object.entries(rest).map(([key, item]) => [key, normalize(item)]));
  };
  return isDeepStrictEqual(normalize(left), normalize(right));
}

export const sceneTools = {
  'scene.get': getScene,
  'scene.update.preview': (account, args) => updateScene(account, args, true),
  'scene.update': (account, args) => withSceneWrite(args.homeId, () => updateScene(account, args, false)),
  'automation.update.preview': (account, args) => updateAutomation(account, args, true),
  'automation.update': (account, args) => withSceneWrite(args.homeId, () => updateAutomation(account, args, false)),
  'scene.list': async (account, { homeId }) => listScenes(account, await resolveHome(account, homeId)),
  'scene.cards': async (account, { homeId, did }) => {
    const { actions, triggers, conditions } = await catalogue(account, await resolveHome(account, homeId), did);
    return {
      conditions: [...conditions].map(([cardId, card]) => ({ cardId, ...describeCondition(card) })),
      actions: [...actions].map(([cardId, card]) => {
        if (card.protocol === 1) return { cardId, name: card.name, channel: card.channel, value: [card.channel, card.state] };
        const { name, value, range, siid, piid, aiid, fields } = card;
        return {
          cardId, name, siid, ...(piid ? { piid } : { aiid }), ...(range ? { range } : value !== undefined ? { value } : {}),
          ...(fields?.length ? {
            inputs: fields.filter(field => !Object.hasOwn(field, 'fixed')).map(({ property, textLimit }) =>
              textLimit ? { ...property, minLength: 1, maxLength: textLimit } : property),
            fixedInputs: fields.filter(field => Object.hasOwn(field, 'fixed')).map(({ property, fixed }) => ({ piid: property.piid, value: fixed })),
          } : {}),
        };
      }),
      triggers: [...triggers].map(([cardId, { name, key, value, range, unit, operator }]) => ({
        cardId, name, key, ...(range ? { range, unit, operator } : { value }),
      })),
    };
  },
  'scene.preview': async (account, args) => describePlan(await prepareScene(account, args, false), args),
  'automation.preview': async (account, args) => describePlan(await prepareScene(account, args, true), args),
  'scene.create': (account, args) => createScene(account, args, false),
  'automation.create': (account, args) => createScene(account, args, true),
  'scene.run': (account, { homeId, sceneId }) => account.client.runScene(sceneId, homeId),
  ...geekTools,
};
