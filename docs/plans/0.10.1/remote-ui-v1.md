# Remote UI v1 实验协议

[协议校验器](../../../packages/plugin/remote-ui-protocol.mjs)定义允许的清单、页面、动作和预算。[主机运行时](../../../packages/plugin/remote-extensions.mjs)保存页面实例和回执。以下接口使用 `/remote/api/extensions/` 前缀。

| 请求 | 用途 |
| --- | --- |
| GET list、manifest | 按设备权限发现可用扩展，核对协议版本和能力 |
| POST render | 创建绑定当前设备、扩展和上下文的页面，返回快照 |
| POST action | 提交页面声明且设备获准执行的方法 |
| GET events、status | 按修订号接收变更，按请求编号查询结果 |
| GET resource | 读取清单和授权共同允许的资源 |
| POST close | 释放页面并停止等待 |

## 状态和权限

- 网关从已验证凭据确定设备范围和只读状态。客户端不能自行指定设备权限。第三方扩展按版本、上下文、方法和资源核对授权。
- `set` 只能改页面本地状态。插件扩展的 `call` 还需通过宿主授权。界面未支持的组件应显示替代内容，绝不执行第三方前端脚本。
- 回执与页面增量可以乱序。按页面修订号应用增量，出现缺口时重新获取快照。请求超时后保留编号并查询结果，避免自动重发写操作。页面关闭或宿主重启后，内存中的回执可能已不可查，此时应核对业务记录。
- 离开页面、切换主机和设备后取消当前订阅，忽略过期响应。扩展能力独立于聊天中的只读 [DSH UI](../../dsh-ui-support.md)。

## RC3 的图形能力

- `LineChart` 和 `BarChart` 使用数值数组 `values`，可附等长的 `labels`。需要看清每个数据点时可展开文本明细。允许负数，柱状图始终包含零刻度。
- `Canvas` 使用固定坐标和矩形、圆、线段三种指令，由 WebUI 创建 SVG。包内不能写入任意 SVG 或 JavaScript。每幅图最多 64 个数据点或图元，单页最多 8 幅图、256 个数据点或图元。
- 图形可在首次进入时淡入，时长为 100 至 800 毫秒。系统要求减少动态效果时跳过。更新同一页面时尽量恢复滚动位置、输入焦点与展开状态。该行为不提供跨版本静默换包。

## 本地验证

```sh
node scripts/remote-extension-dev.mjs validate examples/remote-extensions/host-monitor
node scripts/remote-extension-dev.mjs preview examples/remote-extensions/host-monitor --fixture normal --out monitor-preview.html
```

预览只读取示例数据和声明式页面，使用模拟回执。真实设备上的授权、方法调用和网络恢复需另外验证。[示例](../../../examples/remote-extensions/host-monitor/README.md) · [页面包使用指南](customization.md)
