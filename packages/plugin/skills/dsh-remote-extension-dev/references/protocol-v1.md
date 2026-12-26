# Remote UI v1 协议速查（开发工具版）

来源：`docs/plans/0.10.1/remote-ui-v1.md`、`docs/plans/0.10.1/customization.md` 与 `packages/plugin/remote-ui-protocol.mjs` 的导出校验器。本文只列开发扩展最常用的字段；完整规则以校验器源码为准，**不要另立一套冲突规则**。0.10.1 为实验实现，尚未发布。

## 1. 扩展包与预览

```text
<bundleDir>/
  remote/manifest.json     清单（validateManifest）
  remote/overview.json     页面定义本体（validatePageDefinition）
  remote/actions.js        可选：电脑端 handlers（校验/预览绝不执行）
  fixtures/<name>.json     合成夹具（normal/empty/loading/error/denied …）
```

| 对象 | 约定 |
| --- | --- |
| `remote/overview.json` | 只允许 `meta`、`theme`、`state`、`components`、`body`、`actions`。不要写 `schema`、`version`、`extensionId`、`pageId`、`revision`；这些由宿主运行时或预览工具补齐。 |
| 内存 bundle | `{ manifest, page, fixtures }`，其中 `page` 是页面定义本体，`fixtures` 是以夹具名为键的对象。`loadExtensionBundle(dir)` 返回可校验的结构。 |
| 夹具 | 建议覆盖 normal（正常数据）、empty（空列表）、loading（加载中）、error（失败/超时降级）、denied（无权限）。只允许 `name`（若提供须等于文件名）、`title`（≤160）、`description`（≤500）、`revision`（≥0 整数）、`state`（只含 `remote`/`local` 覆盖对象）。未知字段报 `invalid-fixture`；不执行任何内容。 |
| 预览快照 | `schema: "remote-ui"`、`version: 1`、`extensionId`、`pageId: "preview-<fixture>"`、`revision`（夹具值，默认 1）、`meta`（补 `entry`）、可选 `theme`、`state`（页面默认 state 深合并夹具 `state` 覆盖）、可选 `components`、`body`、可选 `actions`。 |
| 预览模式 | `DshRemoteExtensions.mount({ mode: 'preview', offline: true, target, page: <合成快照>, extensionId, extension: { source: '离线预览（未注册）' } })`；按钮只走离线模拟回执，不发真实请求。 |

## 2. 清单 `manifest.json`

| 字段 | 规则 / 备注 |
| --- | --- |
| `extensionId` | 必填，`^[a-z0-9][a-z0-9._-]{0,63}:[a-z0-9][a-z0-9._-]{0,63}$`，如 `example.host-monitor:panel`。独立示例避免与内置 `example.monitor:panel` 重名。 |
| `name` | 必填，非空，≤128 字符。 |
| `version` | 必填，1..64 位版本标识，字母数字开头，可含 `._+-`。 |
| `description` | 可选，≤1024 字符。 |
| `protocols` | 非空整数数组（≤8），必须包含 `1`，不得重复。 |
| `entries` | 非空、无重复，只能来自 `plugins`、`home.card`、`session.toolbar`、`message.menu`、`composer.tools`、`file.menu`、`settings`。当前 WebUI 插件页主要支持 `plugins`。 |
| `required` | 可选能力名数组；每个必须被当前客户端 `CAPABILITIES` 真实支持，否则开发工具报 `unsupported-capability`（文件 `remote/manifest.json`，字段 `required[i]`）。 |
| `optional` | 可选能力名数组；不能与 `required` 重复。当前客户端缺少时开发工具给 `optional-capability-unsupported` 警告，开发者应提供 fallback/替代视图。 |
| `permissions` | 可选权限名数组（≤32），格式 `^[a-z][a-z0-9._:\-]{0,95}$`；仅声明用途，不自动授予，也不提供进程隔离。 |
| `methods` | 方法定义数组（≤64）。每项：`id`（字母开头，`[A-Za-z0-9_.-]{0,63}`，不得重复）、`effect`（`read` 或 `write`）、`permission`（可省略；若提供必须在 `permissions` 中）、`params`（参数 schema，默认 `{}` 表示无参数；也接受 `{ type: "object", properties, required, additionalProperties }`）。 |

