# 跨模块协议与数据契约

> 源码核对：2026-10-12，仓库 0.7.4；源码能力与历史验收分开说明。[文档首页](../README.md)。

> 状态：现行约束
>
> 相关实现：`gateway.js`、`packages/plugin/index.mjs`、`public/app.js`、`public/desktop/desktop.js`、`public/admin.js`

## 1. 模块定位

本模块不是运行时代码，而是所有端共同遵守的契约清单。它的目的，是在修改网关、插件、手机端、桌面端或管理页时，先确认字段和行为是否已经被其他端依赖。

## 2. 关键数据流

```text
DSH Web
  ├─ HTTP/DSH RPC ───────> gateway.js ───────> 手机 WebUI / 桌面 WebUI
  ├─ mux/host 事件 ──────> gateway collector ─> WS、events.stream 或 events.poll
  └─ session/event ──────> plugin stats bridge -> gateway-stats.cjs

DSH plugin
  ├─ /remote 静态入口和管理回退
  ├─ 内置 gateway.cjs 自启停
  └─ commands.execute 斜杠命令桥接

admin.js -> /admin/api/state -> gateway 或 plugin fallback
```

## 3. 二维码配对协议

当前格式：

```text
dshremote://pair?token=<token>&server=<url-1>&server=<url-2>...
```

- `token` 是访问凭证，必须 URL 编码。
- `server` 可以重复；每个值是一个 `http://` 或 `https://` 网关地址。
- 管理状态的 `lanIPs` 是已启用地址。`lanOptions` 提供候选项及 `ip`、`kind`、`recommended`、`enabled`、`custom`。本机插件通过 `lanChoices` 转发到仅限本地管理的 `POST /admin/api/lan-choices`。提交当前 `instance`、`host` 和 `changes` 数组。每项指定当前候选 `ip` 和布尔 `enabled`，传 `null` 恢复推荐。网关按实例持久化选择，UDP 发现、签名地址清单和设备树使用相同的启用集合。未提供候选项的旧网关保留原客户端选择逻辑。
- 管理页和插件快捷配对合并 `lanIPs`、`DSH_REMOTE_ADVERTISE_HOSTS` 暴露的地址和按主机保存的手动地址，去重后写入全部已启用地址。IPv4 链路本地地址（169.254.0.0/16）排在其他候选之后，同组保留原顺序。下载和网页版选址不影响连接码。
- App 使用 `URLSearchParams.getAll('server')` 读取全部地址，去重后保存到服务器列表；二维码中的 token 会绑定到每个导入地址。
- 第一个地址作为本次扫码后的当前连接，其他地址作为备用地址。
- 旧二维码只有一个 `server` 参数，必须继续可用。
- 不能把 token 放入普通日志、公告、测试记录或公开截图。

### 设置页扫码回执（0.9.5-rc.7）

网关声明 `capabilities.pairingSession = 1` 时，设置页在配对码里带上可选的 `pairSession`（16 字节随机数，32 位小写十六进制）。手机在已认证的 `host.describe` 请求外层回传它。网关在转发前删除该字段，管理页最多两分钟可看到回执。它只用于匹配这次扫码，不参与鉴权。旧码和旧客户端仍可连接。

独立设备密钥模式下，管理端用主令牌调用 `POST /admin/api/device-keys/reserve`，传入 `{session,id?}`。同一会话的重绘复用密钥，不延长两分钟期限。网关在内存中最多保留 12 份预留。探测地址不会激活密钥，首次实际认证成功才持久化。客户端可用回执或本次预留密钥对应的在线设备确认配对完成。共享模式无需预留。

### 已配对主机的地址刷新

可选参数 `hostId` 是网关持久保存的随机 32 位小写十六进制标识，`localName` 是局域网主机名提示。重复的 `exclude` 记录禁用的 IPv4 地址。只有管理状态和配对探测会提供标识，公开存活检查只声明 `capabilities.pairingAddresses = 1`。

客户端请求 `GET /health?probe=addresses`，使用 `Authorization: DSH-Addresses <nonce>.<proof>`。nonce 为 16 个随机字节的十六进制编码。双方用当前访问令牌作为 HMAC-SHA256 密钥，对下列数组的 JSON.stringify UTF-8 字节计算小写十六进制摘要。

- 请求签名使用 `["dsh-addresses-v1","request",nonce]`。独立设备密钥模式只接受有效的设备密钥。进程内拒绝最近 2048 个已验证 nonce 重放。
- 响应包含 `result = [hostId,port,ips,localName,peer]` 和 `proof`。响应签名使用 `["dsh-addresses-v1","reply",nonce,result]`。`peer` 是接收连接的本机 IP，中转请求留空。

Android 先尝试当前地址，失效时可查找已配对主机，并尝试已有备用地址和 `.local` 主机名。新发现的私网、共享地址段和链路本地 IPv4 必须通过同一主机、签名、端口、地址列表和接收 IP 校验。探测不跟随重定向，也不附带 Bearer 凭据。切换主机、改令牌、删除地址或进入后台都会使迟到的结果失效。关闭自动选址时不会自动切换。

从 0.9.5-rc.7 起，已知 `hostId` 的 Android 可在当前 Wi-Fi 下向 UDP 8788 广播 256–512 字节的 `{type:'dsh-remote-rediscover',version:1,nonce,proof,padding}`。nonce 为 32 位小写十六进制随机串。proof 以 hostId 文本的 UTF-8 字节作密钥，对 `dsh-rediscover-v1\n` 拼接 nonce 计算 HMAC-SHA256，编码为小写十六进制。网关对同一子网的本地 IPv4 请求验签、限频并去重，只返回 `{type:'dsh-remote-route',version:1,nonce,port}`。来源 IP 仅作候选，必须通过上述地址签名校验才能使用。

非回环网关默认尝试开启此监听，设置 `DSH_REMOTE_REDISCOVERY=0` 后重启可关闭。该监听和下文的限时配对共用 UDP 端口。未开放限时配对时不会响应普通的搜索电脑请求。

## 4. 服务器列表与持久化

已配对电脑由核验过的 `hostId` 标识。比较线路还要核对授权，分组名、URL、`clientId` 和 `sessionId` 均不能单独证明同一台电脑。切换连接使旧前台回调失效，后台回执仍归原连接。以下增量协议已在本地实现。升级顺序和兼容边界见[多主机重构记录](../plans/multihost-refactor-2026-12-29.md)。

