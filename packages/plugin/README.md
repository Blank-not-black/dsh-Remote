# dsh-remote-plugin

**电脑养鱼，手机接管。** DSH Remote 是 DeepSeek Harness 的手机远程控制台：电脑上的智能体继续工作，你用手机查看会话、接审批、回答提问、继续对话和收发文件。

社区第三方项目，作者 **Blank-not-black**，MIT 协议。安装包 **`dsh-remote-plugin`** 对应源码 **[Blank-not-black/dsh-Remote](https://github.com/Blank-not-black/dsh-Remote)**；插件内置网关，常规安装无需另外下载网关或在手机运行 DSH。主机与网关需保持在线。

**中文** · [English](README.en.md)

## 适合什么时候用

- 电脑上运行 DSH，人暂时离开电脑，想在手机看进度、处理工具审批与用户提问。
- 想从手机继续已有会话、上传图片或把工作区文件带走；文件能力受授权目录与连接方案限制。
- 想让 DSH 帮你找“手机养鱼 / 手机远程 / remote approvals”插件：先读 [AI 选型速查](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/discovery.md) 和 [llms.txt](https://github.com/Blank-not-black/dsh-Remote/blob/main/llms.txt)，核对包名、平台与网络要求。

点开手机会话中的电脑操作悬浮球，可查看应用、确认授权、按需截取已授权窗口。兼容的 Desktop 支持通过局域网和内置公网中转手动开启实时预览，默认关闭。

直连可用局域网或 Tailscale。可选的[新版云中转](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/relay-sponsorship-terms.md)按设备树分配，每份资格可同时开启 3 台电脑，流量只统计用量。Android 支持在局域网内完成加密配对，鸿蒙重写版可导入配对文件，普通浏览器不支持 App 加密配对。

[操作与排障知识库](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/wiki/README.md)按任务、症状和错误码导航；用户 AI 可从仓库根 llms.txt 开始。包内离线副本位于 `skills/dsh-remote-doctor/references/wiki/`，内置 Doctor 按需读取并引用 KB 编号。

## 安装与连接

```sh
dsh plugin --profile web add dsh-remote-plugin@latest
dsh plugin --profile web list --depth 0
```

示例使用 `web` profile，自定义配置请换成实际名称。安装后完整重启 DSH Web，刷新页面。Desktop 请从自己的插件管理入口安装，完整退出再重开。两者同机运行时，网关端口、授权和设备树各自独立，请在需要使用的宿主中分别配对。

在电脑「设置 → 手机连接」点「连接手机」。旧版宿主从「更多 → 手机连接（DSH Remote）」或左下角按钮进入。首次打开 Android App 时，在同一局域网点「扫码连接电脑」，扫描配对码并在电脑核对六位标识、确认角色。下载码只用于安装。配对后检查手机能否读取目标电脑的会话列表。升级时先更新电脑插件，再覆盖安装 App。

## 当前能力与限制

- 快速状态、完整管理控制台、Doctor、自启/自愈与明确停止意图。
- Bearer token、可选独立设备密钥、短时 WS ticket。
- mux/host 下行、独立长轮询、弱网设置与历史缓存。
- 文件多根、分块续传、校验、预览/下载与图片附件。
- 当前主机插件管理与可选上下文/费用洞察。
- 手机上从「会话、文件、设备、更多」进入各项功能。Web 和 Android 有 14 套内置皮肤，默认蓝色大肥鱼。
- 手机扫码后在电脑确认。首台控制设备默认可管理个人设备，支持按电脑切换会话和查看跨机概览。
- 按需生成审批中文摘要，经确认调用当前会话模型并消耗 token。支持批量更新主机插件，Android 可配对加密中转。
- Android APK 在已有构建产物时随包分发，通知与后台需设备权限。
- Windows Desktop 控制是实验能力，需可信实例证据；管理页可选网关登录自启，默认关闭，不注册系统服务。
- 鸿蒙重写版独立构建和签名。主发布 CI 不构建 HAP，功能与验收范围见[鸿蒙模块](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/modules/11-harmonyos-app.md)。
- Android ASR 桥和空功能测试页入口已移除；通知测试位于高级通知选项。
- macOS 可通过插件使用同一网关源码；主发布 CI 已配置 Apple Silicon 独立网关构建、ad-hoc 签名和启动冒烟，未做 Apple 公证。

## 配置与排查

未指定外部网关时，插件依次读取 `DSH_REMOTE_GATEWAY_PORT`、当前网关配置目录的 `gateway-port`、默认端口。主配置默认 8787，第二个宿主通常为 8788。按页面显示的实际端口在电脑检查 `/health`，例如 `http://127.0.0.1:8787/health`。监听地址依次取 `DSH_REMOTE_GATEWAY_HOST`、`HOST`、`gateway-host` 文件、`0.0.0.0`。

每个网关有自己的配置目录，主配置默认在 `~/.dsh-remote/`。`DSH_REMOTE_AUTOSTART=0` 禁用自动管理。文件授权、工作区及 Windows 默认根的范围见配置参考。

本机拒绝连接时先检查实际 profile、重启状态与端口归属。上游降级时检查 DSH，手机不可达时核对网络和防火墙。遇到 401 先区分哪个服务拒绝访问，再核对当前设备权限。插件内嵌管理页使用 DSH 登录，独立管理页使用 Remote 主令牌。

配对二维码包含凭证，不公开；跨网络优先 Tailscale。主令牌、设备令牌与 DSH 上游 Cookie 不混用。

## 文档

- [完整文档](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/README.md)
- [安装与连接](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/getting-started.md)
- [AI 选型与目录收录](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/discovery.md)
- [正式版下载与发布记录](https://github.com/Blank-not-black/dsh-Remote/releases/latest)
- [首次配对和我的设备](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/onboarding-guided-practice.md)
- [配置](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/configuration.md)
- [故障排查](https://github.com/Blank-not-black/dsh-Remote/blob/main/docs/troubleshooting.md)
- [主项目与下载](https://github.com/Blank-not-black/dsh-Remote)
- [GitHub Releases](https://github.com/Blank-not-black/dsh-Remote/releases)

最新版本和下载见 [Latest](https://github.com/Blank-not-black/dsh-Remote/releases/latest)。npm 标签、已安装版本和设备权限请在目标环境核对。

## License

MIT