客户端真实能力（`public/remote-extensions.js` 导出的 `CAPABILITIES`，以运行时实际导出为准）：`layout.basic`、`layout.grid`、`layout.card`、`layout.list`、`layout.scroll`、`layout.safearea`、`display.text`、`display.stat`、`display.badge`、`display.progress`、`display.icon`、`display.image`、`input.button`、`input.input`、`input.textarea`、`input.switch`、`input.select`、`input.slider`、`form.input`、`data.table`、`data.list`、`data.empty`、`data.alert`、`state.local`、`state.patch`、`action.set`、`action.call`、`action.refresh`、`resource.image`、`theme.tokens`、`theme.dark`、`a11y.keyboard`。支持 SVG 的客户端另声明 `draw.canvas`、`data.chart`，可查询系统动态偏好时另声明 `motion.basic`。`home.card` 等未实现能力不要放入 `required`。

## 3. 页面定义 `overview.json`

| 字段 | 规则 / 备注 |
| --- | --- |
| `meta` | 必填对象。`meta.id` 必填（`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`）；`meta.title` 必填非空 ≤128；`meta.entry` 可选，若提供必须被协议允许且在清单 `entries` 中，否则 `entry-not-allowed`。 |
| `theme` | 可选普通对象，例如 `{ "accent": "$primary" }`。主题变量如 `$primary`、`$background`、`$surface`、`$text`、`$secondaryText`、`$divider`、`$success`、`$warning`、`$error`。 |
| `state` | 必填对象，只允许 `remote`、`local` 两个键，且都必须为普通对象（`local` 可省略）。`remote` 是主机权威数据（快照/补丁更新）；`local` 仅页面实例本地（`set` 目标只能是 `local.*`）。 |
| `components` | 可选普通对象（≤64 个）。键为 PascalCase 自定义组件名，不能是内置组件名；每项只允许 `props`（字符串数组，≤32，合法标识符且不重复）与 `body`（节点）。组件引用不得形成递归环（`component-cycle`）；展开后节点数上限 2000。 |
| `body` | 必填组件节点。 |
| `actions` | 可选对象（≤64）。动作 ID 合法且唯一。`set`：`{ type:"set", target:"local.<path>", value }`；`call`：`{ type:"call", method:"<清单 methods 中的 id>", params:{...} }`。未知方法报 `unknown-method`；参数按方法 schema 校验。 |

### 节点（body / children / fallback / 组件 body）

| 字段 | 规则 / 备注 |
| --- | --- |
| `type` | 必填 PascalCase。必须为内置组件或在 `components` 中定义；内置包括 `Column`、`Row`、`Stack`、`Grid`、`Card`、`Container`、`SafeArea`、`Scroll`、`Spacer`、`Divider`、`List`、`Text`、`Empty`、`Loading`、`Alert`、`Button`、`Input`、`TextArea`、`Switch`、`Select`、`Slider`、`Progress`、`Stat`、`Table`、`Badge`、`Icon`、`Image`、`Canvas`、`LineChart`、`BarChart` 等（以 `REMOTE_UI_COMPONENTS` 为准）。未知组件报 `invalid-component`。 |
| `children` | 可选节点数组，递归校验与计数。 |
| `fallback` | 可选节点，在所需能力或组件不可用时显示。建议给依赖可选能力的节点和全部绘图组件提供等价文字或数字，否则开发工具给出 `fallback-missing` 警告。 |
| `requires` | 可选能力名数组（≤16）。缺少能力时渲染器优先展示 `fallback`。 |
| `props` | 仅自定义组件调用时有意义，普通对象；`{{props.x}}` 插值，`{ bind:"path" }` 保留原类型。 |
| `onClick` 等事件 | 只能为 `{ "action": "已声明的动作 ID" }`；未声明报 `unknown-action`。 |
| `visible` | 布尔或 `{ bind: "remote.view.data" }` 等绑定；假值时节点不渲染。用于数据/空/加载/错误/无权限的条件展示。 |
| `style` | 受控样式对象（数字尺寸、间距、颜色 token 等）；不写任意 CSS。 |
| 其他属性 | 如 `text`、`label`、`value`、`columns`、`disabled: { bind: ... }` 等按组件消费；字符串中 `{{path}}` 仅做字段插值，**不执行表达式**。绑定路径根限 `remote`、`local`、`device`、`item`、`props`，最多 12 段；非法路径/表达式报 `invalid-binding`。 |

### 绘图和数据更新

