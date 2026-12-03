# 原创任务两次重试策略（2026-12-02）

## 修改范围

- quality-resilience.ts 新增共享 qualityRetryPolicy，maxRetries=2，语义为首次尝试加最多两次重试。
- ORIGINAL_ADAPTATION_INVALID 的纠错提示保留具体错误原因，并追加：请严格遵守要求的固定枚举值，不要输出多余解释。列出 method 与 reason 的固定枚举，要求只返回 JSON。
- original-plans.ts 对结构校验、内容适配校验、事实拒绝和 JSON 格式错误采用最多三轮尝试。适配错误来自校验回调、带错误码的异常或 provider failed metadata 时均能识别；未知请求状态、权限撤销、普通服务失败不因此盲目重发。
- 每轮纠错携带 validationAttempt，避免两次相同错误反馈被请求台账视为同一个请求，导致第二轮重试无法实际执行。
- creative-request-journal.ts 的 script/audit 上限同步为三次调用，concept 仍为一次；保持请求结果未知时禁止重发，以及金额授权、暂停派发、工作空间和执行租约校验。

## 视频恢复与任务默认值

- output-delivery-policy.ts 新增有界恢复执行器，仅恢复已有任务的 poll/download 阶段连接失败、超时或408/429/500/502/503/504。不会改动公开交付SQL条件。
- generation.ts 将恢复器接入实际原创视频持久化流程，复用原脚本、已完成镜头和上游任务号；按数据库剩余 max_retries 限额恢复，记录 retry_count 与 retried 事件，检查当前执行租约。
- generation-task-create.ts 中新建原创 storyboard/product-video/batch-fission 的默认 maxRetries 改为2；显式覆盖保留，frame-analysis 的默认3次不变。没有批量修改历史任务。
- generation-timeout.ts 不再将原创 storyboard 的超时重试额度强制提高到3，保留原有历史 frame-analysis 修复逻辑。
- 视频恢复轮次与底层 GET 的既有瞬时网络重试不是同一层；未改动底层提交/查询适配器。

## 保留边界

- 提交结果不明确、上游已失败或取消、鉴权失败、时长不一致，不自动重投付费视频生成；仍需按原有确认与恢复流程处理。
- 成片质量不合格、原声与脚本不一致等问题不通过增加重试降级为交付成功；maxAutomaticVideoRegenerations 仍为0。
- 候选隔离、审核回执与媒体校验和匹配、用户访问权限和已授权金额上限均保持原有约束。
- 旧任务显式 maxRetries=0 不自动迁移；本次没有部署、修改业务任务或调用真实付费模型。

## 验证记录

- 17个相关非数据库测试文件：114项通过，涵盖适配错误第三轮成功、第三轮仍失败、断点候选、两轮格式纠错、旧脚本与镜头行为、权限取消和固定上限。
- 本地真实HTTP视频夹具：两轮恢复均查询同一个任务号，生成 POST 始终只有一次，不发生第二次付费提交。
- 数据库集成测试使用临时数据库：新任务默认2、显式0、参考分析默认3、超时扫描不额外扩大分镜重试次数均通过。
- 创意台账集成测试：相同适配错误仍能形成三次不同请求，第三次能真正执行；第四次被额度阻断，未知请求仍阻断后续派发。
- 成品交付、暂停派发与不支持策略路由集成回归均通过。两组集成运行去重后共28项通过。
- 服务端 typecheck/build 和 git diff --check 通过；不是全仓库测试。
