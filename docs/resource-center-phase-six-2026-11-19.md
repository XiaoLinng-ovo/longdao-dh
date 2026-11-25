# 资源中心第六期实施与验收记录

日期：2026-11-19。状态：归档诊断与自助索引修复已开发，完成本地定向验收。

本期是原五期方案完成后的增补，不代表其他工作空间历史补录或生产发布已经完成。

## 1. 页面入口与检查范围

资源中心页头新增「归档检查」。仅打开时读取，可手动刷新；不后台轮询，不自动执行修复，不重放历史成功提示。

- 生成任务：统计当前空间、本人最终生成任务缺少的来源索引、补偿重试耗尽任务，并按条展示任务状态、缺失来源数和补偿状态。
- 选品快照：读取本人已固化快照，分别展示归档失败、缺图、待处理数量；可返回具体快照查看，并沿用既有失败图片重试流程。
- 可通过「查看任务」精确返回任务详情。列表使用 UUID 升序游标，默认 20 条、最多 50 条，支持加载更多；不是按创建时间排序。
- 已移出资源仍视为正常索引，不误报为归档缺失。统计包含来源关系及任务占位，不等同于图库可见卡片数量。
- 查询失败显示错误与重新检查入口，不把失败响应解释为「没有异常」。

本期不是六类来源的全面健康巡检，也不检查对象存储实际字节、外链可访问性或生产队列整体状态。

## 2. 显式索引修复

生成任务的「修复索引」需要二次确认。只调用既有归档服务，为已有任务占位及有效最终视频补来源索引；不创建生成任务，不重跑模型，不调用存储下载，不扣费。

- 修复范围由登录身份决定，仅本人、当前空间的最终任务可修复；只读角色不能写入。
- 保留个人名称和已移出状态；不会把用户已移出的资源重新放回图库。
- 与后台补偿统一先锁补偿事件、再锁任务；索引、相关补偿事件完成状态及审计在同一事务提交。
- 重复或并发执行不会重复建来源；索引失败则整笔回滚，不误标补偿成功。
- 只结束该任务的资源索引补偿事件，不修改其他业务队列。接口不暴露原始队列错误、令牌或内部载荷。
- 返回匹配 taskId 且 repaired=true 后才提示成功，并刷新资源中心缓存；提示持续 3500ms 自动消失。
- 前端同步锁防止连点；切换空间或卸载取消前端请求并抑制旧提示。取消网络等待不承诺撤回服务端已提交事务。

快照缺少历史资料或原图时保持缺图说明，不使用当前商品资料伪造历史，也不提供通用「一键修复全部」。

## 3. 接口与文件

新增接口：

| 方法与路径 | 用途 |
| --- | --- |
| GET /api/v1/resource-center/health | 当前用户归档统计，只读一致性事务 |
| GET /api/v1/resource-center/health/issues | generation / snapshot 有界游标列表 |
| POST /api/v1/resource-center/generation/:id/repair | 显式修复本人最终任务索引 |

服务端：apps/server/src/modules/resource-center-health.ts，由现有 resource-center.ts 注册。

前端：ResourceArchiveHealth.tsx、ResourceCenterPage.tsx、resource-center.css，接口类型与调用集中在 resource-center-api.ts。

本期未新增依赖或数据库迁移，也未对实际业务空间执行补录或自助修复。

## 4. 验收结果

- 前端 14 个文件、177 项定向回归通过；新增归档检查组件 8 项及接口 1 项测试。
- 后端 53 项定向集成测试通过，无跳过；第六期文件包含父测试与 7 个子场景，共 8 项。
- 覆盖只读诊断、跨用户/空间隔离、只读角色拒绝写入、内部/未就绪产物排除、游标参数与分页、快照状态、幂等/并发修复、隐藏与名称保留、事务失败回滚。
- 前后端类型检查和生产构建通过，git diff --check 无空白错误。
- Playwright 真实 HTTP handlers + 临时 PostgreSQL 验收：1440×1000、390×844 均通过，检查、确认修复、快照返回入口与成功提示自动消失符合预期，无横向溢出或页面脚本错误。
- 浏览器两种尺寸均执行 2 次显式修复；任务数分别保持 2→2、4→4，计费记录均保持 0→0，隐藏状态保留。
- 浏览器媒体字节使用本地图片样本，不运行 worker、真实模型或真实对象存储；不代表生产媒体链路验收。
- agent-browser 对 5174 开发服务额外烟测：未登录时正常显示登录页，无框架错误遮罩；认证后的完整业务流程由上述隔离数据库浏览器脚本覆盖。

报告与截图：artifacts/resource-center-phase-six/browser-report.json，以及 diagnosis、confirm、snapshots 两种尺寸截图。已人工检查桌面诊断与手机确认截图。

复验命令：

~~~powershell
npm exec --workspace @longdao/web -- vitest run src/pages/resource-center src/services/resource-center-api.test.ts src/services/asset-resource-api.test.ts src/pages/video-materials/VideoCard.test.tsx src/pages/video-materials/useVideoFavorites.test.tsx src/pages/product-selection/SelectionSnapshotReview.test.tsx src/pages/content-fission/FissionResults.test.tsx src/pages/content-fission/OriginalCreativePanel.test.tsx src/pages/content-fission/FissionBatchWorkspace.test.tsx src/pages/generation-tasks/GenerationTasksPage.test.tsx
node --env-file=.env --import tsx --test --test-concurrency=1 tests/resource-center.integration.test.mts tests/resource-center-phase-three.integration.test.mts tests/resource-center-phase-four-five.integration.test.mts tests/resource-center-phase-six.integration.test.mts tests/assets-resource-center.integration.test.mts tests/shared-video-reference.integration.test.mts
node --env-file=.env --import tsx tests/resource-center-phase-six.browser.mts
npm run typecheck:web
npm run typecheck:server
npm run build:web
npm run build:server
~~~

## 5. 发布边界

本期完成代码与本地验收。仍需按第五期发布清单，对明确目标空间执行受控补录、重复对账，并用实际账号、对象存储和生成供应商验证生产链路。未自动扩大到其他空间，未进行付费生成验收。

