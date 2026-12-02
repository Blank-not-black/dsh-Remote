# HarmonyOS ArkUI 客户端模块

> 源码核对：2026-10-12。根项目 0.7.4；本工程 manifest 为 0.6.26 / 6269。
>
> [模块索引](README.md) · [目录守则](../../harmonyos/AGENTS.md) · [自构建与签名](../harmonyos-self-build.md)

## 1. 模块定位

从零重写的客户端工程在 `harmonyos-next/`，使用独立的 ArkTS/ArkUI 源码和华为官方构建任务。它沿用网关协议与 `com.dshremote.app` 应用标识。下文的页面和服务清单描述 `harmonyos/` 旧版工程。

### 重写工程开发版

| 区域 | 当前行为 |
| --- | --- |
| `entryability/EntryAbility.ets` | Stage 模型入口和配对深链接收 |
| `pages/Index.ets` | 主机管理和配对、会话列表与归档、按工作区和 Agent 类型新建、分段文本历史、文本发送、待处理与断线恢复提示 |
| `components/QuestionForm.ets` | 主机提问的单选、多选、自定义回答和混合请求 |
| `components/PlanQuestion.ets` | 计划正文、按主机选项批准或继续完善，以及修改意见 |
| `components/SessionActions.ets` | 会话重命名、停止本轮、归档与恢复、置顶与取消置顶 |
| `components/MarkdownView.ets` | ArkUI 对话排版、可横滑的表格与代码块、块级剪贴板反馈 |
| `components/HostFilesPage.ets` | 主机目录、文本与 Markdown 预览、上传与下载进度以及文件选择和保存 |
| `services/ConnectionStore.ets` | 规范化 HTTP/HTTPS 网关地址、解析配对链接、在设备 Preferences 保存多主机及上次连接 |
| `services/Gateway.ets` | 网关健康检查、Bearer RPC、操作回执、`/api/respond`、WebSocket 握手凭证和长轮询请求 |
| `services/EventFeed.ets` | mux / host 双通道 WebSocket、重放、断线重连、长轮询回退与恢复 |
| `services/Interactions.ets` | 待处理帧的申请、撤销和基线恢复 |
| `services/PlanHistory.ets` | 从会话记录合并历史计划及主机结果 |
| `services/PlanMode.ets` | 合并主机的计划模式状态，并核对同一次斜杠命令的回执 |
| `services/SessionCatalog.ets` | 主机置顶集合、最近活动排序和工作区归组 |
| `services/HostFiles.ets`、`services/FileDownload.ets` | 远端路径边界和分段校验、暂存与设备文件选择器 |
| `services/FileUpload.ets` | 设备文件暂存、上传偏移恢复、SHA-256 校验和取消清理 |
| `services/AssistantPreview.ets` | 会话内的实时文本、思考块和旧版增量去重 |
| `services/Markdown.ets` | Markdown 分块和行内样式解析、链接筛选、富内容渲染预算 |

网关具备操作回执时，发送正文和新建会话仅各提交一次，后续按同一操作编号查询。旧网关使用既有 RPC。新建所用工作区与可选 Agent 类型来自主机，也可以跟随主机默认类型。提交结果不明确时需要用户核对会话。前台长轮询在网络恢复或网关实例切换后重新同步历史，并从基线恢复待处理列表。审批可以查看主机给出的原因和参数，再选择允许一次或拒绝。审批与提问都通过 `/api/respond` 向对应请求提交，主机撤销后移除该项。

使用 DevEco Studio 打开 `harmonyos-next/`，也可以按[构建指南](../harmonyos-self-build.md)调用 Hvigor，将工作目录换成 `harmonyos-next/`。本工程目标 SDK 为 `26.0.1`，兼容配置为 `6.1.0(23)`。开发 HAP 的版本号、签名和从旧版覆盖升级的策略需在分发前验收。

已在 HarmonyOS 7 26.0.1 的无窗口模拟器安装并启动开发 HAP。采用预填测试地址、令牌和文本的同源联调包，通过隔离运行的仓库网关和模拟 DSH 上游验证鉴权、会话列表、历史、发送和无需手动刷新的延迟回复。另验证了指定工作区及 Agent 类型创建、审批允许一次、单选和多选回答，以及待处理请求重连恢复和主机撤销。

回复生成期间显示流式文本，思考过程可单独展开。支持新版网关的可替换预览快照和旧 DSH 的增量帧。已在无窗口模拟器联调验证预览增长、思考展开、正式回复接管、迟到预览丢弃、旧版增量去重和失败尝试清理。网关的新版增量转换另有协议回归测试。

