<p align="center">
  <img src="assets/zhizhuangxia-logo.png" alt="智装侠" width="420">
</p>

# zzx-mijia-app-cli

## ZZX·米家APP设备管理+APP自动化远程调试+极客版自动化编写

米家扫码授权后，通过 AI Agent 用自然语言管理家庭设备与云端属性、查看和运行米家 App 场景，创建或排查自动化。家中有兼容中枢时，也可读取和编写极客版自动化规则。

## 更新内容

### v0.1.4 · 手动场景属性编辑 · 2026-12-13

- 可分别设置手动场景在“全屋”和各房间页的显示位置。取消“全屋”时可保留已选房间，场景动作不变。
- 支持修改小爱语音别名、执行结果通知、米家预设图标和场景名称。创建手动场景时也能设置这些属性。
- 支持只读预览修改。保存前核对家庭、场景 ID、原名称和版本，设置相同时跳过写入。保存后按原 ID 回读设置和动作。

### v0.1.3 · 设备管理与调试可靠性 · 2026-12-13

- 本机凭证加密改为可选，默认推荐加密。已加密的凭证升级后保持加密，切换到明文保存需验证原口令。
- 同一系统用户和配置目录下的 CLI 与 MCP 共享解锁状态。解锁后 12 小时自动锁定，使用期间不续期。支持查看到期时间和提前锁定。
- 支持把设备移到同一家庭的其他房间或移回默认房间。换房后重新读取设备清单，已在目标房间时跳过写入。
- 支持只读预览手动场景和 App 自动化，核对设备、触发条件、动作顺序、延时、否则分支和生效时段。
- 写入可读属性后查询设备实时值。创建场景或自动化后回读云端配置，区分已确认、已受理但未确认和结果未知。回读时只重试查询。
- 创建前检查同一家庭中是否已有同名场景，或同类型、同配置的规则。发现重复时停止创建，返回已有场景的名称、ID 和重复原因。
- 修复终端扫码等待提前超时的问题，二维码仍有效时继续等待一次。修复 CLI 在本机没有米家凭证时无法发现局域网中枢的问题。
- 修复部分浏览器在本机提交加密口令时出现 `Request rejected` 的问题，保留同源校验。
- 修复扫码成功后，浏览器的空闲连接可能导致 MCP 一直等待登录结果的问题。

### v0.1.2 · 2026-12-12

- 本地米家凭证和待扫码数据改为口令加密保存；CLI 隐藏输入口令，MCP 通过本机页面解锁，并在首次解锁时迁移旧版明文文件。
- 升级 `@eyaeya/xgg-core` 至 3.3.0，修正扫码登录顺序，先启动授权长轮询再展示二维码，并更新依赖锁文件。
- 增加开源项目鸣谢，列出核心依赖及隧道客户端来源。

### v0.1.1 · 2026-12-10

- 中枢内网穿透：优先从米家设备清单读取中枢 MIoT IP 并验证局域网可达性，信息不足时扫描局域网；选择后可创建、查询和关闭 Cloudflare Quick Tunnel。
- 扫码登录改进：MCP 返回 PNG 二维码；客户端不显示图片时，可打开网页查看二维码图片。

## 一句话交给其他 Agent

> 请克隆 `https://github.com/ZZX-Cui/zzx-mijia-app-cli.git`，阅读项目根目录的 `AGENTS.md`，安装依赖，然后按我的自然语言需求通过 CLI 或 MCP 管理米家设备、编写自动化或给中枢开内网穿透。需要操作米家账号时引导我扫码授权。

## 开始使用

需要 Node.js 20.11 或以上版本，以及中国大陆区米家账号。首次登录时按回车选择加密（推荐），设置至少 12 个字符的口令。也可以输入 `n` 选择明文保存。选好后，用米家 App 扫描二维码并确认授权。

```sh
git clone https://github.com/ZZX-Cui/zzx-mijia-app-cli.git
cd zzx-mijia-app-cli
npm ci
node bin/mivibe.js login
```

授权后，在能访问项目目录的 Agent 中提出需求，例如“每天晚上十点关闭书房风扇”或“温度超过 28 度时打开书房风扇”。Agent 会先查询家庭、设备型号和该设备支持的动作，再根据目标创建规则或控制设备。

