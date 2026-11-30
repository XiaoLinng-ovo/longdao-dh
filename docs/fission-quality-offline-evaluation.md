# 裂变质量离线验收

日期：2026-11-27。状态：统计工具已实现，真实素材验收尚未执行。

2026-11-30补充：用户已在当前会话明确确认指定采集目录整批素材已授权，按该声明继续本地真实素材预检，不重复要求用户提交同一授权。素材使用授权不等于采集价格/宣传已核验，也不自动赋予收费生成或生产发布权限。

## 真实素材准备

quality:prepare-real-corpus用于已定位本地MinIO对象的固定名单准备，与下述统计评测器分开。它读取私有discovery索引，不查询或改写业务库；仅允许http://127.0.0.1:9000的MinIO端点、指定workspace前缀及longdao-assets桶，无存储恢复/服务启动、外网下载或模型调用。

~~~powershell
npm run quality:prepare-real-corpus -- --inventory .local/fission-media-discovery-20261130.json --output .local/fission-authorized-real-corpus-20261130 --authorization-ref "当前会话用户于2026-11-30确认整批素材已授权" --count 60
~~~

- 输入有资产的视频按不超过30秒、30至60秒、60至120秒、超过120秒四层轮转抽取，层内按商品覆盖数优先、素材ID的稳定哈希排序；不依赖数据库返回顺序。此为诊断长视频的抽样策略，不是统计评测器30/60/180/600分组的替代，也不是随机/独立性证明。
- 输出目录必须不存在，素材流式写入且独占创建，检查本地磁盘余量；逐条大小和SHA256与资产记录核对，再FFprobe获取实际时长/轨道，并以单线程FFmpeg完整解码。只允许本地文件协议和已知容器，不截取前60秒冒充全片。
- 实测时长执行现有600秒/250MiB/4096尺寸门和planReferenceAudio，检查首尾连续覆盖。音轨缺失、字幕轨道、声明与实际时长差单列；解码可用不等于口播清晰、OCR正确或脚本优秀。
- preflight.json逐条保存固定selectedIds、来源绑定、用户确认依据、哈希、实测媒体、分段计划和失败阶段。失败不从名单删除、不自动替补、不发起模型调用；完成时source-index.json只列媒体预检通过的文件，不可单独将该子集冒充完整60条质量结果。未完成/失败输出保留供定位，重跑应使用新目录，不自动覆盖或清理。
- 预检报告不是EvaluationCorpus：没有编造normalMaterial、参考转写、实体正确标签、新旧成绩或盲评。应在后续评测转换时保持原名单中的失败/未知记录，并独立核对真实源hash去重和标注。报告qualityAssessed与productionApproval保持false，不自动生成发布passed证据。

供应商费用证据可先用[只读离线账单对账工具](fission-supplier-cost-reconciliation.md)核对原始请求、继承去重及账单文件哈希；该报告固定标明非全链路总成本，不能据此自动把本工具的costComplete改为true。

## 运行边界

工具只读取一个本地JSON文件，输出聚合报告，不连接业务数据库、下载素材、上传音视频、调用模型或创建生产任务。不加载.env，不自动覆盖已有报告。导出与标注原始文件应留在受控私有目录；不要提交客户素材、口播、密钥或来源授权凭据。

~~~powershell
node --import tsx scripts/evaluate-fission-quality.mts --input .local/fission-evaluation/cohort.json --output .local/fission-evaluation/report.json
~~~

省略--output时输出到标准输出。输出文件已存在时失败，不覆盖。输入最多16MiB、1000个独立源、合计200万文字字符；单段转写最多40000字符。CER去除NFKC规范化后的标点和空白，按Unicode字符计算编辑距离；完整相同前后缀仅作为算法优化，不丢失计数。真实差异矩阵累计超过2000万格时拒绝，不截断原句或生成部分通过报告。

## 冻结语料

### 实际源文件预检（2026-11-30）

已有评测JSON校验源hash格式，但不会读取原视频。新增纯本地命令，核对每个评测样本与实际文件的字节身份，包括失败、跳过和未知结果，不得只提供成功素材：

