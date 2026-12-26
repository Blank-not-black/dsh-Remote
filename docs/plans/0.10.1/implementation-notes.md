# Remote UI 主机接入验证

## 主机授权和撤销

以[主机监视器](../../../examples/remote-extensions/host-monitor/README.md)为例，离线预览只检查页面结构和示例数据。实际调用要求可信宿主先注册扩展，再由主机所有者为独立设备授权。

1. 用两个不同的测试设备密钥 A、B 访问同一测试主机。在主机端仅向 A 授予目标版本与上下文的只读采样权限。
2. 用 A 打开页面，记下页面编号和修订号。B 打开相同扩展应收到 HTTP 403。客户端重复提交旧修订号的授权变更时，应收到 HTTP 409，此时重新读取主机授权列表。
3. 读取最新授权列表，撤销 A 的规则。用 A 再次打开应收到 HTTP 403。用已失效的页面编号读取事件应收到 HTTP 404，客户端应停止订阅并清理页面。

授权只影响后续访问，无法收回设备已看到的内容。测试使用合成数据，避免发布真实主机上的敏感信息。

## 自动化验证

从仓库根目录运行 `node --test tests/extension-grants.test.js tests/remote-extensions-gateway.test.js`。查看[授权测试](../../../tests/extension-grants.test.js)和[网关联调测试](../../../tests/remote-extensions-gateway.test.js)，核对设备隔离、过期版本、只读访问和撤销后的行为。

[Remote UI v1](remote-ui-v1.md) · [导入与授权页面包](customization.md)
