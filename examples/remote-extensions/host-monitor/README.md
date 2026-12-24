# 主机监控（示例）· DSH Remote 扩展开发样例

这是 DSH Remote 0.10.1 用户自定义扩展（Remote UI v1，实验）的**独立远程面板 / 适配器教学示例**。它演示一条最小但完整的只读链路：

- 电脑端用 `node:os` 读取 CPU 与内存占用率（仅 `monitor.read`，不读会话、文件、网络或模型）；
- 手机/WebUI 只收到一份声明式页面定义与权威 `remote` 状态，由内置渲染器绘制；
- 「显示说明」只改页面本地状态 `local.details`，不发远程请求；
- 「刷新」才调用清单声明的方法 `sample`，主机的 `remote` 补丁更新数据；
- `fixtures/` 提供正常、空、加载、超时降级、无权限五种合成状态，离线预览每种都能看。

> **它不是已安装、已注册的插件。** 本目录没有 `package.json`，不装依赖、不自动注册到真实宿主、不随仓库安装。示例扩展 ID `example.host-monitor:panel` 与内置参考扩展 `example.monitor:panel` 不同，避免重名。是否把它接入真实 DSH 插件、安装、启用、授权或发布，必须由用户通过正式流程明确确认。

## 文件

```text
host-monitor/
├── remote/
│   ├── manifest.json     清单：example.host-monitor:panel、protocols [1]、entries ["plugins"]、最小能力、monitor.read、sample(read)
│   ├── overview.json     页面定义本体（meta/theme/state/components/body/actions；不含 extensionId/pageId/revision 等运行时字段）
│   └── actions.js        电脑端 handlers 示例：只读 os 采样 + SDK 定义；导出 register()，但不自动调用
├── fixtures/
│   ├── normal.json       合成正常数据：CPU 37%、内存 61%（虚构）
│   ├── empty.json        空列表/暂无数据：不显示指标，不把缺失值伪造成 0
│   ├── loading.json      加载中：仅加载提示，刷新按钮禁用
│   ├── error.json        采样超时/失败降级：保留上次合成采样并标记可能过期
│   └── denied.json       无 monitor.read 权限：不显示指标或上次采样时间，只显示权限说明
└── README.md
```

## 快速开始（在仓库根运行）

```bash
# 1. 静态校验：复用协议校验器 + 真实渲染器能力清单；不会执行 actions.js 或夹具内容
node scripts/remote-extension-dev.mjs validate examples/remote-extensions/host-monitor
node scripts/remote-extension-dev.mjs validate examples/remote-extensions/host-monitor --json

# 2. 查看夹具
node scripts/remote-extension-dev.mjs fixtures examples/remote-extensions/host-monitor

# 3. 生成自包含离线预览（--out 可换成任意你希望写入的临时/工作路径）
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture normal --out ./host-monitor-normal.html
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture empty --out ./host-monitor-empty.html
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture loading --out ./host-monitor-loading.html
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture error --out ./host-monitor-error.html
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture denied --out ./host-monitor-denied.html
```

预览 HTML 已内联真实 `public/remote-extensions.js` 与 `public/remote-extensions.css`，双击即可离线打开，不加载外部脚本、字体、图片或网络地址。页面顶部与渲染器内都会显示「离线预览 · 未连接主机」。`normal` 夹具下可看到 CPU 37% / 内存 61% 两张统计卡；点「显示说明」只切换本地说明；点「刷新」只得到模拟回执（`result.simulated = true`），数值与修订号不会变化，也不会访问网络。

工具行为、退出码与库 API 见 `node scripts/remote-extension-dev.mjs --help`，或阅读 `packages/plugin/skills/dsh-remote-extension-dev/references/protocol-v1.md`。

## 夹具与页面状态

`overview.json` 的 `state.remote.view` 是主机权威视图开关（`data/empty/loading/error/denied`），节点用 `visible: { bind: ... }` 条件展示；`remote.stale` 标记数据可能过期。夹具只覆盖 `state`（深合并到页面默认值），不会替换页面 body/actions/components；所有夹具都经过同一份已校验的页面定义渲染。

