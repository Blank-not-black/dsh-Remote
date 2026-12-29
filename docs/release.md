# 构建与发布

[文档首页](README.md) · [开发指南](development.md)

对照 `scripts/release.mjs`、`build-app.mjs`、`publish.js`、`prepare-version.mjs` 及 `.github/workflows/release-build.yml`；基线 `0.7.4`。

## 候选版开发编号

同一轮内部构建使用 `x.y.z-rc.N-dev.M`。例如 `0.10.1-rc.5`（8119）之后的合并开发版是 `0.10.1-rc.1-dev.6`（8120）。同一轮后续开发包递增末尾的 M，重建同一版本沿用 Android 版本码。发布脚本、插件、锁文件、更新清单与 Android 新格式版本名保留完整后缀。

SemVer 将 `1-dev` 作为一个非数字标识。相同主、次、补丁版本下，它排在任意纯数字 RC 后面。切到 `0.10.1-rc.1` 或 `0.10.1-rc.6` 都会被视为降级。保留开发后缀直到正式版，或在下一轮选择经验证的更高版本。跨轮还要注意 `10-dev` 与 `9-dev` 按字典序比较。末尾单独的开发序号按整数比较，dev.10 高于 dev.9。不要用 `+dev.M` 排序，构建元数据不参与 SemVer 比较。

## 命令的实际作用

| 命令 | 动作与副作用 |
| --- | --- |
| `npm run sync-plugin` | 本地复制前端/网关/统计；已有 APK 时复制 APK |
| `npm run build-app` | 写版本元数据、Capacitor sync、Gradle `assembleDebug` |
| `npm run publish` | 本地复制 APK、写 SHA-256/update/version、同步插件；不发布 npm |
| `npm run build-bin` | pkg 打包 Windows/Linux 网关，含 `--no-bytecode --public-packages "*" --public` |
| `npm run sync-standalone` | 在临时目录生成独立插件仓库并推送；需要已有部署配置 |
| `npm run release <version>` | bump、构建、sync、`git add -A`、commit、push main、强制更新并推送 tag |
| `npm run release <version> -- --dry-run` | **仍写本地版本文件**，只是提前停止提交/推送；不是只读预览 |
| `npm run release <version> -- --no-build` | 仍 bump/sync/提交/推送/tag；保留旧 update/APK 等待 CI 构建 |

普通开发与文档任务不执行 release、standalone 推送或镜像同步。发布前枚举 `git add -A` 将包含的完整范围，并取得用户对该范围的明确接受；不要混入本机材料、凭证或不属于本次发布的改动。

## 内置 KaTeX

内置 KaTeX 的版本、上游出处和逐文件 SHA-256 记录在 `public/vendor/katex/upstream.json`，`README.md` 由脚本生成。默认只读核对内置资源、清单与插件镜像；`--from` 仅用于比较维护者解压的独立目录：

```sh
node scripts/katex-vendor.mjs
node scripts/katex-vendor.mjs --from <package/dist> [--version x.y.z] [--license <LICENSE>]
```

可与实际 DSH 前端对照；已安装 Desktop 可直接传公开的 `app.asar`，无需手工解包：

```sh
node scripts/check-dsh-katex.mjs <公开前端 dist/assets、vendor*.js 或 client.js>
node scripts/check-dsh-katex.mjs "<安装目录>/resources/app.asar"
```

`app.asar` 模式同时支持两代公开布局：旧版（如 Desktop 0.2.2-rc.5）的 `@deepseek-ai/dsh-web-frontend/dist/assets/vendor*.js`，和 Desktop 0.3.0-rc.1 起把 KaTeX 打进客户端包的 `@deepseek-ai/dsh-client-ui-primitives/lib/client.js`。目标文件按 asar 头部偏移在内存只读读取，核验条目 SHA-256 后只做文本扫描，不执行目标 JS；两代布局的 JS 证据合并判定，版本冲突按未知处理。

版本只取 JS 导出对象：`version` 字面量或常量绑定，且附近有 `render`、`renderToString`、`ParseError`、`SETTINGS_SCHEMA` 等渲染面证据。内嵌 CSS 的 `.katex-version:after{content:"x.y.z"}` 只是样式标记，不作为 JS 版本；只有 CSS 版本时返回未知。差异只报告、未知不猜、不自动降级；退出码 0 同版、1 异版、2 不确定，不必为追随 DSH 混合包而降级内置 KaTeX。

