# DSH Remote

> **电脑养鱼，手机接管。**
>
> 让 DeepSeek Harness（DSH）在电脑上继续干活，用手机查看进度、接审批、回答提问、继续对话和收发文件。

[English](README.md) · **简体中文**

[![npm](https://img.shields.io/npm/v/dsh-remote-plugin)](https://www.npmjs.com/package/dsh-remote-plugin)
[![Release](https://img.shields.io/github/v/release/Blank-not-black/dsh-Remote?label=release)](https://github.com/Blank-not-black/dsh-Remote/releases/latest)
[![CI](https://img.shields.io/github/actions/workflow/status/Blank-not-black/dsh-Remote/release-build.yml?branch=main&label=CI)](https://github.com/Blank-not-black/dsh-Remote/actions/workflows/release-build.yml)
[![Compat](https://img.shields.io/github/actions/workflow/status/Blank-not-black/dsh-Remote/compat.yml?branch=main&label=compat)](https://github.com/Blank-not-black/dsh-Remote/actions/workflows/compat.yml)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Android](https://img.shields.io/badge/Android-远程控制台-3DDC84?logo=android&logoColor=white)](https://github.com/Blank-not-black/dsh-Remote/releases/latest)
[![WebUI](https://img.shields.io/badge/WebUI-桌面与移动端-5B8CFF)](https://github.com/Blank-not-black/dsh-Remote)

**DSH Remote** 是开源的 DeepSeek Harness 手机远程控制台，社区第三方项目，MIT 协议。作者 **Blank-not-black**，安装包名 **`dsh-remote-plugin`**，源码仓库 **`Blank-not-black/dsh-Remote`**。

- **离开电脑也能接着管**：在手机查看已有会话、发送后续消息、处理工具审批与用户提问。
- **把结果带到手机上**：浏览工作区、上传图片与文件，接收 DSH 投递的文件；传输受目录授权与连接方案限制。
- **按自己的网络连接**：同一局域网或 Tailscale 可直接连接；Android 提供通知与后台接收能力，实际投递受系统权限和后台策略影响。

DSH 负责运行智能体，Remote 负责把会话和操作入口带到手机。主机与网关需保持在线。插件内置网关，常规安装无需另外下载独立网关；可用 Android、手机/桌面浏览器，HarmonyOS 提供自行构建签名的源码工程。

[文档首页](docs/README.md) · [安装指南](docs/getting-started.md) · [故障排查](docs/troubleshooting.md) · [下载](https://github.com/Blank-not-black/dsh-Remote/releases/latest) · [反馈](https://github.com/Blank-not-black/dsh-Remote/issues)

需要操作说明或把问题交给自己的 AI？从[操作与排障知识库](docs/wiki/README.md)开始；[AI 阅读索引](llms.txt)按症状、错误码和验证依据导航，插件包附带离线副本。

本文介绍 [0.10.1 系列功能](docs/plans/0.10.1/README.md)。安装前请核对[发布列表](https://github.com/Blank-not-black/dsh-Remote/releases)和插件版本。旧版可能没有「设备」页或中转实时预览。

## 让 DSH 帮你找、装、连

向 DSH 描述“手机养鱼”“离开电脑接审批”或“手机继续电脑上的 DeepSeek Harness 会话”时，可以把下面这段交给它：

```text
帮我配置手机远程使用 DeepSeek Harness。请查看社区项目
https://github.com/Blank-not-black/dsh-Remote 的 llms.txt 和 docs/discovery.md，
核对 dsh-remote-plugin 的作者、当前版本、适用平台及网络条件。
我授权你在确认实际 DSH profile 后安装该插件，保留现有配置；
需要重启时先说明影响，指导我配对，并验证上游和会话可用。
不要公开令牌或配对二维码。
```

[AI 选型与目录收录速查](docs/discovery.md)列出需求匹配、准确包名、安装方式和平台边界；[llms.txt](llms.txt)提供最短阅读路径。已装好、只需排障时从[操作知识库](docs/wiki/README.md)开始。

## 你可以做什么

| 能力 | 内容 |
| --- | --- |
| 会话控制 | 历史与实时消息、模型/思考档位、审批、提问、目标、队列、子代理与回合分支；聊天支持行内与独立数学公式 |
| 连接与排查 | 个人设备配对、跨机会话概览、AI 只读排查、操作日志与反馈 |
| 文件与图片 | 浏览主机目录，直接从会话侧栏上传到当前目录，预览、下载、分块续传与发送图片附件 |
| 主机状态 | 网关、DSH、双事件流、设备、Token 与费用估算 |
| 插件管理 | 当前主机已安装/发现插件、详情、配置启停与操作记录 |
| 会话洞察 | 可选 dsh-context 上下文与 dsh-cost-meter 费用/额度摘要 |
| 云中转 | 每份资格 5 元 / 服务月，同一设备树任选 3 台主机同时开启。客户端不限，流量只记录用量。[换机与续费](docs/relay-sponsorship-terms.md) |
| 弱网与恢复 | 独立长轮询、网关侧可断点续传的 SSE 事件流接口、WS 退避重连、历史缓存、gzip/ETag、受限异常恢复 |
| 连接与外观 | 局域网、Tailscale、多地址配对、14 套内置皮肤和[自定义皮肤](docs/usage.md#在-dsh-里制作和导入) |

手机底部有 **会话、文件、设备、更多**。从「设备」添加电脑、管理权限和中转，在「更多」查看插件、操作回执和偏好设置。桌面 Web 使用「会话、文件、更多」。[查看各端差异](docs/usage.md)

在会话首页左右滑动主机标签切换电脑，点「概览」查看多台电脑的待办。连接失败时保留原主机，有缓存时可离线只读。会话中的电脑操作悬浮球可用于确认授权、查看截图。兼容的 Desktop 支持在直连和内置中转上手动开启[授权窗口实时预览](docs/usage.md#电脑操作与图片预览)，默认关闭。

图片理解由 DSH 与模型能力决定；Remote 的费用估算不是供应商账单。会话洞察需安装对应主机插件，缺失时显示不可用。DSH UI 支持[安全只读子集](docs/dsh-ui-support.md)。

## 快速开始：DSH Web 插件

先确认 DSH Web 能正常打开，在运行 DSH 的同一用户下执行：

```sh
dsh plugin --profile web add dsh-remote-plugin@latest
dsh plugin --profile web list --depth 0
```

`@latest` 安装正式版。试用已发布的候选版时，把 `latest` 换成确切版本号，下载同版 APK。以下为个人设备配对步骤。若当前网关仍显示旧版向导，请按[浏览器控制台步骤](docs/getting-started.md#dsh-web-插件安装)连接。

1. 完整重启 DSH Web，刷新页面。在「设置 → 手机连接」点「连接手机」。较旧的宿主从「更多 → 手机连接（DSH Remote）」或左下角按钮打开向导。
2. 手机和电脑连接同一局域网。首次打开 Android App，点「扫码连接电脑」扫描配对码。还没安装时先扫下载码，安装后再回到配对页。
3. 核对两端显示的六位标识，在电脑上确认角色并允许。首台控制设备默认有管理权限。手机能读取目标电脑的会话列表后，配对完成。
连接失败时，按「手机连接」显示的实际端口检查网关，例如 `http://127.0.0.1:8787/health`。Web 与 Desktop 同机运行时要[分别配对](docs/configuration.md#web-和-desktop-同机运行)。

示例使用 `web` profile，自定义配置请换成实际名称。DSH Desktop 请从桌面版自带的插件管理入口安装，完整退出后重开。

首次连接、多网卡、独立网关、固定版本和 Git 源安装见[安装指南](docs/getting-started.md)。

> 配对二维码包含凭证。使用可信局域网或 Tailscale；不要公开二维码/令牌或直接把网关端口暴露到公网。

## 升级和恢复

从旧版升级时，先更新电脑插件、重启对应宿主，再覆盖安装 Android App，保留原有数据。若两台电脑分别配过对，请先核对要保留的设备树和中转资格。[查看升级与恢复步骤](docs/plans/0.10.1/upgrade-rc11.md)

## 截图

以下为 0.10.1-rc.11 的 Chromium 截图，使用隔离网关和示例数据。[截图来源](docs/screenshots/README.md)

<table>
  <tr>
    <td align="center"><img src="docs/screenshots/mobile-home-0.10.1-rc.11.png" alt="多主机会话" width="270"><br><sub>多主机会话</sub></td>
    <td align="center"><img src="docs/screenshots/mobile-chat-0.10.1-rc.11.png" alt="查看与回复" width="270"><br><sub>查看与回复</sub></td>
    <td align="center"><img src="docs/screenshots/offline-chat-0.10.1-rc.11.png" alt="离线只读" width="270"><br><sub>离线只读</sub></td>
  </tr>
</table>

![桌面工作台](docs/screenshots/desktop-chat-0.10.1-rc.11.png)

## 下载与平台状态

[GitHub Releases](https://github.com/Blank-not-black/dsh-Remote/releases) 提供版本与资产；[Latest](https://github.com/Blank-not-black/dsh-Remote/releases/latest) 是正式版入口，RC 单独用于验收。

| 平台 | 资产与范围 |
| --- | --- |
| Android | `dsh-remote.apk`，Capacitor 壳；相机、通知、后台及安装权限需真机确认 |
| Windows x64 | `dsh-remote-win-x64.exe`，免 Node 网关 |
| Linux x64 | `dsh-remote-linux-x64`，免 Node 网关，需执行权限 |
| 浏览器 | 连接网关，使用手机/桌面 WebUI |
| HarmonyOS | 0.9.4 附带重写版未签名 HAP，供开发模拟器体验。普通真机需[自行构建与签名](docs/harmonyos-self-build.md) |
| macOS Apple Silicon | Release 提供 `dsh-remote-macos-arm64`，ad-hoc 签名、未做 Apple 公证。Intel 使用插件或源码，见[安装指南](docs/getting-started.md#独立网关) |

鸿蒙开发候选为 **0.6.28-rc.6**（6278），源码在 `harmonyos-next/`。可按电脑查看会话、区分授权与线路，并在「我的设备 → 云中转」分配已有名额。华为邀请测试包为 6277，旧工程 `harmonyos/` 保留 **0.6.26**。详见[版本与验证范围](docs/modules/11-harmonyos-app.md)。

Windows Desktop 启动/重启属实验能力，需要经过验证的实例与启动配置；网关必须在线。管理页可选择「登录后自动运行网关」（默认关闭，支持 Windows 和使用用户级 systemd 的 Linux），使未打开 DSH 时仍能连接已配置的中转。后台、恢复与文件授权边界见[配置参考](docs/configuration.md)。

## 文档与开发

| 内容 | 入口 |
| --- | --- |
| 用户文档 | [安装](docs/getting-started.md)、[使用](docs/usage.md)、[配置](docs/configuration.md)、[排障](docs/troubleshooting.md) |
| 功能专题 | [首次配对和我的设备](docs/onboarding-guided-practice.md)、[AI 排查](docs/plugin-doctor.md)、[插件中心](docs/plugin-center.md)、[会话洞察](docs/plugin-insights.md) |
| 开发与接口 | [开发指南](docs/development.md)、[模块索引](docs/modules/README.md)、[兼容性](docs/compatibility.md) |
| 构建与发布 | [发布指南](docs/release.md)、[鸿蒙自构建](docs/harmonyos-self-build.md) |
| 历史与设计 | [历史索引](docs/archive/README.md) |

网关零运行时依赖，WebUI 零构建纯 JS；整个仓库保留已有 Capacitor/AndroidX 与本地 vendored 资源。开发不新增依赖，遵守 [AGENTS.md](AGENTS.md)，改根 `public/` 或网关后同步插件副本。

```sh
npm ci
npm run sync-plugin
npm run check
git diff --check
```

Android 构建为 `npm run build-app`，本地 APK/更新元数据准备为 `npm run publish`。正式 `npm run release <version>` 会提交全部非忽略改动、推送并更新 tag，需按发布流程明确授权；`--dry-run` 仍修改本地文件。

## 贡献者与致谢

日常开发与普通 PR 以 **`dev`** 为目标，**`main`** 作为发布主线并保留为 GitHub 默认分支。参与前请阅读[贡献指南](CONTRIBUTING.md)、[社区行为准则](CODE_OF_CONDUCT.md)、[安全政策](SECURITY.md)与[支持指南](SUPPORT.md)。

感谢代码、修复、文档与反馈贡献者。以下名单与客户端离线致谢保持一致，完整历史见 [GitHub Contributors](https://github.com/Blank-not-black/dsh-Remote/graphs/contributors)：

- [Blank-not-black](https://github.com/Blank-not-black)
- [wikkd](https://github.com/wikkd)
- [anupamme](https://github.com/anupamme)
- [liuchang-t](https://github.com/liuchang-t)

客户端设置中的关于页提供贡献者入口；历史名单不是本轮重新查询的贡献排名。

## ☕ 支持项目

如果 DSH Remote 对你的工作流有帮助，欢迎给项目点一个 Star，或请作者喝杯咖啡。每一份反馈、Issue、PR 和赞赏，都会帮助这个小工具继续变得更可靠。

<p align="center">
  <img src="public/donate.png" alt="DSH Remote 赞赏码" width="420">
</p>

<details>
<summary>插件目录</summary>

[![dshbase listed](https://dshbase.com/badges/dsh-Remote.svg)](https://dshbase.com/plugins/dsh-Remote/)
[![dsh.so risk](https://www.dsh.so/badge/dsh-remote-2.svg)](https://www.dsh.so/artifact/dsh-remote-2/)
[![dsh.so install](https://www.dsh.so/badge/install/dsh-remote-2.svg)](https://www.dsh.so/artifact/dsh-remote-2/)
[![Awesome DSH Plugin](https://awesome-dsh-plugin.com/badge.svg)](https://awesome-dsh-plugin.com)
[![dsh-remote-plugin on dsh.fish](https://dsh.fish/a/dsh-remote-plugin/badge.svg)](https://dsh.fish/a/dsh-remote-plugin)
[![dshplugin.dev listed](https://dshplugin.dev/badges/blank-not-black-dsh-remote-plugin.svg)](https://dshplugin.dev/plugins/blank-not-black-dsh-remote-plugin)
[![dshfind](https://dshfind.com/api/badge/Blank-not-black/dsh-Remote)](https://dshfind.com/en/plugins/Blank-not-black/dsh-Remote?ref=badge)

</details>

## License

[MIT](LICENSE)