支持手动填写、使用系统扫码界面或粘贴配对链接添加网关。系统打开 `dshremote://pair` 时，客户端列出二维码中的网关地址，用户确认后才连接。首个地址优先，健康检查失败时尝试同一配对的备用地址。客户端通过无凭据的健康检查选定返回 DSH Remote 状态的地址，再发送访问令牌。主机列表保留已认证的地址和令牌，同一地址使用不同令牌时分别保存。断开保留主机，移除主机会清除保存的凭据。

无窗口模拟器已验证深链冷启动和前台接收、单地址链接、备用地址连接、已保存主机切换、重启恢复、移除和重写版单地址配置升级。扫码入口已调起系统相机授权界面，实际识别待真机验证。

从会话右上角的「操作」可以重命名、停止本轮和归档。已归档会话可查看历史或恢复后继续对话。应用按主机返回的归档集合更新列表，前台通过 host 事件同步运行状态和归档变化，通过 mux 事件同步标题变化。支持回执的网关为重命名、停止与归档保存操作编号，恢复会话使用已有的取消归档 RPC。结果无法确认时，应用提示核对主机状态。

主机提供置顶集合时，未归档会话的「操作」支持置顶和取消置顶。改动通过 `workspace.pinSession` 或 `workspace.unpinSession` 保存到主机。缺少可确认的回执时重新读取置顶集合，前台也会接收其他客户端触发的置顶变更。

列表支持「最近活动」和「按工作区」，设备会记住所选方式。两种排序都把置顶会话放在最前。按工作区时，置顶会话单独成组，其余会话依主机登记的工作区顺序分组，组内按最近活动排列。工作区归属优先采用主机登记，随后按工作目录匹配。

无窗口模拟器已通过隔离网关验证排序记忆、实时活动更新、跨端置顶同步、回执缺失后按主机状态确认，以及主机拒绝、归档会话和旧主机的界面行为。

无窗口模拟器已通过隔离网关验证重命名、停止与取消、回执拒绝及未确认、归档后的历史浏览、恢复和其他客户端触发的标题及归档同步。重命名联调使用预填测试标题，系统输入法录入待验证。

前台优先使用 mux 与 host 两条 WebSocket。每条连接独立处理重连和回退，连续失败三次后使用该通道的长轮询游标同步，约 30 秒后尝试恢复 WebSocket。新网关通过重放结束标记确认待处理请求基线。旧网关通过原有事件格式恢复，只有短时凭证接口明确不支持时才用 Bearer 请求头握手。进入后台会关闭两条事件连接，回到前台后重新同步。

无窗口模拟器已通过隔离网关验证双通道鉴权、待处理请求重放和撤销、增量回复、单通道失败和恢复期间的消息去重，以及进入后台断开和返回前台重建连接。使用隐去新能力的测试网关验证旧版握手回退。

对话历史和流式回复使用 ArkUI 渲染常用 Markdown，包括标题、引用、任务列表、表格、行内样式和围栏代码。HTML、图片标记及不支持的链接以原文显示。普通 HTTP/HTTPS 链接由用户点击后交给系统打开。已完成消息的围栏块可单独复制纯文本，复制 `md` / `markdown` 块会保留内部嵌套围栏和换行。流式预览在正式消息到达后启用块级复制。超出富内容渲染预算时保留完整的可选择原文。

无窗口模拟器已验证历史排版、横滑表格、流式预览增长和正式回复替换，通过隔离包的系统粘贴按钮逐块核对剪贴板原文。解析回归覆盖 CRLF、嵌套围栏、转义管道、链接筛选和渲染预算回退。

主机发来的计划审阅会显示在待处理列表和所属会话。可展开 Markdown 正文，按主机指定的选项批准或附上意见继续完善。审阅决定通过同一请求的 `/api/respond` 提交。计划审阅和普通提问同批到达时，可以组合为一份回答。主机撤销请求后，处理按钮会随之移除。会话中的「历史计划」根据已加载的记录显示正文和主机结果，仅供查看。

无窗口模拟器已通过隔离网关验证审阅重放、正文展开、批准、附带修改意见、混合提问、跨会话隔离、主机撤销和历史查看。修改意见通过隔离包预填测试文本，联调核对了实际交互请求的选项和意见内容。

主机提供计划模式状态时，未归档会话可通过 `/remote/api/command` 提交 `/plan` 或 `/plan off`。客户端核对同一次命令的回执，并以主机更新的会话状态确认切换。结果不明确时可刷新模式，用户核对后可恢复切换。

