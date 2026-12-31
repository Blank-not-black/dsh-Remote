# 测试与真实场景 QA 模块

[文档首页](../README.md) · [0.10.1 验收清单](../plans/0.10.1/README.md) · [宿主兼容性](../compatibility.md)

> 状态：现行质量门禁
>
> 代码范围：`tests/*.test.js`、`tests/fixtures/realistic-stack.cjs`

## 隔离宿主与附件

在临时用户目录中运行。将 `HOME`、`USERPROFILE`、`DSH_HOME` 和 `DSH_REMOTE_FS_ROOT` 指向隔离目录，清除代理及真实凭据，限制监听到回环地址。临时文件目录要在网关安装目录之外，否则文件收件箱可能按目录保护规则返回 403。各测试使用固定测试令牌或临时令牌文件。全量检查前清除外层的 `TOKEN`、`TOKEN_FILE` 和 `DSH_REMOTE_TOKEN`，避免覆盖夹具自己的配置。

先核对使用中的宿主。Desktop 读取运行中程序的文件版本和同一安装内 `@deepseek-ai/dsh`、`@deepseek-ai/dsh-desktop-host` 的版本。终端 `dsh` 和全局 npm 只代表单独的 CLI，不能用来判定 Desktop 版本。把 `DSH_TEST_CLI_ROOT` 指向待验证的 `@deepseek-ai/dsh` 包目录。若从 Desktop 包中提取，应同时还原外置文件、按归档记录校验内容，在临时目录用匹配的 Node 执行。以下 PowerShell 命令用于已经隔离的测试进程。

```powershell
Remove-Item Env:DSH_TEST_CHAT_FILES_ONLY -ErrorAction SilentlyContinue
Remove-Item Env:DSH_TEST_HOST_STATE_ONLY -ErrorAction SilentlyContinue
node --test tests/installed-dsh.test.js
if ($LASTEXITCODE -ne 0) { throw '宿主测试失败' }
$env:DSH_TEST_CHAT_FILES_ONLY = '1'
try {
    node --test tests/installed-dsh.test.js
    if ($LASTEXITCODE -ne 0) { throw '附件测试失败' }
} finally {
    Remove-Item Env:DSH_TEST_CHAT_FILES_ONLY -ErrorAction SilentlyContinue
}

$env:DSH_TEST_HOST_STATE_ONLY = '1'
try {
    node --test tests/installed-dsh.test.js
    if ($LASTEXITCODE -ne 0) { throw '宿主状态测试失败' }
} finally {
    Remove-Item Env:DSH_TEST_HOST_STATE_ONLY -ErrorAction SilentlyContinue
}
```

核对输出中的实际宿主版本、通过和跳过数量。附件专项应有本地模型回合及下载内容一致的记录，宿主状态专项应能找到预置会话并验证队列。全量检查默认跳过可选宿主，不能替代这三次运行。

## 配对、换网和付款验收

- 隔离网关运行 `node --test tests/phone-pair-session.test.js tests/phone-settings.test.js tests/paired-addresses.test.js tests/paired-handoff.test.js tests/lan-pairing.test.js`。检查未扫码不占设备名额、重绘沿用密钥、无关设备重连不收码、全部启用地址一次导入、旧 IP 失效后验证新地址、授权中转和手动选址。
- 在隔离环境运行 `node --test tests/sponsorship.test.js tests/sponsor-portal.test.js tests/sponsor-entry.test.js`。用临时订单验证未填邮箱不能取码、回到未提交订单可直接补交、主机授权不泄露个人邮箱和旧服务兼容。不要访问真实收款码或提交真实申请。
- 真机单独记录 App 版本码、插件和运行中的网关版本。用测试配对验证一次扫码成功，网络往返单独记录从 Wi-Fi 到已授权中转、回到 Wi-Fi 后恢复直连。无线 ADB 断开或设备列表仍显示在线均不能证明已完成切换。

## 1. 模块定位

测试模块负责证明功能、协议、安全、生命周期和跨端契约没有回归。它不是“把测试跑绿”这么简单，还要区分隔离模拟、真实本机生命周期、浏览器 UI 静态检查和 Android 真机验证。

## 2. 代码结构

