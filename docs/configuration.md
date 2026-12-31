# 配置参考

[文档首页](README.md) · [首次连接](getting-started.md)

以下配置对照 `gateway.js` 和 `packages/plugin/index.mjs`，基线为仓库 `0.7.4`。环境变量需设置在实际启动插件/网关的进程环境中；修改后重启对应进程。

## 浏览器登录和本机 HTTPS（0.9.6-rc.2）

> **请用户和协助配置的 AI 先确认访问范围。** DSH Remote 可涉及文件、会话、审批和电脑操作。HTTPS 只加密传输，原 HTTP 端口仍会运行。连接失败时，请勿自动配置路由器映射、开放防火墙、启动公网隧道、扩大监听范围或忽略证书错误。跨网优先使用可信私有网络或加密中转。不要把令牌、配对码、入口地址或私钥发给 AI。

独立网关的浏览器页面默认先登录，桌面和手机布局共用普通会话，管理页单独登录。浏览器旧书签请移除令牌参数，已分享的旧令牌请轮换。登录后不会自动读取旧浏览器的连接凭据。可以在令牌设置旁选择“清除此浏览器的旧连接”，确认后清除本站原先保存的连接地址和令牌。浏览器会话中新增的连接只在当前页面保留。共享电脑请退出普通和管理两个会话，并清理站点数据。浏览器重开时可能恢复会话，请使用页面的退出按钮。退出不会撤销手机设备凭据。

管理控制台定时读取状态时只接收凭据摘要。显示、复制和生成二维码时按需确认，离开页面或超时后会收起。过期设备密钥需要重新创建。局域网 HTTP 仍是明文，请只在可信网络使用。基础赞助档的网页登录需要运营者先更新中转服务，如遇 403 请暂用原有 App 连接，不要开放公网端口。

在网关进程的环境中手动配置以下高级选项，修改后重启该网关。页面没有开启 HTTPS、申请证书或自动开放网络的按钮。开启登录自启的用户还需核对自启副本保存的环境。请使用独立的证书目录，避免放在共享目录或工作区。

| 变量 | 行为 |
| --- | --- |
| `DSH_REMOTE_WEB_ENTRY` | 可选。使用 22–96 个大小写字母、数字、下划线或连字符。可在本机用 `node -p "require('node:crypto').randomBytes(24).toString('base64url')"` 生成随机值。不要复用令牌。 |
| `DSH_REMOTE_HTTPS` | 仅手动设置为 `1` 才尝试启动附加监听，固定绑定 `127.0.0.1`，不跟随 `HOST`。 |
| `DSH_REMOTE_HTTPS_PORT` | 默认 `8443`，不能和 HTTP 端口相同。 |
| `DSH_REMOTE_HTTPS_CERT` | PEM 证书链绝对路径，叶证书放首位，需匹配 `localhost` 或 `127.0.0.1`。 |
| `DSH_REMOTE_HTTPS_KEY` | 与证书匹配的未加密 PEM 私钥绝对路径。限制文件权限，仅授予运行账户所需的读取权限。 |

未设置自定义入口时，打开 `/` 或 `/admin` 登录。启用后，从 `/<入口>` 或 `/<入口>/admin` 登录。登录后跳转到常规路径，原始 API、安装包和更新清单仍遵循各自的协议。入口只控制浏览器登录页，不会隐藏整个服务，也不能防止流量攻击。配置不合法时浏览器登录关闭，在电脑上修正或移除该变量后重启。反向代理终止 HTTPS 时请保留原 Host 和 Origin，并支持 Cookie 与 WebSocket。不同用户共享代理地址时也会共享登录失败限流。

请用与证书匹配的本机地址访问，确认浏览器信任证书。证书无效或端口占用时新增监听不会启动，也不会回退成该端口上的 HTTP。自行续期后需重启。关闭时移除 `DSH_REMOTE_HTTPS` 并核对自启环境。现有 HTTP 监听独立配置，如只需本机使用可将独立网关 `HOST` 或插件 `DSH_REMOTE_GATEWAY_HOST` 限为 `127.0.0.1`，这会停止局域网直连。

