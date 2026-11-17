# Seedance 报价与异步视频流程验证

日期：2026-11-17。

本报告补充并更新 2026-11-16 的阶段性排查结论。用户已提供当前网关契约；此前缺失报价接口契约的阻塞现已解除。

## 修改范围

1. 对 ai.longdaoec.com 的 Seedance 2.0 / 2.5 系列启用定制网关协议，其他提供方继续使用原协议。
2. 新镜头先校验实际参数和单张参考 PNG，再 POST /v1/sub2api/videos/pricing，参数为 model、operation=image-to-video、resolution、duration_seconds。
3. 报价缺失版本、参数回显不匹配、过期或请求失败时停止，不能调用生成接口。提交前再次检查有效期。
4. POST /v1/videos 携带 X-Video-Operation、X-Video-Pricing-Version 和每次新镜头检查点的独立 Idempotency-Key。生成 POST 绝不自动重试，也不在 409 后自动重新报价提交。
5. multipart 仅发送 model、prompt、seconds、resolution、aspect_ratio、generate_audio=false、input_reference；不再给 Seedance 发送旧 ratio/size 字段。
6. 返回任务号后立即持久化，再执行时长校验、轮询、下载。任务号存在时只 GET 状态和内容，不获取新报价、不再次提交。
7. queued / in_progress 继续查询；completed 才下载；failed / cancelled 立即停止并保留任务号，取消使用明确错误码 VIDEO_PROVIDER_JOB_CANCELLED。
8. 报价失败、本地校验失败、提交前停止会清理本次创建且未派发的检查点，支持显式重试。已经发出生成请求但结果不明的检查点继续保留，阻止重复付费。仅确认未派发的明确拒绝允许清理。
9. 保存配置指纹约束不变：续查使用原连接和 API Key，不能把已有付费任务换到新连接。

## 时长、比例与图片

- 横屏 1280x720 对应 resolution=720p、aspect_ratio=16:9；竖屏 720x1280 对应 720p、9:16。
- 网关适配层支持 Seedance 2.0 系列 4 至 15 秒整数、2.5 系列 4 至 30 秒整数，不向上取整或自动延长。
- 当前分镜系统仍保持既有单镜头最多 12 秒的约束，因此新分镜使用模型范围与此上限的交集，即 Seedance 4 至 12 秒。没有擅自扩大分镜/口播结构的时长上限。
- 已提交镜头不再被新的提交时长限制阻止续查；未提交镜头仍全部预检，实际返回视频继续校验时长。
- 参考图在现有转 PNG 流程后再验证格式、单帧、10 MiB 限制和宽高各不超过 4096；已有任务续查不重新验证提交用图片。

## 计费边界

平台内部 50 算力规则、额度预留和扣费逻辑未修改。网关 pricing_version 仅用于外部接口协议，不是平台内部报价版本。外部金额不用于内部计费，也不会创建或修改内部额度预留。

报价凭证和 API Key 不写入诊断记录；错误记录只保留安全分类、阶段和安全请求 ID。生成任务内容仍通过认证下载接口获取，不跟随提供方返回的其他 URL。

## 验证

隔离 HTTP 测试与回归：

```powershell
node --import tsx --test tests/video-request.test.mts tests/video-seedance-gateway.test.mts tests/video-submission.test.mts tests/video-provider-retry.test.mts tests/video-provider-progress.test.mts tests/video-duration-policy.test.mts tests/billing.test.mts tests/ai-original.test.mts tests/original-plans.test.mts tests/original-duration.test.mts
node --env-file=.env --import tsx --test --test-concurrency=1 tests/video-submission-checkpoint.integration.test.mts tests/ai-source-bindings.integration.test.mts
npm run typecheck --workspace @longdao/server
```

- 非数据库测试共 79 项，包含本地 FFmpeg 全部预设成片时长合成；数据库隔离测试共 11 项。数据库使用临时库并在结束后删除，不写入业务数据。
- 覆盖真实 multipart 字段、匹配报价、保存任务号顺序、取消终态、过期报价、HTTP/网络异常、请求结果不明防重提、旧任务续查与本地计费回归。
- 当前真实配置 seedance-2.0-mini 的 5 秒图生视频报价 HTTP 200，返回有效 pricing_version。请求 ID：5ecd66dc-e56a-46bc-b303-968f4c847436；未输出凭证值或金额。
- 另使用新生成适配器运行真实报价，在生成 POST 发出之前主动停止，确认新报价解析和有效期检查通过，generationSubmitted=false。
- 本地 /api/health 返回 healthy、database=connected。当前 API 为 tsx watch 开发进程，未另外启动重复实例。

## 未验收范围

本次未提交真实付费生成、未重跑历史任务，不能据此声称真实外部视频生成闭环已成功。真实生成、上游排队/内容审核、成片写入用户存储仍需一次有意发起的实际任务验收。此前出现过 MinIO 可用空间不足，本次本地合成测试未覆盖真实对象存储写入，也未删除用户文件或降低存储保护阈值。
