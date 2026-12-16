# HarmonyOS 皮肤、半透明磨砂与基础动效

> 适用工程：`harmonyos-next/`（重写工程）。旧工程 `harmonyos/` 未接入这套皮肤体系。
> 相关文件：`entry/src/main/ets/services/Appearance.ets`、`services/AppearanceStore.ets`、
> `components/SkinBackdrop.ets`、`components/AppearancePage.ets`、`pages/Index.ets`、
> `resources/rawfile/skins/`。测试：`tests/harmonyos-appearance.test.js`（Node 内置）。

## 1. 范围

本轮把 Web/Android 端的皮肤选择搬到鸿蒙原生端，并补齐半透明、磨砂与克制的切换动效：

- 14 套皮肤，与 Web/Android 的皮肤集合同名同配色；素材与仓库 `public/skins/` 同源。
- 皮肤选择入口在「更多 → 外观与皮肤」，点选立即生效并写入本机 preferences，重启后恢复。
- 背景层统一由 `SkinBackdrop` 绘制：皮肤水洗渐变 + 立绘/线稿，不拦截点击。
- 底部 Tab、宽屏左侧入口栏、聊天顶部栏、输入区使用原生 `backgroundBlurStyle` 做磨砂。
- 有导航素材的皮肤（fish/penguin/penguin-night/bocchi/nijika/ryo/kita 与 penguin-logistics）底部 dock 直接使用
  `resources/rawfile/skins/` 的整套角色图标；其余皮肤回退系统 `SymbolGlyph`。
- 会话页的按钮墙收进两栏抽屉侧栏（左侧图标栏 + 右侧内容面板，对齐 Android `group-drawer`），主页面只留 brand、
  新建、待处理与排序；「设置」面板复用原三组 13 项，改成与更多页一致的「分组容器 + 行」。
- 入口切换、会话卡片与聊天消息使用原生轻量动画，不引入第三方库，不做循环/闪烁动画。

## 2. 14 套皮肤

`Appearance.ets` 的 `SKINS` 是唯一权威来源（`id` 即持久化值）；`skinFinish(id)` 提供每套皮肤的
水洗色、纸面色、分隔线与圆角，立绘/线稿文件名为 `resources/rawfile/skins/` 下的相对名。

| id | 名称 | 明暗 | 强调色 | 立绘 / 线稿（rawfile） |
| --- | --- | --- | --- | --- |
| `default` | 默认深空 | 深 | `#58A6FF` | — |
| `dark` | 落日 | 深 | `#FFB86B` | — |
| `light` | 易北爱乐厅 | 浅 | `#176B87` | — |
| `neutral` | 草原孤塔 | 浅 | `#47643C` | — |
| `mono` | 黑曜白 | 深 | `#F5F5F5` | — |
| `fish` | 蓝色大肥鱼 | 浅 | `#2F52D0` | `fish-portrait.png` / `fish-pattern.png` |
| `penguin-logistics` | 企鹅物流 | 深 | `#E9B66F` | `penguin-logistics.png` |
| `penguin` | 企鹅女管 · 白昼 | 浅 | `#2B6CB0` | — / `penguin-blueprint.svg` |
| `penguin-night` | 企鹅女管 · 极夜 | 深 | `#F2C230` | — / `penguin-blueprint.svg` |
| `bocchi` | 波奇酱 | 浅 | `#D0105A` | `bocchi-portrait.png` |
| `nijika` | 伊地知虹夏 | 浅 | `#94600C` | `nijika-portrait.png` |
| `ryo` | 山田凉 | 浅 | `#315D91` | `ryo-portrait.png` |
| `kita` | 喜多郁代 | 浅 | `#B6373C` | `kita-portrait.png` |
| `miku` | 初音未来 | 浅 | `#126D69` | `miku.png` |

素材来源：仓库 `public/skins/` 中同一套角色包（`face.png`、`mascot.png`、`stand.png`、
`pattern.png`、`icon-*.png`、`*.svg`）按 1:1 裁切/复制到 `entry/src/main/resources/rawfile/skins/`，
不另行绘制、不引外链。命名对应关系示例：`fish.png ← blue-fish/face.png`、
`fish-portrait.png ← blue-fish/mascot.png`、`penguin-blueprint.svg ← penguin/aic-blueprint.svg`、
`logistics-chat.svg ← penguin-logistics/radio.svg`。Android/Web 端的收藏、彩蛋与 `skin.css`
装饰细节未全部移植；鸿蒙端只取配色、水洗渐变和一张主立绘/线稿。

## 3. 颜色令牌与使用规则

所有 UI 颜色（原 `$r('app.color.canvas|surface|ink|muted|bubble|accent|accentText|onAccent')`）统一经
`palette(paletteId)` 取值；每个 `@Component export struct` 在属性区声明
`@StorageProp(PALETTE_KEY) private paletteId: string = '';`，切换皮肤时自动刷新。

`palette(id)` 返回的槽位：

