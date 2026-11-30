# 质量韧性专项实施记录

日期：2026-11-30。状态：已开始工程实施，未部署，不代表Q0至R2全部完成。

设计基线：[裂变质量韧性优化与生产发布验收方案](fission-resilient-quality-and-production-rollout-plan-2026-11-30.md)。

以下首批、Q2第一批为历史实施记录；最新状态以本文末尾持续推进批次为准。

## 首批实现

- 增加确定性H/R/W/U分类、证据状态及必需/可选要求合同，保留原始failed/uncertain结论，不改写为模型已观察通过。
- qualityResilienceVersion=2冻结在outputQualityPolicy内，不提升既有成片回执policyVersion=1，也不改写旧付费任务。新增合同包含逐版本/镜头要求、灰度修订号和SHA256；任务执行时核对合同、镜头覆盖和指纹。
- 首批只将pace明确设为可选：节奏不确定/未达理想可带警告交付。已有轻微camera警告保持非阻断；必需运镜failed/uncertain、商品身份、动作、关键字幕和几何异常仍不允许自动交付。现有分镜没有可信的可选运镜来源，不能由评审模型自行把camera改成optional。
- 成片报告记录具体风险与qualityDisposition；前端展示镜头/维度/原因，保留播放、下载及资源中心流程。证据不足仍沿用终止并保留候选的路径；automaticRecoveryAvailable=false，不宣称已经有自动补证调度，不创建无owner或截止时间的recoverable任务。
- 独立企业灰度默认关闭；GET /api/v1/fission-pipeline/quality-resilience，PUT同路径/rollout。沿用platform_admin权限、workspace隔离、修订冲突控制和审计；只接受enabled/percentage/expectedRevision，不能夹带质量要求。选流按workspace和storyboard身份稳定哈希，关闭选流只影响新任务，不改写已经冻结的任务。
- 新增0131_quality_resilience_rollout.sql，仅追加灰度表，不修改0103至0130迁移。旧schema须经受控迁移才能运行新增入口；当前未在生产或业务库应用。
- 默认自动付费视频重生成仍为0，普通复核总上限仍为15；本轮没有扩大到设计中的18次预算，也没有新增补证付费槽位。

## 验证与边界

最终同一代码串行回归覆盖7个后端文件、28项全部通过，零失败/跳过/取消，日志.local/fission-quality-resilience-q1-repaired-tests.log；包含实际批次API确认、任务入库快照、worker、候选发布失败、关闭灰度后恢复、复核复用、资源中心和媒体Range下载。前端2个组件/服务测试文件23项全部通过，日志.local/fission-quality-resilience-web-tests.log。五个工作区typecheck通过，使用GOMAXPROCS=1限制编译器并发，日志.local/fission-quality-resilience-workspace-types.log。以上是本批相关回归，不冒充此前全部92文件在当前代码重新通过。

过程中保留两类失败及修复依据：灰度接口最初受框架removeAdditional影响，额外字段被忽略而不是拒绝，已增加preValidation并复验；首次完整串联28项中26项通过、2项失败，原因是新策略测试初始化落在未执行的intake分支，实际任务仍使用旧合同。加入明确入库快照断言后在独立worker用例复现，修正夹具初始化位置，再对原7文件完整重跑28项通过，没有删除失败场景或放宽商品/媒体门。初次失败日志.local/fission-quality-resilience-q1-final-tests.log及.local/fission-quality-resilience-worker-reproduction.log均保留。

测试使用一次性数据库、本地FFmpeg及模拟供应商；没有真实模型质量结论、供应商收费或生产恢复验收。新增迁移测试覆盖0130基线升级、DDL事务中断回滚/重入和历史任务快照不变；不将其称为生产数据库/对象存储灾备演练。

## 下一批出口

