# 企业 AI 命名配置

## 配置与分配

- 企业 AI 总开关独立于模型配置；企业接口固定为 https://ai.longdaoec.com，服务端拒绝地址覆盖。
- 每个企业最多 100 个未删除配置，名称在企业内不区分大小写唯一。每个配置包含名称、模型、加密密钥和启用状态。
- 六个用途分别绑定配置 ID：脚本 / 分镜、视频画面分析、视频生成、转写校对、图片对话、图片编辑。未绑定不会退回其他用途或平台密钥。
- 编辑时不传 API Key 保留原密钥；改名不改变运行版本。改密钥、模型或启用状态会增加运行版本并清除原验证结果。
- 总开关、各配置及各用途分配分别检查 expectedRevision。绑定时还检查 expectedConfigRevision，冲突返回 409，不覆盖另一管理员的修改。
- 已绑定的配置不可删除。解绑后仍需确认，删除采用软删除并记审计；修改影响已绑定用途时也需要确认。

## 模型发现与验证

- 模型检测请求固定接口的 /v1/models，返回全部上游模型。目录为空不阻止模型检测、手填别名、保存或分配。
- 平台目录用于已知能力与停用约束，不是未知模型白名单。已知不支持某用途或已停用的模型不可分配或调用；未知模型显示能力待验证。
- 列表连通不代表实际能力通过。模型列表检测不调用生成接口，也不改变配置编辑版本。
- 显式调用验证要求 confirmCost=true，并在界面确认可能产生服务商费用。脚本、校对采用最小文字调用；画面分析和图片对话采用单张微型图片调用。这仅验证最小响应，不证明完整视频分析或生成质量。
- 视频生成与图片编辑需要真实素材和任务；独立验证接口返回 AI_VALIDATION_REQUIRES_TASK。没有通过真实任务验收前，不应把这两项展示为已验证。
- 验证失败保留失败状态并允许重试；不保存、返回上游原始错误响应，防止其回显密钥。

## 迁移与历史任务

- 0089 保留原企业总开关和原始加密配置；旧分配按不同模型拆成配置，相同模型共享配置。只有密钥没有分配的企业得到“原企业配置”草稿，不自动补分配。
- 0090 为已有付费视频镜头绑定迁移后的原始运行版本，并保留原指纹校验。
- 已提交视频镜头使用不可变的加密版本快照继续查询和下载。配置变更后禁止用旧快照提交新镜头。企业停用、总开关关闭、原配置停用或删除后，原快照查询也被撤销。
- 历史失败任务的“配置已更新”提示检查视频用途绑定、当前运行版本及企业总开关，改名不算运行配置变化。

## 接口

- GET /api/v1/enterprise/ai：总开关、命名配置、六个用途状态。
- PUT /api/v1/enterprise/ai：修改总开关。
- POST /api/v1/enterprise/ai/configs：新建配置。
- PUT、DELETE /api/v1/enterprise/ai/configs/:id：修改、软删除。
- PUT /api/v1/enterprise/ai/bindings/:capability：独立绑定或解绑。
- POST /api/v1/enterprise/ai/models：临时密钥检测或使用本企业已保存密钥检测。
- POST /api/v1/enterprise/ai/configs/:id/validate：显式最小调用验证。

## 验收

集成测试使用一次性数据库，浏览器请求转交真实 Fastify 处理器，上游模型接口使用模拟响应，不修改业务测试账号、不使用真实付费模型调用。

- tests/enterprise-ai-configuration.integration.test.mts
- tests/enterprise-ai-migration.integration.test.mts
- tests/enterprise-tenancy.integration.test.mts
- tests/enterprise-ai-configuration.browser.mts：1440、390、360 像素视口，截图位于 .local/enterprise-ai-browser/。
- apps/web/src/pages/enterprise/EnterpriseAiForm.test.tsx