| 测试类别 | 主要文件 |
| --- | --- |
| 网关 HTTP/WS/文件/公告 | `gateway.test.js` |
| 上传重试、暂停与连接归属 | `upload-ui.test.js`、`upload-safety.test.js` |
| 写操作收据、视觉桥及错误归属 | `receipt-errors.test.js`、`workflow-reliability.test.js`、`vision-bridge.test.js`、`session-runtime-ui.test.js` |
| Windows 原生文件网关 | `windows-files.test.js`、`windows-gateway.test.js`、`.github/workflows/windows-files.yml` |
| DSH 重启和网关恢复 | `lifecycle.test.js` |
| HTTP/WS/RPC 全链路 | `user-flows.test.js`、`realistic-stack.cjs` |
| 跨端网络与 UI 契约 | `network-regression.test.js` |
| 单码多地址、旧偏好迁移、签名探测及模拟换网 | `setup-ui.test.js`、`paired-addresses.test.js` |
| 申请保存、未提交与过期申请、运营回复 | `sponsorship.test.js`、`sponsor-portal.test.js` |
| 插件运行与自启 | `plugin-runtime.test.js`、`plugin-autostart.test.js` |
| 会话/思考/工作区/文件 UI | `session-list-ui.test.js`、`reasoning-ui.test.js`、`workspace-*` |
| 管理/公告/更新/设备 | `doctor-ui.test.js`、`device-keys*`、`announcement-poll-ui.test.js`、`app-gateway-version-ui.test.js` |
| 模型配置 | `model-settings.test.js`、`harmonyos-model-provider.test.js` |
| Markdown、统计、转写、通知 | `md.test.js`、`stats.test.js`、`transcribe-core.test.js`、`mobile-select-peak-reminder.test.js`、`asr-test-ui.test.js` |
| 后台轮询增量补齐、去重与身份切换 | `pending-notifications.test.js`、`android-background.test.js`、`gateway.test.js` |
| HarmonyOS 图片缓存隔离、排查材料与 GenUI | `harmonyos-image-cache-host.test.js`、`harmonyos-diagnostics.test.js`、`harmonyos-genui.test.js`、`harmonyos-chat-images.test.js` |
| HarmonyOS 皮肤、磨砂与动效 | `harmonyos-appearance.test.js` |

## 3. 当前功能

- Node 内置 `node:test`、`assert`、`fetch`，不引入测试依赖。
- 静态源码契约测试：确认关键函数、字段和安全规则没有被删除。
- 隔离子进程：临时 HOME、临时文件根、固定 token、清代理变量和可靠清理。
- Fake DSH HTTP/WS、Fake feedback collector 和真实网关子进程组合测试。
- 生命周期测试覆盖 DSH 停启、网关重启、客户端 WS 恢复、事件重放和文件继续可用。

## 4. 具体实现方式

`realistic-stack.cjs` 创建临时目录、可控制的 DSH HTTP/WS、网关和客户端模拟器，并记录 RPC、prompt、response、feedback。测试应通过公开 HTTP/WS 行为验证，不直接调用业务内部私有变量。

静态 UI 测试适用于零构建前端：读取根源码，用正则或 `vm` 提取纯函数验证行为。对于二维码多地址，测试同时执行 `admin.js` 的 `pairTarget()` 和 `app.js` 的 `applyPairUrl()`，证明生成端和消费端契约一致。

Windows 文件测试分为两层：`windows-files.test.js` 用 `path.win32` 和前端纯函数覆盖盘符根、大小写、正反斜杠、UNC share、跨根拒绝和服务器切换清理；`windows-gateway.test.js` 在 `windows-latest` 上使用临时 `USERPROFILE`、固定 token 和两个临时授权根真实启动网关，覆盖默认根、分号多根、大小写、中文/空格路径、下载、上传、预览、建目录、跨根拒绝和 junction 逃逸。CI 仍不能替代 Windows RC 对真实盘符权限与 UNC 凭据的检查。

真实生命周期测试使用固定端口的可重启假 DSH，模拟 DSH 消失/恢复和网关重启；验收必须看事件通道状态，不只看 HTTP 200。