| 批次 | 当前进展 | 尚未完成 |
| --- | --- | --- |
| Q0 | 风险/证据/要求合同与旧行为边界已落地 | 固定60条的独立关键性标注、误拦截基线和阈值冻结 |
| Q1 | 成片节奏警告交付、报告/前端提示、快照兼容、独立选流和批次partial-success已落地 | 原片局部可信范围贯通、可信可选运镜来源及实际桌面/移动完整复验 |
| Q2 | 暂停、持久化定向补证、新合同最多18次复核、一次本地音量修复、owner/截止时间及重试继承已落地，见末节 | 无后台自动唤醒调度；连续动作/运镜不靠静帧补证；仍需真实供应商/恢复验收 |
| Q3 | 保留授权固定集及真实媒体证据，新增同观察严格/韧性判定对照工具 | 固定集真实观察/独立标注、实际新旧脚本/成片盲评及质量成本签核 |
| R0 | 0131至0134隔离迁移验证、版本3/第八项准入及worker领任务版本过滤已实现 | 兼容回退制品、实际备份恢复、真实版本交接及完整证据 |
| R1/R2 | 未执行 | 生产切换、真实小队列、分阶段灰度、回滚演练及运营交接 |

继续接受用户已确认的整批素材授权，不重复以缺少独立授权文件阻断本地工作。真实收费和生产操作仍按已冻结的企业范围、预算及发布证据执行，不将源码通过替代这些条件。

## Q2第一批：在途付费派发暂停

- 新增0132_quality_resilience_dispatch_pause.sql，独立保存企业workspace的paused及revision，默认不暂停；不修改0131及之前迁移，不在业务库应用。隔离迁移验证从0131升级、DDL事务中断回滚、重新升级及既有任务快照保持不变。
- GET质量韧性入口新增dispatch状态；PUT /api/v1/fission-pipeline/quality-resilience/dispatch只接受paused/expectedRevision，要求platform_admin，企业隔离、修订冲突和审计独立于rollout。关闭选流不等于暂停，解除暂停不自动打开选流。
- 仅对冻结qualityResilienceVersion=2的任务拦截下一次新派发，未知版本拒绝而不是猜测。公共金额提交边界覆盖聊天、视频、ASR/OCR、TTS及检索；未绑定金额的聊天和现有未适配供应商守卫、镜头提交同样检查。没有改变或扩大历史任务的15次复核预算，自动付费视频重生成仍为0。
- 金额/镜头持久化提交与暂停使用共享/独占事务锁排序。暂停先提交则不越过派发边界；派发边界已经提交则保留请求身份和金额，允许其完成/查询，不承诺撤回已授权请求，也不跨HTTP持有数据库锁。暂停不是供应商退款证明。
- 韧性任务的配置化聊天客户端关闭内部重试，避免一次未知请求后再次POST。暂停回执标记not-dispatched；创意/成片只在实际未提交或明确未派发时释放本轮新槽位，不能仅凭相同错误码清除可能付费的记录。已成功的创意/成片复核和镜头可在暂停期间只读复用。
- 当前沿用worker既有停止/失败与断点恢复合同，没有新增自动暂停队列/自动唤醒状态。解除企业暂停不会自行重新提交失败任务，仍通过已有恢复入口继续；不能将此批称为Q2完整自动恢复。

本批仍未实现定向补证、新18次预算合同、媒体本地音频修复和恢复owner/截止时间。第八项发布准入、生产备份恢复、迁移部署及真实灰度仍待后续批次，不因本批测试通过而开启。

本批最终同一代码14个后端测试文件142项全部通过，零失败/跳过/取消，日志.local/fission-quality-q2-dispatch-final-retry-tests.log；覆盖实际配置化聊天入口、创意回执、ASR/OCR、TTS、检索、视频报价后暂停、相同尝试恢复、候选复核/发布、历史迁移、任务快照和费用并发边界。五个工作区typecheck全部通过，日志.local/fission-quality-q2-dispatch-final-retry-types.log；git diff --check通过。测试仅使用隔离数据库、本地FFmpeg和模拟供应商，没有收费请求、业务库迁移、生产部署或灰度修改。