~~~powershell
npm run quality:verify-corpus-media -- --corpus <评测JSON> --index <素材索引JSON> --root <私有素材目录> --output <新预检报告JSON>
~~~

索引严格为如下结构，路径使用相对root的正斜杠路径；id必须与评测samples一一对应，不多、不少、不重复：

~~~json
{"version":1,"files":[{"id":"sample-1","path":"sources/one.mp4"}]}
~~~

使用现有v1/v2评测输入，包括标注/两版运行均未评估的合法输入。每个源文件必须非空且不超过262144000字节，顺序流式SHA256核对，不将视频全量读入内存；解析后的目录联接/符号链接不得指向root外部。两份JSON各最多16MiB，数量沿用评测上限1000。文件读取期间可观察的大小、修改时间变化会拒绝。仅在受控、不被并发改写的私有目录运行，本工具不提供对恶意并发换目录的操作系统级沙箱保证。

报告只输出文件数、总字节和排序后id/hash/字节绑定的聚合指纹，不输出逐文件id、源hash、路径、口播或授权内容。输出独占创建；失败只返回固定错误，不打印系统路径或上游数据。不得把原始索引、语料和授权文件提交仓库。

sourceBytesVerified只代表核对时的文件字节一致，不验证解码、真实时长、素材授权、SKU资料、冻结时间真实性、盲评质量或模型效果。authorizationVerified、mediaDecodingVerified、durationVerified、qualityVerified、productionApproval始终false。不会读取.env、连接业务库、下载/外发或调用模型，也不会填造标注、运行结果或发布门证据。预检报告不能代替真实质量报告和发布审批。

运行npm run test:quality:corpus-media验证本地合成文件和CLI边界；这些不是获授权真实视频验收。

先选50至100条有授权的真实素材，按声音清晰程度、口音、音乐、品牌、数字、否定、字幕冲突、多镜头和30/95/180/300/600秒覆盖选取。在运行新旧链路前固定名单、源文件hash、normalMaterial分类、标签和一次性标注。留出集不得用于自动纠错记忆训练。每个源hash只允许一个样本，不能复制同一视频增加样本量。

baseline/optimized必须使用同一完整名单，包含失败、跳过、取消后未交付和供应商执行未知的任务。不要只导出有成片或容易解析的任务。取消可归入skipped并在私有导出记录中保留原因。本工具无法独立证明导出包含所有任务，执行前仍须核对冻结名单。

## 输入格式

支持原有v1及新增实体/分项标注的v2。以下是单样本v1合成格式示例，不是真实验收报告，也不会通过50源/50盲评和真实素材门槛。各版本定义的字段均必填，未知明确填null或unassessed；额外字段拒绝，不能把v2字段混入v1。

~~~json
{
  "version": 1,
  "cohortId": "synthetic-example",
  "authorizationRef": "fixture-only-not-customer-data",
  "kind": "synthetic",
  "frozenAt": "2026-11-27T00:00:00Z",
  "baselineVersion": "old-code-and-model-config-revision",
  "optimizedVersion": "new-code-and-model-config-revision",
  "samples": [{
    "id": "sample-1",
    "sourceSha256": "0000000000000000000000000000000000000000000000000000000000000000",
    "durationSeconds": 95,
    "normalMaterial": true,
    "tags": ["clear-mandarin-holdout", "brand"],
    "expectedTranscript": "这是示例口播",
    "baseline": {
      "analysis": "qualified",
      "delivery": "qualified",
      "transcript": "这是示例扣播",
      "elapsedMs": 120000,
      "corrections": [],
      "charges": [{"amount": "1.200000", "currency": "CNY"}],
      "costComplete": true,
      "criticalFactViolations": 0
    },
    "optimized": {
      "analysis": "qualified",
      "delivery": "qualified",
      "transcript": "这是示例口播",
      "elapsedMs": 140000,
      "corrections": [{"adopted": true, "correct": true}],
      "charges": [{"amount": "1.300000", "currency": "CNY"}],
      "costComplete": true,
      "criticalFactViolations": 0
    },
    "blindPreference": "optimized"
  }]
}
~~~

