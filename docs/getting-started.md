# 安装与首次连接

[文档首页](README.md) · [故障排查](troubleshooting.md)

项目身份：**DSH Remote / Blank-not-black / `dsh-remote-plugin`**。先选型或让 DSH 帮你配置时，阅读 [AI 选型速查](discovery.md)。安装前确认目标是 Web 还是 Desktop、主机是否在线、手机采用哪种网络连接。

## 选择安装方式

| 场景 | 方式 |
| --- | --- |
| 已使用 DSH Web | 安装 `dsh-remote-plugin`，由插件管理内置网关 |
| 使用 DSH Desktop | 从桌面版自带插件管理入口安装 Remote，再完整退出并重开 Desktop |
| 需要单独管理网关 | 下载 Windows/Linux/macOS（Apple Silicon）单文件网关，或从仓库运行 `node gateway.js --supervise` |
| 手机访问 | Android APK 或手机浏览器连接网关；HarmonyOS 需自行构建、签名 |
| 另一台电脑访问 | 浏览器打开网关地址，进入桌面 WebUI |

网关运行在 DSH 主机或能访问 DSH 上游的机器上。Android/HarmonyOS 客户端本身不启动主机上的 DSH。主机和网关需保持在线。

## 用设置页连接手机

以下步骤适用于支持个人配对的 0.10.1 系列。首次安装请先在目标宿主[安装插件](#dsh-web-插件安装)。从 0.9.5 等旧版升级时，先更新电脑插件并重启对应宿主，再覆盖安装 Android App，保留原数据。多台电脑各自配过对时，按[升级与恢复](plans/0.10.1/upgrade-rc11.md)确认要保留的设备树。

1. 手机与电脑连到同一局域网。在电脑打开「设置 → 手机连接」，点「连接手机」。如果网关已停止，会自动启动。
2. 已有 DSH Remote 时，打开 App 点「扫码连接电脑」，扫描电脑上的配对码。尚未安装时，先点电脑上的「还没安装 App」，用系统相机扫描下载码，安装后点「已安装，去配对」。
3. 核对两端显示的六位标识和手机名称，在电脑上确认角色并允许。首台控制设备默认可管理设备，云同步默认关闭。手机能读取目标电脑的会话列表即完成配对，空列表也可以。

配对码含访问凭据，请勿分享。要排除某个网卡或查看网关状态，见[手机连接与中转管理](remote-entry.md)。

## DSH Web 插件安装

先确认当前 DSH Web 能正常打开，在运行 DSH 的同一用户下执行：

```sh
dsh plugin --profile web add dsh-remote-plugin@latest
dsh plugin --profile web list --depth 0
```

`web` 是示例 profile，自定义 profile 请使用实际名称。Desktop 请在自己的插件管理入口安装，完整退出再重开。Web 和 Desktop 可以同机运行，分别保存授权、设备树和中转配置。要使用两端，请分别打开「手机连接」扫码，核对各自端口。主配置默认 8787，另一端通常为 8788，详见[同机运行](configuration.md#web-和-desktop-同机运行)。

安装后请完整重启 DSH Web。若已有「设置 → 手机连接」入口，按上文操作。以下流程适用于提供浏览器控制台的版本。

1. 手动运行时停止旧进程后重新运行，已有 systemd 用户服务时可使用 `systemctl --user restart dsh-web`。
2. 浏览器 Ctrl+F5 强刷，从 DSH 左侧导航「更多 → 手机连接（DSH Remote）」打开浏览器控制台。首次加载有一次入口位置提示，可点击「开始连接」或「稍后」；关闭后不重复提示。缺少「更多」扩展点的旧宿主仍提供左下角「手机连接」按钮。
3. 在控制台「设备与访问」的「连接你的第一台手机」中确认网关状态，必要时点击启动；按页面显示的端口操作。以下以 8787 为例。
4. 首次安装 Android App：在向导中选择手机能访问的电脑地址，点击「用手机扫码下载」，用手机相机扫描下载码。安装包来自当前主机；也可点击「下载到当前设备」，下载后传到手机。界面会先检查安装包是否存在，并显示版本和大小；缺失或请求失败时可重试，或使用备用发行页。
5. 手机下载完成后打开 APK，按系统提示允许此次来源的安装。打开 DSH Remote，在「更多 → 主机与连接 → 扫码连接」点击「实时扫码」，扫描电脑向导中主动显示的连接二维码。下载码与连接码用途不同。
6. 若已开启独立设备密钥，使用「添加设备并配对」创建该手机的专用二维码。已有客户端也可跳过下载，手动填主机地址与令牌。手机使用 `http://电脑局域网IP:8787` 或互通的 Tailscale 地址；手机的 `127.0.0.1`/`localhost` 指向手机自己。

下载进度与文件保存由浏览器管理，点击下载不会被标记为连接成功。向导仅在检测到 App 或浏览器客户端在线时确认连接，管理页自身在线不计入。网关尚未启动时仍可从插件下载 APK，但手机扫码下载与配对需先启动网关并有可访问地址。需要进一步核验时，可在主机访问 `http://127.0.0.1:8787/health`，再到管理控制台查看上游和实时通道诊断。

多网卡主机可在管理页勾选要写入二维码的地址。多个 `server` 参数会导入多个连接地址，令牌绑定各地址。使用独立设备密钥时，为设备生成其专用二维码。

固定版本使用 `dsh-remote-plugin@<已发布版本>`。可用 `npm view dsh-remote-plugin dist-tags --json` 查询 `latest` 和 `next`。请从[发布列表](https://github.com/Blank-not-black/dsh-Remote/releases)取得配套 APK。开发分支的版本号可能领先于 npm 和 GitHub。

Git 源安装请优先选择已完成同步的独立插件仓库。主仓库子目录安装用于核对该提交中保留的文件。

```sh
dsh plugin --profile web add "github:Blank-not-black/dsh-remote-plugin#main"
```

需要从主仓库指定提交安装时，插件路径写作 `github:Blank-not-black/dsh-Remote#<提交号>&path:/packages/plugin`。其中 `packages/plugin/public/app.js` 与 `index.html` 是历史副本，前端可能落后于根 `public/`。需要配套发布资源时优先使用同版 npm 包，或核对[独立插件仓库](https://github.com/Blank-not-black/dsh-remote-plugin)的同步结果。

## 管理设备和会话

在手机「设备」里添加电脑、核对权限和更改连接方式。在会话页点电脑名切换，或打开「概览」查看多台电脑的待处理事项。

详细流程见[首次配对和我的设备](onboarding-guided-practice.md)。

## 独立网关

常规插件安装已经带有网关代码，由插件管理启动和停止，无需另下二进制。独立单文件网关内置 Node 运行时，适合单独管理网关或在能访问 DSH 的另一台机器上运行；它不包含 DSH，不能替代 DSH 安装。两种方式通常择一，使用同一监听端口时不要同时启动。

从 [GitHub Releases](https://github.com/Blank-not-black/dsh-Remote/releases) 获取对应平台资产。正式版入口为 [Latest](https://github.com/Blank-not-black/dsh-Remote/releases/latest)，RC 在发布列表中单独选择。

Linux：

```sh
chmod +x dsh-remote-linux-x64
./dsh-remote-linux-x64 --supervise
```

Windows PowerShell：

```powershell
.\dsh-remote-win-x64.exe --supervise
```

macOS（Apple Silicon / M 系列）：

```sh
chmod +x dsh-remote-macos-arm64
./dsh-remote-macos-arm64 --supervise
```

macOS 产物使用 ad-hoc 签名，未做 Apple 公证。如果系统因下载隔离属性阻止运行，请先确认来源并使用同版 `SHA256SUMS.txt` 中的哈希核对 `shasum -a 256 dsh-remote-macos-arm64` 的结果；确认后可在「系统设置 → 隐私与安全性」允许打开，或针对该文件执行 `xattr -d com.apple.quarantine dsh-remote-macos-arm64` 后重试。Intel Mac 目前使用插件或以下源码方式。

源码方式需要可运行本项目的 Node.js；项目 CI 使用 Node 22：

```sh
node gateway.js --supervise
```

默认监听 `0.0.0.0:8787`，上游为 `http://127.0.0.1:3080`。管理页为 `/admin`。更改上游或监听端口见[配置参考](configuration.md)。直接运行不带 `--supervise` 的网关不会获得进程监督；`npm start` 与插件启动路径会启用监督。

新 DSH 使用登录会话 Cookie 时，插件负责兑换并写入本地 Cookie 文件。独立运行时若上游需要登录，应使用对应的主机认证配置；仅有 Remote 令牌不能替代 DSH 上游的登录凭证。不要公开 Cookie 内容。

## 安装客户端

- Android：下载 `dsh-remote.apk`，按系统提示允许该来源安装。升级需要一致签名；通知、相机与后台权限按实际使用授予。
- 浏览器：打开网关地址并在独立登录页输入令牌，不需要安装 APK。不要在网址中加入令牌。自定义入口、本机 HTTPS 和退出方式见[安全配置](configuration.md)。
- HarmonyOS：参见[自构建与签名指南](harmonyos-self-build.md)。当前发布工作流不构建 HAP，未签名 HAP 不能直接作为可安装包。

配对二维码包含凭证，不能公开截图。优先使用可信局域网或 Tailscale；不要把网关端口直接暴露给不受信任的网络。
