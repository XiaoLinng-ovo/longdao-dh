# 百应连接与采集权限

现有网页采集器的扫码登录使用独立通道，见 [采集器网页登录](buyin-web-login.md)。它不依赖本文尚未接通的官方连接器，也不是 OAuth 授权。

## 权限边界

| 功能 | 平台管理员 | 企业管理员 | 普通成员 / 代理操作员 |
| --- | --- | --- | --- |
| 查看最终选品和视频数据 | 是 | 是 | 是 |
| 连接、验证、重新授权、解除工作区百应连接 | 是 | 是 | 否 |
| 查看采集状态、进度、任务历史和错误 | 是 | 否 | 否 |
| 采集类目、开始、暂停、恢复、取消和定时设置 | 是 | 否 | 否 |

前端只为已登录的平台管理员请求采集状态；后端所有 `/api/v1/buyin-collections` 接口独立校验平台管理员权限。隐藏按钮不能替代后端鉴权。百应连接状态不是采集状态。

## 当前交付范围

已实现工作区授权记录、加密保存、一次性 state、回调处理、连接管理、权限探测、凭证刷新与撤销流程，并提供独立连接器适配契约。通用平台连接接口不能操作这类连接。

**尚未实现或上线真实的百应官方连接器，也未实现官方商品采集执行器。** 默认 `BUYIN_OFFICIAL_AUTH_ENABLED=false`。现有采集任务仍明确标记为 `browser_legacy`，使用服务器 Chrome 登录态；官方授权不会转换为浏览器 Cookie。`official_api` 任务在执行器缺失时失败，不会偷偷回退到浏览器采集。

热门视频能力固定为 `false`，不得仅凭登录或连接成功声明已经取得热门视频采集权限。商品检索等能力必须由真实连接器使用当前授权验证后返回。

## 部署配置

先备份数据库，再通过现有迁移流程应用 `0135_buyin_authorizations.sql`：

```powershell
npm run migrate --workspace @longdao/server
```

此轮仅在隔离测试数据库执行迁移，没有修改正式业务数据库。

在服务端密钥管理中配置，不能把真实值提交到 Git：

```dotenv
BUYIN_OFFICIAL_AUTH_ENABLED=false
BUYIN_CONNECTOR_BASE_URL=
BUYIN_CONNECTOR_API_KEY=
BUYIN_CONNECTOR_TIMEOUT_MS=30000
BUYIN_AUTHORIZATION_ALLOWED_HOSTS=
BUYIN_OAUTH_CALLBACK_URL=https://dh.longdaoec.com/api/v1/buyin-connection/callback
BUYIN_WEB_ORIGIN=https://dh.longdaoec.com
```

- 生产连接器必须使用 HTTPS；API key 只放服务端。授权主机白名单填实际审核通过的官方授权页主机，逗号分隔，不能使用通配符。
- 使用并妥善备份既有 `SETTINGS_ENCRYPTION_KEY`，不要为部署此功能重新生成或替换它，否则已有凭证无法解密。
- 回调不要求当前浏览器携带登录 Cookie，但必须匹配服务端保存的一次性 state，并重新验证发起人的工作区及管理员身份。
- 反向代理、网关、APM 和访问日志不得记录回调查询参数中的 `code`、`state` 或请求中的凭证；应用请求日志已剥离查询参数。回调响应使用 `no-store` 和 `no-referrer`。
- 解除绑定会先清除本地凭证并作废未完成授权，再尝试上游撤销；上游失败会提示用户到百应确认取消授权。

## 可信连接器契约

以下是本项目定义的内部契约，**不是对官方 API 路径的声明**。应在符合应用审核及数据处理要求的可信服务中实现，再与官方授权协议对接。所有请求为 JSON POST，携带 `Authorization: Bearer <server-side-key>`，不允许 HTTP 重定向。

| 内部路径 | 请求 | 成功响应 |
| --- | --- | --- |
| `/v1/authorization-url` | `{state, redirectUri}` | `{authorizationUrl}`，官方 HTTPS 页面且原样携带 state |
| `/v1/authorization/exchange` | `{code, redirectUri}` | 授权结果，见下文 |
| `/v1/authorization/verify` | `{credentials}` | `{productSearch, productDetail, sku}`，值必须来自实际权限探测 |
| `/v1/authorization/refresh` | `{credentials}` | 同授权结果，主体必须保持不变 |
| `/v1/authorization/revoke` | `{credentials}` | 成功返回 JSON 对象，失败返回非 2xx 或业务错误 |

授权结果结构：

```typescript
type AuthorizationResult = {
  credentials: Record<string, unknown>;
  subject: { type: string; id: string; displayName: string };
  accessTokenExpiresAt: string; // 带时区的未来 ISO 时间
  refreshTokenExpiresAt: string | null;
};
```

优先让 `credentials` 存放可信凭证库引用，由连接器持有真实平台 token；不要把密钥或 token 放入授权 URL、页面响应、审计详情或日志。连接器必须确认返回的主体确实来自本次官方授权，而不是客户端传入的账号标识。

## 上线验收

1. 获取真实应用审核结果、实际 scope、官方授权页和回调配置，并部署可信连接器；未完成前保持开关关闭。
2. 在测试工作区走完整官方扫码流程，验证拒绝授权、过期 state、重复回调、凭证到期、刷新失败、上游撤销失败及工作区隔离。
3. 验证企业管理员看不到采集状态且调用采集接口返回 403，普通成员看不到连接管理，平台管理员可操作既有采集器。
4. 验证重新授权与解除绑定并发时，旧回调不能恢复已解除连接。
5. 实现并验证独立官方商品执行器及其工作区授权读取、凭证过期和撤销处理后，才能启用对应官方采集任务。当前授权连接不得被描述为已替代热门视频采集器。