| 功能 | 示例 |
| --- | --- |
| 设备管理与云端属性修改 | 把书房风扇调到二档。 |
| 设备换房 | 把客厅的落地灯移到书房，确认它现在在哪个房间。 |
| 场景和自动化预览 | 预览每天晚上十点关书房灯的自动化，看看家里是否已有相同规则。 |
| 米家 App 自动化远程查看与运行 | 查看“睡前关闭”的自动化配置，然后运行“晚安”场景。 |
| 创建 App 自动化或场景 | 温度超过 28 度时打开书房风扇。 |
| 修改手动场景 | 把“客厅观影”放到客厅和玄关页，取消全屋显示，保留原有别名并加一句“看电影”。 |
| 极客版自动化 | 用极客版中枢每天早上七点打开客厅插座。 |
| 极客版网页内网穿透 | 帮我开一个中枢网关的内网穿透。 |

支持的设备动作和状态条件以米家云端返回的设备型号能力为准。极客版功能需要家庭中已有兼容且开启极客模式的中枢。

## 凭证保存与解锁

保存方式同时适用于本机的米家登录凭证和待扫码数据。升级后，原有加密文件继续使用原口令。旧版明文文件首次使用时可选择加密或保留明文。

| 操作 | 终端命令 | MCP 工具 |
| --- | --- | --- |
| 查看保存方式、解锁状态和到期时间 | `node bin/mivibe.js encryption` | `account_storage` |
| 开启加密，转换已有明文文件 | `node bin/mivibe.js encryption on` | `account_encryption` 传入 `{"enabled":true}` |
| 关闭加密，验证原口令后改存明文 | `node bin/mivibe.js encryption off` | `account_encryption` 传入 `{"enabled":false}` |
| 提前锁定并保留加密凭证 | `node bin/mivibe.js lock` | `account_lock` |
| 查看米家授权状态 | `node bin/mivibe.js status` | `account_status` |
| 退出并删除本机凭证，重置保存方式 | `node bin/mivibe.js logout` | `account_logout` |

**加密模式**下，口令在终端隐藏输入或通过本机页面输入。解锁后，同一系统用户、同一配置目录下的 CLI 和 MCP 共享解锁状态，**从解锁成功起计 12 小时**，后续调用不延长有效期。到期、手动锁定、后台进程退出或电脑重启后，需要重新输入口令。只要米家授权仍有效，就无需重新扫码。

程序不保存口令，解密密钥由本机后台进程保存在内存中。`account.json.session` 包含连接该进程的临时令牌，请勿分享或同步。解锁期间，同一系统用户下能访问该令牌的其他程序也可能使用凭证。用完可提前锁定。加密口令与小米账号密码无关，忘记口令后可用 `logout` 删除本机凭证并重新扫码。

**明文模式**无需口令，也无法手动锁定。能读取文件的人或程序可以直接使用其中的凭证。重新开启加密不会清除旧备份或磁盘快照中的明文副本。

## 换房与场景调试

用 `home.list` 获取目标房间 ID，用 `device.list` 找到设备和原房间。以下示例中的 ID 和卡片编号需要替换为查询结果。

```sh
node bin/mivibe.js call device.move '{"homeId":"100","did":"示例设备ID","fromRoomId":"10","roomId":"20"}'
node bin/mivibe.js call automation.preview '{"homeId":"100","name":"晚间关灯","trigger":{"type":"daily","at":"22:00"},"actions":[{"did":"示例设备ID","cardId":"关灯卡片ID"}]}'
```

`device.move` 的 `roomId` 填空字符串可移回默认房间。建议传入 `fromRoomId`，防止覆盖其他人刚做的调整。若设备已经在目标房间，返回 `changed: false`。

`scene.preview` 和 `automation.preview` 与对应的创建工具使用相同参数。预览会读取米家数据，不会保存或执行场景。用 `scene.cards` 查动作卡片，预览后查看 `canCreate` 和 `duplicates`。确认需要创建时，把同一组参数传给 `scene.create` 或 `automation.create`。创建时会再次检查重复项，发现同名或配置相同的规则会返回 `DUPLICATE_SCENE`。

`scene.cards` 的动作卡片分三种：固定属性卡（`{cardId, name, siid, piid, value}`）、带参数的设备动作卡（含 `inputs`）和厂商指令卡（如 lumi 面板的 `toggle_ctrl_neutral`：`{cardId, name, channel, value}`，用 `channel` 区分左/中/右键）。厂商指令卡会被 `scene.create` / `automation.create` 按 App 原生结构写回（`protocol_type: 1` + 原始 `sa_id` + `value: [channel, on|off|toggle]`），用父面板 did 落库；用通道 did（`<面板>.sN`）调用 `scene.cards` 时只返回该通道对应的厂商卡片。