| 槽位 | 用途 | 生成规则 |
| --- | --- | --- |
| `canvas` / `surface` / `ink` / `muted` / `accent` / `accentText` / `onAccent` | 基础版式色 | 直接来自 `SKINS` |
| `bubble` | 用户气泡、选中态、浅色徽标底 | `#26<accent>`（约 15% 强调色） |
| `card` | 会话卡片、设置卡片、信息卡 | `#E8<surface>`（约 91% 纸面色） |
| `article` | 助手消息正文卡 | `#EB<surface>` |
| `glass` | 输入区/顶栏/dock 等可交互磨砂层 | `#DA<surface>`（85.5% 纸面色） |
| `panelGlass` | 分组容器与会话/文件列表容器（`UiGroup.translucent`） | `#C4<surface>`（76.9% 纸面色，比 `glass` 更透） |
| `navGlass` | 底部 Tab / 宽屏入口栏 / 聊天顶部栏 | 默认 `#E6<surface>`；企鹅系两套为 `#ED24292E` 深色导航玻璃 |
| `navInk` / `navAccent` / `navSelection` | 导航未选中文字、选中文字、选中底色 | 跟随皮肤；企鹅系用米色/黄色强调 |
| `line` | 分隔线、卡片描边 | 来自 `skinFinish(id).line` |

`palette()` 另补齐了 `bg2`/`panel2`/`accentSoft`/`accentLine`/`textDisabled`/`codeBg`/`overlay`/`shadow`/`radius` 与按皮肤明暗派生的语义色（success/warning/error/info 及 soft/line），基础组件见 `components/UiKit.ets`（`UiChip`/`UiPrimaryButton`/`UiIconButton`/`UiCard`/`UiSectionHead`/`UiStatCard`/`UiPageHead`/`UiPill`/`UiGroupHead`/`UiGroup`/`UiRow`，统一按 `palette(paletteId)` 取色）；既有页面仍沿用上表的 `$r` 语义色。文字类令牌（`ink`/`muted`/`accentText`/`onAccent`/`navInk`/`navAccent` 与四个语义色）在派生时按真实底色做 WCAG 对比度收敛（`ensureContrast`，下限 4.5，禁用态 2.0），`accent` 填充色与色相不动。

`palette('')` 或未知 id 回退到原生资源回退表（`$r('app.color.*')`），用于首帧尚未读到偏好、
或偏好被清理的场景；`validPalette(id)` 会把空、未知、超长（>64）值归一为 `'default'`。
语义色（`danger` / `positive` / `warning` / `diff_add` / `diff_remove`）保持 `$r('app.color.*')`，
不参与皮肤着色。

## 4. 背景层（SkinBackdrop）

`components/SkinBackdrop.ets` 自下而上绘制：

1. 不透明底色 `palette(skinId).canvas`（空 id 时即原生 canvas，避免首帧透黑）；
2. 皮肤水洗渐变（`wash → paper`，142°，`skinFinish` 缺失时跳过）；
3. 线稿（`lineArt`，右上）与主立绘（`wallpaper`，右下），不透明度按 `artworkLevel` 分三档；数值集中在
   `Appearance.ets` 的 `ARTWORK_OPACITY` / `ARTWORK_SIZE`（真机微调只改这里）。

根容器 `hitTestBehavior(HitTestMode.None)` + `accessibilityLevel('no-hide-descendants')`，
永远接在 `pages/Index.ets` 的 `build()` 最底层，不拦截点击、不进无障碍焦点。

`Index.ets` 连接后用 `backdropArtwork()`（恒 true，所有页面都绘制立绘）与 `backdropLevel()` 控制强度：

| 场景 | artworkLevel | 立绘 / 线稿不透明度 | 说明 |
| --- | --- | --- | --- |
| 未连接（配对/引导/首屏） | `quiet` | 0.12 / 0.10 | 只保留皮肤氛围；54%×55% |
| 会话对话页 | `full` | 0.43 / 0.22 | 重点页面，完整展示；54%×55% |
| 会话首页、文件、更多、设置整页与子路由 | `panel` | 0.55 / 0.50 | 人物尽量可见；立绘 72%×66%、线稿 78%×60%（`ARTWORK_SIZE`） |

`panel.wallpaper` 曾按需求试到 0.85：在「纯黑立绘 85% 叠水洗 + 76.9% panelGlass」的最坏情况下 `muted` 只有
3.73，低于 WCAG 4.5。最终把 `muted` 全局向 `ink` 混 5%（`MUTED_INK_MIX`，每通道最多 4/255）后，0.55 的
最坏值升到 4.56；再往上 0.58 只剩 4.48，因此停在 **0.55**。若下一轮还要更亮，需要继续加深 `panelGlass`、
给文字加局部遮罩或再调 muted，不能只提 wallpaper。

`AppearancePage` 根容器也调用 `SkinBackdrop({ skinId: this.paletteId, artworkLevel: 'panel' })`，因此选中
哪套皮肤，外观页背景立即跟着变；页面关闭后由全局背景层接管。

## 5. 半透明 + 磨砂落点

固定高度 chrome（底部 Tab、宽屏入口栏、聊天顶栏、输入卡、斜杠候选、侧栏内容面板）使用 ArkUI 原生
`backgroundBlurStyle`（`BlurStyle.COMPONENT_THICK` / `COMPONENT_REGULAR`，API 11+）；可滚动的分组容器
与列表容器**不用**它，改用 `.backdropBlur(PANEL_BLUR_RADIUS)`（14vp，只模糊背景、不叠材料色）。
真机实测：`backgroundBlurStyle` 画的是接近不透明的材料层，会盖住 `backgroundColor` 的半透明色，
面板会变成实色、透不出立绘——本轮因此把面板全部换成 `backdropBlur`；chrome 保持原样（固定高度上观感与
可读性可接受，若要统一玻璃观感可下一轮替换为 `backdropBlur(22)`，半径同样集中成常量）。所有磨砂层仍叠加
半透明底色与 1px `line` 描边，浅色/深色皮肤都保留边界。

