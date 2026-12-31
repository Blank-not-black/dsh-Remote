# 自定义页面包和皮肤包

想给手机加一个或多个面板，选择页面包。想换配色、图标或壁纸，选择皮肤包。想把两者一起分享，用 `.dshpack` 组合包。两种 Skill ZIP 都是制作工具，解压后使用。

| | 自定义页面包 | 皮肤包 |
| --- | --- | --- |
| 成品 | `.dshui` | `.dshskin.json` |
| 手机制作入口 | 更多 → 自定义页面 → 制作与导入页面包 | 更多 → 外观与输入 → 皮肤 → 我的皮肤 → 用 Codex 或其他 AI 设计 |
| 随插件提供的 DSH 技能 | `/dsh-remote-extension-dev` | `/dsh-remote-skin` |
| 下载后解压的目录 | `dsh-remote-page` | `dsh-remote-skin` |
| 安装位置 | 电脑本机网关管理页 → 管理页面包 | 使用皮肤的客户端 → 我的皮肤 → 导入皮肤 |
| 谁可以用 | 该主机上获准访问此安装版本的设备 | 当前设备、浏览器站点或本机 DSH 配置 |
| 尺寸上限 | 归档 512 KiB | 嵌入素材后的 UTF-8 文件 2 MiB |

## 先试用

**组合包**　在电脑本机网关管理页打开「管理页面包 → 制作与导入页面包 → 试用『书房工作台』三页组合包」。确认导入并给设备授权后，在手机打开工作台，切换「概览」「运行详情」「随手记」。点「预览配套皮肤」看晴港配色，确认应用后才会改变当前外观。电脑和手机都要使用支持多页面的版本。

**页面**　在电脑管理页点「管理页面包 → 制作与导入页面包 → 试用『电脑速览』示例」。先看名称、版本、来源和摘要，可以取消。确认导入后，按下面的步骤给目标设备授权。示例会显示这台电脑的 CPU、内存和开机时长。

**皮肤**　在「我的皮肤 → 从官方示例开始」里选一套，点「用副本新建」，换图预览并保存。也可以用「用图片新建」直接选本地图片。分享前检查图片是否含私人信息。

## 让 AI 制作

两处制作入口都支持「复制给 AI」和「下载 Skill 包」。只有对话能力时，复制说明并补充要求。允许 AI 读写本地文件时，解压整个 ZIP，让它先读其中的 `SKILL.md`。无需发送访问令牌、配对码、用户会话或真实配置。可以这样描述需求。

> 用 system 示例做一个「书房电脑」面板，显示处理器、内存和开机时长。用中文标签，320 像素宽时不要横向滚动。交付 .dshui、源目录、离线预览和检查摘要。

> 用青瓷潮汐配色做一套浅色皮肤。保留按钮对比度，手机壁纸主体偏右，沿用内置图标。交付 .dshskin.json、可修改源稿和预览。

> 从 studio 开始，做一个「编译观察」工作台。概览跳到运行详情，随手记保留这次观察的输入。用晴港的日夜配色，交付 .dshpack、可编辑源文件和离线预览。

## 手工开发页面

在解压后的 `dsh-remote-page` 目录或源码仓库根目录运行。使用 Node.js，无需安装依赖。每条命令的输出都用新路径。第一条执行后，先编辑源文件再继续。

```sh
node scripts/dshui.mjs init system study
node scripts/dshui.mjs check study
node scripts/dshui.mjs pack study study.dshui
node scripts/dshui.mjs inspect study.dshui
node scripts/dshui.mjs preview study.dshui study.html
```

要改现有包，用 `node scripts/dshui.mjs unpack old.dshui study` 代替第一条。用浏览器打开 `study.html`，查看窄屏、长标题和无数据时的状态。离线预览不连接主机，系统指标使用模拟值。