| 通道 | 字段和约束 |
| --- | --- |
| 设备树 | 设备视图增加 `roleVersion`、`roleSeq` 和可选 `roleSuspended`。只有管理者收到 `roleConflict` 详情。变更时传 `account`、`host`、`expectedRoleVersion`，解决冲突须另传 `resolveConflict` 为真。签名视图的 `retiredHosts` 表示明确退役，主机缺席不能代替退役。 |
| 操作回执 | 能力 `receiptScope` 为 1 时，鉴权读取 `GET /api/operations?scope=1` 返回 `receiptScope`、`instanceRef`、`grantRef`、`epoch`、`access`。写入体增加 `expectedEpoch`、`expectedReceiptScope`。查询同一 ID 时可带 `expectedReceiptScope` 参数。目标不符返回 409。证明只用于匹配，不能取代凭据。 |
| 实时事件 | WebSocket 客户端可请求 `streamEpoch=1`。网关在重放前下发一帧 `remote/events-epoch`，携带 `kind` 和 `epoch`。长轮询沿用原来的 `epoch`。应答可带 `/api/respond?expectedEpoch=…`，旧代次被拒绝。老客户端不请求新帧，仍遵循原下行协议。 |
| 扩展与推送 | 树控制端缺少独立设备授权时，扩展请求返回 403 和 `independent-device-grant-required`，鸿蒙推送状态与回执能力提供 `unavailableReason`。鉴权失败仍按原错误处理。 |
| 席位 | 视图的 `maxHosts`、`currency`、`priceCents`、`maxInitialPeriods` 组成下单 `quote`，本次选择的服务和月数单独传。报价变化须重新确认。 |

### Android 通知投递身份（0.8.2-rc.2）

网关收集 `host/session-status`、`host/agent-error` 时，为帧顶层覆盖生成 `remoteEventId: <EVENT_STREAM_EPOCH>:host:<collector seq>`，同一帧在 WS 和 `/api/events.poll` 的 `event` 内保持一致；不使用上游 rpcId 推断投递身份。字段只作有界客户端去重，不参与鉴权；网关重启 epoch 更换。旧客户端忽略额外字段，新 Android 遇到旧网关无此字段时仅用 host 周期状态判定。只有 host 状态可建立运行周期，mux 会话日志的开始/结束不能再建立第二个周期。通知被系统拒绝时不记录已成功处理回执。

协商 `replayReady=1` 的 host WebSocket 在 `remote/events-ready` 中提供当前 `epoch` 与 `latestSeq`。客户端可通过 `taskEpoch` 和 `taskSince` 请求该位置之后的任务状态。游标属于网关当前进程且缓冲区覆盖完整区间时，就绪标记附带 `taskResume: { since, events }`，最多包含 128 条按 `seq` 排列的运行状态、错误类型和会话移除记录。错误正文不进入补收数据。游标过期、缓冲缺口或超限时保留新的就绪位置，省略 `taskResume`。历史不足时客户端重新读取会话状态。

鸿蒙端将该游标与对应的任务状态一起保存。重开应用时只恢复同一已保存主机的一小时内记录。必须先验证网关返回的事件代次和区间，再用新快照补齐当前运行中的会话。


### Android 局域网配对 v1（0.8.2-rc.1）

- 默认关闭，仅主令牌可 `GET/POST /admin/api/lan`；POST `{enabled:true}` 要求独立设备密钥模式和非回环监听，返回 10 分钟有效的随机 80-bit 十六进制配对码，GET 不回读配对码。`{enabled:false}` 关闭限时配对并销毁挑战；重启亦失效。插件 `/remote/admin/api/lan` 经已有认证管理代理转发，不向普通手机设备开放管理能力。
- UDP 8788：请求 `{type:'dsh-remote-discover',version:1,nonce:<32 hex>,padding:...}`，总长 256–512 字节。回复 `{type:'dsh-remote-host',version:1,nonce,instanceId,name,port}`，不包含 code/token，回复不长于请求。Android 只搜索当前 Wi-Fi IPv4 子网，从回复包源地址构造 URL；发现结果仍是不可信候选，必须验证配对码。
- `POST /api/lan-pair` 不要求已有 Token，只接受真实 socket 来源为私网/回环、合法 Origin 与 JSON，忽略转发头。hello 为 `{step:'hello',instanceId,nonce,clientPublic}`，clientPublic/serverPublic 均为 P-256 DER SPKI 的标准 Base64。回复 `{challengeId,serverPublic,serverProof}`。
- transcript 是 `dsh-lan-v1`、instanceId、challengeId、nonce、clientPublic、serverPublic 以 LF 拼接，无尾 LF。配对码去空白/分隔横线后大写，其 SHA-256 为 codeKey。serverProof/clientProof 分别为 HMAC-SHA256(codeKey, `server\n`/`client\n` + transcript)，小写 hex。Android 在发送 clientProof 前验证 serverProof。
- finish 为 `{step:'finish',challengeId,proof:<clientProof>}`；挑战绑定来源 IP，30 秒有效且一次使用（失败亦消耗）。每来源最多 12 次 hello、最多 32 个待处理挑战、最多 128 个来源；10 次错误 proof 关闭整个窗口。输入长度有界，不把错误内容或密钥写入日志。
- AES-256-GCM 密钥为 HMAC-SHA256(codeKey, UTF-8(`key\n` + transcript + `\n`) || ECDH sharedSecret)，12-byte 随机 IV，AAD 为 transcript，16-byte tag。结果 `{iv,ciphertext,tag}` 均为标准 Base64，明文为 `{token,deviceId}`，新版可附带持久标识 `hostId` 供已配对主机刷新地址。成功创建可撤销的独立设备密钥后关闭配对窗口。不交付管理令牌、不自动启用独立设备密钥模式，不自动重试不确定的凭据兑换。
- Android `NativeLan`：`search()`、`getState()`、`pair(hostId,code)`、`takePairResult()`、`cancel()`。hostId 必须来自当前搜索结果；成功凭据通过 take 一次消费，不进入发现状态。关闭/退后台递增 generation，晚到响应不能切换当前连接。
- 鸿蒙重写版校验发现回复的同子网来源、长度与 nonce。用户可选填地址或用电脑提供的 20 位配对码调用 `/api/lan-pair`。从 6274 起保留凭据中的 `hostId`，有该标识时先执行地址证明，再向对应线路发送访问凭据。

### 个人设备配对与授权

Android 与鸿蒙重写版自 6274 起共用现有个人设备协议。个人配对链接包含 `device`、`ticket`、`hostId`、`pin` 和一个或多个局域网 `server`，不与 `token` 或 `secure` 混用。`POST /device-tree/pair` 只向候选地址并行提交公开挑战，核对电脑标识和二维码公钥后再向选中地址发送签名密文。电脑批准后返回设备专属的访问凭据。配对票据不写入地址簿。

