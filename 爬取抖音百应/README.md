# 巨量百应 灵感中心-热门视频 采集

只复用**已登录的浏览器会话**，不做登录绕过、不做签名逆向。

## 安装

```powershell
npm install
```

依赖系统已安装的 Chrome，不需要另下浏览器内核。

## 第一步：登录一次

两条路，选一条：

**A. 复用本机 Chrome 已登录的会话**（不用重新扫码）

先**完全退出 Chrome**（含后台进程），然后：

```powershell
npm run import-chrome
$env:BUYIN_PROFILE_DIR = "$PWD\.chrome-profile-live"
```

**B. 在工具自己的窗口扫码登录一次**

```powershell
npm run login
```

会弹出 Chrome 窗口，人工扫码登录百应，登录态写入 `.chrome-profile/`。
检测到登录态后进程自动退出，后续脚本直接复用，不用重复登录。

## 第二步：跑探针，摸清数据来源

```powershell
npm run probe
```

探针做三件事：

1. 记录页面上所有 `xhr/fetch` 请求（URL、方法、POST body）到 `requests.jsonl`
2. 把命中关键词的接口响应体原样存到 `responses/` —— **这是判断字段能不能拿的唯一依据**
3. 慢速滚动触底引出分页接口，同时 dump 首页 DOM（`dom.json`、`page.html`）和整页截图（`page.png`）

产物在 `output/probe/<时间戳>/`，先看 `SUMMARY.md`。

常用环境变量：

| 变量 | 作用 |
|---|---|
| `TARGET_URL` | 换目标页（换类目/排序时不用改代码） |
| `PROBE_SCROLLS` | 滚动次数，默认 40 |
| `LOGIN_TIMEOUT_MIN` | 等登录分钟数，默认 20 |
| `BUYIN_HEADLESS=1` | 无头模式 |

## 目录

```
src/config.mjs              目标 URL、profile 路径、接口关键词
src/browser.mjs             持久化 profile 启动 + 登录等待
scripts/open_session.mjs    人工登录
scripts/probe_hot_video.mjs 探针
_ref/                        参考项目（只读）
```

## Python 采集器（主流程）

`buyin_hot_video.py` 是三层采集的正式脚本：

使用本机 Python 3.12 安装依赖：

```powershell
py -3.12 -m pip install playwright -r ../scripts/buyin-video-requirements.txt
```

脚本最上方的“常用参数”可以直接修改。例如每类目 20 个商品、每商品 30 条视频：

```python
DEFAULT_INDUSTRIES = "all"
DEFAULT_SUBCATEGORIES = "all"
DEFAULT_PRODUCTS_PER_INDUSTRY = 20
DEFAULT_VIDEOS_PER_PRODUCT = 30
```

设置好后运行 `py -3.12 -X utf8 buyin_hot_video.py` 即可。显式命令行参数优先于顶部配置。
视频采集通过点击页面“下一页”完成，不再只滚动第一页；目标数量是上限，平台实际不足时不会凑数，
会采完可用视频并标记“平台视频已采完”；最后一页条数少于每页请求条数即视为该窗口已采完，平台回传总数与实际条数不一致时按实际条数记录。缓存保留整页数据，CSV 只导出指定数量。

```
一级类目  ->  逐个二级类目  ->  每个二级类目前 N 个商品  ->  每个商品前 N 个带货视频
```

```powershell
python buyin_hot_video.py --industries 4,7 --products 20 --videos 20
python buyin_hot_video.py --industries all --products 20 --videos 20
# 家居日用下逐个采集全部二级类目
python buyin_hot_video.py --industries 7 --subcategories all --products 20 --videos 20
# 只采集“家具”二级类目
python buyin_hot_video.py --industries 7 --subcategories 1000004471 --products 20 --videos 20
```

`DEFAULT_INDUSTRIES = "all"`、`DEFAULT_SUBCATEGORIES = "all"`：启动时从网站自身请求读取最新类目树，
逐个采集全部一级类目下的二级类目（2026-10-20 实测为 17 个一级、40 个二级）。
默认每个二级类目最多 20 个商品、每商品最多 20 个带货视频。

结果默认存入独立的 `output_secondary/`，与原来的 `output/` 分开。命令行 `--out-dir` 可另指定目录。
完整商品表和视频表均保存“行业类目”“一级类目ID”“二级类目”“二级类目ID”；同一商品出现在不同
二级类目中会保留各自来源，详情按推广ID复用。19 列飞书格式商品表仍按原表头输出。

`--subcategories all` 遍历所选行业下全部二级类目，也可以传逗号分隔的二级类目 ID。
需要采集行业整体时，使用 `--subcategories none`，或把顶部 `DEFAULT_SUBCATEGORIES` 设为空字符串。
筛选通过可见 DOM 控件点击，逐条核对实际请求中的一级/二级ID、达人等级、时间范围和排序；首屏渲染慢时最多等 45 秒（`BUYIN_LIST_FILTER_TIMEOUT_MS` 可调），筛选栏未出现会自动刷新榜单重试一次；登录态失效跳转抖音电商官网时明确报 `Buyin login required`，不再误报“统计周期尚未初始化”；
未收到匹配的成功响应时记录失败，保留其他结果并以退出码 2 提示续采。
合法空类目、接口明确返回列表结束时记为完成，不会因少于目标数量而反复重抓。

列表时间范围 `3` 是“上1周”，`4` 是“近1个月”，一次运行选择其中一种，脚本不会自动采两种。
商品详情的带货视频列表会按同一统计窗口（`7`/近7天，`30`/近30天）与排序（成交金额/播放量）尝试切换页面自带筛选；切换成功后按该窗口取数，不足目标条数时按实际可用数量交付。页面没有对应控件时会记录日志并沿用页面默认。
商品详情自身包含近30天指标，这与列表的时间筛选是两个数据来源。

