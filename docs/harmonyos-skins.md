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
- 会话页的按钮墙收进左侧抽屉侧栏（三组分 13 项），主页面只留新建、待处理、刷新、主机与排序。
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
| `glass` | 输入区等可交互磨砂层 | `#DA<surface>` |
| `navGlass` | 底部 Tab / 宽屏入口栏 / 聊天顶部栏 | 默认 `#E6<surface>`；企鹅系两套为 `#ED24292E` 深色导航玻璃 |
| `navInk` / `navAccent` / `navSelection` | 导航未选中文字、选中文字、选中底色 | 跟随皮肤；企鹅系用米色/黄色强调 |
| `line` | 分隔线、卡片描边 | 来自 `skinFinish(id).line` |

`palette('')` 或未知 id 回退到原生资源回退表（`$r('app.color.*')`），用于首帧尚未读到偏好、
或偏好被清理的场景；`validPalette(id)` 会把空、未知、超长（>64）值归一为 `'default'`。
语义色（`danger` / `positive` / `warning` / `diff_add` / `diff_remove`）保持 `$r('app.color.*')`，
不参与皮肤着色。

## 4. 背景层（SkinBackdrop）

`components/SkinBackdrop.ets` 自下而上绘制：

1. 不透明底色 `palette(skinId).canvas`（空 id 时即原生 canvas，避免首帧透黑）；
2. 皮肤水洗渐变（`wash → paper`，142°，`skinFinish` 缺失时跳过）；
3. 线稿（`lineArt`，右上）与主立绘（`wallpaper`，右下），透明度 0.22 / 0.43；安静模式 0.10 / 0.12。

根容器 `hitTestBehavior(HitTestMode.None)` + `accessibilityLevel('no-hide-descendants')`，
永远接在 `pages/Index.ets` 的 `build()` 最底层，不拦截点击、不进无障碍焦点。

`Index.ets` 用 `backdropArtwork()` / `backdropQuiet()` 按页面密度切换：

| 场景 | showArtwork | quietArtwork | 说明 |
| --- | --- | --- | --- |
| 未连接（配对/引导） | true | false | 首屏展示皮肤氛围 |
| 会话列表（手机/宽屏左栏） | true | true | 立绘降到 0.10/0.12，避免干扰文字 |
| 聊天页 | true | false | 重点页面，立绘完整展示 |
| 文件入口、更多页、整页子路由 | false | true | 只保留渐变，密集文字不叠立绘 |
| 外观页 | false（全局层关闭） | true | 由 `AppearancePage` 自己绘制所选皮肤背景 |

`AppearancePage` 根容器也调用 `SkinBackdrop({ skinId: this.paletteId, ... })`，因此选中哪套皮肤，
外观页背景立即跟着变；页面关闭后由全局背景层接管。

## 5. 半透明 + 磨砂落点

使用 ArkUI 原生 `backgroundBlurStyle`（`BlurStyle.COMPONENT_THICK` / `COMPONENT_REGULAR`，
API 11+；工程兼容版本为 `6.1.0(23)`，目标 `26.0.1`，无需降级判断）。磨砂层均叠加同级
半透明底色与 1px `line` 描边，浅色/深色皮肤都保留边界。

| 组件 | 底色 | BlurStyle | 描边/分隔 |
| --- | --- | --- | --- |
| 底部 Tab（`primaryTabBar`） | `navGlass` | `COMPONENT_THICK` | `line` Divider，选中字色 `navAccent`、未选中 `navInk` |
| 宽屏左侧入口栏（`primaryRail`） | `navGlass` | `COMPONENT_THICK` | 选中底 `navSelection`，右侧 `line` 分隔 |
| 聊天顶部栏（`conversation` 头部 Row） | `navGlass` | `COMPONENT_REGULAR` | 1px `line`，圆角 16 |
| 聊天输入区（含 @/图片/附件/语音/发送按钮） | `glass` | `COMPONENT_REGULAR` | 1px `line`，圆角 18；TextArea 用 `surface` 底 + `ink` 字 + `muted` 占位 |
| 斜杠命令候选（`slash_suggestions`） | `glass` | `COMPONENT_REGULAR` | 1px `line` |
| 会话侧栏（`sidebarPanel` 面板） | `surface` | `COMPONENT_THICK` | 右侧 1px `line`；遮罩为 45% 黑 |
| 会话卡片 | `card`（选中用 `bubble`） | — | 1px `line`（选中 `accent`） |
| 助手消息 | `article` | — | 1px `line`；用户气泡保持 `bubble` |
| 交付卡 / 失败卡 / 推理过程卡 | `card` | — | 1px `line` |
| 实时回复卡 | `article` | — | 1px `line` |
| 文件、更多页入口行 | `card` | — | 1px `line` |

密集页不做整页模糊，避免低端机滚动掉帧；模糊只落在固定高度的导航/输入/候选层。

## 6. 会话侧栏（抽屉）

