# 第四期：注销恢复与受控上线

日期：2026-11-26，Asia/Shanghai。

## 当前边界

- 本期提供独立注销台账、访问屏障、维护重放、恢复任务隔离、只读监测和账号专项发布准入。开发验证与正式发布分别记录，不能用本地通过代替正式验收。
- 不自动修改正式 .env，不自动迁移业务库、不替换已有应用密钥、不注销真实账号、不发送真实邮件、不重新执行历史失败生成任务。
- 2026-11-26 的本期只读检查：现有 SMTP 取自后台配置，配置可读，独立 EMAIL_VERIFICATION_SECRET 已就绪；注销开关和生命周期 worker 关闭。与前期历史检查相比环境已有更新，本期没有进行这些配置变更。
- 已观察正式服务 workspace-20261126-v3，控制端口 4202、API 4212、Web 4182，ready/healthy，通用 worker 启用。本期没有停止或替换它。当前账号专项预检仍被 ACCOUNT_CLOSURE_LEDGER_REQUIRED 阻塞；这也意味着尚未证明其余第四期正式条件就绪。

## 最小台账

- ACCOUNT_CLOSURE_LEDGER_DIR 必须是项目之外的绝对路径，位于独立持久卷或具有独立保留策略的位置。不能放在 .local、发布目录或与业务数据库一起回滚的备份中；工具只校验项目路径隔离，不声称证明卷/备份独立性。
- ACCOUNT_CLOSURE_LEDGER_ID 为部署时确定的 UUID，不是第三把秘密密钥。新台账使用现有强度合格的 SETTINGS_ENCRYPTION_KEY 派生签名子密钥，不再要求填写 ACCOUNT_CLOSURE_LEDGER_SECRET；现有 SMTP 和独立 EMAIL_VERIFICATION_SECRET 保持原配置。
- closures.json 只含版本、台账 UUID、派生方案标识（v2）、事件链和 HMAC。事件只含序号、账号 UUID、注销任务 UUID、requested/closed、时间、前序摘要及摘要。无邮箱、电话、密码、验证码、收件地址、结果令牌或其哈希；不保存主密钥或派生密钥。
- 验证每次读取执行，不依赖仅按 TTL 更新的缓存；JSON 损坏、未知字段、错误密钥/UUID、缺文件、超出 32MiB、写锁冲突均失败关闭。容量上限需要运维监控；本期不提供未经验证的自动压缩或重建。
- 写入使用独占文件锁、同目录临时文件、文件 fsync、原子 rename。支持的平台另做目录 fsync；Windows 的目录 fsync 能力及存储设备持久性不能由应用保证，仍须独立持久卷和恢复演练。
- init 只允许创建新目录，不会覆盖现有台账。进程崩溃遗留 .writer.lock 时不自动删锁，应停完全部写进程后受控核验。禁止通过删除台账、改 UUID 或临时关闭 REQUIRED 绕过故障。
- 生产环境始终要求台账，即使关闭新的注销申请也不能关闭既有注销拦截。开发环境未配置时保持兼容，不把开发兼容模式算作正式就绪。

## 密钥派生与版本

- 保留 SETTINGS_ENCRYPTION_KEY 和 EMAIL_VERIFICATION_SECRET 两把已有应用密钥。派生只使用设置主密钥，不直接拿同一字符串作台账 HMAC 密钥，不使用 SMTP 密码、验证码密钥或旧台账密钥兜底。
- 新建文件固定 version=2、keyDerivation=settings-hkdf-sha256-v1；两项均纳入签名。HKDF-SHA256 输入为去除首尾空白后的 SETTINGS_ENCRYPTION_KEY 的 UTF-8 字节，不按 base64/hex 解码；输出为 32 字节二进制 HMAC-SHA256 密钥。
- salt 为 UTF-8 字符串 longdao:account-closure-ledger:salt:v1: 加台账 UUID，info 为 UTF-8 字符串 longdao:account-closure-ledger:hmac-sha256:v1。这两项及编码、UUID、格式和签名序列化都是持久化协议，不能随重构随意修改。不同用途必须使用不同 info。
- 主密钥需来自可靠的密码学随机来源；程序检查 UTF-8 长度 32—4096 字节、已知开发默认值、单字符重复及与邮件秘密直接相同等明显错误，但不能证明既有值真实随机。检查不合格只阻止新台账使用，不自动替换主密钥，也不重置可用邮箱配置。
- 存量 version=1 继续使用原 ACCOUNT_CLOSURE_LEDGER_SECRET 和原签名算法；读取和追加不自动升级，不以主密钥补签。只有已经使用 v1 的部署需要保留原独立密钥，不能仅因升级程序就删除它。全新 v2 部署不需要配置该变量。
- 未知文件版本、未知派生版本、错误密钥或签名均失败关闭。不要通过删除文件、重建空台账、换 UUID、改版本号或关闭恢复检查绕过错误。本轮不提供自动 v1→v2 迁移或自动密钥轮换工具。
- 派生实现用途隔离，不是独立随机密钥同等的泄露隔离。主密钥泄露时，设置加密与其派生的台账签名均受影响，必须一起评估、轮换及核对；HMAC 不能证明拥有密钥的人没有重写历史，也不等于不可变存储。