`actions` 除设备卡片 `{did, cardId}` 和引用手动场景 `{sceneId}` 外，还支持房间灯组动作：`{"roomLight":{"roomId":"11","command":"close"}}` / `{"roomLight":{"roomId":"11","command":"open","excludeDids":["<通道did>"],"delaySeconds":1}}`，作用于该房间「照明（灯光和开关）」灯组。房间下的设备与通道 did 取 `home.list` 的 `rooms[].dids`。`excludeDids` 是不参与的通道（必须是该房间下的通道 did，空数组/省略表示全部参与），`open` 时实际打开 = 房间灯通道 − 排除列表。预览会按设备型号过滤出灯/开关通道并给出 `actualDids`；这类动作不需要 `scene.cards` 卡片。

创建后，`confirmed: true` 表示回读配置与提交内容相符，未实际运行场景。若返回 `accepted` 且 `confirmed: false`，请用 `scene.get` 核对返回的 ID。回读发现差异时，`differences` 会列出需要核对的部分。若收到 `NOT_CONFIRMED`，请先用 `scene.list` 查找新场景，避免重复创建。

`device.set` 会回读可读属性。只写属性返回 `readback: "not_readable"`，表示只能确认请求已受理。读不到实时值或数值不符时，请用 `device.get` 选择 `source: "device"` 复查。

## 修改手动场景

用 `scene.list` 定位手动场景，用 `home.list` 查询同一家庭的房间 ID。下面的例子预览把“客厅观影”放到两个房间页、取消全屋显示，并将小爱别名设为“看电影”和“打开影院”。请替换示例 ID，原名称和版本取自 `scene.get`。

```sh
node bin/mivibe.js call scene.get '{"homeId":"100","sceneId":"81"}'
node bin/mivibe.js call scene.update.preview '{"homeId":"100","sceneId":"81","name":"客厅观影","version":"替换为查询返回的版本","settings":{"display":{"wholeHome":false,"roomIds":["11","12"]},"aliases":["看电影","打开影院"]}}'
```

查看预览的 `before`、`settings` 和 `changes`。需要保存时，用同一组参数调用 `scene.update`。MCP 对应 `scene_get`、`scene_update_preview` 和 `scene_update`。改名时保留原 `name`，另传 `newName`。新建手动场景时，`scene.preview` 和 `scene.create` 也接受以下 `settings` 字段。

| 字段 | 用法 |
| --- | --- |
| `display.wholeHome` | `true` 显示在全屋页，`false` 取消。只传这一项可保留房间页。 |
| `display.roomIds` | 房间 ID 字符串数组，只影响展示位置，`[]` 清空房间页。 |
| `aliases` | 每项填写“小爱同学”之后的短语，自动去掉开头的唤醒词并去重。`[]` 清空自定义别名，保留原有的场景名称语音控制设置。 |
| `enablePush` | `true` 开启执行结果通知，`false` 关闭。 |
| `iconKey` | 例如 `video` 为电影，`default` 恢复默认。完整选项见 `node bin/mivibe.js tools scene.update`。 |

修改时，省略的字段保留原值。**房间和别名数组会整组替换**，追加时请把原有项目一并传入。若返回 `SCENE_SETTINGS_CHANGED`，请重新读取并核对最新配置。若结果未确认，请先用 `scene.get` 核对原 ID，避免重复写入。回读确认只代表云端配置一致，小爱识别和手机通知需另行验证。

### 哪些小爱音箱能触发（只读）

`scene.get` 返回 `voiceAccess`，说明该场景的语音范围。它是只读字段，**不要回传给 `scene.update`**——`settings` 的 schema 拒绝额外字段。

| 字段 | 含义 |
|---|---|
| `configured` | `false` 表示从未配置过语音，米家 App 里也没有语音入口 |
| `aliases` | 小爱自定义指令词 |
| `blockedVoiceDeviceIds` | **排除名单**：这些音箱被明确禁止触发；**未出现在其中的音箱即可触发** |
| `allowedVoiceDeviceIds` | 仅在云端给出显式 `is_allow: true` 时出现 |

例如下面这条表示：主卧音箱（`2040799038`）能触发，客厅（`425549105`）、次卧（`114984917`）和一台已移除的旧音箱（`627705153`）被排除。

```json
{ "configured": true, "aliases": ["主卧晚安"], "blockedVoiceDeviceIds": ["114984917", "425549105", "627705153"] }
```

