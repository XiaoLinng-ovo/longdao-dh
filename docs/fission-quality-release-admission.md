# 智能视频裂变发布验收门

2026-11-30实现更新：[质量韧性优化与生产发布验收方案](fission-resilient-quality-and-production-rollout-plan-2026-11-30.md)第10至16节补充实际部署、迁移、灰度和分层回滚验收。第八项fission-quality-resilience及准入版本3已落码；包含0131及后续编号迁移的制品必须通过八项证据，之前的裂变制品保持七项/版本2。实现发布门不等于有效生产证据已齐备。

质量韧性代码、追加迁移及隔离回归见[专项实施记录](fission-quality-resilience-execution-2026-11-30.md)。准入版本3已实现，但兼容回退制品和生产恢复演练尚未验收；不能仅凭本批测试启用生产灰度。

## 作用与默认状态

裂变质量迁移从0103开始。包含0103及后续编号迁移的制品在现有scripts/production-release-gate.mjs之外增加专项证据要求；0103至0130基线要求原七项，0131及之后要求全部八项。正常完整制品保留所有历史迁移，所以后续版本也受此门约束。旧制品不含这些迁移时行为不变。迁移清单、代码和制品校验仍由production-artifacts.mjs负责，不能通过删减迁移清单规避部署流程。

production-service.mjs启动带worker的新制品时，verifyReleaseAdmission要求fissionQualityAdmission=passed、与迁移集合对应的fissionQualityAdmissionVersion及完全一致的schemaFingerprint。0131及后续制品必须版本3；版本2不能用于这些制品，即使尚未到24小时期限也须重新验收。旧七项基线仍要求版本2及独立检索计费阶段。专项证据文件内容本身的version仍为1。无worker的候选服务仍可按原流程用于验收；这不是允许另行启动绕过门禁的worker。

裂变门输出fissionEvidenceValidUntil，按对象审计、技术预检、验收清单及该制品全部必需专项证据中最早checkedAt加24小时计算，不以新生成门文件的时间延长证据寿命。worker每次受控启动重新检查该期限、门文件时间及最大24小时窗口；缺失、格式异常、已到期或被放大至超过报告时间24小时的期限拒绝启动。旧裂变门需用当前有效证据重新生成，不能只改外层时间。此处只拦截启动，不自动停止已运行worker；仍是本地未签名声明约束，不验证文件是否被有权限的操作者伪造。旧制品没有新增裂变期限要求。

本次未操作生产服务、实际迁移、灰度或企业授权。已有运行进程不会因源码新增文件自动改变。显式预算任务的各类派发已有代码适配及隔离测试，但这不等于生产全链路现金封顶；真实供应商合同/最高扣款/账单退款、连续视频语义供应商及授权语料验收尚未完成，所以不能为当前改动生成真实passed发布证据。

## 必要证据

所有检查必须独立出现一次，带status=passed、证据文件SHA256和文件路径。文件内容必须有version=1、kind等于检查名、status=passed、releaseDigest、schemaFingerprint及24小时内checkedAt；未来时间、错误制品、错误迁移集合、重复或缺项阻断。schemaFingerprint为排序后的完整迁移名称/哈希二元组JSON的SHA256，使用fissionSchemaFingerprint(release)计算，不手填猜测。

| 检查名 | 必须实际完成的内容 |
| --- | --- |
| fission-history-restore | 从0102旧库恢复数据库/媒体并升级；旧付费检查点、未知执行阻断、旧SQL、私有成片和企业范围不变；演练不提交付费请求、不覆盖业务行 |
| fission-long-video-recovery | 30/95/180/300/600秒五档完整覆盖及末尾证据；容器容差、601秒提前拒绝、250MiB边界、静音、跨段台词、租约恢复、队列公平和资源上限；被拒输入付费调用为0 |
| fission-tenant-facts | 跨企业/兄弟工作空间及撤权阻断；平台管理员配置不隐式共享；原片主张与商品事实分离，价格/否定词不猜测，候选记忆不自动生效，坏成片不交付，无未授权重做 |
| fission-real-quality | v2真实授权固定语料至少50条、至少50次盲评，全部离线初始门槛及实体/分项完整性通过；另附授权、盲法及校准证据哈希和独立评审、风险覆盖、跳过率、不确定性、成本耗时审批 |
| fission-continuous-semantics | 实际连续视频供应商合同及授权片段标注；动作完成、运镜方向、跨窗叙事及音画关系被评估，不能拿静帧/运动测量冒充连续理解；至少3段仅为证据非空最低校验，不是质量合格样本量结论 |
| fission-cash-budget | 各阶段实际派发受企业/任务并发金额约束，未知执行继续占用，恢复共享预算，真实超额不截小；最终账单真实性、退款核对及派发审计证据；每阶段冻结账号/价格和可信最高扣款或有明确不收费合同 |
| fission-rollout-rollback | 迁移前排空旧worker、新任务才灰度、历史快照冻结，同schema回滚及恢复无重复提交；企业白名单/小队列和停止门槛审批，桌面/手机通过；无破坏性降级和未授权付费请求 |
| fission-quality-resilience | v2必需/可选合同及旧快照、警告下载、严重问题不软化；新补证预算、每镜/任务限额、owner/截止时间、未知费用保留、独立暂停及成功回执可读；媒体hash重验、真实误拦截对照、部分成功、兼容回退制品、worker版本路由和恢复/回滚演练；自动视频重生成、重复未知请求、未授权收费均为0 |