`restart-connectivity.test.js` 实际替换隔离网关进程及关闭/重开假上游 HTTP/WS，验证既有配对、短期 WS 票据、事件 epoch 重置和已确认的分支仍可读取。`desktop-recovery.test.js` 另模拟响应正文不结束且忽略 abort 的客户端，确认票据和长轮询的整个读取有截止时间、迟到正文不能覆盖新状态。`turn-results.test.js` 验证分支创建成功后不等待会话列表刷新才打开。它们不能替代真实手机、系统重启或现场网络故障的复测。

`upload-ui.test.js` 执行手机上传控制器与实际 SHA-256 实现，覆盖空文件覆盖冲突、服务端纠正续传偏移后的前缀重算、切换主机后的迟到探测、无效偏移、探测正文超时、重复继续、持续偏移冲突及旧取消请求不能清除新任务。Desktop 实装插件生命周期测试将 pnpm store 与 APPDATA/LOCALAPPDATA 也指向临时目录，避免依赖用户缓存或写入盘符根目录。

`receipt-errors.test.js` 区分未知收据的网络、超时、上游 HTTP 和响应结构错误，校验日志/落盘不保存请求正文或上游错误原文，并实际重启网关验证诊断保留、重复 POST 不重发上游。视觉桥专项覆盖 strictReceipt 准备失败与再次提交失败的不同分类。`session-runtime-ui.test.js` 保留每个会话的错误，只为当前会话弹出提示；真实 DSH 观察测试包含缺失 Auto 集成的冷会话，验证读取历史不激活它，显式恢复会得到原始权限错误，其他新会话仍可正常创建。

新增重点回归：connection-isolation/desktop-async-regressions 验证迟到读写与 finally 归属；health-latency 验证后台快照；weak-network 验证 gzip、ETag 与独立长轮询；crash-recovery/history-ui/refresh-efficiency 验证恢复、缓存与增量行为；dsh-020-compat 验证 Inbox/job roster 和归档回执；harmonyos-context 验证 ArkTS 控制器方法而非 ArkUI 真机派发。

真实安装测试按环境显式启用：DSH_TEST_CLI_ROOT，洞察另需 DSH_TEST_INSIGHTS_ROOT，Desktop 需同一安装的 DSH_TEST_DESKTOP_EXE 与 DSH_TEST_DESKTOP_CLI。默认跳过不是对应能力已实测。compat 工作流在临时 Web 配置安装 npm 插件，通过 DSH 的回环启动链接建立会话，核对 `/remote/version.json` 与插件列表中的版本一致。启动链接和 Cookie 不写入 CI 输出。release 工作流另有平台门禁，仍需本地全量验证。

2026-12-15 使用 Windows Desktop 内置的 DSH 0.3.0-rc.2 和 Node 24.22.3，在临时配置下验证 Remote 0.9.4-rc.7。完整宿主、文件投递、市场和会话观察测试共 6 项通过，单独运行会话附件测试 1 项通过。市场使用本地索引，附件使用本地模型夹具。跨会话图片拒绝须经 Remote 网关验证，DSH 的图片描述符读取接口本身不保证这项限制。

### DSH 0.3.0-rc.3 兼容验证

2026-12-17 使用 Windows Desktop 0.3.0-rc.3 自带的 Node 24.22.3 和 Remote 0.9.5-rc.3。在临时用户目录运行宿主、文件投递、市场与会话观察，6 项通过。主机状态专项 6 项通过，覆盖搜索、计划审阅问答、变更对比、运行中引导、队列和定时任务。附件专项 1 项通过。用 dsh-context 0.95.0 和 dsh-cost-meter 1.9.114 复验上下文、费用、峰谷提醒和会话类型，9 项通过，含部分重复的宿主测试。原生目录与 Remote 返回的 5 种可用预设一致，指定 chat 创建和读取历史成功。

Desktop 插件管理测试使用同一安装的 Electron 与 `resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js`。0.3 系列用兼容的 dsh-cost-meter 1.9.114 和 1.9.115 测试，旧夹具 1.8.12 和 1.9.46 不适用于 0.3。直连 npm 下载超时，使用按 npm 官方 SHA-512 核验的完整包和回环源复测，安装、禁用、单项及批量更新、启用、移除均通过。可用 `DSH_TEST_DESKTOP_REGISTRY=http://127.0.0.1:<端口>` 指定测试镜像，须提供包含发布时间的元数据和原始归档。仅临时测试副本更换下载地址，保留宿主版本检查和事务校验。

