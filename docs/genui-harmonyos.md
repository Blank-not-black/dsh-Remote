# HarmonyOS 上的 DSH UI（GenUI）：可行性评估与只读原型

> 2026-12-05 · 分支 `codex/feat-genui` · 基线 `8ee5def`。评估对象是 Web 端
> `public/genui.js`、`public/genui.css`、`public/md.js` 与 `harmonyos-next/` 的 ArkTS/ArkUI 工程。
> 现行 Web 支持范围见 [DSH UI 支持范围](dsh-ui-support.md)，历史验收见 [GenUI 只读适配](genui-rc5.md)
> 与 [RC.4 GenUI 评估](empty-session-rc4-and-genui.md)。

## 1. 结论

**可移植，但只移植只读子集，不移植交互与 HTML 预览。**

| 判断 | 内容 | 理由 |
| --- | --- | --- |
| 可移植 | `text`、`card`、`row`/`col`/`grid`、`list`/`timeline`/`steps`、`keyvalue`、`stat`/`hero`、`progress`、`badge`、`callout`、`code`/`json`、`divider`/`spacer` | 输入是纯 JSON，输出是纯展示；ArkUI 的 `Text`/`Column`/`Row`/`Progress` 能一一对应，不需要 Web 运行时、脚本或外部资源 |
| 需裁剪 | 图表（bars/line/donut）、表格、`tabs`/`accordion`/`file-tree`/`diff`、`image`/`compare`、ECharts 预设 | Web 端靠 SVG 字符串与 DOM 折叠/排序实现；ArkUI 要自绘 Canvas 或维护本地交互状态，工作量和验收面显著变大。`image`/`compare` 还依赖会话附件鉴权与 PixelMap 解码，应复用现有聊天图片能力 |
| 不建议移植 | HTML 预览、表单/按钮动作回传、Mermaid/3D/表达式绘图 | HarmonyOS 没有等价的空 sandbox iframe；渲染 HTML 要么自写 HTML 子集渲染器，要么引入系统 Web 组件（等于把脚本面与浏览器引擎带进客户端，违背零依赖与安全边界）。动作回传在 Remote 只读子集里本来就不支持，需要主机侧状态通道，属于单独设计 |

首版原型已落地：`services/GenUi.ets`（解析）+ `components/GenUiView.ets`（渲染），
**默认关闭**，聊天流行为不变；开关与接入点见第 9 节。

## 2. 数据来源与渲染链路

1. 模型按 `@changfenhuang/dsh-genui` 的 schema 输出助手消息正文，正文里包含围栏代码块，
   语言标记为 `dsh-ui`、`json dsh-ui` 或 `dsh-ui json`（样例见 [genui-sample.md](genui-sample.md)）。
   它是**模型输出的一部分**，和普通 Markdown 一样属于不可信数据。
2. Web 端 `public/md.js` 的 `mdToHtml()` 在围栏已闭合、`options.richContent !== false`、
   内容不超过 200000 字符时，把围栏正文 `JSON.parse` 后交给 `public/genui.js` 的 `render()`；
   `html`/`htm` 围栏交给 `genui.html()`。侧栏摘要等紧凑场景用 `richContent: false` 关闭丰富渲染
   （`public/app.js`、`public/desktop/desktop.js`）。
3. `gateway.js` **没有** GenUI 专用字段或白名单：`genui.js`/`genui.css` 只是 `public/` 静态资源，
   由网关静态托管；`packages/plugin/public/` 是 `npm run sync-plugin` 同步的副本，不是第二套实现。
   因此客户端拿到的始终是**消息文本**，没有新增 RPC，也不需要网关配合。
4. HarmonyOS 现状：`components/MarkdownView.ets` 只把 `code` 块渲染为可复制的源码块
   （`services/Markdown.ets` 的 `parseMarkdown()` 负责分块），所以 `dsh-ui` 围栏天然降级为源码，
   与 [DSH UI 支持范围](dsh-ui-support.md) 记录的「HarmonyOS 仅显示源码」一致。

## 3. 允许的组件与动作

- **组件**：Web 只读子集支持 `chart`（bars/line/donut）、`table`（含 `types` 的 delta/bar/badge/spark/ring/index）、
  `tabs`、`accordion`、`file-tree`、`diff`、`breadcrumb`、`avatar`、`image`、`compare`、`list`/`timeline`/`steps`、
  `keyvalue`、`stat`/`hero`、`progress`、`callout`、`badge`、`divider`、`spacer`、`code`/`json`、ECharts
  bar/line/pie 预设。
- **动作**：Web 端只有两类**本地**交互——`tabs` 切换和表头排序；它们只改 DOM，不回传模型。
  `button`、表单提交、`when` 条件显示和 `filter`/`sortField` 数据转换在 Remote 子集里明确不支持，
  保留 JSON 原文。
- **上限**：240 个组件、嵌套 12 层、表格 200 行/30 列、列表 100 项、图表 100 分类/6 系列；
  超出时显式回退或抛错后保留源码。

