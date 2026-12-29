# Android 壳与后台服务模块

> 源码核对：2026-10-17，仓库 0.8.0-rc.3。应用 ID：`com.dshremote.app`。
>
> [模块索引](README.md) · [使用与平台差异](../usage.md)

## 1. 模块定位

Capacitor WebView 承载根 `public/`，系统层负责下载、安装、inset、后台轮询、通知和 deep link；峰谷提醒使用主机 `dsh-cost-meter` 的规则，由 Android 接收器发送通知。功能测试页保留导航，Android 的 ASR 页面、SpeechRecognizer 桥和麦克风权限已移除；鸿蒙的诊断是独立实现。

### 多主机迁移

已启用的加密中转配置最多 8 个，防降级标记单独保留，不占用启用名额。后台事件池最多 16 条并发通道，按主机数量缩短单轮长轮询等待。解码后超过 128 Ki 字符的响应限两个同时读取，单响应上限 12 Mi 字符。读取失败不推进游标。峰谷提醒只跟随当前主机，后台事件订阅仍可包含多台主机。见 `tests/pending-notifications.test.js` 与 `tests/fixtures/android-multi-poll.cjs`。

## 2. 代码结构

| 文件 | 作用 |
| --- | --- |
| `android/app/src/main/java/com/dshremote/app/MainActivity.java` | WebView、UpdateBridge、BackgroundBridge |
| 同目录 `CloudRelayActivity.java`、`CloudRelayRegistration.java` | 官方办理页、申请状态查询、站内消息、激活文件交接 |
| 同目录 `RemotePollService.java` | 双通道事件轮询、后台通知、gzip 解码 |
| 同目录 `PollBatch.java` | 游标/reset/seed 判定、baseline+事件+pending 合并与窄查询过滤的纯 JVM 策略 |
| 同目录 `TaskNotifications.java`、`TaskReminderPolicy.java` | 前后台共享任务状态、独立结果渠道、按会话/轮次去重和通知跳转 |
| 同目录 `LanDiscovery.java`、`LanPairCrypto.java`、`PairedRoute.java` | Wi-Fi 搜索和限时配对、已配对主机地址找回、后台请求前的主机校验 |
| 同目录 `PeakReminderService.java`、`PeakReminderPolicy.java` | 从主机更新峰谷通知时间表，后台发送、去重、限时补发和过期停用 |
| `android/app/src/main/AndroidManifest.xml` | 网络、相机/通知、安装、服务和 deep link |
| `android/app/build.gradle`、`android/variables.gradle` | 版本、SDK、现有依赖和侧载签名 |
| 根 `capacitor.config.json` | Web 资源入口 |

## 3. 当前功能

- 相机/相册由已有 Capacitor 能力提供，配对 deep link 交给 WebUI。
- 系统 Downloads 文件下载，APK 进度/速度、SHA-256 校验与安装器。
- 后台轮询与任务完成通知；峰谷时间在 DSH「设置 → 费用 → 峰谷计价」配置（`dsh-cost-meter`），手机本地开关决定是否发送 Android 通知，升级清理旧固定通知计划。
- Android 最低 SDK 24，compile/target SDK 36，构建使用 JDK 21。

## 4. 具体实现方式

`RemotePollService` 给普通消息汇总标记 `pending_messages`，`MainActivity` 转成 Web 导航的 `kind: "messages"`。普通消息只打开对应会话。审批和提问走各自的请求标识。删除活动地址还需单独停用峰谷提醒，更新轮询列表无法清空独立保存的提醒凭据。回归用例见 `tests/android-multihost-routes.test.js`。

MainActivity 注册三个 JS 对象：`NativeUpdate`、`NativeFile` 复用 UpdateBridge，`NativeBackground` 使用 BackgroundBridge，不再注册 NativeAsrTest。新版下载校验与安装复用同一文件；旧壳通过兼容方法处理，不能假定都有完整进度。

0.8.2-rc.1 新增 `NativeLan`，限时配对在「连接 → 搜索电脑」启动约 6 秒 Wi-Fi IPv4 广播；不长期搜索、不逐个探测 IP，关闭/退后台销毁搜索。配对码是电脑主动开放时生成的一次性随机码；先验证电脑的 HMAC 证明，再以 ECDH/AES-GCM 解密设备凭据，独立密钥由现有服务器列表保存。网络访问增加系统 `ACCESS_NETWORK_STATE` 权限，没有新增第三方依赖。完整协议见 [跨模块契约](01-contracts.md)。

0.9.5 在首次连接页直接提供「扫码连接电脑」。新版设置页的连接码携带一次扫码标识，App 连接后回传，电脑可自动收起对应的配对码。开启自动选址后，优先验证同主机的直连地址，直连失败才尝试已确认的公网中转。局域网恢复后可转回直连。手选地址和排除项仍然生效。

