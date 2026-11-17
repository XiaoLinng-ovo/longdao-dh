# 裂变创作工作流优化与验证记录

日期：2026-11-13。

## 交付范围

新批量裂变工作台采用以下流程：

选中已入库参考素材 → 确认真实商品资料和商品图 → 确认脚本创作费用 → 后台理解原片画面与口播 → 生成新脚本、新口播、新分镜 → 编辑并确认分镜 → 独立确认视频费用 → 制作并查看成片。

- 原视频画面拆解、原口播转写和校对仍在后台执行，不从创作链路删除。新运营界面不展示原片分析、原转写或内部视频提示词，普通用户的新流程任务接口也裁减原始诊断数据。管理员保留诊断读取能力。
- 最终成果包含各版新创意、完整新口播、画面、字幕、运镜、转场及模型实际返回的拍摄剪辑建议。支持编辑、复制和 TXT 导出；旧结果未提供的建议不伪造。
- 进入、刷新或切换素材不提交新的付费创作。脚本阶段将参考理解与依赖的新脚本一起报价，确认后才创建任务；视频阶段另行确认。
- 普通用户没有视频权限或视频连接不可用时，仍可创作脚本。视频配置缺失明确提示，不误报为视频已就绪。
- 脚本编辑不会覆盖其他版本；编辑期间禁止确认和导出未保存内容。商品修订、参考资产、时长、版数或脚本内容变化后，旧确认不可继续用于视频制作。
- 批次串行派发；参考理解失败会取消依赖任务并释放预留。逐版保存脚本检查点，失败重试只补齐缺失结果；需要重新计费的重试必须重新确认。
- 自动校验不能伪造人工转写确认。存在未核实的口播疑点时停止仿写，不用通用脚本冒充成功结果。
- 无音轨的视频可使用有依据的无口播路径；有音轨但识别或校对失败的素材不会被自动当作无口播视频放行。

## 测试结果

| 范围 | 结果 | 重点 |
| --- | --- | --- |
| 前端相关测试，4 个文件 | 71 项通过 | 工作台恢复、多版脚本编辑、隐藏原片分析、新口播与导出、视频配置失败不阻塞脚本 |
| 后端串行回归，10 个文件 | 55 项通过 | 新流程集成、参考证据、批次与配额、真实 FFmpeg 成片、失败续跑、配置与时长校验、原流程核心工具 |
| Web TypeScript | 通过 | `npm run typecheck:web` |
| Server TypeScript | 通过 | `npm run typecheck:server` |
| 桌面与 390px 移动端浏览器 | 通过本次检查 | 无根页面横向溢出、视频解码、成果显示、脚本编辑保存、费用弹窗取消 |
| 本地数据库迁移 | 已应用 | `0064_fission_creative_workflow.sql`，增加组合创作阶段 |
| 实际 API 健康检查 | 通过 | `/api/health` 返回 healthy、database connected |

新流程集成测试使用迁移后的独立临时数据库、本地 HTTP 模型替身、真实 FFmpeg 和内存存储，覆盖以下故障与恢复：

1. 参考理解失败，脚本不执行，依赖被取消，预留被释放。
2. 参考理解重试成功，脚本第二版失败，保留第一版，重试只补缺失版本。
3. 未写入伪造的人工口播确认，普通用户不能通过任务详情和转写接口读取隐藏证据。
4. 未确认脚本、脚本被编辑、旧确认令牌、视频权限关闭等情况下，禁止提交视频任务。
5. 成片时长改变使旧脚本失效，允许复用有效参考理解并重新创作。
6. 确认后的各版脚本分别进入视频生成，结果能够真实合成与读取。

## 验证命令

```powershell
npm run typecheck:web
npm run typecheck:server
npm run test --workspace @longdao/web -- --run src/pages/content-fission/ContentFissionPage.real.test.tsx src/app/routes.fission.test.tsx src/pages/content-fission/OriginalCreativePanel.test.tsx src/pages/content-fission/FissionCreativeWorkspace.test.tsx
node --env-file=.env --import tsx --test --test-concurrency=1 tests/fission-creative.integration.test.mts tests/fission-reference.test.mts tests/fission-batches.integration.test.mts tests/fission-batches-render.integration.test.mts tests/fission-video-config.integration.test.mts tests/transcript-checkpoint.test.mts tests/transcript-proofread.test.mts tests/original-plans.test.mts tests/video-trial.integration.test.mts tests/video-frame-analysis.test.mts
```

浏览器使用实际工作台组件与独立 UI 测试数据服务，不连接业务数据库或真实模型。截图位于 `artifacts/fission-creative-desktop-output.png`、`artifacts/fission-creative-mobile.png`。

## 已知边界

- 没有向当前真实的 ASR、视觉、创意、配音或视频模型提交付费验收任务。本次通过证明本地实现与模拟服务的流程可闭环，不证明当前外部服务商的权限、余额、稳定性或生成质量。
- 扩展回归中的旧 `fission-pipeline.integration.test.mts` 尝试修改现有语音配置，被当前平台统一管理策略以 `409 SPEECH_CONFIG_MANAGED` 拒绝，未完成该旧测试全链路；没有为了通过测试而改动用户的平台配置。
- 一次并行成片回归出现 x264 内存分配失败；该成片测试单独重跑通过，最终上述 55 项串行回归全部通过。此结果不意味着机器内存资源问题已解决。
- 新工作流保留旧任务和旧流程的兼容读取，不批量重写历史结果。源视频质量、口播识别疑点、商品资料不完整或服务商错误仍可能阻止生成，必须保留真实失败状态。
- 本地 API 由现有 `tsx watch` 进程加载更新，开发页为 `http://localhost:5173`。未进行生产构建发布。