无窗口模拟器联调覆盖开启与退出、主机延迟确认、旧快照、操作回执不匹配、刷新期间不重复提交，以及缺少计划状态时隐藏入口。

会话列表的「文件」打开主机默认目录，会话内的「文件」优先打开该会话工作目录。目录返回和切换遵循网关返回的允许根，兼容 Windows 盘符、UNC 共享目录和 POSIX 路径。网关允许的文本可直接预览，Markdown 采用与对话相同的排版。

下载先读取主机文件大小及 ETag，再用 Range 和 If-Range 分段写入应用缓存，每段核对版本、范围和字节数。下载完整后才打开系统保存界面，由用户选择设备上的保存位置。取消下载或文件版本变化时清理暂存，只取消保存选择时可再次选择位置。

无窗口模拟器已通过隔离 Windows 网关验证工作目录、允许根、Markdown 预览、取消下载、远端文件中途变更、系统保存和空文件。联调包逐字节核对了保存到设备上的多段测试文件。路径回归覆盖 Windows 盘符和 UNC 共享根以及 POSIX 路径边界。

上传从当前目录打开系统文件选择器。用户确认文件及目标目录后，应用暂存所选文件并计算 SHA-256，通过网关的分片接口上传。中断后可在同一文件页继续，客户端先查询网关保留的偏移。主机校验哈希后保存文件。同名冲突会提示用户，取消上传时清理暂存分片。

无窗口模拟器已验证由系统选择文件、确认前零上传请求、丢失首段回执后从主机偏移续传、最终 SHA-256 与字节一致、同名冲突保留现有文件，以及取消后清理主机分片。

未决事项包括平板布局、系统通知、后台任务及加密中转。当前阶段以模拟器和直连网关联调为验证范围，系统权限和设备兼容性需另做真机验证。

`com.dshremote.app` 使用系统 ArkTS/ArkUI 与 SDK，侧载分发。提供手机和宽屏布局及主要远程会话能力；各端功能存在明确差异，不宣称全面对齐 Android。原长篇模块中的日期记录和技术演进保留在[开发历史](../archive/harmonyos-development-history.md)。

2026-10-30 `pages/FeedbackPage.ets` 将普通反馈校验提升为 20000 个 UTF-16 单元，增加当前长度计数，超限不清除输入；需要新网关和配套收集器才能完整提交。源码已纳入本轮开发集成，未构建或安装新 HAP。本次 Markdown/代码复制按钮只用于 Web/Android/桌面，不能视为鸿蒙已经同步提供。审计与边界见[大小限制与对话复制](../size-limits-and-chat-copy.md)。

## 2. 代码结构

以下路径相对于 `harmonyos/entry/src/main/ets/`：

| 区域 | 作用 |
| --- | --- |
| `entryability/EntryAbility.ets` | 启动、深链、系统主题与生命周期 |
| `pages/Index.ets`、`pages/tablet/` | 手机根页、宽屏 Navigation、侧栏 |
| `pages/ChatPage.ets`、`components/` | 会话内容、Markdown、接续卡与共享视图 |
| `pages/PluginCenterPage.ets` | 插件管理及连接上下文控制 |
| `pages/ServerSettingsPage.ets` | 服务器、配对与测试 |
| `pages/AnnouncementsPage.ets`、`FeedbackPage.ets`、`AsrTestPage.ets` | 公告、反馈、鸿蒙 ASR 诊断 |
| `services/GatewayApi.ets`、`RealtimeService.ets` | HTTP/RPC、WS 与增量轮询 |
| `services/AppState.ets`、`StorageService.ets`、`PairParser.ets` | 状态、preferences、重复 server 参数 |
| `services/FsUploadService.ets`、`FileExporter.ets`、`ImageDecoder.ets` | 文件分块/续传、另存为、图片 |
| `services/BackgroundService.ets`、`NotificationService.ets`、`PeakReminderService.ets` | 长时任务、通知与提醒 |
| `services/AsrTestService.ets`、`LiveViewService.ets` | 系统诊断与实时视图服务，设备权限另验 |
| `common/AppNav.ets`、`Breakpoint.ets`、`SessionActions.ets`、`SessionListLogic.ets` | 导航、宽屏、会话操作和纯逻辑 |
| `common/I18n.ets`、`Markdown.ets`、`models/Theme.ets` | 双语、解析和主题令牌 |
| `entryformability/`、`widget/`、`entrybackupability/` | 卡片与备份扩展 |

页面注册以 `resources/base/profile/main_pages.json` 为准。源码含组合视图、注册页面及扩展服务，不再用“11 页面 + 13 服务”的固定计数代表完整工程。