已配对设备使用 `POST /admin/api/tree` 的 `challenge` 和 `signed` 请求。管理操作由网关复核签名身份及角色。关联新电脑需要新电脑确认，再由原电脑处理 `approveHost`。向同组电脑转交快照使用无 Bearer 的 `POST /device-tree/exchange`，只传加密的 `blob`。协议细节以 `relay/account-tree.cjs` 和 `public/account-tree.js` 为准。

Android 的旧版连接整理页会在当前直连地址通过身份核验后更新候选电脑。若只有一台电脑且没有未归属地址，客户端可用已有签名身份提交 `resumeController` 和目标 `host`。网关仅向签名有效、角色明确且仍可访问本机的控制端返回本机专属令牌。该操作不创建成员、不授予角色。已撤销、尚未明确角色或主机不符时，保留旧连接并回到正常配对流程。

Android 云中转页只核对当前手机已保存的个人局域网连接。相同账户仅交换加密快照。不同账户由两端签名视图中的同一管理设备发起，经确认后依次执行迁入电脑的 `prepareConsolidation`、保留设备树的 `approveHost` 和迁入电脑的 `completeConsolidation`。迁入电脑只接受局域网直连的本人设备凭证，须为单机、单控制端、本地同步且无独立服务或申请。两阶段重新核对目标账户、原状态和资格，回执须包含同一管理设备。替换前在本机将原加密文件保留为 `owner-tree.v1.before-<原账户标识>`，与本机密钥配套，不能替代可移机备份。

原凭证随迁入失效。手机将加密快照交给保留设备树，按电脑和原凭证更新对应地址，短暂中断只重取快照。仅在用户明确选择已有空位后提交 `addRelayHost`，目标电脑在线时尝试签名刷新。分配失败不下单，不自动切换资格。回归见 `tests/account-tree.test.js`、`tests/device-hub.test.js`、`tests/more-entry.test.js`。

本机管理页及已授权管理控制端在 `canRename` 为真时可提交 `rename`。同时传入 `account`、`target`（`tree`、`host` 或 `device`）、`id` 和 `name`。设备树自身的 `id` 等于 `account`，旧版本只传名称的本机请求仍修改当前电脑。显示名称使用独立的 `nameSeq` 合并，避免改名覆盖并发发生的地址及角色变化。电脑名建议不超过 4 个字，沿用 26 个 UTF-16 代码单元的存储上限。树内控制端不按台数计费或限制，仍受加密快照字节预算约束。

个人配对由本机确认首台控制端默认管理权限，主机本地管理权限保留。接受建议权限时 `decidePair` 可随 `role` 发送 `defaultRole`，网关会核对当前建议，变化后要求重新确认。断联的两台电脑各自批准首个默认管理设备时，合并后按设备标识保留其中一台为自动管理设备。手动授予的管理权限不参与此选择，旧凭证不会仅因同步而提权。

鸿蒙 6278 在 6277 的基础上复用已有接口，沿用旧客户端协议。

- 关联已有设备组时带上经管理设备核对的账户标识。设备页只从签名回复导入与当前控制设备匹配的个人授权，核对账户、来源电脑和设备标识，不把需要单独校验证书的地址当成明文候选。失去范围时撤回对应自动导入记录，手动记录单独管理。
- `secure` 快速配对使用独立隧道，先检查指纹，再经外层 WebSocket 传输内层 TLS 数据。快速入口可以轮询 `/api/events.poll`，不注册 `/api/harmony-push`。普通中转的 PUT、DELETE 仅为该推送端点开放。中转状态读 `/relay`，本机更改走 `/admin/api/relay`，配对走 `/admin/api/relay/pair`。
- 共享名额使用同一 `POST /admin/api/tree` 的签名请求。`refresh` 同步权益，含 `billing.services` 或 `treeReady` 的回复走共享资格，旧版按期分配仅用于原有账本。依据 `devices` 内当前控制端的 `manager` 角色和 `treeReady` 开放名额操作。确认后先用 `sync` 再核对账户、电脑、权限和具体选择，随后只提交一次 `linkRelay(id, service)`、`addRelayHost(id, service)` 或 `removeRelayHost(service, seat)`。分配仅使用选定的现有名额，不触发 `checkout` 或 `buy`。不确定时手动刷新核对。
- 签名设备列表中的电脑名只同步至该电脑的匹配个人凭证，保留本机备注和手动线路。设备标识和令牌用于核对归属，显示名称和编号不参与鉴权。
- 权限预设经宿主目录核对再执行 `/permission`。会话、工作区、目标和计划任务中有操作编号的写入按既有 `GET /api/operations?id=` 核对，未知结果不自动重发。目录创建用 `POST /fs/mkdir`，不会自动回滚已建目录。
- 主机工具按宿主可用性读取 `/remote/api/` 下的 skills、teams、task-board 和 extensions。只渲染支持的声明式内容，不执行插件脚本。历史画面仅使用当前会话的 `session.attachment`，不触发新截图。主动获取画面使用 cua-snapshot 或 cua-preview，诊断目标使用 doctor/target。服务动作使用 `/admin/api/dsh` 和请求编号，结果不明时只读查询。
- `/remote/api/extensions/` 下的 `list`、`render` 返回方法清单与声明页面。字段只写入当前页面的 `local`。动作必须匹配清单中的方法与读写属性，带参读取和写入须确认。向 `action` 提交页面编号、扩展编号、请求编号、预期修订号、方法与参数。处理中或结果未知时只查询同一三元组的 `status`，不自动重发，权限拒绝和修订冲突单独提示。
- 仅对来源为 `builtin` 的 `example.monitor:panel` 启用自动采样。清单须声明只读、无参数的 `sample` 和 `monitor.read`，同时核对页面的 `refresh` 动作、可用按钮和 CPU、内存范围。前台每次采样完成后等待 3 秒，异常时停止。历史数据按页面与修订号去重，保留最近 60 秒。
- 已声明 `state.patch` 的页面通过 `events` 等待变化，按页核对后重新获取不低于通知修订号的快照，保留本地编辑。图片通过 `resource` 按扩展、页面与资源编号读取，校验长度、类型和内容。离开页面时停止监听并尝试 `close`。


手机端和桌面端共享 localStorage 的 `servers-v2`：

```json
{
  "servers": [{ "id": "...", "url": "http://...", "note": "", "group": "默认", "token": "..." }],
  "groups": ["默认"],
  "activeGroup": "默认",
  "autoSelect": { "默认": true },
  "groupActive": { "默认": "server-id" }
}
```