| 组件 | 底色 | 模糊 | 描边/分隔 |
| --- | --- | --- | --- |
| 底部 Tab（`primaryTabBar`） | `navGlass` | `COMPONENT_THICK` | `line` Divider，选中字色 `navAccent`、未选中 `navInk`；有 nav 素材的皮肤用 24×24 角色图标（选中态 opacity/scale 强调） |
| 宽屏左侧入口栏（`primaryRail`） | `navGlass` | `COMPONENT_THICK` | 选中底 `navSelection`，右侧 `line` 分隔 |
| 聊天顶部栏（`conversation` 头部 Row） | `navGlass` | `COMPONENT_REGULAR` | 1px `line`，圆角 16 |
| 聊天输入区（含 @/图片/附件/语音/发送按钮） | `glass` | `COMPONENT_REGULAR` | 1px `line`，圆角 18；TextArea 用 `surface` 底 + `ink` 字 + `muted` 占位 |
| 斜杠命令候选（`slash_suggestions`） | `glass` | `COMPONENT_REGULAR` | 1px `line` |
| 会话侧栏图标栏（`sidebarRail`） | `surface` | —（实色，不用磨砂） | 右侧 1px `line`；遮罩为 45% 黑 |
| 会话侧栏内容面板（`sidebarPanelBody`） | `surface` | `COMPONENT_THICK` | 右侧 1px `line`；遮罩为 45% 黑 |
| 会话卡片 | `card`（选中用 `bubble`） | — | 1px `line`（选中 `accent`） |
| 助手消息 | `article` | — | 1px `line`；用户气泡保持 `bubble` |
| 交付卡 / 失败卡 / 推理过程卡 | `card` | — | 1px `line` |
| 实时回复卡 | `article` | — | 1px `line` |
| 文件入口行 | `card` | — | 1px `line` |
| 更多页 / 设置整页分组容器（`UiGroup` + `translucent: true`） | `panelGlass` | `backdropBlur(14)` | 1px `line`、圆角 16；立绘/水洗真正透出 |
| 会话首页会话列表、文件页文件列表（自绘 `List`） | `panelGlass` | `backdropBlur(14)` | 同上（圆角 16 + `clip`，保留 `List` 虚拟化） |

密集页不做整页模糊，避免低端机滚动掉帧；模糊只落在固定高度的导航/输入/候选层、分组容器与两个列表容器。

**分组容器磨砂（可选）**：`UiGroup` 新增 `@Prop translucent: boolean = false`，开启时底层从实色 `surface`
换成 `panelGlass`（`#C4<surface>`，约 76.9% 纸面色；输入卡/顶栏/dock 仍用 85.5% 的 `glass`）并叠加
`.backdropBlur(PANEL_BLUR_RADIUS)`（14vp，`Appearance.ets` 集中常量；**不再**用 `backgroundBlurStyle`）。
圆角 16、1px `line`、`clip`、内部 `UiRow` 均不变（行分隔线/描边仍是实色 `line`，不随玻璃变透），
默认关闭保证既有页面零变化。
当前开启：更多页三组、关于/缓存/连接状态/用量/见解/模型提供方/插件中心/社区/外观与皮肤整页、
会话首页会话列表、文件页文件列表；刻意保持实色：对话页助手消息卡（长文可读性优先）、输入卡/顶栏/dock
（固定高度 chrome，仍用原 `backgroundBlurStyle` + `glass`）、`UiSheet` 内容（已是 `bg2` 半透明）、
首次连接/通知设置/会话队列等表单密集页与会话搜索结果列表。回退入口集中写在 `components/UiKit.ets` 的
`UiGroup` 注释里（删掉调用处的 `translucent: true` 即回实色；两个自绘列表把底色调回 `surface` 并去掉
`backdropBlur`）。

文字可读性：磨砂底最坏情况按「纯黑立绘像素 × `ARTWORK_OPACITY.panel.wallpaper`（0.55）叠在
`wash`/`paper` 上，再覆盖 76.9% 的 `panelGlass`」估算，14 套皮肤的 `ink` 对比度最低 **8.95:1**、
`muted` 最低 **4.56:1**（ryo，WCAG 正文下限 4.5:1）。`muted` 在派生时先按真实底色收敛、再向 `ink` 混
5%（全局每通道最多 4/255；14 套最坏值从 4.37 提到 4.56，普通底色上的 `muted` 下限也从 4.54 提到 4.71）。
`tests/harmonyos-contrast.test.js` 用同一公式守住 4.5；`panelGlass` 再透一档 `#B3` 会让 `muted` 掉到 4.28、
`#BD` 只有 4.49，因此保持 `#C4`。没有额外加深遮罩。文件与环境见 `docs/modules/11-harmonyos-app.md`。

