# 资源中心图片去重三期实施记录

日期：2026-11-19。

结论：三期功能代码已实现，本地隔离数据库、模拟对象存储和桌面/手机交互验证通过。业务数据库迁移、业务历史分组应用、生产部署尚未执行。真实本机对象存储复验仍返回 STORAGE_CAPACITY_EXCEEDED，因此当前不满足生产上线条件。

本记录配套 [原始三期方案](resource-center-image-dedup-plan-2026-11-19.md) 和 [资源中心上线收尾记录](resource-center-release-closeout-2026-11-19.md)。后者是此前的历史检查，不代表本次新增迁移已应用。

## 1. 第一期：新上传防重

- 服务端对实际上传字节计算 SHA-256，以哈希、实际长度和识别格式共同判定。只支持现有 PNG/JPEG/WebP 和 8MB 上限，不信任浏览器 checksum、文件名、URL 或 S3 ETag。
- 只搜索当前用户、当前空间有有效原始来源的图片。复用前检查真实对象存在且长度一致；403/连接错误不会假装成功复用，缺失时收到完整新文件才允许重新保存。
- 按个人内容身份加事务锁；同用户并发上传不会重复写入。锁等待上限 5 秒，超时返回 503 / IMAGE_RESOURCE_BUSY，可稍后重试；图片写入每次存储请求使用 15 秒超时。不同用户、不同空间不会返回另一人的存在性或资料。
- X-Upload-Attempt-Id 支持相同请求重试；同 attempt 的内容或名称变化返回 409。重试不重复审计、不重新恢复隐藏项；主动重新选文件后可恢复本人已移出图片。
- 初次名称与上传事务一并保存，前端不再多发一次重命名请求。重复文件名不覆盖人工名称。
- 返回 new/reused/restored/resaved 回执。资源中心轻提示分别显示保存、复用、恢复、重新保存，3500ms 自动消失。
- 原创与商品复刻上传入口同步携带幂等标识，并去重已返回的参考资产 ID，避免选择列表重复累加。
- 存储容量不足保持明确失败，不创建假就绪卡片。复用仍需接收完整上传字节，不是浏览器仅传哈希的秒传。

核心文件：apps/server/src/modules/image-identity.ts、image-upload.ts、assets.ts；apps/web/src/services/resource-center-api.ts。

## 2. 第二期：历史整理与一图多来源

- 新增个人图片展示分组及成员表。原 assets、resource_items、resource_item_sources 和快照固化引用保持原样，不搬迁业务来源。
- 所有原始来源先过权限检查，再进入本人分组投影。相同文件可展示为一张卡片，详情保留本人可见的多条上传/快照来源。
- 列表、计数、详情、游标分页、资产状态和批量管理使用一致投影；来源/商品/快照联合筛选必须命中同一条来源，避免跨成员拼接误命中。
- 个人重命名、隐藏和恢复按组管理，并同步原个人状态，以便撤销历史分组时保留后续用户操作。背景归档和历史整理不会自动恢复用户已移出项。
- 快照归档工作线程使用同一可信指纹和有界复用校验。商品缓存先检查对象、读取原字节后才记录可信指纹；保存快照前台最多尝试验证四张缓存，并在开始后续读取前检查软时间预算，剩余交给异步归档。单次存储操作仍遵循自身超时，不宣称整个请求有 1.5 秒硬上限。
- 历史整理提供默认只读预览、显式应用、每页 checkpoint、审计及批次回滚。并发续跑检查预期 checkpoint；冲突返回 409，不能倒退进度。回滚后的在途整理不会重新启用批次。
- 任何历史整理都不删除对象。报告 freedBytes 始终为 0；withinPageDuplicateCards 只统计本页已验证重复项，不是全库重复总数。

核心文件：resource-image-groups.ts、resource-image-maintenance.ts、resource-center-permissions.ts、resource-center.ts、selection-snapshot-archive.ts。

## 3. 第三期：相似图片人工对比