- `state.server` 是当前实际请求地址；空值表示浏览器同源模式，不等于网关离线。
- 服务器连接身份是 `url + token`；同一地址允许配置多个不同 token，测速结果也按这个身份隔离，切换时同步切换 token。
- token 在本地 `servers-v2` 中按连接身份保存，列表不显示完整 token；旧记录没有 token 时沿用旧的全局 `token` 迁移。
- `servers-v1`/`server`/`activeServer` 只用于旧数据迁移，不再作为新写入格式。
- `server` 是当前地址，不是完整服务器列表；新增多地址功能不能只修改它。
- 服务器列表变化后要保存、重绘，并在需要时重建 WS/刷新数据。
- 工作台排序按 `workbenchOrderV1` 且按服务器作用域隔离，避免不同主机顺序互相覆盖。

## 5. HTTP、鉴权与 WS

### 0.9.6-rc.2 独立浏览器入口

- GET 登录页仅包含独立表单。POST 到同一路径只接受同源 JSON。普通页在独立密钥模式下使用有效设备密钥，管理页单独使用主令牌。5 分钟内同一通道与角色的来源失败 5 次，后续登录暂停 15 分钟并返回 429。本机管理、已识别的中转及其他来源分开计数，同一网关的中转用户按角色共享限流。该保护针对浏览器登录，原生 Bearer 接口独立验证。
- 浏览器 Cookie 为 HttpOnly、SameSite=Strict，HTTPS 使用 Secure 和 __Host- 前缀。网关仅在内存中保存凭据摘要和会话关联。前端发送与 Cookie 配对的随机句柄，不能单独用作凭据。POST /auth/activity 由前台可信用户操作触发，后台请求和状态轮询不续期。会话空闲 30 分钟或最长 12 小时后失效，网关重启后必须重新登录。GET /auth/session 只检查会话，POST /auth/logout 销毁该角色会话并断开关联实时流。
- 浏览器实时票据绑定会话。原生客户端继续使用 Bearer 及现有票据。同源 HTTPS 下载使用受限 GET。HTTP 局域网浏览器先以 POST /auth/download 提交目标相对路径，再携带与 Cookie、路径及参数绑定的 60 秒一次性票据流式下载。跨来源手动连接仍使用带认证的 fetch。插件内嵌 /remote/ 由宿主负责认证。
- POST /admin/api/device-keys/create 支持可选 days，0 为长期，1–365 为有效天数，expiresAt 为毫秒时间戳或 0。撤销和过期会阻止后续鉴权。过期后轮换返回 409，新建设备需要显式授权。已建立的过期设备实时流在定时清理时断开。
- 浏览器管理会话与嵌入式管理页的状态接口不返回主令牌和设备密钥。显示、复制或配对时，管理端确认后 POST /admin/api/credential，提交 JSON 对象（confirm 为 true，id 为空字符串表示主令牌，否则为设备 ID）。敏感响应禁止缓存。本机插件内部 Bearer 管理接口保留原协议。
- 浏览器以与历史 V2 兼容的凭据作用域选择本地收件密钥。作用域本身不授予文件读取权限。网关仍校验凭据、收件密钥和传输归属。
- 远程未认证 `/health` 探活默认提供存活、服务标识和协议版本。内置 App 来源的 `probe=live` 和 `probe=fresh` 另返回与公开 `/version.json` 一致的 `version`，供旧版 Android 提示升级。Origin 仅用于选择响应格式，不能授权读取上游、进程和事件状态。未指定 probe 时保留鸿蒙首次连接所需的回执、续接、实时通道、文件收件箱和上传上限。已认证连接和本机监督进程可读取详细状态。配对地址证明走原有专门流程。

### 接口概览

| 路径 | 作用 | 约束 |
| --- | --- | --- |
| `/health` | 网关存活、上游和 mux/host 就绪状态 | `ok` 是网关响应成功；实时可用还需看 `events.mux/host` |
| `GET /api/host-state-access` | 本设备的访问令牌和主机状态写权限 | Bearer token；`writable: false` 表示令牌有效且主机状态权限为只读 |
| `/diagnostics` | 兼容性诊断快照 | Bearer token；只含协议/版本、接口失败摘要和实时链路状态，禁止含 token、Cookie、对话或文件路径 |
| `/api/*` | DSH HTTP RPC 代理 | Bearer token；不得凭空发明 DSH RPC |
| `/api/ws-ticket` | 短时 WS 凭证 | 新客户端优先使用；旧网关保留 token 回退 |
| `/api/events.mux`、`/api/events.host` | 实时事件双通道 | downlink-only；客户端不发送应用层 ping |
| `/api/events.stream` | 直连事件流 | WS 受阻时，轮询探测带 `check=1&fallback=1` 且返回 `eventsStream: 1` 才尝试。沿用 kind、since、epoch 与批次格式。中断后可从已处理游标恢复轮询。 |
| `/api/events.poll` | WS 受阻时的增量轮询 | `kind` 为 `mux`/`host`，使用 `since` 序号；可选 `pending=1` 返回仍待处理请求 |
| `/api/harmony-push` | 当前鸿蒙设备的离线推送注册 | HTTPS 或加密中转，使用独立设备 Bearer 密钥。GET 读状态，PUT 提交 `{token}`，DELETE 撤销。续期 PUT 附带上次读取的 `renewFrom`，仅在匹配当前有效注册过期时间时写入。成功返回 `{configured, expiresAt}`，未注册时过期时间为 0 |
| `/update.json?local=<版本>` | 公开发布清单 | 根级字段服务 Android，选填的 `harmonyos` 条目独立版本化 |
| `/dsh-remote.apk` | 公开下载 Android 安装包 | GET 和 HEAD 只提供与当前清单 SHA-256 匹配的文件。源码网关优先查找根目录 `apk/`，再查找 `packages/plugin/apk/`。没有匹配文件时返回 404。客户端仍需校验下载内容。 |
| `/fs/*` | 文件列表、预览、上传、下载 | Bearer token、根目录与符号链接隔离 |
| `/handoff` | 跨端接续指针（单条记录） | Bearer token；GET/PUT/DELETE；7 天过期；只传指针不传消息内容 |
| `/admin/api/*` | 管理状态、设备密钥、网关控制 | 主令牌；设备令牌只可访问指定控制路由 |
| `/remote/*` | DSH 插件内嵌入口 | 由插件注册 prefix 路由 |
| `GET /stats/summary?days=N` | Token 汇总 | Bearer token。返回按北京时间划分的 `days`，包含日期、总量、峰谷和按模型聚合，费用使用网关的已知价格估算 |
| `GET /stats/detail?date=YYYY-MM-DD` | 单日小时明细 | Bearer token。返回 24 个北京时间小时及主机给出的峰谷分类，客户端会核对返回日期 |
| `POST /stats/ingest` | Plugin 用量事件入队 | Bearer token。网关按会话与事件序号去重处理 |
| `GET /remote/api/insights/peak-reminders` | 主机峰谷时间表 | Bearer token。投影 `dsh-cost-meter` 公开的切换时刻、通知时刻、规则有效期和当前峰谷时间线，提醒方向由主机控制 |
| `GET /remote/api/plugins/state` | 主机插件信息 | 返回 profile、配置版本、读写权限、插件清单与最近任务 |
| `GET /remote/api/plugins/market/indexes`、`GET /remote/api/plugins/market` | 主机配置的市场 | 分页继续使用返回的 `nextOffset` 和 `fetchedAt` |
| `GET /remote/api/plugins/details`、`GET /remote/api/plugins/readme` | 包版本详情及包级说明 | 安装或更新使用主机确认的精确版本 |
| `POST /remote/api/plugins/preflight`、`POST /remote/api/plugins/operations` | 插件预检与操作 | 预检绑定操作和精确版本。任务使用同一编号重复提交同一意图时只创建一次 |
| `POST /remote/api/plugins/recover` | 解除旧任务锁 | 在主机确认相关进程已退出后，提交锁编号、当前配置版本和 `confirmNoRunningProcess: true` |