| 选择起点 | 用途 | 数据约定 |
| --- | --- | --- |
| [system](../examples/dshui/system/manifest.json) | 电脑速览 | 页面打开后约每 3 秒更新 `remote.cpu`、`remote.memory`、`remote.uptime` |
| [trends](../examples/dshui/trends/manifest.json) | 静态图表和本地交互 | 数据源是 `static`，随手记和滑块只在当前页面实例中保留 |
| [feed](../examples/dshui/feed/manifest.json) | 插件公开快照 | 同宿主的插件用 SDK 调用 `publishPageData('dshui:jobs', {jobs: 3})`，页面读 `remote.feed.jobs` 和 `remote.connected`。传 null 清空 |
| [studio](../examples/dshui/studio/manifest.json) | 三页工作台 | 共享系统读数，页签与按钮均可切换，输入按页保留 |

源目录只放 `manifest.json`、`pages/main.json` 和声明的子页面。输出文件放在目录外。清单用 `dshui:` 开头的独立 ID，协议为 `[1]`，入口为 `["plugins"]`。页面只允许本地 `set` 动作。系统指标和快照字段由主机填充，不写入初始数据。每份 feed 最多 16 KiB，所有获准设备读到同一份内容。自定义页面不会自动获取其他插件数据。

详见[格式、最小示例和文件限制](../packages/plugin/skills/dsh-remote-extension-dev/references/page-package.md)及[组件与绑定](../packages/plugin/skills/dsh-remote-extension-dev/references/protocol-v1.md)。需要调用主机方法时按[完整插件开发流程](../packages/plugin/skills/dsh-remote-extension-dev/SKILL.md)制作，不能把处理脚本放进 .dshui。

### 增加页面和配套皮肤

清单中用 `"pages":["main","details","notes"]` 指定顺序，首项固定为 `main`，最多 8 页。省略该字段仍可制作单页。每个标识对应 `pages/<标识>.json`。多页时 `meta.id` 与文件名对应，`meta.title` 用作页签。参考[概览按钮](../examples/dshui/studio/pages/main.json)，用 `{"type":"set","target":"local.page","value":"details"}` 跳到已声明的页面。各页分别定义组件、动作和本地状态，切页和刷新同一实例会保留输入，关闭后清空。

已有两个成品时，在电脑「管理页面包」选择 `.dshui`，点「添加配套皮肤」，选择 `.dshskin.json`，核对后点「下载组合包」。只下载不会安装。也可在解压后的页面 Skill 或仓库根目录执行以下命令。

```sh
node scripts/dshui.mjs init studio work
node scripts/dshui.mjs pack work work.dshui
node scripts/dshui.mjs combine work.dshui packages/plugin/skills/dsh-remote-skin/assets/harbor.dshskin.json work.dshpack
node scripts/dshui.mjs inspect work.dshpack
node scripts/dshui.mjs preview work.dshpack work.html
node scripts/dshui.mjs unpack work.dshpack editable
```

组合包最多 3 MiB，页面和皮肤各自的上限不变。离线预览可以操作页签、按钮和输入框，使用模拟读数和皮肤基础色。解包得到原始 `page.dshui`、可编辑的 `ui/` 和 `skin.dshskin.json`。修改后用 `node scripts/dshui.mjs combine editable/ui editable/skin.dshskin.json next.dshpack` 重新组合。

### 导入、授权和使用