新建独立设备密钥可指定 1 至 365 天。原有密钥和未设期限的密钥仍长期有效。已过期密钥请撤销后另建。密钥有效期与浏览器会话时限独立。主机状态只读仍仅限制部分操作，不能当成全局只读。

## 监听与上游

### Web 和 Desktop 同机运行

两个宿主安装同一份插件。已在使用的主配置保留在 `~/.dsh-remote/`，端口默认 8787。另一个宿主使用该目录下的 `desktop/` 或 `web/`，默认 8788。如果主配置已用 8788，则另一个宿主初始使用 8789。已有的独立目录与自定义端口会保留。首次识别时，插件通过已有目录、启动信息和安装位置确定归属，并把主配置的宿主名写到 `gateway-owner`。之后改启动顺序、重启或暂时退出其中一端都不会重新分配。

请在各自宿主的「设置 → 手机连接」查看实际端口和配对码。两端独立保存授权、设备树、中转配置、统计和登录自启状态。配对一个宿主不会自动授权另一个。Linux 上的 Desktop 不会通过默认 Web 服务来重启宿主。

两端请分别设置环境变量，避免用全局变量把网关地址、端口、令牌或状态文件指向同一位置。下表中的用户配置路径以主配置为例，第二个宿主使用自己的子目录。

| 配置 | 默认/作用 |
| --- | --- |
| 独立网关 `PORT` | `8787` |
| 独立网关 `HOST` | `0.0.0.0`，监听 IPv4 所有网卡 |
| 插件 `DSH_REMOTE_GATEWAY_PORT` | 优先于实例目录下的 `gateway-port`，未指定时按上述规则分配 |
| 插件 `DSH_REMOTE_GATEWAY_HOST` | 优先于 `HOST`、`~/.dsh-remote/gateway-host`，最后为 `0.0.0.0` |
| `DSH_UPSTREAM` | 独立网关默认 `http://127.0.0.1:3080`；插件根据当前 DSH 实例传入实际地址 |
| `DSH_HEALTH_PATH` | `/`，上游 HTTP 探测路径 |
| `DSH_REMOTE_PUBLIC_ORIGIN` | 默认留空。自管 HTTPS 根地址仅供已认证的本机管理接口 `GET /admin/api/public-entry` 读取，不改变监听、发现或信任范围。详见[接口边界](plans/0.10.1/public-direct.md)。 |
| `DSH_REMOTE_ADVERTISE_HOSTS` | 额外公布 IPv4/主机名，逗号或空白分隔；不会改变监听范围或开放防火墙 |
| `DSH_REMOTE_REDISCOVERY` | 0.9.5 非回环网关默认通过 UDP 8788 响应已配对手机的同子网地址查询。设为 `0` 后重启可关闭，不影响手动开启限时配对 |
| `DSH_REMOTE_CORS_ORIGINS` | 额外允许的 Origin；默认已有同源与 Capacitor/localhost 规则 |
| `DSH_REMOTE_AUTOSTART` | 插件设为 `0` 时禁用自动管理；用户开关保存在 `gateway.enabled` |

`0.0.0.0` 是监听地址，不能作为手机连接目标。IPv6 监听使用 `HOST=::`（插件优先使用 `DSH_REMOTE_GATEWAY_HOST=::`）；客户端 IPv6 URL 必须用方括号，如 `http://[IPv6地址]:8787`。是否同时接受 IPv4 由系统双栈配置决定。额外公布地址当前只校验 IPv4/主机名，不能把它当作任意 IPv6 地址输入接口。

Linux/macOS 示例：

```sh
PORT=9000 DSH_UPSTREAM=http://127.0.0.1:3080 node gateway.js --supervise
```

PowerShell 示例：

```powershell
$env:PORT = '9000'
$env:DSH_UPSTREAM = 'http://127.0.0.1:3080'
node gateway.js --supervise
```

## 网关解释器

Windows 上 DSH Desktop 的更新会原地替换整个安装目录，而运行中的 exe 不能被覆盖；插件网关又要跟随 DSH 退出后继续运行。因此插件启动网关时选择的解释器必须在安装目录之外。以下行为自 Remote 0.8.1 起提供；`DSH_REMOTE_NODE` 只影响插件启动的网关进程解释器。

