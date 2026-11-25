# 原声争议复核与恢复修复

日期：2026-11-21。本轮仅 mock 模型调用；使用隔离测试数据库和本地合成媒体，没有调用真实 ASR、Seedance 或 TTS，没有迁移业务数据库或发布正式服务。

## 本轮修复

- 任务中心在口播差异、识别证据不足时提供原声核听弹窗，展示已生成原镜头、保存口播和识别结果。
- 确认要求播放结束、明确勾选与填写核听结论；服务端校验权限、任务失败状态、资产归属与当前识别凭据。播放结束只是交互约束，不代表系统能证明用户认真听完；最终结论属于具名人工判断。
- 核听确认写入独立复核表及审计日志，绑定原声音频、保存文案、时长、识别模型、配置来源 ID、接口及密钥、校验策略。
- 音频、文案或识别配置改变后，重建凭据与撤销旧确认在同一事务完成；改回旧配置也不会复活已撤销确认。
- 重新识别只清除识别凭据、撤销确认，保留付费镜头、上游任务 ID 和历史复核记录。识别实际在恢复任务时执行，按钮本身不发起模型请求。
- 核听确认和重新识别都不自动恢复任务；批次任务仍走现有重试计划与确认流程。
- 完整 Worker 测试发现字幕阶段还会重复按争议 ASR 文本拦截，已修复：人工确认后使用保存字幕／口播，按整个镜头显示，不用有争议的 ASR 文本做逐段切字。代价是该镜头不声称逐句精确同步。原始音频不替换、不调用 TTS。
- 人工确认的成片使用 human-approved／人工核听确认，不能伪装为 passed／自动识别一致；不代表画面内容已核验。
- 弹窗取消请求、阻止重复提交、切换镜头重置核听状态；后续保存失败会撤销前端上一轮的可恢复状态，已有确认重新打开可直接恢复。

## 自动化验证

执行命令：

```powershell
npm run test:original-native:regression
npm run test:original-native
npm run test:original-native:integration
npm run test --workspace @longdao/web -- --run src/pages/generation-tasks/NativeSpeechReviewDialog.test.tsx src/pages/generation-tasks/GenerationTasksPage.test.tsx src/services/generation-basis.test.ts src/pages/content-fission/FissionResults.test.tsx
npm run typecheck:server
npm run typecheck:web
node --import tsx tests/native-speech-review.browser.mts
.local/speech-gateway/venv/Scripts/python.exe tests/speech_gateway_mock_test.py
```

关键断言：跨企业不可读写；运行任务不可复核；过期凭据不可确认；重复确认不新增有效记录；音频／文案／模型／配置来源变化不继承确认；改回旧配置不复活确认；重新识别保留复核历史与付费镜头。

完整 Worker 覆盖争议镜头人工确认后的成功发布、保存字幕的镜头级展示、识别重新检查、并发消费、网络与响应体中断、非法转写与时间戳、关键数值变化、低质量识别、OCR 失败、媒体异常、取消、断点恢复与重复发布保护。

浏览器测试在临时隔离 Vite 实例中挂载真实弹窗组件，拦截全部业务 API，播放一秒本地合成测试视频；检查 1440、390、360 像素宽度的布局、媒体解码、核听确认与显式恢复。测试结束自动关闭浏览器和临时服务。截图位于 .local/native-speech-review-browser/。agent-browser CLI 不可用，使用仓库现有 Playwright 完成浏览器验证。

## 最终结果

| 验证组 | 结果 |
| --- | --- |
| 原声故障回归，含真实 Worker 与 mock 上游 | 62 个 Node 测试计数通过 |
| 原生音画／字幕／媒体完整性回归 | 89 个 Node 测试计数通过 |
| 断点恢复与保存分镜集成回归 | 35 个 Node 测试计数通过 |
| 前端复核、任务恢复与结果展示 | 43 项通过 |
| Python 语音网关 mock | 4 项通过 |
| 浏览器 | 1440、390、360 宽度全部通过，无页面异常、横向溢出 |
| TypeScript | 服务端与前端通过 |

Node 计数包含父子测试。以上测试无失败、无跳过。注入 429、503、口播不一致、OCR 异常、取消等测试时出现的错误日志属于预期断言场景，不代表最终测试失败。

## 上线前提与边界

1. 发布前先通过项目迁移机制应用 apps/server/migrations/postgres/0093_native_speech_reviews.sql，再更新 API、Worker 和前端；新代码依赖此表，不能只更新前端。
2. 历史识别凭据没有 expectedText 时不能直接人工批准，应先重新识别并恢复任务，形成新凭据；完全没有凭据的历史失败任务需先经现有重试入口产生识别证据。
3. 人工确认只是对当前原声的具名复核，不能自动修正真实错读；若原声确实说错，不能确认成一致，需要修改分镜／重新生成对应内容。
4. 严格文本检查仍会拦截同音、繁简、品牌异写等争议，不加入词语白名单或模糊自动放行。
5. mock 验证的是处理、持久化与恢复机制，不证明真实 ASR 准确率、Seedance 发音、情绪或画面效果，也不承诺以后不会有新问题。
