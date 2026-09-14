# Demo 功能迁移矩阵

`demo/index.html` 是不可变回归基准。React 迁移必须为每个能力提供同等可观察行为和稳定测试标识。

| Test ID | Demo 能力 | React 归属 | 验证方式 | 状态 |
| --- | --- | --- | --- | --- |
| product.category.select | 多级类目选择与路径 | products | Playwright | verified |
| product.category.clear | 清除叶子类目 | products | Vitest/Playwright | verified |
| product.filter.search | 榜单、周期、关键词筛选 | product-selection | Vitest/Playwright | verified |
| product.select.toggle | 商品多选和数量反馈 | products | Playwright | verified |
| product.select.all | 全选当前榜单 | products | Playwright | verified |
| product.confirm | 确认商品进入视频页 | projects | Playwright | verified |
| video.filter | 视频平台、排序、关键词筛选 | videos | Vitest/Playwright | verified |
| video.preview.open | 视频预览打开/关闭 | video-materials | Playwright | verified |
| video.preview.fallback | 缺少媒体来源时降级 | videos | Vitest | verified |
| video.favorite | 收藏和选择素材 | video-materials | Playwright | verified |
| video.confirm | 确认素材进入裂变页 | projects | Playwright | verified |
| content.frame.switch | 单帧分析和帧切换 | content | Playwright | verified |
| content.analysis.edit | 分析编辑、保存、取消 | content | Vitest/Playwright | verified |
| content.storyboard.generate | AI 分镜生成任务 | content | Playwright | verified |
| content.video.generate | 商品视频版本生成 | content | Playwright | verified |
| content.fission.count | 裂变数量边界和高级配置 | content | Vitest/Playwright | verified |
| content.fission.generate | 裂变结果生成 | content-fission | Playwright | verified |
| content.fission.approve | 结果审核通过 | content-fission | Playwright | verified |
| content.export | 批量导出反馈 | content | Playwright | verified |
| content.push.adflow | 推送投流并保留上下文 | content | Playwright | verified |
| campaign.form.save | 投流计划创建、编辑、草稿 | campaigns | Vitest/Playwright | verified |
| campaign.validation | 商品/视频、预算、日期校验 | campaigns | Vitest | verified |
| campaign.launch | 一键投放 | campaigns | Playwright | verified |
| campaign.pause | 暂停/恢复投放 | campaigns | Vitest/Playwright | verified |
| campaign.rules | 止损、受众、预算分配 | campaigns | Playwright | verified |
| analytics.switch | 产品与时间范围切换 | analytics | Playwright | verified |
| analytics.charts | 趋势、漏斗、渠道图表 | analytics | Playwright | verified |
| analytics.suggestion | 建议应用 | analytics | Playwright | verified |
| analytics.export | 报告导出反馈 | analytics | Playwright | verified |
| operations.progress | 运营流程进度和跳转 | operations | Playwright | verified |
| finance.summary | 财务/经营汇总和权限 | finance | Playwright | verified |
| role.switch | 四角色切换与导航隔离 | auth | Vitest/Playwright | verified |
| state.restore | 刷新恢复工作流状态 | stores | Playwright | verified |
| state.corrupt | 损坏状态清理 | storage | Vitest/Playwright | verified |
| api.failure | Mock API 加载/失败/空态 | services | Vitest/Playwright | verified |

## 完成规则

每行状态只有在对应测试通过后才能改为 `verified`。媒体预览、导出和真实浏览器能力可以使用 Playwright 手工回归标记，但不能省略行为说明。
