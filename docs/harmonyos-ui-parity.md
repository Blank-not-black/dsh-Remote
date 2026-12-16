# HarmonyOS × Android/Web UI 对齐规范（第一版）

> 对照对象：`public/index.html`、`public/styles.css`、`public/theme-vars.css`、`public/remote-ui.css`、
> `public/session-deck.css`、`public/skins/*/skin.css`（Android App 是 Capacitor 壳，UI 就是这套 Web UI）。
> 目标：HarmonyOS 重写端（`harmonyos-next/`）按同一套视觉语言重排，而不是「大概像」。
> 数值取自 Web 端 CSS；1px ≈ 1vp（按 390vp 设计宽度近似），颜色按皮肤令牌派生。

## 1. 设计令牌（来自 `theme-vars.css`，以「默认深空」为例）

| 令牌 | 值 | 用途 |
| --- | --- | --- |
| `--dsr-radius` | 14px | 卡片、气泡、会话卡的统一圆角 |
| `--dsr-bg` | `#0D1117` | 页面底色 |
| `--dsr-bg-2` | `#11161E` | 次级底色（代码块、内嵌区） |
| `--dsr-panel` | `#161B22` | 卡片/按钮/输入框表面 |
| `--dsr-panel-2` | `#21262D` | 按压态、次级表面 |
| `--dsr-line` | `#30363D` | 1px 描边/分隔线 |
| `--dsr-divider` | `rgba(240,246,252,.14)` | 半透明分隔 |
| `--dsr-text` / `--dsr-muted` / `--dsr-text-disabled` | `#F0F6FC` / `#A7B0BC` / `#6E7681` | 正文 / 次要 / 禁用 |
| `--dsr-accent` / `--dsr-on-accent` | `#58A6FF` / `#07111F` | 主操作底色与前景 |
| `--dsr-accent-strong` | `#79C0FF` | 次要按钮文字、链接、选中文字 |
| `--dsr-accent-soft` | `#58A6FF1F`（12%） | 选中底、chip 激活、行内代码底 |
| `--dsr-accent-line` | `#58A6FF66`（40%） | hover/焦点/选中描边 |
| `--dsr-success/warning/error/info` | `#4BCF7E` / `#FF9E64` / `#FF8F6B` / `#7DCFFF` | 语义色（各有 soft 12% / line 40%） |
| `--dsr-nav-bg` | `rgba(22,27,34,.95)` | 底部导航底 |
| `--dsr-nav-active` | `#79C0FF` | 底部导航选中 |
| `--dsr-composer-bg` | `rgba(22,27,34,.94)` | 输入区底（配 `backdrop-filter: blur(10px)`） |
| `--dsr-overlay` | `rgba(5,7,14,.66)` | 抽屉/弹层遮罩 |
| `--dsr-code-bg` | `rgba(0,0,0,.28)` | 代码/工具输出底 |
| `--dsr-shadow` | `rgba(0,0,0,.4)` | 弹层阴影 |

## 2. 组件基线（来自 `styles.css`）