鸿蒙连接状态页先发送无令牌的 `GET /health?probe=fresh`。确认网关身份后，使用已有令牌读取 `GET /api/host-state-access`，并把上游探测结果、网关事件采集和本机事件传输状态分别显示。

当插件状态的 `capabilities.updateAll` 与 `preflight` 均为真时，批量预检和提交均使用 `action: 'update-all'`、`name: 'all-plugins'` 和同一组 `targets: [{ name, version }]`。批量任务回执中的所有目标须与本地确认的版本一致。包含 Remote 本体时，还需在确认后提交 `confirmSelfUpdate: true`。

网关通过 `/health` 的 `capabilities.wsReplayReady` 声明支持 WebSocket 重放边界。客户端在 `/api/events.mux` 或 `/api/events.host` 的握手请求中加 `replayReady=1` 后，网关发送缓存重放，再发 `{"type":"remote/events-ready","kind":"mux"}`（host 连接的 `kind` 为 `host`），然后继续发送实时帧。该帧用于确认基线已发送。旧网关和未请求该标记的客户端继续使用原有事件格式。

插件内嵌 `/remote/admin/api/*` 已处于 DSH 登录边界内，前端不得发送 Remote Bearer 头覆盖反向代理的 Basic `Authorization`。独立网关 `/admin/api/*` 仍使用 Remote Bearer token。

`/fs/list` 返回规范化的当前 `path`、每个条目的完整 `path`、允许根 `roots`、主机 `platform` 和路径 `separator`。客户端必须把 Windows 盘符和 UNC share 当作有边界的根，不得把 `C:\Users\...` 的父级误算为 `/`，也不得在切换服务器后复用上一主机的文件路径。

本机 DSH 所有者通过 `POST /remote/admin/api/phone-settings` 的 `sessionCreations` 读取 Remote 新建会话的排序依据。插件用主令牌从本机 `GET /admin/api/session-creations` 取回按确认时间排列的 `{sessionId, workspaceId}`，未指定工作区时后者为空字符串。只记录经网关现代适配层确认的 `session.create`，排除指定会话 ID 的请求。网关仅在内存中保留最近 24 小时内最多 128 条，切换上游或重启时清空。设备密钥、转发请求和浏览器网关会话均不可读取该管理接口。

DSH RPC 通用请求形态：

```json
{
  "type": "client-request",
  "rpcId": "uuid",
  "method": "session.list",
  "payload": {}
}
```

`session.prompt` 必须使用 `{ sessionId, mode: "queue", content: [{ type: "text", text }] }`；带图片时在 `content` 中加入 `{ type: "image", mediaType, data, name }`，其中 `data` 是原始图片字节的 Base64。只发送图片时可省略文字块。历史图片既可内联，也可由 `attachment` 引用；`session.attachment` 按会话和引用读取。

`session.search` 接收 `{query}`，返回 `{items: [{sessionId, snippet}], hasMore}`。正文由主机搜索，客户端根据当前目录的工作区和归档状态筛选结果。搜索条目没有历史序号，鸿蒙端只在会话历史中找到了相同片段时标记命中。查询最多 500 个字符，正文搜索不可用时可单独展示本地标题或会话 ID 匹配。

网关先查 `session/search`。仅当宿主未挂载该方法时，才用独立的 `/api/remote.mux` 订阅 `session/searchStream`。DSH 0.4.0-rc.1 实测使用此路径。按序合并 `matches`，收到 `done` 后才返回结果，保留 `hasMore` 和索引覆盖标志 `complete`。`available` 为假返回 `session/search-disabled`。切机、客户端离开、超时、断流或累计帧超过 4 MiB 均停止读取。拒权和业务错误不会触发跨接口重试。

`session.fork` 接收 `{sessionId, atSeq}` 并返回新会话的 `sessionId`。鸿蒙端使用已加载历史中的 `turn/end` 序号作为包含该事件的边界，经 `/api/operations` 提交后只以同一 ID 和方法的回执核对结果。分支操作无需发送消息。

鸿蒙端从会话历史的 `turn/end` 读取结束时间，从该回合每条 `assistant/message.data.usage` 汇总用量。使用已报告的 `totalTokens`，或将未缓存输入、输出及两类缓存计数相加。思考 token 属于输出用量。回合起点缺失或部分调用未报告用量时，合计标为已知用量。原始回复文本可写入当前设备剪贴板。

`workspace/changes` 只公告所属回合。针对同一会话和回合，以该事件的最大序号为准。Bearer 鉴权的 `GET /api/changes.summary?sessionId=&seq=` 返回文件列表及完整计数，`GET /api/changes.diff?sessionId=&seq=&index=` 返回该列表原始下标对应的文件对比。客户端校验摘要的回合和对比的文件路径。主机快照不可用时，保留历史入口和不可用提示。

`deliverables/presented` 记录 `{turn, callId, files: [{path, description?}]}`。鸿蒙端按事件位置显示交付路径，同一个调用的相同路径去重。相对路径以交付时已知的主机工作目录解析。读取当前文件使用网关已有的 `/fs/preview` 和 `/fs/file`，沿用鉴权、允许根与文件版本校验。

工作区和区内会话的顺序以 `workspace.list` 的 `items` 和各工作区的 `sessionIds` 为准。

| RPC | 请求字段 | 主机行为 |
| --- | --- | --- |
| `workspace.create` | `{path}` | 登记主机上已存在的目录，返回 `{workspace, created}`。网关支持回执时可通过 `/api/operations` 提交 |
| `workspace.rename` | `{workspaceId, title}` | 修改登记名称 |
| `workspace.delete` | `{workspaceId}` | 移除登记，保留会话与主机目录 |
| `workspace.insertBefore` | `{workspaceId, beforeWorkspaceId?}` | 将工作区移到锚点之前，省略锚点时移至末尾 |
| `workspace.insertSessionBefore` | `{workspaceId, sessionId, beforeSessionId?}` | 调整已登记会话的区内顺序，省略锚点时移至末尾。会话继续使用原工作目录 |