已知主机标识时，`NativeLan.rediscover` 可在当前 Wi-Fi 下短时查找这台主机。候选必须通过带签名的地址探测，不能凭广播结果向新 IP 发送访问令牌。后台轮询及峰谷提醒通过 `PairedRoute` 校验配对地址。

任务结果渠道为 `dsh_remote_task_results`，首次创建为高重要性；不会修改后台常驻渠道或覆盖用户系统设置。`TaskReminderPolicy` 追踪已观察运行与终态，清除目标不提醒、初始空闲和回放只建状态；成功投递后才写入已提醒标记，失败可重试。失败/目标完成可升级同一轮通知，多个会话及新轮次不会互相覆盖。任务结果沿用审批通知的凭据指纹与会话跳转，Intent 不含访问令牌。前台事件与双通道后台轮询共享有界持久化状态；旧网关没有 epoch 时用独立 seeded 标记，避免一直当成首次回放。服务时限与 Doze 限制不变。

0.8.2-rc.2 修正跨通道乱序：只由全局 `host/session-status` 建立、结束运行周期，不再把晚到的 `turn/start/end` 或 `agent/status` 再计为一轮。会话日志中的目标完成仅补充已知活动周期，执行失败可升级已知周期结果；没有可关联周期时不凭日志新建周期。旧 RC 的已计数周期首次接入 host 状态时保守承接，避免升级补发。网关为 host 状态/错误帧附加 `remoteEventId`（epoch、通道、序号），WS 与 poll 共用，Android 保存有界处理回执，系统拒绝投递时不消费回执；旧网关缺少该字段时退回周期状态判定，不把上游 `rpcId` 当作通用事件 ID。

后台补拉先合并 baseline 与本批新增帧，处理全部 resolved 后再决定 requested 的提醒；前台降级轮询也先把本批 resolved 送入系统桥，避免已经处理的审批/提问短暂响铃。真正的实时 requested 仍及时提醒，不延时等待未来的 resolved。审批测试使用实际 `notify` 结果：权限预检查后系统拒绝投递也返回 false，成功提交仍不等于用户实际看到、听到通知。

后台轮询可靠性修复（`codex/feat-bg-poll`）：`RemotePollService` 每轮请求 `/api/events.poll?...&pending=1`，把网关仍待处理的审批/提问重放记录与 baseline、增量事件合并为同一批，再交给 `PendingNotifications.handleBatch()`。这样提醒当时因通知开关关闭、系统权限/渠道被拒、通知被清除或服务重启后从持久化游标继续而没发出时，后续增量轮询会补发；批次内先处理 resolved 再发 requested，`seen:` tombstone 保证同一请求只提醒一次，已 resolved 的旧 pending 不会复活。游标/reset/seed/批次合并/窄查询过滤抽到无 Android 依赖的 `PollBatch`，用 JDK 假 JSON 类测试。配置变更语义：关闭轮询后不再有后台提醒，正在等待的长轮询返回时会因 enabled 或服务代次不匹配丢弃；切换服务器或令牌时取消旧身份已投递的审批与任务结果通知、清除该身份的 run/running/posted 任务状态并重置游标，保留 `seen:` 去重墓碑；修改间隔立即重排轮询，in-flight 结果不会重复提醒。前台桥 `handlePendingEvent` 只接受当前保存的主机/凭据，旧身份的晚到帧不会新建通知。

RemotePollService 的 SharedPreferences 为 `dsh_remote_bg`；mux/host 独立轮询，保存 seq，401 达阈值后标记失效并停止。网络恢复补查，接受 gzip。Doze/厂商后台限制会延迟，前台服务不能保证无限保活。

