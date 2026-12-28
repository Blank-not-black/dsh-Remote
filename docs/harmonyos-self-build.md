# HarmonyOS 自构建与签名

[文档首页](README.md) · [旧版工程说明](../harmonyos/README.md) · [客户端模块](modules/11-harmonyos-app.md)

## 工程与产物边界

鸿蒙重写候选工程位于 `harmonyos-next/`，bundle 为 `com.dshremote.app`。当前开发候选为 `0.6.28-rc.5`（`versionCode:6277`），目标 SDK `26.0.1`，兼容 SDK `6.1.0(23)`。旧版工程位于 `harmonyos/`，版本为 `0.6.26`（`versionCode:6269`），使用同一 bundle。

根 `npm run release` 与当前 GitHub release workflow 只处理现有发布产物。鸿蒙版本来自工程 manifest，侧载产物为 HAP。用 DevEco 构建后，可运行仓库的 HAP 检查脚本。

### 0.9.4 附带的开发预览包

`dsh-remote-harmonyos-0.6.27-rc.2-unsigned.hap` 来自 `harmonyos-next/`，适用于开发模拟器。包名与旧版相同，建议用空白模拟器体验，避免覆盖已有数据。普通真机需要匹配应用身份与设备的签名。预览附件不参与应用内更新。详见[发布流程](release.md)。

## 准备环境

1. 安装支持工程目标 SDK 的 DevEco Studio 与官方 SDK/Node/Hvigor 工具链。
2. 打开 `harmonyos-next/`，按 IDE 提示同步已有工程依赖。
3. 阅读[目录守则](../harmonyos/AGENTS.md)。`build.cmd`、`local.properties` 和签名材料属于本机配置。
4. 如使用 CLI，在 `local.properties` 写入本机 SDK 路径，文件保持被忽略。不要复制旧报告中的个人机器路径。

`oh-package.json5` 的运行时 `dependencies` 应保持为空；官方测试 devDependencies 按现有工程保留。SDK/设备版本以实际安装与 ROM 为准，旧设计调研不保证新 API 可用。

## 构建未签名 HAP

优先在 DevEco Studio 使用工程构建入口。Windows CMD 可按本机路径运行下面的工具链命令（`<...>` 为需替换的占位符）：

```bat
set "DEVECO=<DevEco Studio 安装目录>"
set "PATH=%DEVECO%\jbr\bin;%DEVECO%\tools\node;%PATH%"
set "DEVECO_SDK_HOME=%DEVECO%\sdk"
cd /d "<仓库根目录>\harmonyos-next"
"%DEVECO%\tools\hvigor\bin\hvigorw.bat" assembleHap --mode module -p module=entry@default -p product=default
```

本机 `local.properties` 的 `sdk.dir` 与实际工具链匹配。预期输出目录为 `entry/build/default/outputs/default/`，无签名配置时常见产物 `entry-default-unsigned.hap`。以本次构建实际文件为准。

增删媒体资源后先确认工程内绝对路径，再清理 `entry/build/default/intermediates` 并重建，避免增量资源索引与代码资源 ID 不一致。不要递归删除工程外路径。

## 商店渠道

`harmonyos-next/` 的 `appgallery` 与 `default` 使用同一入口模块和版本码。华为后台仅接受数字和点组成的版本名称，因此仅在 `appgallery` 产品中覆盖 `versionName`。例如 `0.6.27-rc.1` 对应 `0.6.27.1`，两者的版本码均为 `6270`。已签名的 0.6.27（6272）用于商店送审准备，保留原交付包。含跨电脑会话、插件交互与会话内浮窗的开发候选为 0.6.28-rc.5，商店产品对应 0.6.28.5，版本码 6277。新构建需单独签名和验收。网关版本独立，不参与鸿蒙更新判断。升级时同时更新这两处名称，避免覆盖公共预览的文件。关于页提示用户通过原安装渠道更新，避免从网关下载独立 HAP。使用上面的工具链环境，在工程目录运行

```bat
"%DEVECO%\tools\hvigor\bin\hvigorw.bat" assembleHap assembleApp --mode project -p product=appgallery -p buildMode=release --no-daemon
```

检查 `build/outputs/appgallery/` 和 `entry/build/appgallery/outputs/default/`。无本地签名配置时产物仍未签名。用匹配包名的发布证书和发布 Profile 签名。上传前用 SDK 的 `verify-app` 核验 APP 外层签名、证书链与 Profile，核对内嵌 entry 模块的包名、版本码和 release 状态。独立 HAP 按下文单独核验。核对指纹时应使用非 CA 叶证书，证书链可能以根证书开头。保管好密钥库、密码和原始 CSR，勿放入发布附件。

## 签名与安装

