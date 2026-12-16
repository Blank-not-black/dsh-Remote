# DSH UI compatibility

> Checked against the published dsh-genui 0.17.0 schema. [Documentation](README.md).

手机 WebUI/Android 与桌面 WebUI 共用 `public/genui.js`；HarmonyOS 重写版（`harmonyos-next/`）提供原生 ArkUI 只读子集预览（`dsh-ui` 与 HTML/HTM 代码块），`harmonyos/` 旧版仅显示源码。重写版已闭合的 `dsh-ui` 围栏（`dsh-ui`、`json dsh-ui`、`dsh-ui json`）默认走 GenUI 只读渲染：整段解析失败或超出预算时回退源码，未知组件保留带原因的原文块，未闭合围栏保持源码、已闭合围栏即使流式输出也渲染预览（与 Web `richContent` 一致），预览器保留「源码/预览」切换；第三方插件 README 按 Web `richContent: false` 同时关闭 GenUI 与旧 dsh-ui/HTML 只读预览，全部保留源码。范围与差异见 [HarmonyOS GenUI](genui-harmonyos.md)。这里列出的本地交互不回传模型、不读写主机文件。HTML 预览针对会话中的 HTML/HTM 代码块，不承诺文件浏览器中的独立 HTML 页面预览。

Remote renders a dependency-free, read-only subset. The original JSON is
available below each preview. Local controls reset when their message is rerendered.

Current supported components and interactions:

- `chart`: grouped and stacked bars (horizontal or vertical), positive and negative
  stacks, multi-series lines and donuts. Hover titles and data tables retain values.
- `tabs`: local switching and ArrowLeft/ArrowRight/Home/End keyboard navigation.
- `table`: click headers to cycle ascending, descending and original order; numeric
  text recognizes currency, thousands separators and k/m/b/万/亿 units. Row details
  move with their records. `types` supports text, num, delta, bar, badge, spark, ring
  and index. Index cells retain the original record number. `total` sums numeric
  columns after the first label column, excluding index/spark/ring/bar; `export`
  exposes CSV text for manual copying. Use `wrap: true` to wrap long text and
  retain line breaks. Nested tables follow their own wrap setting.
- `stat.spark`, `hero.spark`, and `progress.variant: "ring"`.
- `file-tree`: collapsible folders; no disk access.
- `diff`: escaped before/after text, stacked on small screens; no line-level diff.
- `breadcrumb`, `avatar`, and field aliases including `card.body` and `grid.columns`.
- `image` and `compare`: use raster images accessible to the current session
  through the Remote gateway. The existing chat image viewer handles enlargement.
  Comparison panels sit side by side and stack on narrow screens. The slider
  layout uses the same read-only pair.
- Nodes with `when` depend on the upstream form state. Remote marks conditional
  content as unsupported and preserves it in the source view.

Still explicitly unsupported: form actions, bound filter/sort controls, grouped
table sections (`types: ["group", ...]`), arbitrary ECharts options, diagrams,
Mermaid, formula plots, 3D scenes and external media. Basic ECharts bar/line/pie
presets remain SVG previews. HTML previews remain sandboxed with scripts and
external resources disabled. Unsupported specs retain source rather than running
code or silently applying unknown transformations.

Limits: 240 components, depth 12, 200 table rows, 30 columns/tabs/diff files,
100 chart categories and 6 series. Limits prevent large model output from blocking
the interface; exceeding them returns an explicit fallback or the source fence.

See [copyable examples](genui-sample.md). `tests/genui.test.js` covers rendering,
escaping, unsupported transformations and budgets. Browser layout and Android
WebView behavior still require their own checks; old RC validation records were
moved out of the repository with the pre-0.9.0 documentation cleanup.