| 夹具 | `remote.view` | 页面表现 | 说明 |
| --- | --- | --- | --- |
| `normal` | `data: true` | 两张统计卡（CPU 37%、内存 61%）+ 最近采样时间 + 显示说明/刷新按钮 | 数字、时间均为合成值 |
| `empty` | `empty: true` | 「暂无采样数据」`Empty` + 刷新入口 | 不渲染指标，不伪造 0 |
| `loading` | `loading: true` | `Loading`「正在读取主机采样…」；刷新按钮 `disabled` | 不展示陈旧或占位百分比 |
| `error` | `data: true, error: true`；`stale: true` | 超时告警 + 上次合成数值 + 「数据可能已过期」 | 体现“失败但保留上次结果并标记过期” |
| `denied` | `denied: true` | 无权限告警；不渲染指标、最近采样时间 | 提示由电脑端用户确认授权，不诱导绕过 |

说明：`loading` 与 `denied`/`error` 视图在真实运行时由宿主渲染或动作回执呈现（例如运行时的动作加载状态、拒绝回执）；本示例的 `state.remote.view` 约定同时让它们成为可离线预览的声明式状态。实际 `sample` 失败时 `actions.js` 返回 `failed` 回执，渲染器会在动作状态区显示失败并保留原数据，不会把失败伪报为成功。

## 数据来源与权限

- 清单只申请 `monitor.read`，只声明一个只读方法 `sample`（`effect: "read"`, `permission: "monitor.read"`, `params: {}`）。
- **离线预览/夹具**：所有数字与时间均为合成值（如 `37`、`61`、`2026-12-24T09:15:00+08:00`），不来自任何真实主机，也不包含主机名、令牌、用户目录或会话内容。
- **`actions.js` 在真实隔离插件中加载后**：`render` 与 `sample` 才会调用 `node:os`（`os.cpus()`、`os.totalmem()`、`os.freemem()`）读取本机占用率；这些是真实的本机只读数据。采样不可用时页面降级为错误视图，不伪造为 0。未在真实宿主中验证时，请把后端行为标为未验证。
- 不申请、不读取会话、文件、模型调用、通知或写入权限；没有写方法，因此没有 `expectedRevision`/幂等写语义。若改造成写操作，必须新增 `expectedRevision` 校验、同一请求 ID 幂等、结果未知先查询不重放等设计，并重新向用户确认权限差异。

## 关于 `remote/actions.js`（电脑端适配示例）