| Web 组件 | 关键值 | HarmonyOS 对应 |
| --- | --- | --- |
| `.topbar` | sticky、实色 `--dsr-bg`、底部 1px `line`、左右 14px、上下 10px | 会话页顶栏：实色 canvas 底 + `line` 下边框，不磨砂 |
| `.brand-trigger` | 10px 品牌圆点（渐变 + glow）、品牌名 700、副标题 10.5px muted、右侧 19px 侧栏图标 | 侧栏触发：圆点 + `DSH Remote` + 19px 图标（不再是纯文字 chip） |
| `.conn-badge` | 高 44、圆角 999、padding 0 14、12.5px；on=success、off=warning | 连接状态胶囊：44 高、999 圆角、12.5sp |
| `.mini-btn` | padding 5×11、radius 9、13px、panel 底 + line 描边 + accent-strong 字 | 次要按钮/chip：高约 32、圆角 9、panel 底、`line` 描边、`accentText` 字 |
| `.btn.primary` | padding 11×14、radius 12、15px 600、accent 底 + on-accent 字 | 主按钮（新建会话/发送/连接）：圆角 12、15sp 600 |
| `.icon-btn` | 34×34、radius 10、panel + line、accent-strong 图标 | 图标按钮 |
| `.section-head` | 13px 700 muted、letter-spacing 1px、margin 14 2 8 | 分区标题（最近会话/工作区） |
| `.session-sort` | 高 30、11px、radius 8、panel + line | 排序控件（最近活动/按工作区）改为 30 高的小控件，不做等宽分段大块 |
| `.stat-strip`/`.stat` | 3 列、gap 8；卡片 panel+line+radius 14、padding 10×12；数值 21/700、标签 11 muted；running 用 warning、pending 用 accent-2、ctx 用 info | 会话页顶部统计条（运行中/待处理/上下文） |
| `.session-card` | panel+line+radius 14、padding 12×13；标题 15/600 单行省略；meta 12 muted；工作区 11 muted；current 用 accent-line 描边 + accent-soft 光环 | 会话卡按此重排（当前是大圆角 18、卡片更空） |
| `.msg` | 最大宽 94%、radius 14、padding 10×12；user=accent 底 + on-accent 字；assistant=panel + line；行内 code=accent-soft 底 4 圆角 | 聊天气泡 |
| `.tool` | panel 底 + line 描边 + **左侧 3px accent-2 竖条**、radius 10、padding 8×11、13px；summary accent-2 600；pre 用 code-bg 8 圆角 | 工具调用卡 |
| `.composer-wrap` | 固定底部（导航上方）、`--dsr-composer-bg` + `blur(10px)`、顶部 1px line；textarea panel+line、radius 16、padding 10×14、15px；plus/send 42×42 radius 14；send accent 底 | 输入区：与导航同层、磨砂、textarea 圆角 16 |
| `.bottom-nav` | 最小高 88、底部安全区、波浪 SVG 底（nav-bg 95%）+ accent-line 描边、active 色 nav-active | 底部 Tab：高度约 56–60 + 安全区，半透明 nav 底 + 顶部 1px line，选中 `accentStrong` |
| `.group-drawer` | rail 64px、整体 `min(352px, 100vw-24)`、radius 22、overlay 66% | 已实现的侧栏：rail 64 + 面板 ≤340，与之一致 |
| `.modal-card`/`.sheet` | radius 22、surface 底、overlay 66%、阴影 | 弹层统一圆角 22 |

### 2.1 弹层、抽屉与列表行

| Web 组件 | 关键值 | HarmonyOS 对应 |
| --- | --- | --- |
| `.sheet`（底部面板） | 底部贴边、`bg-2` 底、顶部 1px line、圆角 20 20 0 0、padding 8 12、`box-shadow 0 -10px 34px`、最大 72vh、`sheet-handle` 38×4 圆角 | 底部面板（选择器/确认/预览）：圆角上 20、bg2、阴影、顶部把手 38×4 |
| `.modal` / `.modal-card` | 遮罩 `overlay` + `blur(3px)`、卡片 max 460、max-height 82vh、圆角与面板一致 | 居中弹窗：overlay 66% + 轻模糊、卡片 max 460/82vh |
| `.setting-row` | padding 13×14、行间 1px line、右侧 › 20px muted、标题 15/600 + 描述 12 muted | 设置行（通知/关于/缓存）：同样行高与分隔 |
| 分组容器（Android 新版「更多」/设置面板） | 组名 12–13/500 muted；容器 surface 底 + 1px line + 圆角 16；行 56–60、内边距 12×14、图标块 36×36 圆角 10（accentSoft 底 + 图标）、行间 1px line、按压 panel2 | 鸿蒙：`UiGroupHead` + `UiGroup` + `UiRow`（更多页、侧栏设置面板，以及关于/本地数据/连接状态/用量/洞察/模型提供方/插件中心/公告/会话搜索等整页；表单与输入框仍按 §2.1 保持独立，不塞进行内）。`UiGroup` 可选 `translucent: true`：底色换更透的 `panelGlass`（`#C4<surface>`）+ `backdropBlur(PANEL_BLUR_RADIUS=14)`（只模糊背景、不叠材料色），圆角/描边/行不变，默认关 |
| `.server-row` | `bg-2` 底 + line、radius 10、padding 9 8 9 11；当前项 `info-soft` 底 + `info-line` 描边；名称 13、地址 11.5 muted | 已保存主机行（连接页/分组面板） |
| `.menu-chip` / `.session-deck-tab` | 圆角 999（chip）或 10（tab）、高 34–36、12–12.5sp、panel 底 + line；选中 `accent-soft` 底 + `accent-line` 描边 + 700 | 输入区上方的模式/权限 chip、排序切换 |

