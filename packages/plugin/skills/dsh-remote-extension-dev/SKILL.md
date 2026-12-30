---
name: dsh-remote-extension-dev
description: Build .dshui single or multi-page packages, .dshpack page and skin bundles, and DSH Remote user-custom extensions (Remote UI v1, 0.10.1 trial) on Android and WebUI. Use when the user asks to add a phone/WebUI panel to an existing DSH plugin, build an independent adapter or Remote-only plugin, author or review a manifest/page/handlers/fixtures bundle, or validate and generate an offline preview. 当用户想开发 DSH Remote 多页面包、页面与皮肤组合包、自定义扩展、手机面板、独立适配器或离线预览时使用。Not for HarmonyOS customization, generic DSH plugin development, or diagnosing an existing connection (use dsh-remote-doctor).
whenToUse: The user wants a new DSH Remote declarative panel or adapter, a bundle review (manifest/page/actions/fixtures), or offline validation/preview. Stop at the user-approval boundary before any install, permission grant, public exposure, or release.
---

# DSH Remote 扩展开发（Remote UI v1）

先判断用户要的是可分享的单文件页面，还是需要主机方法的可执行插件。单文件页面只走下一节。需要主机方法时，制作声明式页面、电脑端处理函数和合成夹具。先做离线验证，按用户授权范围进行安装和设备接入。

查组件、绑定和限制时读[协议速查](references/protocol-v1.md)。字段以 `packages/plugin/remote-ui-protocol.mjs` 的导出校验器与 `public/remote-extensions.js` 导出的 `CAPABILITIES` 为准。

## 导入式页面包和组合包

