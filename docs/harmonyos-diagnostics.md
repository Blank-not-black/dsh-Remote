# 鸿蒙客户端诊断材料（脱敏）

鸿蒙重写端（`harmonyos-next/`）的「连接状态」页提供一份可复制的排查材料：采集本机与当前连接的关键状态、记录最近操作、按白名单脱敏，先预览再复制。它对齐 Web/Android 「AI 排查问题」里的客户端诊断摘要，但**不自动创建 AI 会话、不自动上传**——材料只留在本机剪贴板，由用户自己决定贴给反馈或 AI。

相关文件：

- `harmonyos-next/entry/src/main/ets/services/Diagnostics.ets`：纯逻辑记录器、错误分类、报告构造与文本/JSON 输出；不 import 任何 `@kit.*`，时间可注入，可在 Node 中直接测。
- `harmonyos-next/entry/src/main/ets/components/ConnectionStatusPage.ets`：「排查材料」区、采集接入与预览/复制按钮。
- `tests/harmonyos-diagnostics.test.js`：脱敏、容量、关键错误保留、schema 稳定性与源码级约束。

## 入口与使用

1. 从已保存主机、会话列表同步状态或对话内打开「连接状态」。
2. 页面底部「排查材料」区点「预览排查材料」：在等宽、只读、可滚动的预览框中生成报告。
3. 点「复制排查材料」把同一份文本写入系统剪贴板；按钮旁提示「不含访问令牌与地址」。
4. 粘贴到 GitHub Issue、反馈正文或 AI 会话，并补充现象、复现步骤与已尝试措施。

报告生成只读取本页已采集到的状态，不发起新的网络请求；预览是快照，状态变化后重新预览即可。

## 报告字段

`schemaVersion` 固定为 `1`。字段名与层级保持稳定，便于对照与后续迁移。

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| `schemaVersion` | number | 报告结构版本，当前为 `1` |
| `capturedAt` | number | 采集时间（epoch ms） |
| `clientVersion` | string | 安装包版本名（如 `0.6.27-rc.1`）；读取失败或格式不符时为 `unknown` |
| `buildFingerprint` | string | 由包名、版本名、版本码与系统 API 生成的 8 位十六进制指纹，只用于对应构建，非安全用途 |
| `host.configured` | boolean | 当前是否配置了设备凭据；**不含地址、备注和令牌** |
| `gateway.ok` | boolean? | `/health?probe=fresh` 是否识别为 DSH Remote 网关 |
| `gateway.version` | string? | 网关版本；只接受 `x.y.z[-后缀]` 格式 |
| `gateway.upstreamReachable` | boolean? | 网关能否访问 DSH：`ready`/`degraded` → true，`unreachable` → false，其余省略 |
| `gateway.credential` | string | `accepted` / `host-read-only` / `rejected` / `unknown` |
| `events.mux`、`events.host` | string | 应用端事件通道模式：`socket` / `poll` / `retrying` / `connecting` / `idle` |
| `cache.bytes`、`cache.entries` | number | 本机缓存统计（图片、临时文件、历史缓存合计）；不可读时为 0 |
| `cache.available` | boolean | 本次是否成功扫描缓存 |
| `notifications.allowed` | boolean? | 系统是否允许通知；未确认时省略 |
| `notifications.pushReadiness` | string | Push Kit 状态：`ready` / `unsupported` / `identity` / `activation` / `network` / `region` / `unavailable` / `timeout` / `unchecked` |
| `records[]` | array | 最近操作记录，按时间升序；单条字段见下 |
| `limits` | object | 容量与保留：`maxRecords`、`maxCritical`、`maxBytes`、`retentionMs`、`dropped`；`maxBytes` 为序列化长度上限（UTF-16 单元，与 Web 端 `MAX_BYTES` 同口径） |
| `coverage.collected` | string[] | 本版本实际采集的类目 |
| `coverage.missing` | string[] | 本版本明确未采集的类目（见「未覆盖项」） |

`records[]` 单条只允许以下字段：