chrome 的 `backgroundBlurStyle` 明暗仍跟随皮肤：`Index.ets` 的 `blurMode()` 按 `SKINS.dark` 选择
`ThemeColorMode.DARK` / `LIGHT`（尚未读到偏好时用 `SYSTEM`），作为
`backgroundBlurStyle(style, { colorMode: this.blurMode() })` 的第二个参数；否则深色皮肤会配到
系统亮色玻璃、底部 Tab 变成浅灰底，文字对比度明显不足。`backdropBlur` 只做背景模糊、没有材料色，
因此面板不再需要 colorMode。

系统控件主题：`entryability/EntryAbility.ets` 在 `loadContent('pages/Index')` 之前用
`ThemeControl.setDefaultTheme(appearanceTheme(id))` 把皮肤主色设为应用默认主题，未显式设色的系统按钮/
开关也会跟随皮肤；主题只在启动时设置一次，切换皮肤后系统控件在下次启动才完全统一。

## 6. 会话侧栏（两栏抽屉）

会话页顶部原先堆了两排按钮（新建/搜索/文件/洞察/模型与提供方/已归档/待处理 + 实时同步/发送设置/清缓存），
在手机上像一面按钮墙。上一版把它收成单列文字列表，与 Android/Web 的组织方式并不一致；本轮按 Android
`public/index.html` 的 `#group-drawer` 重做为**左侧图标栏 + 右侧内容面板**的两栏抽屉：图标栏窄而常驻，点图标在
右栏切换一个面板，同一时刻只挂一个面板。页面只留高频操作，其余入口收进侧栏。

**入口**：会话页标题右侧的 brand 按钮（`open_app_sidebar`）：`DSH Remote` + 当前主机（备注，缺失时用最近地址）+
侧栏图标（`sys.symbol.layout_left_right`），替代原先孤立的 ☰。打开时只出图标栏、不预选面板（与 Web 的
`openGroupDrawer()` 把 `data-panel` 置空一致）；`onBackPress` 在图片查看器之后、其它页面之前处理侧栏。

**结构**（`pages/Index.ets` 的 `sidebarPanel()` / `sidebarRail()` / `sidebarPanelBody()`）：

- 遮罩：`Color.Black` + `opacity(0.45 × sidebarShade)`，点任意处关闭。
- 抽屉：图标栏与内容面板在**同一个**滑入容器里，整体
  `translate({ x: sidebarShift × SIDEBAR_SLIDE_DISTANCE })`。常量 `SIDEBAR_RAIL_WIDTH = 64`、
  `SIDEBAR_PANEL_MAX_WIDTH = 340`、`SIDEBAR_SLIDE_DISTANCE = 404`；窄屏由面板的 `layoutWeight(1)` 自动收窄，
  宽屏/平板封顶 404vp。
- 图标栏：不透明 `surface`，右侧 1px `line`；关闭在顶部、功能图标可滚动、版本固定在底部（与 Web 的 rail 布局一致）。
  这里**不用** `backgroundBlurStyle`：ArkUI 的磨砂材质绘制在 `backgroundColor` 之上，模拟器实测会把深色皮肤的
  `surface`（`#161B22`）压到 `#0D1016` 左右，与遮罩后的页面几乎同色，图标看起来像浮在页面上；Android 的
  `group-drawer-rail` 同样是实色面板，故图标栏用实色。
- 内容面板：`surface` + `backgroundBlurStyle(BlurStyle.COMPONENT_THICK, { colorMode: this.blurMode() })` + 右侧
  1px `line`；标题行（`side_panel_title`）+「‹ 收起」（`collapse_sidebar_panel`）+ 可滚动内容。面板从收起状态
  展开时有 160ms 的 `OPACITY` 淡入。
- 图标：`SymbolGlyph($r('sys.symbol.' + symbol))`，数据来自 `SIDEBAR_RAIL`；选中态底色 `navSelection`、图标色
  `accentText`，未选中 `muted`；每项带 `.id(rail.controlId)` 与 `accessibilityText(label)`。

**图标栏**（唯一权威来源是 `services/PrimaryNav.ets` 的 `SIDEBAR_RAIL`，顺序照抄 Web 的 `.group-drawer-rail`）：

| # | key | 图标（sys.symbol） | controlId | 说明 |
| --- | --- | --- | --- | --- |
| 1 | close | `xmark` | `side_rail_close` | 直接关抽屉（取代上一版的 `close_app_sidebar` 按钮） |
| 2 | new | `plus` | `side_rail_new` | 新建会话面板 |
| 3 | search | `magnifyingglass` | `side_rail_search` | 会话搜索 |
| 4 | recent | `clock` | `side_rail_recent` | 最近会话 |
| 5 | files | `folder` | `side_rail_files` | 主机文件 |
| 6 | operations | `doc_text` | `side_rail_operations` | 待处理与回执，带红色数量角标（`99+` 封顶） |
| 7 | plugins | `square_grid_2x2` | `side_rail_plugins` | 插件 |
| 8 | groups | `square_stack_3d` | `side_rail_groups` | 主机与分组 |
| 9 | settings | `slider_horizontal_2` | `side_rail_settings` | 设置（原单列列表的三组） |
| 10 | version | `info_circle` | `side_rail_version` | 版本与关于，固定在底部 |