## 备份与轮换

1. 独立保留台账文件及其连续历史，不随业务库回滚；记录台账 UUID、文件版本、派生方案标识、程序兼容版本和数据库水位。报告只输出这些非秘密元数据，不写密钥、验证码或 SMTP 密码。
2. 主密钥通过受控秘密管理或离线托管另行备份，与业务数据库及台账文件分开保管。恢复必须取得原主密钥、正确 UUID 和兼容程序；v1 另须保留对应原独立台账密钥。台账文件本身不足以恢复签名能力。
3. 丢失 v2 主密钥会同时影响台账校验和已加密 SMTP/API 配置读取。不要自动生成新值替代；先恢复原值并验证，否则保持停机/阻止访问。新随机值不会使旧签名恢复有效。
4. 轮换主密钥不是修改一个环境变量即可完成。必须在全部写入端停止的维护窗口，先验证旧签名与外部保留副本，再用经过审核的工具同步迁移设置密文和台账签名，完成所有实例切换、独立备份与隔离恢复验证后才退出维护。该工具及正式轮换不在本次补丁内，不承诺程序自动完成。
5. 轮换期间按密钥版本受控保留旧密钥、旧台账、兼容程序和需要恢复的旧备份，直至约定的保留窗口结束；不能将旧台账直接覆盖当前台账。派生规则将来变化必须引入新的明确版本、迁移方案与回滚兼容性，不静默修改 v2 的既定规则。

## 一致性与访问

- 注销身份、密码、验证码、交接检查通过后，在受理事务的最后先持久化 requested，再提交数据库。台账写入失败则账号、会话、验证码和任务一起回滚。
- 台账成功但 DB 提交失败/未知时，已明确确认的注销申请继续阻止访问，不能因 DB 中找不到任务就恢复登录；必须维护重放。普通客户端拿到失败提示时不保证申请未发生，不应诱导重复发信。
- 完成清理的事务提交前持久化 closed。重试幂等，不再产生第二份同类事件。DB 中保存台账序号和链头，校验有效前缀，拒绝较短/分叉/错误 UUID 的外部台账。
- 登录创建会话、读取已有会话、账号修改入口、生成提交与恢复入口均检查台账。服务在监听端口和启动任何 worker 前检查恢复状态，生命周期 sweep 也先检查屏障。
- 台账和数据库一起回滚为相容的旧版本，或同时被有权访问密钥的攻击者重写，不可能仅靠这一对副本自行证明。独立保留、访问审计和恢复操作制度是上线条件，不宣称 HMAC 等同不可变存储。

## 维护工具

默认只读，不自动创建台账，不发信，不投递队列、不迁移：

```powershell
& 'D:/NODE/node.exe' --env-file=.env --import tsx scripts/account-closure-recovery.mts inspect
& 'D:/NODE/node.exe' --env-file=.env --import tsx scripts/account-lifecycle-release-check.mts
& 'D:/NODE/node.exe' --env-file=.env --import tsx scripts/account-lifecycle-monitor.mts
```

写入前必须先停止全部相关实例/旧 worker/定时器，不能仅在操作员终端把变量改为 false 就认定线上进程停完。工具要求本进程四项明确为 false：ACCOUNT_CLOSURE_ENABLED、ACCOUNT_LIFECYCLE_WORKER_ENABLED、ENABLE_WORKERS、ENABLE_VIDEO_DOWNLOADS。它不能证明其他机器上的进程已停止。

首次配置外部目录、UUID，确认已有主密钥合格且可恢复并核验 ACL 后，由运维显式执行以下命令，不再生成第三把应用密钥。目录父级须已存在；替换 TARGET_DATABASE 为已确认的精确库名，不使用连接串作参数：

```powershell
& 'D:/NODE/node.exe' --env-file=.env --import tsx scripts/account-closure-recovery.mts init --apply "--confirm-ledger=$env:ACCOUNT_CLOSURE_LEDGER_ID"
& 'D:/NODE/node.exe' --env-file=.env --import tsx scripts/account-closure-recovery.mts replay --apply "--confirm-ledger=$env:ACCOUNT_CLOSURE_LEDGER_ID" --database=TARGET_DATABASE
```

参数中的台账 UUID 必须与当前进程环境一致，目标库名必须与 DATABASE_URL 精确匹配。写入整个重放在生命周期锁和一个数据库事务下进行，不支持无确认目标或后台自动修复。初始化后还需要 replay 才会绑定数据库水位。

## 恢复顺序