- kind只能是synthetic或authorized-real；authorizationRef只写私有授权记录标识，不写密钥或完整授权文件内容。工具只能校验声明，不能独立证实授权。
- analysis/delivery均为qualified/skipped/failed/unknown。delivery合格要求analysis合格，不能把HTTP成功直接标合格。
- expectedTranscript为一次性人工参考标注，null表示尚未标注；可靠无口播的标注用空字符串。transcript的null表示没有可靠输出，不能用空串冒充成功转写。
- corrections一项对应一次候选决策；adopted表示实际自动采纳，correct是独立评估结果，未评填null。不统计未采纳建议为成功纠错，没有样本或未评不能得到100%精确率。
- charges必须包括全部阶段和失败/跳过尝试；未计量的本地资源成本不能擅自填0。金额是最多6位小数的非负字符串，按币种分别汇总；未知amount填null并令costComplete=false。继承已付费结果不能再记一笔新支出。
- elapsedMs是该源从入队至终态的全链路耗时，未知null；报告不把未知当0。criticalFactViolations是该版本新稿/成片中独立核查发现的关键SKU、无依据价格、材质或保证性功效误用例数，未核查null，不是模型自己打分。
- blindPreference是隐藏版本标签后评定baseline/optimized/tie/unassessed。只有两边都有合格成片才能给出前三种结果，缺少成片不伪造盲评；缺成片仍留在全样本分母。

## v2实体与分项盲评

这是研发固定语料的一次性标注合同，不是线上每条视频增加人工审核。业务自动纠错、脚本和成片仍走自动链路；真实语料标注用于评估误改、校准证据阈值并比较新旧版本，不能用合成数据冒充已验收。

v2保留全部v1字段，将顶层version设为2，每个样本必须另外提供entityAnnotations数组及blindDimensions对象。以下仅展示新增样本字段，完整输入仍需保留既有新旧运行结果、授权、源hash和版本等必填项；示例expectedTranscript为“𠮷牌500毫升，不漏水”，baseline.transcript为“𠮷牌600毫升，不漏水”，optimized.transcript为“𠮷牌500毫升，漏水”，其他运行字段仍按上文填写。

~~~json
{
  "entityAnnotations": [
    {"kind":"brand","start":0,"end":2,"baseline":"correct","optimized":"correct"},
    {"kind":"number","start":2,"end":7,"baseline":"incorrect","optimized":"correct"},
    {"kind":"negation","start":8,"end":9,"baseline":"correct","optimized":"incorrect"}
  ],
  "blindDimensions": {
    "hook":"optimized",
    "benefitConnection":"tie",
    "spokenNaturalness":"optimized",
    "demonstration":"optimized",
    "cameraExecution":"baseline",
    "rhythm":"optimized",
    "productConsistency":"unassessed"
  }
}
~~~

### 实体标注

- kind为brand、number、negation或specification。标注判定的是源口播转写是否准确保留对应实体，不是商品宣传是否真实；原作者说法与当前商品FactPack仍分开，不因目录里有另一个规格而改写参考原句。
- start/end是原始expectedTranscript按Unicode码点计数的零基半开区间，取Array.from(expectedTranscript).slice(start,end)。先定位原文本，不对它做NFKC、去标点或UTF-16下标转换后再套回；“𠮷”占1个码点，品牌“𠮷牌”是[0,2)。CER仍使用自身规范化口径，不能混用两套位置。
- 每次出现完整标注一个品牌、数值加单位、否定或规格实体，不拆成每个数字来虚增正确率。数值与规格可在不同kind使用同一区间；同一kind的重复或重叠区间拒绝，不能把同一词重复计样本。同类相邻区间允许。实体范围和标签应在评测运行前冻结，留出标注不回流训练记忆。
- baseline/optimized结果只能为correct、incorrect、unassessed，是独立核查结论。工具不凭字符串包含、模型自评或语义流畅度补造正确标签。转写null或空白不能声明correct；确有对应内容遗漏可标incorrect，没有可靠核查依据则unassessed。没有参考文本时实体数组只能为空。
- 每片最多300个标注，全语料最多20000个；超限直接拒绝，不截断实体。v2的四类同名风险标签若存在却没有对应实体，会在taggedSourcesMissingAnnotations报告并阻止声明的标注完整性门。工具仍不能独立证明标注员列出了所有实体，annotationCompleteness始终为not-independently-verified。