## 3. 当前功能

服务器分组与多地址扫码、主页健康、会话/历史/实时思考、模型档位、图片、审批/提问、目标与停止生成、长按插队、文件多根/预览/上传/另存为、插件中心、公告/投票/反馈、通知、后台、峰谷提醒与系统 ASR 诊断。

当前五个主入口为会话、文件、主页、插件、设置；统计保留主页简要用量。宽屏在约 600vp 断点进入分栏。系统语言启动时选择中文/英文，主题使用自身四套色板。

## 4. 具体实现方式

AppStorage 原语与页面状态驱动渲染。连接变化递增 `connectionGeneration`，上下文包含服务器 id/规范化地址/令牌和代数；异步成功、失败、finally、确认与手势均核对归属。ArkUI Watch 与真实生命周期派发必须真机验证。

手机使用 router，宽屏使用 NavPathStack；会话切换按现有导航策略创建正确实例并注销旧 sink。断点在布局后用页面 UIContext 注册。动态 Builder 数据需保持渲染依赖，不能按值传入后假定自动更新。

文件上传走系统 SHA-256、probe、4MiB 分块和 finish 校验；offset 由服务端回执驱动，422 清理，409 显示失败。另存为由系统 DocumentViewPicker 获得 URI 授权。

后台尝试 dataTransfer 长时任务，失败退化为进程内计时；系统冻结/取消会限制可靠性。代理提醒拒绝（历史出现 1700002）时回退进程内提醒，应用冻结期间不保证触发。不能把维持状态条当作系统无限保活授权。

## 5. 制作目的

提供鸿蒙系统 UI、文件选择/导出、通知和设备能力，同时复用 Remote 网关契约；不复制第三方 Web/React 渲染运行时。

## 6. 接口与数据契约

遵守[跨端协议](01-contracts.md)：dot RPC 由网关适配、mux/host 下行、短时 ticket/旧兼容路径、多 server 配对、文件根与分块、feedback、插件中心。前端不上送应用层心跳。

`/handoff` 仅保存单条 `sessionId/title/device/clientId/at` 指针，7 天过期，排除自身 clientId；不传会话正文。旧网关端点缺失时静默降级。

图片块为 `type:image` 及媒体类型/base64/名称；理解能力取决于模型。长按插队 `mode:steer` 接受不代表工具已中断，迟到响应不清空新草稿。不发明上游删除 RPC。

## 7. 边界与禁止事项

- 系统 ArkUI/SDK，零新增第三方运行时依赖；允许现有官方测试 devDependencies。
- API key 不进入日志或反馈，配对 token 保持设备 preferences 与请求使用边界。
- 本机签名配置/证书不入库，`signingConfigs` 保持空。
- `dsh-ui` 降级源码；不宣称 Web GenUI、安全 HTML 预览、上下文与费用洞察或 Web 本地历史缓存已移植。
- 删除会话入口仍受上游能力约束，不能把归档当永久删除。
- 根 release 不构建 HAP，不自动同步该工程版本。

## 8. 测试与验收

`tests/harmonyos-context.test.js` 在 Node 中擦除类型、执行生产控制器方法，验证请求/手势上下文；不验证 ArkUI Watch、系统路由与权限。构建与签名步骤统一在[自构建指南](../harmonyos-self-build.md)。

最新关于页源码改动没有在本轮构建/真机验证；2026-10-02/03 及更早构建与实机记录见历史。后续需要重测手机/平板布局、A→B→A、改令牌、重试确认、后台、通知、相机/ASR权限、大文件与深色。

## 9. 修改前检查清单

先读目录守则；确认系统 API/最低设备能力、数据归属、路由实例和资源索引；媒体增删后清理工程内 intermediates 重建。报告源码、构建、签名、安装、真机结果和未覆盖项。

## 10. 未决事项

- 0.8.0-rc.1 网关兼容：源码轮询增加 epoch 与 baseline 处理，跨进程序号重置不会仅靠数值大小猜测。本轮未构建 HAP、未做 ArkUI/真机验收；三入口 UI 与操作回执客户端仍属于 Web/Android RC 范围，鸿蒙不宣称已移植。

- 会话洞察、Web 历史缓存与 GenUI 未移植。
- 长按插队繁忙判定的排队维度和队列单条 steer UI 尚未对齐。
- 侧载代理提醒、后台长时任务和新 API 设备兼容需逐机验证。
- 工程版本与根项目分离，未来 HAP 发布策略需另行定义。