- 图片分类新增“相似图片”入口，支持两图并排预览、差异阈值、索引覆盖数、下一批、错误重试、只读权限和人工选择。
- 使用 sharp 标准化缩略图，以及 blockhash-core 的成熟感知哈希算法。算法版本为 blockhash-16-rgba256-v1；差异是 256 位哈希的汉明距离，不是准确率或百分比。
- 已验证字节相同的图片不作为相似候选再次展示；压缩、改尺寸、裁剪或改格式仍保留独立文件，是否整理由用户确认。
- 整理只会在二次确认后将选中资源从本人列表移出，可在“已移出”中恢复，不删除原图、不改快照、不调用付费 AI。
- 每批锚点最多 80 张，候选池最多 500 张，响应最多 100 对；超限时显示“未覆盖全部组合”。这不是全库穷尽相似搜索，不能作为大图库全覆盖检测承诺。
- 只对当前有权查看、可见、就绪且已有视觉索引的图片生成候选。无法解码的历史兼容文件仍可保留精确指纹，但没有视觉索引；覆盖数字如实反映。

新增依赖：server 的 sharp 0.35.2、blockhash-core 0.1.0。部署须安装锁文件中的运行依赖及 sharp 所需平台二进制；不把开发机 node_modules 直接复制到不同平台。

## 4. 数据库与发布顺序

新增迁移：apps/server/migrations/postgres/0081_resource_image_identity.sql。新增五张表：image_fingerprints、resource_image_groups、resource_image_group_members、image_upload_attempts、resource_image_dedup_batches。

本次迁移仅在自动创建的临时测试数据库执行，未应用到业务库。发布预检自动发现迁移文件，另补充检查 image_fingerprints_content 与 resource_image_group_members_group 两个关键索引。

受控发布步骤：

1. 确认目标环境、发布版本和试点用户；备份数据库与对象存储，确认恢复办法。
2. 先解决真实存储容量和已知对象缺失问题，不通过降低保护阈值或删除未知文件绕过。
3. 在维护窗口按既有迁移流程应用至 0081，再发布匹配的 API/worker/web。不可先发布依赖新表的服务而不迁移。
4. 用目标账号验证真实新图上传、重复上传、预览、下载、隐藏/恢复和快照归档；检查实际对象与数据库一致。
5. 对一个明确用户执行历史 dry-run，核对异常清单及来源，再小批 apply。比对原资产、来源、快照、任务和计费数量，第二遍应无新增成员。
6. 试点通过后再扩范围；没有原文件、没有归属证据或来源撤销的记录保持原样，不任意分给用户。
7. 所有发布预检和真实存储验收通过后才能标记上线完成。

本次没有重启现有业务服务、切换公网构建、执行真实历史 apply 或删除历史文件。存储 canary 使用独立数据库和随机测试对象前缀，上传因容量不足失败，其前缀清理后剩余对象为 0。

## 5. 历史整理命令

以下命令在仓库根目录执行，UUID 均须替换为已确认的真实范围。脚本只读 .env，不将密钥打印出来；报告包含个人资源信息，应保存在受控位置。

~~~powershell
# 默认只读预览；没有隐式全用户/全空间模式
npm run resource-center:images:dedup -- --workspace WORKSPACE_UUID --user USER_UUID --limit 50

# 预览下一页：使用返回的 nextCheckpoint
npm run resource-center:images:dedup -- --workspace WORKSPACE_UUID --user USER_UUID --after CHECKPOINT_UUID --limit 50

# 仅在完成备份及确认试点后应用首批
npm run resource-center:images:dedup -- --workspace WORKSPACE_UUID --user USER_UUID --apply --limit 50

# hasMore=true 时用返回的 batchId 续跑；checkpoint 从批次读取
npm run resource-center:images:dedup -- --workspace WORKSPACE_UUID --user USER_UUID --apply --batch BATCH_UUID --limit 50

# 只撤销该批新增成员，不删除资产/来源，也不覆盖后续个人操作
npm run resource-center:images:dedup -- --workspace WORKSPACE_UUID --user USER_UUID --apply --rollback --batch BATCH_UUID
~~~

每次仅处理 1-100 个候选，默认 50 个；逐页事务提交，可在两次命令之间停止。已经 complete 或 rolled-back 的批次不可继续 apply；需要重新扫描时启动新批次。失败项会记录并推进 checkpoint，需要修复后新开批次复查。409 CHECKPOINT_CHANGED 表示并发操作者已推进进度，应重新读取批次再继续，不强行覆盖。

