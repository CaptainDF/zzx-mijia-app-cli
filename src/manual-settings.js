import { isDeepStrictEqual } from 'node:util';
import { section } from './scene-review.js';

// Mi Home presets used by the delivery workbench. Never accept arbitrary URLs.
const directory = 'https://cnbj1.fds.api.xiaomi.com/scenetemplate/user_scene/';
const icons = new Map(Object.entries({
  home: 'b_home', door: 'e_door', lighton: 'q_lighton', lightoff: 't_lightoff',
  sun: 'v_sun', moon: 'p_moon', night: 's_moonover', video: 'x_video', rice: 'j_rice',
  music: 'i_music', book: 'ze_book', curtain: 'w_curtainclose', clouds: 'za_clouds',
  time: 'r_time', device: 'h_device', batch: 'a_batch', automation: 'm_automation', default: '',
}).map(([key, file]) => [key, file ? directory + file + '.png' : '']));

// 只读导出：供界面按 key 取图标文件名（不含域名，便于本地静态托管）。
export function iconCatalog() {
  return Object.fromEntries([...icons].map(([key, url]) => [key, url ? url.slice(url.lastIndexOf('/') + 1) : '']));
}

// 只读导出：按云端 icon_url 反查预设 key；非预设地址返回 null（可能是自定义上传，不外泄）。
export function presetIconKey(url) {
  if (typeof url !== 'string' || !url) return null;
  return [...icons].find(([, preset]) => preset === url)?.[0] ?? null;
}

export const settingsSchema = {
  type: 'object', minProperties: 1, additionalProperties: false,
  description: '手动场景设置。修改时省略的字段保留原值。',
  properties: {
    display: {
      type: 'object', minProperties: 1, additionalProperties: false,
      properties: {
        wholeHome: { type: 'boolean', description: '是否在全屋页显示，独立于具体房间。' },
        roomIds: { type: 'array', items: { type: 'string', pattern: '^[1-9][0-9]*$' },
          description: '替换显示的房间页，使用同一家庭 home.list 中的房间 ID，[] 清空。' },
      },
    },
    aliases: { type: 'array', items: { type: 'string', minLength: 1 },
      description: '替换全部小爱自定义语音别名，每项填唤醒词后的短语，[] 清空。' },
    enablePush: { type: 'boolean', description: '是否开启执行结果通知。' },
    iconKey: { type: 'string', enum: [...icons.keys()], description: '米家预设图标，default 恢复默认。' },
  },
};

const roomSet = ids => [...new Set(ids.map(String))].sort();
const encodeLike = (raw, value) => typeof raw === 'string' ? JSON.stringify(value) : value;

// GetSceneList 的 name 是展示名：所属房间（room_id）非空时云端会拼上「房间名-」。
// 存储本名以 GetSimpleSceneList 为准；还原不出展示名时返回 null，调用方按不可编辑处理。
export function displayName(row, home, name) {
  const roomId = String(row?.room_id ?? '');
  if (!roomId || roomId === '0') return name;
  const room = (home?.rooms ?? []).find(item => String(item.id) === roomId);
  return room?.name ? `${room.name}-${name}` : null;
}