更新只接受本地官方 `katex-x.y.z.tgz`，必须显式给出版本和独立从官方 registry 获取的期望 SHA-512 SRI（如 npm `dist.integrity`）；不能用本地 tgz 自算摘要回填冒充可信来源。脚本先核验 tgz 字节与 SRI（严格 base64/64 字节），再用系统 `tar -xOf` 只读固定条目，核对 `package.json` 名称/版本、JS 版本、CSS 字体引用、字体签名和 `package/LICENSE`；SHA-1/SHA-256 从同一 tgz 自动计算。不会联网、把归档整体解压到磁盘或执行来源 JS：

```sh
node scripts/katex-vendor.mjs --tgz katex-x.y.z.tgz --version x.y.z --integrity sha512-... --write
npm run sync-plugin
node --test tests/katex-vendor.test.js
```

写入先落暂存目录并整体替换；校验失败、父路径链接/junction、JS 与 `package.json` 版本不一致时都不替换旧文件。该同步脚本按目录合并覆盖；若上游删除了字体，按核对报告清理镜像中的旧文件。发布前仍执行 `npm run check`。

## RC 准备与版本流

版本格式为 `x.y.z` 或 `x.y.z-rc.N`，N 为正整数。先 RC 构建与真实设备验收，再正式发布。

1. 更新根 `package.json` 的 `version/updateNotes` 与插件版本、lockfile 根版本。
2. APK 构建前 `prepare-version.mjs` 生成 `public/version.json/update.json`；不要把旧 APK 标为新版本。
3. `npm run build-app` 完成后运行 `npm run publish`，得到对应 APK 哈希与插件副本。
4. 执行源码门禁、同步一致性与产物核验。需要本地 tgz 时在插件目录执行 `npm pack`，不对外发布；若只供 Desktop 安装且尚未构建 APK，应从排除 `apk/` 的临时副本执行 `npm pack --ignore-scripts --pack-destination dist`，并确认包内没有 `package/apk/`，避免把上一版 APK 标成新版本。
5. 核对 APK manifest 与内嵌 version/static 文件，记录 Android 真机结果；独立二进制需下载/运行验证，构建成功不能代替启动验证。

APK 常用路径：`android/app/build/outputs/apk/debug/app-debug.apk`、`apk/dsh-remote.apk`、`packages/plugin/apk/dsh-remote.apk`。三者内容哈希应一致。APK 不放进 `public/`，避免被再次打入 App assets。

Android versionName 将 RC 连字符转换为点；versionCode 独立保存在根 `package.json` 的 `androidVersionCode` 中，不按语义版本分槽，当前基线以该字段为准（0.9.3 为 `8091`，0.9.4-rc.1 为 `8092`，0.9.4-rc.2 为 `8093`，0.9.4-rc.3 为 `8094`，0.9.4-rc.4 为 `8095`，0.9.4-rc.5 为 `8096`，0.9.4-rc.6 为 `8097`，0.9.4-rc.7 为 `8098`，0.9.4-rc.8 为 `8099`，0.9.4-rc.9 为 `8100`，0.9.4 为 `8101`，0.9.5-rc.7 为 `8108`，rc.8 为 `8109`，rc.9 为 `8110`，rc.10 为 `8111`，0.9.5 为 `8112`）。`release.mjs` 在目标版本变化时将计数加一，同版本重试/重建保持原值；构建、CI 和插件同步不额外消耗计数。Gradle 调用 `scripts/android-version.mjs` 校验版本与计数，缺失、非整数、非正数或超过 2100000000 均失败。禁止通过手动降低计数发布旧包。

独立构建并交付安装的本地 RC 同样占用版本码，不能只记录 GitHub/npm 已发布版本。即使开发源码仍保留上一正式版本号，也须把已使用的最大版本码回写开发分支，为下一次版本切换预留递增基线；不要据此更改旧 APK 或其更新哈希。每次独立 RC 交付后都要重新确认并回写基线。

设备树升级与中转迁移验收使用 0.10.1-rc.11（8145），接续 8144。详见[升级与验收说明](plans/0.10.1/upgrade-rc11.md)。