鸿蒙端在写入后重新读取工作区清单以确认状态。结果未确认时，刷新只读取清单和已存在的登记回执。

主机自动化由 `schedule.list({limit, offset})`、`schedule.view({id})` 和 `schedule.history({id, limit, before?})` 提供列表、任务版本和投递记录。`schedule.create` 接收名称、任务内容、触发规则和投递目标。`schedule.edit` 接收 `{id, action, expectedUpdatedAt, patch?}`，仅更新 patch 提供的属性，删除使用 `action: 'delete'`。`schedule.run({id})` 请求投递一次。设备写入权限来自 `/api/host-state-access`。支持操作回执的网关可通过 `/api/operations` 提交这三类写入，鸿蒙端按主机保存最近一项待核对的回执编号和关联任务标识。

投递历史中的 `messageId` 与 `targetSessionId` 用于向 `session.deliveryStatus` 提交 `{sessionId, messageId}`。执行状态由网关按对应会话的队列和轮次证据判断。客户端收到了投递回执但没有匹配的执行证据时，显示执行状态未证实。

目标读取使用 `session.list` 的 `projections.values.goal` 或 mux 的 `session/projection` 帧（`key: "goal"`）。客户端兼容扁平对象、`{goal: …}` 包装、显式空值和旧版 `cleared` 状态。目标阶段为 `active`、`paused`、`blocked`、`complete`。新建用 `goal.create` RPC 和 `{sessionId, objective}`。修改、暂停、恢复、完成和清除分别用 `goal.edit`、`goal.pause`、`goal.resume`、`goal.complete` 和 `goal.clear`，均需传 `{sessionId, ref: {id, revision}}`，修改还需传 `objective`。网关声明支持操作回执时，这五种操作可走 `/api/operations`。鸿蒙端从目标投影核对效果，结果不明时刷新读取，无自动重发。

斜杠命令走插件的 `ctx.commands.execute`。客户端按会话读取 `GET /remote/api/command?sessionId=...`，技能可通过 `skills.list` 读取。执行使用 `POST /remote/api/command` 和 `{sessionId, line, async: true}`。当回复包含 `accepted:true` 时，客户端用 `GET /remote/api/command-status?sessionId=...` 核对同一操作的终态。收到模糊结果或不同操作的回执时不自动重发。

`/export` 的成功回执表示主机已准备归档。客户端以 `HEAD` 探测 `/api/session.export?sessionId=...&includeDescendants=true`，再以 `GET` 读取 ZIP。鸿蒙用 Bearer 请求头鉴权，通过当前主机的连接方式传输，失败后的下载重试无需再次提交命令。

网关通过点号 RPC 与 generated slash RPC 双向适配 DSH 版本。在点号 RPC 返回 404/405/501 时，网关只对已知的无副作用或客户端既有 RPC 尝试对应的 slash RPC；成功后切换实时采集器。`/feedback` 只有 `includeDiagnostics: true` 时才把当前脱敏诊断快照交给收集器，客户端默认不勾选。

普通 `/feedback` 正文上限为 20000 个 UTF-16 单元，投票编码上限仍为 2000，网关/配套收集器请求体上限为 256 KiB。收集器正文落盘后返回 `messageSha256`，网关核对已提供的摘要；旧服务明确拒绝长度/请求体时返回可辨识的 `collector-message-limit` / `collector-body-limit`，摘要不一致返回 `feedback-content-unconfirmed`，不裁剪或自动重发正文。轮询缓冲保留完整事件，按条数和总字节目标淘汰整条记录，与 WS 正文一致。详见[限制审计](../size-limits-and-chat-copy.md)。

generated Remote 的 `api-session/activity(sessionId, updatedAt)` 统一转换为 `host/session-activity`；手机和桌面端用它增量更新列表排序，避免新版 DSH 按需会话读取时每次活动都全量拉取。Remote/legacy 请求失败的诊断只记录 RPC 名称、HTTP 状态与稳定错误码，不记录错误正文。

### `/handoff` 跨端接续指针（2026-09-19 新增）

网关单条记录式端点，Bearer 鉴权，用于设备间接续提示（"在 xx 设备上打开过"卡片）。只传指针不传消息内容，消息仍走实时通道。

- **PUT**（写方离开会话时调用）：请求体 `{ sessionId, title, device, clientId, at }`——`sessionId` 目标会话 id；`title` 会话显示名；`device` 写方设备名（`deviceInfo.marketName`）；`clientId` 写方客户端 id（`StorageService.getOrCreateClientId`）；`at` 毫秒 epoch。网关整条覆盖存储，7 天过期。
- **GET**（接收方打开会话列表时调用）：返回 `{ok: true, handoff: 记录或 null}`。客户端必须**按 `clientId` 排除自己写入的记录**，`at` 超过 7 天视为过期忽略。
- **DELETE**：清除记录。
- 鸿蒙重写端从会话列表核对接续指针，发布数据只包含上述五个字段。重写端的「忽略」按设备和主机保存该条记录的标识。网关实现见 02-gateway.md §4。
- 兼容约束：字段只增不改语义；旧网关无此端点时客户端必须静默降级（不展示卡片、不报错）。

模型配置沿用 DSH 已声明的设置/凭据服务：`llm.providers` 和 `settings.describe` 读取提供方与设置元数据，`credentials.describe` 只读取“是否已配置”等非秘密状态，`credentials.set/unset` 写入或清除密钥，`settings.mutate` 保存 API 地址、协议和模型目录，`llm.discoverModels` 获取候选模型，`settings.openDocument` 请求 DSH 打开配置文件。客户端不得把 API key 写入 localStorage、URL、二维码、反馈或日志。

模型目录中的单个模型可以附带思考深度元数据，Remote 不新增 RPC，继续通过既有 `session.selectModel` 的 `reasoningEffort` 传递用户选择：

```json
{
  "id": "custom-reasoner",
  "name": "Custom Reasoner",
  "reasoning": {
    "efforts": [
      { "id": "fast", "name": "快速", "description": "低延迟" },
      { "id": "deep", "name": "深度", "description": "更充分的推理" }
    ],
    "defaultEffort": "fast"
  }
}
```

`reasoning.efforts[].id` 是传给 DSH 的选择值，`name` 和 `description` 只负责显示；Remote 不假定第三方 API 使用哪一个 HTTP 字段。实际请求参数由 DSH 提供方适配器解释并序列化，不支持该值的适配器应返回错误或忽略该选择。旧模型没有该元数据时，客户端继续使用 `low/high/max` 兼容档位。