具体字段由scripts/fission-quality-admission.mjs的specificProof约束。第八项还必须绑定comparisonEvidenceSha256、recoveryEvidenceSha256和rollbackArtifactSha256；完整必需字段以代码为准。八类证据不替代既有全对象审计、技术预检、账号生命周期验收、数据库/媒体恢复和回滚验收；任一旧门失败，裂变门不能覆盖。

## 质量和金额证据边界

fission-real-quality.evaluation使用scripts/evaluate-fission-quality.mts输出的完整v2评测报告。报告仍保持acceptance.productionApproval=false；发布门要求另行独立审批，不能把初始阈值改称统计显著性或自动生产批准。门额外核对部分实际计数/比例，不能只填全true的gates；缺纠错样本、缺费用、缺耗时、合成语料、少于50条或缺复核均不通过。原始素材和标注必须受控保留，不能仅用报告JSON证明真实性。

金额阶段列表必须完整且不重复：reference-asr、reference-ocr、reference-lookup、reference-review、reference-visual、reference-narrative、concept、script、audit、video、speech、output-review。联网核查已作为独立reference-lookup阶段派发，旧十一阶段证据缺失该项时必须重新验收，不能合并到reference-review或默认免费。billable要求最高扣款、价格版本、供应商账号及最终结算均已验证；verified-not-billable要求合同哈希及明确不收费验证。缺配置、使用本地代码、零token、报价为零或没有账单，都不能自动标成不收费。

fission_spend内部账本当前声明budgetEnforcedAcrossPipeline=false；供应商离线对账声明completePipelineCost=false及invoiceAuthenticity=not-verified。两者均不能作为此发布门金额项已经通过的证据。普通报价观察和token观察同样不是可信上限、发票或退款凭据。

该门是本地发布流程的证据结构与一致性约束，不是签名认证、独立盲评、供应商身份核验器或实际派发拦截器。生产发布负责人须验证授权、合同、账单、退款和评审真实性。SHA256只能固定文件身份。测试中构造的“真实/通过”字段全部是故障注入夹具，不能复制为生产证据。

## 执行顺序

1. 保持生产不变，完成代码/测试；构建冻结候选制品，记录完整迁移哈希。
2. 在隔离且禁用worker的恢复环境，用受控备份演练升级/媒体回读/旧付费检查点和同schema旧API回滚；不能直接对生产试迁移或降级。
3. 完成真实授权固定语料及供应商合同验证。真实付费小样本必须另有明确授权，不能由本门或测试脚本自行发起。
4. 为同一候选制品收集其版本要求的全部专项文件和既有发布证据；当前含0131至0134的候选须八类。acceptance.checks填对应evidenceFile/evidenceSha256；CLI读文件并替换内嵌fissionEvidence，不能用JSON中的好状态掩盖坏文件。
5. 运行原production-release-gate.mjs，提供manifest/audit/preflight/acceptance/output五个参数。输出独占创建，不覆盖旧证据。正常退出0代表本地声明检查通过；缺必要证据退出2；文件校验/格式失败退出1，不输出伪passed报告。
6. 经批准后按现有部署流程启动带worker的同一制品。新任务小比例、企业白名单逐步扩大，观察质量、跳过率、费用和P95。未知调用继续隔离，关灰度不清历史快照或删除费用占用。

测试入口：npm run test:quality:release-admission。该命令只使用临时制品、本地夹具和一次性测试库，无真实供应商调用，也不执行生产备份、迁移、启动/停止或回滚。

2026-11-30质量韧性Q2补充：0132新增独立workspace付费派发暂停，入口为PUT /api/v1/fission-pipeline/quality-resilience/dispatch（paused/expectedRevision）；不能用关闭新任务rollout替代。冻结v2任务在下一持久化派发边界检查，已跨越边界的请求不撤回、不清金额占用，成功回执及已付费镜头可继续复用。0133/0134进一步增加补证和本地音频修复账本；候选与兼容回退制品须包含相同完整迁移集合并重新验收，不能复用旧manifest。当前无后台自动暂停队列/解除后自动唤醒，仍沿用既有失败/恢复入口。以上是工程实现，不代表生产迁移、演练或八项发布证据通过，详见专项实施记录。
