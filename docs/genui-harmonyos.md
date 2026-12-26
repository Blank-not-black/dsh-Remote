# HarmonyOS 上的 DSH UI（GenUI）：只读富内容子集

> 第四轮富内容扩展 · 基线 `348ba61`。评估对象是 Web 端 `public/genui.js`、`public/genui.css`、
> `public/md.js` 与 `harmonyos-next/` 的 ArkTS/ArkUI 工程。现行 Web 支持范围见
> [DSH UI 支持范围](dsh-ui-support.md)，历史验收见 [GenUI 只读适配](https://github.com/Blank-not-black/dsh-Remote/blob/bb49a8b3c1535980d81efd2cb5e2b2188232e72a/docs/genui-rc5.md)
> 与 [RC.4 GenUI 评估](https://github.com/Blank-not-black/dsh-Remote/blob/bb49a8b3c1535980d81efd2cb5e2b2188232e72a/docs/empty-session-rc4-and-genui.md)。

## 1. 结论

**继续只移植只读子集；本轮补齐表格、标签页、基础图表与受限内嵌图片，不引入交互回传、HTML 或第三方库。**

| 判断 | 内容 | 说明 |
| --- | --- | --- |
| 已移植 | `text`、`card`、`row`/`col`/`grid`、`list`/`timeline`/`steps`、`keyvalue`、`stat`/`hero`、`progress`、`badge`、`callout`、`code`/`json`、`divider`/`spacer` | 纯 JSON 到纯展示，ArkUI 直接对应 |
| 本轮新增 | `table`（列/行/类型/合计/换行）、`tabs`（本地切换）、`chart`（bars/line/donut，自绘）、`image`（仅严格校验的本地内嵌位图） | 表格只读，不排序；标签页只改本地 `@State`；图表用系统 `Line`/`Path`/`Circle` 自绘；图片只解码 `data:` URI |
| 继续裁剪 | `accordion`、`file-tree`、`diff`、`breadcrumb`、`avatar`、`compare`、ECharts 预设、表头排序、行详情、CSV 导出 | 需要额外本地交互或会话附件鉴权；未支持时保留原文 |
| 不建议移植 | HTML 预览、表单/按钮动作回传、Mermaid/3D/表达式绘图 | 无等价 sandbox iframe；动作回传属于单独的主机状态通道 |

解析器 `services/GenUi.ets` 与渲染器 `components/GenUiView.ets` 已作为 `dsh-ui` 围栏的默认渲染器
接入 `MarkdownView`（聊天消息、历史计划、计划审批正文、主机文件预览等所有 Markdown 场景）；
未闭合围栏保持源码，已闭合围栏即使消息仍在流式输出也渲染预览（与 Web 一致）。范围与开关见第 8、9 节。

## 2. 数据来源与渲染链路

1. 模型按 `@changfenhuang/dsh-genui` 的 schema 输出助手消息正文，正文里包含围栏代码块，
   语言标记为 `dsh-ui`、`json dsh-ui` 或 `dsh-ui json`（样例见 [genui-sample.md](genui-sample.md)）。
   它是**模型输出的一部分**，和普通 Markdown 一样属于不可信数据。
2. Web 端 `public/md.js` 的 `mdToHtml()` 在围栏已闭合、`options.richContent !== false`、
   内容不超过 200000 字符时，把围栏正文 `JSON.parse` 后交给 `public/genui.js` 的 `render()`；
   `html`/`htm` 围栏交给 `genui.html()`。侧栏摘要等紧凑场景用 `richContent: false` 关闭丰富渲染。
3. `gateway.js` **没有** GenUI 专用字段或白名单：`genui.js`/`genui.css` 只是 `public/` 静态资源，
   由网关静态托管；`packages/plugin/public/` 是 `npm run sync-plugin` 同步的副本，不是第二套实现。
   因此客户端拿到的始终是**消息文本**，没有新增 RPC，也不需要网关配合。
4. HarmonyOS 现状：`components/MarkdownView.ets` 对 `code` 块有两条路径——已闭合的 `dsh-ui` 围栏
   （`dsh-ui`、`json dsh-ui`、`dsh-ui json`，按完整 info 判定，与 `public/md.js` 一致）默认交给
   `GenUiView`（`services/GenUi.ets` 的安全子集），流式输出期间同样渲染；其余围栏（含 `html`/`htm`、
   未闭合围栏）仍走 `MarkdownCode`，富内容开启时使用其既有只读预览，`richContent: false` 时全部按
   源码显示。`services/Markdown.ets` 的 `parseMarkdown()` 负责分块；与
   [DSH UI 支持范围](dsh-ui-support.md) 的记录一致。

## 3. 允许的组件与动作

- **表格 `table`**：`columns`/`headers` 列标题、`rows`/`data` 数据行、`types`（`text`/`num`/`delta`/
  `bar`/`badge`/`spark`/`ring`/`index`）、`total` 合计行、`wrap` 换行。单元格文本、数字（含货币、
  千分位、`k`/`m`/`b`/`万`/`亿` 与 `%`）与 `spark` 数值都在解析阶段归一化；表格只读，默认单行省略，
  `wrap: true` 时最多 6 行。栏位横滚，不排序、不展开行详情、不生成 CSV。
- **标签页 `tabs`**：`tabs: [{ label, items|content }]`，最多 30 个。切换只改 `GenUiBlock` 的本地
  `@State activeTab`，不回传模型、不读写主机；没有 Web 的键盘方向键导航（ArkUI 按钮顺序聚焦）。
- **图表 `chart`**：`kind: bars|line|donut`、`data`/`series`、`palette`、`horizontal`、`stacked`。
  支持分组/堆叠/横向柱状、多系列折线、环形图、负值与 0 基线；不是 ECharts/Canvas 通用绘图。
  数据同时显示为图例/坐标标签，不提供 Web 的悬浮 tooltip 或可展开数据表。
- **图片 `image`**：只接受 `src` 为 `data:image/png|jpeg|gif|webp;base64,...` 的**本地内嵌位图**。
  `alt` 作为无障碍文本，`caption` 作为说明。远程 URL、`file:`、相对路径、SVG/HTML、脚本与
  `compare` 面板一律不支持并保留原文。
- **动作**：本子集唯一的本地动作仍是「复制原文」；`tabs` 切换只改 UI 状态。`button`、表单提交、
  `when` 条件显示和 `filter`/`sortField` 数据转换明确不支持，保留 JSON 原文。
- **上限**：240 个组件、嵌套 12 层、表格 200 行/30 列/2000 单元格、列表 100 项、键值 60 对、
  标签页 30 个、图表 6 系列×100 分类、单字段文本 4000 字符；超出时显式回退或整段保留源码。

## 4. Web 端的隔离与降级

- **不执行脚本**：`public/genui.js` 全程用字符串拼 HTML，所有模型字符串先经 `esc()`；
  图表用数据生成 SVG 坐标，不把模型文本当标签插入。解析失败或超出预算时 `catch` 后回退源码，
  没有 `eval`/`Function`/`innerHTML` 注入点。
- **HTML 预览隔离**：先用 `template.innerHTML` 惰性解析（此时图片不会开始请求），按标签白名单
  与属性白名单清理，再放进 `iframe sandbox=""` + CSP `default-src 'none'; script-src 'none';
  img-src 'none'; ...` 的 `srcdoc`。脚本、图片、外链、表单、导航全部失效。
- **降级**：围栏未闭合（流式输出中）、JSON 非法、超出预算时，`md.js` 原样输出代码块；
  模型没有输出 `dsh-ui` 围栏时就是普通 Markdown。GenUI 是增强，不是消息可读性的前提。

## 5. 可移植性判断（按组件）

| Web 能力 | 判断 | 说明 |
| --- | --- | --- |
| text / card / list / keyvalue / divider / spacer / callout / badge | 已移植 | 纯文本与容器，ArkUI 直接对应 |
| stat / hero / progress | 已移植 | `Text` + `Progress(ProgressType.Linear)`；`spark` 与环状样式仍未画在主指标里 |
| row / col / grid | 已移植（裁剪） | 网格按列数分行、`layoutWeight` 均分；`row` 在手机窄屏按列堆叠 |
| table | 本轮移植（只读） | 横向滚动 + 单元格类型 + 合计；不排序、不展开详情、不导出 CSV |
| chart | 本轮移植（基础） | `Line`/`Path`/`Circle`/定位柱自绘；支持负值、堆叠、横向 bars、多系列 line、donut；不做 ECharts 任意 option |
| tabs | 本轮移植（本地） | `@State` 切换，无模型动作；不含键盘方向键导航 |
| image | 本轮移植（受限） | 只解码严格校验的 `data:` 位图，限 96 KiB/1024 边长/1 MP；不读远程或文件 |
| accordion / file-tree / diff / breadcrumb / avatar / compare | 继续裁剪 | 需额外本地交互或会话附件鉴权；保留原文 |
| HTML 预览 | 不建议 | 无 sandbox iframe；系统 Web 组件引入脚本面，超出零依赖与只读边界 |
| 表单/按钮动作回传 | 不建议 | Remote 子集本就不支持；需要主机侧状态通道 |
| Mermaid / 3D / 任意 ECharts option | 不建议 | 上游依赖与安全边界冲突 |

## 6. HarmonyOS 侧的安全边界

1. **不执行脚本**：只 `JSON.parse` + 类型校验，代码里没有 `eval`/`new Function`/Web 组件；
   解析结果是纯数据（`GenUiDocument`），渲染只用系统 ArkUI 组件。
2. **不加载外链**：不创建网络请求、不把链接变成可点击 `Span`；`image.src` 只接受严格的
   `data:image/(png|jpeg|gif|webp);base64,`。远程 URL、`file:`、相对路径、SVG/HTML、`javascript:`
   与缺少逗号/非法 base64 的输入直接标为未支持并保留原文，不读取路径。
3. **图片解码前先验字节**：严格 base64（长度、补位、字符集）、魔数与声明 MIME 必须一致、解析
   PNG IHDR / JPEG SOF / GIF 逻辑屏幕 / WebP VP8X/VP8/VP8L 尺寸；拒绝 >96 KiB、边长 >1024 或
   像素 >1,048,576 的图片。渲染器再用 `@kit.ImageKit` 校对实际尺寸，确认与文件头一致后解码为 `PixelMap`；
   组件销毁时 `release()`，不把位图写入磁盘或缓存。
4. **动作只走白名单本地回调**：唯一动作是「复制原文」，调用系统粘贴板
   （`services/Clipboard.ets`）；`tabs` 切换只改本地 `@State`，不产出任何模型/RPC 请求；
   `button`/`form` 一律未支持。
5. **预算**：200000 字符、240 组件、12 层、列表 100、键值 60、单字段 4000 字符、网格 ≤4 列；
   单张表格 200 行、30 列，标签页 30 个，单张图表 6 个系列、每系列 100 个数据点。
   同一围栏内的所有组件和标签页合计最多 2000 个数据单元格、2400 个图表及迷你图数据点、
   4,194,304 个图片像素。合计超限时整段回退源码。
6. **主题与依赖**：颜色只取 `Appearance` 皮肤令牌（图表系列也优先主题色，模型给的
   `#rgb`/`#rrggbb` 仅作可选内容色）；新增文件只 import 本工程 `services/` 与系统
   `@kit.ArkTS`/`@kit.ImageKit`，`oh-package.json5` 的 `dependencies` 保持 `{}`。

## 7. 数据结构与 ArkUI 组件映射

`services/GenUi.ets` 把任意 JSON 归一为一种节点（字段固定，便于 ArkTS 类型检查）：

```text
GenUiDocument { ok, reason, title, nodes[], source }
GenUiNode     { kind, title, text, label, value, delta, subtitle, level, columns,
                percent, target, hasPercent, hasTarget, variant, reason, items[], pairs[],
                headers[], rows[], totalRow[], total, wrap,
                chartKind, series[], horizontal, stacked, image }
GenUiCell     { type, text, value, hasValue, percent, spark[] }
GenUiRow      { cells[] }
GenUiSeries   { label, color, points[{ label, value, color }] }
GenUiImage    { mediaType, data, width, height, bytes, fingerprint }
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
| `table` | 横向 `Scroll` + `Row`/`Column`；`num`/`delta`/`bar`/`badge`/`spark`/`ring`/`index` 分别用 `Text`/`Progress`/迷你柱/徽标 |
| `tabs` | 横向 `Scroll` + `Button` 行；选中项本地 `@State`，内容区递归渲染 |
| `chart` | bars：定位 `Column` 柱 + 网格 `Line`；line：分段 `Line` + `Circle` 点；donut：`Path` 弧段 + 图例 |
| `image` | `Image(PixelMap)`（`ImageFit.Contain`，最大 360vp 高）；失败显示不可预览 |
| `divider`/`spacer` | `Divider` / 固定高度 `Column` |
| `unsupported` | 左侧 danger 边框 + 原因 + 原文 `Text` |
| 整段回退（`ok: false`） | 说明 + 原文横向 `Scroll` + 复制按钮 |

## 8. 实现与接入

- `harmonyos-next/entry/src/main/ets/services/GenUi.ets`：语言识别、别名（`text.text`、`card.body`、
  `grid.columns`、`table.headers/data` 等）、预算、未支持组件与回退。无 ArkUI 依赖，Node 可直接
  擦类型执行。围栏语言由 `isGenUiFence(language, info)` 判定：`parseMarkdown()` 的 `language` 只取
  info 首个词（`json dsh-ui` 的首词是 `json`），所以必须看完整 info，与 Web `md.js` 的 `part.info`
  判定一致。本轮新增 `parseTable`/`parseTabs`/`parseChart`/`parseImage` 与严格 base64/位图头解析。
- `harmonyos-next/entry/src/main/ets/components/GenUiView.ets`：只读渲染；`GenUiBlock` 递归渲染
  容器（深度上限由解析器保证），并新增表格、标签页、图表、图片分支。标题栏固定
  「DSH UI · 只读预览」，解析成功时可切换「源码/预览」，并提供「复制原文」；整段解析失败时直接
  显示说明 + 原文。切换是块级 `@State`，`source` 变化（`reparse`）时重置回预览；切换按钮 id 用
  `_genui_view`、复制用 `_genui_copy`，与 `MarkdownCode` 的 `_copy_<index>`/`_view` 前缀不同，
  不会互相覆盖。图片用独立 `@State PixelMap` 与 generation 防竞态，组件销毁时释放。
- `components/MarkdownView.ets`：`@Prop richContent: boolean = true` 是富内容总开关（对应 Web
  `mdToHtml` 的 `richContent`），`@Prop genUiPreview: boolean = true` 只控制 GenUI。已闭合的 `dsh-ui`
  围栏在两者都为真时走 `GenUiView`（流式输出期间同样渲染，复制按钮仍随 `streaming` 关闭），否则走
  `MarkdownCode`。`richContent: false` 会把 `MarkdownCode` 的 `previewEnabled` 置为 false，html/htm
  与旧 dsh-ui 只读预览一起关闭、全部按源码显示（对应 Web `richContent: false`）。
  **聊天页 `pages/Index.ets` 不传参数**，默认值就是接入点：历史消息、历史计划、计划审批正文
  （`PlanQuestion`）和主机文件预览都自动获得 GenUI，对应 Web 默认 `richContent`；插件 README 在
  `PluginCenterPage` 传 `richContent: false`；流式回复（`liveAnswer`）的围栏闭合后同样渲染预览。
- 紧凑场景（列表摘要、通知详情）不使用 `MarkdownView`，因此不受影响；将来若复用需显式传
  `richContent: false`（GenUI 与旧预览一起关闭），只关 GenUI 时传 `genUiPreview: false`。
- `tests/harmonyos-genui.test.js`：19 项，覆盖语言识别、安全子集与别名、非法/超预算回退、
  未支持组件保留原文、预算截断、恶意字符串保持惰性文本、零第三方依赖、默认渲染器与源码切换、
  三种围栏语言（含首词是 `json` 的写法）、未闭合围栏回退/流式已闭合渲染、插件 README 传
  `richContent: false` 时 GenUI 与旧预览同时关闭、其它调用点默认开启、真实样例，以及本轮新增的
  表格别名/类型/合计/预算、标签页结构与节点计数、图表格式与严格数值校验、内嵌位图严格校验与
  远程/文件/SVG/超限拒绝、渲染器只解码 `PixelMap` 的静态边界。

## 9. 已知边界

1. **未知组件回退原文块**：`accordion`、`file-tree`、`diff`、`compare`、`breadcrumb`、`avatar`、
   `button` 等渲染为带原因的原文块（单块原文最多 2000 字符），不会静默丢弃或显示错误数据；
   整段 JSON 非法/超预算时整段回退源码。HTML 默认仍走旧预览，`richContent: false` 时 GenUI 与旧
   预览一起关闭，未闭合围栏只显示源码。
2. **表格只读**：不做 Web 的表头点击排序、行详情展开、CSV 导出与 `group` 分组类型；带 `details`
   的表格显式回退，不做半截展开。数字列合计只对 `text`/`num`/`delta`/`badge` 等非
   `index`/`spark`/`ring`/`bar` 类型求和。
3. **图表是基础自绘**：不是 ECharts 通用 option；没有 tooltip、hover、可展开数据表、任意配色
   函数与堆叠折线。`bars` 支持负值与堆叠/横向；`line` 支持多系列（标签必须对齐）；`donut` 只允许
   非负值且总和 >0。系列 >6、分类 >100、数据非数字/超 1e12、系列标签不对齐都会显式回退。
4. **图片只限内嵌位图**：不支持远程/会话附件 URL、`file:`、SVG/HTML、`compare` 前后的两张图。
   `image` 的 `src` 必须是 `data:image/png|jpeg|gif|webp;base64,...`；动画 GIF/WebP 只按首帧解码。
   96 KiB/1024 边长/1 MP 是刻意低于聊天图片的上限，避免不可信消息把大图带进 ArkUI 内存。
5. **标签页只改本地状态**：没有 Web 的键盘方向键/Home/End 导航，也没有把选中页回传模型；
   标签数量 >30 时整块回退原文。
6. **未闭合围栏保持源码**：与 Web `md.js` 的 `part.closed` 一致，避免半截 JSON 反复回退；围栏一旦
   闭合，即使消息仍在流式输出也渲染 `GenUiView`，与 Web/Android 的 `richContent` 行为一致。
7. **不做灰度开关**：当前没有「发送设置/偏好」里的 GenUI 开关；如需按主机/版本灰度，在
   `MarkdownView` 的调用处传 `genUiPreview` 即可，无需改 `GenUi.ets`。
8. **密集页面保持关闭**：不要给列表摘要、通知详情等紧凑预览开启。
9. **插件 README 完全关闭富内容**：`PluginCenterPage` 传 `richContent: false`，GenUI 与
   `MarkdownCode` 的旧 dsh-ui/HTML 只读预览一起关闭，全部按源码显示，与 Web 插件中心一致；
   其它调用点沿用默认 `richContent: true`。

**注意**：

- 上游 schema 会变（现行对照 dsh-genui 0.17.0）。未知组件一律回退原文，不会静默显示错误数据；
  每次 schema 升级需同步 `docs/dsh-ui-support.md` 与本文的组件表。
- 与 Web 的已知差异：`row` 在手机按列堆叠；`progress` 环状按线性绘制；表格不排序/不导出；
  图表无 tooltip/数据表；标签页无键盘导航；图片只支持内嵌位图，不支持会话附件与 `compare`。
  对外不得宣称「Web GenUI 已完整移植」。
- 需要真机验收的项目：390vp 下表格横滚与图表可读性、Tabs 切换、深色主题、内嵌图片缩放与
  释放、超长文本滚动、剪贴板「复制原文」、流式回复末尾的围栏闭合切换。模拟器检查范围见下文。

## 10. 工作量与后续

| 阶段 | 内容 | 状态 |
| --- | --- | --- |
| 已完成 | 解析器 + 只读渲染器 + 默认聊天流接入 + 源码切换 + 测试/文档 | 前几轮 |
| 已完成（本轮） | 表格、可切换 Tabs、bars/line/donut 自绘、受限内嵌图片 | 本轮 |
| P2 | 表格排序/行详情/CSV、图例折叠数据表 | 未开始 |
| P3 | 图片 compare、会话附件鉴权复用、环状 progress/spark 主指标 | 未开始 |
| P4 | `accordion`/`file-tree`/`diff` 本地交互 | 未开始 |
| P5 | 真机验收（手机/平板、深色、图片释放、流式末尾） | 未开始 |
| 不建议 | HTML 预览（系统 Web 组件 + 独立沙箱评估） | 不排期 |

## 11. 验证

- 本轮专项：`node --test tests/harmonyos-genui.test.js`，19 项全部通过（仅 `stripTypeScriptTypes`
  实验性告警）。覆盖新增表格/标签页/图表/图片的正向解析、预算与恶意输入拒绝、渲染器静态安全边界。
- 第四轮集成后通过 `npm run check` 与 DevEco 未签名 HAP 构建。HarmonyOS 手机模拟器使用本地测试会话，
  验证表格数据、切换标签页后正文更新及柱状图分类标签显示。未做真机验收。
- 未验证：表格横滚在 390vp 下的列宽、图表标签在极窄屏的截断、Tabs 选中态在深色皮肤的对比度、
  内嵌图片解码失败的占位、组件快速销毁时的 `PixelMap.release()` 竞态、流式回复末尾的围栏闭合切换。