图形建议使用 `optional` 声明能力，在节点上填写对应的 `requires` 和等价文字 `fallback`。新图表需要支持这些组件的主机校验器。旧 WebUI 缺少绘图能力时会显示替代视图。当前实现每个图形最多 64 项，全页最多 8 个图形、256 个点或绘图指令。空数据、动态值不合法或超限时该处降级。

- `data.chart` 对应 `LineChart` 和 `BarChart`。`values` 是单组有限数值数组，每项绝对值不超过 10 亿。`labels` 为等长的可选字符串数组。两者均支持 `{"bind":"remote.series"}` 形式的整组绑定。`label`、`unit`、`color` 可选，柱图以零为基线。展开数据可读到每项的精确值。
- `draw.canvas` 对应 `Canvas`。使用固定 SVG 图元绘制，`width` 为 16–640、`height` 为 16–320 的整数。`draw` 支持数组或整组绑定，每条指令的 `type` 仅限下表。坐标、尺寸及半径可绑定数值，超出视口的图形部分裁剪。颜色推荐主题 token 或十六进制色值。禁止脚本、任意 SVG、HTML、路径和外链。请提供 `accessibilityLabel`。
- `motion.basic` 支持图表和画布的可选 `animation`，例如 `{"type":"tween","property":"opacity","from":0.5,"to":1,"duration":300}`。起点在 [0.25, 1) 内，终点固定为 1，时长 100–800 毫秒。仅新页面入场执行一次，开启减少动态或无法查询偏好时直接显示终态。不提供循环、脚本或独立动画节点。

| 指令 | 必填字段 | 可选字段 |
| --- | --- | --- |
| `rect` | `x`、`y`、`width`、`height`、`fill` | 无 |
| `circle` | `x`、`y`、`radius`、`fill` | 无 |
| `line` | `x1`、`y1`、`x2`、`y2`、`stroke` | `lineWidth` 取 1–16，默认 2 |

同一页面的 `state.patch` 或同一 `pageId` 的快照更新会保留 `local` 输入、焦点和选区。滚动位置和图表展开状态按同类容器的顺序恢复，建议保持布局顺序稳定。中文输入法组合期间先接收数据，选词结束后再重绘。仅数据支持热更新，换包或回滚需重新授权、打开新页面，草稿不跨页面保存。

## 4. 运行时快照与动作（宿主负责，页面定义不含）

```json
{
  "schema": "remote-ui", "version": 1,
  "extensionId": "example.host-monitor:panel", "pageId": "page-42", "revision": 7,
  "meta": { "id": "overview", "title": "主机监控（示例）", "entry": "plugins" },
  "state": { "remote": { }, "local": { } },
  "components": { }, "body": { }, "actions": { }
}
```

- `render` 返回页面定义本体；运行时补齐 `schema/version/extensionId/pageId/revision` 与 `meta.entry` 形成快照，初始 `revision: 1`，随后每次 `state.patch` 递增。
- 动作请求含 `extensionId`、`pageId`、`requestId`、`expectedRevision`、`method`、`params`。运行时只派发清单声明且本页引用的方法/参数，重验身份、设备作用域、只读标记与权限。
- 回执 `{ ok:true, requestId, extensionId, pageId, status, revision, result?, error? }`；`status` 为 `completed | processing | rejected | failed`。`remote` 补丁与回执到达顺序可以不同，客户端按 `revision` 应用，不因回执提前推进渲染数据。
- 写入语义：`effect: "write"` 的方法必须校验 `expectedRevision`，同一设备/页面实例/请求 ID/参数幂等并缓存原回执，参数冲突拒绝；结果未知（超时、断线、5xx、回执不完整）先用 `status` 查询，不盲目重发或重连重放。确认框不能代替权限/审批。
- handlers 返回值：普通 JSON → `completed` + `result`；可返回控制对象 `{ status?, result?, error?, remote? }`，`remote` 非空对象会把顶层键合并到 `state.remote`（仅 `completed` 允许）。

## 5. 开发工具错误 / 警告代码（映射）

工具输出 `{ file, field, code, message }`。`file` 相对扩展目录；`field` 是文件内路径（`$` 表示整个文件）。协议原有错误保留原 code 并定位字段；以下为常见项：