1. 在要提供页面的电脑上打开本机网关管理页，点「管理页面包」。选择 .dshui 或 .dshpack，核对来源、名称、版本和 `inspect` 输出的 SHA-256，确认导入。
2. 在「独立设备密钥」中找到目标手机，点「扩展授权」。在「新增授权」选择对应页面，核对 ID 后点「保存授权」。只开放给确实需要的设备。共享令牌不能代替独立设备授权。
3. 手机或 WebUI 连接这台电脑，进入「更多 → 自定义页面 → 刷新列表」，点「打开」。列表为空时核对主机、密钥、启用状态和授权版本。feed 没有数字时，检查发布插件和双方使用的 ID。
4. 一次授权覆盖全部页面及整套配套素材。不要放入私人图片或凭据。设备上打开页面不会自动换肤，用户可以单独预览、取消或手动应用。已经保存的皮肤由设备自行管理，停用或删除页面包后仍可使用。
5. 更新保留 ID 并递增版本。完全相同的文件无需重装。内容变化或回滚后要重新授权并重新打开页面，只换配套皮肤也一样。禁用状态在替换后保留。单台设备停止访问可撤销授权，所有设备暂停使用可禁用包。卸载会删除包及上一版。

## 手工开发皮肤

在解压后的 `dsh-remote-skin` 或源码的 `packages/plugin/skills/dsh-remote-skin` 目录运行。在第一步之后编辑 `bay/source.json`，给新作品换一个 ID 和名称。

```sh
node scripts/skin.cjs init bay
node scripts/skin.cjs pack bay/source.json bay.dshskin.json
node scripts/skin.cjs check bay.dshskin.json
node scripts/skin.cjs preview bay.dshskin.json bay.html
```

已有皮肤用 `node scripts/skin.cjs unpack old.dshskin.json bay` 代替第一条。保留原图与源稿。脚本按槽位名读取同目录的图片，如 `avatar.png`、`wallpaper.jpg`，嵌入后再计量包体。包中不能保留外链、脚本或本机路径。

- 基础手机格式选 v1。v2 增加横屏壁纸、平板插画、设置角标、空任务插画和装饰。HarmonyOS NEXT 6277、6278 选择 v1。
- v3 支持独立组件样式、双配色、聊天字号与间距、五个页面背景、四种角色表情、立绘动效和选中图标。将第一条命令换成 `node scripts/skin.cjs init bay v3`，即可用「晴港」双配色模板开始。旧客户端请继续制作相应版本的包。
- 颜色使用六位十六进制值。正文、辅助文字和强调色要分别在背景与面板上达到 4.5 的对比度，强调色上的文字也要达到 4.5。高透明度、深浅背景和裁切效果还需在实际页面检查。
- 图片槽位、像素上限和完整示例见[制肤规范](../packages/plugin/skills/dsh-remote-skin/SKILL.md)。若提示图片错误，核对实际编码、尺寸和文件名。超过 2 MiB 时优先缩小壁纸。

### 在手机上试做晴港

1. 打开「我的皮肤 → 从官方示例开始 → 晴港 · v3」。先用「看深色」或「看浅色」检查两套配色，在预览下拉框里切换表情。点「用副本新建」保留独立 ID，或「导出示例包」后用工具拆解。
2. 展开「组件、角色与排版」，选择浅色或深色，设置六个基础颜色，再逐个调整气泡、输入框、发送按钮、卡片与底栏。启用「跟随系统」后两套组件配色独立保存，排版和立绘共用。
3. 在图片列表选择「聊天背景」「执行表情」等位置再选图。添加选中图标时也要提供常态图标。手机会话标题展示当前表情，开启系统减少动态效果后立绘保持静止。
4. 保存后试着切换系统外观，检查聊天正文和发送按钮。再次修改用「编辑皮肤」。想保留旧格式时，仅调整已有格式支持的图片并另存备份。

### 应用、更新和迁移

在目标客户端「我的皮肤 → 导入皮肤」选择成品，核对预览后点「导入并应用」。检查会话列表、发送区、设置和横屏。更新时保持 id，递增 revision，核对新旧修订号后再替换。每套保留上一版，可以回滚。切换到内置皮肤即可停用，移除会删除备份。

手机和普通网页各自保存，切换主机不会自动复制皮肤。本机 DSH 回环控制台按当前配置保存。迁移设备、换站点或清除应用数据前先导出，再到新环境导入。详见[皮肤存储与使用](usage.md#在-dsh-里制作和导入)。