回退优先使用上面的批次回滚，不在业务运行时 DROP 新表。整版本回退须按已确认的发布备份和应用版本组合执行；保留新增表比直接删表安全。enabled 是预留的分组展示状态字段，本次没有新增面向用户的一键全局切换入口。

## 6. 验证与证据

- 前端定向回归：11 个测试文件，134 项通过，覆盖资源中心、相似图确认/只读/失败重试/取消、上传协议，以及原创和商品复刻参考图。
- 核心后端：图片上传、快照及本次去重集成测试 28 项全部通过。覆盖顺序/并发/幂等冲突、缺失对象重新保存、存储失败、历史预览零写入、重复整理、回滚保留个人状态、并发 checkpoint 与多用户同资产隔离。
- 扩展后端回归含资源中心、最终视频、共享素材、商品缓存及发布预检。一次合并报告 71 项，69 通过，2 失败均为真实存储上传子测试及其父测试；不是 71 项全通过，不隐藏该失败。
- 真实存储失败响应：HTTP 503 / STORAGE_CAPACITY_EXCEEDED。后续视频上传/下载链路未完成。检查时 D 盘约余 2.09 GiB，没有执行扩容或清理。
- 服务端类型检查、维护脚本/集成测试的严格独立类型检查和前后端隔离构建通过，输出位于 artifacts/resource-image-dedup/web-dist 与 server-dist，没有切换活动构建。最终一次全量前端 typecheck 未通过：当前工作区 VideoPreviewModal.test.tsx 的 mock 缺少 reuse 方法（TS2741），VideoPreviewModal.tsx 对必选 reuse 方法的条件检查触发 TS2774；本次图片去重定向测试 134 项仍全部通过。视频预览契约问题须在正式发布前修复，不能将全量前端类型检查记作通过。
- 桌面 1440x1000、手机 390x844 的真实 HTTP handlers + 临时数据库验收通过，模拟对象存储和本地图片样本。验证重复上传不新增对象、名称保留、3500ms 提示消失、相似图对比、确认移出和无横向溢出，不冒充生产存储验收。
- 浏览器证据：artifacts/resource-image-dedup/browser-report.json；saved-1440.png、saved-390.png、similar-1440.png、similar-390.png。
- 万条临时数据的列表、计数与不相交分页通过。发现计数查询反复扫描分组来源，使用最终投影物化避免重复计算；独立复验中首屏接口从约 10.9-12.0 秒降到 1230-1298ms，最新计数计划 461ms（修复前一次约 17800ms），列表计划 450ms。新增首屏 10 秒宽限回归阈值，只用于捕获本机此类退化，不是生产 SLA。性能报告在 artifacts/resource-center-phase-four-five/performance.json；该报告会在复验时更新。
- npm 安装期间报告 6 项依赖审计告警（2 moderate、4 high），未执行强制依赖升级；需结合实际依赖路径与生产暴露面单独处理。

复验命令：

~~~powershell
npm run resource-center:images:test
npm run resource-center:images:browser
npm run resource-center:preflight -- --sample-size=100 --origin=http://127.0.0.1:4000
npm run resource-center:test:release
~~~

浏览器脚本默认使用已有 http://127.0.0.1:5174 前端，可通过 RESOURCE_CENTER_UI_URL 指定开发前端。API 注入隔离测试 handler；普通打开该 URL 不代表当前业务 API 已应用 0081，也不等于生产可用。

## 7. 仍待完成的上线事项

- 修复当前工作区视频预览 reuse 契约的全量前端类型检查错误，并重新验收。
- 存储扩容/迁移及历史缺失对象恢复。
- 目标业务库备份与 0081 迁移。
- 真实账号的端到端上传、读取、预览、下载验收。
- 经确认用户范围的历史 dry-run、受控 apply 和回退演练。
- 匹配版本部署与生产验收。

以上是上线执行条件，不是仍未实现的三期产品功能。历史重复物理文件清理不在本次范围，也没有报告虚构的已释放容量。