| 配置/文件 | 默认/作用 |
| --- | --- |
| `DSH_REMOTE_NODE` | 绝对路径；须能执行 `-v` 且主版本 ≥ 18。优先于 PATH 和内置运行时副本；无效值跳过并记录 |
| `~/.dsh-remote/runtime/node-<版本>.exe` | DSH Desktop 内置运行时的按版本复制品（Windows 为 `.exe`，其他平台无后缀）；同版本副本仍可执行则复用，新版本新建并保留旧副本；先写 `*.partial` 再重命名，复制前探测源文件、复制后校验大小与可执行版本 |

选择顺序：

1. `DSH_REMOTE_NODE`。
2. PATH 中的 `node`。
3. DSH Desktop 内置运行时 `<DSH 安装目录>\resources\runtime\primary-runtime\dependencies\node\bin\node.exe`，按版本复制到 `~/.dsh-remote/runtime/node-<版本>.exe`。
4. 最后回退 `process.execPath`（桌面版即安装目录内的 exe）。

第 1、2 项都要通过 `-v` 与主版本 ≥ 18 的校验。在 DSH Desktop 中，按真实路径解析后位于安装目录内的候选会被拒绝（含符号链接、目录联接；Windows 大小写不敏感），只有第 4 项例外。PATH 中的合格 Node 能正常启动网关时不会复制内置运行时；没有可用外部候选，或外部候选实际启动失败时，才按需准备内置副本，之后仍失败才回退宿主。解释器选择结果在插件进程内缓存，修改 `DSH_REMOTE_NODE` 或安装 Node 后需重启 DSH/插件进程才会重新解析。

回退到 `process.execPath` 是显式行为：`~/.dsh-remote/plugin-gateway.log` 写入「警告: 本次网关解释器位于 DSH 安装目录内，DSH 更新可能失败；…」，插件面板在版本号旁显示同一告警，状态字段为 `gatewayRuntime.insideInstallDir`（同义标记 `gatewayRuntime.runtimeInsideInstallDir`）。此时 Windows 内置更新可能无法完成，需按[故障排查](troubleshooting.md)的 Windows 更新条目处理，或设置 `DSH_REMOTE_NODE`。所选解释器与各项跳过原因以 `网关解释器:`、`网关解释器候选跳过:` 行记录在该日志，并通过 `gatewayRuntime` 显示在插件面板。

面板显示的是绑定到当前网关 PID 的实际解释器，由认证管理接口报告；尚未启动的解析计划不会冒充运行状态。旧网关不能报告时显示「网关解释器待确认」，需从面板停止再启动后核对。插件版本变化时仍按既有认证关闭流程接管；桌面插件重启后，如果现存网关报告的解释器与新选定的外部解释器不同，即使插件版本相同也会认证重启迁移。本次启动已经尝试并回退的实例不会被持续重启。Linux/macOS 的运行中可执行文件可以替换，该顺序主要为 Windows 原地更新服务，其他平台同样按此顺序取可用解释器。

## 认证与本地状态

| 配置/文件 | 作用 |
| --- | --- |
| `DSH_REMOTE_TOKEN` → `TOKEN` → `TOKEN_FILE` | 令牌来源优先级；默认文件 `~/.dsh-remote/token`，缺失时生成 |
| `DSH_REMOTE_DEVICE_KEYS` | 独立设备密钥，默认 `~/.dsh-remote/device-keys.json` |
| `DSH_REMOTE_DSH_COOKIE_FILE` | 上游 Cookie，默认 `~/.dsh-remote/dsh-upstream.cookie` |
| `DSH_REMOTE_NOTES` | 设备备注，默认 `~/.dsh-remote/device-notes.json` |
| `DSH_REMOTE_WORKBENCH` | 工作台绑定，默认 `~/.dsh-remote/workbench.json` |
| `DSH_REMOTE_HANDOFF` | 跨端接续指针，默认 `~/.dsh-remote/handoff.json` |

`~` 代表运行进程的用户目录；不同账户或 profile 不保证共享状态。主令牌用于管理；独立设备密钥模式下，设备使用自己的令牌。轮换、撤销或改变模式会断开受影响的实时连接。文件 `0600`/目录 `0700` 是 POSIX 权限意图，Windows 仍需关注账户与 ACL。

