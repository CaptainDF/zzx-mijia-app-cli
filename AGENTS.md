# 米家 Agent 入口

用户用自然语言描述目标，你负责在这个目录调用工具。首次运行 `npm ci`。终端扫码用 `node bin/mivibe.js login`。首次由用户选择加密（默认推荐）或明文保存。通过 MCP 先调用 `account_unlock`，若返回链接，引导用户在运行 MCP 的同一台电脑打开本机页面选择保存方式或输入口令。不要让用户把口令发到对话，也不要把口令作为工具参数。返回 `unlocked: true` 时直接继续。用 `account_status` 检查米家授权，需要扫码时用 `account_login_start` 展示 PNG 二维码。如果客户端不显示图片，引导用户在同一台电脑上打开返回的二维码预览链接，再用 `account_login_finish` 等待手机授权。

同一系统用户和配置目录下的 CLI 与 MCP 共享 12 小时解锁状态，访问不会续期。用 `account_storage` 查询保存方式和到期时间，用 `account_lock` 提前锁定。用户要求切换保存方式时，调用 `account_encryption` 并传入布尔值 `enabled`，让用户在本机页面操作。关闭加密需验证原口令。明文模式下，能读取文件的人可直接使用凭证，无法通过锁定保护。终端对应命令为 `node bin/mivibe.js encryption [on|off]` 和 `node bin/mivibe.js lock`。

## 发现和调用

```sh
node bin/mivibe.js tools
node bin/mivibe.js tools automation.create
node bin/mivibe.js call home.list '{}'
```

`tools <名称>` 输出当前版本的 JSON Schema。用 `call <名称> '<JSON>'` 执行，或用 `call <名称> -` 从标准输入传入 JSON。MCP 的 `tools/list` 提供相同的描述与参数，工具名里的点对应下划线。

| 用户想做什么 | 如何找到所需的输入 |
| --- | --- |
| 控制设备、改属性或改名 | 从 `home.list`、`device.list` 找到家庭、房间和设备。读 `device.spec` 取得服务、属性和动作编号、取值及权限，再选用 `device.get`、`device.set`、`device.action` 或 `device.rename`。 |
| 修改设备所属房间 | 从 `home.list` 选择同一家庭的目标房间，从 `device.list` 核对设备和原房间。调用 `device.move`，传入 `homeId`、`did`、`roomId` 和原房间 `fromRoomId`。默认房间用空字符串表示。 |
| 预览或检查重复场景 | `scene.preview` 和 `automation.preview` 分别使用对应创建工具的参数，只读预览。根据 `duplicates` 中的 `sceneId` 用 `scene.get` 核对已有规则。用户仅要求预览时，到此结束。 |
| 修改手动场景属性 | 用 `scene.list` 定位手动场景，`scene.get` 读取 `settings`、原 `name` 和 `version`。与 `homeId`、`sceneId` 一起传给 `scene.update.preview` 预览或 `scene.update` 保存。改名另传 `newName`。只传需要修改的设置，用户仅要求预览时不保存。 |
| 编写手动场景或 App 自动化 | 用 `scene.cards` 读取设备的动作、触发和状态条件卡片。`scene.create` 创建手动场景。`automation.create` 支持定时、事件、数值阈值、组合条件、否则动作与生效时段。动作可以引用同一家庭的手动场景，也可以用房间灯组动作 `{"roomLight":{"roomId":"11","command":"open","excludeDids":["<房间通道did>"],"delaySeconds":1}}` 对房间「照明（灯光和开关）」整体开关（`excludeDids` 为不参与的通道，open 时实际打开 = 房间灯通道 − 排除列表，无需 `scene.cards`；通道 did 取 `home.list` 的 `rooms[].dids`）。lumi 等只下发厂商指令的面板，`scene.cards` 直接返回厂商指令卡（`{cardId, name, channel, value}`），照常传 `{did, cardId}` 即可，工具会以 `protocol_type: 1` + 原始 `sa_id` 落库。`scene.list` 可查 ID，`scene.get` 读取规则，`scene.run` 执行手动场景。 |
| 编写极客版规则 | 从同一家庭选择兼容中枢。`geek.list`、`geek.get` 读取规则，`geek.create` 编写定时属性规则，`geek.graph.create` 接受原生规则图。参数以各工具的 schema 为准。 |
| 给中枢开内网穿透 | 先调用 `tunnel.discover`。已登录时会从米家设备清单找中枢并读取 MIoT IP，然后验证局域网连通性；未登录或 IP 不可验证时扫描局域网。如果 `limited` 为真，说明检查范围以 `networks` 为准。列出中枢数量、IP 和 `source`，告诉用户持有公网链接的人能打开中枢登录页。即使只有一台也等用户选择。选定后调用 `tunnel.start`，把返回的 `url` 给用户。如果 `status` 是 `public_unverified`，说明隧道已连接 Cloudflare，本机尚未验证公网首页。使用 `tunnel.status` 检查，使用 `tunnel.stop` 按 `tunnelId` 关闭。MCP 对应 `tunnel_discover`、`tunnel_start`、`tunnel_status`、`tunnel_stop`。 |