哪些音箱能响应只能在米家 App 的「场景 → 更多设置 → 小爱语音控制」里改，工具只读不改。

## 接入 MCP

支持本地 stdio MCP 的 Agent 可在项目目录运行 `node bin/mivibe.js mcp-config`，将输出的配置加入客户端后重新加载。先调用 `account_unlock`。如果返回本机链接，在运行 MCP 的同一台电脑打开页面设置或输入口令。首次也可以展开“不使用加密”，选择“确认以明文保存”。不要把口令发到对话或作为工具参数。返回 `unlocked: true` 时可直接继续。

用 `account_status` 检查米家授权。需要扫码时，调用 `account_login_start` 展示 PNG 二维码。客户端不显示图片时，可打开工具返回的二维码预览链接。扫码后调用 `account_login_finish` 完成授权。

## 在外网打开极客版网页

在能访问中枢局域网的电脑或 NAS 上运行项目，对 Agent 说「帮我开一个中枢网关的内网穿透」。已登录时，Agent 会从米家设备清单识别中枢、读取 MIoT IP 属性，并检查该 IP 是否在当前局域网且返回极客版页面。账号未登录、属性不可读或 IP 不可达时，会扫描本机直连网段。你选定一台后，它会转发该中枢的 80 端口，检查公网首页，并返回临时 HTTPS 链接。若连接已注册但本机没能打开公网首页，结果会标记为 `public_unverified`，可用 `tunnel.status` 复查。发现和开隧道不需要米家扫码，登录网页仍需极客版登录码。

也可以通过 CLI 操作。`ip` 和 `tunnelId` 用工具返回的值替换。

```sh
node bin/mivibe.js call tunnel.discover '{}'
node bin/mivibe.js call tunnel.start '{"ip":"192.168.1.25"}'
node bin/mivibe.js call tunnel.status '{}'
node bin/mivibe.js call tunnel.stop '{"tunnelId":"tunnel-Ab12Cd"}'
```

局域网扫描最多检查四个直连私有 IPv4 网段。超过 `/24` 的网段只检查本机地址所在的 `/24`。只有返回极客版首页的设备才会列出。如果知道遗漏的中枢 IP，也可指定同一局域网中可访问的地址。

脚本优先使用 PATH 中已有的 `cloudflared`。常见平台缺少客户端时会下载并校验 [Cloudflare 官方版本](https://github.com/cloudflare/cloudflared/releases/tag/2026.12.0)。隧道在后台运行，CLI 或 MCP 退出后仍可访问。持有链接的人可以打开中枢登录页，用完可让 Agent 关闭隧道。主机关机或进程退出后链接失效，再开会分配新地址。参见 [Cloudflare Quick Tunnel 文档](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)。

## 阅读源码

运行 `node bin/mivibe.js tools` 查看可用工具，运行 `node bin/mivibe.js tools automation.create` 查看创建自动化所需的参数。Agent 调用说明和源码结构见 [AGENTS.md](AGENTS.md)。运行 `npm test` 可使用合成响应离线验证。

项目使用 GPL-3.0-or-later 开源。详见[许可证](LICENSE)和[第三方依赖说明](THIRD_PARTY.md)。

## 开源鸣谢

感谢以下开源项目及其维护者提供的基础能力：

- [@eyaeya/xgg-core](https://github.com/ZZX-Cui/xiaomi-central-hub-gateway-cli)：提供米家账号认证、MIoT 设备协议和中枢客户端；其[上游归属说明](https://github.com/ZZX-Cui/xiaomi-central-hub-gateway-cli/blob/main/THIRD_PARTY_NOTICES.md)致谢了 Do1e/mijia-api 与 Sammy Svensson/micloud。
- [Model Context Protocol TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk)：提供 MCP 服务端接入能力。
- [Ajv](https://github.com/ajv-validator/ajv)、[Zod](https://github.com/colinhacks/zod) 和 [node-qrcode](https://github.com/soldair/node-qrcode)：分别用于参数校验、数据结构校验和二维码生成。
- [Cloudflare cloudflared](https://github.com/cloudflare/cloudflared)：提供中枢内网穿透使用的隧道客户端。

npm 依赖的许可证和来源归属详见[第三方依赖说明](THIRD_PARTY.md)。

## 智装侠客服

扫码添加企业微信。有设计或产品购买需求，欢迎联系咨询。

<p align="center">
  <img src="assets/customer-service-wecom.jpg" alt="智装侠客服企业微信二维码，可咨询设计与产品购买" width="360">
</p>
