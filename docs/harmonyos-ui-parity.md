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

## 3. 皮肤派生规则（`Appearance.ets` 需要补的令牌）

现有 `palette()` 只有 canvas/surface/ink/muted/accent/accentText/onAccent/bubble/card/article/glass/navGlass/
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

**已落地**：`services/Appearance.ets` 已补齐上表令牌（`bg2`/`panel2`/`accentSoft`/`accentLine`/`textDisabled`/`codeBg`/`overlay`/`shadow`/`radius` 及 success/warning/error/info 的 `Soft`/`Line`），并导出 `APP_RADIUS_DEFAULT`、`CONTROL_HEIGHT`、`SPACE`、`FONT`；`components/UiKit.ets` 提供 `UiChip`（`.mini-btn`）、`UiPrimaryButton`（`.btn.primary`）、`UiIconButton`（`.icon-btn`）、`UiCard`（`.session-card`/`.card`）、`UiSectionHead`（`.section-head`）、`UiStatCard`（`.stat`）、`UiPageHead`（`.mobile-page-head`）、`UiPill`（`.conn-badge`）。实际派生公式：暗色皮肤 `bg2` = canvas→surface 55% 混色、亮色 = canvas 压暗 3%，`panel2` = surface 向反差色混 12%，`textDisabled` = muted 60% + surface 40%，语义色暗色 `#4BCF7E/#FF9E64/#FF8F6B/#7DCFFF`、亮色 `#237A46/#965A0B/#B7423F/#2563C0`（soft/line 12%/40%）。页面重排直接引用组件与令牌，不再写尺寸/颜色字面量。

## 4. 分屏差距清单（按优先级）

### 4.1 会话页
- [ ] 顶栏改实色 canvas + 下边框；brand 触发加品牌圆点（渐变+glow），右侧 19px 侧栏图标；连接状态改胶囊（现有「主机」按钮位置）。
- [ ] 加统计条（3 列：运行中/待处理/上下文占用），数值 21/700，按状态用 warning/accent2/info。
- [ ] 排序控件从「等宽两个大块」改为 30 高、radius 8 的小控件（Android 是 select，可保留两段但缩到 30 高）。
- [ ] 会话卡：radius 14、padding 12×13、标题 15/600、meta 12 muted、工作区 11 muted、当前项 accent-line 描边；现在卡片偏大偏空。
- [ ] 底部 Tab：半透明 nav 底（95%）+ 顶部 1px line；选中 `accentStrong`；高度约 56 + 安全区；图标 21、文字 11。
- [ ] `新建会话` 主按钮圆角 12、15/600；次要 chip 统一 `.mini-btn` 规格（高 32、radius 9、13sp）。

### 4.2 对话页
- [ ] 气泡按 `.msg`：最大 94%、radius 14、padding 10×12；用户 accent/on-accent，助手 panel+line；行内 code accent-soft。
- [ ] 工具卡：panel + line + 左 3px accent-2 竖条、radius 10；输出区 codeBg、8 圆角、11.5sp。
- [ ] 输入区：固定底部、在 Tab 之上；`composer-bg` + `blur(10)`、顶部 line；textarea radius 16、padding 10×14、15sp；plus/send 42×42 radius 14；send accent 底。
- [ ] 顶部会话头：返回/操作/刷新降到 icon-btn 规格（34×34 或 44 高），标题 19/700 单行；不要一排实心按钮。

### 4.3 侧栏 / 更多 / 设置
- [x] 侧栏：rail 64 + 面板，已对齐；rail 实色、面板磨砂。
- [ ] 更多页入口行改为 `.session-card` 规格（panel+line+radius 14、padding 12×13、标题 15/600、描述 12 muted、右侧 ›）。
- [ ] 设置/关于/缓存等整页：页头 22–24/700 + 返回 icon-btn；分组标题用 section-head；行高 44–48、分隔 line。
- [ ] 弹层（选择器/确认/预览）统一 radius 22、overlay 66%、阴影。

## 5. 非目标 / 后续
- 底部导航的波浪 SVG 底（`.nav-wave`）先不做；用半透明底 + 顶部描边近似。
- 皮肤立绘/贴纸/装饰细节维持现状（只取配色与一张立绘）。
- 动效维持 180–240ms EaseOut；不逐项复刻 Web 的 CSS 过渡。
- Android 的「工作台条」「会话叠卡片（session-deck）」未在鸿蒙端实现，不在本轮范围。

## 6. 验收
- 逐屏截图对照（默认深空 + 蓝色大肥鱼各一组）：顶栏、统计条、会话卡、底部 Tab、对话气泡、工具卡、输入区、侧栏、更多页、设置页。
- 构建 `hvigorw assembleHap` 通过；`node --test tests/harmonyos-*.test.js` 全绿；全量 `npm run check` 在集成分支跑。
