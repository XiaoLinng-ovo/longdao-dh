# 授权商品资料结构化接入

## 范围与信任边界

新增0119迁移和企业内的结构化事实接入端。企业管理员一次授权来源、商品、SKU、属性及有效期后，企业资料适配器可以按批次同步，不需要为每条参考视频重复录入事实。接入结果由现有FactPack、冲突检测和付费前事实快照门直接使用。

此接口不抓取URL，不读取外部PDF，不调用大模型，不从商品标题、搜索结果或原视频宣传中推测事实。来源信任来自企业管理员对该结构化资料渠道的授权，不是系统独立验证了现实世界中的商品性能。不得把来源类型字段当成来源真实性的密码学证明。

目前提供接入API、审计回执和工作台来源管理界面，尚未配置任何真实企业资料源或定时同步连接器。没有导入业务商品，也没有自动修改现有商品事实。

在尚未开始生成的裂变草稿中展开“授权目录与资料来源”，管理员可新增或编辑授权、上传不超过256KiB的结构化JSON、预览更新与撤销数量并明确确认同步。文件必须包含下述完整同步合同；界面不替用户改写requestKey、授权版本或同步序号。超时后保留原请求供幂等重试，重复点击不能发出并行同步。来源草稿与单条事实编辑共用离页保护，折叠面板不会丢弃草稿；历史生成任务的事实编辑锁不变。

## 授权

仅当前企业的tenant_admin或具有相应平台管理员身份的platform_admin可以配置授权、同步和读取详细回执。brand_operator等已有事实编辑角色仍可使用原事实编辑接口，但不能冒充授权资料渠道批量同步。

- GET /api/v1/products/:productId/fact-sources：当前商品来源列表，返回canEdit。
- PUT /api/v1/products/:productId/fact-sources/:sourceId：新建或变更授权，sourceId由调用方生成UUID，expectedRevision用于并发控制。
- POST /api/v1/products/:productId/fact-sources/:sourceId/ingestions：推送结构化记录。
- GET /api/v1/products/:productId/fact-sources/:sourceId/ingestions/:ingestionId：管理员查看冻结授权、原始规范化记录及同步回执。

授权正文示例：

    {
      "sourceKind": "catalog",
      "sourceRef": "企业批准的商品目录A",
      "allowedSkuKeys": ["cup-500"],
      "allowedAttributes": ["capacity", "price"],
      "expiresAt": "2026-12-27T00:00:00Z",
      "status": "active",
      "expectedRevision": 0
    }

sourceKind仅支持catalog、authorized-document和first-party；不接受模型生成来源或operator-confirmed作为自动目录。SKU和属性必须显式列出，最多各100项。空SKU只有在授权列表明确包含空字符串时才表示通用事实。每商品最多50个来源，活动授权最长366天。

任何授权变更，包括延长有效期和调整范围，都会先撤销该来源已有事实，并递增事实版本。它不是无感续期：下一次同步必须携带新的授权revision，才能按新范围重新接纳。此操作不会改写旧任务已冻结的事实包或重新提交已付费镜头；新镜头提交会按既有机制检测事实变化。

## 同步合同

同步正文示例，UUID仅为格式样例：

    {
      "requestKey": "00000000-0000-4000-8000-000000000001",
      "expectedSourceRevision": 1,
      "expectedSequence": 0,
      "documentRef": "catalog/revision-7",
      "declaredDocumentSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "observedAt": "2026-11-26T00:00:00Z",
      "facts": [{
        "factKey": "cup-500.capacity",
        "skuKey": "cup-500",
        "attribute": "capacity",
        "value": "500",
        "unit": "ml",
        "factText": "容量500ml",
        "validFrom": "2026-11-01T00:00:00Z",
        "validUntil": null,
        "dynamic": false
      }],
      "revokeKeys": []
    }

facts采用upsert语义，factKey是同一来源内的稳定记录键。一批最多100条事实及100条显式撤销键，不截断；未出现在本批次的记录不会被隐式删除。资料适配器必须通过revokeKeys明确撤销下架或不再成立的记录。单商品全部来源和人工事实合计仍限制500条，更新稳定键不增加记录数。

每次成功同步sequence递增。相同requestKey和相同规范化内容只返回原回执，不更新事实或再次递增；同键改内容、旧sequence或旧授权revision被拒绝。同商品同步和人工编辑使用同一商品锁。输入顺序变化不制造新的内容摘要。

系统只复制授权来源提供的字句，不做语义改写。价格、库存、优惠等必须dynamic=true并明确validUntil；拆成attribute=price与value=9.9也不能绕过。所有事实的实际有效截止时间不晚于来源授权到期时间，静态事实也不会获得永久有效期。

declaredDocumentSha256仅是来源声称的原始文档摘要，服务端没有取得文档字节，因此不能宣称已经验证。另存payloadSha256是服务端对规范化请求计算的摘要，两者分开。回执同时保存当时的授权快照、提交的原始结构化正文、实际规范化接纳数据、来源序号、更新或撤销的事实ID与版本。来源原本声明的有效期不会因本系统施加较短授权期限而丢失。

## 冲突与恢复

- 一条越权、无效或过期记录会拒绝整批，事务不保留半批更新。
- 原事实被人工编辑后，事实版本与来源映射不一致，后续同步整批拒绝，避免覆盖人工纠正。管理员必须明确处理来源归属或修订授权，不能靠更换requestKey强行覆盖。
- 不同授权来源各自保存事实，不能覆盖另一来源；同属性矛盾由FactPack判为冲突，停止后续创作或新镜头提交，不让模型猜一个值。
- 授权撤销后不能重放旧回执重新激活事实；已付费镜头仍保留原有恢复合同。
- 这不是供应商文档签名验证、通用语义实体对齐或全自动外部知识抓取的完成声明。

## 验证

使用npm run test:quality:ingestion运行真实鉴权/API/事务及旧库升级测试。使用npm run test:quality:workbench运行实际应用入口、浏览器恢复、播放和跨企业隔离测试。二者都使用一次性数据库；数据库集成测试不要并行运行。

上述命令不会调用真实模型、配置真实来源或应用业务数据库迁移。正式接入仍需企业管理员审核资料渠道，资料适配器提供来源授权与结构化字段映射，并单独授权业务迁移和发布。
