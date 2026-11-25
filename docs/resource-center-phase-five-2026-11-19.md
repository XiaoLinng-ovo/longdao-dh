# 资源中心第五期实施与验收记录

日期：2026-11-19。状态：代码、本地验收及默认运营空间受控补录完成；其他工作空间和生产发布未自动执行。

## 1. 个人管理与权限

- 增加个人重命名、移出和恢复；资源范围可在我的资源与已移出之间切换。移出只写 resource_user_state，不删除原文件，也不取消喜欢或收藏。
- 批量操作最多 100 个唯一资源 ID，前端选择与服务端双重限制；移出前确认，支持部分成功和失败 ID，不把失效来源误报为成功。
- 名称最长 200 字、空白校验、仅对本人覆盖；共享资源和其他成员的名称不受影响。
- 个人写操作沿用 writerRoles，后端只读 reviewer 返回 403，前端隐藏写入口。列表、统计、详情、状态查询和批量操作均复用个人来源授权。
- 隐藏详情须显式 visibility=hidden；默认详情及保存状态查询不泄露已移出项。下载前重取详情校验授权。
- 后台同步、任务成片补归档和历史补录不取消个人隐藏；隐藏活动任务时，后续首次归档成片继承隐藏，用户显式恢复后不被再次隐藏。
- 重命名、移出、恢复和补录记录审计；批量提交具有前端同步锁，避免快速连点并发操作。

## 2. 历史补录与对账

脚本：scripts/resource-center-backfill.mts。默认只读 dry-run；apply 必须指定一个 workspace-id，单次 1 至 1000 个候选，默认 200，支持 after 游标断点继续。候选数不等于输出卡片数：一个任务可带多个最终版本。

补录只接受审计可证明的上传/手动保存、当前有效的个人喜欢/收藏、本人最终任务及已固化快照图片。归属未知文件不会猜测分给管理员或当前登录人。旧快照缺少当时商品资料和图片时只建立明确 missing / historicalDataUnavailable 记录，不使用当前商品图伪造历史；重复执行不重复建来源。

预览按来源给出 count、resources、indexedSources、missingSources，并单列 unknownOwnerAssets 和 deferredSnapshots。来源数量不可直接相加为卡片数量，多种来源和任务占位会合并或抑制。apply 审计记录扫描量、新增来源、缺失快照条目和下一游标。

### 本机受控补录结果

目标：默认运营空间 20000000-0000-0000-0000-000000000001。未向其他空间扩散操作。

| 来源 | 应有来源 | 已索引 | 缺失 |
| --- | ---: | ---: | ---: |
| 最终生成成片 | 19 | 19 | 0 |
| 最终生成任务占位 | 14 | 14 | 0 |
| 手动保存 | 1 | 1 | 0 |
| 上传 | 17 | 17 | 0 |

首次扫描 32 个候选，新增 51 条来源关系；重复扫描新增 0 条、缺失快照新增 0 条、nextCursor 为 null。196 个归属不明旧文件保持不分配，该空间无待补的旧快照。缺历史资料快照的行为通过临时数据库测试验证，不假称该空间实际存在此类记录。

报告位置：artifacts/resource-center-phase-four-five/local-backfill-first.jsonl、local-backfill-repeat.jsonl、local-reconciliation.json。

## 3. 性能与媒体

- 新增迁移 apps/server/migrations/postgres/0079_resource_center_management.sql：任务/资源关联、个人隐藏和封面检索索引。本机已执行，其他环境需正式迁移。
- 列表保持服务端 24 项游标分页，排序保存微秒精度；前端只保存已加载页，首屏不挂播放器，打开详情才挂单个视频播放器，图片与封面懒加载。
- 旧保存状态每组 ID 批量查询，超过 100 项分批，消除逐卡 HTTP 查询；空间变更取消旧请求，查询失败保持显式保存入口可用。
- 真实临时数据库插入 10000 条个人图片资源，首屏 24 项、下一页 24 项且 48 个 ID 无重复。此次首屏 HTTP handler 约 412ms，EXPLAIN ANALYZE 约 476ms。
- 完整计划含 BUFFERS 保存在 artifacts/resource-center-phase-four-five/performance.json。两种计时为独立查询、可能冷热不同；本机基线不是生产 P95 或并发 SLA。个人来源聚合仍与个人资源量相关，上线后按真实并发和数据分布观察，不宣称固定毫秒响应。

## 4. 验收结果

- 前端 14 个文件、163 项定向测试通过。
- 额外复验应用主流程、裂变路由和真实链路页面测试：3 个文件、47 项通过；测试使用受控依赖，不代表实际调用付费模型。
- 后端 45 项定向集成测试通过，无跳过。
- 前后端类型检查和生产构建通过。
- 真实 handlers + 临时 PostgreSQL 浏览器验收：1440×1000、390×844 均通过，覆盖重命名、批量确认/移出/恢复、部分成片、进度、历史、返回与复制，无横向溢出和页面脚本错误。
- 浏览器复制参数前后任务数量保持 2、计费数量保持 0；无 worker 或供应商运行。媒体字节用本地样本，不视作真实 S3 下载验收。
- 第三期隔离接口浏览器回归两种尺寸均通过，包括喜欢/收藏、快照筛选/返回、上传下载交互及 3500ms 提示。
- git diff --check 无空白错误；未清理或回滚工作区原有其他改动。

主要复验命令：

~~~powershell
npm run db:migrate:server
node --env-file=.env --import tsx --test --test-concurrency=1 tests/resource-center.integration.test.mts tests/resource-center-phase-three.integration.test.mts tests/resource-center-phase-four-five.integration.test.mts tests/assets-resource-center.integration.test.mts tests/shared-video-reference.integration.test.mts
node --env-file=.env --import tsx tests/resource-center-phase-four-five.browser.mts
node tests/resource-center-phase-three.browser.mjs
npm run typecheck:web
npm run typecheck:server
npm run build:web
npm run build:server
~~~

## 5. 其他空间与生产发布

1. 备份数据库，部署 0079 及前后端匹配版本；先确认既有 0076 至 0078 已迁移。使用只读 dry-run 核对目标空间候选归属和 missingSources。
2. 单空间、小批次执行 apply，记录输出与 nextCursor；有游标时传 after 继续，无游标时完成该轮。不要自动给未知归属文件指定用户。
3. 重跑同一空间确认新增为 0，再执行 dry-run 对账；隐藏样本应仍隐藏，个人重命名不变，generation-task 与最终成片计数不相加成卡片总数。
4. 使用实际账号验证上传、真实媒体预览/下载、快照图片后台处理，以及真实供应商生成后的版本/提示。付费生成沿用现有报价确认，需要单独可控验收。
5. 观察接口耗时、归档修复积压与审计，逐空间扩大范围。失败时停止下一批并按游标续跑；回退应用版本不删除文件、来源关系或个人状态，不回滚其他业务数据。旧上传/收藏业务保留原始记录。

示例（把示例 UUID 换成明确确认的目标空间）：

~~~powershell
node --env-file=.env --import tsx scripts/resource-center-backfill.mts --dry-run --workspace-id=20000000-0000-0000-0000-000000000001
node --env-file=.env --import tsx scripts/resource-center-backfill.mts --apply --workspace-id=20000000-0000-0000-0000-000000000001 --limit=200
~~~

当前可称第四、第五期开发与本地定向验收完成，不能称所有工作空间历史全量补录或生产全链路验收完成。独立任务不支持通用复制草稿，关闭页面不离线推送生成提示；这些边界不以占位按钮伪装已实现。