保留首轮失败日志.local/fission-quality-q2-pause-tests.log：新增夹具抢在原空表断言前创建授权、以及测试错误使用review.task_id而非candidate_id，修复顺序及关联字段后重跑通过，没有放宽业务门槛。另保留无结束汇总的中断日志.local/fission-quality-q2-dispatch-final-tests.log及对应types日志，不计为通过；最终依据只以上述完整重跑为准。早期10文件129项及4文件12项结果亦保留，不用它们替代最终同代码142项结果。

## 持续推进批次：补证、音频修复与发布准备

新增0133_output_evidence_recovery.sql、0134_output_local_audio_repair.sql，仅追加恢复账本，不覆盖既有迁移和付费快照。未在业务库或生产应用。

### Q1/Q2落地

- 批次先判断实际完成数量再判断失败：已交付部分保留partial状态，不因兄弟版本失败变成整批失败；恢复复用已有镜头和候选，不重跑成功版本。
- 新创建且启用v2的任务冻结outputRecoveryPolicy版本1：普通复核最多15次，额外定向补证最多3次，全任务复核最多18次；每镜补证1次。没有该字段的历史v2任务也不自动增加额度。
- 定向补证只针对商品身份、几何、字幕的不确定项，新增同镜头3张更高分辨率采样。任何已确认failed维度都不靠补证投票洗白；动作/运镜不靠静帧补证证明连续实现。
- 补证原始观察和有效决策分开记录，前端仅在对应观察/复用回执存在时识别指定维度的补证帧。保留原始uncertain，不伪称第一次已识别通过。
- 补证必须已有任务现金预算关联；配置化供应商派发仍需匹配阶段、账号修订及最高金额授权。无现金/阶段授权不追加收费，不将调用次数上限冒充现金封顶或账单结算。
- 账本固定owner和绝对截止时间，取候选产生后30分钟与父任务期限较早者；派发前重查，不在恢复时续期。未知执行占额度且不重复POST；成功回执允许在暂停或过期后只读复用。确认重试继承槽位/期限/未知状态及原费用来源，不重复登记原成本。
- 每候选仅对实际低音量且可修复的口播做一次本地增益，不替换原句、不合成新口播，不修复静音/缺音/削波。原文件与修复文件私有保存；证明视频压缩数据hash不变、音频采样和时序重验、媒体hash更新，再走完整成片复核。故障保留原片走既有质量门，不无限修复。
- 音频校验沿用外层取消/截止信号，修复结果单独留回执并复用；改变媒体后不能复用旧媒体复核结论。automaticRecoveryAvailable=false表示无后台自动唤醒；boundedInlineRecoveryAvailable表示有界内联补证。
- worker领任务前过滤未知策略/恢复版本，保持queued且不消费执行身份。暂停在付费派发边界阻断，沿用既有失败/恢复合同，不消费队列消息后把可识别任务永久遗留queued；成功回执仍可在暂停时复用。未升级旧worker不会自动识别新合同，部署仍须排空旧worker并使用受控独占运行租约。

### Q3/R0落地

- scripts/compare-fission-quality-resilience.mts对相同原始观察分别运行严格和韧性判定。输入cohortSha256、sourceId、媒体hash、冻结合同和可选独立标注证据；输出全部分母、缺观察/缺标注、误拦截与误放行，不丢弃缺项，不调用模型。没有标注时比例为null，不推断真实通过率，不替代新旧视频盲评。
- 用法：node --import tsx scripts/compare-fission-quality-resilience.mts INPUT.json OUTPUT.json。输出独占创建，只接受普通原始采样回执，不混入补证后的观察。输入真实性与完整固定集覆盖仍须独立核验，productionApproval始终false。
- 新制品增加第八项fission-quality-resilience，0131及后续迁移要求准入版本3；旧七项基线保持版本2。门要求恢复、实际误拦截、兼容回退制品hash、worker路由和恢复/回滚证据；旧门文件不能启动新worker，不生成虚假的passed证据。
- 迁移执行器使用数据库会话级互斥锁跨越逐文件事务；30秒锁等待上限、10分钟单语句上限。DDL和历史登记同事务，中断不误登记，提交后由迁移历史跳过。锁只约束新版受控执行器，不能代替部署排空和禁止旧工具并发。
- 既有rollback-plan保留同一完整迁移清单要求，不执行数据库降级、停止进程或生产切换；本批没有把迁移前旧程序包装成兼容回退制品。