1. 停止所有旧实例、队列消费者、生命周期发信和下载任务。保留原服务制品、数据库与对象备份、独立台账及当前链头，不将台账回滚到业务备份时点。
2. 只向隔离环境恢复备份；补齐 PostgreSQL 扩展、角色与本期 0102 迁移。仅 commerce schema 的转储不含 public 中的 pgcrypto，恢复库须先准备该扩展。没有迁移就运行恢复工具会报错，不会自动修改 schema。
3. inspect 验证台账身份、签名及数据库有效前缀；若台账比 DB 水位旧或分叉必须停止，不重置水位。对于较旧或尚未绑定的 DB，由人工确认后 replay。
4. replay 将存量非 active 账号补入台账，然后按 UUID 撤销恢复出的会话、成员关系、平台身份，执行在线清理及匿名化。旧备份恢复出的企业管理员职责建立接管工单；不能为保留最后一个管理员而放行已注销账号。
5. 已匿名账号只补清 UUID 明确关联的身份副本，不推断原邮箱；该补偿另记 account.identity.uuid_reconciled，不冒充完整邮箱范围清理。缺少原清理凭据的旧账号保留 legacy_identity 人工核验，专项预检继续阻塞。共享图片/视频/AI 产物、快照、收藏、账务和供应商凭据不删除。
6. 外部台账存在而备份没有的用户保留注销记录，不伪造业务用户；报告 missingUsers。若该 UUID 之后重新出现为 active，启动检查重新阻塞。
7. 所有恢复出的未完成通知转为 unknown/failed，attempts=5，需第三期人工核验后才能决定是否重发；过期收件地址清除。不会调用普通 sweep 重放邮件。
8. 所有恢复出的 queued/running 生成任务写入隔离表，包括其他账号的任务。任务原记录、账务和镜头/供应商检查点保留，消费者在付费调用前返回 skipped；不会自动重跑失败任务。后续人工核对后使用新的任务流程，不删除隔离记录来触发历史重放。
9. 重复 replay 不重复清理已匿名账号的原邮箱、不重复发通知、不增加同类台账事件。仍存活的原注销结果凭据按原期限保留；旧备份里不存在的凭据不重建，不能凭 UUID 查询私人注销结果。
10. 再次运行专项预检，核验有效平台管理员、在线身份清理、通知待核验、人工范围、台账备份和对象恢复。核验不通过不启动 worker。正式恢复的完整对象字节校验与第三方保留证明不由本地模拟演练代替。

## 发布与回滚准入

- 保留原有通用发布 gate，包括前后端测试、失败反馈、权限、数据库/媒体恢复及回滚证据；含 0102 的新制品额外要求四份账号证据，均须绑定同一 releaseDigest。
- account-recovery-restore：旧会话/登录被拒绝、幂等重放、资产账务保留、全部恢复任务隔离、零发信/付费生成。
- account-runtime-readiness：正式运行环境核验、专项预检无阻塞、恢复状态已绑定、独立台账备份与保留证据。现有只读预检刻意输出 productionRuntimeVerified=false，不能直接充当这份正式证明。
- account-alert-delivery：真实外部告警通道收到清理失败、未知通知及台账不可用的演练信号。monitor 只输出脱敏代码/非零退出码，externalChannelVerified=false，不假装已连接真实值班渠道；需要运维平台接入。
- account-rollout-rehearsal：迁移时全部 worker 停止、旧版本消费者不存在、同 schema 回滚及正式冒烟通过。0102 后不能用缺少台账拦截的旧版本作回滚目标，更不能用恢复旧业务库来回滚代码。
- CLI 对上述证据校验文件哈希与内容；生产 worker 准入要求账号专项通过字段。和原 gate 一样，本地证据不是第三方签名证明，不代替部署权限与人工验收。
- 正式灰度先只读/关闭真实注销与 worker，完成登录、旧会话拦截、平台管理、资源查询和 SMTP 受控验收，再逐项启用。邮件连接/指定邮箱投递必须另有真实受控验收，不注销真实管理员作冒烟。
- 任一阻塞仍存在时，本期只交付实现、测试与明确阻塞记录，不自动创建正式目录/密钥、改 .env、迁移或切换 active pointer。

## 本地验证

- tests/account-closure-ledger.test.mts 验证缺失、损坏、错误 UUID/密钥、额外身份字段、截断、幂等、写锁、并发、目录与弱密钥保护，并覆盖 HKDF 用途/UUID 隔离、无第三密钥的跨进程恢复、主密钥误换不改写台账、v1 原签名兼容与未知版本拒绝。
- tests/account-closure-recovery.integration.test.mts 使用一次性数据库、外部临时目录和 SMTP 桩：真实受理、台账故障回滚、数据库回滚后拒绝登录、旧水位拒绝、pg_dump/pg_restore、会话与平台职责撤销、任务隔离、保留资产账务和同邮箱新账号副本不误删。
- 恢复报告为 artifacts/account-lifecycle/account-restore-report.json；只证明合成数据隔离恢复，不证明正式备份、外部告警或正式上线。
- 其他生命周期、SMTP、企业、账务、任务与资源回归，以及隔离构建结果，在调整进度文档记录实际最终结果。