**带 1px 描边的控件统一写法**：背景色 + `border` + `borderRadius` + `clip(true)` 全部放在**外层容器**，内层 `Button` 透明、无边框无圆角。ArkUI 里 `Button` 同时设 `border` 与 `borderRadius` 时描边会画成直角，外面再套 `clip(true)` 还会在四角裁断描边（详见 §4.5 末尾）。`UiChip` / `UiIconButton` / `UiPill` / 连接页次级按钮 / 输入卡 chips / 队列页行内 chip 已按此实现；全仓 `Button` 链上同时出现 `.border` 与 `.borderRadius` 的命中数为 0。

## 3. 皮肤派生规则（`Appearance.ets` 需要补的令牌）

现有 `palette()` 只有 canvas/surface/ink/muted/accent/accentText/onAccent/bubble/card/article/glass/panelGlass/navGlass/
navInk/navAccent/navSelection/line。需补齐 Web 端同义的派生值（全部由皮肤色算，不写死）：

| 新令牌 | 派生 | 用途 |
| --- | --- | --- |
| `bg2` | 介于 canvas 与 surface 之间（暗色皮肤取 surface 提亮 4%，亮色取 canvas 压暗 3%） | 次级底 |
| `panel2` | surface 提亮/压暗（按压态） | 按压反馈 |
| `accentSoft` | `#1F` + accent（12%） | 选中底、行内 code |
| `accentLine` | `#66` + accent（40%） | 选中/焦点描边 |
| `textDisabled` | muted 与 surface 的中间色（≈60% muted） | 禁用文字 |
| `success/ warning/ error/ info` + soft/line | 语义色（可从现有 `$r('app.color.*')` 取基准再派生 soft/line） | 状态 |
| `codeBg` | `rgba(0,0,0,.28)`（亮色皮肤用 `rgba(0,0,0,.06)`） | 代码块/工具输出 |
| `overlay` | `rgba(5,7,14,.66)` | 抽屉/弹层遮罩 |
| `shadow` | `rgba(0,0,0,.4)` | 弹层阴影 |
| `radius` | 皮肤 finish 的 `radius`（默认 14） | 卡片/气泡统一圆角 |

同时新增常量：`SPACE`（4/8/12/14/16 常用间距）、`TYPE`（11/12/13/15/21/30 档位）、`CONTROL.height = { mini: 32, input: 44, icon: 34 }`。

**已落地**：`services/Appearance.ets` 已补齐上表令牌（`bg2`/`panel2`/`accentSoft`/`accentLine`/`textDisabled`/`codeBg`/`overlay`/`shadow`/`radius` 及 success/warning/error/info 的 `Soft`/`Line`），并导出 `APP_RADIUS_DEFAULT`、`CONTROL_HEIGHT`、`SPACE`、`FONT`；`components/UiKit.ets` 提供 `UiChip`（`.mini-btn`）、`UiPrimaryButton`（`.btn.primary`）、`UiIconButton`（`.icon-btn`）、`UiCard`（`.session-card`/`.card`）、`UiSectionHead`（`.section-head`）、`UiStatCard`（`.stat`）、`UiPageHead`（`.mobile-page-head`）、`UiPill`（`.conn-badge`），以及 Android 新版「分组容器 + 行」的 `UiGroupHead`/`UiGroup`/`UiRow`（更多页、侧栏「设置」面板与整页设置/文件页已改用）；底部 dock 对有 `skinFinish(id).nav` 素材的皮肤用 `$rawfile('skins/<name>')` 的 24×24 角色图标，其余皮肤回退 `SymbolGlyph`。实际派生公式：暗色皮肤 `bg2` = canvas→surface 55% 混色、亮色 = canvas 压暗 3%，`panel2` = surface 向反差色混 12%，`textDisabled` = 调整后 muted 60% + surface 40%（下限 2.0），语义色暗色 `#4BCF7E/#FF9E64/#FF8F6B/#7DCFFF`、亮色 `#237A46/#965A0B/#B7423F/#2563C0` 作为基准（soft/line 12%/40%）。所有文字类令牌（`ink`/`muted`/`accentText`/`onAccent`/`navInk`/`navAccent` 与四个语义色）在派生时经 `ensureContrast`（保持色相、1% 步幅向黑/白收敛）按真实底色（canvas/surface/bg2/panel2、合成后的 card·accentSoft·navGlass，以及语义色自身 12% soft 底）收敛到 WCAG 4.5，因此浅色皮肤的语义色是按各自底色推导的值，不再是固定档位；`tests/harmonyos-contrast.test.js` 守住这条线。此外输入卡/顶栏/dock 用 85.5% 的 `glass` + `backgroundBlurStyle`，分组容器/列表容器用更透的 76.9% `panelGlass` + `backdropBlur(14)`（最坏情况 `muted` 4.56）；`muted` 在派生时先按底色收敛、再向 `ink` 混 5%（`MUTED_INK_MIX`，每通道最多 4/255），用于给磨砂面板留余量；连接后所有页面都绘制立绘，`artworkLevel` 分 full/panel/quiet 三档（panel 立绘 0.55、线稿 0.5，数值集中在 `Appearance.ARTWORK_OPACITY`/`ARTWORK_SIZE`）。页面重排直接引用组件与令牌，不再写尺寸/颜色字面量。