`symbol` 只在 `sys.symbol` 真实存在时可用，而 `$r('sys.symbol.' + symbol)` 是运行时解析、构建期不校验资源名，
所以由 `tests/harmonyos-nav3.test.js` 读本机 SDK 的
`ets/build-tools/ets-loader/sysResource.js` 的 symbol 段逐个核对（无 DevEco 的机器跳过该条，仍校验格式与唯一性）。

**面板与落地程度**（`pages/Index.ets` 的 `sidebarNewPanel()` … `sidebarVersionPanel()`，每个面板根容器带稳定 id）：

| 面板 | id | 内容 | 去向 | 与 Web 的差距 |
| --- | --- | --- | --- | --- |
| 新建 | `side_panel_new` | 连接状态 + 「新建会话」；未连接时「去连接主机」 | `openCreate()` / 更多 → 连接与健康 | Web 内嵌完整新建表单；鸿蒙只给入口 |
| 搜索 | `side_panel_search` | 说明 + 「打开会话搜索」 | `openSearch()`（整页） | Web 把搜索框内嵌在面板里 |
| 最近 | `side_panel_recent` | `listedSessions()` 前 8 条（标题 + 工作区/相对时间），底部「查看全部」 | `openSession(session)`；查看全部只收起抽屉 | Web 内嵌 5 条并提供完整列表按钮 |
| 文件 | `side_panel_files` | 主机地址 + 当前会话 cwd + 「打开文件页」 | `openFiles()` | Web 面板里列目录；鸿蒙跳整页文件入口 |
| 操作 | `side_panel_operations` | `pendingRequests` 前 5 条（标题 + 类型/会话）+ 总数 +「查看全部待办」 | `openPending()` | Web 还显示回执摘要；鸿蒙只有待处理 |
| 插件 | `side_panel_plugins` | 说明 + 「打开插件中心」 | `openMoreEntry('plugins')`，可用性同更多页 | Web 面板里列插件状态；鸿蒙跳整页 |
| 分组 | `side_panel_groups` | 当前连接方式 + `profiles` 列表（备注/地址 + 当前标记）+「连接与健康」 | 点主机 `connectHost(profile)`；按钮 `openMoreEntry('connection')` | Web 按 server group 聚合；鸿蒙按本机已存主机 |
| 设置 | `side_panel_settings` | `SIDEBAR_GROUPS` 三组 13 项（`UiGroupHead` + `UiGroup` + `UiRow`，复用 `sidebarEntryUsable/Label/Hint` 与 `openSidebarEntry`） | 各既有整页路由 | 与 Web 设置项列表同构，条目按鸿蒙能力裁剪 |
| 版本 | `side_panel_version` | 客户端版本（`bundleManager`）、网关版本（首次打开读 `/health`，旧网关不返回时显示「未知」）、主机地址 +「关于」 | `openMoreEntry('about')` | Web 有「检查更新」；鸿蒙放在关于页 |

**未实现**：Web 的「编辑」面板（勾选图标栏要显示的功能、恢复默认、持久化到 `groupDrawerHiddenShortcutsV1`）本轮没有做，
因此图标栏里没有 edit 图标，避免出现点了没反应的死入口；`SIDEBAR_RAIL` 也还没有隐藏项/持久化字段，要做时需要新增
preferences 存储、edit 面板与对应的 rail 过滤。

**设置面板与 id 约定**：原先只在会话页出现的按钮沿用旧 controlId（`open_session_search`、`open_pending`、
`toggle_archived`、`open_host_files`、`open_insights`、`open_model_providers`、`open_connection_status`、
`open_send_preferences`、`clear_history_cache` 等），既有 uitest 断言仍能命中；「更多」页已经用掉的
`open_appearance` / `open_notification_settings` / `open_app_about` / `open_host_schedule` 不再复用，侧栏条目改用
`side_` 前缀，避免同一棵树里 id 重复。图标栏与面板各自用 `side_rail_*` / `side_panel_*`，与设置面板的行 id 不重叠。

**交互**：

- 同一图标再点一次收起面板；「‹ 收起」（`collapse_sidebar_panel`）只收右栏、保留图标栏；`onBackPress` 先收面板，
  面板已收起时再关抽屉。
- 开合都由 `this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut })` 驱动整体位移与遮罩透明度；
  关闭后延时 220ms 卸载抽屉，滑动期间保留当前面板（不会先突然变窄再滑出）。
- 遮罩是 45% 黑；图标栏与面板各自消费空白处点击（`.onClick(() => { })`），点图标间隙或面板空白不会误关抽屉。
- 行：`UiRow`（label 15/600 `ink` + hint 12sp `muted`、右侧 ›、行间 1px `line`，分组容器 `surface`，按压 `panel2`）；
  设置面板行不带图标块，更多页行带 36×36 `accentSoft` 图标块。当前不可用的行置灰禁用（发送中禁用搜索/会话行，
  未连接禁用新建/文件，插件按 `moreEntryEnabled` 判据）。

**与 Android `group-drawer` 的对应关系**：

