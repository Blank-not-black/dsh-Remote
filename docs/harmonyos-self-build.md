# HarmonyOS 自构建与签名

[文档首页](README.md) · [旧版工程说明](../harmonyos/README.md) · [客户端模块](modules/11-harmonyos-app.md)

## 工程与产物边界

鸿蒙重写候选工程位于 `harmonyos-next/`，bundle 为 `com.dshremote.app`。当前开发版为 `0.6.27-rc.1`（`versionCode:6270`），目标 SDK `26.0.1`，兼容 SDK `6.1.0(23)`。旧版工程位于 `harmonyos/`，版本为 `0.6.26`（`versionCode:6269`），使用同一 bundle。

根 `npm run release` 与当前 GitHub release workflow 只处理现有发布产物。鸿蒙版本来自工程 manifest，侧载产物为 HAP。用 DevEco 构建后，可运行仓库的 HAP 检查脚本。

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

Android 发布脚本会保留已有的 `harmonyos` 对象。客户端只打开对应项目发布页，下载和覆盖安装由用户完成。按正常静态资源同步流程分发清单，公开发布和签名仍需单独授权。

### 覆盖旧版

准备与旧安装具有同一应用身份的候选 HAP，并核对候选版本码高于设备上的旧安装。使用 `hdc install -r` 保留应用沙箱，再启动客户端核对当前主机和旧地址。验收时记录旧包、新包的版本码、App ID 和签名渠道。用另一个测试包名可以做并装验证。[华为 Bundle Manager 工具说明](https://developer.huawei.com/consumer/cn/doc/harmonyOS-guides/bm-tool/)

HarmonyOS 7 无窗口模拟器以独立包名和 SDK 测试签名完成了覆盖安装验收。不同签名身份的候选包被拒绝，旧版本码保持 6269。相同签名身份的候选包覆盖至 6270，保留旧版沙箱，迁移后的主机能自动连接。SDK 也拒绝了改动后的已签名测试包副本。正式签名和覆盖升级仍需在目标华为真机用正式的签名材料验收。

## 真机验收

没有本地设备时，可通过 HarmonyOS 开发者中心的「质量和运维 → 云调试」申请系统版本满足候选包要求的真机。上传前先准备开发者签名的 HAP，只连接用于验收的隔离网关。云调试可用于安装和交互验证，物理相机、录音和系统推送按设备实际能力分别验收。[华为云调试指南](https://developer.huawei.com/consumer/cn/doc/App/agc-help-clouddebug-debugapp-0000002289629821/)

Push Kit 由项目管理员开通并根据签名方式更新 Profile。签名包安装后，在客户端「通知提醒」开启系统通知并检测「离线推送诊断」。HarmonyOS NEXT 的服务端调用使用 v3 接口和服务账号 JWT，服务账号私钥只交给获授权的发送进程。设备能取得令牌后再核对离线送达。 [开通推送服务](https://developer.huawei.com/consumer/cn/doc/harmonyos-guides/push-config-setting) · [服务端 JWT 指南](https://developer.huawei.com/consumer/en/doc/HarmonyOS-Guides/push-jwt-token/)

- 手机与平板布局、宽屏断点、分组展开、系统返回链路。
- 配对多地址、切换服务器/令牌、连接恢复、迟到响应隔离。
- 历史/实时消息、思考基线、图片附件、目标、停止生成与长按插队。
- 文件多根、中文/大文件分块、续传、SHA-256 与系统另存为。
- 插件中心的当前主机归属、确认/重试及配置生效提示。
- 通知授权、后台长时任务、峰谷提醒代理被拒后的回退。
- 系统深浅切换、ASR 麦克风授权与释放、侧载后台限制。

构建、验签和模拟器覆盖的结果按实际测试版本记录。发布验收还需记录目标真机系统版本、安装渠道和实际功能结果。