| code | 级别 | 含义 / 定位 |
| --- | --- | --- |
| `file-missing` | error | 缺 `remote/manifest.json`、`remote/overview.json` 或夹具文件。 |
| `invalid-json` | error | 文件不是合法 JSON（空文件也算）。`file` 为具体文件，`field: "$"`。 |
| `directory-missing` | error | 扩展目录不存在或不是目录。 |
| `invalid-fixture-name` | error | 夹具文件名（不含 `.json`）不是小写字母/数字/`_`/`-` 且以字母数字开头。 |
| `invalid-fixture` | error | 夹具格式不符（非对象、未知字段、`state` 含非 `remote/local`、`name` 与文件名不符、`revision` 非法、`title/description` 超限等）。 |
| `invalid-manifest` | error | `validateManifest` 错误，如 `extensionId`、`methods[1].id` 重复、`methods[0].permission` 未声明、能力重复等。 |
| `invalid-page` | error | `validatePageDefinition` 错误，如缺 `body`、`meta.title` 无效、字段超预算。 |
| `invalid-component` / `component-cycle` / `node-limit` | error | 未知/非法组件、组件递归、节点或展开超限；字段指向具体节点或 `components.<Name>.body`。 |
| `invalid-action` / `unknown-action` / `unknown-method` | error | 动作定义非法、事件引用未声明动作、`call` 引用未声明方法；字段如 `actions.refresh.method`。 |
| `invalid-binding` / `forbidden-key` / `invalid-json-value` | error | 绑定路径/表达式非法、原型污染键（`__proto__`/`constructor`/`prototype`）或非普通 JSON（函数、访问器、非有限数等）；字段为具体路径。 |
| `max-depth` / `max-string-length` / `max-array-length` / `max-object-keys` / `snapshot-too-large` | error | 预算超限，字段指向越界位置。 |
| `unsupported-capability` | error | `required[i]` 不在真实渲染器 `CAPABILITIES` 中；改 `optional` 并提供 fallback，或调整必需能力。 |
| `fixtures-missing` | warning | 没有可用夹具；仍可静态校验，但无法预览。 |
| `missing-fixture-view` | warning | 缺少建议夹具（normal/empty/loading/error/denied 中某项）。 |
| `optional-capability-unsupported` | warning | optional 能力当前客户端不支持，需要降级视图。 |
| `fallback-missing` | warning | 绘图组件或依赖当前客户端不支持的能力的节点缺少 `fallback`。 |
| `sensitive-token` / `sensitive-url` / `sensitive-local-path` | warning | 夹具疑似含真实令牌、非保留示例域名 URL、本机绝对路径；仅警告、不回显敏感值，分享前应移除。`https://example.com/…`、`*.example`、`*.test`、`*.invalid` 等保留示例域名不警告。 |
| `client-capabilities-unavailable` / `client-entry-warning` | warning | 无法读取渲染器能力（跳过必需能力核对）或入口检查提示；需人工确认。 |

## 6. 主要预算（`REMOTE_UI_LIMITS`）

- 清单 ≤ 64 KiB；页面定义/快照/结果 ≤ 512 KiB（资源 ≤ 256 KiB）；请求体 ≤ 64 KiB。
- JSON 深度 ≤ 32（参数深度 ≤ 8）；字符串 ≤ 32768；数组 ≤ 512；对象键 ≤ 256；键长 ≤ 128。
- 原始节点 ≤ 500；展开后节点 ≤ 2000；自定义组件 ≤ 64；每组件 props ≤ 32；动作 ≤ 64；方法 ≤ 64；入口 ≤ 16；协议版本 ≤ 8；能力 ≤ 64；权限 ≤ 32。
- 夹具 schema 校验复用上述普通 JSON/预算/保留键检查；夹具大小建议保持小且仅含合成数据。

### 主机授权与页面回收

- 第三方扩展须由主机管理员在当前 profile 的 `remote-extension-grants.json` 中明确授权。授权精确绑定设备、扩展 ID、版本、上下文、方法及读写类型、资源 ID。没有授权时目录会隐藏扩展。排查时先检查当前 profile 和设备 ID，切勿自动修改用户授权。
- `status` 在排队及执行中返回 `processing`。找不到回执仍不能确认业务结果，继续核对原请求，避免重复提交。关闭页面用 `POST /remote/api/extensions/close`，请求体为 `{extensionId,pageId}`。空闲页面默认 15 分钟过期，重启或关闭后无法恢复去重记录。
- `ctx.emit` 只用于同设备、同入口、同上下文的更新，注册句柄的 `emit` 仅用于所有设备可见的公共数据。