脚本优先自动连接 `.chrome-profile/DevToolsActivePort` 指向的 Chrome，并新开采集标签页；
结束时只关闭本次创建的采集页。也可用 `--cdp-url http://127.0.0.1:端口` 指定调试地址。
没有可连接会话时才新启动专用 profile 的 Chrome；启动失败会保留当前窗口，不强制结束 Chrome 进程。

输出：

| 文件 | 内容 |
|---|---|
| `output_secondary/buyin_products.csv` | 商品表：价格/销量/结算金额/佣金率/转化率/播放量/点赞量 + 派生评分 |
| `output_secondary/buyin_videos.csv` | 带货视频表：播放/点赞/销量/结算金额/转化率/达人信息 |

接口来源（全部靠拦截页面自身请求，不做签名逆向）：

| 接口 | 作用 |
|---|---|
| `GET /api/anchor/creative/search_videos` | 爆款视频列表（含关联商品） |
| `POST /pc/selection/decision/pack_detail` (`data_module=core`/`pc-non-core`) | 商品详情：价格、销量、结算、佣金率、转化率、30 天逐日序列 |
| `POST /pc/selection/decision/pack_detail` (`data_module=dynamic`) | 带货内容>视频 列表 |

注意：这些接口的 `a_bogus` 签名**与请求体绑定**，实测复用同一签名 URL 改 body 会返回
`10001010A 当前环境存在风险`。所以必须驱动页面真实点击翻页，不能自己拼请求。

### 拟人化节奏（重要）

所有交互都按真人操作实现，避免触发风控：

- 点击：鼠标先移到目标附近随机点，再分步移入，按下/抬起之间带随机间隔，坐标带抖动
- 滚动：用鼠标滚轮分段滚动，不是把 `scrollTop` 直接设到底；偶尔回滚一点
- 停顿：高斯分布 + 偶发长停顿，避免固定节奏
- 启动预热：先随机移动鼠标几次再开始
- 风控检测：页面出现「安全验证 / 环境存在风险 / 操作过于频繁」等文案就自动退避重试

节奏参数：

| 参数 | 默认 | 说明 |
|---|---|---|
| `--delay MIN MAX` | `8 20` | 每个商品之间的随机停顿秒数 |
| `--risk-wait` | `90` | 触发风控后的退避秒数（失败会指数增长） |
| `--max-scroll` | `40` | 列表页最多滚动次数 |
| `--video-scroll` | `8` | 查找视频分页器的最多滚动次数，不限制翻页数量 |
| `--video-page-timeout` | `25` | 等待每页有效视频响应的秒数 |

按默认节奏，单个商品约需 40~90 秒。40 个二级类目 × 20 商品 × 20 视频是几千次请求的
量级，建议分批跑（先跑 1~2 个类目），不要一次性全量。

### 断点续采

采集状态持续落盘，中断后重复执行**同样的命令**即可续采：

```
output_secondary/state/lists/<行业id>.json 或 <行业id>_<二级类目id>.json    行业/二级类目商品列表
output_secondary/state/details/<推广id>.json    该商品的详情 + 带货视频
```

每完成一个商品就原子写盘并刷新 CSV，所以：

- Ctrl+C、崩溃、被风控中断，都不会丢已完成的数据
- 再次运行时自动跳过已完成的商品，从断点继续
- 视频数不足、接口失败、空详情不会误判完成；调大视频数后会重新检查并补采
- 列表缓存校验日期、筛选条件和商品数；旧格式缓存会自动重新抓取
- 默认使用启动当天作为批次日期，运行中跨过午夜不会改变批次。跨日续采原批次时使用
  `py -3.12 -X utf8 buyin_hot_video.py --industries all --batch-date 2026-10-15 --keep-json`。
  批次日期仅标识断点，不是历史数据筛选；新增详情的 `collected_at` 保存实际采集时间，
  同一批次跨日续采可能包含不同时点的指标。
- 未采全时保留数据并返回退出码 `2`，正常完成返回 `0`；不足目标但已采完平台视频属于正常完成
- Chrome 已开启调试端口时自动复用，不再强制清理 Chrome 进程

相关参数：

| 参数 | 说明 |
|---|---|
| `--redo ID1,ID2` | 强制重采指定推广ID，忽略其断点缓存 |
| `--refresh-list` | 忽略列表缓存，重新抓商品列表 |
| `--restart` | 清空全部断点，从头再来 |

### 输出文件

| 文件 | 说明 |
|---|---|
| `output_secondary/buyin_products.csv` | **列与飞书表头逐列对齐**（A~S 共 19 列） |
| `output_secondary/buyin_products_full.csv` | 上面 19 列 + 行业类目/一级类目ID/二级类目/二级类目ID/推广ID/佣金金额/详情状态/视频采集状态/已采视频数/平台视频总数 |
| `output_secondary/buyin_videos.csv` | 带货视频表，含行业及二级类目 |

金额/播放量/点赞量默认输出**数值**（便于计算）；加 `--display-format` 则输出
百应展示格式（`¥140万+` / `200万+` / `4000+`）。

价格来自详情接口的 `product_infos`；个别商品不在该列表里时，会从页面头部兜底读取，
并在状态文件里记为 `price_source: "dom"`。

### 回归测试

```powershell
py -3.12 -X utf8 -m unittest discover -s tests -v
```

数值解析支持百/千/万/亿及混合单位区间；区间取估算中值，`+` 取展示下限，
这些估算值不代表平台提供了精确数值。
