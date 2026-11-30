# 智能视频裂变实施核对表

日期：2026-11-28。整体状态：实施及验收中，未部署，未达到完整修改方案第15节的全部完成定义。

本表用于区分工程验证和真实质量验收；具体变更、失败及修复日志见fission-quality-modification-spec-2026-11-27.md第16、17节。不能从某一行的本地测试通过推断全方案已上线。

2026-11-30新增专项：[质量韧性与生产发布验收](fission-resilient-quality-and-production-rollout-plan-2026-11-30.md)。Q0至Q3覆盖误拦截基线、分级决策、状态和有限恢复、真实效果对照；R0至R2覆盖制品/兼容回退/准入、生产迁移切换及灰度收口。已开始风险合同、成片节奏警告交付、新任务快照及独立灰度工程实施，详见[专项实施记录](fission-quality-resilience-execution-2026-11-30.md)；不将首批代码、60条预检或四条运动扫描通过计为专项全部完成，未执行生产操作。

## 工程覆盖

| 项目 | 主要实现落点 | 验证入口或边界 |
| --- | --- | --- |
| 信息流及付费前质量门 | transcript-proofread、reference-guidance、fission-reference、fission-batches | core-regression；原句与未经核实的宣传分开，不用删除原句处理事实疑点 |
| 600秒输入与输出分离 | reference-analysis-policy、reference-analysis-runtime、generation-timeout | reference-runtime、intake；600秒/250MiB输入，4至180秒输出，不静默截短 |
| 分段及自动恢复 | reference-analysis-runtime、reference-boundary-recovery、speech结果账本 | speech-scope、speech-holds；复用原凭据，未知执行不盲目重新POST |
| 局部识别及备用恢复 | reference-secondary-repair、native-transcript-verification | speech-spend、core-regression；数字/否定/价格不靠语义猜测 |
| 商品事实及纠错记忆 | product-fact-sources、product-fact-pack、transcript-correction-memory | ingestion、core-regression；来源/SKU/有效期/企业隔离，单次模型猜测不直接成为永久规则 |
| 镜头、动态及全片叙事 | reference-visual-runtime、reference-narrative-runtime、reference-evidence-retrieval | reference-media、observations、native-video；采样/运动测量不冒充连续动作理解 |
| 受控连续视频输入 | reference-video-settings、reference-video-authorization及企业表单 | native-video-authorization；管理员明确登记，不自动启用，声明不等于真实兼容或质量已验证 |
| 创意与脚本 | 创作请求账本、原片上下文与结构化分镜 | core-regression、chat-spend；先简案选优，再扩写及有限重写 |
| 分镜执行与编辑 | director-shot-plan、original-shot-service、original-renderer | core-regression、video-spend；能力及编译映射检查，不支持项不能冒充执行完成 |
| 成片检查与隔离 | output-quality-service、output-quality-policy及私有候选 | core-regression、chat-spend；生成成功不等于允许交付，不自动付费重生 |
| 费用预留及恢复继承 | fission-spend-commitments及chat/video/speech/lookup派发器 | spend-commitments、spend-recovery、各阶段spend；只为明确授权预算任务适配，未知占用保留 |
| 临时媒体回收 | reference-video-temp及cleanup-reference-video-temps.mts | native-video-temp；固定目录/租约/PID证明，默认dry-run，不递归删除未知内容 |
| 灰度、诊断及发布 | reference-analysis-rollout、诊断页面、fission-quality-admission | workbench、release-admission；新任务快照、管理员权限、裂变门版本2及独立检索费用证据 |
| 迁移与历史兼容 | 0103至0130及升级测试 | migration-upgrade夹具；测试库演练不等于生产已迁移，历史付费任务不回填新授权 |

表中入口简称对应package.json的test:quality:前缀。首轮全入口去重61文件整体串行回归日志：.local/fission-quality-all-entries-deduplicated-tests.log，574项中572通过、2项上传浏览器失败，不能记为全绿。后续定位商品保存/批次修订竞态并修复，桌面/手机两用例复验通过（.local/fission-intake-revision-refresh-final-browser-tests.log）；新增及扩大商品保存五文件157项组件测试通过（.local/fission-product-sync-components-tests.log）。新增spend-admin-access入口后，当前代码62文件第二轮完整串行回归597项全部通过、零失败/跳过（.local/fission-quality-all-entries-final-repaired-tests.log，约927秒），不是把不同状态的增量结果相加。以上均为工程测试，不替代下列真实验收。

2026-11-28后续核对：离线对账补齐reference-lookup，实际派发/对账/发布门12阶段契约及相关五文件77项通过（.local/fission-lookup-invoice-stage-contract-tests.log）。新增logic、media-logic、legacy-reference三入口，分别95、18、12项通过，覆盖此前未登记的29个文件；当前入口去重92文件，不把此前62文件597项结果追溯为92文件全量通过。旧超时夹具缺Headers的首次失败及修复见实施记录17.77。

上述局部验证之后，再对当前92文件执行了一次完整串行回归：724项全部通过，零失败/跳过/取消（.local/fission-quality-all-92-files-final-tests.log，约965秒）；全工作区类型检查通过（.local/fission-quality-all-92-final-workspace-types.log）。该结果覆盖17.76至17.77后的代码，仍不能替代真实语料、供应商和生产验收。详见实施记录17.78。

## 按实施批次核对完成定义

