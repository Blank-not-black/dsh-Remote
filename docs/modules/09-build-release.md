# 构建、同步与发布模块

[文档首页](../README.md) · [发布指南](../release.md) · [0.10.1 验收清单](../plans/0.10.1/README.md)


> 状态：现行流程
>
> 入口：`package.json`、`scripts/`

## 1. 模块定位

本模块负责把源码变成插件、Android APK、独立网关和发布元数据。它不负责业务功能，也不代表“构建成功”就等于“已安装/已发布”。

## 2. 代码结构

| 文件 | 作用 |
| --- | --- |
| `scripts/sync-plugin.mjs` | 同步前端、网关、统计、离线 Wiki 和匹配更新清单的 APK |
| `scripts/android-version.mjs` | 校验 Android 版本名和独立递增的版本码 |
| `scripts/prepare-version.mjs` | APK sync 前写入版本和更新信息 |
| `scripts/publish.js` | 复制 APK、计算 SHA-256、写 update/version |
| `scripts/sync-standalone.mjs` | 生成/同步独立插件仓库 |
| `scripts/release.mjs` | bump、构建、同步、commit、push、tag |
| `scripts/sync-central-announcements.sh` | 中央公告源同步 |
| `scripts/summarize-polls.mjs` | 反馈/投票数据汇总 |

## 3. 当前命令

```text
npm run check          语法检查 + tests/*.test.js
npm run sync-plugin    同步 public、gateway.cjs、统计和 APK
npm run build-app      准备版本 + Capacitor sync + Gradle APK
npm run publish        复制 APK、写更新元数据、同步插件
npm run build-bin      构建 Linux/Windows 单文件网关
npm run release x.y.z  bump + build + sync + commit/push/tag
```

## 4. 具体实现方式

`sync-plugin.mjs` 从 `public/` 复制指定文件与目录，生成 `gateway.cjs`、统计模块及离线 Doctor 知识库副本。只有根 `apk/dsh-remote.apk` 与 `public/update.json` 的 SHA-256 一致时才复制 APK。没有匹配的根 APK 时，已有插件 APK 会保留。

版本流从根 `package.json` 开始，写入 `packages/plugin/package.json`、`package-lock.json`、`public/version.json` 和 `public/update.json`。APK 构建前必须先写版本，否则 APK 内资源可能滞后。

`publish.js` 在复制前核对 Gradle 输出的包名、版本名和版本码。`release.mjs` 还会执行 Git 暂存、提交、推送和更新标签，普通验证任务不执行。

[构建与发布指南](../release.md)记录命令副作用、版本码、CI 顺序与独立分发核验。`release --dry-run` 会修改本地文件，`--no-build` 仍提交并推送，`sync-standalone` 会远端推送。Release CI 的 macOS Apple Silicon 任务执行全量检查、签名和启动冒烟。鸿蒙 HAP 单独构建。

## 5. 制作目的

- 保持 monorepo 源码、插件包和 APK 内前端的一致性。
- 让 git 源安装、npm 包、独立网关和 Android 版本使用同一版本来源。
- 把发布的不可逆动作集中到显式命令，避免把本地验证误当成正式发布。

## 6. 接口与数据契约

构建与同步的主要契约是：根 `public/` -> `packages/plugin/public/`，`gateway.js` -> `gateway.cjs`，根版本 -> plugin/package-lock/version/update 元数据，APK -> `apk/` 和插件 APK 副本。

## 7. 发布阶段边界

| 阶段 | 允许动作 | 默认不做 |
| --- | --- | --- |
| 修复/功能 | 改源码、测试、同步、门禁 | bump、commit、发布、安装 |
| RC 构建 | 递增 rc、构建、完整性校验 | 自动安装、正式 Release |
| 本地实装 | 安装指定插件或 APK、重启相关服务、核对版本/health | 代替正式发布 |
| 正式发布 | 用户明确授权后执行 release，核对 CI 和分发结果 | 未经授权的外部写入 |

## 8. 边界与禁止事项

- 不直接编辑 `packages/plugin/public/*`。
- 不用 `--no-build` 掩盖未同步的插件产物；no-build 也必须 sync。
- 构建 APK 使用 JDK 21；Gradle 用户目录由实际环境配置，脚本不强制项目 .gradle-home。构建后按该用户目录停止 Gradle，但保持 DSH Web/网关不受影响。
- RC、正式版、npm、GitHub Release、独立插件仓库和本地 profile 是独立结果，报告时分别说明。
- 不把访问令牌或部署凭据 写进命令、日志、文件或回复。

## 9. 测试与验收

- 源码修改至少执行 `npm run sync-plugin`、`npm run check`、`git diff --check`。
- RC 额外核对 APK 三份副本 SHA-256、APK 内 version.json、versionName/versionCode 和 Gradle 状态。
- 本地插件实装额外核对 profile 实际包版本、网关 PID/端口、`/health`、`events.mux/host`。
- 正式发布额外核对 CI、Release 资产、Latest/Prerelease、独立插件仓库和 npm。

## 10. 修改前检查清单

- 本次只需要同步，还是需要构建/安装/发布？
- 是否已累计更新说明，是否应递增 RC？
- 源码和插件副本是否可以用 `cmp` 验证？
- 是否有未提交用户改动需要保留？
- 外部写入是否得到明确授权？

## 11. 只读检查

- 预估下一版本码时直接调用 `releaseAndroidVersion()`，见[计算示例](../release.md#android-版本名和版本码)。核验分发包时按[构建来源](../release.md#按构建来源核验-apk)选择对应清单。