| 字段 | 说明 |
| --- | --- |
| `at` | 记录时间（epoch ms） |
| `key` | `gateway.health` / `gateway.credential` / `events.mode` / `cache.scan` / `notifications.permission` / `notifications.push` |
| `phase` | `start` / `complete` / `failed`；`failed` 视为关键错误 |
| `method` | 白名单方法名（如 `session.prompt`），只记方法与结果，不记参数 |
| `ok` | 是否成功 |
| `durationMs` | 耗时，最大 1 小时 |
| `category` | 错误类别：`timeout` / `authentication` / `network` / `protocol` / `unknown` |
| `channel` | `mux` / `host`（仅事件模式记录） |
| `mode` | 事件模式（仅事件模式记录） |

## 采集点

本版本只在「连接状态」页内接入采集，不改 `services/Gateway.ets` 等核心网络代码：

| 采集点 | 触发时机 | 记录 |
| --- | --- | --- |
| 网关探测 | 打开「连接状态」、点「重新检测」 | `gateway.health`：成功/失败、耗时；失败时按网关状态或异常映射错误类别 |
| 设备凭据 | 网关在线且已填写令牌时 | `gateway.credential`：只记 `accepted`/`host-read-only`/`rejected` 与耗时；拒绝记为鉴权错误 |
| 事件通道 | `mux`/`host` 属性变化（页面打开后） | `events.mode`：通道 + 模式；页面打开时的初始模式不单独记录 |
| 缓存统计 | 打开页面时后台扫描一次 | `cache.scan`：是否成功与耗时；只有统计值 |
| 通知权限 | 打开页面时 | `notifications.permission`：系统是否允许通知 |
| Push Kit | 通知已允许时后台读取一次 | `notifications.push`：只保留状态，**丢弃令牌** |

通知与 Push Kit 的读取发生在页面打开后的后台任务里，不阻塞探测；预览使用读取时的快照。Push Kit 检测在通知未允许时跳过，报告中显示 `unchecked`。

## 脱敏规则

报告在**写入记录时**与**生成报告时**各做一次白名单重建，任何未声明的字段都不会进入输出。以下内容既不保存也不输出：

- 网关地址、主机地址、主机备注、地址中的主机名/端口；
- 访问令牌、`Authorization`/`Bearer` 值、配对密钥、Cookie、API Key；
- RPC 参数、提示词、对话正文、表单答案、上传文件内容；
- 完整文件路径（主机或本机）；
- 原始错误文案、堆栈、HTTP 响应正文；
- Push Kit 令牌。

具体做法：

- 记录入口 `DiagnosticEntry` 只有白名单字段；`method` 必须命中白名单，`category`/`channel`/`mode`/`key`/`phase` 各自只接受枚举值，非法值被丢弃或回退。
- 报告构造 `buildDiagnosticsReport()` 只读取 `clientVersion`、`buildFingerprint`、`host.configured`、`gateway`、`events`、`cache`、`notifications`、`records`、`dropped`、`now`；地址、令牌、备注、错误原文即使被塞进输入对象也不会被读取。
- 版本号、指纹、凭据状态、事件模式都经过格式/枚举校验；不合法时回退为 `unknown` / `unchecked` / `idle`。
- 文本与 JSON 都由同一个已脱敏的报告对象生成，不存在「预览干净、复制带料」的分叉。
- 错误分类只返回类别（超时/鉴权/网络/协议/未知）；错误消息只在分类函数内部用于匹配，不落库、不输出。

测试会用包含 `http://192.168.1.9:8787`、`Bearer` 值、`/home/user/secret.txt`、主机备注、对话正文、RPC 参数与原始错误文案的记录和输入，断言报告对象、JSON 与复制文本里都不出现这些内容。

## 容量与保留

- 普通记录最多 **120 条**；关键错误（`phase=failed`）单独最多 **20 条**。两类配额独立，普通记录无法挤掉关键错误。
- 记录与报告都按 **24 小时**保留；更早或时间异常（晚于当前时间 60 秒）的记录被淘汰。
- 单份报告序列化后的长度不超过 **48000** 个 UTF-16 单元（字段名沿用 Web 端的 `maxBytes` 口径，约 48 KB 的近似说法）；超出时优先淘汰最早的非关键记录。
- 被淘汰的条数计入 `limits.dropped`；报告里同时给出容量与保留值，便于判断证据是否完整。
- 记录只保存在进程内存里（模块级单例），App 重启后清空；不写 Preferences、不写文件、不上传。这是与 Web 端最大的差别之一。

