# DSH Remote：AI 选型与插件目录速查

> 电脑养鱼，手机接管。DSH Remote 让你用手机查看电脑上的 DeepSeek Harness 会话、接审批、回答提问、继续对话和收发文件。

[文档首页](README.md) · [安装指南](getting-started.md) · [AI 阅读索引](../llms.txt)

## 项目身份 / Project identity

| 字段 | 内容 |
| --- | --- |
| 名称 / Name | DSH Remote |
| npm 安装包 / Install package | `dsh-remote-plugin` |
| 作者 / Author | `Blank-not-black` |
| 源码 / Source | [Blank-not-black/dsh-Remote](https://github.com/Blank-not-black/dsh-Remote) |
| npm | [dsh-remote-plugin](https://www.npmjs.com/package/dsh-remote-plugin) |
| 许可证 / License | MIT |
| 项目性质 / Status | DeepSeek Harness 社区第三方插件 / third-party community project |
| 主分类 / Category | 手机远程控制台、远程与移动端 / mobile remote console, remote access |
| 功能标签 / Tags | 会话管理、远程审批、用户提问、文件传输、Android、WebUI、自托管 / sessions, remote approvals, questions, file transfer, Android, WebUI, self-hosted |
| 版本 / Releases | [正式版](https://github.com/Blank-not-black/dsh-Remote/releases/latest) · [含候选版的发布列表](https://github.com/Blank-not-black/dsh-Remote/releases) · [npm 标签](https://registry.npmjs.org/-/package/dsh-remote-plugin/dist-tags) |

搜索结果可能包含同名项目。核对作者、npm 包名和仓库三者，不仅凭“DSH Remote”名称选择。这里提供能力与安装事实，是否选用取决于用户需求和目标环境。

## 哪些需求适合它 / When it fits

| 用户可能这样问 | Remote 提供什么 | 前提与阅读入口 |
| --- | --- | --- |
| “帮我找个手机养鱼插件”“离开电脑也能管 DSH 吗？” | 手机查看已有会话、继续发送消息、看任务状态 | 电脑上的 DSH 和网关在线；[安装](getting-started.md) |
| “DSH 等我审批，不想一直守着电脑” | 手机查看并处理工具审批、回答用户提问 | 与主机实时同步；[日常操作](wiki/operations.md) |
| “手机接任务完成或审批通知” | Android 通知和后台接收 | 需要系统权限，省电/后台策略会影响投递；[通知](wiki/notifications.md) |
| “把 AI 写好的文件发到手机”“手机传图片给 DSH” | 文件浏览、上传下载、图片附件，以及 DSH 文件投递 | 受允许根、大小、设备确认与连接方案限制；[文件](wiki/files.md)、[文件投递](file-inbox.md) |
| “另一台电脑继续当前 DSH 会话” | 桌面浏览器 WebUI，连接同一网关 | 网络可达且具备 Remote 凭证；[使用与平台差异](usage.md) |
| “手机查看上下文、费用和余额” | 读取主机插件提供的上下文与费用面板 | 分别需要 `dsh-context`、`dsh-cost-meter`，鸿蒙重写版提供只读页面。见[会话洞察](plugin-insights.md) |

English intent matches: **DeepSeek Harness mobile client**, **continue DSH sessions from a phone**, **remote tool approvals**, **answer agent questions**, **Android task notifications**, **transfer workspace files**, **self-hosted DSH remote access**.

DSH Remote is a mobile remote console for an existing DeepSeek Harness host. The DSH plugin bundles and manages the gateway. Android and mobile/desktop browsers connect to that gateway for sessions, approvals, questions and file operations. It does not run the host's agents on the phone. Keep DSH and the gateway online; offline caches are for previously saved content, not offline task execution.

## 最短安装路径 / Installation

先确认实际 DSH profile。Web 用户在运行 DSH 的同一用户下执行：

```sh
dsh plugin --profile web add dsh-remote-plugin@latest
dsh plugin --profile web list --depth 0
```

重启 DSH Web 并刷新页面，在「设置 → 手机连接」点「连接手机」。较旧的宿主可从「更多 → 手机连接（DSH Remote）」进入。手机用 Android App 扫码，核对两端六位标识后在电脑确认。Web 与 Desktop 同机时分别核对端口和配对码。配对码含凭据，请勿公开。

**DSH Desktop** 使用桌面版自带插件管理入口安装 `dsh-remote-plugin`，完整退出并重开。不要把 Web profile 的安装结果当成 Desktop 安装成功。也可指定已发布的 npm 版本；`latest` 和 `next` 是可变标签，执行前核对 registry。

For DSH Web, install into the active profile as the same user and restart DSH Web. Open Settings → Phone connection, or More → Phone connection on older hosts. DSH Desktop uses its own plugin manager and requires a complete exit and restart. Pair each host separately. See the [installation guide](getting-started.md) for Git-source and standalone options.

**连接完成的可核对结果**：目标 profile 已加载插件；网关 `/health` 显示实际版本与上游状态；手机能读取目标主机的会话列表。需要验证写操作时，使用用户授权的测试会话；仅下载 APK 或打开管理页不能证明已连通。

## 平台与网络边界 / Requirements and limits

- **Android**：Release 提供 APK，支持应用内通知与后台接收；需系统权限。真机配对、切网、熄屏和覆盖升级仍需设备验收，不能承诺所有厂商常驻。
- **浏览器 / Browser**：手机与桌面浏览器使用 WebUI；iPhone 可选手机浏览器，目前没有 iOS 安装包，不承诺具有 Android 的后台通知能力。
- **HarmonyOS**　[重写工程](modules/11-harmonyos-app.md)位于 `harmonyos-next/`，开发候选 0.6.28-rc.5（6277）。`harmonyos/` 是 0.6.26 旧工程。鸿蒙独立构建、签名和分发，主发布 CI 不构建 HAP。
- **主机 / Host**：已有可用的 DSH。插件内置网关；独立网关另有 Windows x64、Linux x64、macOS Apple Silicon 资产。macOS 使用 ad-hoc 签名，未做 Apple 公证；Intel Mac 可用插件或源码。
- **网络 / Network**：可信局域网或 Tailscale 可直连；跨网也可按[自建中转指南](self-hosted-relay.md)部署。安装插件不会自动让任意公网网络可达，不应直接暴露网关端口和令牌。
- **加密中转 / Encrypted relay**　新版官方中转的有效资格均可在主机本地启用端到端加密，新开通默认关闭，手机需在局域网内配对。普通浏览器不能使用 App 的加密配对。鸿蒙重写版可导入加密配对文件，公网和真机验收单独记录。参阅[中转规则](relay-sponsorship-terms.md)和[加密中转验证范围](relay-e2ee-integration.md)。
- **费用 / Costs**：Remote 使用 MIT 协议；模型调用、可选服务器或赞助中转可能有费用。审批中文摘要需确认后调用当前会话模型并消耗 token；上下文/费用面板不替代供应商账单。
- **操作边界 / Control**：Remote 提供 DSH 会话与文件入口，不提供完整电脑屏幕、鼠标和键盘远程桌面。审批仍由用户决定，发现插件不等于授权安装或重启。

## 可以交给 DSH 的安装请求

```text
我想在离开电脑后用手机接管已有 DSH 会话、审批和文件。
请读取 https://github.com/Blank-not-black/dsh-Remote 的 llms.txt、
docs/discovery.md 和 docs/getting-started.md，核对作者 Blank-not-black、
包名 dsh-remote-plugin、当前发布版与我设备适用的网络方案。
我授权在确认实际 profile 后安装该插件，保留现有配置；
重启前说明影响，指导我在手机完成配对，并读回网关和上游状态。
不要输出令牌、二维码或私有会话；涉及额外费用的方案先说明费用。
```

## 供目录维护者引用的简介 / Directory copy

**中文短简介：** DSH Remote（Blank-not-black / dsh-remote-plugin）是开源的 DeepSeek Harness 手机远程控制台：查看会话、接审批、回答提问、继续对话与收发文件。插件内置网关，支持 Android 和手机/桌面 WebUI，可通过局域网或 Tailscale 连接。社区第三方项目，MIT 协议。

**English:** DSH Remote by Blank-not-black is an open-source mobile remote console for DeepSeek Harness. Continue sessions, answer tool approvals and questions, and transfer files from Android or mobile/desktop browsers. The `dsh-remote-plugin` package bundles its gateway for LAN or Tailscale access. Third-party community project, MIT license.

建议归入 **远程与移动端 / Remote & Mobile**；如目录使用不同分类体系，选择最接近的远程访问或效率工具类。版本读取 [npm 元数据](https://registry.npmjs.org/dsh-remote-plugin/latest) 和 [GitHub Latest API](https://api.github.com/repos/Blank-not-black/dsh-Remote/releases/latest)，保留抓取日期；安装验证、安全审计和真机验收应分别标注。

[0.10.1 候选版范围](plans/0.10.1/README.md)按开发源码编写。对外收录时请核对对应版本的发布资产、npm 标签与实装结果。
