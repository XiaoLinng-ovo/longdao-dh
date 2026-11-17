# 视频制作阶段耗时与进度优化验证

日期：2026-11-17

## 问题与范围

- 原进度将一个镜头的配音、报价、提交、排队、生成、下载及校验合并计数，因此镜头尚未完成时可能长时间停留在 0%。
- 截图不能单独证明具体耗时来自供应商排队、生成、网络下载还是本地处理；此次增加真实阶段反馈，便于区分等待位置。
- 不使用计时器虚增百分比，不承诺供应商生成速度或剩余时间。

## 本次优化

- 服务端记录报价、提交、恢复任务、上游排队/生成/失败/取消、下载、镜头保存，以及本地音画校验、字幕合成、拼接、封面提取等实际阶段。
- 视频制作按各镜头配音完成、视频生成并保存完成、镜头编码完成，各版本成片完成，以及最终结果持久化计数。
- 总步骤数为 `镜头数 * 3 + 成片数 + 1`；上游明确提供的百分比可作为当前步骤进度，没有返回则不猜测。
- 步骤百分比不是耗时百分比，各步骤实际耗时不相等；100% 仍以任务成功且结果持久化为准。
- 字幕在镜头编码时烧录，最终使用 FFmpeg stream copy 拼接，省去最终成片的第二次完整视频编码。
- 配音先校验再调用付费视频接口；上游任务号先保存再报告状态。
- 已保存任务号继续查询，已保存镜头复用；不因进度优化重新报价提交。提交结果不明确时仍阻止自动重复付费。
- 视频网关报价与平台内部算力计费保持独立。

## 验证结果

- 服务端类型检查通过：`npm run typecheck:server`。
- 后端进度、Seedance 协议、真实 FFmpeg 渲染等 4 个测试文件，共 38 项通过。
- 前端进度展示、创作工作区、活动状态及批次轮询等 4 个测试文件，共 29 项通过。
- 独立临时数据库中的进度持久化与提交检查点测试，共 3 项通过，无跳过项。
- 合计 70 项测试通过，包含字幕在拼接后各镜头可见、预设时长对齐、失败/取消反馈、状态同步恢复、已付费任务续查及避免不确定提交的重复请求。
- 集成测试使用本地模拟供应商与隔离数据库，不提交真实付费生成任务。

## 测试命令

```powershell
node --env-file=.env --import tsx --test tests/video-provider-progress.test.mts tests/video-seedance-gateway.test.mts tests/generation-progress.test.mts tests/original-duration.test.mts
node --env-file=.env --import tsx --test tests/generation-progress.integration.test.mts tests/video-submission-checkpoint.integration.test.mts
npm exec --workspace @longdao/web -- vitest run src/pages/content-fission/FissionBatchProgress.test.tsx src/pages/content-fission/FissionStageActivity.test.tsx
npm exec --workspace @longdao/web -- vitest run src/components/LoadingProgress.test.tsx src/pages/content-fission/FissionCreativeWorkspace.test.tsx
npm run typecheck:server
```

## 限制与上线说明

- 本轮未手动重启 API，未重新运行截图中的真实付费任务，未测得该任务优化前后的生产耗时。
- 供应商排队与生成速度、网络速度不能通过本地拼接优化保证缩短。
- 长驻进程需要加载新代码后才能使用新阶段反馈；旧任务不会回填无法还原的历史进度。
