如果要做到需求文档里的真实业务闭环，你需要三组东西：

1. 基础设施 API：PostgreSQL、Redis、S3/MinIO。
2. 外部业务平台 API：百应、千川、订单/退款、即创。
3. AI 能力 API：视频理解、文生视频、审核；再加上可选第三方数据源。

**必须的外部 API**

| API / 服务                  | 是否必须     | 主要用途                                                    | 当前项目状态                                                 |
| --------------------------- | ------------ | ----------------------------------------------------------- | ------------------------------------------------------------ |
| 巨量百应开放平台            | 必须         | 类目、商品榜、联盟榜单、爆款视频、达人、成交/结算指标       | 只有商品和类目适配边界，视频榜未接，见 [juliang-baiying-provider.ts (line 204)](C:/项目/code/longdao-daihuo/apps/server/src/modules/product-selection/providers/juliang-baiying-provider.ts:204) |
| 巨量千川 / 巨量引擎营销 API | 必须         | 授权、广告账户、创建计划、暂停/恢复、改预算、状态和报表同步 | 已有真实适配器，需要真实权限联调，见 [douyin-marketing-adapter.ts (line 21)](C:/项目/code/longdao-daihuo/apps/server/src/infrastructure/platform-adapters/douyin-marketing-adapter.ts:21) |
| 抖音电商订单 API            | 必须         | 订单、退款、成交金额、归因、结算数据                        | 有订单同步骨架，但需确认真实平台字段和佣金、结算口径         |
| 抖音即创 API                | 必须，可降级 | 素材裂变、平台合规审核                                      | 当前完全未接                                                 |
| 视频理解/多模态模型 API     | 必须         | 视频拆解、转写、镜头、字幕、节奏、卖点、脚本仿写            |                                                              |
| 文生视频模型 API            | 必须         | 根据新脚本和素材生成真实新视频                              |                                                              |
| 蝉妈妈/飞瓜等第三方数据 API | 可选         | 补商品趋势、达人、视频和竞品数据                            | 未接；没有百应能力时建议作为补充                             |
|                             |              |                                                             |                                                              |
|                             |              |                                                             |                                                              |
|                             |              |                                                             |                                                              |

**每类 API 你要拿到的凭证**

- 百应：`App Key / App Secret / Access Token / API Base URL`。当前代码只用了 Base URL 和 Access Token。
- 千川：`App ID / Secret / Access Token / Advertiser ID / Redirect URI / API Base URL`。
- AI 文本和多模态模型：`Base URL / API Key / Model`，当前项目只支持 OpenAI-compatible 配置。
- 文生视频和即创：通常不是 OpenAI-compatible，需要单独写 Adapter，不能直接塞进现有聊天模型接口。
- S3/MinIO：`Endpoint / Bucket / Access Key / Secret Key / Region`。
- Redis：`REDIS_URL`。
- PostgreSQL：`DATABASE_URL`。

当前 `.env.example` 只完整列了数据库、存储和百应，千川、Redis、即创、视频模型这些变量还需要补进去。

**最低可上线组合**
你必须先拿到或确认这 7 类能力：

1. 百应商品和视频数据权限。
2. 千川投放权限。
3. 抖音订单及退款权限。
4. 即创裂变和审核权限。
5. 一个视频理解模型。
6. 一个文生视频模型。
7. 生产 PostgreSQL、Redis、S3/MinIO。

如果其中某些平台暂不开放，系统不能硬等 API，必须按设计文档做降级：

- 百应视频不开放：支持运营上传 Excel 或人工导入。
- 千川不开放：生成投放配置摘要，跳转千川，人工回填状态。
- 即创不开放：本地模型裂变加人工审核。
- 文生视频不开放：允许人工上传成品视频，再进入审核和投流。

所以真正的问题不是“需要多少个 API”，而是要先确认百应、千川、订单和即创各自开放到什么程度。这四项能力矩阵确认后，才能决定哪些走真实 API，哪些必须做人工导入或跳转降级。