插件内嵌管理页处于 DSH 登录边界内，不用 Remote Bearer 覆盖浏览器 Basic Auth；独立 `/admin/api/*` 使用主令牌。设备令牌只允许指定控制接口，不能读取管理页中的主令牌与其他设备密钥。

## 文件访问

| 配置 | 默认/作用 |
| --- | --- |
| `DSH_REMOTE_FS_ROOT` | 显式允许根；POSIX 用 `:`，Windows 用 `;` 分隔 |
| `DSH_REMOTE_FS_MAX_UPLOAD` | `2147483648` 字节，2 GiB 单文件上限 |
| `DSH_REMOTE_FS_WORKSPACE_CACHE_MS` | 已登记 DSH 工作区缓存，默认 15000ms |
| `DSH_REMOTE_FS_UPLOAD_TTL_MS` | 未完成上传状态默认保留 24 小时 |

Windows 默认允许当前用户目录与启动时可用的非 C 盘盘符。默认模式不因 DSH 工作区登记扩大到 C 盘系统/其他用户目录，也拒绝盘符内 junction 逃逸。新挂载磁盘后需重启网关；UNC 共享需显式授权。

Linux/macOS 默认允许当前用户目录，并向本机 DSH 验证已登记工作区。显式根模式仍兼容经过 DSH 校验的工作区，因此 `DSH_REMOTE_FS_ROOT` 不能描述为限制 DSH 全部工具的沙箱。所有模式均受进程账户权限约束，并对真实路径做根边界检查。

## 实时连接与弱网

| 配置 | 默认 |
| --- | --- |
| `GATEWAY_WS_PING_MS` | 30000ms，RFC6455 Ping；0 关闭 |
| `GATEWAY_WS_PONG_TIMEOUT_MS` | 90000ms |
| `GATEWAY_WS_IDLE_MS` | 180000ms，仅关闭 Ping 后使用；0 关闭硬空闲限制 |
| `GATEWAY_WS_UPGRADE_TIMEOUT_MS` | 15000ms |
| `GATEWAY_UPSTREAM_TIMEOUT_MS` | 30000ms |
| `GATEWAY_HTTP_COMPRESSION` | 设为 `0` 关闭响应 gzip |
| `DSH_REMOTE_RELAY_POOL` | 6，主机预建的中转工作通道数（1–6；broker 最多停放 8） |

WebUI「设置 → 通用」可选自动、弱网或正常网络模式。弱网降低历史每页数量至 20（正常为 60），延长只读超时；不自动重试发送等写操作。HTTP 支持按需 gzip 与静态资源 ETag，Range 文件下载保持原有语义。

浏览器可在同一登录状态下复用带当前构建标识的 JS 和 CSS，私有缓存有效期为 5 分钟。新构建会更换资源地址。登录页、带登录信息的页面和构建清单不缓存。文件列表和文本预览按客户端声明协商 gzip，响应禁止存储，文件下载和续传的字节偏移不变。

登录后的移动和桌面网页按原有顺序合并部分相邻脚本和样式，减少首次打开时的请求。网关只对当前构建中预先指定的文件组启用合并。构建标识或页面标签不匹配时，网页保留独立资源。Android 的 `npm run build-app` 在校验原始文件后，用相同的分组规则生成包内启动页，离线也能直接读取。普通 `cap sync` 和平板第二面板仍使用原始入口。

mux/host 独立长轮询请求最长等待 25 秒；成功后继续获取增量，失败退避。前端每 4 秒检查轮询任务，每 30 秒尝试恢复 WS，不能把它描述成每 4 秒全量刷新。

加密中转下每个请求仍要一条完成握手的通道。App 侧会预握手少量通道以减少用户可感知的建链等待，主机侧同时保留相应的工作通道；`DSH_REMOTE_RELAY_POOL` 只影响主机停放的工作通道数，不改变鉴权、计量或每连接密钥。环境变量需出现在启动网关的进程环境中；登录自启的 `~/.dsh-remote/autostart/launch.json` 只保存固定字段，需要时在该文件的可执行包装脚本里设置。

## DSH 生命周期与恢复

