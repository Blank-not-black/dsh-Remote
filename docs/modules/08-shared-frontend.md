# 共享前端能力模块

> 源码核对：2026-10-12，仓库 0.7.4；源码能力与历史验收分开说明。[文档首页](../README.md)。


> 状态：现行基础设施
>
> 源码范围：`public/i18n.js`、`theme.js`、`theme-vars.css`、`styles.css`、`md.js`、`sha256.js`、`motion.js`、`morphicons-init.js`、`transcribe-core.js`、本地 vendor 目录

## 1. 模块定位

这些文件提供跨手机、桌面、管理页和插件页共享的基础能力。它们不是某一个页面的业务模块，修改时要特别注意影响面和同步产物。

### 多主机迁移

`session-cache.js` 统一处理历史、列表、工作区和目标偏好作用域。配对身份已知时忽略无归属的 URL 旧缓存。`servers-v2` 保存前比较读取快照，遇到跨窗口修改提示重新加载。该检查不提供同时写入的原子事务。文件收件箱按主机与授权分配私钥和回执。全清会清除本地资料，服务端的登记和授权须单独撤销。

## 2. 代码结构

| 文件 | 功能 |
| --- | --- |
| `i18n.js`、各端 i18n | 翻译初始化、key 查找和占位符替换 |
| `theme.js`、`theme-vars.css` | 五套 Web 主题、状态色和主题持久化 |
| `styles.css`、desktop CSS | 公共组件、移动/桌面布局和状态样式 |
| `md.js` | 先转义再渲染的零依赖 Markdown/GFM 子集 |
| `md.js` 的 `createFilePreview`、`workflow.css` | Markdown 文件预览专用的离线图表与语法高亮 |
| `sha256.js` | 仓库已有纯 JS 增量 SHA-256（分块上传） |
| `motion.js` | GSAP 本地资源、timeline、列表重排和 reduced-motion |
| `morphicons-init.js` | 本地 Web Component 图标与静态 SVG 回退 |
| `transcribe-core.js` | Prompt 转写、SSE 解析和增量拼接 |
| `vendor/` | 本地 GSAP/Morphicons 静态资源与许可证 |

补充共享文件：history.js（窗口化历史与异步缓存）、network.js（网络偏好与独立 PollLoop）、link-check.js（快速链路检测）、genui.js/css（只读结构化组件）、plugin-center.js/css（插件页）、insights.js/css（会话洞察）。

## 3. 当前功能

- 中英切换和各页面独立命名空间翻译。
- default/dark/light/neutral/mono 五套 Web 主题，状态色独立于主题色。
- 安全 Markdown：HTML 转义、代码、列表、引用、链接和 GFM 表格。
- 文件上传 SHA-256 和 Prompt 转写的 SSE 增量处理。
- 页面/列表进入动效、位置重排、拖拽反馈和 reduced-motion 保护。
- 图标 Web Component 初始化失败时仍可使用静态 SVG。

## 4. 具体实现方式

`approval-records.js` 的 `createStore` 按历史缓存作用域保存 `dshApprovalRecordsV2`，浏览器短会话只用内存。旧版按 URL 建索引，无法可靠归属，停止读取，执行全部清理时一并删除。`session-management.js` 用 `reset()` 更换进行中操作表，旧确认框、核对读取和结束回调不得写入下一连接。见 `tests/approval-records-ui.test.js` 和 `tests/session-management.test.js`。

Markdown 必须先 `escape` 用户内容，再识别标记；链接协议只允许安全协议，不能直接把远端 Markdown 当 HTML 插入。APK 浏览器校验使用 crypto.subtle；分块上传沿用已有 SHA256 增量实现。不新增第三方 hash 库。

文件页和会话文件预览显式传入 `filePreview: true`。只有闭合的围栏块可增强，聊天复制和禁用富内容的场景不启用。Mermaid 仅解析支持的语法，用固定 SVG 元素和转义文本绘制，禁止注入样式、点击动作及初始化指令。每篇最多尝试 16 张图，每图最多 8192 个字符，流程图与状态图限制为 40 个节点、64 条边。代码按语言标识分词，单块最多 32768 个字符，整篇限制 120 块、131072 个字符和 12000 个着色片段。未支持语法或超限时保留源码。

动效使用仓库内本地 GSAP，不从 CDN 加载。所有动效都应允许 `prefers-reduced-motion` 跳过；布局变化优先 transform/位置重排，不能用持续动画掩盖状态问题。

主题只改变视觉变量，不改变组件位置、协议或交互。功能图标优先本地 Morphicons，必须保留可读的静态 SVG/文本回退。

### 产品图标

DSH Remote 只使用两套指定的应用图标。Android 以 `AndroidManifest.xml` 引用的 `@mipmap/ic_launcher` 和同套圆形、自适应资源为准。对外需要 PNG 时复用 [Android 启动图标](../../android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png)。鸿蒙以 [AppScope 矢量原件](../../harmonyos-next/AppScope/resources/base/media/remote_icon.svg) 为准。Web、PWA 和插件直接使用该 SVG 的副本，沿用 `public/icon.svg` 和 `public/plugin-icon.svg` 两个既有路径。更新时同步两份副本并运行 `npm run sync-plugin` 与 `tests/plugin-icon.test.js`。主题、皮肤头像、功能按钮和连接状态图形不作为产品标志，禁止用旧圆环、简化描线或主题换色版本替代。

缓存指纹与相同记录复用必须保持真实变化可见，不能把被原地修改的实时消息误判为无变化；实时插入按序号有序，不每次全量排序。网络循环按原连接上下文隔离并可中止旧长请求。所有能力仍由静态脚本加载，不引入构建工具。

## 5. 制作目的

- 统一多端视觉和安全行为。
- 在零新增依赖约束下复用基础能力。
- 把 XSS、动画性能、图标和翻译等横向风险集中测试。

## 6. 接口与数据契约

共享基础资源以浏览器全局、脚本加载顺序和约定 key 提供能力，不定义新的 DSH RPC。修改加载方式时，必须同时检查手机、桌面、管理页、插件页和 `sync-plugin` 文件清单。

## 7. 边界与禁止事项

- 不引入 CDN 脚本或新的运行时依赖。
- 不让主题色承担 success/warning/error 语义。
- 不用 Emoji 取代既有线性 SVG 图标系统。
- 不把 Markdown 渲染器改成任意 HTML 直通。
- 修改根 `public/` 后必须同步插件副本。

## 8. 测试与验收

- `tests/md.test.js`：Markdown 转义、链接、代码、表格和安全性。
- `tests/md-preview.test.js` 覆盖图表、代码内容保持、恶意标签、资源同步和超限回退。
- `tests/transcribe-core.test.js`：密钥掩码、SSE 分帧和增量顺序。
- `tests/network-regression.test.js`：图标、GSAP、动效和拖拽契约。
- `tests/plugin-icon.test.js`：插件图标边界。
- UI 改动需检查手机窄屏、桌面宽屏、空状态、长文本、弹窗和 reduced-motion。

## 9. 修改前检查清单

- 这是共享能力还是页面业务？是否应放在本模块？
- 是否存在第三方依赖/CDN 风险？
- 是否有 XSS、隐私、性能或无障碍影响？
- 手机、桌面、管理和插件页面是否都加载该资源？
- 是否更新静态测试和插件同步副本？

## 10. 未决事项

- 当前前端资源仍是零构建静态文件；如果未来进行模块化，需要先定义 browser module 加载与插件打包策略。
