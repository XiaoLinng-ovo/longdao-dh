# 资源中心第一期实施与验收

日期：2026-11-19。

## 交付范围

本期是归档与查询的后端基础，不包含三分类画廊页面。保留旧资源中心、旧素材媒体接口与旧保存返回字段，没有改动本期范围外的前端。

| 能力 | 本期状态 |
| --- | --- |
| 图片 / 视频素材 / AI视频资源索引 | 已接入，分别为 image / video / ai-video |
| 个人来源、个人标题、隐藏状态 | 数据结构与读取隔离已完成；管理界面与隐藏/恢复 API 留待第五期 |
| 图片、视频上传归档 | 已接入现有登记事务；不复制文件 |
| 收藏、手动保存 | 已接入；同视频多来源合并，取消收藏不删除上传或其他人的来源 |
| 最终生成成片 | 仅收 product-video / batch-fission 的最终视频，按资产保留版本与变体 |
| 公共素材 | 每次查询重新验证权限；核验为同一存储对象的本空间引用与公共原视频可合并 |
| 独立喜欢、选品快照图片 | 仅预留 video_likes / selection_snapshot_items 表，尚未接入业务 |
| 历史数据 | 仅 dry-run，不做实际补录 |
| 三分类画廊、3500ms 保存提示 | 第二期及后续各来源接入时交付，本期未实现 |

## 数据与归档

迁移文件：apps/server/migrations/postgres/0077_resource_center.sql。本地已应用，重跑迁移命令无待执行迁移；其他环境仍须先部署迁移再启动新版服务。

- resource_items 保存业务资源，不复制 assets 或 storage_objects。
- resource_item_sources 保存当前用户的归档原因。workspace + user + 来源类型 + 来源 ID + 槽位保证幂等；同资源可有上传、手动保存、收藏与生成等多个原因。
- resource_user_state 保存个人重命名与隐藏状态。后台重同步不清除隐藏，明确的主动保存可恢复。
- 仅归档用户上传的独立 image/video，排除 thumbnail、audio、source_asset_id 处理副本；生成归档仅收最终任务关联的非空就绪视频。
- 外链收藏允许作为待入库资源存在；收藏与查询不会隐式下载、创建视频下载批次或调用生成服务。
- 上传、收藏和手动保存的资源关系与原业务一起提交，索引失败不会留下“业务成功但未保存资源”的错误成功响应。

## 查询接口

均要求登录，使用当前工作空间与当前用户上下文，沿用平台标准 data 响应封装。

| 方法与路径 | 返回 |
| --- | --- |
| GET /api/v1/resource-center/items | items、total、pageInfo.hasMore / nextCursor |
| GET /api/v1/resource-center/summary | categories、statuses、total |
| GET /api/v1/resource-center/items/:id | 与列表相同的资源投影；不可见返回 404 |

列表可用参数：category、q、source、status、productId、snapshotId、from、to、sort、cursor、pageSize。默认 pageSize=24，最多 100；sort 为 newest 或 oldest。like/snapshot 来源筛选和 snapshotId 当前尚无对应增量业务数据。

游标使用个人保存时间与资源 ID，保留数据库微秒精度。total 不因翻页减少；列表与计数在同一只读一致性事务中查询。客户端改变筛选或排序时应清空游标。

资源返回来源集合、个人名称、规格、favorite、liked、状态和 permittedActions。liked 当前固定 false，独立喜欢将在第三期接入。状态为 ready / pending / processing / failed / unavailable；ready 依据数据库，不在列表中逐条请求对象存储，预览和下载仍由原媒体接口校验实际文件。

列表、详情与统计共用权限规则：个人来源、未隐藏、本空间资产、公共目录当前授权、生成创建人及输出关联。收藏关系不扩大原媒体访问权限，不返回其他空间资产 ID，不向仅手动保存视频的同事暴露原私有生成任务入口。

## 保存回执

原图片/视频登记、视频素材创建、收藏与手动保存成功响应新增以下字段，旧字段保持不变：

```json
{"resourceCenter":{"saved":true,"itemId":"<resource-item-uuid>"}}
```

被排除的文件类型返回 saved=false、itemId=null。第二期前端据此在实际提交成功后显示保存提示，不能仅因点击或发出请求就提示成功；外链收藏必须补充原视频待入库语义。

## 成片索引补偿

最终成片落库时用 savepoint 尝试归档。若仅索引失败，保留已经生成的资产和版本，持久化 resource-center.generation-index.requested 事件，不回滚并重新执行付费生成。

定时巡检每 30 秒扫描到期事件，单次最多 20 条；无需 Redis。队列消费也复用同一修复入口。按事件行锁串行处理，遵守 available_at 退避，失败最多 5 次后进入 dead，错误信息只记录截断后的错误代码。重复消费不能把 deferred / dead 事件标为 published。永久失败当前需运维排查，面向管理员的对账与手动修复入口留待第五期。

## 历史预检

```powershell
node --env-file=.env --import tsx scripts/resource-center-backfill.mts --dry-run
# 可增加 --workspace-id=<uuid> 限定空间
```

本轮本地结果：generation 23、manual 1、upload 22；归属不明资产 222；待后续处理快照 3；writes=0。来源统计不等于相加后的去重卡片数，这些数字也不表示历史资源已出现在新索引里。

预检仅基于成功审计、个人收藏和最终任务创建人确定候选归属；归属不明资产不分配给任何用户。脚本明确拒绝 --apply，不会修改快照、收藏、旧文件或个人隐藏状态。

## 验收记录

- npm run typecheck:server：通过。
- 资源中心、旧保存兼容、图片上传集成回归：24 项通过，无失败或跳过。
- 公共素材引用与 Outbox 基础设施回归：13 项通过，无失败或跳过。
- 实际成片 worker 与本地 FFmpeg 回归：1 项通过；模型与媒体服务均为本地模拟，不调用真实付费服务。
- git diff --check：通过；已有工作区的 CRLF 转换警告不属于空白错误。

共 38 项检查，按 Node 测试运行器统计，包含父测试。新增覆盖个人隔离、多来源合并、并发幂等、公共授权撤回、微秒游标、隐藏保持、只读预检、索引故障补偿、重复消费退避、最大重试以及真实成片自动归档。测试使用临时数据库；Outbox 既有基础设施测试在原数据库内用回滚事务隔离。

没有执行浏览器验收，因为本期未修改页面。不能以本期后端通过认定三分类画廊、Toast 或六类来源全部完成。

## 下一期

第二期将接入本期接口，完成三分类卡片画廊、筛选分页、图片/视频上传弹窗、预览下载、空状态与失败状态，并新增 3500ms 自动消失的保存提示。第三期接入独立喜欢与快照商品图片；第四期接入生成中状态与继续创作；第五期处理历史实际补录、个人管理、性能与受控切换。