参见[上游 RC3 发布说明](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-rc.3)与[聊天模式升级指南](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.3.0-rc.3/docs/upgrade-guide/v0.3.0-rc.2/chat-tools/guide.zh.md)。需要电脑操作时选标准模式，保留宿主授权。上述测试没有实际驱动桌面或调用付费模型。Remote 自带 KaTeX 0.19.1，宿主内置 0.18.7，按发布指南保留随包版本。

## 5. 制作目的

- 捕捉重启、降级、恢复、旧版本兼容和安全边界问题。
- 让跨端协议变化有明确的生产者/消费者测试。
- 用隔离环境保护真实用户配置、token、文件和运行中的 DSH 服务。

## 6. 接口与数据契约

测试代码通过公开 HTTP/WS、文件和模拟的 DSH context 验证模块；测试夹具的记录对象、固定 token、临时 HOME 和测试端口属于隔离契约，不得连接真实用户配置。

## 7. 门禁与报告

最低门禁：

```text
npm run sync-plugin
npm run check
git diff --check
```

Windows 文件专项门禁由 `.github/workflows/windows-files.yml` 在 `main` 和 `dev` 的推送、Pull Request 及手动触发时运行；`release-build.yml` 通过 `workflow_call` 复用同一门禁，正式资产构建必须等待 Windows 文件测试成功：

```text
npm run test-windows-files
```

macOS 的 `macos-files.yml` 在 Apple Silicon / Node 22 上执行全量检查；主发布与手动预览通过 `macos-build.yml` 复用该门禁，并对已签名的 arm64 单文件网关运行 `scripts/smoke-gateway.mjs`。主发布等待 macOS 成功后才汇总所有平台资产并生成校验和，失败不会继续发布。独立网关产物验证不替代 npm 插件在实际 DSH/macOS 中的集成验收。

报告必须说明：修改文件、测试通过/失败/跳过数量、是否构建、是否安装、是否重启真实服务、是否提交/发布，以及自动化无法覆盖的真机项。

- tests/device-hub.test.js 覆盖多台电脑的地址归组与会话隔离。tests/account-tree.test.js、tests/phone-settings.test.js 和 tests/more-entry.test.js 覆盖个人扫码、管理权限、撤销、添加新电脑和旧版兼容。详见[配对流程](../onboarding-guided-practice.md)。

## 8. 边界与禁止事项
- 测试不得写入真实 `~/.dsh-remote`。
- 不用 `pkill -f` 清理测试或真实网关。
- 不把 sandbox 网络/进程结果冒充宿主机真实状态。
- 不向生产反馈/投票源提交测试数据。
- 不用静态测试声称相机、Android 通知、后台服务或真实多网卡已验证。
- 新功能至少补正常、错误/拒绝、恢复或兼容路径中与其相关的部分。
- 模型配置至少检查提供方/设置读取、只写凭据、模型目录编辑、模型发现、模型级思考档位增删/默认值、非法或重复档位拒绝，以及只读/错误状态。
- asr-test-ui 当前确认 Android 功能测试导航仍在、ASR 页面与原生桥已移除；鸿蒙 ASR 单独做系统权限与真机测试。

## 9. 二维码功能验收矩阵

| 场景 | 期望 |
| --- | --- |
| 多个不同 LAN IP | 一个二维码包含全部 `server` 参数 |
| 重复 LAN IP | 生成端去重，App 不重复保存 |
| 只有 loopback/空列表 | 使用 host/页面主机回退 |
| 旧单地址二维码 | 仍能成功配对 |
| token 缺失/地址非法 | 拒绝，不污染本地状态 |
| 扫码完成 | 第一个地址为当前连接，其余地址在列表中 |

## 10. 修改前检查清单

- 先读对应测试，再改源码。
- 是否要新增纯函数测试，避免只测字符串存在？
- 测试环境是否完全隔离并可清理？
- 是否需要真实生命周期或真机验证？
- 是否会因同步脚本产生额外产物差异？

## 11. 未决事项

- 当前 UI 大部分使用静态源码测试，未来若引入浏览器自动化，需要先评估依赖、运行环境和与零新增依赖约束的兼容性。

历史变更见[模块历史记录](../archive/module-changes.md)。