0.10.1-rc.12（8146）接续 8145。验收时使用同一部管理手机核对两台已配对的局域网电脑，分别检查同树同步、跨树整合、授权不足提示和已有名额分配。见[中转办理与设备树整合](usage.md#android-应用内办理)。

0.10.1-rc.13（8147）接续 8146。验收旧版授权的本机确认、原资格绑定、独立设备树合并、名额激活和 Web 与 Desktop 共存。已明确选择的普通或受限角色保持不变。

0.10.1-rc.14（8148）接续 8147。验收主机切换失败、只读缓存与权限拒绝、设备树和中转分配入口，以及手机和平板侧滑手势。

侧栏工作区文件上传的本地候选版使用 0.10.1-rc.10（8144），接续 8143。候选 APK 和更新清单仅在独立构建目录中生成。

合并后本地联调用 0.10.1-rc.9（8143），从竖屏验收包 8142 覆盖升级。悬浮窗、版本公告和中转实时预览只取源码，重新生成网关和插件副本。鸿蒙独立维护 0.6.28-rc.5（6277）。本地构建不代表已安装、部署或发布。

竖屏页面本地验收使用 0.10.1-rc.8（8142），从 rc.4（8138）覆盖升级。8139 至 8141 已分配给其他独立验收任务。此编号不表示已经对外发布。

0.10.1-rc.4 使用 8138，从公开 rc.3 的 8137 覆盖升级。同版本重建沿用 8138。开发分支的根包、锁文件、插件和两份 `public/version.json` 需要一致，否则网关会以旧版本启动。安装包及 `update.json` 只在独立候选目录中配套生成，候选版不得覆盖开发分支上的正式更新清单。对外发布 RC 时需另行确认 `next` 标签。

准备 0.10.1-rc.3 时，已安装的 0.10.1-rc.4-dev.13 用到 8136，rc.3 使用 8137。把目标版本和版本码一起记录到源码，锁文件与插件同步版本，同版本重建沿用该计数。在独立构建目录执行 `npm run build-app` 和 `npm run publish`，保留开发分支原 APK 和 `update.json` 的对应关系。后者会先核对 Gradle 输出中的包名、版本名和版本码。同步插件时，根目录中与清单 SHA-256 不匹配的 APK 会跳过。

从 0.10.1-rc.2 可以正常检测 rc.3。旧的 0.10.1-rc.N-dev.M 客户端按预发布标识比较，会把内测版排在同一基础版本的普通 RC 之后。内测用户需手动覆盖安装 rc.3 并同步更新电脑插件，无需卸载或清除数据。

例如连续发布 rc.9 → rc.10 → 0.8.0 → 0.10.0 → 1.0.0，版本码依次为 8009、8010、8011、8012、8013；若 rc.9 直接进入正式 0.8.0，则为 8010。不存在次版本两位数、补丁或 RC 次数跨槽的问题。已公开附件不重写；applicationId、侧载签名和存储键保持原样。仍须在设备上验证从公开 rc.9 覆盖安装后连接配置、缓存及后台开关保留。版本码和签名核验不能代替系统安装器实测。规则依据 [Android 版本管理说明](https://developer.android.com/studio/publish/versioning)，回归为 `tests/android-version.test.js` 与 `tests/release.test.js`。

## 正式发布与 CI

日常改动先在 `dev` 集成并验收，再由维护者通过 PR 合入 `main`。实际发布必须从 `main` 执行；脚本会在写版本文件和构建前拒绝其他分支或 detached HEAD。`--dry-run` 不受此分支限制，但仍修改本地版本文件。发布后把 `main` 的版本与产物提交合回 `dev`，避免下次开发使用旧元数据；紧急修复也需回同步。

`checks` 在 `main`/`dev` 的 push 和目标为这两个分支的 PR 上执行 Linux 全量检查；`windows-files`、`macos-files` 的 push 同样覆盖两条分支，保留现有 PR 检查。macOS 检查与构建固定使用 `macos-15`（Apple Silicon），避免将于 2026-11-02 退役的 `macos-14`；不使用 Intel 标签执行 arm64 冒烟。`compat` 仍验证 npm 已发布插件，不能作为当前 PR 源码的安装证明。新增工作流需提交推送后才在线生效。

只有明确授权发布时才执行：

```sh
npm run release <version>
```

与 CI 一致，`packages/plugin/public/app.js` 和 `packages/plugin/public/index.html` 只同步到分发包，若已暂存则停止发布。脚本提交其余非忽略变更，推送 `origin main`，使用 `tag -f` 与强制推送 tag；没有自动替用户选择分支或判断全部改动是否应发布。已有 tag 的替换也需要符合用户接受的发布范围。

CI 先等待 Windows 文件专项门禁；随后 Node 22/JDK 21 环境执行安装、插件同步一致性、Android 构建、本地 publish 和 Windows/Linux 二进制构建，并在上传前启动 Linux x64 网关，核验进程、静态资源与正常退出。macOS 任务复用 `macos-build.yml`：在 Apple Silicon runner 上先执行全量 `npm run check`，再下载相同 APK 与版本元数据、构建 arm64 网关，完成 ad-hoc 签名、验签和隔离启动/静态资源/关闭冒烟。所有平台成功后，发布任务汇总资产、同步插件，再执行独立插件仓库同步、SHA256SUMS、GitHub Release 和 npm 发布；macOS 失败会阻止发布。本地全量门禁仍不能省略，CI 不替代用户真机与完整 DSH 集成验收。独立仓库同步位于 Release 上传之前，失败可能阻塞后续步骤；npm 在资产上传后执行，npm 失败不撤销已上传资产。

主发布工作流资产为 `dsh-remote.apk`、`dsh-remote-linux-x64`、`dsh-remote-win-x64.exe`、`dsh-remote-macos-arm64` 和 `SHA256SUMS.txt`。macOS 目前仅 Apple Silicon，产物未做 Apple 公证；首次运行见[安装指南](getting-started.md#独立网关)。`macos-preview.yml` 保留手动预览入口，复用相同的 macOS 构建与验证步骤，发布到独立预览 tag。Intel Mac 可使用 npm 插件或 Node.js 源码方式；鸿蒙预览附件见下节。工作流修改需要提交、推送后才在线生效。

RC 标记为 prerelease，npm 用 `next`；稳定版用 `latest`。若精确 npm 版本已存在，CI 跳过发布，这不自动证明 dist-tag 正确。

用户明确要求 RC 发布到 latest 时，可在该次发布期间将仓库变量 `RELEASE_CHANNEL` 设为 `latest`；现有工作流会将 GitHub prerelease 设为 false，并使用 npm latest。完成后恢复原变量状态，避免影响后续普通 RC。另需读回 GitHub `/releases/latest` 和 npm dist-tag，不能只看 CI 成功。

用户指定移除过时的 npm `next` 时，将 `RETIRED_NEXT_VERSION` 设为待移除的精确版本。CI 发布成功后再次确保目标版本绑定到所选通道，仅在 `latest` 发布且当前 `next` 仍指向该精确版本时移除 `next`；若已指向其他版本则保留。完成后清除这次临时退休版本变量，保留用户明确要求的 `RELEASE_CHANNEL` 状态。此操作不撤销历史 npm 包版本。

`public/build.json` 的构建标识以源码内容计算，文本统一为 LF、路径统一为 `/` 后排序，保证 Windows 本机构建与 Linux CI 的插件同步检查一致。

## v0.9.4 鸿蒙开发预览附件

仅主项目正式标签 `v0.9.4` 附带 `dsh-remote-harmonyos-0.6.27-rc.2-unsigned.hap`。附件来自本地 DevEco release 构建，独立版本 `0.6.27-rc.2`（6271）。CI 只核验和分发这份未签名 HAP。普通真机不能直接安装，开发者可参考[自构建与签名](harmonyos-self-build.md)。

1. 用 `scripts/check-harmonyos-hap.ps1 -AllowUnsigned` 核对签名状态为 `unsigned`、包名、版本和 API。已验收产物的 SHA-256 固定在 `scripts/harmonyos-preview.mjs`。重构建的文件即使同版也需重新核验。
2. 在发布工作树把已核验文件放到 `release-assets/v0.9.4/dsh-remote-harmonyos-0.6.27-rc.2-unsigned.hap`。将此文件列入发布前的完整变更清单，获准后随正式发布提交进标签。不要带入开发者证书、APP 或其他构建目录。
3. 本地正式发布在改版本前检查附件，CI 在独立仓库同步前复核。缺文件或摘要不符均停止。核对 GitHub 与 Gitee 的附件、Release 说明和 `SHA256SUMS.txt`。其他标签不带此附件。
4. 不将预览包写入 `public/update.json` 的 `harmonyos` 对象，也不打入 npm 插件。发布签名版按鸿蒙独立版本和分发渠道另行处理。

## 发布后独立核验

| 分发面 | 至少确认 |
| --- | --- |
| 本地/Git tag | 版本、实际提交、tag 指向与接受范围 |
| GitHub | CI 状态、Release prerelease/latest、资产可下载及 SHA256SUMS |
| npm | 精确版本、dist-tag、tarball 内容与 registry integrity |
| 独立插件仓库 | 实际推送版本与文件读回 |
| Gitee | 代码与 release 附件分别读回；未同步须单独报告 |
| 实际 profile/设备 | 若明确要求安装，先备份，再安装/重启，核对真实版本、health、双事件流和 UI |

Gitee 由本地 `scripts/sync-gitee-code.sh` 与 `sync-gitee-release.sh` 在 GitHub 发布后单独执行，需要已有 `GITEE_TOKEN` 环境配置；不要输出凭证。脚本会做远端写入与发布记录维护，执行前读当前脚本。附件配额不足时按明确接受的保留范围处理旧版本，不把 GitHub 成功当作镜像成功。