开发模拟器可安装未签名 HAP。真机侧载需要匹配包名和目标设备的签名与调试 Profile。可登录 DevEco Studio，在 Project Structure → Signing Configs 使用自动签名，连接目标设备后 Run 或构建已签名 HAP。 [华为应用调试配置说明](https://developer.huawei.com/consumer/cn/doc/app/agc-help-debug-overview-0000001955332054)

本地生成的证书、profile、`.p12/.p7b`、口令和设备材料不要入库。仓库 `build-profile.json5` 保持 `signingConfigs:[]` 且 product 不引用私人签名配置；不要把含签名信息的整个文件提交到 release 的 `git add -A`。

若使用 hdc（实际签名包路径替换占位符）：

```sh
hdc list targets
hdc install -r <已签名HAP路径>
hdc shell aa start -a EntryAbility -b com.dshremote.app
```

安装成功后再验证实际应用版本、配对和功能。侧载签名的设备授权/有效期由自己的证书与 profile 决定。

签名后可以用 SDK 的 `hap-sign-tool.jar` 核对包内证书和 Profile。在本机临时目录运行，下列路径替换为实际位置。核对输出中的 `verify-app success`，并将导出的证书和 Profile 与预期签名材料比对。验签结果用于筛查构建产物，设备仍会在安装时校验应用身份、授权和证书信任。

```sh
java -jar <SDK工具目录>/lib/hap-sign-tool.jar verify-app -inFile <候选HAP> -outCertChain <临时目录>/chain.cer -outProfile <临时目录>/profile.p7b
```

[华为证书与 Profile 核验说明](https://developer.huawei.com/consumer/cn/doc/app/agc-help-cert-faq-0000002329508280/)

Windows 上可用 PowerShell 7 执行仓库的 HAP 检查脚本。它输出包名、版本码、系统 API、文件 SHA-256 和验签结果。传入旧版 HAP 时还会比较版本码和签名身份。模拟器开发包可用 `-AllowUnsigned` 检查清单和哈希，覆盖身份比较仍要求新旧包通过验签。[HAP 检查脚本](../scripts/check-harmonyos-hap.ps1)

```powershell
./scripts/check-harmonyos-hap.ps1 -DevEcoHome 'D:\DevEco Studio' -Hap '<已签名候选HAP>' -PreviousHap '<已签名旧版HAP>'
```

### 应用内更新清单

发布并验收签名 HAP 后，可以在 `public/update.json` 写入独立的 `harmonyos` 对象。使用 HAP manifest 中的 `version`、`versionCode` 和 `bundleName`，并填入兼容系统 API `minApi`。将 `hapUrl` 指向项目 GitHub Release 上同版本的 HAP 资产。标签可用 `v<version>` 或 `harmonyos-v<version>`。可附加 `sha256` 和 `notes`。

Android 发布脚本会保留已有的 `harmonyos` 对象。重写版仅在清单适用且有 SHA-256 时提供下载，校验后由系统文件选择器保存。未签名附件会被拒绝，覆盖安装仍需用户完成。按正常静态资源同步流程分发清单，公开发布和签名仍需单独授权。

### 覆盖旧版

准备与旧安装具有同一应用身份的候选 HAP，并核对候选版本码高于设备上的旧安装。使用 `hdc install -r` 保留应用沙箱，再启动客户端核对当前主机和旧地址。验收时记录旧包、新包的版本码、App ID 和签名渠道。用另一个测试包名可以做并装验证。[华为 Bundle Manager 工具说明](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/bm-tool/)

HarmonyOS 7 无窗口模拟器以独立包名和 SDK 测试签名完成了覆盖安装验收。不同签名身份的候选包被拒绝，旧版本码保持 6269。相同签名身份的候选包覆盖至 6270，保留旧版沙箱，迁移后的主机能自动连接。SDK 也拒绝了改动后的已签名测试包副本。正式签名和覆盖升级仍需在目标华为真机用正式的签名材料验收。

## 真机验收

没有本地设备时，可通过 HarmonyOS 开发者中心的「质量和运维 → 云调试」申请系统版本满足候选包要求的真机，验证安装和交互。上传前先准备开发者签名的 HAP，只连接用于验收的隔离网关。Push Kit 普通通知使用带项目调试签名的本地模拟器或实体设备验收，华为云真机不支持 Push Kit 调试。[华为云调试指南](https://developer.huawei.com/consumer/cn/doc/App/agc-help-clouddebug-debugapp-0000002289629821/) · [Push Kit 设备支持](https://developer.huawei.com/consumer/cn/doc/HarmonyOS-Guides/push-kit-introduction/)

Push Kit 由项目管理员开通并根据签名方式更新 Profile。签名包安装后，在客户端「通知提醒」开启系统通知并检测「离线推送诊断」。HarmonyOS NEXT 的服务端调用使用 v3 接口和服务账号 JWT，服务账号私钥只交给获授权的发送进程。设备能取得令牌后再核对离线送达。 [开通推送服务](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/push-config-setting) · [服务端 JWT 指南](https://developer.huawei.com/consumer/en/doc/HarmonyOS-Guides/push-jwt-token/)

- 手机与平板布局、宽屏断点、分组展开、系统返回链路。
- 配对多地址、切换服务器/令牌、连接恢复、迟到响应隔离。
- 历史/实时消息、思考基线、图片附件、目标、停止生成与长按插队。
- 文件多根、中文/大文件分块、续传、SHA-256 与系统另存为。
- 插件中心的当前主机归属、确认/重试及配置生效提示。
- 「关于 → 本地数据」的缓存统计、图片/临时/历史清理、确认与保留项。
- 通知授权、后台长时任务、峰谷提醒代理被拒后的回退。
- 系统深浅切换、ASR 麦克风授权与释放、侧载后台限制。

构建、验签和模拟器覆盖的结果按实际测试版本记录。发布验收还需记录目标真机系统版本、安装渠道和实际功能结果。

0.6.27-rc.2（6271）已在 HarmonyOS 7 模拟器上验证小艺输入法基本模式，使用 1320 × 2848 竖屏及中文 26 键布局。自构建包和商店渠道未签名包均通过多行输入、键盘避让和隔离主机回包测试。计划模式切换结果待核对时，发送、刷新和恢复切换按钮均保持可见。商店渠道另验证了收起再弹出键盘时保留草稿。正式签名覆盖安装、实体设备及其他输入法仍需单独验证。

本地 review 候选 `dshremote-harmonyos-0.6.27-rc.1-debug.hap` 从工作树源码直接构建，使用项目调试签名。该 HAP 已通过验签、无窗口模拟器安装和启动。通过系统测试工具向 ArkUI 输入框录入中文，点击发送前隔离主机收到零次请求，点击后只收到一次且会话显示回包。小艺软键盘的输入流程仍需人工验收。

2026-12-05 核验该 HAP 内嵌的调试 Profile 已开通 Push Kit，授权了三台调试设备，有效期至北京时间 2027-12-05 11:32。发布包的签名、目标实体设备安装与覆盖升级需单独验收。

同一候选的仓库语法和嵌入资产检查全部通过。Windows 沙箱全量测试记录 1667 项通过、6 项失败、20 项跳过。6 项失败涉及进程身份查询和加密中转证书目录权限，在 Windows 原生权限下定向复测均通过。真实 DSH `0.2.1-rc.2` 和 `0.2.3-alpha.3` 的隔离联调已另行运行。

### 离线审批推送联调

可以先在临时 DSH profile 复验网关链路。`DSH_TEST_CLI_ROOT` 指向已安装的 `@deepseek-ai/dsh` 包。联调使用真实 DSH 发起并处理审批与提问，发送端使用模拟 Push Kit。测试只写临时目录，不调用模型。

```powershell
$env:DSH_TEST_CLI_ROOT = '<已安装的 DSH CLI 包目录>'
$env:DSH_TEST_HARMONY_PUSH = '1'
node --test tests/installed-dsh.test.js
```

1. 在 AppGallery Connect 开通 Push Kit，更新签名 Profile，并创建具备发送权限的服务账号。用项目对应的签名 HAP 和支持 Push Kit 的测试设备确认可以获得推送令牌。
2. 在隔离网关的私有路径保存服务账号 JSON。保留其 `key_id`、`sub_account`、`private_key`，另填项目 ID 字符串 `projectId`、华为允许用于该场景的 `category`，调试时设置 `"testMessage": true`。已获工作提醒分类权限时可使用 `WORK`。POSIX 文件权限用 `0600`，Windows 用运行网关账号的私有目录。把文件路径设为网关启动环境中的 `DSH_REMOTE_HARMONY_PUSH_CONFIG` 后重启该网关。 [华为通知参数](https://developer.huawei.com/consumer/en/doc/harmonyos-references/push-scenariozed-api-request-param/)
3. 用独立设备密钥把客户端连至测试网关，连接使用 HTTPS 或加密中转。允许系统通知，在「通知提醒 → 离线审批与提问」开启并确认已注册。
4. 将 App 退到后台，分别发起带有可辨识测试正文的审批和提问。核对通知只显示通用提醒，点击进入 App 后再核对请求正文。
5. 在 App 关闭离线提醒，再发起一个新请求，确认设备不再收到通知。重新开启后用网关管理页撤销设备密钥，再发起新请求，确认撤销同样生效。

`0.6.27-rc.1` 已在本地 HarmonyOS 7 模拟器上验证真实 Push Kit v3 送达。此次使用项目级服务账号的 RSA 4096 位密钥，`category` 为 `MARKETING`，发送的是测试消息。App 进程停止后，审批和提问两条通知均显示在系统通知中心，只有通用标题和提醒。撤销设备密钥后，两类新事件仍进入隔离网关，发送记录没有增加。

点击真实审批推送后，模拟器冷启动并恢复主机连接，待处理列表显示审批正文。打开通知时，隔离主机未收到答复。手动点击「拒绝」后，隔离主机只收到一次拒绝。审批已在主机处理时，点击旧通知仍可打开应用，待处理列表不再显示可操作的审批，也没有新增答复。

## 0.6.27-rc.1 收尾候选（2026-12-05）

2026-12-05 21:11–21:31 对当前工作树（分支 `codex/harmonyos-rewrite`，未提交状态）冷构建 `harmonyos-next/`，并完成验签、模拟器安装启动和全量回归。产物、日志和截图保存在本机任务目录 `dist/harmonyos-rewrite-rc-20261205-2115/`（`dist/` 被忽略，不入库）。

- `dshremote-harmonyos-0.6.27-rc.1-unsigned.hap`：3,746,796 字节，SHA-256 `9b1db66d883682a7c22785d98f114645784c71510f7997b4c9f53aa1c38fb235`。冷构建 `BUILD SUCCESSFUL in 33 s 893 ms`，只出现预期的 `No signingConfig found` 和既有 ArkTS 告警。
- `dshremote-harmonyos-0.6.27-rc.1-debug-signed.hap`：3,811,193 字节，SHA-256 `1c8a919ac69e342f30cd2ac97941634c3072eb8690b9ad430d553eaaa34e3c76`。使用 DevEco 自动签名缓存的 2026-12-05 项目调试材料，经 hvigor `SignHap` 签名；未用 SDK 公共测试材料另签模拟器包。临时 `.sign/` 和 `signingConfig` 指针在构建后已删除并还原，`build-profile.json5` 与 HEAD 一致。

两个包都通过 `scripts/check-harmonyos-hap.ps1`：bundle `com.dshremote.app`、版本 `0.6.27-rc.1`、`versionCode` 6270、`minApi` 23、`targetApi` 26。未签名包为 `signing: unsigned`；签名包为 `signing: verified`、`profileType: debug`。签名包的 `verify-app` 通过，`verify-profile` 返回 `verifiedPassed: true`：调试 Profile 授权三台设备（含模拟器 UDID），有效期至北京时间 2027-12-05 11:32，叶片证书 SHA-256 为 `56:7E:79:04…:FE:85`。该 Profile 只用于调试和侧载，正式发布仍需 AGC 发布证书与 Profile。

模拟器冒烟：签名包 `hdc install -r` 成功，`bm dump` 显示 `versionName=0.6.27-rc.1`、`versionCode=6270`、`appProvisionType=debug` 和同一叶片证书指纹，`aa start` 启动后正常渲染配对页。未签名包无法覆盖已安装的签名版本（`install sign info inconsistent`），属签名身份不一致，不是构建缺陷。本轮只验证安装与启动，未连接主机做功能冒烟。

全量回归：同一工作树 `npm run check` 退出码 0，`node --test tests/*.test.js` 加载 216 个测试文件，共 1698 项，1678 通过、0 失败、20 跳过，复跑结果一致。20 项跳过都是测试自带的环境开关（可选夹具根、仅 Linux 和 Python 用例），非回归。新增的 E2EE 与离线推送用例、以及本次改动涉及的测试文件全部通过。`gateway.js` 与 `packages/plugin/gateway.cjs` 的 SHA-256 相同，收尾测试期间没有契约或网关行为变化。

E2EE 普通附件：HarmonyOS 7 无窗口模拟器经本地 HTTPS 中转夹具、生产 `E2eeEndpoint` 和隔离的真实 DSH `0.2.3-alpha.3`，发送 1048595 字节普通文件（随附文本）和 0 字节空文件，并从会话中保存回设备。设备 Documents 落盘的两个文件与主机原件逐字一致（SHA-256 `e4fa69cb…f670`、`e3b0c442…b855`），上传分片为 1048576 + 19 字节，下载为 4 次 HEAD/GET 且均返回 200。外层中转只转发内层密文，没有明文业务请求，隧道中也未出现上传/下载路径、访问令牌或设备密钥明文（`direct`、`leaks`、`leakedCredentials` 恒为 0）。撤销设备密钥后，保存与发送都在中转鉴权处被拒绝，`hostAfterRevoke=0` 且上传/下载计数不再增加，界面显示红色「网关拒绝了访问，请核对令牌或设备权限。」并保留草稿。上传保存的字节证据与撤销后发送的拒绝分属两次夹具运行；首轮中断是夹具自带的测试超时到寿（DSH 子进程退出，App 收到 HTTP 503），延长夹具寿命后重跑，未改 E2EE 产品代码。

本轮未提交、未发布。真机、公网中转和正式发布签名仍需单独验收。