function decode(raw) {
  const value = section(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无法完整读取手动场景。');
  return value;
}

function manualTrigger(row) {
  const group = decode(row.scene_trigger);
  const trigger = group.triggers?.[0];
  if (!Array.isArray(group.triggers) || group.triggers.length !== 1 ||
      trigger?.src !== 'user' || trigger.key !== 'user.click') throw new Error('仅支持手动点击场景。');
  const extra = trigger.extra_json == null || trigger.extra_json === '' ? {} : decode(trigger.extra_json);
  const voice = extra.voice_alias == null ? { use_title: 1 } : decode(extra.voice_alias);
  const aliases = voice.alias ?? [];
  if (!Array.isArray(aliases) || aliases.some(a => typeof a !== 'string')) throw new Error('无法完整读取语音别名。');
  return { group, trigger, extra, voice, aliases };
}

export function readSettings(row) {
  try {
    const { aliases } = manualTrigger(row);
    const ids = row.common_used_roomIds ?? [];
    if (!Array.isArray(ids) || ids.some(id => !(typeof id === 'string' || Number.isSafeInteger(id)) || !/^[1-9]\d*$/.test(id)) ||
        [row.common_use, row.enable_push].some(flag => flag != null && typeof flag !== 'boolean')) return null;
    const iconKey = [...icons].find(([, url]) => url === (row.icon_url ?? ''))?.[0] ?? null;
    return { display: { wholeHome: row.common_use === true, roomIds: roomSet(ids) },
      aliases, enablePush: row.enable_push === true, iconKey };
  } catch { return null; }
}

// 语音入口的音箱范围（只读）。语义经实测确认：
// voice_alias.dids 是**排除名单**——is_allow:false 表示明确禁止该音箱，
// 未出现在 dids 里的音箱即允许。实测证据：主卧-晚安 dids 列了客厅/次卧/未知设备，
// 缺席的正是被授权的主卧音箱；次卧-晚安反之。extra_json 为 null 表示从未配置过语音。
// 放在顶层而非 settings 里：settings 会被原样回传给 scene.update，而其 schema 禁止额外字段。
export function readVoiceAccess(row) {
  try {
    const group = decode(row.scene_trigger);
    const trigger = group.triggers?.[0];
    if (group.triggers?.length !== 1 || trigger?.src !== 'user' || trigger.key !== 'user.click') return null;
    if (trigger.extra_json == null || trigger.extra_json === '') return { configured: false, aliases: [], blockedVoiceDeviceIds: [] };
    const voice = decode(decode(trigger.extra_json).voice_alias);
    const aliases = voice?.alias ?? [];
    if (!Array.isArray(aliases) || aliases.some(a => typeof a !== 'string')) return null;
    const dids = voice?.dids ?? [];
    if (!Array.isArray(dids)) return null;
    const blocked = dids.filter(entry => entry?.is_allow === false)
      .map(entry => String(entry.voice_dev_id));
    // 允许列表里的显式授权项（若云端出现），如实保留，不猜测其与排除名单的优先级。
    const allowed = dids.filter(entry => entry?.is_allow === true).map(entry => String(entry.voice_dev_id));
    return {
      configured: true, aliases,
      blockedVoiceDeviceIds: [...new Set(blocked)].sort(),
      ...(allowed.length ? { allowedVoiceDeviceIds: [...new Set(allowed)].sort() } : {}),
    };
  } catch { return null; }
}

function normalizeAlias(value) {
  const phrase = value.trim().replace(/^小爱同学[，,、。！!\s]*/u, '').trim();
  if (!phrase || /[\u0000-\u001f]/.test(phrase)) throw new Error('请在唤醒词后填写完整短语，每项一条。');
  return phrase;
}

export function applySettings(row, settings, home) {
  // Without the app version and edit source the service can silently drop room pages.
  const edited = { ...row, app_version: 19, edit_from: 1, value_format: 1 };
  const { display, aliases, enablePush, iconKey } = settings;
  if (display?.wholeHome !== undefined) edited.common_use = display.wholeHome;
  if (display?.roomIds !== undefined) {
    const ids = roomSet(display.roomIds);
    if (ids.some(id => id === home.homeId || home.rooms?.filter(room => room.id === id).length !== 1)) {
      throw new Error('请从 home.list 选择当前家庭的有效房间。');
    }
    edited.common_used_roomIds = ids;
  }
  if (aliases !== undefined) {
    const { group, trigger, extra, voice } = manualTrigger(row);
    const nextVoice = { ...voice, alias: [...new Set(aliases.map(normalizeAlias))] };
    const nextExtra = { ...extra, voice_alias: encodeLike(extra.voice_alias, nextVoice) };
    const nextTrigger = { ...trigger, extra_json: encodeLike(trigger.extra_json, nextExtra) };
    edited.scene_trigger = encodeLike(row.scene_trigger, { ...group, triggers: [nextTrigger] });
  }
  if (enablePush !== undefined) edited.enable_push = enablePush;
  if (iconKey !== undefined) edited.icon_url = icons.get(iconKey);
  return edited;
}

export function settingsDifferences(expected, current) {
  if (!current) return ['settings'];
  return Object.keys(expected).filter(key => !isDeepStrictEqual(expected[key], current[key])).map(key => 'settings.' + key);
}

// Existing scenes can contain actions and trigger extensions outside our card catalogue.
// Compare the full saved sections, including use_title and unknown fields.
// 本名存于 GetSimpleSceneList；GetSceneList 的 name 是按所属房间拼出的展示名，两者按 displayName 换算。
// skip：交由调用方按语义比对的段（动作列表含云端生成的 id/group_id/sa_id，逐字段深比较会误判）。
export function editDifferences(edited, actual, home, skip = []) {
  const differences = ['enable','enable_consist','room_id','icon_url'].filter(key => edited[key] !== actual[key]);
  if (edited.name !== actual.name && displayName(actual, home, edited.name) !== actual.name) differences.push('name');
  for (const key of ['scene_action','scene_else_action','scene_condition','scene_trigger','timewindow']) {
    if (skip.includes(key)) continue;
    if (edited[key] === actual[key]) continue;
    if (!isDeepStrictEqual(section(edited[key]), section(actual[key]))) differences.push(key);
  }
  return differences;
}