## 4. 分屏差距清单（按优先级）

### 4.1 会话页（workflow-v8 新版）

> 以 2026-12-06 实际运行的新版移动 UI 截图（`D:/dsh-remote/ui-new-01-home.png`）为准；0.7.4 的「三统计卡 + 大卡片列表」是老版，不要照搬。

- [x] 顶栏：品牌点 8px + `DSH Remote` 13–14/650 + 副标题「默认」11 muted + 19px 侧栏图标；右侧仅 44×44 无边框插件图标 + 绿色「已连接」`UiPill`。没有刷新/主机按钮。
- [x] 标题行：`会话` 24–26/700 + 右侧 `+ 新会话` 实心按钮（圆角 14、约 40 高、14/650）。
- [x] 工作区行：整宽下拉（38 高、圆角 12、13sp、panel+line）+ 38×38「…」按钮。
- [x] 分区头：`最近会话` 12–13/500 muted + 右侧 `按时间 ▾`（34 高、圆角 10、12sp）。
- [x] 会话列表：**平铺行 + 1px `line` 分隔**（不是卡片）：标题 15/600 单行；第二行工作区 12 muted + 右侧相对时间 12 muted；有运行态时第三行「运行中」12 muted；右侧 `›`；按压 `panel2`、当前项 `accentSoft`。列表容器是 `List` 自绘，但视觉与磨砂 `UiGroup` 同口径：`panelGlass` + `backdropBlur(14)` + 圆角 16 + `clip`，皮肤水洗/立绘可透出（会话首页立绘用 panel 档 0.55/0.50）。
- [x] 底部导航：浮起 dock（左右 8–12 内缩、圆角 20–24、panel 半透明 + 阴影 + 顶部 1px line），3 项图标 24、文字 11，选中 `accentText`；有 `skinFinish().nav` 素材的皮肤直接用皮肤角色图标（选中态只做 opacity/scale 强调，不重着色）。
- [x] 次要操作统一进侧栏/「…」菜单，不再堆在首页。

### 4.2 对话页（workflow-v8 新版）

> 以 `D:/dsh-remote/ui-new-04-chat.png` 为准。

