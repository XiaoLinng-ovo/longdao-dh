# Seedance 视频网关排查与修复验证

日期：2026-11-16。

## 原因与实测

- 生效配置引用正确，模型为 `seedance-2.0-mini`，网关为 `ai.longdaoec.com`。
- 历史任务 `25785ff3-d610-4b7e-91e4-68c45d403b3f` 最近一次提交返回 HTTP 400；上游请求 ID 为 `b0671eef-4b39-4751-8ffd-c3849d96fde1`。历史记录未保存原始错误消息，不能把后续复现消息当作该次历史响应原文。
- 以当前配置、合成参考图和原请求结构复现：HTTP 400，`resolution is required`。
- 补入 `resolution=720p` 后，还观察到要求 `X-Video-Operation` 的 HTTP 400。
- 补齐 `resolution=720p`、匹配尺寸的 `ratio` 和 `X-Video-Operation: image-to-video` 后，返回 HTTP 409、`video_pricing_changed`，响应头 `x-video-dispatch: rejected`。对应请求 ID：`92fd95b9-2cd5-46a6-94e6-dd032dc4eb3a`。
- 以上定位为提交协议问题，不是已证明的参考图缺失问题。补齐参数后仍存在网关报价协议阻塞；没有证据证明真实生成已成功，也尚未确认该模型全部可用时长组合。

## 本次修复

1. 仅对上述网关的 `seedance-2.0-mini` 启用参数适配：`720x1280` 对应 `720p / 9:16`，`1280x720` 对应 `720p / 16:9`，POST 增加图生视频操作头。
2. 保留原始请求秒数和参考图文件，不自动换长档位，不影响其他模型的提交协议，也不对已保存任务重新提交。
3. 对已知上游错误消息做白名单中文映射，保留安全错误码和请求 ID；不直接保存可能包含密钥、提示词和链接的原始响应。
4. 错误记录增加实际请求尺寸、秒数、分辨率、比例、操作类型和明确拒绝标记。
5. 对 HTTP 409，仅当错误码为 `video_pricing_changed` 且上游明确标记未派发时清除未提交镜头检查点，允许后续显式重试。普通 409、网络中断和 5xx 继续保留检查点并阻止重复付费提交。

## 验证

通过：

```powershell
node --import tsx --test tests/video-request.test.mts tests/video-seedance-gateway.test.mts tests/video-submission.test.mts tests/video-provider-retry.test.mts tests/video-provider-progress.test.mts tests/video-duration-policy.test.mts
node --env-file=.env --import tsx --test --test-concurrency=1 tests/video-submission-checkpoint.integration.test.mts tests/ai-source-bindings.integration.test.mts
npm run typecheck --workspace @longdao/server
```

- 第一组 36 项通过，覆盖横竖屏真实 multipart 序列化、参考图文件内容、原秒数、其他模型协议不变、敏感信息过滤、失败不自动重发、旧任务续跑。
- 第二组串行执行 10 项通过，使用临时隔离数据库，覆盖拒绝后检查点清理、结果未知时禁止重提、配置实时引用、报价绑定和已有付费任务保护。并行复跑曾在临时数据库迁移阶段触发 PostgreSQL `53100 / No space left on device`；临时库清理后串行复跑成功，未修改业务库。
- API `/api/health` 返回 `healthy`、数据库 `connected`。

扩大回归另外发现两项未通过，均不在本次补丁修改范围：

- `tests/original-shot-duration.integration.test.mts`：真实 MinIO 存储返回 `XMinioStorageFull`，触发 `STORAGE_CAPACITY_EXCEEDED`。这是磁盘可用空间阈值，不是内存不足。未删除用户对象、修改阈值或绕过存储保护。
- `tests/fission-video-config.integration.test.mts`：旧断言仍要求普通用户 `allowedDurations=[5]`，与现有开放多时长实现不一致；本次未改动该功能或测试来掩盖失败。

## 尚未完成的外部对接

完整生成仍需要网关提供当前部署版本的报价接口契约：报价获取路由、认证方式、参数、返回凭证及提交时的凭证传递方式。公开模型列表不含这些字段，原厂生成接口文档不能代替定制网关的报价契约。

未伪造报价、绕过计费校验、自动重跑历史付费任务；本次不能宣称整个视频生成流程已经通过。取得网关契约并完成报价对接、恢复存储可写后，才能进行真实生成闭环验收。