| 配置 | 默认/作用 |
| --- | --- |
| `DSH_REMOTE_DSH_CONTROL_MODE` | `auto`；另可选 `systemd/windows/process/disabled` |
| `DSH_REMOTE_DSH_SERVICE` | `dsh-web`，需实际服务存在 |
| `DSH_REMOTE_SYSTEMCTL` / `DSH_REMOTE_WINDOWS_SC` | 默认 `systemctl` / `sc.exe` |
| `DSH_REMOTE_DSH_LAUNCH_FILE` | 默认 `~/.dsh-remote/dsh-launch.json`，只接受主机上的可信启动配置 |
| `DSH_REMOTE_AUTO_RESTART` | 设为 `0` 禁用异常恢复 |
| `DSH_REMOTE_CRASH_LOG_FILE` | 默认 `~/.dsh-remote/crashes.jsonl` |

`auto` 根据服务与启动证据选择后端。Windows 服务不存在时才尝试受控进程路径；权限错误不自动启动另一实例。Desktop 控制是实验能力，核验 PID 出生时间、路径、Host 祖先与监听归属；正常关闭不等于崩溃。Docker/面板外部管理 DSH 时使用 `disabled`。

进程监督异常重试为 1/2/4/8/16 秒，每 5 分钟最多 5 次；正常停止和端口冲突不自动重启。电脑或监督进程停止后无法保证恢复。

Windows 和使用用户级 systemd 的 Linux 用户可在 Remote 管理页选择「登录后自动运行网关」，默认关闭。开启后仅为当前用户登记登录自启，不需要注册系统服务；关闭只取消后续登录自启，当前网关继续运行。此设置与「跟随 DSH 启动网关」分开：手动停止网关不会自动取消下次登录启动。

Linux 使用 `$XDG_CONFIG_HOME/systemd/user/dsh-remote-login.service`（配置目录默认为 `~/.config`）及 `default.target.wants/` 下的同名链接，与插件临时单元 `dsh-remote-gateway.service` 分开。管理页显示磁盘登记状态，遇到同名外部配置会拒绝修改。设置不会重载或操作正在运行的用户管理器。下次用户管理器启动时生效，通常是首次登录时，已有其他会话时重新登录可能不会触发。启用 linger 的账户可能在开机时启动，本功能不更改 linger。请确保网关与用户管理器使用相同的配置目录。

启动器、私有启动配置及独立网关资源副本保存在 `~/.dsh-remote/autostart/`，Linux 通过私有 `launch.json` 恢复配置，关闭标准输出和错误输出以免令牌进入日志。Windows 日志为其中的 `gateway.log` 和 `startup-error.log`。配置可能包含环境提供的访问凭据，勿共享该目录。插件更新或网关端口变化后，新网关会刷新已开启的配置，不会替用户开启。Node/Electron 运行时仍须保留；运行时被卸载、启动文件丢失或 Windows 策略阻止时，需在主机修复后重新开启。管理页提供状态刷新与缺失文件修复。

这是**登录后**启动，不能在关机、睡眠或尚未登录 Windows 时接收请求。公网远程启动 DSH 还要求已在此主机配置中转、保留有效的 DSH 启动信息，并保持电脑开机联网；开启本选项只运行网关，不会立即启动 DSH。无 systemd 的 Linux 和 macOS 继续使用系统自行配置的启动管理方式。

## 公告、更新与反馈

| 配置 | 默认/作用 |
| --- | --- |
| `DSH_REMOTE_ANNOUNCEMENTS_URL` | 源码内中央 HTTPS 源；空字符串禁用中央源 |
| `DSH_REMOTE_ANNOUNCEMENTS_FILE` | 默认 `public/announcements.json`，源不可达时回退 |
| `DSH_REMOTE_ANNOUNCEMENTS_CACHE_MS` | 15000ms，保留最后成功结果 |
| `DSH_REMOTE_FEEDBACK_URL` | 源码内反馈收集端点 |
| `UPDATE_CHECK_URL` | 默认 GitHub Latest Release API |
| `UPDATE_INTERVAL_MS` | 默认 6 小时 |

诊断及崩溃摘要上传默认关闭，由用户明确选择；本地崩溃日志不会完整自动上传。公告投票与普通反馈的回退行为不同，见[使用指南](usage.md)。不要在文档或反馈中放入凭证、Cookie、对话正文或个人启动路径。