- [x] 顶部浮动条：左右 8–12 内缩、圆角 16–20、panel 半透明 + 阴影；`‹` 返回 icon-btn + 标题 15/600 单行 +「子代理」chip +「…」按钮（操作/刷新收进菜单）。
- [x] 工作区行：`📁 工作区 ›` 12 muted + 右侧「最新记录已同步 N 条」11 muted。
- [x] 助手消息：外层消息列固定 96% 宽（**唯一的确定宽度**，卡片取 `100%`；短回复也是宽卡片、左对齐），用户气泡仍是 auto 内容宽度 + 90% 上限、右对齐。卡片内容末尾是**逐条** `MessageMetaBar`（卡内一行 11sp 小字：icon-only 复制本条 + 单条 `~N tok` + 右对齐 `HH:mm`，无边框透明底、28 高，样式对齐回合条）叠加原来的回合级 `TurnResultBar`（复制全部/分叉/回合用量/结束时间）；单条用量取 `assistant/message.data.usage`、时间取事件 `time`，主机没报就不显示，不补造。
- [x] 用户消息：accent 气泡（radius 16、padding 10×14、onAccent、最大 90%），上方左侧「我」11 muted。
- [x] 工具调用：历史消息里的每个 `tool-call` 块渲染成**折叠行/小卡**（`› ✦` 12–13 muted + 工具名 13/600 ink + 右侧 11 muted 状态/行数，`codeBg` + radius 10，默认收起），不再是展开的大段文本；展开后参数/输出用 `bg2` + 1px `line` + radius 10、12sp 等宽、最高 260 内部滚动。输出按 `data.message.source.callId` 与 `tool/result` 事件配对（也认内联 `tool-result` 块），失败标「失败」、结果未到标「未返回」；进行中的推理/流式内容仍按原实时展示，不强制折叠。
- [x] 提问卡 / 计划审批卡（`components/QuestionForm.ets`、`components/PlanQuestion.ets`）：`surface` + 1px `line` + 皮肤 `radius` 的卡片，头部 28×28 `accentSoft` 图标块 + 15/600 标题 + 状态 chip（待处理 / 提交中 / 只读 / 已选择）；问题与选项用行式（`bg2` + line + radius 12、最小 48 高、左侧 18 圆环/对勾、选中 `accentLine` + `accentSoft`、标题 15/600、描述 12 muted）；提交流程用满宽 `UiPrimaryButton`（`busy` 时「提交中…」）；计划正文用 32 高 chip 展开到 `codeBg` 容器（`MarkdownView` 不变）；`planReadOnly` 只影响计划卡，归档会话仍可回答普通提问。
- [x] 输入区：浮动卡（左右/底部 8、radius 24、panel + 阴影 + 1px line）：状态行「● 运行中…」12sp + 「停止本轮」danger 胶囊（32 高）；textarea 无边框 15sp；底部 `指令/模型/脑力` chips（32 高、圆角 10）+ 主「排队发送」+ 次「插队发送」。
- [x] 计划模式收进输入区：状态行右侧 11 muted 单行说明；chip 行尾部一枚 32 高 chip（未开启 `bg2`+`line`+muted「计划」；开启 `accentSoft`+`accentLine`+`accentText`「计划模式」+ 6px 圆点；切换中/禁用降透明度）。切换待核对时把 `refresh_plan_mode` / `unlock_plan_mode` 压成同一行两个 30 高小 chip，错误只留一行 11sp `error`；无计划、无错误时输入卡不增高。`指令/模型/脑力` 三个 chip 装进横向 Scroll，计划 chip 与两个发送键固定右侧，窄屏不被裁切。
- [x] 「+」附件入口改成底部 sheet：全屏 `overlay` 遮罩（点击关闭）+ 贴底容器（上圆角 20、`bg2`、1px `line`、阴影、底部安全区 padding、200ms 上滑/淡入），容器顶部 38×4 把手 + 「添加」13/600 muted + 关闭 icon，下面是 `UiRow`（`pick_chat_image` / `pick_chat_file` / `open_references` 常显，语音输入 `open_voice_draft` 按设备能力显隐——无 `SystemCapability.AI.SpeechRecognizer` 时不出现；24px symbol、行高 56、行间 1px line）；点行先收 sheet 再走原动作，草稿保留。
- [x] 语音输入改成**贴底 sheet**，不再顶替整页：与「+」共用 `overlay` 遮罩 + 贴底容器（上圆角 20、`bg2`、1px `line`、阴影、底部安全区 padding、200ms 上滑/淡入），内容自适应、**最高 62%**；顶部 38×4 把手 + 「语音输入」15/600 + 34×34 关闭 icon（`close_voice_draft`），状态行 7px 圆点 + `voice_status`，下面按 `VoiceView.phase` 给开始（`start_voice_recording`，46 accent）/ 停止（`stop_voice_recording`，46 `errorSoft` + `errorLine`）/ 编辑插入（`voice_transcript` + 取消 chip `discard_voice_draft` + `insert_voice_draft`）；`voice_draft_page` 落在 sheet 根容器。review 内容套 `Scroll` + 高度上限兜底，编辑框聚焦时页面按默认上抬避让，**不给容器加 `expandSafeArea(KEYBOARD)`**（它的语义是「不避让键盘」，会把编辑框塞到键盘下面）。

### 4.3 侧栏 / 更多 / 设置