## 4. Web 端的隔离与降级

- **不执行脚本**：`public/genui.js` 全程用字符串拼 HTML，所有模型字符串先经 `esc()`；
  图表用数据生成 SVG 坐标，不把模型文本当标签插入。解析失败或超出预算时 `catch` 后回退源码，
  没有 `eval`/`Function`/`innerHTML` 注入点。
- **HTML 预览隔离**：先用 `template.innerHTML` 惰性解析（此时图片不会开始请求），按标签白名单
  （`div/span/p/table/pre/...`）与属性白名单（`style/class/colspan/rowspan/value/max`）清理，
  再放进 `iframe sandbox=""` + CSP `default-src 'none'; script-src 'none'; img-src 'none'; ...`
  的 `srcdoc`。脚本、图片、外链、表单、导航全部失效。
- **降级**：围栏未闭合（流式输出中）、JSON 非法、超出预算时，`md.js` 原样输出代码块；
  模型没有输出 `dsh-ui` 围栏时就是普通 Markdown。GenUI 是增强，不是消息可读性的前提。

## 5. 可移植性判断（按组件）

| Web 能力 | 判断 | 说明 |
| --- | --- | --- |
| text / card / list / keyvalue / divider / spacer / callout / badge | 可移植 | 纯文本与容器，ArkUI 直接对应 |
| stat / hero / progress | 可移植 | `Text` + `Progress(ProgressType.Linear)`；`spark` 与环状样式首版不画 |
| row / col / grid | 可移植（裁剪） | 网格按列数分行、`layoutWeight` 均分；`row` 在手机窄屏按列堆叠，避免横向挤压 |
| table | 需裁剪 | 需要横向滚动 + 单元格类型（进度/徽标/增量），首版标为未支持 |
| chart | 需裁剪 | Web 是服务端无关的 SVG 拼装；ArkUI 需自绘 Canvas 并补齐负值、堆叠、多系列、标签截断与无障碍文本 |
| tabs / accordion / file-tree / diff | 需裁剪 | 都是本地交互状态；`diff` 还需行级对比预算 |
| image / compare | 需裁剪 | 复用聊天图片的鉴权读取与 PixelMap 预览，属独立能力 |
| HTML 预览 | 不建议 | 无 sandbox iframe；系统 Web 组件引入脚本面，超出零依赖与只读边界 |
| 表单/按钮动作回传 | 不建议 | Remote 子集本就不支持；需要主机侧状态通道 |
| Mermaid / 3D / 任意 ECharts option | 不建议 | 上游依赖与安全边界冲突 |

## 6. HarmonyOS 侧的安全边界

1. **不执行脚本**：只 `JSON.parse` + 类型校验，代码里没有 `eval`/`new Function`/Web 组件；
   解析结果是纯数据（`GenUiDocument`），渲染只用系统 ArkUI 组件。
2. **不加载外链**：不创建网络请求、不渲染 `Image`、不把链接变成可点击 `Span`；
   `image`/`compare` 等含 `src` 的组件直接标为未支持并保留原文，不读取路径。
3. **动作只走白名单本地回调**：首版唯一动作是「复制原文」，调用系统粘贴板
   （`services/Clipboard.ets`），不产出任何模型/RPC 请求；`button`/`form` 一律未支持。
4. **预算**：200000 字符、240 组件、12 层、列表 100、键值 60、单字段 4000 字符、网格 ≤4 列；
   超限整段回退原文，长数据不会拖垮排版。
5. **主题与依赖**：颜色只取 `app.color.*` 令牌；新增文件只 import 本工程 `services/`，
   `oh-package.json5` 的 `dependencies` 保持 `{}`。

## 7. 数据结构与 ArkUI 组件映射

`services/GenUi.ets` 把任意 JSON 归一为一种节点（字段固定，便于 ArkTS 类型检查）：

```text
GenUiDocument { ok, reason, title, nodes[], source }
GenUiNode     { kind, title, text, label, value, delta, subtitle, level, columns,
                percent, target, hasPercent, hasTarget, variant, reason, items[], pairs[] }
```

| `kind` | ArkUI |
| --- | --- |
| `text` | `Text`（h1-h3 按 20/18/16sp 加粗） |
| `card` | `Column` + 边框/圆角 + 标题 `Text` |
| `row`/`col` | `Column`（窄屏堆叠） |
| `grid` | `Column` + `Row` + 单元格 `layoutWeight`，按 `columns` 分行 |
| `list` | `Column` + `Row('•' + Column(label/text/subtitle))` |
| `keyvalue` | `Column` + `Row(40% 键 + 值)` |
| `stat` | `Column` + 24sp 数值 `Text` |
| `progress` | `Progress({ value, total: 100, type: ProgressType.Linear })` |
| `badge` | 圆角边框 `Text` |
| `callout` | `Column` + 左侧 accent 边框 |
| `code` | 横向 `Scroll` + 等宽 `Text` |
| `divider`/`spacer` | `Divider` / 固定高度 `Column` |
| `unsupported` | 左侧 danger 边框 + 原因 + 原文 `Text` |
| 整段回退（`ok: false`） | 说明 + 原文横向 `Scroll` + 复制按钮 |