| Android/Web（`public/index.html` / `styles.css` / `app.js`） | HarmonyOS |
| --- | --- |
| `.brand.brand-trigger` + `#brand-group-name` | 会话页 brand 按钮（`open_app_sidebar`） |
| `#group-drawer-backdrop` | 45% 黑遮罩，点击关闭 |
| `.group-drawer-rail`（64px） | `sidebarRail()`，`SIDEBAR_RAIL_WIDTH = 64` |
| `.group-drawer-icon`（44×44，svg 22） | `sidebarRailIcon()`（40×40，`SymbolGlyph` 22） |
| `#group-drawer-panel`（总宽 `min(352px, 100vw-24)`） | 内容面板 ≤ 340vp，总宽 ≤ 404vp |
| `#group-drawer-panel-title` + `#group-drawer-collapse` | `side_panel_title` + `collapse_sidebar_panel` |
| `data-drawer-open-panel` 切换 `<section>` | `openSidebarPanel(key)` 按 `sidebarPanelKey` 只挂一个面板 |
| `#group-drawer-pending` 角标 | 操作图标上的红色计数角标 |
| `data-drawer-shortcut` 编辑面板与持久化 | 未实现（见上） |

**与三入口的关系**：侧栏只属于「会话」入口，是会话页内部的二级菜单，不改变底部 Tab / 宽屏入口栏的三项结构。
侧栏打开的整页路由（搜索、洞察、通知设置、关于等）与从会话页原有按钮打开完全一致，关闭后回到会话入口；
宽屏（≥600vp）仍显示左侧入口栏，抽屉在该断点下同样可用，两者叠加时的观感未在真机确认。

**页面保留的高频操作**（按 2026-12 新版 workflow-v8）：第一行 brand 按钮（`open_app_sidebar`：品牌点 +
`DSH Remote` + 主机副标题 + 侧栏图标）+ 插件快捷（`open_plugin_shortcuts`）+ 连接胶囊（`conn_badge`）；
第二行 `会话 / 已归档` 24sp/700 与实心 `+ 新会话`（`open_create`）；第三行工作区下拉（`workspace_selector`）+
「…」（`workspace_more`）；第四行 `最近会话 / 已归档` 分区头与 `按时间 / 按工作区` 排序小控件；底部是浮起的
dock（会话/文件/更多，进入会话后隐藏）。刷新/主机/搜索/归档/文件/洞察/模型/连接/发送设置/清缓存/外观/通知/
关于都收进侧栏；会话行、统计条等旧元素不再保留。主机断开入口在更多页头部的 34×34 图标按钮
（`more_host_settings`）。

## 7. 动效清单

全部使用系统 ArkUI 能力，无第三方动画库；时长 180–240ms、`Curve.EaseOut`，不做循环动画。

| 对象 | 实现 | 时长 / 曲线 |
| --- | --- | --- |
| 底部 Tab / 宽屏入口栏切换 | `switchPrimaryTab()` 用 `UIContext.animateTo` 包住 `selectPrimaryTab()`；三个入口分支各带 `.transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 10 })))` | 200ms / EaseOut |
| 皮肤切换 | `applyAppearance()` 在 `animateTo` 中更新 `AppStorage`，颜色/磨砂/背景随状态平滑过渡；外观页卡片另有 200ms 的底色/描边隐式动画 | 220ms / EaseOut |
| 会话卡片出现 | `ListItem` 内卡片 `.transition(OPACITY + translate y:6, animation 220ms)` | 220ms / EaseOut |
| 聊天消息到达 | 消息行 `.transition(OPACITY)`；实时回复卡淡入 | 200–220ms / EaseOut |
| 按压反馈 | Tab/入口栏 Text 与会话卡片使用系统 `clickEffect({ level: ClickEffectLevel.LIGHT })`（卡片 scale 0.98/0.99）；`UiRow` 按压时底色切 `panel2` | 系统弹簧 |
| 外观页选中行 | `.animation({ duration: 200, curve: Curve.EaseOut })` 平滑底色/描边/字色 | 200ms / EaseOut |
| 会话侧栏开合 | `openSidebar()` / `closeSidebar()` 用 `animateTo` 驱动整体（图标栏 + 面板）`translate({ x })` 与遮罩透明度；关闭后 220ms 卸载 | 200ms / EaseOut |
| 侧栏面板切换 | 面板挂载时 `.transition(TransitionEffect.OPACITY.animation({ duration: 160, curve: Curve.EaseOut }))` | 160ms / EaseOut |

`animateTo` 统一走 `this.getUIContext().animateTo(...)`，避免全局 `animateTo` 的弃用告警。
`selectPrimaryTab()` 本身保持纯状态切换，便于 Node 测试直接执行（见 `tests/harmonyos-nav3.test.js`）。

## 8. 选择与持久化

- `services/AppearanceStore.ets`：ArkData `preferences`，文件名 `remote_appearance`，键为
  `PALETTE_KEY = 'dsh_remote_palette'`。`load()` 读取后经 `validPalette()` 归一，读取异常回退
  `'default'`；`save(id)` 写入归一后的 id 并 `flush()`。
- `pages/Index.ets`：`aboutToAppear` 创建 `AppearanceStore` 并 `restoreAppearance()`，把结果
  `AppStorage.setOrCreate(PALETTE_KEY, validPalette(id))`；所有页面的 `@StorageProp` 随即刷新。
- 切换：`AppearancePage` 点击行 → `onSelect` → `Index.applyAppearance(id)` → `animateTo` 更新
  `AppStorage` 并异步 `persistAppearance(id)`；写入失败只影响下次启动默认值，不回滚本次切换。
