# 源码交付与独立部署

## 数据隔离

仓库交付程序、迁移、测试和公开模板，不交付原部署者的数据库、模型密钥、素材、订单、浏览器会话或采集结果。每个部署实例必须使用独立的数据库、加密根密钥、存储和服务账号。不要复制原部署者的 `.local` 或数据库备份来初始化。

## 初始化自己的实例

1. 安装依赖，准备自己的空 PostgreSQL 数据库和专用账号。
2. 使用可信密钥管理器准备配置 JSON，包含自己的 `DATABASE_URL` 和新生成的 `SETTINGS_ENCRYPTION_KEY`，后者至少使用 32 个随机字节；不要使用示例字符串或其他实例的密钥。
3. 根据 `.env.example` 和 `packages/runtime-config/keys.mjs` 补充自己需要的业务配置。模板是字段参考，不会被服务自动加载。未准备 Redis 时设置 `ENABLE_WORKERS` 为字符串 `false`；不要复制生产账号启用任务。
4. 将 JSON 从标准输入传入 `npm run config:import -- --from=-`。所有值必须是字符串。首次导入会执行迁移，创建独立加密根和受保护的 bootstrap 文件，并将业务配置写入 PostgreSQL。
5. 按各功能的后台配置入口设置自己的模型、Seedance、邮件和存储连接。按账户管理流程创建自己的管理员，不复用演示账号。
6. 检查服务后再对外开放。正式部署要求独立的账户恢复材料及相应部署验收；详情参见运行配置、账户生命周期和服务发布文档。

PowerShell 从受保护的临时文件导入的示例：

```powershell
npm install
Get-Content .\secure-config-export.json -Raw | npm run config:import -- --from=-
npm run config:list
```

`secure-config-export.json` 不是仓库文件，需要自己创建并限制访问权限。导入后删除临时明文文件。不要将真实配置作为命令参数、截图或工单附件传播。备份 bootstrap 文件并与数据库备份分开保存；丢失解密根将无法读取已有密文。普通配置变更后重启服务。

## 随源码交付的采集工具

| 路径 | 内容 |
| --- | --- |
| `爬取抖音百应/buyin_hot_video.py` | 百应主采集器 |
| `爬取抖音百应/src/`、`scripts/` | 浏览器会话、人工登录、探针和恢复脚本 |
| `爬取抖音百应/package.json`、`package-lock.json`、`tests/` | Node 依赖清单及 Python 采集测试 |
| `scripts/buyin-*.py`、`scripts/check-buyin-runtime.py` | 平台调用的登录、单品及视频采集桥接 |
| `scripts/douyin-downloader-bridge.py`、`scripts/douyin-player-media.mts` | 抖音下载和媒体解析桥接 |
| `scripts/import-buyin-*.mjs`、`scripts/import-douyin-downloads.mts` | 采集结果导入工具 |
| `douyin-text-extract/` | 抖音视频解析及提取工具源码 |

百应工具按其 README 安装依赖并使用部署者自己的账号人工登录；不能依赖原部署者的登录态。平台接入配置中的采集器路径和 Python 路径需指向自己的机器。独立诊断工具支持的进程参数见各工具文档，不代表主服务恢复读取 `.env`。

有现成专用 Chromium 和 Docker Compose 的部署，可通过[店透视部署脚本](./buyin-plugin-desktop.md#一次性部署)接入管理后台登录。仓库附带可选的内部 RFB 容器模板，不包括账号或扩展安装包。

`.chrome-profile*`、cookies、storage state、`output*`、`verification/`、提取输出、日志和数据库备份都不属于源码交付。仓库中的公开测试 fixture 不等同于真实业务数据。

## 提交前检查

确认 `.env`、`.local/bootstrap/connection.json`、配置导出、数据库 dump 和浏览器会话均未被 Git 跟踪。检查暂存差异并扫描密钥，不使用 `git add -f` 绕过忽略规则。已经进入历史的密码必须先轮换，单次清理提交不能抹除旧历史；历史清理需另行协调，不应直接强制推送覆盖协作者提交。