entities.kinds按四类分别报告annotationCount、annotatedSources、taggedSources及缺标注素材数；每版包含correct/incorrect/unassessed、已评估错误率、全标注错误率、缺转写/空转写素材数和“该素材所有本类实体均正确”的素材级Wilson证据。任何未评结果使全标注errorRate为null，不把已评子集错误率冒充完整正确率。没有实体时错误率为null，不补100%正确。

paired仅对两版都已评估的同一标注计improved（旧错新对）、regressed（旧对新错）、stableCorrect、stableIncorrect，其余明确unassessed。同片100个实体的逐条计数可以是100，但只贡献1个素材级区间样本；不按100次独立实验计算置信度。不同kind或风险组可能重叠，不能把它们相加为独立素材。

### 七项盲评

blindDimensions七个键必须全部存在，分别为钩子hook、卖点衔接benefitConnection、口语自然度spokenNaturalness、演示demonstration、运镜执行cameraExecution、节奏rhythm、商品一致性productConsistency。每项取baseline/optimized/tie/unassessed，不能用模型打分或总体偏好自动填充。两边没有合格成片时只能unassessed；真正未评的维度也保留unassessed，不用tie掩盖缺评。

先将两版映射成隐藏版本的A/B并独立随机安排呈现顺序，再记录分项和总体偏好，最后映射回固定样本的新旧版本。映射、盲法、授权和审阅记录保留于受控私有证据中；工具不能独立验证盲法或评审者身份。总体偏好与分项选择不强制相同，例如新片总体更好但运镜更差，应如实分别记录。演示或运镜单项变差不能被总体70%偏好描述成该单项也提升。

blindDimensions.dimensions逐项提供四种偏好数量、eligiblePairs、assessed、偏好率、全队列胜出率及素材级不确定性。tie是已评非胜出，unassessed单列；按eligiblePairs检查完整性，失败素材仍留在全队列尝试数中。实体及分项结果同时出现在现有风险/时长分层中。v1报告available=false，不根据其原有总体偏好推断任何实体或单项标签。

### v2判定与指纹

v2沿用原有初始数值门，并增加三个声明完整性门：风险标签对应实体不缺失、所有声明实体在两版均已核查、所有可比较成片对七项均已评估且至少有可比较对。它们只检查输入证据是否齐备，不证明标注真实、不设未经校准的实体错误率或各维度胜出阈值，也不是自动发布批准。v1门槛不变，不能通过升级版本把旧缺失标签变成通过。

v2冻结语料指纹增加标注版本、kind和原文本区间；调整实体先后顺序不改变冻结名单指纹，增删实体范围或参考原句会改变它。新旧实体判断和盲评结果属于运行结果，改变它们会改变resultFingerprint，不改冻结范围指纹。报告只含聚合，不输出实体文字、区间、样本ID、源hash或授权凭据；标签/版本/语料ID仍需使用非敏感标识。

## 报告与判定

报告同时提供常规集自动合格解析率、全队列解析/交付/跳过/失败/未知数量、缺失转写、CER、采纳纠错精确率及未评数量、关键事实误用、P50/P95、币种费用和每条合格交付成本。合格成本使用全部任务全部阶段费用除以合格成片数，失败费用不能排除。任一成本不完整时只列已知金额，不输出虚假的合格总成本。

初始指标筛查要求：真实授权声明、至少50个独立源、至少50个实际盲评对、正常集解析率>=90%、采纳纠错精确率>=99%、clear-mandarin-holdout留出集CER<=5%、已交付结果关键事实全部评估且已知误用0、盲评偏好>=70%、所有可比较成片对均已盲评、两版费用和耗时完整。该门槛是保守的初始工具策略，须基线评估后冻结，不能代表统计显著性或线上永远无误。

