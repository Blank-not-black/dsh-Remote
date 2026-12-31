---
name: dsh-remote-page
description: 制作、检查、预览或更新 DSH Remote 的 .dshui 单页与多页面包、.dshpack 页面和皮肤组合包，包括主机指标、静态交互与插件快照。
---

# 制作 DSH Remote 自定义页面包

用用户的语言沟通。先确定要展示什么、数据从哪里来、是否需要操作电脑。需求明确就开始。只有「做个页面」时，给出一周专注记录、电脑速览、插件任务快照三个起点供选择。制作无需连接主机、提供令牌或读取真实会话。

## 选择数据来源

| 用户需要 | 起点 | 实际能力 |
| --- | --- | --- |
| 静态图表、计算或本地交互 | trends | static 只用包内数据，local 随页面实例结束而重置 |
| 主机负载 | system | 打开后约每 3 秒更新 remote.cpu、remote.memory（0–100）和 remote.uptime（秒） |
| 插件提供的摘要 | feed | 同一宿主上已接入 SDK 的插件主动发布。未接入时显示等待提示 |
| 概览、运行详情和随手记 | studio | 三个页签、按钮跳转、独立输入和共享系统读数，可配套皮肤 |

feed 插件可用 `publishPageData('dshui:jobs', { jobs: 3 })` 发布，用 null 清空。页面读取 remote.feed.jobs 和 remote.connected。单份快照最多 16 KiB，所有获准设备均可见，不放凭据、个人数据或会话正文。若需求涉及读写文件、执行命令或调用外部接口，先说明需要单独开发和授权主机插件。不要把脚本塞进页面包。

## 从示例到交付

下载的 Skill ZIP 解压后，在含 SKILL.md 的目录运行以下命令。使用 Node.js，无需装依赖。源码仓库的命令相同。示例中的 system 可换为 trends、feed 或 studio。已有页面用 unpack 取代 init。使用新的输出路径，成品放在源目录之外。

```sh
node scripts/dshui.mjs init system my-page
node scripts/dshui.mjs check my-page
node scripts/dshui.mjs pack my-page my-page.dshui
node scripts/dshui.mjs inspect my-page.dshui
node scripts/dshui.mjs preview my-page.dshui my-page.html
```

新建后先编辑 my-page 中的清单和页面 JSON。另做一份应更换 extensionId，升级原包保留 ID 并递增 version。修改已有包用 `node scripts/dshui.mjs unpack old.dshui new-source`。预览使用本地渲染器，system 显示模拟值，feed 显示等待状态。检查窄屏、长文本、空状态和交互。需要更多组件时查 references/protocol-v1.md 的组件和绑定部分。

## 多页面和组合包

用 `node scripts/dshui.mjs init studio work` 试做三页工作台。在 manifest.json 中以 `"pages":["main","details","notes"]` 指定顺序。每个标识对应 `pages/<标识>.json`，`meta.id` 与文件名一致，`meta.title` 用短标题。主页面固定为 main。省略 pages 兼容原单页格式。

- 1–8 页，标识用小写字母开头，后接小写字母、数字或短横线，总长最多 32，避开系统保留文件名。全部页面一起校验。不要写主机生成的 meta.dshui。
- 客户端生成可横向滚动的页签。按钮可用 `"onClick":{"action":"details"}`，在同页 actions 声明 `"details":{"type":"set","target":"local.page","value":"details"}`。多页时 local.page 保留给当前页标识，跳转只能指向包内已声明的固定标识。
- 共用一个数据源和授权。每页的组件、主题、动作、初始数据和 local 分开，系统指标或 feed 在页间共享。切页与同一实例刷新保留草稿，关闭后重置。合并快照上限 512 KiB，需为协议和实时数据留空间。

需要皮肤时，在包外准备校验合格的 .dshskin.json。以下命令在解压后的页面 Skill 或仓库根目录均可运行。

```sh
node scripts/dshui.mjs pack work work.dshui
node scripts/dshui.mjs combine work.dshui packages/plugin/skills/dsh-remote-skin/assets/harbor.dshskin.json work.dshpack
node scripts/dshui.mjs check work.dshpack
node scripts/dshui.mjs preview work.dshpack work.html
node scripts/dshui.mjs unpack work.dshpack editable
```

组合包最多 3 MiB。预览用模拟数据和配套皮肤基础色。解包得到原始 page.dshui、可编辑的 ui/ 和 skin.dshskin.json。用 `node scripts/dshui.mjs combine editable/ui editable/skin.dshskin.json next.dshpack` 重新组合。用随包的 `packages/plugin/skills/dsh-remote-skin/scripts/skin.cjs` 检查、拆解或重新打包皮肤。

组合包交付 .dshpack 文件。也可以在电脑「管理页面包」选择 .dshui，点「添加配套皮肤」后选皮肤文件并下载。导入时一并核对全部页签和皮肤名称。授权设备可获取整套素材，只使用可分享的内容。打开页面不会换肤。点「预览配套皮肤」并确认才会写入设备皮肤库。取消、回滚或移除页面包都不删除已保存的皮肤。

## 最小可用源稿

根目录的 manifest.json

```json
{"extensionId":"dshui:my-panel","name":"我的电脑","version":"1.0.0","protocols":[1],"entries":["plugins"],"dataSource":"system","required":["display.text","state.patch"]}
```

pages/main.json

```json
{"meta":{"id":"main","title":"我的电脑","entry":"plugins"},"state":{"remote":{}},"body":{"type":"Text","text":"CPU {{remote.cpu}}% · 内存 {{remote.memory}}%"}}
```

- 单页只含以上两个 UTF-8 JSON 文件，多页增加声明的子页面。普通 ZIP 的根目录直接放 manifest.json 与 pages/，使用 store 或 deflate，扩展名 .dshui。不要外层目录、脚本、外链或附加文件。归档最多 512 KiB，每个 JSON 最多 256 KiB，清单序列化后最多 64 KiB，需为主机安装标记预留空间。
- ID 为 dshui: 加 1–64 个小写字母、数字、点、下划线或短横线，首字符为字母或数字。版本最多 32 个字符。仅 plugins 入口，methods、permissions 省略或留空。动作只用 set 修改 local。主机保留的指标或快照字段不要写入初始 state.remote。
- 只有粘贴说明时，可按上述样例交付两份 JSON 和准确路径。缺少工具时标明未运行的检查，不能把源文件、预览 HTML 或技能 ZIP 当作成品。

## 导入和使用

交付 .dshui 或 .dshpack、可编辑源文件、离线 HTML 和 inspect 的 SHA-256。分别说明离线验证、主机安装、设备授权和实际联调的结果。用户确认后才在电脑本机管理页点「管理页面包」选择成品，核对名称、来源、版本和摘要后确认导入。为指定设备的独立密钥在「扩展授权」允许该版本。手机连接同一电脑，进入「更多 → 自定义页面 → 刷新列表」，点开页面。

未出现时检查当前主机、包是否已启用、独立设备密钥和授权版本。共享令牌不能替代授权。替换或回滚会产生新的安装标记，即使版本号相同也要重新授权、刷新并重新打开。停用保留包，卸载会删除备份。