> 以 `D:/dsh-remote/ui-new-02-more.png` 为准：更多页是「分组标题 + 一张圆角容器里若干行」，行内左侧 36–40 的圆角图标块（`accentSoft` 底 + 图标）、标题 15/600、描述 12 muted、右侧 `›`，行间 1px `line`；不是每行一张独立卡片。

- [x] 侧栏：rail 64 + 面板，已对齐；rail 实色、面板磨砂。
- [x] 更多页：`UiPageHead`（24/700 + 地址副标题，右侧 34×34 主机图标按钮）；分组标题 `UiGroupHead`（取 `MORE_GROUPS`：主机/扩展/设置）；每组一张 `UiGroup`（surface + line + radius 16；三组均 `translucent: true`，改用 `panelGlass` + `backdropBlur`，见 [harmonyos-skins.md](harmonyos-skins.md) §5），行 `UiRow`：图标块 36×36 圆角 10（`accentSoft` 底 + `accentText` 的 `sys.symbol`）、标题 15/600、描述 12 muted、`›`、行间 line、按压 `panel2`；「外观与皮肤」作为设置组最后一行。
- [x] 设置/关于/缓存等整页：页头 `UiPageHead`（24/700 + 返回 `UiIconButton` + 右侧动作 chip）；内容按 `UiGroupHead` + `UiGroup` + `UiRow` 分组，行内图标块 + 标题/描述 + `›`，行间 1px line；这些整页的 `UiGroup` 统一 `translucent: true`（玻璃明暗由组件按皮肤推导）；表单/输入框仍按 §2.1（44 高、圆角 12、surface+line）保留。已覆盖：`AppAboutPage`、`CacheCleanupPage`、`ConnectionStatusPage`、`UsageStatsPage`、`InsightsPage`、`ModelProvidersPage`、`PluginCenterPage`、`CommunityPage`、`SessionSearchPage`、`AppearancePage`；会话搜索页结果列表不是 `UiGroup`（`List` 自绘、密集检索结果），保持实色；会话操作面板与回合改动列表也改用同一套行，不再每行一张大卡片。
- [x] 侧栏「设置」面板：三组 `UiGroupHead` + `UiGroup` + `UiRow`（title/hint/id 沿用 `SIDEBAR_GROUPS`，点击走 `openSidebarEntry`，可用性沿用 `sidebarEntryUsable`），替换原先的每行一卡。
- [x] 会话队列页（`components/SessionQueuePage.ets`）：`UiPageHead`（`队列` + 「暂无待发送消息 / N 条」副标题 + 34×34 刷新 icon）+ `UiGroupHead`/`UiGroup` 分组（按 placement：待发送 / 已插队 / 主机上下文 · 只读，只给有行的组出组头），行为 36×36 图标块（clock / bolt / doc_text）+ 12 muted 位置标签 + 15 ink 正文（3 行，超长「展开正文」chip）+ 12 muted 附件 + 行内 `插队`（意味着强调）/`编辑`/`移除`（error 字）chip；空态居中 12 muted + `返回对话`；插队确认、编辑、移除确认放列表下方底部面板（`bg2` + 1px line + radius 18）。逻辑与 id 全保留。
- [x] 页内动作按钮 v8 化（页面壳不动，只换控件）：插件中心（分段 tab、详情/停用/启用/卸载、批量更新、运行状态、市场搜索/加载更多、8 个面板）、自动化（新建任务、详情/投递历史/编辑/立即运行/暂停/恢复/删除、翻页、确认面板）、模型提供方（编辑、删除、档位增删、获取/添加模型、保存面板）、目标页（新建/暂停/恢复/修改/完成/清除 + 确认面板）、工作区管理（登记/改名/上移下移/移除登记 + 会话排序）、子代理（查看记录/下一级/中断 + 确认面板）、会话操作（核对/确认）、文件页（取消上传/重试清理/重试）。统一为：主操作 44–46 高 `accent` 填充；次级 32 高 `surface`/`bg2` + 1px line + radius 9 + `accentText`；危险 `errorSoft` + `errorLine` + `error` 字；面板 `bg2`/`surface` + 1px line + radius 16–18。id、文案、可用性判据、回调全部不变。
- [x] 通用底部 sheet `UiSheet`（`components/UiKit.ets`）：overlay 遮罩 + 贴底容器（上圆角 20、`bg2`、顶部 1px line、阴影、把手 38×4、标题 15/600、34×34 关闭、200ms 上滑/淡入），`heightMode: auto|max62`，内容自适应、不占整页。已用于「+」附件、语音输入与**新建会话**（原整页表单改成 sheet，工作区/预设列表在 sheet 内滚动，底部「取消」chip + 满宽主按钮）。
- [x] 其余整页/裸弹窗：待处理请求（`UiPageHead` + 每请求一张卡片：类型 chip、会话名 15/600、摘要 13、底部处理/会话 chip）、通知与后台（`UiPageHead` + 通知/离线推送/峰谷提醒三组 `UiGroup`/`UiRow`，行尾 32 高 chip）、图片查看器（canvas 底 + 顶部浮动条：返回 icon + 文件名 + 关闭 icon）、ZIP/分支回执/续接/斜杠确认等提示块（`bg2` + 1px line + radius 12 卡片 + 32 高动作 chip）。
- [x] 「从此处分支」改 `UiSheet` sheet（标题、5 行摘要卡片、取消 chip + 满宽主按钮，`max62`）；斜杠命令建议改成 v8 浮层（`surface` + 1px line + radius 14 + 阴影，46 高行：`/` 前缀 + 命令名 13/600 + 描述 11 muted，最多 6 条 + 「N 条匹配」，按压 `panel2`）；已选图片/附件行改行内卡片 + 危险移除 chip；「较早消息」改 32 高 chip；文件页空态「返回会话」改 46 高主按钮。
- [x] 外观与皮肤页的可展开预览：每行左侧立绘缩略图改 44×56 竖向 `ImageFit.Contain`（`panel2` 底 + 圆角 10，不再 42×42 `Cover` 裁切长条立绘），无立绘皮肤用名称首字占位；行尾 `›/✓` 之前一枚 32 高「预览」chip（`appearance_preview_<id>`，`onClick` 不冒泡所以不触发行切换）打开 `UiSheet`（`appearance_preview`，`heightMode: 'max62'`）：大图 280 高 `Contain` + `panel2`/圆角 14/1px line，无立绘皮肤用 4 色块 + 名称占位；信息行深色/浅色 tag + 4 个 17 圆点色板 + 皮肤 id（11 muted）；底部「取消」chip（`appearance_preview_close`）+ 满宽主按钮（`appearance_use_<id>`，当前选中时变「当前使用中」并禁用）。开合只改 `previewId`，点行仍直接切换皮肤。
- [ ] 弹层（选择器/确认/预览）统一：`UiSheet` 已覆盖附件/语音/新建会话/分支确认；其余居中确认弹窗仍是各自的老写法（部分删除确认在 `SessionActions`、清缓存确认在 `CacheCleanupPage`）。