- 可展开预览：`AppearancePage` 每行左侧是 44×56 竖向 `ImageFit.Contain` 缩略图（`panel2` 底 +
  圆角 10），不再用 42×42 `Cover` 把长条立绘裁成中间一条；没有立绘的 5 套皮肤用名称首字占位。
  行尾 `›/✓` 之前有 32 高「预览」chip（`appearance_preview_<id>`），点它把 `previewId` 写成本行
  id、以 `UiSheet`（`appearance_preview`，`max62`）打开贴底预览：280 高 `Contain` 大图（无立绘时
  4 色块 + 名称占位）、深色/浅色 tag + 4 个色点 + 皮肤 id，底部「取消」chip（`appearance_preview_close`）
  与满宽主按钮（`appearance_use_<id>`；当前已选时变「当前使用中」并禁用，回调 `onSelect(id)` 后关闭）。
  打开/关闭与取消只改 `previewId`，不改变当前皮肤；行点击仍直接切换。ArkUI 的 `onClick` 不冒泡，
  行内 chip 的点击由 chip 自己消费，不会连带触发行切换。
- 首次启动（偏好尚未加载）`paletteId` 为 `''`，`palette('')` 使用原生资源色；`SkinBackdrop`
  同时以原生 canvas 打底，因此不会出现黑屏或透明窗口。

## 9. 与 Android / Web 皮肤的差异

> 本轮同时按 Android/Web 的新版 `workflow-v8` 重排了会话首页与对话页（品牌顶栏 + 连接胶囊、工作区下拉、
> 平铺会话行 + 1px 分隔、浮起 dock、浮动顶栏/输入卡、用户气泡 + 助手面板卡等）。逐项规范、组件映射与
> 差距清单见 [HarmonyOS UI 对齐规范](harmonyos-ui-parity.md)；本节只列皮肤层面的差异。

Android 端是 Capacitor 壳，皮肤由 `public/theme-vars.css` + `public/skins/<name>/skin.css` 的
CSS 变量驱动（WebView 渲染，`backdrop-filter: blur(10–12px)`）。鸿蒙端是原生 ArkUI，差异：

1. **实现介质**：Web/Android 用 CSS 变量与 `skin.css` 装饰；鸿蒙用固定 `SKINS` 调色板 +
   `palette()` 令牌，不支持任意 CSS/字体/阴影替换。
2. **磨砂**：Web 用 `backdrop-filter`（部分 MIUI WebView 后台恢复会丢图层，见 `styles.css`
   注释）；鸿蒙用系统 `backgroundBlurStyle` 材质，由系统合成，不依赖 WebView。
3. **动效**：Web 主要是 CSS transition；鸿蒙用 `animateTo` + `TransitionEffect`，时长更短
   （180–240ms）、无循环动画。
4. **素材**：Web 皮肤包含收藏、表情/贴纸、页面装饰和多种立绘；鸿蒙只取一张主立绘/线稿 +
   渐变色；底部 dock 对 `skinFinish().nav` 有素材的 8 套皮肤使用 `*-chat/files/more` 角色图标
   （图片自带颜色，选中态只做 opacity/scale 强调），其余皮肤回退系统 `SymbolGlyph`。
5. **选择入口**：Web 是主题选择器（`theme.js`，按 IP 展开预览）；鸿蒙是「更多 → 外观与皮肤」
   整页列表（`AppearancePage`），带色板缩略图与选中标记。
6. **系统深色模式**：鸿蒙皮肤是显式选择，不跟随系统深浅；`palette('')` 的原生回退才是系统色。
   选择结果与系统深浅互不覆盖。

## 10. 验证与未验证项

已做（可在任意开发机复现）：

- `hvigorw assembleHap --mode module -p module=entry@default -p product=default --no-daemon` →
  `BUILD SUCCESSFUL`（ArkTS 严格类型）。
- `node --test tests/harmonyos-appearance.test.js`：14 套 id 唯一、`skinFinish` 全覆盖、
  `palette('')` 原生回退、`validPalette()` 归一、`PALETTE_KEY` 稳定、背景层/磨砂/动效/外观页
  与更多入口的源码级断言、两栏侧栏的磨砂/遮罩/开合动效与图标栏源码断言、底部 dock 的
  `skinFinish().nav` 素材存在性与回退分支、外观页缩略图（44×56 `Contain`）与可展开预览
  （`UiSheet` + `max62` + 280 高 `Contain` 大图 + 预览/使用/取消 id + 行点击仍切换）、零新增依赖。
- `node --test tests/harmonyos-nav3.test.js tests/harmonyos-markdown.test.js
  tests/harmonyos-genui.test.js`：既有导航/渲染断言保持通过（GenUI 的 import 断言同步加入了
  本地 `../services/Appearance`，仍是零第三方依赖）；nav3 另覆盖 `SIDEBAR_RAIL` 顺序/controlId/符号真实性
  （读本机 SDK 的 symbol 表）、图标栏与九面板源码结构、面板标题与收起/关闭语义，`SIDEBAR_GROUPS` 的
  分组/controlId 映射与 `openSidebarEntry` 的逐条分发，以及更多页/设置面板的 `UiGroupHead`+`UiGroup`+`UiRow`
  结构、行内图标映射与 SDK 符号核对。
