# DSH 兼容性与验证边界

[文档首页](README.md) · [协议契约](modules/01-contracts.md)

## 适配策略

Remote 按探测到的接口与 `/health` 能力选择路径，不仅凭 DSH 版本字符串分支。版本标签用于说明已知适配场景，不能据此承诺某个未来版本或全部功能兼容。

| 上游形态 | 当前适配 |
| --- | --- |
| 旧 dot RPC 与 `events.mux/host` | 保留代理和双采集流路径 |
| generated slash RPC 与 `remote.mux` | 转换已知 RPC envelope，拆回客户端 mux/host 契约，读取主机 Cookie |
| DSH 0.1.5 历史/事件 | cursorless 思考快照、重试/结束、通用附件显示、V3 历史与统计游标 |
| DSH 0.2 队列/任务变更 | 归档回执、Inbox queue、job roster、持久投影中的子代理兼容路径 |
| DSH 0.2.2 | 历史与定时投递状态优先读 `session/events`，方法缺失时回退 `session/page`。图片仅从所请求会话的历史中确认引用后读取。独立分支可不带父会话字段。 |
| DSH 0.2.3 | 从 Host 的 `webserver/entry-url` 取得同源签名入口并兑换上游 Cookie。Desktop 浏览器交接使用 Host 鉴权并要求 owner。插件中心优先读取 Host 的 `profileContext`；0.9.2 起改善附件上传与 Plan 回执。 |

未知/失败的 flavor 探测保留 `unknown` 并重试；不能因为登录 Cookie 尚未就绪就永久认定 legacy。新接口失败只对已有、明确的适配表尝试回退，不发明 RPC。

客户端实时连接是下行流，应用层不发心跳；网关使用 RFC6455 Ping/Pong。`/health` 可响应不等于上游已认证或 mux/host 就绪。

普通会话的失败回合由主机 `conversationContinuation` 投影指定时，手机和桌面可直接继续生成。继续请求和有回执能力的普通发送都使用操作 ID 作为主机 `requestId`，断线后查询相同的回执。子代理页可读取原生 `agentTeam` 的任务、负责人和依赖，已展开的成员可直接打开只读记录。

## 回归与真实 DSH

`tests/dsh-015-compat.test.js`、`dsh-020-compat.test.js` 等包含本地回归。V3 Zstandard 断言依赖运行时原生 zstd，缺少时会跳过；Node 版本和上游格式能力需同时核对。

真实安装版测试需显式设置 `DSH_TEST_CLI_ROOT`，会在临时 HOME/profile 启动实际 DSH，再经 Remote 网关验证。费用插件测试另需 `DSH_TEST_INSIGHTS_ROOT`，技能测试需将 `DSH_TEST_SKILL_EXPLORER_MODULE` 设为技能插件入口的文件 URL。Desktop 管理测试需同一安装的 `DSH_TEST_DESKTOP_EXE` 和 `DSH_TEST_DESKTOP_CLI`。没有设置时的跳过不算真实 DSH 已验收。

[兼容性工作流](../.github/workflows/compat.yml)定期用 npm 已发布的 Remote 和最新 DSH 验证安装与挂载。面向 `dev` 的 PR 或手动运行可验证当前插件源码，宿主矩阵为 `0.2.1-rc.2`、`0.2.3-alpha.3`、`0.3.0-rc.2`、`0.4.0-rc.2` 和 npm `latest`。后三项另用本地模型桩验证附件消息完成一轮、落入历史、字节一致下载和跨会话拒绝。`0.4.0-rc.2` 使用 Node 24.22.3，另跑主机状态、队列和定时任务专项。

## 能力与平台限制

- 网关 `protocol.version` 当前为 1；各 capability 使用独立数值，`dshLifecycle` 按实际服务/启动配置动态计算。
- 旧网关没有 capability 字段时走兼容路径；新字段缺失不能直接拒绝所有连接。
- 独立设备密钥只授权明确控制路由；主机 DSH Cookie 与客户端 Remote token 分属不同认证边界。
- Windows Desktop 生命周期控制是实验能力，需要完整实例证据；服务不存在与服务权限错误不能混为一谈。
- Android 后台、安装与相机受系统权限和厂商限制。鸿蒙重写版的通知、长时任务、[内置皮肤](harmonyos-skins.md)与自定义皮肤有[独立验证范围](modules/11-harmonyos-app.md)。
- 图像输入依赖模型与 DSH 路由；`dsh-ui` 是[只读子集](dsh-ui-support.md)，不是完整上游插件浏览器运行时。

## 历史证据

0.10.1-rc.14 在 Windows 上用临时 Web profile 和 DSH `0.3.0-rc.4` 验证了主机挂载、会话与历史、设备授权、皮肤和 Remote UI。单独使用本地模型桩完成了会话附件上传与逐字节下载。复验方法见[测试指南](modules/10-tests-qa.md#隔离宿主与附件)。

DSH 0.2.1-rc.5（Remote 0.8.4-rc.2 时期）的本地兼容验收曾覆盖升级后临时 profile 的 RPC/实时通道、五个插件发布包、220 个冷会话及 Desktop 更新测试，并区分本机安装与公开发布状态。0.9.0 前的专项记录已整理移出仓库，这类结论只适用于当时组合。

2026-11-01 的三端与兼容性检查覆盖真实环境、已发布插件包隔离验证和 Linux 限制。任务看板 schema 与团队原生路由以当前源码为准，线上版本不能据此宣称已具备。

[历史索引](archive/README.md)保留当时的版本、测试、构建与实装结果。此前文档核对仅涉及源码；新的 profile、发布包和 Linux 结果以各次独立验收记录为准，Android/HarmonyOS 真机状态没有由旧报告自动确认。