### 4.4 文件页（新版）

> 对照 Android 新版文件页（`public/index.html` 的 `#view-files`：`文件` 页头 + `收件箱`、工作区选择、路径行、`新建工作区` / `上传`、文件列表）。

- [x] 页头：`文件` 24/700 + 右侧「收件箱」chip（`UiPageHead` + `UiChip`）；交付文件模式标题为「交付文件」，目录选用模式为「选择主机目录」。
- [x] 两段选择条：左「DSH 工作区」（回到打开文件页时的工作目录）｜右「文件根目录 — <路径> ▾」（展开主机允许的目录）；选中段 accentSoft + accentText，容器 surface + line + 圆角 10。
- [x] 路径行：`‹` 返回 icon + 当前路径（bg2 底、圆角 9、单行省略）+ 刷新 icon。
- [x] 按钮行：两个同宽、44 高、圆角 12 的 chip（工作区目录 / 上传）；工作区管理页发起的目录选用模式保留「选用此目录」（44 高主按钮）。
- [x] 文件列表：一张分组容器，目录用 `folder`、文件用 `doc_text` 图标块，标题为名称，描述为 `目录 · 日期` 或 `文件 · 大小`，尾部 `›`，行间 1px line；点击行为（进入目录 / 预览）与原实现一致。目录可能上千项，列表仍用 `List` 承载以获得虚拟化，panelGlass + backdropBlur(14) + line + 圆角 16 + clip 的视觉令牌与磨砂 `UiGroup` 完全一致（半径来自 `Appearance.PANEL_BLUR_RADIUS`）。
- 已知差异：`收件箱` 需要跨会话的交付文件列表，鸿蒙端交付文件在会话卡片中展示；本页收件箱入口只在「交付文件」模式可用（打开该交付文件所在目录），普通浏览模式禁用，不伪造新服务。`新建工作区` 在工作区管理页完成（登记工作区 + 目录浏览），文件页没有创建回调，因此按钮为「工作区目录」跳转。

