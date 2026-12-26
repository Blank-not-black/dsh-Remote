# 自定义页面示例

在仓库根目录运行以下命令，打包并检查「一周专注记录」。这些命令只处理本地文件。

```sh
node scripts/dshui.mjs pack examples/dshui/trends dist/trends.dshui
node scripts/dshui.mjs inspect dist/trends.dshui
```

[页面定义](trends/pages/main.json)自带一周示例数据，使用静态数据源。折线图显示每天的专注时长，柱状图展示与前一天的差值。展开「数据」可以逐项阅读。拖动目标滑块，画布上的竖线会移至新的目标。随手记只保留在当前页面实例中。

支持这些节点的主机可以向不同能力的客户端提供同一页面。缺少绘图能力时页面显示文字，系统选择减少动态效果时跳过入场淡入。详细用法见[绘图和数据更新](../../packages/plugin/skills/dsh-remote-extension-dev/references/protocol-v1.md#绘图和数据更新)。

[电脑速览](system/pages/main.json)使用系统数据源定时更新当前数据。若要接入自有数据，可以使用 `feed` 数据源，把图表的 `values` 绑定到 `remote.feed.samples`，由获准的本地插件通过 `publishPageData` 推送完整数据数组。页面不执行脚本，也不直接请求网络。更新包、回滚后仍要重新授权和打开页面。
