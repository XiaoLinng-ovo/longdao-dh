# 第二期：身份副本范围与处理清单

日期：2026-11-26，Asia/Shanghai。范围为当前仓库代码与迁移的静态核查和隔离数据库验证，不等于已扫描或清理正式环境。

## 自动处理

注销 worker 只有在锁定的 users.lifecycle_status=closure_pending 时执行。清理、主身份匿名化、完成审计及后续通知入队共用数据库事务和生命周期互斥锁；中途失败整体回滚，只保存 ACCOUNT_CLEANUP_FAILED，沿用现有重试机制。不开启真实注销开关，不迁移正式库，不重跑旧生成任务。

| 存储位置 | 身份归属与字段 | 第二期处理 | 保留内容 |
| --- | --- | --- | --- |
| users | id 对应当前账号的 email/display_name/phone/password_hash | 替换成不可投递占位邮箱与“已注销用户”，清空电话、密码散列 | UUID、时间和外键引用 |
| sessions | user_id | 删除全部会话，包含已撤销/过期记录 | 账号事件仍在审计中 |
| registration_email_verification_codes | subject_user_id；无主体记录按当前绑定邮箱匹配 email/source_email | 删除验证码散列、邮箱、请求 IP 等整条记录 | 其他主体的记录不因历史邮箱文本相同被删除 |
| enterprise_invitations | accepted_by=账号 UUID；或当前邮箱匹配且未归属其他已接受账号 | 清空 email/token_secret，撤销邀请，随机替换 token_hash | 邀请 UUID、企业、角色、创建人/接受人 UUID、使用时间 |
| billing_invitations | 当前绑定邮箱，不区分已使用/未使用 | 邮箱替换为邀请 UUID 占位值，立即过期，随机替换 token_hash | 邀请 UUID、创建人、使用时间及关联引用 |
| idempotency_records | 注销账号 user_id | 删除该账号的响应缓存 | 其他账号业务请求不受影响 |
| idempotency_records.response_body | 两类邀请创建接口的 data.id 对应被清理邀请，包含其他创建人的响应 | 改成不含身份和邀请码的 410 INVITATION_INVALID；保留键防止旧请求重建邀请 | 请求键和散列；延迟 onSend 写入也检查失效状态 |
| audit_logs.details | actor_user_id、user 类型 resource_id 或明确的 actor/user/target.id/userId | 仅清理下述显式身份路径 | 审计事件、UUID、角色、状态、业务文本和必要证据 |
| task_failure_logs | generation_tasks.created_by 关联 task_id，且企业一致或历史企业为空 | 重用诊断白名单与脱敏器，保留故障记录而不删除任务 | 任务 UUID、错误码、阶段、允许的技术诊断 |
| account_lifecycle_jobs.payload.recipient | 当前已有加密收件人 | 继续现有通知用途，完成即清空；最长 7 天清除并停止投递 | 状态、固定错误码；完成凭据按原有 30 天策略 |

### 审计 JSON 路径

- 顶层 actorEmail/actorName/actorDisplayName/actorPhone 仅在 actor_user_id 匹配时移除。
- 顶层 email/displayName/display_name/phone/userEmail/userDisplayName/userPhone，以及 before/after 的同名字段，仅在 resource_type=user 且 resource_id 匹配时移除。
- actor/user/target 对象只有自己的 id/userId 明确匹配目标 UUID 时才移除以上身份字段，不删除该对象 UUID、角色等属性。
- 当前通用 audit() 只写事件与 UUID；账号策略审计写原因和前后访问状态，未发现主动保存完整账号资料的现行 writer。上述路径是兼容历史/受控导入快照的明确规则，不表示当前每条审计都存在明文身份。
- 不递归遍历业务 JSON，不全库替换邮箱字符串。reason、证据说明、商品联系人、品牌信息等自由文本不凭字符串相同自动删除，疑似身份需要人工按归属和保留目的核实。

## 保留业务数据

以下位置经现行 writer 核查，账号关联使用 UUID，不能因为“有 user_id/created_by”就删除：

- assets、video_materials、resource_items 及 resource_item_sources/resource_user_state：图片、视频素材、AI 视频和来源记录。
- selection_snapshots/selection_snapshot_items、video_favorites/video_likes：选品快照与收藏、喜欢记录。
- generation_tasks、任务版本、执行回执、输入/输出和生成资产：保留任务追溯，不重新提交供应商任务。
- resource_image_groups/resource_video_groups、image_upload_attempts/resource_upload_attempts 的业务请求与响应：保存文件和资源登记状态，不是账号资料缓存。
- billing_accounts、订单、支付、账本、预留与退款引用：保留对账与资金追溯；账本的只追加约束不修改。
- 申诉、申诉事件、证据、user_notifications：保留关联 UUID 与历史证据；页面实时 JOIN users 的名称会变为“已注销用户”。不把达人/平台账户的 display_name 误当成登录用户昵称。
- workspace_settings、企业 AI 设置、对象存储访问配置：属于企业/平台，不随一个成员注销清空。