多页面从 `studio` 起步。页面间用自动页签或 `local.page` 切换。需要和皮肤一起交付时，用 `combine` 生成一个 .dshpack。完整命令、分页规则、导入和确认换肤流程见[多页面和组合包](references/page-package.md#多页面和组合包)。下方为单页起点。

用户说「自定义页面包」「做一页电脑状态」「把看板发给手机」时，先读[页面包制作与交付](references/page-package.md)，按 static、system 或 feed 选择起点。工具可从「更多 → 自定义页面 → 制作与导入页面包」或电脑本机「管理页面包」下载。解压后直接使用包内脚本，离线校验与导入共用规则。需要服务端方法时再走下方完整插件流程。

用户希望分享一个文件，在电脑导入后由已配对手机拉取，优先使用本节。下文含 actions.js 的目录属于开发插件模式，不能直接压入 .dshui。

1. 建立独立目录，只放 manifest.json 和 pages/main.json。两者分别是 Remote UI v1 清单和页面定义。清单使用 dshui: 开头的唯一扩展 ID、最长 32 字符的 version、protocols [1] 和 entries ["plugins"]。methods、permissions 均为空，动作只允许本地 set。额外字段 dataSource 可选 static、system 或 feed。
2. static 只显示自带数据。system 在页面打开后约每三秒更新 remote.cpu、remote.memory（0 至 100）和 remote.uptime（秒）。feed 由同一宿主已受信任的插件调用 SDK 的 publishPageData('dshui:my-panel', {jobs: 3})，页面绑定 remote.feed.jobs 和 remote.connected，传 null 清空。数据源字段不要写进初始 state.remote。公共快照最多 16 KiB，所有获准设备可读，严禁个人数据和凭据。未适配的插件没有自动数据接口。
3. 在仓库参考 examples/dshui/system，运行 node scripts/dshui.mjs pack <目录> <目标.dshui> 和 node scripts/dshui.mjs inspect <目标.dshui>。无源码时用常规 ZIP（store 或 deflate），不加外层目录，单文件解压 ≤256 KiB，包 ≤512 KiB。禁止脚本、外链和额外文件。安装前须通过电脑管理页检查。
4. 经使用者同意后在电脑本机管理页的设备区域打开「管理页面包」，选择文件、核对来源并确认。给目标设备的「扩展授权」添加对应包，在手机「更多 → 自定义页面 → 刷新列表」打开。换包或回滚须重新授权并重新打开。停用和卸载会使旧页面失效。只打包或检查不能声称真机已安装或已授权。

## 何时使用

- 用户想给已有 DSH 插件补一个手机/WebUI 页面：优先复用原插件已提供的 Remote 页面，其次做独立适配器调用原插件**公开**能力，最后才考虑 Remote 专属插件。
- 用户已有/想写 `remote/manifest.json`、`remote/overview.json`、`remote/actions.js`、`fixtures/*.json`，需要生成、校验、离线预览或审查。
- 用户报告“离线预览正常但真实主机不行”：先用本 Skill 区分注册、授权、能力协商与运行环境问题；纯连接/插件故障交给 `dsh-remote-doctor`。
- 不适用：HarmonyOS 用户自定义扩展（**HarmonyOS 不纳入本期**，不要生成或承诺其扩展渲染、SDK 联调或模板分享）；通用 DSH 插件制作（先用相应的 DSH 插件开发资料）；与扩展无关的普通网页开发。

## 硬边界（任何步骤都不得越过）

1. **不能代用户批准安装、申请额外权限、开启公网或发布插件。** 安装电脑端插件、授予某台设备访问/操作权限、升级时新增权限、暴露公网入口、发布/上架/推送，都必须由用户在正式流程中明确确认。你可以生成文件、列出将发生的变化、给出命令草案，但不能把“预览通过”或“用户说想要”当成授权，也不能自动写真实 profile、真实 `~/.dsh-remote`、凭据或生产服务。
2. **四种状态严格分开**：预览成功、主机已注册、设备已授权、真实操作已完成是四种不同状态。离线预览只能证明“声明的页面能在内置渲染器的 preview 模式下渲染合成快照”；它不连接主机、不注册扩展、不申请或授予权限、不执行 `actions.js`、不产生任何真实副作用。报告时必须写明实际到达的状态和证据。
3. **不执行不可信脚本。** 校验/预览工具只读 JSON 与仓库内第一方渲染器；绝不为了“看效果”而运行扩展包里的 `actions.js`、夹具字符串、模板或导入的代码。要看后端效果，只能在用户明确授权的隔离测试环境中由宿主加载处理函数，并记录脱敏证据。
4. **不伪造数据或权限。** 未知计数不能渲染成 0；缺失的绑定值由渲染器显示缺失占位或降级节点。清单里的 `permissions` 只是声明，不能凭模板获得新权限，也不能把网关令牌、主机登录 Cookie、原始请求头、配对材料当作扩展参数。夹具不得包含真实主机名、令牌、Cookie、会话、用户输入、日志或本机个人路径；只写合成值，URL 若确有必要只用 `example.com` 等保留示例域名。
5. **不把权限清单当隔离。** DSH 插件、Remote 运行时与宿主通常**同进程**运行；安装即信任电脑端代码，插件的真实本机能力取决于宿主。权限清单只是声明与路由层约定，**不提供进程隔离**。不要向用户保证“声明了只读权限，恶意代码就无法读文件”。
6. **不越界修改。** 在用户指定工作树/目录内写文件，保留用户已有改动；不新增依赖、不引 CDN/外部字体、不使用第三方 HTML/JS、不写任意表达式求值。旧端或缺少能力时的替代视图属于交付的一部分，不能只交付“最新客户端可用”的页面。

## 开发流程

### 1. 澄清目标与权限（先问清楚，再写）

先确认并复述给用户：

- 要解决的具体问题、显示哪些数据、从哪里来（原插件的公开接口/宿主公开服务/新后端逻辑），哪些要求当前做不到。
- 只读还是写入；写入的副作用、是否需要确认、断线/超时后如何核实结果。示例：主机监控只需要 `sample`（`read`）；若做成“清理缓存”这类写操作，必须额外设计 `expectedRevision`、幂等与未知结果查询。
- 期望入口：0.10.1 插件页自定义扩展以 `plugins` 为主；`home.card` 等插槽不可用时要能从插件菜单打开同一页面。
- 设备的只读/可写范围、需要的最小权限（如 `monitor.read`），以及旧端缺少可选能力时显示什么替代内容。
- 是复用已有适配、独立适配器（只调原插件公开能力），还是 Remote 专属插件（在电脑端新增后端）。无法使用公开能力时，停下来交付缺口清单或静态预览，不读取插件私有数据库凑数据。

### 2. 核实宿主与客户端公开能力

- 核对当前工作树/目标版本：读 `packages/plugin/remote-ui-protocol.mjs` 的导出常量、`validateManifest`、`validatePageDefinition`；读 `packages/plugin/remote-extensions.mjs` 的运行时约定与 `packages/plugin/remote-extension-sdk.mjs` 的导出。
- 客户端能力以 `public/remote-extensions.js` 的 `CAPABILITIES` 为准。用 `DshRemoteExtensions.checkExtension(manifest)` 预检。图表、画布和首屏淡入建议声明为可选能力 `data.chart`、`draw.canvas` 和 `motion.basic`，给每个图形提供文字 `fallback`。详见[绘图与更新规则](references/protocol-v1.md#绘图和数据更新)，离线示例位于 `examples/dshui/trends`。
- 入口只允许协议枚举且必须在清单 `entries` 中声明；`meta.entry` 若写必须与打开入口一致。
- 真实 DSH 宿主的服务发现、插件身份注入、授权 UI、卸载/升级联动仍处于实验/接入阶段；不要把计划或示例当成已验证的真实宿主 API，也不要伪造宿主接口。缺公开能力时记录缺失能力并交付离线预览，不绕过。

### 3. 生成扩展包

推荐目录（示例目录 `examples/remote-extensions/host-monitor/` 可直接参考）：

```text
my-extension/
├── remote/
│   ├── manifest.json        # 清单：extensionId/protocols/entries/required/optional/permissions/methods
│   ├── overview.json        # 页面定义本体：meta/theme/state/components/body/actions（不含 runtime 字段）
│   └── actions.js           # 电脑端处理函数（示例导出定义与显式 register；不自动注册）
├── fixtures/
│   ├── normal.json          # 有数据的合成状态
│   ├── empty.json           # 空列表/暂无数据
│   ├── loading.json         # 加载中
│   ├── error.json           # 超时/失败降级（可保留上次数据并标记过期）
│   └── denied.json          # 无权限/只读拒绝
└── README.md                # 依赖、数据来源、权限、安装/撤销、安全边界
```

要点：

- **清单**：`extensionId` 形如 `namespace:name`（仓库示例用独立 ID，如 `example.host-monitor:panel`，避免与内置 `example.monitor:panel` 重复）；`protocols: [1]`；`entries: ["plugins"]`；`required` 只列页面真正依赖且当前客户端支持的能力；可选/可降级能力放 `optional` 并提供 fallback；`permissions` 最小化，方法引用的权限必须在清单声明；`methods` 声明每个会暴露的方法 `id`、`effect: "read" | "write"`、`permission`、`params`。
- **页面**：只能是 `overview.json` 定义本体；运行时快照字段 `schema`、`version`、`extensionId`、`pageId`、`revision` 由宿主/工具补齐，不要写进页面定义。复合组件用 PascalCase 且不能覆盖内置组件；不得递归引用；绑定只写 `{{path}}` / `{"bind":"path"}`（根限 `remote`、`local`、`device`、`item`、`props`），不要写表达式；`set` 只能写 `local.*`；`call` 只能引用已声明方法且参数需符合 schema。所有自定义文案/静态节点由内置组件树渲染，不注入 HTML/JS/CSS。
- **状态与降级**：把页面需要的视图开关（例如 `remote.view.data/empty/loading/error/denied`）作为主机权威 `remote` 状态返回，节点用 `visible` 条件展示；`error` 可保留上次数值并显示 `stale` 标记，不能把未知值显示为 0；`denied` 不展示无权内容。可选能力的节点写 `fallback`，旧端才能看到文字/数字替代。
- **handlers**：电脑端通过 SDK `defineRemoteExtension(manifest, { render, methods })` 定义，`render(ctx)` 返回页面定义（宿主运行时补快照）；`methods.sample(ctx, params)` 返回结果或 `{ remote, result }` 控制回执。示例不自动调用 `registerRemoteExtension`，只导出 `register()` 由真实插件入口在激活时显式调用；是否接入真实 DSH 插件必须由用户确认。actions 只导入电脑端模块（如 `node:os`），不导入浏览器代码。
- **夹具**：纯 JSON 对象，允许字段 `name`（须等于文件名）、`title`、`description`、`revision`（非负整数）、`state`（只含 `remote` / `local` 的覆盖对象）；覆盖为深合并（对象递归、数组/标量替换），其余页面字段始终来自已验证的 `overview.json`。至少覆盖 normal、empty、loading、error、denied；normal 给虚构数字，不要真实主机名、令牌或用户路径。错误与无权限是不同夹具/状态，不能合并混同。

### 4. 静态校验（validate）

在仓库根运行：

```bash
node scripts/remote-extension-dev.mjs validate examples/remote-extensions/host-monitor
node scripts/remote-extension-dev.mjs validate examples/remote-extensions/host-monitor --json
```

规则：

- 通过才继续；失败时按输出定位到 `文件:字段 [code]`（例如 `remote/overview.json:actions.refresh.method [unknown-method]`），修 JSON，不要去改校验器来迁就页面。
- 工具复用 `validateManifest` / `validatePageDefinition`，并读取真实渲染器的 `CAPABILITIES`/`checkExtension`：未知或当前客户端不支持的必需能力报 `unsupported-capability`；清单与页面预算、重复 ID、未知组件、组件递归、未声明方法/动作、原型污染键、坏 JSON、缺失文件等均映射为 `{ file, field, code, message }`。
- 警告需阅读并向用户说明：缺少 empty/loading/error/denied 等降级夹具（`missing-fixture-view`）；可选能力不被当前客户端支持（`optional-capability-unsupported`）；需要降级能力的节点缺 `fallback`（`fallback-missing`）；夹具疑似含真实令牌、非保留示例域名 URL 或本机绝对路径（`sensitive-*`）。警告不是授权，但分享前必须处理敏感内容。
- 校验通过只代表静态协议/夹具格式有效；仍不能证明真实宿主会成功运行 handlers。

### 5. 离线预览（preview）

```bash
node scripts/remote-extension-dev.mjs fixtures examples/remote-extensions/host-monitor
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture normal --out ./host-monitor-normal.html
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture error --out ./host-monitor-error.html
```

- 预览 HTML 自包含：读取并内联真实 `public/remote-extensions.js` 与 `public/remote-extensions.css`，不加载外部脚本/字体/网络资源；页面调用 `DshRemoteExtensions.mount({ mode: 'preview', page: <合成快照>, ... })`，明确显示“离线预览 · 未连接主机”。
- 逐个检查各夹具：正常数据有数字；空/加载不伪造指标；错误保留上次数据时显示过期提示；无权限只显示权限说明；点“显示说明”只改 `local`、不产生远程请求；点“刷新”只得到模拟回执。不要宣称真实主机操作成功、更不要把预览截图当成真机验收。
- 提供给用户的预览地址/文件是产物，不自动打开真实主机或真实 profile；不包含任何后端执行。

### 6. 隔离测试（在用户授权范围内）

- 只用隔离测试 profile、临时 HOME/USERPROFILE/DSH_HOME/DSH_REMOTE_FS_ROOT 与回环地址，不触碰真实 `~/.dsh-remote`、用户会话、凭据或生产服务；不新增依赖或 CDN。
- 由宿主在隔离环境加载 handlers，记录脱敏的操作名、耗时、状态与修订号；测断网、慢回执、撤销、只读设备、重连、切换主机/工作区。测试结束精确停子进程并清理临时目录。
- **写操作**必须：要求并校验 `expectedRevision`；同一 requestId 幂等（参数冲突拒绝）；结果未知（超时、断线、5xx/回执不完整）时先调用 `status` 查询，不重放；重连不自动重发；回执与补丁乱序时客户端只按修订号应用，不因回执提前推进数据；页面关闭/扩展停用后迟到回执与补丁不更新旧页面。确认框不能替代设备授权/主机审批。
- 测试夹具与真实后端结果分开记录；真实操作需要用户单独明确授权并在其指定的测试对象上执行，不能为了验证而执行有副作用的真实动作。

### 7. 正式启用（只到用户确认边界）

- 只在用户明确要求并确认后，按现有 DSH 插件安装流程进行；不要把示例直接复制到真实 profile，不要代点确认。
- 启用前向用户展示：将安装的电脑端插件包名/精确版本/来源/依赖、修改的文件清单、将向设备提供的页面/入口/方法/数据范围与权限差异、是否需要重启、如何停用/卸载/撤销设备访问。升级新增权限或操作范围时新增部分需重新确认，不能继承旧批准。
- 撤销设备访问、隐藏页面、停用/卸载适配器的效果不同：分别说明是否清理本地偏好、是否影响原插件、迟到请求如何处理。独立适配器卸载不得删除原插件数据。
- 预览通过、主机已注册、设备已授权、真实操作已完成分别记录证据。没有真实宿主/设备证据时明确标注未验证，不把离线预览或合成夹具写成验收通过。

## 命令与库

```text
node scripts/remote-extension-dev.mjs validate <bundleDir> [--json]
node scripts/remote-extension-dev.mjs fixtures <bundleDir>
node scripts/remote-extension-dev.mjs preview <bundleDir> [--fixture <name>] [--out <file>]
node scripts/remote-extension-dev.mjs --help
```

- 退出码：`0` 成功；`1` 校验失败/目录或夹具缺失/预览生成失败；`2` 命令或参数用法错误。`validate --json` 始终输出 `{ ok, errors, warnings }`，失败退出码仍为 `1`。
- 库入口 `packages/plugin/remote-extension-dev.mjs` 导出 `validateExtensionBundle(bundle)`、`loadExtensionBundle(dir)`、`listFixtures(dir)`、`createPreviewHtml({ bundle, fixture = 'normal', rendererPath?, stylePath? })`。可传内存 `{ manifest, page, fixtures }` 测试；`createPreviewHtml` 校验失败抛 `invalid-bundle`，未知夹具抛 `fixture-not-found`。
- 示例：`examples/remote-extensions/host-monitor/`（独立演示 ID `example.host-monitor:panel`，只读 `monitor.read`，不自动注册、不随仓库安装）。示例 `remote/actions.js` 仅用于阅读/隔离接入；不要为了跑校验而执行它。

## 交付前检查清单

- [ ] 需求、数据来源、读写性质、最小权限与旧端降级已向用户复述并确认。
- [ ] `validate` 通过；所有错误已按字段修复；警告已解释，夹具无敏感内容。
- [ ] 每个 fixture 都能生成并渲染离线预览；页面展示“离线预览 · 未连接主机”，按钮只产生模拟回执。
- [ ] 写操作有 `expectedRevision`、幂等与未知结果先查询设计；没有把确认框当授权。
- [ ] 安装/权限/公网/发布均停在用户确认边界；报告区分预览、注册、授权、真实操作四种状态。
- [ ] 没有改无关文件、没有新增依赖、没有把第三方脚本或真实数据带入预览/夹具；HarmonyOS 不在本期范围。