## 6. 版本与能力

基础月度中转的 `/health.capabilities` 分别提供 `chatFileUploadMaxBytes`（5,000,000）、`filePageUploadMaxBytes` 和 `filePageDownloadMaxBytes`（各 10,000,000）。下载字段为 null 或缺失时，客户端不推断基础档限制。文件页下载用 `GET|HEAD /fs/file?path=…&download=1`，图片预览继续使用原请求。续传带 Range、If-Range，客户端核对 ETag 和 Content-Range。

`/health` 的 `protocol.version` 和 `capabilities` 是能力协商入口。新增能力应：

1. 增加能力字段并保持旧端回退；
2. 同时更新手机端、桌面端和必要的管理页；
3. 补测试，证明旧网关不会被新版客户端直接拒绝。

### 当前事件、异步与缓存契约

新版 DSH 生成中的输出经 mux 的 `session/reasoning` 帧传递。已有 `partialReasoning` 继续承载思考块，可选 `partialText` 承载文本块，字段均为可替换快照。每个块含 `turn/step/index/text`，空数组清除对应预览。`session.history` 的响应也可带这两个字段。预览没有持久化消息序号，正式消息以 `assistant/message` 和历史接口为准。旧上游仍可发送 `assistant/chunk` 和 `reasoning-chunks`。

DSH 0.2 Inbox 的 `next-turn` 转换为 `queued`，`next-step` 中的用户消息转换为 `steering`，其他上下文转换为 `context`。队列保留消息 id 与 content，替换和空列表都是有效状态。普通会话订阅 job/list roster，替换/清空后更新重放基线；子代理查询从持久投影兼容，不能继续假定旧 subagent.list 必定存在。归档成功回执先更新网关已提交状态，不等待 workspace 流才报告归档。

鸿蒙端用 `subagent.list {parentSessionId}` 逐级读取目录。读取子代理历史和图片附件时，`sessionId` 为子会话，另带直接父会话的 `parentSessionId` 和 `subagentMode`。仅对目录中仍为 `running` 的 `continuable` 条目提交 `subagent.interrupt {parentSessionId, childSessionId, mode: "continuable"}`。客户端以同一父会话的目录状态核对停止效果。

鸿蒙端通过 `session.queueState` 读取 `{items, seq, running}`，通过 mux 的 `session/queue` 帧同步替换队列。当设备的 `GET /api/host-state-access` 返回 `writable: true` 且会话未归档时，应用可在重新读取快照后提交 `session.updateQueue`。写入传 `{sessionId, itemId, action: {kind}}`。纯文本 `edit` 还传 `action.content` 和 `expectedContent`。仅主机运行中且条目为 `queued` 时提交 `steer`，`context` 不参与写入；单条插队先由用户确认，只提交一次写入，被拒绝或结果不明时保留条目并提示，不改走 `session.prompt` 排队发送。支持回执的网关使用 `/api/operations`，结果不明确时刷新读取状态。

鸿蒙输入框通过 `session.prompt` 提交当前草稿，发送模式为 `queue` 或 `steer`。输入框的插队入口使用当前会话运行状态与 `queued` 条目共同判断；斜杠命令沿用原入口。点击与长按使用同一个提交入口，长按后的尾部点击被忽略。支持回执的网关使用同一个操作编号查询结果，旧网关使用一次 RPC。插队确认需要 `accepted: true`。主机拒绝或回执缺失时客户端保留草稿，不自动降级为排队发送，用户可以核对会话与队列。

鸿蒙输入框独立读取 `fileReferences.list` 和 `sessionReferenceResolver.candidates`，参数均为 `{ sessionId, query }`。文件候选保留主机路径，目录以斜杠结尾，路径中的空格用 `@"…"` 语法保留。会话候选保留主机的规范 `@[label](dsh-session:…)`，客户端会核对 URI 与该候选的会话标识。引用作为普通消息正文的一部分提交，由主机解释。

鸿蒙端仅在网关声明 `sessionContinuation` 和操作回执能力、`conversationContinuation` 与当前会话某条失败的 `turn/end` 序号一致时显示继续生成。资格来自最新历史投影和 mux 的同名 `session/projection`。客户端在 `/api/operations` 提交 `session.continue` 和 `{ sessionId, ending }`。网关再次读取主机投影，通过后用同一操作编号调用主机的空内容提示。鸿蒙必须收到方法、编号和接受状态都匹配的回执。重启后的核对仅读取原回执。

连接上下文包括规范化地址、令牌与 generation；会话操作另捕获 sessionId/请求序号。请求开始、回执、body 读取及 finally 均检查归属，A→B→A 也不能放行第一次 A 的旧结果。history.js 按连接身份分区缓存与分页，切换时不复用旧会话的队列、模型、审批或文件路径。

Web 轮询使用 mux/host 独立长请求（wait=25000）与 since 游标；4 秒是任务检查周期。weak/normal/auto 是网络偏好，不是新的协议版本。goal phase 为 active/paused/blocked/complete，completed 不能替代 complete。

## 7. 边界与禁止事项

### 0.8 操作回执与事件实例

`/health.capabilities.operations=1` 时，Web 客户端对受支持的写入使用 `POST /api/operations?id=<稳定操作ID>`，body 为 `{method,payload}`；返回 202 表示已记下意图，不表示上游完成。随后只用 `GET` 查询同一 ID。响应 phase 为 `running|complete|rejected|unknown`，终态 result 保留原 RPC `{result:{ok,value|error}}` 外形。不同 payload 重用 ID 返回 409。

回执按上游地址、认证凭证和 ID 隔离，最长保留 24 小时、最多 1000 条；只存操作元数据、请求摘要和必要结果，不存输入正文或令牌。重启前仍在运行的回执恢复为 unknown，不重新执行。旧 DSH 的执行与网关记账之间没有跨进程事务，unknown 必须由用户核对，不能解释为失败后可安全重发。旧网关不声明此能力时保留原 RPC 路径。

`/api/events.poll` 新增可选 `epoch` 参数及响应 `epoch/reset/baseline`。网关实例变化、序号回退或缓冲截断均可触发 reset；客户端清理旧游标，处理基线和新事件，重新同步会话。baseline 来自 collector 的当前会话及待处理请求重放记录，不是完整历史。移动 Web、桌面 Web、Android 后台和 HarmonyOS 轮询都读取该实例标识。WS 仍遵守仅下行协议，慢客户端积压超过上限后断开并按既有重连/轮询机制恢复。

Android 可用收件箱登记返回的 `notice` 设置 `X-Dsh-Remote-Inbox-Notice` 请求头。已认证的 mux 轮询响应可附带 `inboxPending`，只含当前凭据和设备名下的待接收标记，用逗号分隔。空字符串表示没有待接收文件，缺少字段时保留上次状态。标记不能用于接收文件。