### 4.5 首次连接页（`setup()`，Web 端没有同屏对照）

> Web/Android 由网关同源下发页面，没有「填地址 + 令牌」的首屏；这一屏按 v8 的**语言**重排，而不是逐像素复刻。机位：`pages/Index.ets` 的 `setup()` / `savedHostCard()` / `pairingReview()` / `relayPairingReview()`。

- [x] 页头：`UiPageHead`（`连接主机` 24/700 + 13 muted 副标题），右上 34×34 `UiIconButton`（`info_circle`，id `open_app_about_setup`）；不再用 34/700 大标题。
- [x] 分组：`UiGroupHead` 小节（已保存主机 / 局域网发现 / 配对 / 手动连接）+ 一张 surface 容器（radius 16、1px `line`）；组间 18。
- [x] 输入框：label 12 muted + `bg2` 底 + 1px `line` + radius 12 + 44 高 + 15 ink + placeholder muted，聚焦换 `accentLine`（`setupField`，`@State setupFocus` 记录聚焦字段）。
- [x] 按钮三档：主操作实心 `accent` + `onAccent`、46 高、radius 14、`layoutWeight(1)`；次操作 `surface` + 1px `line` + `accentText`、40 高、radius 12（`setupSecondary`）；幽灵按钮（透明、无边框、`accentText`、46 高，`setupGhost`）；危险操作 `errorSoft` + `errorLine` + `error`（`setupDanger`）。**不再出现系统默认蓝色圆角按钮**。
- [x] 操作行并排：`连接主机`（吃满剩余宽度）+ `检测`（幽灵）；复核页 `取消`（幽灵）+ `确认并连接`（主按钮）。
- [x] 已保存主机：每台一张 surface 容器，标题 15/600（备注或地址）、右侧「加密中转 / 另有 N 个备用地址」12 muted，底部 `连接 / 检测 / 移除`，移除展开为 `取消 + 确认移除`。
- [x] 局域网发现：搜索一行 + 状态文字（错误 `error`）+ 主机行（名称 15/600、地址 12、延迟 11）+ `填入地址`，行间 1px line；说明 12 muted 最多两行。
- [x] 配对：三个入口一行（`扫码配对 / 粘贴配对链接 / 导入加密中转配对文件`），粘贴框沿用 `showPairingInput` 展开。
- [x] 复核页：`UiPageHead` + surface 信息容器（地址/指纹 `monospace`）+ 主次按钮 + 底部 12 muted 安全提示。
- 已知差异：配对三入口在 390vp 下「导入加密中转配对文件」换到第二行。
- **渲染坑（务必保留）**：ArkUI 的 `Button` 同时设 `border` 与 `borderRadius` 时圆角会失效，外层 `Column` 加 `clip(true)` 又会把内层 1px 描边在四角裁断（表现为"上边线 + 左右短线"的断框）。正确写法是把 `backgroundColor + border + borderRadius + clip` 全放在外层容器，内层 `Button` 透明、无边框；`setupSecondary`/`setupDanger` 已按此实现。

## 5. 非目标 / 后续

- 底部导航的波浪 SVG 底（`.nav-wave`）先不做；用半透明底 + 顶部描边近似。
- 皮肤立绘/贴纸/装饰细节维持现状（只取配色与一张立绘）。
- 动效维持 180–240ms EaseOut；不逐项复刻 Web 的 CSS 过渡。
- Android 的「工作台条」「会话叠卡片（session-deck）」未在鸿蒙端实现，不在本轮范围。

## 6. 验收

- 逐屏截图对照（默认深空 + 蓝色大肥鱼各一组）：顶栏、统计条、会话卡、底部 Tab、对话气泡、工具卡、输入区、侧栏、更多页、设置页、**首次连接页**。
- 对比度：`node --test tests/harmonyos-contrast.test.js` 覆盖 14 套皮肤的文字令牌（WCAG 4.5 / 禁用态 2.0）；真机仍需确认磨砂与立绘叠加后的观感。
- 构建 `hvigorw assembleHap` 通过；`node --test tests/harmonyos-*.test.js` 全绿；全量 `npm run check` 在集成分支跑。