### 风险与时长分组

stratified.policyVersion=1增加固定风险标签和时长分组，不改变v1输入合同或全队列初始验收门槛。固定标签为brand、number、negation、accent、music、subtitle-conflict、multi-shot、clear-mandarin-holdout；其他自由标签仍在tags保留计数，不自动扩张为大量详细报告。标签须在新旧链路运行前冻结，不能看结果后重标来提高通过率。

时长组为(0,30]、(30,60]、(60,180]、(180,600]秒，与既有durationBuckets一致。每组同时输出两版解析、交付、纠错、全文CER、费用、耗时、素材级不确定性和盲评数据，使用同一完整子名单。失败、跳过、未知执行、缺失转写、未评纠错、未评盲评及未知费用保留原规则；空组比率为null，不生成100%结果。没有合格成片时不能补造可比较盲评对。

风险标签可重叠，不能相加为独立素材总数。brand/number/negation组的CER仍是该组每条素材的全文转写错误率，不是品牌词、数字或否定词的实体级准确率；实体级及分项盲评由上述v2明确标注提供，v1没有这些依据。分组没有新增质量通过阈值，也不输出新旧配对显著性结论，不能因某个小组全对就代替全队列验收。输出不包含原句、样本ID或源hash。

### 小样本与未评估的不确定性

baseline/optimized的uncertainty以去重后的素材为单位，分别报告常规集解析成功、全队列合格交付，以及存在自动采纳纠错的素材中“该素材所有已采纳纠错均正确”的结果。blindPreference.uncertainty以每个素材的新旧成片对为单位，把optimized记为胜出、baseline/tie记为非胜出、unassessed单列。

每项包含successes、failures、unassessed、assessed、total、assessedRate、fullCohortBounds，以及已评估样本的95% Wilson score区间。无已评估样本则assessedRate和区间为null；无总体样本则全队列界限为null。存在未评估样本时，全队列最坏界限为successes/total，最好界限为(successes+unassessed)/total，不能只展示已评子集高分。任务的failed/skipped/unknown执行结果不算解析或交付成功，也不作为缺少标注从任务成功率分母中删掉。

素材纠错结果的success要求该素材的所有已采纳修正都有正确标注；任一修正已知错误，该素材就不是全对，即使其余修正尚未评估。没有已知错误但存在未评修正，记为unassessed。没有采纳修正的素材在withoutAdoptedCorrections单列，不充当正确纠错样本。原有逐条corrections.precision、未评数量及99%初始门槛仍保留；素材全对率及其区间不是逐条精确率或逐条99%目标的替代指标。

区间使用z=1.959963984540054、n=assessed、p=successes/n，中心为(p+z*z/(2*n))/(1+z*z/n)，半径为z*sqrt(p*(1-p)/n+z*z/(4*n*n))/(1+z*z/n)，结果限定在[0,1]。例如1个素材全对时点估计为1，但区间下界约0.2065，不能报告成已证明稳定100%。同一素材的1000条修正仍只提供1个素材级结果，不按1000次独立试验扩大样本量。

这些只是独立二项样本假设下的近似区间；hash去重不证明随机抽样、作者/商品之间的独立性、真实盲法或标注正确。字符编辑错误及同片多次纠错不满足该简化独立单位，工具不为CER生成伪精确的字符级区间，也未实施新旧配对差异显著性检验。报告固定acceptance.statisticalConclusion=not-established和productionApproval=false；离线初始数值目标即使通过，也不能据此宣称统计显著或自动放行生产。输入v1格式及现有阈值未改变，新增报告字段只用于补充证据。

报告有冻结名单/标注/版本指纹和完整输入结果指纹，不输出原句、逐条源hash或授权凭据。标签/版本/语料ID会出现在报告，需使用非敏感标识。报告不替代字段映射、租户隔离、预算并发、性能公平性、真实浏览器端到端、付费小样本及回滚演练。provisional-targets-met仅表示输入声明的离线初始数值门槛满足，不意味着整个方案完成或可以直接发布。
