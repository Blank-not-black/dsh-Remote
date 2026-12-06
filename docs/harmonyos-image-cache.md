# HarmonyOS 图片缓存按主机隔离

[文档首页](README.md) · [客户端模块](modules/11-harmonyos-app.md) · [自构建指南](harmonyos-self-build.md)

本文说明 `harmonyos-next`（ArkTS 重写端）会话图片磁盘缓存的**按主机隔离**设计：目录布局、旧缓存迁移、移除主机的清理语义、并发与失败处理，以及尚未覆盖的事项。改动落在 `services/CacheUsageFormat.ets`（纯函数）、`services/ChatImages.ets`（文件 IO）与 `pages/Index.ets`（`openImage` / `removeHost`）；纯逻辑由 `tests/harmonyos-image-cache-host.test.js` 在 Node 中擦除类型后直接执行。

## 背景与目标

旧版图片缓存是 `<cacheDir>/chat-images` 下的全局扁平目录：所有主机的图片混在一起，移除某个已保存主机时不会清理它留下的缓存图片。目标：

1. 每个已保存主机一个独立目录，互不覆盖；
2. 移除主机时自动、尽力而为地清掉该主机的图片缓存，且不影响其它主机；
3. 旧扁平目录里的存量文件一次性迁走，不阻塞预览、可重入、失败可重试、不重复搬；
4. 「本地数据」页的图片缓存统计与清理口径不变（所有主机合计为「图片缓存」一类）。

主机标识使用 `ConnectionStore` 的 `HostProfile.id`（`newHost()` 生成的随机 UUID），不是地址或令牌——同一主机换地址/换令牌后缓存仍然续用，而地址或令牌本身永远不参与目录命名。

## 目录布局与命名

```
<cacheDir>/chat-images/            ← 旧扁平根目录（只读迁移源 + 残留清扫，不再写入新文件）
<cacheDir>/chat-images/<hostKey>   ← 每个已保存主机一个目录
<cacheDir>/chat-images/<hostKey>/<sha256-64hex>.img   ← 内容寻址的缓存文件（与旧版同名同格式）
```

- **hostKey 派生**（`CacheUsageFormat.ets` 的 `hostCacheKey`）：`sha256('dsh-remote/chat-images/host\n' + trim(hostId))` 的前 24 位小写 hex。目录名不含地址、令牌、note 等任何明文；空串、超过 128 字符或含控制字符的 hostId 返回 `''`，调用方降级为不缓存（每次直接向主机取图）。
- **路径构造**（`imageCacheDirectoryFor`）只接受 `hostCacheKey` 产出的 24 位 hex 形状（`imageCacheHostDirectoryName` 校验），任何其它字符串（含 `../` 穿越）都返回 `''`，不会拼出路径。
- **文件名**沿用 `cacheImageFileName`：附件 id（`sha256:<64hex>`）→ `<64hex>.img`。`imageCacheEntryName` 反向识别这一形状；扫描、统计、清理、迁移都只认这个名字模式，目录里的陌生文件一律不动、不数。
- 每个主机目录独立执行既有上限：单文件 3 MiB（`MAX_VIEW_IMAGE_BYTES`）、合计 64 MiB / 200 项 / 30 天未用淘汰（`imageCacheTrimPlan` 复用 `cacheTrimPlan`）。

## 读写路径

`pages/Index.ets` 的 `openImage()` 以 `hostCacheKey(this.activeHostId)` 派生 hostKey 后：

- `readHostCachedImage(cacheDir, hostKey, attachment)`：只在本主机目录找。命中且校验（大小、字节数、魔数/媒体类型）通过才返回；任何异常（含文件在清理/迁移/系统回收中消失）都返回 `undefined`，现有代码回退向主机取图，不会抛到 UI。
- 未命中 → 向主机取图 → `rememberHostChatImage(cacheDir, hostKey, attachment, data)` 写入**本主机目录**（先校验格式与大小，`mkdir` 后写文件、`fsync`，再对本目录跑修剪）。写入失败一律吞掉：缓存只是加速，不能影响看图。
- 旧的全局 `readCachedImage` / `rememberChatImage`（扁平写入路径）已删除，代码层面不可能再向扁平根目录新增文件。

`openImage` 原有的 generation 守卫保持不变：每次打开递增 `imageGeneration`，每个 `await` 之后核对，切图/关图后迟到回包直接丢弃。

## 旧缓存迁移（一次性）

**触发**：首次按主机访问图片缓存时（`readHostCachedImage` / `rememberHostChatImage` 内部调度）。fire-and-forget，不阻塞预览。

**方案**：选 **(a) 原子 `fileIo.rename` 迁入当前活动主机目录**，而非 (b) `chat-images/legacy` 中立桶。理由：