会话页顶部原先堆了两排按钮（新建/搜索/文件/洞察/模型与提供方/已归档/待处理 + 实时同步/发送设置/清缓存），
在手机上像一面按钮墙。本轮按 Android/Web 版的组织方式改成左侧抽屉：页面只留高频操作，其余入口收进侧栏。

**入口**：会话页标题右侧的 `☰`（`open_app_sidebar`，chips 样式，accessibilityText「打开侧栏」）。打开时同时
显示遮罩与面板；`onBackPress` 在图片查看器之后优先收起侧栏。

**分组与 id**（唯一权威来源是 `services/PrimaryNav.ets` 的 `SIDEBAR_GROUPS`，页面按 `.id(entry.controlId)` 渲染）：

| 分组 | 条目 | controlId |
| --- | --- | --- |
| 会话 | 搜索会话 | `open_session_search` |
| 会话 | 待处理请求 | `open_pending` |
| 会话 | 已归档 / 日常会话 | `toggle_archived` |
| 会话 | 主机文件 | `open_host_files` |
| 数据 | 会话洞察 | `open_insights` |
| 数据 | 模型与提供方 | `open_model_providers` |
| 数据 | 主机自动化 | `side_schedule` |
| 设置 | 连接与健康 | `open_connection_status` |
| 设置 | 发送设置 | `open_send_preferences` |
| 设置 | 清理历史缓存 | `clear_history_cache` |
| 设置 | 外观与皮肤 | `side_appearance` |
| 设置 | 通知与后台 | `side_notifications` |
| 设置 | 关于 | `side_about` |

原先只在会话页出现的按钮沿用旧 id，既有 onboarding/uitest 断言仍能命中；「更多」页已经用掉的
`open_appearance` / `open_notification_settings` / `open_app_about` / `open_host_schedule` 不再复用，
侧栏改用 `side_` 前缀，避免同一棵树里 id 重复。

**抽屉交互**：

- 遮罩：`Color.Black` + `opacity(0.45 × sidebarShade)`，点击任意处关闭。
- 面板：宽 82%、最大 384vp（`SIDEBAR_PANEL_MAX_WIDTH`），`surface` 底 +
  `backgroundBlurStyle(BlurStyle.COMPONENT_THICK, { colorMode: this.blurMode() })` 磨砂，右侧 1px `line` 分隔；
  `hitTestBehavior(HitTestMode.Default)` 保证行可点，面板自身消费空白处点击，不会误触遮罩关闭。
- 行：label 16sp `ink` + hint 12sp `muted` + 右侧 `›`，`card` 底 + 1px `line` 描边；当前不可用的行置灰禁用。
- 底部固定显示当前皮肤名 +「外观与皮肤」入口（`side_appearance_footer`）。
- 开合都由 `this.getUIContext().animateTo({ duration: 200, curve: Curve.EaseOut })` 驱动面板 `translate` 与
  遮罩透明度；关闭后延时 220ms 卸载面板，避免动画被立刻裁掉。

**与三入口的关系**：侧栏只属于「会话」入口，是会话页内部的二级菜单，不改变底部 Tab / 宽屏入口栏的三项结构。
侧栏打开的整页路由（搜索、洞察、通知设置、关于等）与从会话页原有按钮打开完全一致，关闭后回到会话入口；
宽屏（≥600vp）仍显示左侧入口栏，抽屉在该断点下同样可用。

**页面保留的高频操作**：`新建会话`（`open_create`，实心 accent）、有请求时的 `待处理 N`
（`open_pending_badge`，chip，与侧栏 `open_pending` 区分 id）、标题行 `☰ / 刷新 / 主机`
（`open_app_sidebar` / `refresh_session_catalog` / `host_settings`），以及 `最近活动 / 按工作区` 排序分段控件。

## 7. 动效清单

全部使用系统 ArkUI 能力，无第三方动画库；时长 180–240ms、`Curve.EaseOut`，不做循环动画。

| 对象 | 实现 | 时长 / 曲线 |
| --- | --- | --- |
| 底部 Tab / 宽屏入口栏切换 | `switchPrimaryTab()` 用 `UIContext.animateTo` 包住 `selectPrimaryTab()`；三个入口分支各带 `.transition(TransitionEffect.OPACITY.combine(TransitionEffect.translate({ y: 10 })))` | 200ms / EaseOut |
| 皮肤切换 | `applyAppearance()` 在 `animateTo` 中更新 `AppStorage`，颜色/磨砂/背景随状态平滑过渡；外观页卡片另有 200ms 的底色/描边隐式动画 | 220ms / EaseOut |
| 会话卡片出现 | `ListItem` 内卡片 `.transition(OPACITY + translate y:6, animation 220ms)` | 220ms / EaseOut |
| 聊天消息到达 | 消息行 `.transition(OPACITY)`；实时回复卡淡入 | 200–220ms / EaseOut |
| 按压反馈 | Tab/入口栏 Text 与会话卡片、更多页外观入口使用系统 `clickEffect({ level: ClickEffectLevel.LIGHT })`（卡片 scale 0.98/0.99） | 系统弹簧 |
| 外观页选中行 | `.animation({ duration: 200, curve: Curve.EaseOut })` 平滑底色/描边/字色 | 200ms / EaseOut |
| 会话侧栏开合 | `openSidebar()` / `closeSidebar()` 用 `animateTo` 驱动面板 `translate({ x })` 与遮罩透明度；关闭后 220ms 卸载 | 200ms / EaseOut |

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
- 首次启动（偏好尚未加载）`paletteId` 为 `''`，`palette('')` 使用原生资源色；`SkinBackdrop`
  同时以原生 canvas 打底，因此不会出现黑屏或透明窗口。