- `node --test tests/harmonyos-contrast.test.js`：遍历 14 套皮肤，按 WCAG 相对亮度校验正文/次要文字/
  accent 前景/导航文字/语义色/禁用态在真实底色上的对比度；`card`/`glass`/`panelGlass`/soft 这类 `#AARRGGBB`
  先叠到底色再量，阈值 4.5（禁用态 2.0）；磨砂容器另按「纯黑立绘 43% 叠水洗 + `panelGlass`」最坏情况
  守 4.5（实测 `muted` 最低 4.56）。
- `tests/harmonyos-chat-images.test.js`、`tests/harmonyos-chat-files.test.js` 及全部
  `tests/harmonyos-*.test.js`（345 项）通过。

未验证（需真机/模拟器）：

- 原生 `backgroundBlurStyle` 的实际观感与性能（低端机/横屏/手势条）；磨砂层在纯色卡片上的
  层次是否足够。
- 浅色/深色皮肤下文字对比度的**数值**已由 `tests/harmonyos-contrast.test.js` 覆盖（含 `bocchi` 粉底、
  `miku` 青底与 `mono` 黑底），仍需真机确认模糊玻璃与立绘叠加后的实际观感。
- 立绘在不同屏幕比例、宽屏分栏与安全区下的裁切位置（当前用百分比定位）。
- 切换皮肤时整页重绘的开销（14 套 × 全页组件）与低端机掉帧风险。
- 两栏抽屉侧栏的真机观感与手感：整体滑入/遮罩淡出的实际帧率、64vp 图标栏 + ≤340vp 面板在窄屏与横屏的手势条
  避让、图标栏 10 个 40×40 热区与面板内滚动的跟手程度；本机只做了源码级断言与 hvigor 构建，未在模拟器/真机点击验证。
- uitest 自动点击/截图未在本机执行；仅保证以下稳定 id 存在：
  `open_appearance`（更多页入口，由 `UiRow.controlId` 透传）、`appearance_page`（外观页根）、
  `appearance_skin_<id>`（每套皮肤）、`appearance_preview_<id>`（每行预览 chip）、
  `appearance_preview`（预览 sheet 根）、`appearance_preview_sheet_close`（预览 sheet 右上关闭）、
  `appearance_preview_close`（预览 sheet 底部「取消」）、`appearance_use_<id>`（预览 sheet 的
  「使用此皮肤」/「当前使用中」）、`appearance_current`、`close_appearance`、
  `primary_tab_<sessions|files|more>`（底部 Tab 保持不变）、
  `more_host_settings`（更多页主机图标按钮）、`MORE_GROUPS` 里全部行 `controlId`、
  `open_app_sidebar`（会话页 brand 触发按钮）、`side_rail_<close|new|search|recent|files|operations|plugins|groups|settings|version>`
  （图标栏十项）、`collapse_sidebar_panel`（收起面板）、`side_panel_<key>`（九个面板），
  以及 `SIDEBAR_GROUPS` 里的全部 `controlId`（设置面板行）。

## 11. 回归注意

- 新增皮肤：只改 `Appearance.ets` 的 `SKINS` 与 `FINISHES`，并同步本文件第 2 节；`AppearancePage`
  自动列出，无需改 UI。
- 外观页的缩略图与预览 sheet 都按 `skinArt()` 取立绘：有素材走 `ImageFit.Contain`（不裁切），没有
  素材时缩略图用名称首字、预览舞台用色块占位；预览开合只改 `@State previewId`，不要在那里调
  `onSelect`，也不给 sheet 内容写 `height('100%')`（高度由 `UiSheet` 的 `max62` 约束）。
- 新增页面若使用 `SkinBackdrop`，记住 `hitTestBehavior(HitTestMode.None)` 且放在内容层之下。
- 侧栏图标只改 `services/PrimaryNav.ets` 的 `SIDEBAR_RAIL`；新增 key 需要在 `Index.ets` 的 `openSidebarPanel` /
  `sidebarPanelBody` 补一个面板分支与 `side_panel_<key>` id，`sidebarRailControlIds()` 随数据自动更新。symbol 必须是
  本机 SDK `sys.symbol` 的真实名称（`tests/harmonyos-nav3.test.js` 会核对）。
- 设置面板条目只改 `services/PrimaryNav.ets` 的 `SIDEBAR_GROUPS`；`Index.ets` 的 `openSidebarEntry` 需要为新 key
  补一个分发分支，`sidebarControlIds()` 随数据自动更新。
- 更多页/设置面板的行结构只经 `UiGroupHead`/`UiGroup`/`UiRow`；更多页行图标映射在 `Index.ets` 的
  `moreEntrySymbol`，新增 `MORE_GROUPS` key 要补 case，symbol 必须是本机 SDK 真实名称（nav3 会核对）。
- 底部 dock 的皮肤导航图标由 `skinFinish(id).nav` 驱动（顺序同 `PRIMARY_ENTRIES`）；新增 nav 素材时把
  `*-chat/files/more` 放进 `resources/rawfile/skins/` 并在 `FINISHES` 补 `nav`。媒体文件增删后先删
  `entry/build/default/intermediates` 再全量构建，避免资源 ID 错位。
- 颜色不要写死 hex；语义色仍走 `$r('app.color.*')`。
- `docs/modules/11-harmonyos-app.md` 同步了侧栏、分组行与接续展示说明，本特性的完整说明以本文件为准。