## 日志与文件

| 类别 | 代码核查 | 本期处理及边界 |
| --- | --- | --- |
| HTTP 应用日志 | app.ts 使用 Fastify/Pino；原请求序列化可能保留带邮箱/邀请码的查询参数，原异常可能包含数据库 detail | 新请求只记录 method 与去查询串路径；不记录请求 IP、请求体、请求头。异常只保留脱敏后的类型、消息、栈和受限错误码，不序列化 detail/cause 等任意字段 |
| 任务故障 DB/文件 | task-failure-record.ts / task-failure-files.ts 已有诊断白名单和邮箱/凭证脱敏 | 本期增加带标签的验证码、OTP、电话、昵称脱敏；0100 迁移同步数据库失败触发器。关联当前账号生成任务的 DB 记录重新脱敏 |
| 托管故障文件 | TASK_FAILURE_LOG_DIR 或 logs/task-failures，受控 task-failures-日期-序号.log 文件 | 写入/导出时重新脱敏；默认文件 30 天/总量 50MB，DB 已导出记录默认 90 天，可配置。旧文件不在账号事务中整目录删除或重写；没有新写入时文件轮转不会主动清理，历史文件需受控离线处理 |
| 其他运行日志 | 服务进程 stdout/stderr、代理/系统/容器日志，由部署环境收集 | 未连接正式日志平台，不能宣称已经追溯清除。需运维确认位置、读取权限、到期机制和历史脱敏；不按用户邮箱盲删整份共享日志 |
| 分析 CSV 导出 | analytics-views.ts 直接 reply.send，analytics-export.ts 仅输出计划与指标 | 未发现账号通讯录服务端导出作业/持久化文件；不建立虚假的待删除记录 |
| 媒体下载、选品归档、采集导入 | product-video-archive.ts 的 manifest/status、本地媒体和 creator-importer 采集档案 | 属于业务视频、商品/达人来源，不是登录账号资料导出；本期不删视频、JSON 清单或渲染临时素材 |
| 用户设备文件 | 已下载的 CSV/视频/截图等 | 平台无法撤回用户设备上的副本，不声称自动删除 |
| 数据库/对象备份 | 独立于在线资料存储 | 不在本期直接改写备份；恢复后防复活与外部最小台账属于第四期 |

## 对象元数据与第三方

- storage.ts 的 PutObjectCommand/CreateUploadUrl 未写入账号邮箱、电话、昵称等自定义 S3 Metadata。默认对象地址以企业/任务/资源 UUID 组织，创建者关系在数据库中。
- assets.metadata 中的 ownerUserId/createdBy 等 UUID 保留。文件名、自定义对象路径、素材中的文字/人像、商品/达人元数据可能含个人内容，但不等同于账号身份字段，不能依据邮箱字符串删除共享对象。
- SMTP/邮箱服务收到的邮件、供应商请求日志、支付机构记录、对象存储访问日志不受本地数据库事务控制。本期不调用第三方删除接口，不撤回已投递邮件，不改变支付与生成结果。
- 这部分属于需要部署方/供应商确认的人工范围，不伪装成自动成功。第三期本地已把范围与人工处理结果纳入独立状态，第四期仍需受控上线验收；登记范围不等于实际删除外部副本。

## 旧版本与重复执行

- 已由旧版本关闭的账号可能已失去原邮箱，不能靠占位邮箱推断历史收件人，也不能自动把“没有查到”当成“没有副本”。
- 只读发布预检新增 closedIdentityCleanupMissing、closedVerificationCopies、closedResponseCopies、closedInvitationCopies 与数据库脱敏策略检查。缺少新版清理记录时阻止直接放行，等待后续受控补偿/人工核实，不对真实旧账号立即执行删除。
- 已完成账号再次出现 closure 工作项时不再按旧邮箱清理；相同邮箱新注册账号和之后的新邀请不受旧工作项影响。
- 本期的 account.identity.cleaned 审计只表示表中列明的在线自动范围完成，version=1，记录数量而不记录原邮箱、电话、昵称、验证码和原始异常。它不是所有日志/文件/第三方删除完成的凭证。

## 验证

- tests/account-identity-cleanup.test.mts：路径限定、不同主体不误删、日志序列化与验证码等脱敏。
- tests/account-identity-cleanup.integration.test.mts：一次性数据库植入专用身份，验证邀请/验证码/会话/缓存/审计/诊断清理；中途失败回滚、延迟缓存写入、共享资源保留、同邮箱重新注册、旧账号预检。
- 所有测试数据均在临时数据库；不使用真实注销账号，不投递真实通知，不调用对象删除，不触发付费 AI。