- 它只导入 `node:os`、`node:fs`（读取同目录 JSON）与 SDK：从 `remote/` 到仓库根是四级，因此路径是 `../../../../packages/plugin/remote-extension-sdk.mjs`（不是三级；三级会指向 `examples/packages/...`）。
- 它只调用 `defineRemoteExtension(manifest, { render, methods })` 在本地定义并校验形状；**不会在导入时注册**。文件导出 `definition`（默认导出）与 `register()`；真实 DSH 插件入口若决定接入，需要在激活时显式调用 `register()`，并确保宿主已发布 Remote UI 桥（`Symbol.for('dsh-remote.remote-ui.v1')`）。
- 本示例故意不提供自动注册、不创建插件入口、不自动安装。`validate`/`preview` 工具从不导入或执行它；开发工具测试验证导入不注册。网关联调另在临时 profile 的模拟宿主中显式注册，验证[设备授权与撤销](../../../docs/plans/0.10.1/implementation-notes.md#主机授权和撤销)。
- 它不导入任何浏览器代码（不导入 `public/remote-extensions.js`，不操作 DOM）；页面只由声明式 JSON 描述，由客户端内置渲染器绘制。
- `actions.js` 的示例相对 SDK 路径只在仓库内有效。真正打包为 DSH 插件时，应按 DSH 插件方式声明/提供 SDK 依赖与入口元数据；这些属于正式接入，需由用户确认并另行完成，不在本示例自动进行。

## 安装、撤销与启用注意

1. **本仓库不会安装它。** 仅通过 CLI 生成了离线 HTML 时，什么都没装进 DSH。若用户决定进一步试验，应由用户明确授权，在隔离测试 profile 中按 DSH 支持的插件机制接入（补充 DSH 插件元数据/入口、提供 SDK），并确认依赖、兼容范围与重启要求。
2. **启用前展示差异**：将安装的电脑端代码（只读 `os` 采样）、将向设备提供的页面/入口/方法（`plugins` / `sample` / `monitor.read`）、是否需要重启。新增权限或升级扩大范围时需重新确认，不能沿用旧批准。
3. **撤销访问 / 停用 / 卸载不同**：撤销某台设备的访问或把设备设为只读，会使该设备的页面/写入失效；卸载或停用本适配器会移除入口、注册与采样，不影响其他插件数据；本地布局偏好按现有规则处理。不要直接手工删除真实 `~/.dsh-remote` 或他人会话数据。
4. **不要在本示例基础上自动开启公网、申请额外权限或发布插件**；这些都需要用户明确授权。

## 安全边界

- **同进程不是沙箱**：DSH 插件、Remote 运行时通常与宿主同进程；安装电脑端插件即信任其代码。清单里的 `permissions` 与 `monitor.read` 只是声明与路由层约定，**不提供进程隔离**；本示例自愿只读 `os` 统计，不代表所有第三方插件都会如此。
- **声明式渲染**：客户端只把远端字符串经 `textContent`/受控属性渲染，不执行第三方 HTML/JS，不解析任意表达式；表达式仅支持 `{{path}}` 字段插值和 `{bind:"path"}`。`set` 只能改 `local`；`call` 仅能调用清单声明且本页允许的方法，并由主机重新校验身份、权限、参数与修订。
- **预览自包含**：生成的 HTML 内联真实渲染器与样式，只含当前夹具合成快照，带 CSP 限制连接与外部资源；`validate`/`preview` 不执行 `actions.js` 或夹具字符串。夹具校验对疑似真实令牌、非保留示例域名 URL、本机路径只给 warning，不会误杀 `example.com` 等合成域名；分享前必须处理这类 warning。
- **旧端/缺能力降级**：`required` 只使用当前 WebUI `CAPABILITIES` 真实支持的能力（`layout.basic`、`layout.grid`、`display.stat`、`display.text`、`input.button`、`data.empty`、`data.alert`、`action.set`、`action.call`）；`theme.tokens`、`theme.dark` 为可选。旧端或网关缺扩展路由时，现有插件管理与其他功能保留，不误报插件被卸载；缺少可选能力的旧端使用回退主题/样式。`draw.canvas` 等未支持能力不在本示例必需范围内；若以后使用，必须提供 `fallback`。
- **平台范围**：本期用户自定义与开发工具面向 Android、手机 WebUI、桌面 WebUI 等纳入范围的客户端；**HarmonyOS 不纳入本期**用户自定义/扩展渲染/模板分享，不需要用本示例验证其扩展能力。

## 状态区分（请分开记录证据）

| 状态 | 本示例目前能提供什么 | 不代表什么 |
| --- | --- | --- |
| 离线预览成功 | CLI 生成自包含 HTML，真实渲染器在 `mode: 'preview'` 下渲染合成快照；可用 `fixtures` 与浏览器打开验证 | 不连接主机、不注册、不授权、不执行 handlers，不是真机验收 |
| 主机已注册 | 仅当用户在隔离测试 profile 中显式接入并经宿主加载后才可能观察到 | 不自动发生，不代表设备可见/有权 |
| 设备已授权 | 必须由用户在电脑端/设备授权流程确认，且不超过设备只读/可写范围 | 预览与注册都不会授予权限 |
| 真实操作完成 | 只有真实宿主加载 `actions.js` 并执行 `sample` 后，根据脱敏回执、状态与修订证据判断 | `docs`/夹具中的 37%、61% 是合成值，不是真实采样结果 |