### 仍需真实完成的出口

Q0/Q3还缺固定集逐项可信标注、真实供应商观察、严格/韧性实际对照、全链路新旧脚本/成片盲评及质量/费用/P95签核。现有素材授权不再重复索要，但素材授权不替代供应商最高扣款和明确测试预算。

R0还缺候选与兼容回退的不可变实物制品、匹配密钥/数据库/对象备份的隔离恢复演练和全部真实发布证据。R1/R2生产迁移、排空切换、真实小队列、分档观察和运营交接未执行；没有修改生产选流或下一付费暂停状态。原片局部可信范围贯通、可信可选运镜来源及后台自动唤醒未在本批实现，不标记为全专项完成。

### 只读部署盘点

本批只读读取.local/production-active.json及其候选/前一manifest，本地配置数据库的schema_migrations和开关汇总。结果保存在.local/fission-quality-rollout-readonly-inventory-20261130.json；它不是完整制品校验或生产服务在线证明。

- 指针为diagnostic-display-20261126-v1，指定控制端口4202；该制品及其前一workspace-20261126-v3均含101项迁移，最后0101_account_lifecycle_progress.sql。
- 本地.env配置数据库实际登记133项，最后0133_output_evidence_recovery.sql；已存在补证表，尚无0134本地音频修复表。此状态是读取现状，不是本批执行迁移的结果；本批未对该库应用或回滚迁移。
- 所读数据库的韧性选流记录为0、启用workspace为0、付费派发暂停workspace为0。仅代表这次读取的本地配置库，不外推到其他生产实例。
- 4200及指针4202控制查询均fetch failed，不能据此声称服务已经停止或已经上线。没有自动启动/停止、改写发布指针或把旧101迁移回退包当作新增schema兼容包。
- 由于制品/schema基线不一致，正式部署前必须重新核对实际运行进程、目标数据库/密钥、完整迁移及匹配备份，并构建/验收兼容回退实物制品，不能直接采用此前文档的0130测试基线当线上事实。

### 本批最终验证

- 最终同一工程代码串行回归25个后端测试文件，225项全部通过，0失败/跳过/取消；日志.local/fission-quality-resilience-all-final-tests.log。包含批次实际worker、部分成功/恢复、普通与定向复核、补证继承、音频修复及连续音轨、四类外部派发边界、费用并发、0131至0134隔离升级中断及迁移互斥、制品/准入与旧合同兼容。
- 前端generation-basis、FissionResults、FissionBatchWorkspace共3文件60项全部通过；日志.local/fission-quality-q2-rollout-final-web-tests.log。这是组件/服务测试，不冒充本批已完成真实桌面/手机浏览器全链路验收。
- 五个工作区typecheck全部通过，GOMAXPROCS=1；日志.local/fission-quality-q2-rollout-final-types.log。git diff --check通过，只有已有Windows换行提示。
- 测试使用一次性数据库、模拟HTTP供应商、本地FFmpeg，不执行真实供应商收费，也未应用业务库迁移、切换制品、修改生产开关或生成passed生产证据。
- 保留失败日志：.local/fission-quality-q2-local-repair-tests.log中音频夹具fragmented MP4的B帧起点偏移，修正夹具而未放宽50ms时长保护；.local/fission-quality-q2-recovery-types.log中可选取消信号类型错误，修复后重新全仓检查；.local/fission-quality-q2-complete-tests.log首轮145/146通过，媒体进程创建spawn UNKNOWN及空错误导致批次用例失败，独立重跑与最终串行全量通过，未修改媒体质量门。
- .local/fission-quality-q2-recovery-reproduction-tests.log的DDL失败来自旧测试直接重复CREATE TABLE；修正为校验原始SQL重复执行明确拒绝，新增真实迁移执行器测试证明已提交文件由历史表跳过、未提交DDL和历史一起回滚。上述中间日志不计为最终通过，最终以225项完整汇总为准。