- 内容寻址意味着"误归属"没有实际泄露——文件名就是内容的 SHA-256，另一个主机只有拥有同一附件 id（即同一内容）才会读到它；
- 迁入主机目录后，旧文件立即进入正常生命周期：受 64 MiB / 200 项 / 30 天修剪约束，且随该主机移除一起清理；而 (b) 的 legacy 桶既不修剪也不能被"移除主机"触达，只能等用户手动清理，会成为永久滞留的隐私残留；
- rename 单文件原子，失败时源文件留在原地，天然满足"可重试、不重复搬"。

**计划与执行**（纯函数 `imageCacheMigrationPlan` 产出计划，`ChatImages.ets` 执行）：

- 逐个扫描扁平根目录里的 `<64hex>.img`：目标主机目录已有同名文件 → `drop`（unlink 旧副本，保留新副本，内容一致）；否则 → `move`（rename）。
- 非法名（不符合 `<64hex>.img`）一律忽略不动；输入重复名去重。
- 单次迁移最多 `IMAGE_CACHE_MIGRATION_MAX_STEPS`（1000）步，超出的合法文件留待下次访问重试——旧版修剪后扁平目录最多约 200 项，1000 是防御性余量。
- 串行执行（单一 promise 队列），并发触发不会重复搬；每次执行前重新列目录，源已消失（并发/系统回收）自然跳过。
- 迁移彻底完成（扁平目录无合法残留）后在进程内标记该 hostKey，之后的访问不再重复扫描；失败或有剩余则不标记，下次访问自动重试。**幂等**：任何一步失败后重跑计划，已搬走的文件不再出现在源列表里。
- 竞态：`rememberHostChatImage` 与迁移同时写同一附件名时，两者内容按构造一致（附件 id 即内容摘要），rename/写覆盖不产生正确性问题。

## 移除主机

`removeHost(id)` 在既有清理（历史缓存、提醒、回执等）之后：`hostCacheKey(id)` → `clearHostImageCache(context.cacheDir, hostKey)`——逐文件 unlink 该主机目录内的缓存图片，然后尽力 `rmdir` 空目录。特点：

- 目录不存在、文件已被系统回收都不报错；全程不 reject。
- fire-and-forget（`void`），不 await、不阻断移除流程的其余步骤。
- 只动该 hostKey 的目录：其它主机目录、扁平根残留（迁移窗口期外不属于任何已移除主机）一概不碰。

## 统计与清理口径

「关于 → 本地数据」页不变：`CacheUsage.ets` 的 `scanCacheUsage` / `clearImages` / `clearAll` 仍聚合为一个「图片缓存」类别。聚合范围升级为**所有主机目录 + 扁平根残留**：

- `imageCacheUsage`：遍历 `chat-images` 下所有 24-hex 主机目录与扁平根，只统计 `<64hex>.img`。
- `clearImageCache`：清扫上述全部位置，并尽力删除空的主机目录。迁移窗口期没被搬走的残留文件由此回收。
- 分类文案无需变化，`CacheCleanupPage.ets` 未改动。

## 并发与失败处理汇总

- 系统随时可回收 `cacheDir`：所有 API 把"目录/文件消失"当作空缓存或未命中，静默降级。
- 读图途中文件被清理/修剪/迁移：stat 或 read 失败 → `undefined` → 向主机取图，不抛 UI。
- 迁移与清理不持有任何锁：隔离靠目录划分与内容寻址，而非互斥。
- 写缓存失败（磁盘满、权限、系统回收）吞掉；预览始终成功。

## 验证边界与未覆盖项

- `tests/harmonyos-image-cache-host.test.js`（Node 擦类型执行纯逻辑 + 源码级断言）覆盖：hostKey 稳定性/非法输入/不含明文、目录隔离与路径防穿越、按主机修剪计划、迁移计划（冲突/非法名/重复/上限/幂等/无效输入）、SHA-256 标准向量与 `node:crypto` 对照；源码断言 `removeHost` 调用了主机图片缓存清理、`openImage` 传 hostKey、`ChatImages.ets` 不再向扁平目录写新文件、`CacheUsageFormat.ets` 零 import 可被 Node 执行、运行时依赖保持为空。
- **未验证**（需模拟器/真机）：系统回收 `cacheDir` 后迁移与修剪的重试行为；rename 在真机文件系统上的原子性表现；多主机长期使用下目录数量与统计扫描耗时。
- **已知取舍**：每主机上限未按主机数分摊——N 个活跃主机的图片缓存合计上限约为 N×64 MiB（cache 目录本就可被系统整目录回收，「本地数据」手动清理兜底）；24 位 hex 目录名的碰撞概率在任意现实主机数下可忽略，未做碰撞检测；迁移把旧文件归属到首个触发迁移的主机，若该主机随后被移除，其余主机的旧缓存副本一并消失（内容寻址，重新查看时自动重新拉取，仅多一次流量）。