下表对应完整修改方案第12、15节。工程测试证明相应契约或故障分支，不将模拟网关和一次性数据库扩大解释为真实质量、供应商或生产验收。

| 批次 | 当前可核对证据 | 未闭合的验收出口 |
| --- | --- | --- |
| A 基线与契约 | 策略、字段、费用契约及超时/原句/上下文回归已纳入质量入口 | 尚无本方案授权的50至100条真实固定名单、源hash、独立标注及部署硬件/模型耗时基线 |
| B 限额与门控 | 600秒/250MiB统一策略、原句/主张分层、质量状态及付费前门的代码和边界测试 | 尚无真实正常集自动合格率、跳过率、误改率及冻结阈值证据 |
| C 长视频运行时 | 片段账本、租约/心跳、owner隔离、覆盖、未知执行和600秒合成媒体恢复测试 | 尚无实际目标部署的吞吐P95、冷启动、长视频资源/公平调度基线和SLA审批 |
| D 自动纠错与知识 | 局部及备用识别、事实来源/SKU/有效期、隔离记忆、未知派发防重的专项测试 | 尚无真实留出集纠错精确率、品牌/数字/否定词独立标注和恢复收益校准 |
| E 理解与脚本 | 动态窗口、叙事融合、证据回取、创意筛选及脚本质量门契约测试 | 尚无真实连续视频供应商能力验收、新旧独立盲评及评审器校准 |
| F 执行与质检 | 分镜编译、模型绑定、FFmpeg编辑、候选隔离/交付凭据、费用派发及历史付费保护测试 | 尚无明确授权的真实付费小样本、供应商动作/运镜和商品质量对照、可信费用/账单退款核验 |
| G 灰度发布 | 默认关闭的新任务灰度、诊断、迁移升级夹具及发布门版本2/有效期/回滚工具测试 | 尚无本候选制品的实际备份恢复及同schema回滚、七类有效验收证据、发布审批和真实小队列观察 |

当前不能把任一批次标记为达到全部验收出口，也不因此认定代码没有实施。源码中的analysis-policy GET、rollout PUT及任务进度入口已经存在；原设计第8.2节的“尚未实现”是设计时状态，实际落点见fission-original.ts、reference-analysis-runtime.ts、FissionQualityProgress.tsx及相应测试。现有旧发布报告不能用于声明本次迁移集合、代码制品或真实验收通过。

## 真实验收仍需

2026-11-30用户后续已明确确认指定目录这批素材均已授权；不再以缺少独立授权文件阻断这批素材的本地优化。已定位185条实际视频及3张缓存主图，新增quality:prepare-real-corpus并实际完成60条分层真实素材的源hash、完整解码、实际时长和分段覆盖预检，60条全部通过且hash唯一。四条跨时长真实视频的场景/运动诊断发现一条分数帧率少采一帧误拦截，修复后原四条全部通过；六文件62项回归及单线程全工作区类型检查通过，详见实施记录17.81。此进展替代下文早先的“未取得真实授权素材”状态，不代表独立质量标注、模型效果或生产验收已经完成；授权声明引用保存在私有预检报告中，不自动改写历史数据库版权字段。

2026-11-30补充：新增quality:verify-corpus-media用于用户明确指定的实际源文件与评测清单一一核验，不自动访问业务库或外发；test:quality:corpus-media与现有评测共31项通过，详见实施记录17.79。此项仅补齐验收准备能力，未取得真实授权素材或完成真实质量验收，不改变下列缺口。

1. 指定有可核验授权的50至100条固定真实素材和商品/SKU事实来源；完成一次性标注、基线、新旧盲评及自动评审校准。普通线上素材不因此变成逐条人工必审。
2. 确认连续视频网关实际协议与模型能力，使用授权片段评估动作完成、运镜方向、跨窗叙事及音画关系。登记指纹和本地HTTP模拟不能证明实际模型具备这些能力。
3. 核验全部十二计费阶段的合同、最高扣款或明确不收费依据、供应商账号/价格、真实账单及退款。内部预留和报价观察不等于供应商现金封顶或真实发票。
4. 如需真实付费小样本，先取得明确的企业/素材/模型/金额上限和重生成授权；本次实施请求不自动授予这些权限。
5. 在受控备份恢复环境演练实际数据库和媒体恢复、升级与同schema回滚；为同一冻结候选制品取得全部发布证据及审批后，才能排空旧worker、迁移和小比例新任务灰度。

没有以上真实输入或授权时，保持默认关闭、保留历史任务和企业隔离，不伪造passed证据、不擅自调用收费模型、不操作生产以制造验收结果。

2026-11-30第一批Q2：新增0132和独立下一付费派发暂停接口，涵盖公共费用提交、未绑定金额聊天、供应商守卫及镜头提交；成功回执和已付费镜头不受暂停影响，未知执行不释放占用。该批没有扩大预算或新增补证/音频修复，作为历史记录保留。

2026-11-30持续推进：新增0133/0134、定向补证账本、新任务最多18次复核合同、一次本地音量修复、owner/绝对期限、原观察与有效观察分离、恢复继承、批次部分成功、未知worker合同过滤、准入版本3/第八项，以及有数据库互斥锁的迁移执行器。增加严格/韧性同观察离线对照工具。历史任务预算不变，不自动重生成收费视频。仍无后台自动唤醒，真实固定集质量/费用/盲评、兼容回退实物制品、备份恢复和生产切换/分档灰度未完成。以专项实施记录为准，不标记全专项完成。
