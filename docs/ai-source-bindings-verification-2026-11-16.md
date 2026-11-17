# AI 配置引用优化与验证报告

验证日期：2026-11-16。范围：平台能力配置、已有 AI 连接、视频任务失败诊断、重试与报价保护。

## 已完成的优化

- 平台能力通过 `sourceConfigId` 引用已有连接，不再复制保存地址、模型和密钥；实际调用读取引用源的当前配置。
- 绑定选择持久化，重新打开后恢复；界面展示来源、版本及只读连接信息，密钥保持遮罩。
- 修改被平台引用的共享连接需要管理员权限和影响确认；仍被引用的连接禁止删除，禁用的能力引用同样纳入保护。
- 失效、停用或不完整的引用明确报错，不静默改用其他模型；模型列表检查不冒充生成能力验证。
- 来源或版本变化后清除旧的模型列表检测结果，避免旧检测结论误导用户。
- 失败任务展示实际尝试时的模型、来源版本、请求阶段、HTTP 状态和安全请求标识，并提示配置可能已更新。
- 视频提交不自动重复 POST；提交状态不确定或历史收费检查点无法核实时，禁止盲目重提。
- 收费检查点校验连接指纹；模型或来源变化需重新报价，仅密钥轮换不强制使报价失效。

## 自动化验证

| 验证项 | 结果 |
| --- | --- |
| 后端专项测试 | 34/34 通过 |
| 后端关联回归 | 26/26 通过 |
| 前端四组测试 | 52/52 通过 |
| 后端、前端类型检查 | 均通过 |
| 后端、前端生产构建 | 均通过 |
| 本次涉及的已跟踪文件差异检查 | 通过；只有换行格式提示 |
| API 健康检查 | 健康，数据库连接正常 |

后端专项命令（仓库根目录执行）：

```powershell
node --env-file=.env --import tsx --test tests/ai-source-bindings.integration.test.mts tests/platform-ai-capabilities.integration.test.mts tests/video-submission.test.mts tests/video-provider-retry.test.mts tests/video-provider-progress.test.mts tests/billing.test.mts
```

后端关联回归命令：

```powershell
node --env-file=.env --import tsx --test tests/billing.integration.test.mts tests/platform-admin.integration.test.mts tests/ai-original.integration.test.mts tests/fission-video-config.integration.test.mts tests/original-shot-duration.integration.test.mts tests/provider-selection.test.mts
```

前端命令：

```powershell
npm run test -w @longdao/web -- --run src/pages/platform-admin/PlatformAdminPage.test.tsx src/pages/platform-admin/CapabilityModels.test.tsx src/pages/workspace-members/AiModelConfigSection.test.tsx src/pages/generation-tasks/GenerationTasksPage.test.tsx
```

关键覆盖：来源权限与租户隔离、实时版本读取、保守迁移、遮罩与失败诊断脱敏、禁止重复收费提交、不确定状态保护、报价失效、已有收费结果复用、完整模拟上游生成流程，以及配置更新后的页面状态。

## 浏览器实测

- 平台管理页在桌面 1258×622、移动端 390×844 下完成检查，无页面横向溢出，字段与按钮可访问。
- 视频生成仍显示旧配置 `seedance`。选择已有“视频”连接后，草稿显示 `seedance-2.0-mini` 和替换提醒；本次未保存该模型替换。
- 使用草稿连接执行只读模型列表检查，返回“模型已列出；未验证生成能力”。没有发起收费视频生成。
- 重新读取平台配置，确认只读检查与草稿没有更改持久化的视频模型。
- AI 大模型配置页显示 GPT 的三项平台引用及语音连接的一项平台引用，两行删除按钮均禁用。
- AI 大模型配置页移动端文档宽度与视口宽度均为 390；浏览器未记录未捕获页面异常。
- 截图：`artifacts/ai-source-bindings-desktop-2026-11-16.png`、`artifacts/ai-source-bindings-mobile-2026-11-16.png`。

## 数据迁移与现状

数据库已应用 `0068_platform_ai_source_bindings.sql`，记录时间为 `2026-11-16T07:22:45.922Z`。迁移只对最后编辑管理员所属工作区内，地址、模型、密钥完全对应且候选唯一的连接建立引用；不推测模型别名，不跨工作区绑定。

| 平台能力 | 当前模型 | 状态 |
| --- | --- | --- |
| 分镜脚本生成 | gpt-6.1-sol | 已引用 GPT，v1 |
| 视频 AI 分析 | gpt-6.1-sol | 已引用 GPT，v1 |
| 口播文案校对 | gpt-6.1-sol | 已引用 GPT，v1 |
| 配音合成 | kokoro-zh | 已引用本地语音网关，v1 |
| 视频生成 | seedance | 旧独立配置，尚未确认绑定 |
| 语音转写 | faster-whisper-large-v3-turbo | 旧独立配置，尚未确认绑定 |

已有“视频”连接的模型为 `seedance-2.0-mini`，与旧平台模型 `seedance` 不一致，故没有自动替换。管理员需要在“平台管理 → 视频生成”中明确选择该已有连接并保存一次；绑定后，后续修改该源连接会自动用于后续调用，不需要重复选择。

语音转写也应确认并绑定具备转写能力的连接，不能仅因为已有语音连接就用配音模型代替。

## 验证边界与后续操作

- 本次未修改真实业务模型绑定、未重跑失败收费任务、未发起真实收费生成。
- 原任务 `25785ff3-d610-4b7e-91e4-68c45d403b3f` 的历史失败为提交阶段 HTTP 403。模型列表可访问不代表生成权限正常，也不足以证明历史 403 的具体上游原因已消除。
- 当前配置更新不能改写过去失败的事实；新增诊断记录用于区分失败时配置与当前配置。
- 完成视频连接的一次性确认后，真实上游生成仍需进行独立验收；若再次失败，应核对该次生成请求的阶段、HTTP 状态和上游请求标识。
- 缺少连接指纹的历史收费检查点保持保守阻断，需要先核对上游任务和扣费状态，不能直接清除检查点后重提。
- 本次测试使用独立临时会话，验证后仅撤销该临时会话，不影响用户其他登录会话。
