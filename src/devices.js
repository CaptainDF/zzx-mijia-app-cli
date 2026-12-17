import { readBack, unconfirmed, writeOnce } from './write-confirmation.js';

const homeId = { type: 'string', pattern: '^[0-9]+$', description: 'home.list 返回的家庭 ID' };
const did = { type: 'string', minLength: 1, description: 'device.list 返回的设备 ID' };
const iid = { type: 'integer', minimum: 1 };
const scalar = { anyOf: [{ type: 'boolean' }, { type: 'number' }, { type: 'string' }] };
const deviceFields = { homeId, did };
const propertyFields = { ...deviceFields, siid: iid, piid: iid };

function tool(description, properties, required = Object.keys(properties)) {
  return { description, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

export const deviceSchemas = {
  'home.list': tool('列出扫码账号可访问的家庭和房间；每个房间附带房间下的设备与通道 ID（dids，可用于房间灯组动作的排除列表）。', {}),
  'device.list': tool('列出指定家庭的设备，按房间、名称和型号定位设备。', { homeId }),
  'device.spec': tool('查看该设备的 MIoT 属性、读写权限、取值范围和动作参数。', deviceFields),
  'device.get': tool('读取一个设备属性。source 可选择自动、设备实时值或云缓存。', {
    ...propertyFields, source: { enum: ['auto', 'device', 'cache'] }
  }, Object.keys(propertyFields)),
  'device.set': tool('写入 MIoT 属性，可读属性自动从设备回读。只写属性仅返回受理状态。', {
    ...propertyFields, value: scalar
  }),
  'device.action': tool('调用一个 MIoT 动作，inputs 按规格顺序提供各参数的值。', {
    ...deviceFields, siid: iid, aiid: iid, inputs: { type: 'array', items: scalar }
  }, ['homeId', 'did', 'siid', 'aiid']),
  'device.rename': tool('修改米家 APP 中的设备名称，并从家庭清单读回名称。', {
    ...deviceFields, name: { type: 'string', minLength: 1, maxLength: 64 }
  }),
  'device.move': tool('调整同一家庭内设备所属的房间并回读。目标已满足时跳过写入。', {
    ...deviceFields,
    roomId: { type: 'string', description: 'home.list 返回的目标房间 ID，空字符串表示默认房间。' },
    fromRoomId: { type: 'string', description: '可选，device.list 的原房间 ID，默认房间填空字符串。原房间变化时停止。' }
  }, ['homeId', 'did', 'roomId'])
};

function deviceSelector({ homeId, did }) {
  if (typeof homeId !== 'string' || !/^\d+$/.test(homeId) || typeof did !== 'string' || !did.trim()) {
    throw new Error('请使用 home.list 和 device.list 返回的家庭 ID 和设备 ID。');
  }
  return { homeId, did };
}

function summary(device) {
  const result = { homeId: device.home_id, did: device.did, name: device.name, model: device.model };
  if (device.room_id !== undefined) result.roomId = device.room_id;
  if (device.room !== undefined) result.room = device.room;
  if (device.isOnline !== undefined) result.online = device.isOnline;
  return result;
}

function isEmptyList(value) {
  return Array.isArray(value) && !value.length;
}

// Some empty households send a null device page. Keep the membership evidence
// discarded by the SDK's home schema, so incomplete listings still surface as errors.
export function inventoryTransport(transport) {
  const vacant = new Map();
  return {
    getSpec: type => transport.getSpec(type),
    async request(path, params, options) {
      const reply = await transport.request(path, params, options);
      if (path === '/v2/homeroom/gethome_merged') {
        vacant.clear();
        for (const home of Array.isArray(reply?.homelist) ? reply.homelist : []) {
          if (home?.id != null && Number.isSafeInteger(home.uid) && isEmptyList(home.dids) &&
              (home.temp_dids == null || isEmptyList(home.temp_dids)) && !home.car_did &&
              Array.isArray(home.roomlist) && home.roomlist.every(room => room && (room.dids === null || isEmptyList(room.dids)))) {
            vacant.set(String(home.id), home.uid);
          }
        }
      }
      if (path !== '/home/home_device_list' || Array.isArray(reply?.device_info)) return reply;
      if (reply?.device_info === null && reply.has_more === false && (reply.max_did === undefined || reply.max_did === '') &&
          reply.home_info == null && params.start_did === '' && Number.isSafeInteger(params.home_owner) &&
          vacant.get(String(params.home_id)) === params.home_owner) {
        return { ...reply, device_info: [] };
      }
      throw Object.assign(new Error('米家返回的设备清单不完整。'), { code: 'SCHEMA' });
    }
  };
}

// Saved scenes must be checked before submission. Direct device calls also
// receive the SDK's own validation at dispatch time.
export function assertPropertyValue(property, value) {
  const { format, valueList, valueRange } = property;
  const integer = /^(u?)int(8|16|32|64)?$/.exec(format);
  let valid;
  if (integer) {
    const bits = Number(integer[2] || 32);
    const limit = 2 ** (integer[1] ? bits : bits - 1);
    valid = Number.isSafeInteger(value) && value >= (integer[1] ? 0 : -limit) && value < limit;
  } else if (format === 'float' || format === 'double') {
    valid = Number.isFinite(value);
  } else {
    valid = (format === 'bool' && typeof value === 'boolean') || (format === 'string' && typeof value === 'string');
  }
  if (!valid) throw new Error(`属性值与 MIoT 格式 ${format} 不符。`);
  if (valueList?.length && !valueList.some(option => option.value === value)) {
    throw new Error('属性值不在设备规格的枚举中。');
  }
  if (valueRange) {
    const [min, max, step] = valueRange;
    if (typeof value !== 'number' || value < min || value > max) throw new Error('属性值超出设备规格范围。');
    if (step > 0) {
      const position = (value - min) / step;
      if (Math.abs(position - Math.round(position)) > 1e-7) throw new Error('属性值与设备规格的步长不符。');
    }
  }
}

async function rename({ client, transport }, args) {
  const target = deviceSelector(args);
  const { name } = args;
  if (typeof name !== 'string' || !name || name.trim() !== name || [...name].length > 64 || /[\u0000-\u001f\u007f]/u.test(name)) {
    throw new Error('设备名称须为 1–64 个字符，且不能含控制字符或首尾空白。');
  }
  client.clearCache();
  const existing = await client.resolveDevice(target);
  if (existing.name === name) return { ...target, name, changed: false, confirmed: true };

  await writeOnce(() => transport.request('/device/rename', {
    did: target.did, newName: name, is_group: false, app_version: 1
  }, { mutation: true }));
  const confirmed = await readBack(async () => {
    client.clearCache();
    return (await client.resolveDevice(target)).name === name;
  });
  if (confirmed) return { ...target, name, changed: true, confirmed: true };
  client.clearCache();
  throw unconfirmed('尚未从米家读回新名称。请用 device.list 核对设备当前名称。');
}

async function placement(client, target, roomId) {
  client.clearCache();
  const homes = (await client.listHomes()).filter(home => home.id === target.homeId);
  const home = homes[0];
  if (homes.length !== 1 || !Number.isSafeInteger(home.uid) || home.uid <= 0 || !Array.isArray(home.roomlist)) {
    throw new Error('无法核对家庭和房间，请重新读取 home.list。');
  }
  const rooms = home.roomlist;
  if (roomId !== '' && (roomId === home.id || rooms.filter(room => room.id === roomId).length !== 1)) {
    throw new Error('请选择当前家庭的唯一目标房间。');
  }
  const device = await client.resolveDevice(target);
  if (device.home_id !== target.homeId || device.did !== target.did) throw new Error('设备不属于所选家庭。');
  const matches = rooms.filter(room => room.dids?.includes(target.did));
  const current = matches[0]?.id ?? '';
  if (matches.length > 1 || (device.room_id != null && device.room_id !== current)) {
    throw new Error('设备房间归属冲突，请在米家 App 中核对。');
  }
  return { owner: home.uid, roomId: current, room: matches[0]?.name ?? '默认房间' };
}

async function move({ client, transport }, args) {
  const target = deviceSelector(args);
  const { roomId, fromRoomId } = args;
  const before = await placement(client, target, roomId);
  const result = { ...target, previousRoomId: before.roomId, roomId, confirmed: true };
  if (before.roomId === roomId) return { ...result, room: before.room, changed: false };
  if (fromRoomId !== undefined && before.roomId !== fromRoomId) {
    throw new Error('设备所在房间已变化，请用 device.list 重新核对。');
  }
  // Mi Home uses the home ID for devices outside all named rooms.
  await writeOnce(() => transport.request('/homeroom/bind_device_to_room', {
    id: roomId || target.homeId, did: target.did, home_owner: before.owner
  }, { mutation: true }));
  const after = await readBack(async () => {
    const current = await placement(client, target, roomId);
    return current.owner === before.owner && current.roomId === roomId && current;
  });
  if (after) return { ...result, room: after.room, changed: true };
  client.clearCache();
  throw unconfirmed('尚未确认换房结果，请用 device.list 核对设备所在房间，勿重复提交。');
}

async function setProperty({ client }, args) {
  const target = deviceSelector(args);
  const property = { siid: args.siid, piid: args.piid };
  const spec = await client.deviceSpec(target);
  const entry = spec.properties.find(p => p.siid === property.siid && p.piid === property.piid);
  const ack = await writeOnce(() => client.setProperty(target, property, args.value));
  if (!entry?.access.includes('read')) {
    if (!ack) throw unconfirmed('只写属性未收到明确回执，请核对设备状态，勿重复提交。');
    return { ...ack, status: 'accepted', confirmed: false, readback: 'not_readable' };
  }
  let mismatch = false;
  const observed = await readBack(async () => {
    const current = await client.getProperty(target, property, { source: 'device' });
    if (!current.confirmed) return;
    if (current.value === args.value) return current;
    mismatch = true;
  });
  if (!observed) {
    const reason = mismatch ? '设备实时值与目标值不一致' : '暂时无法读到设备实时值';
    throw unconfirmed(reason + '，请用 device.get 指定 source 为 device 核对，勿重复提交。');
  }
  return { ...ack, ...target, ...property, status: 'ok', confirmed: true, value: observed.value, readback: 'matched' };
}

export const deviceTools = {
  async 'home.list'({ client }) {
    const homes = await client.listHomes();
    return homes.map(({ id, name, roomlist = [] }) => ({
      homeId: id, name,
      rooms: roomlist.map(room => ({
        roomId: room.id, name: room.name,
        dids: Array.isArray(room.dids) ? room.dids.map(String) : []
      }))
    }));
  },
  async 'device.list'({ client }, { homeId }) {
    if (typeof homeId !== 'string' || !/^\d+$/.test(homeId)) throw new Error('请指定家庭 ID。');
    return (await client.listDevices(homeId)).map(summary);
  },
  async 'device.spec'({ client }, args) {
    const { device, specType, properties, actions } = await client.deviceSpec(deviceSelector(args));
    return { device: summary(device), specType, properties, actions };
  },
  'device.get'({ client }, args) {
    return client.getProperty(deviceSelector(args), { siid: args.siid, piid: args.piid }, { source: args.source ?? 'auto' });
  },
  'device.set': setProperty,
  'device.action'({ client }, args) {
    return client.action(deviceSelector(args), { siid: args.siid, aiid: args.aiid, inputs: args.inputs ?? [] });
  },
  'device.rename': rename,
  'device.move': move
};