## 8. 原型实现

- `harmonyos-next/entry/src/main/ets/services/GenUi.ets`：语言识别、别名（`text.text`、`card.body`、
  `grid.columns` 等）、预算、未支持组件与回退。无 ArkUI 依赖，Node 可直接擦类型执行。
- `harmonyos-next/entry/src/main/ets/components/GenUiView.ets`：只读渲染；`GenUiBlock` 递归渲染
  容器（深度上限由解析器保证）；标题栏固定「DSH UI · 只读预览」，可选「复制原文」。
- `components/MarkdownView.ets`：新增 `@Prop genUiPreview: boolean = false`，为 `true` 且围栏语言
  属 `dsh-ui` 时走 `GenUiView`，否则仍走原有 `MarkdownCode`。**默认关闭，聊天流不传该参数**，
  现有调用点（历史消息、流式预览、历史计划）行为完全不变。
- `tests/harmonyos-genui.test.js`：9 项，覆盖语言识别、安全子集与别名、非法/超预算回退、
  未支持组件保留原文、预算截断、恶意字符串保持惰性文本、零第三方依赖与聊天流默认关闭、
  `docs/genui-sample.md` 的真实样例。

## 9. 接入点与风险

**建议接入点**（按优先级）：

1. `components/MarkdownView.ets` 的 `item.kind === 'code'` 分支（已留开关）：在聊天消息调用处传
   `genUiPreview: true`，例如 `pages/Index.ets` 的历史消息 `MarkdownView({ source: message.text, ... })`。
   流式预览（`liveAnswer`）可先保持关闭，避免半截 JSON 频繁回退。
2. 若希望可控上线，可在「发送设置/偏好」里加开关，或按网关版本/主机能力做灰度；
   不建议默认全开，直到表格与图表补齐。
3. 紧凑预览（列表摘要、通知详情）不要开启，对应 Web 的 `richContent: false`。

**注意**：

- 上游 schema 会变（现行对照 dsh-genui 0.17.0）。未知组件一律回退原文，不会静默显示错误数据；
  每次 schema 升级需同步 `docs/dsh-ui-support.md` 与本文的组件表。
- 首版与 Web 的已知差异：`row` 在手机按列堆叠；`progress` 环状按线性绘制；`spark` 不渲染；
  HTML、图表、表格、`tabs` 等不在范围内。对外不得宣称「Web GenUI 已移植」。
- 需要真机验收的项目：390vp 下卡片/网格换行、深色主题、超长文本滚动、剪贴板「复制原文」、
  流式回复末尾的围栏闭合切换。本轮只做了构建与 Node 解析测试，未用模拟器。

## 10. 工作量估计

| 阶段 | 内容 | 估计 |
| --- | --- | --- |
| 已完成 | 解析器 + 只读渲染器 + 默认关闭开关 + 测试/文档 | 约 1 人日 |
| P2 | 表格（横向滚动、单元格类型、合计/导出文案） | 0.5–1 人日 |
| P3 | 图表自绘（bars/line/donut、负值、堆叠、多系列、标签与表格回退） | 2–3 人日 |
| P4 | `image`/`compare`（复用聊天图片鉴权与解码） | 1–2 人日 |
| P5 | `tabs`/`accordion`/`file-tree`/`diff` 本地交互 | 1–2 人日 |
| P6 | 接入聊天流 + 真机验收（手机/平板、深色、流式、剪贴板） | 0.5–1 人日 |
| 不建议 | HTML 预览（系统 Web 组件 + 独立沙箱评估） | ≥5 人日且需单独安全评审 |

不含 HTML 的完整只读对齐约 6–9 人日；若只交付首版原型，已包含在本分支。

## 11. 验证

- `hvigorw assembleHap --mode module -p module=entry@default -p product=default --no-daemon`：
  `BUILD SUCCESSFUL`，产物 `entry/build/default/outputs/default/entry-default-unsigned.hap`
  （3,888,062 字节，SHA-256 前缀 `8FFEED81A58A9646`）；解包后的 `ets/modules.abc` 含
  `GenUiView`、`GenUiBlock`、`只读预览`、`genui_copy` 等符号，说明原型确实参与编译并进包。
  `GenUi.ets`/`GenUiView.ets` 也出现在 `entry/build/.../compiler.cache` 与生成代码中。
  本轮实测：未被任何入口引用的 `.ets` 不会参与编译（放一个语法错误的孤立文件仍能构建成功），
  所以有意保留 `MarkdownView` 的默认关闭开关，让组件处于编译图中。
- `node --test tests/harmonyos-genui.test.js`：9 项全通过。
- `npm run check`：1707 项，1687 通过、20 跳过、0 失败。
- 未验证：ArkUI 真机/模拟器渲染、深色主题、剪贴板、宽屏分栏。按目录守则，真机行为不能由
  静态构建结果代替。