`PeakReminderService` 每 5 分钟读取认证只读接口 `/remote/api/insights/peak-reminders`，每 30 秒检查有效缓存中的变化点，不再写死 9/12/14/18 点。旧通知 8801–8804 在启动时取消，当前通知使用独立渠道。接收器重启不重复发出已成功通知的变化点，断网时仅用有效期内缓存，晚到最多补发 30 分钟。具体接口、限制和验收见[峰谷通知与 issue #18](../peak-reminders-and-issue18.md)。鸿蒙端仍是自己的代理提醒实现。云端公告与投票不是该服务的职责。

### 云中转申请和站内提醒

0.9.5 办理页在显示付款码前校验联系邮箱，付款后用户仍需提交截图。服务端能力与旧服务的本地暂存范围见[付款前保存联系邮箱](../relay-sponsorship-pilot.md#付款前保存联系邮箱)。

已登录且具有写权限的设备可通过当前主机发起短时续费授权。Android 在确认主机未切换后打开 `#bound`，使用定向 WebMessage 传递本次授权，办理页不写入普通申请存储，也不开放激活通道。授权不出现在 URL、扫码内容或网关状态中。通过主机办理时，图片和本次订单邮箱由专用页面直接提交到中转服务。

Android 构建时由 `bundleRelayApplicant` 仅打包申请人的 HTML、CSS 和 JS。专用 WebView 在原 HTTPS 地址读取随包资源，沿用已有存储，申请接口仍访问固定服务域名。续费和加购入口分别定位到 `#renew` 与 `#add-packs`，未保存凭证时先恢复申请，有待提交订单时先核对原单。领取激活文件必须由用户点击，交接只使用当前页面的受限消息端口。

「更多 → 云中转」可在未连接主机时开通、查看申请、继续办理、续费和给运营留言。办理页把查询凭证保存在 App 内官方 HTTPS 源的 WebView 本地存储中。原设备保留应用数据时会自动读取。换设备、清除数据或从其他浏览器申请时，使用原查询凭证恢复。仅凭连接主机不能恢复其申请身份。

会话首页提供可关闭的提醒。未提交的申请引导补交资料，过期且未提交的编号引导联系原申请的运营人员。两者均不推断是否已经付款。当前申请和原服务的未读消息分别进入对应的收件箱。服务到期前 7 天、3 天、24 小时及到期后分档提醒，已提交续费时引导用户查看进度。关闭记录按编号摘要、消息更新时间或服务到期时间及档位在本机保留，最多 64 条。关闭提醒不会将消息标为已读。

`MainActivity` 在前台每分钟查询一次，单次最多等待 12 秒，退后台销毁查询 WebView。从办理页返回后重新读取申请，未保存申请时停止轮询。主界面通过 `NativeBackground.cloudRelayReminder()` 获取经过筛选的状态摘要，查询凭证、邮箱和消息正文均留在办理页。未登记时，设置页外仅对已连接主机每 15 分钟至多查询一次中转状态，提醒仅适用于官方中转。自建服务不会引导到官方续费页。

自动配置仍需申请通过审核。已验证身份的局域网主机换地址后，App 按配对主机标识与原授权的组合摘要核对。原来只记录地址的申请须先在原地址和原授权下匹配，再升级为已验证身份。没有主机管理权限时仍需在主机确认导入。

## 5. 制作目的

复用 WebUI 业务，同时通过系统能力完成手机权限、安装及后台工作；浏览器不伪装具备 Android 桥。

## 6. 接口与数据契约

| JS 对象 | 方法 |
| --- | --- |
| `NativeUpdate` | `getInsets()`、`getDownloadStatus()`、`downloadAndInstall(url)`、`downloadVerifiedAndInstall(url,expectedHash)` |
| `NativeUpdate` 更新公告 | `isAppUpdate()` 判断覆盖安装，`getInstalledVersion()` 提供版本，`getInstalledUpdateNotes()` 读取 APK 内的本版说明 |
| `NativeFile` | `downloadToDownloads(url,name,token)`、`exportDiagnostics(json)`、`getDiagnosticExportStatus()` |
| `NativeBackground` | `saveBackgroundConfig(json)`、`getBackgroundConfig()`、`savePeakReminderConfig(json)`、`getPeakReminderConfig()`；旧 `startPeakReminder()` 仅恢复已有插件规则配置，`stopPeakReminder()` 停止提醒 |
| `NativeBackground` 任务提醒 | `handleTaskEvent(base,token,json,replay)`、`testNotification(kind)`、`dismissTestNotification(kind)`、`openNotificationChannel(kind)`。配置读回含审批、任务、峰谷提醒渠道的启用状态 |
| `NativeBackground` 会话已读 | `notificationReadBoundary()` 在请求最新历史之前取值，渲染后在可见页尾用 `readSessionNotifications(base,token,sid,before,resultSeq,messageSeq)` 清理同一身份和会话的旧提醒，保留去重状态 |
| `NativeBackground` 悬浮窗 | `floatingShortcutEnabled()`、`setFloatingShortcut(enabled)`、`takeFloatingShortcut()`。独立前台服务只展示用户开启的快捷入口，菜单不读取或执行会话内容 |
| `NativeLan` | `search()`、`getState()`、`pair(hostId,code)`、`takePairResult()`、`rediscover(nonce,proof)`、`readRoutes(nonce)`、`cancel()` |

后台配置包含启用、间隔、base、token、clientId 与任务完成通知设置。凭证只用于本地请求，不进入通知/日志。桥接存在性必须先检查；下载状态回调按生产实现处理，不以旧方法推断新壳能力。后台轮询请求 `GET /api/events.poll?kind=mux|host&since=N&wait=25000&pending=1&epoch=...`；响应在旧字段之外可带 `pending` 数组（仍待处理的审批/提问重放）。旧网关忽略该参数，客户端按“无 pending”降级。`handlePendingEvent(base,token,json,enabled)` 在已保存配置存在时只处理匹配的 base/token；`saveBackgroundConfig` 检测到主机/凭据变化会清理旧身份的通知与任务状态。

版本从根 package 读取；RC versionName 连字符转点。versionCode 的独立发布计数与签名策略见[构建发布](../release.md)。目前使用仓库侧载 debug 签名，不能表述成商店正式签名。

## 7. 边界与禁止事项

不新增第三方库；保留已有 Capacitor/AndroidX 边界。不开启任意网页调用 Native bridge 的路径。文件通过系统能力处理，更新不绕过系统安装器。不能把浏览器测试当作相机、后台或安装真机通过。

## 8. 测试与验收

`tests/apk-progress.test.js` 验证下载与桥契约，`asr-test-ui.test.js` 验证 Android ASR 已移除，`mobile-select-peak-reminder.test.js`、`peak-reminders.test.js`、`android-background.test.js` 验证插件规则、手机开关、旧通知清理、发送边界与后台状态。构建见[开发指南](../development.md)，真机单独检查扫码、权限、通知、深链、安装/升级、后台与弱网。

新增 `tests/lan-pairing.test.js` 的 loopback UDP、完整网关鉴权/撤销与实际 Node↔Java 加密互通，`lan-discovery-ui.test.js` 的搜索/取消/凭据消费，`pending-notifications.test.js` 的实际 Java 通知策略与 OS fakes。后者同时覆盖 `PollBatch` 的游标/合并/窄查询过滤、两轮增量只提醒一次、通知关闭后补发仍待处理请求、resolved 不复活，以及切换主机/凭据只清理旧身份的通知与任务状态并保留 `seen:` 墓碑。以上不代表真机 Wi-Fi、ROM 通知、息屏或覆盖安装已通过，须单独验收；浏览器与鸿蒙未新增发现入口。

`tests/sponsor-entry.test.js`、`tests/relay-settings.test.js` 用合成数据覆盖查询范围、过期草稿、站内消息、续费提醒及自动配置。真机还需检查 WebView 存储跨重启保留、前后台切换、离线恢复和返回原收件箱。

## 9. 修改前检查清单

- 是否必须系统桥，还是已有 Web 功能即可？
- 是否改变桥 JSON、后台 preference、通知或版本映射？
- 是否覆盖新版/旧壳、拒绝权限、下载损坏与网络中断？
- 是否同步根 Web 资源并记录 APK/真机验证范围？

## 10. 未决事项

`E2eeTls`/`E2eeProxy`/`E2eeBridge` 为默认不影响旧连接的试验性原生中转适配：系统 TLS 1.3、本地证书配对、进程内回环路由，WebUI/后台/更新共用；加密模式不支持系统 DownloadManager 文件下载。已做 JDK 互通和 APK 构建，未做 Android 真机验收或云端部署，详见[接入说明](../relay-e2ee-integration.md)。

后台可靠性取决于 Android 和 ROM。versionCode 已改为独立发布计数，同版本重建不递增、新版本发布加一；计数校验、旧码过渡及真机升级验收见[构建发布](../release.md)。

### 2026-12-28 本机更新公告

- 用当前包的安装与更新时间识别覆盖安装，兼容升级前尚未记录版本的客户端。时间戳留在本机。公告按已安装的正式版或 RC 版本去重，跳过开发版。仅当 APK 自带的 `public/update.json` 与安装版本一致时读取说明。缺失时仍展示版本信息。未提供安装信息的旧壳跳过提示。
- 带快捷悬浮窗的客户端使用 `NativeBackground.floatingShortcutEnabled()` 读回开关，只有用户切换时才调用 `setFloatingShortcut(boolean)`。订阅 `dsh-floating-changed` 与恢复前台事件，拒绝授权时允许重试。没有这两个方法时隐藏该项。
- 悬浮球按圆形裁切应用图标。向外拖至左右边缘或选择「贴边隐藏」会缩小窗口并显示恢复箭头，轻点或向内拖动恢复。仅拖动高度不会切换隐藏状态。位置和隐藏状态由 Android 本机保存，旋转后按可用区域重新定位，不同步到设备树。
- 用合成桥验证开关逻辑，联调包本地构建通过。真机仍需覆盖安装、拒绝后重试、授权返回、关闭及重启验收。未安装或发布。
