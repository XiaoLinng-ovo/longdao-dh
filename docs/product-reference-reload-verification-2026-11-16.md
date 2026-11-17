# 历史任务商品参考图重载修复验证

验证日期：2026-11-16。范围：裂变任务恢复后的默认商品主图、图片缓存、预览与生成证据的关联。

## 故障原因

1. 商品主图来自 `ecombdimg.com`。本机代理的 fake DNS 将相关主机解析为 `198.18.0.0/15` 地址，原通用下载器按内网与保留地址保护拒绝下载。重复点击不会改变该结果。
2. 历史任务的默认主图依赖商品远端链接，没有工作区私有的持久快照；重新进入页面时需再次下载。
3. 实测发现另一个独立故障：D 盘仅余约 0.78 GiB，MinIO 写入返回 `XMinioStorageFull` / HTTP 507。图片源可读并不代表存储写入成功。

## 修复内容

- 为已认可的抖音/字节图片 CDN 增加商品图片域名，复用有边界的可信下载通道；通用下载器的内网及保留地址校验保持不变。
- 可信通道只接受 HTTPS 白名单域名，逐跳验证重定向，限制重定向次数、总请求超时、图片体积和文件签名。
- 默认主图按工作区、商品和源地址摘要保存私有资源快照。预览和生成证据读取同一入口，用户上传的参考图仍优先使用。
- 缓存复用核验工作区归属、商品关联、源地址摘要、资源状态、文件长度和 SHA256。缺失或损坏自动重新获取；源地址变化后失效重建。
- 同进程并发读取共享一次获取过程。下载期间主图发生变化时拒绝保存过期关联，清理未关联对象。
- 公共商品目录同步时移除工作区私有缓存字段，不向其他工作区复制私有资源 ID。
- 存储写入失败时仍可返回已经获取并验证签名的图片，但明确标记未持久保存，不伪造成功资源或缓存记录。存储恢复后重新加载可再次尝试保存。
- 缩略图和大图显示准确的失败或未保存原因；未保存状态也提供重新加载。401/403 保留专用提示，未知错误不直接暴露服务端细节。

## 自动化回归

| 项目 | 结果 |
| --- | --- |
| 后端专项与关联测试 | 34/34 通过 |
| 前端预览、商品资料与创作工作台测试 | 65/65 通过 |
| 后端类型检查 | 通过 |
| 前端类型检查 | 通过 |

后端测试包含快照复用、重新登录、生成证据关联、缓存损坏恢复、源变化、并发、工作区隔离、上传优先、存储满及恢复。使用可销毁测试数据库和模拟对象存储。

```powershell
node --env-file=.env --import tsx --test tests/video-cover-source.test.mts tests/fission-product-reference.test.mts tests/product-main-image-cache.integration.test.mts tests/fission-creative.integration.test.mts tests/shared-catalogue.integration.test.mts
npm run test --workspace @longdao/web -- --run src/pages/content-fission/ReferenceImagePreview.test.tsx src/pages/content-fission/OriginalCreativePanel.test.tsx src/pages/content-fission/FissionCreativeWorkspace.test.tsx
npm run typecheck:server
npm run typecheck:web
```

创作流程测试会故意模拟上游 HTTP 403，验证已有结果保留与失败重试，不代表真实业务任务新增失败。

## 真实环境验证

- 三个历史商品主图读取成功，返回 JPEG，文件大小分别为 7738、11323、11323 字节。
- 历史批次 `fe2143cb-bb0d-4deb-b7b5-5f6efbb15461` 实际页面缩略图解码成功，尺寸为 288×288；图片接口 HTTP 200。
- 缩略图重新加载、大图打开、大图重新加载，以及重新导航进入同一历史任务均成功。
- 在桌面 1440×1000、移动端 390×844 检查大图显示和警告换行；对话框没有横向溢出。
- 当前磁盘仍不足，真实接口诚实返回 `X-Reference-Cache: source-only` 和 `X-Reference-Cache-Warning: STORAGE_CAPACITY_EXCEEDED`。界面提示图片已加载但尚未持久保存。
- 截图：`C:/Temp/pg/reference-image-recovery-desktop.png`、`C:/Temp/pg/reference-image-recovery-mobile.png`。

## 验证边界

- 真实环境持久缓存落盘受磁盘空间限制，未宣称已保存；缓存持久化及存储恢复后的重新保存通过独立集成测试验证。
- 需要管理员释放或扩充存储空间后，再重新加载主图以保存快照。源图失效且没有已保存快照时，仍需更新商品主图或上传授权图片。
- 本次没有触发真实付费生成、重跑业务任务、删除业务文件或降低 MinIO 安全水位；视频保存闭环不在本次实际生成验证范围内。
- 浏览器使用独立临时会话；验证结束后只撤销该临时会话，不影响用户其他登录。