## 与 Web / Android 的差异

| 维度 | Web / Android（`public/diagnostics.js`） | 鸿蒙重写端（本实现） |
| --- | --- | --- |
| 记录容量 | 160 条，其中关键 40 条 | 120 条，其中关键 20 条 |
| 保留 | 24 小时 | 24 小时 |
| 报告上限 | 约 48 KB | 48000 字节 |
| 持久化 | localStorage + sessionStorage + IndexedDB，跨实例恢复 | 仅进程内存，重启清空 |
| 记录范围 | RPC、历史加载/缓存/渲染、实时通道、生命周期、公告、存储写入等 | 连接探测、凭据、事件模式、缓存统计、通知/Push 状态 |
| 错误定位 | 源码文件名 + 行列 | 只到错误类别 |
| 存储快照 | 键数、字符数、各类缓存占用 | 仅本机缓存字节数与条目数 |
| 上传 | 反馈页勾选后随反馈提交，网关按白名单二次过滤 | 不自动上传；只有复制到剪贴板 |
| AI 排查 | Web 端「AI 排查问题」会创建只读诊断会话 | 不创建会话；用户自行粘贴 |

Android 客户端是 Capacitor 壳，直接复用 Web 端诊断；鸿蒙重写端不运行 Web UI，因此需要这份原生实现。

## 未覆盖项

报告 `coverage.missing` 会显式列出以下未采集项，避免把「没有证据」误读成「一切正常」：

- 核心 RPC 的逐次调用与耗时（本轮不修改 `services/Gateway.ets`，只记录连接状态页的探测）；
- 原始错误文案与堆栈（按脱敏规则不采集）；
- 主机地址与备注（只保留「是否已配置」）；
- 访问令牌与 Cookie；
- 对话正文与表单答案；
- 完整文件路径；
- Push Kit 令牌；
- 自动创建 AI 排查会话（鸿蒙端目前没有该能力）。

另外，与 Web 端相比还缺：历史加载/渲染阶段、存储写入失败、WebSocket 关闭码、公告拉取与投票、原生 HTTP 阶段等。这些需要在后续版本按需扩展记录点，而不是在报告里写成已支持。

## 如何把材料贴给 AI

1. 在「连接状态」页预览并复制排查材料。
2. 在 AI 会话里先说明：这是 DSH Remote 鸿蒙客户端的脱敏诊断摘要，请只做只读分析，不要执行修改。
3. 粘贴报告全文，再补充问题现象、复现步骤、发生时间与已尝试措施。
4. 若使用仓库的 `/dsh-remote-doctor` 技能，可把材料放在「客户端脱敏诊断摘要」一节；不要把它当成主机端日志，它不包含 RPC 时间线。

示例开场：

```text
请只读分析下面的 DSH Remote 鸿蒙客户端问题。材料已脱敏，不含令牌、地址、对话正文与完整路径。
不要修改配置或重启服务；证据不足时请说明还需要哪一项最小检查。

【现象】连接状态页偶尔显示网关不可访问，重新检测后恢复。
【复现】切到后台约 5 分钟后返回，再打开连接状态页。
【材料】
<粘贴复制的排查材料>
```

## 验证

- `node --test tests/harmonyos-diagnostics.test.js`：7 个测试，覆盖脱敏（地址/令牌/路径/正文/参数不出现在报告、JSON、文本中）、普通容量与 `dropped`、关键错误不被挤掉、24 小时保留、schema 与预览文本、错误分类、零依赖与 UI/源码约束。
- `hvigorw assembleHap --mode module -p module=entry@default -p product=default --no-daemon`：ArkTS 严格类型编译通过。
- 未验证：模拟器/真机上的视觉与滚动观感；真实 RPC 探针的采集（需要隔离网关）；Push Kit 状态检测需要已授权通知的真机或模拟器签名环境。

## 未决事项

- 是否把记录持久化到设备私有存储（需先决定容量、清理与迁移策略）。
- 是否接入核心 RPC 时间线，以及是否需要在报告中保留网关返回的 HTTP 状态码。
- 是否把报告导出为文件或随反馈提交（当前只支持复制）。
- 是否增加页面生命周期记录（打开/关闭、停留时长），当前只在打开时采集一次状态。