例如「每天晚上十点关闭书房风扇」对应 `automation.create`。先按房间定位风扇，从 `scene.cards` 选择关闭动作，把真实 `did` 和 `cardId` 填进 `actions`。定时触发参数为 `{"type":"daily","at":"22:00"}`。发现同名设备时，通过房间或家庭消除歧义。若收到写入结果未知的回执，先读取场景、规则或设备状态，避免重复写入。

创建返回 `DUPLICATE_SCENE` 时报告已有场景，避免换名重试。收到 `accepted` 且 `confirmed: false` 时用 `scene.get` 核对 ID 和 `differences` 列出的配置。确认配置并不代表已实际运行。属性写入未确认时，用 `device.get` 指定 `source: "device"` 复查。只写属性的受理回执不能证明设备已经执行。

手动场景的 `settings.display.wholeHome` 和 `settings.display.roomIds` 独立控制全屋页与房间页。房间 ID 取自同一家庭的 `home.list`，不改变动作范围。`settings.aliases` 填小爱唤醒词后的短语。房间和别名数组均为整组替换，追加时先合并原值，明确要求清空时才传空数组。执行结果通知用 `settings.enablePush`，图标用 `settings.iconKey`。创建手动场景也可传 `settings`。若未返回版本或版本已变化，重新核对原场景，避免覆盖 App 修改。未确认时按原 ID 回读，勿重复写入。

`scene.get` 另返回只读的 `voiceAccess`，说明哪些小爱音箱能触发该场景，**不要回传给 `scene.update`**（`settings` 的 schema 拒绝额外字段）。`voiceAccess.configured: false` 表示从未配置过语音，App 里也没有语音入口。`configured: true` 时，`blockedVoiceDeviceIds` 是**排除名单**（`is_allow: false` 的音箱被明确禁止），**未出现在其中的音箱即可触发**；`allowedVoiceDeviceIds` 仅在云端给出显式 `is_allow: true` 时出现。哪些音箱能响应只能在米家 App 的「小爱语音控制」里改，工具只读不改。

## 复刻

`src/account.js` 管理扫码会话。`src/devices.js`、`src/scenes.js`、`src/geek.js` 和 `src/tunnel.js` 实现工具。`src/tools.js` 将参数校验和调用逻辑提供给 CLI 和 MCP。新的工具同时导出描述、输入 schema 和实现，两个入口就能从同一份定义发现它。

运行 `npm test` 查看从发现设备、选择卡片到生成请求的离线用例。测试使用临时会话与合成响应，可在没有米家账号和中枢时运行。

## Git 提交与发布

每次执行 Git 提交前，先在 README 的“更新内容”中增加本次说明，并把 README 修订交给用户审阅。用户确认后，再准备发布包、提交并推送到 GitHub，随后创建对应的 GitHub Release。用户确认前不提交、不推送、不发布。