RC.28 的 Android 接收器可加 `X-Dsh-Remote-Inbox-Since`，传上次收到的标记列表，空列表用 `-` 表示。请求建立时若列表有变化，立即返回。入箱或处理结果持久化后，仅唤醒对应设备列表已变化的 mux 长轮询，响应前复查授权。该机制不推进事件序号，不向事件日志写文件名或下载票据。旧端省略此头时仍可收到等待期间的变动，旧网关按原有轮询节奏返回。收到快照与 Android 系统成功投递提醒分别记录。

`/api/events.poll` 另增可选 `pending` 窄查询（`pending=1`）。响应新增 `pending` 数组，只含 collector 重放基线中仍待处理的 `approval/requested` 与 `question/requested` 记录；`since>0` 的增量轮询也能取到它们，用于补发此前未投递的提醒。`pending` 与 `since` 无关，首次/重置响应里可能与 `baseline` 重复，客户端必须按请求身份去重（Android 的 `seen:` tombstone 已保证同一请求只提醒一次）；resolved 事件在网关重放表里删除对应条目，不会复活。`pending=0` 或省略参数时响应不含该字段，其他取值返回 400 `bad-pending`。`pending` 不改变 `events`/`latestSeq`/`reset`/`baseline` 的既有语义，也不作为长轮询的唤醒条件（避免客户端拿同一快照忙轮询）。旧客户端完全兼容；旧网关忽略未知参数，新客户端退化为原来的“仅重置补发”行为。

- 不把二维码、HTTP API、WS、文件传输和 DSH RPC 混成一个未经说明的“万能协议”。
- 不因为 HTTP `/health` 返回 200 就声称实时链路健康。
- 不在前端或插件内复制一套与 DSH Web 不一致的 RPC 字段。
- 不直接修改插件同步副本；协议相关源码只改根目录源文件。

## 8. 测试与验收

- `tests/network-regression.test.js`：实时协议、服务器状态、二维码结构与兼容回退。
- `tests/user-flows.test.js`：RPC、消息、文件、管理和公告全链路。
- `tests/gateway.test.js`：鉴权、事件轮询、WS、文件安全。
- 需要人工确认时，至少用一个有多个 LAN 地址的主机生成二维码，扫码后检查服务器列表和实际连接地址。

## 9. 修改前检查清单

- 这个字段是新增契约还是已有字段的语义变化？
- 手机端和桌面端是否都读取它？
- 旧二维码、旧网关或旧 App 是否需要回退？
- 是否需要同步 plugin public 副本？
- 是否补了结构测试和至少一个真实/隔离流程测试？

## 10. 赞助三端与插件只读适配（2026-11-01 开发变更）

- 赞助接收端：`/sponsor/api/applications` 创建编号，`/applications/:id` 以独立 Bearer 查询/提交；可复制的 `申请编号.随机凭证` 只用于恢复查询，不是中转密钥，不放入 URL。
- 管理端：`/sponsor/api/admin/config` GET/POST 读写布尔 `accepting`，环境紧急暂停优先；`/admin/applications/:id/revoke` POST 接收非空 `note`，只撤销该申请当前服务月的资格。列表可含受限 `usage`（month、online、usedBytes/limitBytes/remainingBytes/resetsAt），不返回凭据。
- 客户端：`/relay` 状态新增 `quotaPeriod: day|month`、`monthlyLimitBytes: number|null`、`fileTransfer: boolean`；旧响应缺字段仍兼容。文件限制由云端执行，界面说明不是授权依据。
- 任务看板：原生 `taskBoard.snapshot()` 接受 schema 6/7，投影仍返回 Remote `schema:1`；不透传新增 provider 配置或电源控制，schema 8 等未知值返回 unsupported。
- 团队：原生状态路由 404 返回 `available:false,code:endpoint-missing`，不把 404 当成卸载证据；原生 401/403 映射 host-denied。工作区成员边界不变。

### 电脑操作预览

- 手机由本轮 `tool/call` 与同一调用的 `tool/result` 关联截图。普通图片和其他工具的图片不能填充卡片。截图沿用 `session.attachment` 的会话归属校验。授权走 `user-questions/request`，响应使用原始选项，界面翻译不参与协议。
- `GET /remote/api/cua-preview?sessionId=…` 在直连私网和网关内置的普通、加密中转上可用。网关验证直连或已登记的中转回环连接，覆盖客户端标记为 `cua-direct` 或 `cua-relay`。拒绝只读设备、普通公网代理和 Cloudflare 临时隧道。中转只允许单个会话 ID 和可选的 `live=1`，不接受 `shot`、`status` 或窗口参数。基础 HTTP 中转允许 GET 及对应预检，响应限制为 512 KiB。
- 打开卡片只检查可用性。手动开启才取帧，关闭卡片、切换会话或连接、进入后台及本轮结束均会停止取帧。重开卡片时默认关闭。
- `POST /remote/api/cua-snapshot?sessionId=…` 仅接受一个会话 ID。网关区分直连与公网，拒绝只读设备和附加的实时参数。插件复核原会话、窗口和授权，按次返回 PNG，不写入会话。直连冷却 1 秒，公网 5 秒。宿主接口不兼容、授权失效或超过 10 分钟时不可用。
- 仅 `live=1` 申请或续期 1.6 秒的实时预览。每次最多取一帧，窗口选择由桌面端 DSH 的 appCast 完成。仅本机经宿主认证的渲染端通过 `POST /remote/admin/api/cua-source` 交换任务与 JPEG。手机不可传入窗口句柄、输入事件或程序。宿主没有窗口预览能力时保留截图路径。实时帧不写入会话、磁盘和图片缓存。

## 11. 未决事项

- [自备公网入口与自动 P2P](../plans/0.10.1/public-direct.md)还需验证可信绑定、实际传输与路径恢复。局域网权限不随地址扩展到公网。
- [自定义页面包](../plans/0.10.1/customization.md)支持导入、授权和回滚。第三方适配与页面更新后的状态恢复需要单独验证。
- [Remote UI v1](../plans/0.10.1/remote-ui-v1.md)已支持发现、快照、受控操作和增量更新。组件和能力协商仍按实验协议演进。
- [中转兼容与容量验证](../plans/0.10.1/relay.md)记录多设备共享带宽和迁移验证。客户端版本不决定套餐变更。
- 当前二维码使用重复 `server` 参数；暂不改成 JSON/Base64 承载，以保持可读、兼容和低改动。
- /handoff 已实现；旧客户端可忽略，旧网关无端点时消费者须静默降级。

历史变更见[模块历史记录](../archive/module-changes.md)。