## 9. 与 Android / Web 皮肤的差异

Android 端是 Capacitor 壳，皮肤由 `public/theme-vars.css` + `public/skins/<name>/skin.css` 的
CSS 变量驱动（WebView 渲染，`backdrop-filter: blur(10–12px)`）。鸿蒙端是原生 ArkUI，差异：

1. **实现介质**：Web/Android 用 CSS 变量与 `skin.css` 装饰；鸿蒙用固定 `SKINS` 调色板 +
   `palette()` 令牌，不支持任意 CSS/字体/阴影替换。
2. **磨砂**：Web 用 `backdrop-filter`（部分 MIUI WebView 后台恢复会丢图层，见 `styles.css`
   注释）；鸿蒙用系统 `backgroundBlurStyle` 材质，由系统合成，不依赖 WebView。
3. **动效**：Web 主要是 CSS transition；鸿蒙用 `animateTo` + `TransitionEffect`，时长更短
   （180–240ms）、无循环动画。
4. **素材**：Web 皮肤包含收藏、表情/贴纸、页面装饰和多种立绘；鸿蒙只取一张主立绘/线稿 +
   渐变色，导航图标（`*-chat/files/more`）尚未接入底部 Tab。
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
  与更多入口的源码级断言、侧栏分组 id 唯一与磨砂/遮罩/开合动效断言、零新增依赖。
- `node --test tests/harmonyos-nav3.test.js tests/harmonyos-markdown.test.js
  tests/harmonyos-genui.test.js`：既有导航/渲染断言保持通过（GenUI 的 import 断言同步加入了
  本地 `../services/Appearance`，仍是零第三方依赖）；nav3 另覆盖 `SIDEBAR_GROUPS` 的
  分组/controlId 映射、旧按钮 id 只由侧栏提供，以及 `openSidebarEntry` 的逐条分发。
- `tests/harmonyos-chat-images.test.js`、`tests/harmonyos-chat-files.test.js` 及全部
  `tests/harmonyos-*.test.js`（297 项）通过。

未验证（需真机/模拟器）：

- 原生 `backgroundBlurStyle` 的实际观感与性能（低端机/横屏/手势条）；磨砂层在纯色卡片上的
  层次是否足够。
- 浅色/深色皮肤下 `card`/`article`/`glass` 半透明底上的文字对比度（尤其 `bocchi` 粉底白卡、
  `miku` 青底与 `mono` 黑底）；WCAG 对比度未实测。
- 立绘在不同屏幕比例、宽屏分栏与安全区下的裁切位置（当前用百分比定位）。
- 切换皮肤时整页重绘的开销（14 套 × 全页组件）与低端机掉帧风险。
- 抽屉侧栏的真机观感与手感：滑入/遮罩淡出的实际帧率、82% 宽面板在窄屏与横屏的手势条避让、
  面板内 13 行的滚动与点击热区；本机只做了源码级断言与 hvigor 构建，未在模拟器/真机点击验证。
- uitest 自动点击/截图未在本机执行；仅保证以下稳定 id 存在：
  `open_appearance`（更多页入口）、`appearance_page`（外观页根）、
  `appearance_skin_<id>`（每套皮肤）、`primary_tab_<sessions|files|more>`（底部 Tab 保持不变）、
  `open_app_sidebar`（会话页抽屉按钮）、`close_app_sidebar`（抽屉内关闭）、
  以及 `SIDEBAR_GROUPS` 里的全部 `controlId`。

## 11. 回归注意

- 新增皮肤：只改 `Appearance.ets` 的 `SKINS` 与 `FINISHES`，并同步本文件第 2 节；`AppearancePage`
  自动列出，无需改 UI。
- 新增页面若使用 `SkinBackdrop`，记住 `hitTestBehavior(HitTestMode.None)` 且放在内容层之下。
- 侧栏条目只改 `services/PrimaryNav.ets` 的 `SIDEBAR_GROUPS`；`Index.ets` 的 `openSidebarEntry`
  需要为新 key 补一个分发分支，`sidebarControlIds()` 随数据自动更新。
- 颜色不要写死 hex；语义色仍走 `$r('app.color.*')`。
- 不要修改 `docs/modules/11-harmonyos-app.md` 的现有内容来记录本特性（合并时由维护者统一补一行）。
