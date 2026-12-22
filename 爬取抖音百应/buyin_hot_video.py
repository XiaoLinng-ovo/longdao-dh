# -*- coding: utf-8 -*-
"""
巨量百应 · 灵感中心-热门视频 三层采集（可断点续采）

    一级类目 -> 二级类目 -> 每个二级类目前 N 个商品 -> 每商品前 N 个带货视频

数据来源（只拦截页面自身请求，不做签名逆向）：

  1) GET  /api/anchor/creative/search_videos
     爆款视频页列表：视频的播放量/点赞量/类目结算金额区间 + 关联商品
  2) POST /pc/selection/decision/pack_detail   data_module=core / pc-non-core
     商品详情：价格、销量、结算金额、佣金率、转化率、30 天逐日序列
  3) POST /pc/selection/decision/pack_detail   data_module=dynamic
     「带货内容 > 视频」列表：每个带货视频的播放/点赞/销量/结算金额/转化率

重要：接口带 a_bogus 签名且与请求体绑定（实测复用同一签名改 body 返回
      10001010A 风控），所以必须驱动页面真实点击，不能自己拼请求。
      所有交互已做拟人化处理，避免被风控。

断点续采：
    列表结果存 output_secondary/state/lists/<一级id>_<二级id>.json
    商品详情存 output_secondary/state/details/<推广id>.json
    每完成一个商品就落盘并刷新 CSV，中途 Ctrl+C / 崩溃 / 风控中断后
    再次执行同样的命令即可从断点继续。用 --restart 清空重来。

用法：
    python buyin_hot_video.py --login
    python buyin_hot_video.py --industries 4 --products 20 --videos 20
    python buyin_hot_video.py --industries all --products 20 --videos 20
"""

from __future__ import annotations

# ==================== 常用参数：直接修改这里 ====================
DEFAULT_INDUSTRIES = "all"         # 行业类目，例："4,7"；"all" 为全部
DEFAULT_SUBCATEGORIES = "all"      # 空=行业整体；all=选中行业下全部二级类目；也可填二级类目 ID
DEFAULT_PRODUCTS_PER_INDUSTRY = 20
DEFAULT_VIDEOS_PER_PRODUCT = 20    # 每个商品的视频数，可改为 30、50 等
DEFAULT_LEVEL = "3"               # 达人等级
DEFAULT_TIME_RANGE = "3"          # 热门列表：3=上1周，4=近一个月
DEFAULT_SORT = "2"                # 2=新增结算金额，1=新增播放量
DEFAULT_OUTPUT_FOLDER = "output_secondary"
DEFAULT_DELAY_SECONDS = (8.0, 20.0)
DEFAULT_CHROME_DEBUG_PORT = 9222
# 命令行显式传入的参数优先于上面的默认值。
# ==============================================================

import argparse
import csv
from functools import lru_cache
import importlib.util
import json
import math
import os
import random
import re
import subprocess
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse
from urllib.request import Request, urlopen
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from playwright.sync_api import TimeoutError as PWTimeoutError
from playwright.sync_api import Error as PWError
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
PROFILE_DIR = Path(os.environ.get("BUYIN_CHROME_PROFILE", str(ROOT / ".chrome-profile")))
OUT_DIR = ROOT / DEFAULT_OUTPUT_FOLDER


@lru_cache(maxsize=1)
def media_downloader():
    path = Path(os.environ.get("APP_PROJECT_ROOT") or ROOT.parent) / "scripts" / "buyin-video-download.py"
    spec = importlib.util.spec_from_file_location("buyin_media_downloader", path)
    if spec is None or spec.loader is None:
        raise ValueError("MEDIA_HELPER_UNAVAILABLE")
    module = importlib.util.module_from_spec(spec)
    try:
        spec.loader.exec_module(module)
    except (ImportError, OSError):
        raise ValueError("MEDIA_HELPER_UNAVAILABLE") from None
    return module


BUYIN_HOST = "buyin.jinritemai.com"
HOT_VIDEO_PATH = "/dashboard/inspiration-center/hot-video"
LOGIN_URL = "https://buyin.jinritemai.com/mpa/account/login?type=24"

HOT_VIDEO_URL = (
    f"https://{BUYIN_HOST}{HOT_VIDEO_PATH}"
    "?category_id={industry}&first_category_id=&level={level}&duration=&special_select="
    "&time_range_id={time_range}&sort_options={sort}&pre_universal_page_params_id="
    "&universal_page_params_id={page_id}"
)

DETAIL_URL = (
    "https://buyin.jinritemai.com/dashboard/merch-picking-library/merch-promoting?id={pid}"
)

LIST_API = "/api/anchor/creative/search_videos"
CATEGORY_API = "/api/anchor/creative/get_video_search_option"
PERIOD_NAMES = {"3": "上1周", "4": "近1个月"}

# 商品详情“带货视频”面板自带统计窗口与排序参数（time_range/sort_field）。
# 榜单筛选用 3/4，详情视频用 7/30，两者不是同一套枚举。
VIDEO_PERIOD_LABELS = {"7": ("近7天", "近一周", "近1周"),
                       "30": ("近30天", "近一个月", "近1个月")}
VIDEO_SORT_LABELS = {"sales_amount": ("成交金额", "结算金额"),
                     "play_count": ("播放量",)}


def detail_video_query(args) -> Dict[str, str]:
    """把榜单统计窗口与排序映射为商品详情视频接口参数。"""
    return {"time_range": "7" if str(getattr(args, "time_range", "3")) == "3" else "30",
            "sort_field": "sales_amount" if str(getattr(args, "sort", "2")) == "2" else "play_count"}


def matches_video_query(params, wanted: Dict[str, str]) -> bool:
    return all(str((params or {}).get(key) or "") == value for key, value in wanted.items())


def click_video_query_option(page, wanted: Dict[str, str], require_panel: bool = False) -> List[str]:
    """点击详情页视频面板自带的时间/排序控件，返回已点击标签。

    require_panel=True 时只在视频面板已经渲染出来时才点击，避免在整页范围里
    误点同名文字。
    """
    clicked: List[str] = []
    try:
        panel = page.locator(PluginVideoDownloads.panel_selector)
        if panel.count() == 1:
            scope = panel.first
        elif require_panel:
            return clicked
        else:
            scope = page
    except (PWError, ValueError, AttributeError, TypeError):
        return clicked
    groups = (("time_range", VIDEO_PERIOD_LABELS.get(wanted["time_range"], ())),
              ("sort_field", VIDEO_SORT_LABELS.get(wanted["sort_field"], ())))
    for _, labels in groups:
        for label in labels:
            try:
                node = scope.get_by_text(label, exact=True)
                if not node.count():
                    continue
                target = node.first
                if not target.is_visible():
                    continue
                target.click(timeout=3000)
            except (PWTimeoutError, PWError, ValueError, AttributeError):
                continue
            clicked.append(label)
            page.wait_for_timeout(600)
            break
    return clicked


PERIOD_SELECTOR = "button[class*='timeSelect_item'][aria-pressed]:visible"
PERIOD_ANY_SELECTOR = "button[class*='timeSelect_item']:visible"


def _list_filter_timeout_ms() -> int:
    try:
        value = int(os.environ.get("BUYIN_LIST_FILTER_TIMEOUT_MS", "45000"))
    except (TypeError, ValueError):
        value = 45000
    return max(5000, min(value, 180000))


# 服务器首屏加载百应 SPA 可能超过 15 秒，默认放宽到 45 秒，可用环境变量调整。
LIST_FILTER_TIMEOUT_MS = _list_filter_timeout_ms()
DETAIL_API = "/pc/selection/decision/pack_detail"

INDUSTRIES: Dict[int, str] = {
    4: "服装",
    7: "家居日用",
    13: "食品饮料",
    9: "美妆",
    8: "生鲜",
    20: "珠宝文玩",
    10: "母婴宠物",
    14: "3C数码家电",
    16: "鞋靴箱包",
    18: "运动户外",
    23: "酒类",
    5: "个人护理",
    19: "钟表饰品",
    24: "滋补保健",
    2: "玩具乐器",
    15: "图书教育",
    11: "鲜花园艺",
}

# 百应页面当前返回的行业 -> 二级类目映射（first_category_id）。
# 采集时仍以页面真实点击和实际接口参数为准，避免仅拼 URL 导致筛选未生效。
SUBCATEGORIES: Dict[int, Dict[int, str]] = {
    4: {1000003282: "服装"},
    7: {1000005069: "居家日用", 1000004471: "家具", 1000004647: "家清纸品",
        1000003143: "电器", 1000002719: "电子/电工", 1000001142: "五金/工具",
        1000009092: "餐饮厨具", 1000004788: "家装建材", 1000006002: "汽车用品",
        1000004472: "家装灯饰光源"},
    13: {1000009089: "冷冻/冷藏制品", 1000007625: "现制餐饮美食",
         1000009090: "粮油干货/方便速食", 1000001823: "水饮冲调", 1000000724: "休闲食品"},
    9: {1000002395: "彩妆香水"},
    8: {1000003801: "海鲜水产", 1000006263: "肉禽蛋品", 1000001991: "水果蔬菜"},
    20: {1000001468: "文玩收藏", 1000007741: "工艺品", 1000007740: "黄金珠宝玉石"},
    10: {1000002529: "宠物生活", 1000005784: "母婴用品"},
    14: {1000007020: "3C数码及配件"},
    16: {1000000958: "箱包", 1000000957: "鞋靴"},
    18: {1000000024: "运动休闲用品", 1000004259: "户外装备"},
    23: {1000004960: "酒类"},
    5: {1000003462: "个人护理"},
    19: {1000000026: "钟表眼镜", 1000001822: "时尚饰品"},
    24: {1000002718: "传统滋补"},
    2: {1000005222: "乐器及配件", 1000001467: "玩具"},
    15: {1000002394: "办公设备及耗材", 1000006345: "书籍/杂志/报纸"},
    11: {1000005603: "农资园艺"},
}

# 与飞书表头逐列对齐（A..S）
PRODUCT_COLUMNS = [
    "商品主图",
    "商品标题",
    "商品ID",
    "价格",
    "销量",
    "总结算金额",
    "近月结算金额",
    "佣金率",
    "GMV(结算/佣金)",
    "转化率",
    "近周占比",
    "近周占比得分",
    "总播放量",
    "类目结算金额",
    "千次播放结算金额（类目结算金额/总播放量）",
    "总点赞量",
    "千次播放结算排名",
    "千次播放结算得分",
    "加权综合得分",
]

# 附加的排查/追溯列，写在单独文件里，不干扰上面的对齐
PRODUCT_EXTRA_COLUMNS = ["行业类目", "一级类目ID", "二级类目", "二级类目ID", "推广ID", "佣金金额", "详情状态", "视频采集状态", "已采视频数", "平台视频总数"]

VIDEO_COLUMNS = [
    "行业类目",
    "一级类目ID",
    "二级类目",
    "二级类目ID",
    "商品ID",
    "商品标题",
    "视频ID",
    "视频标题",
    "视频封面",
    "带货达人",
    "达人等级",
    "达人粉丝数",
    "达人地区",
    "发布时间",
    "播放量",
    "点赞量",
    "评论数",
    "分享数",
    "本品销量",
    "本品结算金额",
    "下单转化率",
    "点击率",
    "视频时长(秒)",
    "视频链接",
    "视频媒体地址",
]


# ==========================================================================
# 基础工具
# ==========================================================================

def log(msg: str) -> None:
    print(msg, flush=True)


def risk_cooldown_path(out_dir: Path) -> Path:
    return Path(out_dir) / "risk-cooldown.json"


def active_risk_cooldown(out_dir: Path, now: float | None = None) -> Optional[Dict[str, Any]]:
    data = load_json(risk_cooldown_path(out_dir))
    if not isinstance(data, dict):
        return None
    until = data.get("until")
    if not isinstance(until, (int, float)) or float(until) <= (now if now is not None else time.time()):
        risk_cooldown_path(out_dir).unlink(missing_ok=True)
        return None
    return data


def start_risk_cooldown(out_dir: Path, reason: str, seconds: float) -> Dict[str, Any]:
    until = time.time() + max(60.0, float(seconds))
    data = {"until": until, "reason": reason[:500],
            "retryAt": datetime.fromtimestamp(until).astimezone().isoformat(timespec="seconds")}
    save_json(risk_cooldown_path(out_dir), data)
    log(f"[风控熔断] {reason[:200]}；暂停到 {data['retryAt']}，期间禁止继续请求百应")
    return data


class RiskControl(Exception):
    """页面出现风控/验证信号。"""


RISK_MARKERS = (
    "安全验证", "验证码", "环境存在风险", "请稍后重试",
    "滑动验证", "操作过于频繁", "访问异常",
)


def human_delay(base: float = 1.0, spread: float = 0.6,
                long_chance: float = 0.15, long_range=(2.0, 5.5)) -> None:
    """非均匀停顿：高斯分布 + 偶发长停顿。"""
    d = max(0.35, random.gauss(base, spread))
    if random.random() < long_chance:
        d += random.uniform(*long_range)
    time.sleep(d)


def pause(a: float = 0.8, b: float = 2.0) -> None:
    human_delay(base=(a + b) / 2, spread=max(0.15, (b - a) / 3))


def pick(node: Any, *path: str) -> Any:
    cur = node
    for key in path:
        if not isinstance(cur, dict):
            return None
        cur = cur.get(key)
    return cur


def to_number(text: Any) -> Optional[float]:
    """区间取中值；各端点独立换算，+ 号保留其展示下限。"""
    if text is None:
        return None
    if isinstance(text, (int, float)):
        return float(text)
    raw = str(text).strip()
    if not raw:
        return None
    tokens = re.findall(r"(\d+(?:\.\d+)?)\s*([百千万亿]?)", raw.replace(",", ""))
    if not tokens:
        return None
    units = {"": 1.0, "百": 100.0, "千": 1000.0, "万": 10000.0, "亿": 100000000.0}
    left, left_unit = float(tokens[0][0]), tokens[0][1]
    if len(tokens) >= 2:
        right, right_unit = float(tokens[1][0]), tokens[1][1]
        # "10-50万" 省略了左侧单位；"5000-1万" 则是混合单位。
        if not left_unit and right_unit and left <= right:
            left_unit = right_unit
        return round((left * units[left_unit] + right * units[right_unit]) / 2, 2)
    sign = -1 if raw.lstrip("¥￥ ").startswith("-") else 1
    return round(sign * left * units[left_unit], 2)


def format_cn(value: Any) -> str:
    """按百应展示风格格式化：200万+ / 4000+ / 1.2亿+。"""
    if value is None or value == "":
        return ""
    try:
        num = float(value)
    except (TypeError, ValueError):
        return str(value)
    if num >= 100_000_000:
        return f"{num / 100_000_000:.1f}亿+".replace(".0亿", "亿")
    if num >= 10_000:
        return f"{num / 10_000:.0f}万+"
    if num >= 1_000:
        return f"{int(num // 1000) * 1000}+"
    return f"{num:.0f}"


def cents(value: Any) -> Optional[float]:
    """百应金额字段单位是「分」。"""
    if value is None:
        return None
    try:
        return round(float(value) / 100.0, 2)
    except (TypeError, ValueError):
        return None


def ts_to_str(ts: Any) -> str:
    try:
        ts = int(ts)
    except (TypeError, ValueError):
        return ""
    if ts <= 0:
        return ""
    tz = timezone(timedelta(hours=8))
    return datetime.fromtimestamp(ts, tz).strftime("%Y-%m-%d %H:%M:%S")


def min_max_score(values: List[Optional[float]]) -> List[float]:
    nums = [v for v in values if v is not None]
    if not nums:
        return [0.0 for _ in values]
    lo, hi = min(nums), max(nums)
    out: List[float] = []
    for v in values:
        if v is None:
            out.append(0.0)
        elif hi == lo:
            out.append(100.0)
        else:
            out.append(round((v - lo) / (hi - lo) * 100, 2))
    return out


# ==========================================================================
# 拟人化浏览器交互
# ==========================================================================

def is_logged_in(page) -> bool:
    url = page.url
    if "buyin.jinritemai.com" not in url:
        return False
    return not re.search(r"passport|sso|account/login|/mpa/", url, re.I)


def wait_for_login(page, timeout_s: int = 900) -> bool:
    deadline = time.time() + timeout_s
    tick = 0
    while time.time() < deadline:
        try:
            url = page.url
        except Exception:
            log("浏览器窗口已关闭。")
            return False
        tick += 1
        if tick % 5 == 1:
            log(f"[状态] {time.strftime('%H:%M:%S')} {url}")
        if is_logged_in(page):
            body = page.evaluate("() => document.body ? document.body.innerText : ''") or ""
            if len(body) > 200:
                return True
        page.wait_for_timeout(3000)
    return False


def page_text(page, limit: int = 5000) -> str:
    try:
        return page.evaluate(
            "(n) => document.body ? document.body.innerText.slice(0, n) : ''", limit
        ) or ""
    except Exception:
        return ""


def check_risk(page) -> None:
    txt = page_text(page)
    for marker in RISK_MARKERS:
        if marker in txt:
            raise RiskControl(marker)
    if "/verify" in page.url or "captcha" in page.url.lower():
        raise RiskControl("跳转到验证页")


def human_click_text(page, text: str) -> bool:
    """鼠标先移到目标附近，再分步移入，最后带抖动点击。"""
    box = page.evaluate(
        """(needle) => {
            const all = [...document.querySelectorAll('div,span,li,a,button,section')];
            const exact = all.filter(el => (el.textContent || '').trim() === needle);
            const visible = exact.filter(el => {
                const r = el.getBoundingClientRect();
                return r.width > 2 && r.height > 2
                       && r.top > -200 && r.bottom < innerHeight + 400;
            });
            const el = visible[visible.length - 1] || exact[exact.length - 1];
            if (!el) return null;
            el.scrollIntoView({ block: 'center' });
            const r = el.getBoundingClientRect();
            return { x: r.x, y: r.y, w: r.width, h: r.height };
        }""",
        text,
    )
    if not box:
        return click_by_text_dom(page, text)
    tx = box["x"] + box["w"] * random.uniform(0.32, 0.68)
    ty = box["y"] + box["h"] * random.uniform(0.35, 0.65)
    page.mouse.move(tx + random.uniform(-160, 160), ty + random.uniform(-110, 110),
                    steps=random.randint(8, 18))
    human_delay(0.18, 0.09)
    page.mouse.move(tx, ty, steps=random.randint(10, 24))
    human_delay(0.12, 0.06)
    page.mouse.down()
    time.sleep(random.uniform(0.05, 0.14))
    page.mouse.up()
    return True


def click_by_text_dom(page, text: str) -> bool:
    """兜底：个别 tab 被判定不可见时直接派发 DOM click。"""
    info = page.evaluate(
        """(needle) => {
            const all = [...document.querySelectorAll('div,span,li,a,button,section')];
            const exact = all.filter(el => (el.textContent || '').trim() === needle);
            const target = exact[exact.length - 1];
            if (!target) return false;
            target.click();
            return true;
        }""",
        text,
    )
    return bool(info)


def click_with_retry(page, text: str, tries: int = 5, interval_ms: int = 1500) -> bool:
    for _ in range(tries):
        if human_click_text(page, text):
            return True
        if click_by_text_dom(page, text):
            return True
        page.wait_for_timeout(interval_ms + random.randint(-300, 700))
    log(f"  [点击] 「{text}」重试 {tries} 次失败")
    return False


def click_tab_with_retry(page, text: str, tries: int = 5) -> bool:
    """Click a named tab and require the site's selected state to change."""
    for _ in range(tries):
        tabs = page.get_by_role("tab", name=text, exact=True)
        if text == "视频" and tabs.count() == 0:
            buttons = page.get_by_role("button", name=re.compile(r"^视\s*频$"))
            if buttons.count() == 1:
                if "__active_" not in (buttons.get_attribute("class") or ""):
                    buttons.click(timeout=5000)
                return "__active_" in (buttons.get_attribute("class") or "")
        if tabs.count() == 1:
            try:
                if tabs.get_attribute("aria-selected") == "true":
                    return True
                tabs.scroll_into_view_if_needed(timeout=5000)
                tabs.click(timeout=5000)
                page.wait_for_timeout(500)
                if tabs.get_attribute("aria-selected") == "true":
                    return True
            except PWTimeoutError:
                pass
        page.wait_for_timeout(700)
    log(f"  [页签] 「{text}」点击后未确认选中")
    return False


def wait_for_text(page, text: str, timeout_s: float = 20.0) -> bool:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        found = page.evaluate(
            """(needle) => [...document.querySelectorAll('div,span,li,a,button')]
                 .some(el => (el.textContent || '').trim() === needle)""",
            text,
        )
        if found:
            return True
        page.wait_for_timeout(600)
    return False


def scroll_hot_video_list(page, *, rearm=False) -> Dict[str, Any]:
    """Move a scrollable ancestor toward the ranking tail, not the page footer."""
    return page.evaluate("""rearm => {
        const visible = el => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility === 'visible';
        };
        const lists = [...document.querySelectorAll("[class*='hotCardList'] [class*='infinit']")].filter(visible);
        if (lists.length !== 1) return { found: false, reason: '榜单容器缺失或不唯一' };
        const list = lists[0];
        const epsilon = 2;
        const root = document.scrollingElement;
        const viewport = document.documentElement.clientHeight;
        const bounds = el => {
            if (el === root) return { top: 0, bottom: viewport };
            const top = el.getBoundingClientRect().top + el.clientTop;
            return { top, bottom: top + el.clientHeight };
        };
        const tail = () => list.getBoundingClientRect().top + list.clientTop + list.scrollHeight - list.scrollTop;
        const clips = [];
        for (let el = list; el && el !== root; el = el.parentElement) {
            const css = getComputedStyle(el);
            if (el !== document.body && el !== document.documentElement && css.overflowY !== 'visible') {
                clips.push({ el, enabled: /^(auto|scroll|overlay)$/.test(css.overflowY) });
            }
            // Ancestors outside a fixed panel cannot reveal its contents.
            if (css.position === 'fixed') break;
            if (el.parentElement === root && root) {
                const overflow = getComputedStyle(root).overflowY;
                const bodyOverflow = root === document.documentElement ? getComputedStyle(document.body).overflowY : 'visible';
                clips.push({ el: root, enabled: !/^(hidden|clip)$/.test(overflow === 'visible' ? bodyOverflow : overflow) });
            }
        }
        const tailVisible = () => {
            const y = tail();
            return y > epsilon && y <= viewport + epsilon && clips.every(({el}) => {
                const r = bounds(el);
                return y > r.top + epsilon && y <= r.bottom + epsilon;
            });
        };
        const move = (el, delta) => {
            const before = el.scrollTop;
            el.scrollTo({ top: before + delta, behavior: 'instant' });
            const top = el.scrollTop;
            return { found: true, before, top, moved: Math.abs(top - before) > 0.5,
                height: el.scrollHeight, client: el.clientHeight, tail_visible: tailVisible(),
                class_name: String(el.className || '').slice(0, 200), document_scroll: el === root };
        };
        let bottomScroller;
        for (const {el, enabled} of clips) {
            const {bottom} = bounds(el);
            const max = el.scrollHeight - el.clientHeight;
            const remaining = max - el.scrollTop;
            const hiddenBy = tail() - bottom;
            if (enabled && el.clientHeight > 0 && max > epsilon) {
                if (hiddenBy > epsilon && remaining > 0.5) {
                    const movement = move(el, Math.min(remaining, Math.ceil(hiddenBy), Math.max(1, Math.floor(el.clientHeight * 0.8))));
                    if (!movement.moved) movement.reason = '榜单滚动位置未变化';
                    return movement;
                }
                if (!bottomScroller && remaining <= epsilon && el.scrollTop > epsilon && Math.abs(hiddenBy) <= epsilon) {
                    bottomScroller = el;
                }
            }
            if (hiddenBy > epsilon) return { found: true, moved: false, tail_visible: false,
                reason: '榜单末尾被遮挡，当前容器无法继续向下滚动' };
        }
        if (rearm && bottomScroller && tailVisible()) {
            // Re-enter the view on a later pass, allowing the browser to emit real scroll events.
            return { ...move(bottomScroller, -Math.min(64, bottomScroller.scrollTop)), rearmed: true };
        }
        const atTail = tailVisible();
        return { found: true, moved: false, tail_visible: atTail,
            reason: atTail ? '榜单末尾已可见，没有进一步的滚动位移' : '未找到能让榜单末尾进入可视区的滚动容器' };
    }""", rearm)


# ==========================================================================
# 断点续采：状态存取
# ==========================================================================

def state_dir(out_dir: Path) -> Path:
    d = out_dir / "state"
    (d / "lists").mkdir(parents=True, exist_ok=True)
    (d / "details").mkdir(parents=True, exist_ok=True)
    return d


def load_json(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return None


def save_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)  # 原子替换，避免写一半被中断


def query_signature(args, subcategory_id: Optional[int] = None) -> Dict[str, str]:
    signature = {"date": getattr(args, "batch_date", None) or datetime.now().strftime("%Y-%m-%d"),
                 "level": str(args.level), "time_range": str(args.time_range),
                 "sort": str(args.sort)}
    if subcategory_id is not None:
        signature["subcategory_id"] = str(subcategory_id)
        signature["selection_version"] = "2"
    return signature


def cached_product_list(cached: Any, args,
                        subcategory_id: Optional[int] = None) -> Optional[List[Dict[str, Any]]]:
    # 旧格式没有筛选条件，首次升级时重抓列表，不删除旧详情。
    if not isinstance(cached, dict) or cached.get("query") != query_signature(args, subcategory_id):
        return None
    products = cached.get("products")
    if not isinstance(products, list) or (len(products) < args.products and not (
            cached.get("collection", {}).get("validated") is True
            and cached.get("collection", {}).get("source_exhausted") is True
            and len(products) >= cached.get("collection", {}).get("collected_products", len(products)))):
        return None
    return products[:args.products]


def detail_complete(detail: Any, target: int) -> bool:
    if not isinstance(detail, dict):
        return False
    info = detail.get("info") or {}
    if not any(info.get(key) is not None for key in ("sales", "sales_amount", "price")) \
            and not info.get("daily_series"):
        return False
    count = len({str(v.get("content_id")) for v in detail.get("videos") or []
                 if isinstance(v, dict) and v.get("content_id")})
    if count >= target:
        return True
    meta = detail.get("collection") or {}
    total = meta.get("total_videos")
    if not meta.get("source_exhausted"):
        return False
    return count >= total if isinstance(total, int) else count == meta.get("collected_videos")


def detail_cache_matches(detail: Any, args) -> bool:
    return (isinstance(detail, dict)
            and (detail.get("collection") or {}).get("query") == query_signature(args))


def preserve_partial_detail(previous: Any, current: Dict[str, Any], args) -> Dict[str, Any]:
    if not detail_cache_matches(previous, args) or not detail_cache_matches(current, args):
        return current
    old_meta, meta = previous.get("collection") or {}, current["collection"]
    old_total, total = old_meta.get("total_videos"), meta.get("total_videos")
    # 平台总数发生变化时以新快照为准，避免混入已经不在列表中的视频。
    if meta.get("source_exhausted") or (total is not None and old_total is not None and total != old_total):
        return current
    videos = {}
    for item in (current.get("videos") or []) + (previous.get("videos") or []):
        cid = str(item.get("content_id") or "")
        if cid:
            videos.setdefault(cid, item)
    merged_meta = {**meta, "total_videos": total if total is not None else old_total,
                   "collected_videos": len(videos),
                   "pages": sorted(set(meta.get("pages") or []) | set(old_meta.get("pages") or []))}
    return {**current, "info": {**(previous.get("info") or {}), **(current.get("info") or {})},
            "videos": list(videos.values()), "collection": merged_meta}


def chrome_debugging_endpoint(port: Any) -> Optional[str]:
    """返回可连接的本机 Chrome 调试地址，无效端口返回空。"""
    try:
        port = int(port)
        if not 1 <= port <= 65535:
            return None
        endpoint = f"http://127.0.0.1:{port}"
        with urlopen(endpoint + "/json/version", timeout=1) as response:
            payload = json.load(response)
            debugger_url = payload.get("webSocketDebuggerUrl") if isinstance(payload, dict) else None
            if isinstance(debugger_url, str) and debugger_url.startswith("ws"):
                return endpoint
    except (OSError, ValueError, json.JSONDecodeError):
        return None
    return None


def existing_chrome_endpoint() -> Optional[str]:
    """查找可复用的本工具 Chrome 调试端口，不结束用户浏览器进程。"""
    ports = []
    try:
        ports.append(int((PROFILE_DIR / "DevToolsActivePort").read_text().splitlines()[0]))
    except (OSError, ValueError, IndexError):
        pass

    # 登录窗口由平台启动器以固定端口 9222 打开。DevToolsActivePort 可能保留上次
    # Chrome 退出前的随机端口，失效时必须继续探测这个稳定端口。
    ports.append(DEFAULT_CHROME_DEBUG_PORT)
    for port in dict.fromkeys(ports):
        endpoint = chrome_debugging_endpoint(port)
        if endpoint:
            return endpoint
    return None


def close_stale_collector_pages(context) -> int:
    """Close collector tabs left behind by a killed Playwright process.

    Only the dedicated plugin browser is passed here.  Restricting this to the
    two collector routes avoids closing a login tab or an unrelated browser
    page while still preventing abandoned tabs from accumulating after crashes.
    """
    closed = 0
    for existing in list(getattr(context, 'pages', []) or []):
        try:
            parsed = urlparse(existing.url)
            if parsed.hostname == BUYIN_HOST and parsed.path.rstrip('/') in (
                    HOT_VIDEO_PATH.rstrip('/'), '/dashboard/merch-picking-library/merch-promoting'):
                if not existing.is_closed():
                    existing.close()
                    closed += 1
        except Exception:
            continue
    return closed


def update_category_catalog(payload: Any) -> None:
    categories = pick(payload, "data", "search_options", "category")
    if not isinstance(categories, list) or not categories:
        raise RuntimeError("未取得网站当前类目树，停止采集以免遗漏二级类目")
    industries, children = {}, {}
    for category in categories:
        industry = category["industry"]
        industry_id = int(industry["id"])
        industries[industry_id] = industry["name"]
        children[industry_id] = {int(item["id"]): item["name"]
                                 for item in category.get("first_category", [])}
    INDUSTRIES.clear()
    INDUSTRIES.update(industries)
    SUBCATEGORIES.clear()
    SUBCATEGORIES.update(children)


def is_hot_video_page(page) -> bool:
    url = urlparse(page.url)
    return url.hostname == BUYIN_HOST and url.path.rstrip("/") == HOT_VIDEO_PATH


def is_buyin_login_page(page) -> bool:
    url = urlparse(page.url)
    host = url.hostname or ""
    return (host == "jinritemai.com" or host.endswith(".jinritemai.com")) and bool(
        re.search(r"passport|sso|account/login|/mpa/", url.path, re.I))


def require_hot_video_page(page, stage: str) -> None:
    check_risk(page)
    if is_hot_video_page(page):
        return
    url = urlparse(page.url)
    host = url.hostname or ""
    if is_buyin_login_page(page) or host == "douyinec.com" or host.endswith(".douyinec.com"):
        raise RuntimeError("Buyin login required")
    raise RuntimeError(f"{stage}：未进入百应爆款视频榜单，当前页面 {host}{url.path}")


def ranking_playwright_reason(exc: PWError) -> str:
    # Report known causes, not the complete Playwright message (which can contain URLs or DOM).
    if isinstance(exc, PWTimeoutError):
        return "超时 (TimeoutError)"
    message = str(exc).lower()
    for marker in ("Connection closed while reading from the driver", "Playwright connection closed",
                   "Target page, context or browser has been closed"):
        if marker.lower() in message:
            return marker  # Preserve the server's browser-driver failure classification.
    if "strict mode violation" in message:
        return "定位器匹配多个元素 (strict mode violation)"
    if "execution context was destroyed" in message or "interrupted by another navigation" in message:
        return "页面上下文因导航失效"
    network_error = re.search(r"\bnet::ERR_[A-Z0-9_]+\b", str(exc))
    return network_error.group() if network_error else type(exc).__name__


def open_hot_video_page(page, industry_id, args) -> None:
    try:
        response = page.goto(HOT_VIDEO_URL.format(industry=industry_id, level=args.level,
                             time_range=args.time_range, sort=args.sort, page_id=args.page_id),
                             wait_until="domcontentloaded", timeout=60000)
    except PWError as exc:
        raise RuntimeError(f"爆款视频榜单导航失败：等待 DOMContentLoaded（{ranking_playwright_reason(exc)}）") from exc
    if is_buyin_login_page(page):
        if not wait_for_login(page, timeout_s=120):
            raise RuntimeError("Buyin login required")
        response = None  # The current document is no longer the first navigation's response.
    require_hot_video_page(page, "爆款视频榜单导航失败：打开榜单")
    if response is not None and response.status >= 400:
        raise RuntimeError(f"爆款视频榜单导航失败：HTTP {response.status}")


def can_reuse_ranking_page(page, industry_id: int) -> bool:
    # On the intended industry's page, wait for controls instead of resetting initialization.
    # The remaining filters must still be verified in the UI and in the captured API request.
    return (is_hot_video_page(page)
            and parse_qs(urlparse(page.url).query).get("category_id") == [str(industry_id)])


def load_category_catalog(page, args, out_dir: Path, industry_id=4) -> None:
    response = []

    def capture(item):
        url = urlparse(item.url)
        if url.hostname == BUYIN_HOST and url.path == CATEGORY_API:
            response.append(item)

    page.on("response", capture)
    try:
        open_hot_video_page(page, industry_id, args)
        deadline = time.monotonic() + 30
        while not response and time.monotonic() < deadline:
            require_hot_video_page(page, "读取类目树")
            page.wait_for_timeout(250)
        if not response:
            require_hot_video_page(page, "读取类目树")
            raise RuntimeError("爆款视频榜单未返回类目树")
        payload = response[-1].json()
        if response[-1].status != 200 or payload.get("code", 0) not in (0, "0"):
            raise RuntimeError("读取类目树失败")
        update_category_catalog(payload)
        save_json(out_dir / "category_catalog.json", {"captured_at": datetime.now().astimezone().isoformat(),
                  "categories": pick(payload, "data", "search_options", "category")})
        log(f"[类目] 网站当前 {len(INDUSTRIES)} 个一级类目、{sum(map(len, SUBCATEGORIES.values()))} 个二级类目")
    finally:
        page.remove_listener("response", capture)


def list_request_matches(url: str, industry_id: int, subcategory_id: Optional[int], args) -> bool:
    parsed = urlparse(url)
    if parsed.hostname != BUYIN_HOST or parsed.path != LIST_API:
        return False
    query = parse_qs(parsed.query, keep_blank_values=True)
    expected = {"industry_id": str(industry_id),
                "first_category_id": str(subcategory_id) if subcategory_id is not None else "",
                "level": str(args.level), "time_range_id": str(args.time_range),
                "sort_id": str(args.sort), "sort_type": "2"}
    return all(query.get(key, ["" if key == "first_category_id" else None])[0] == value
               for key, value in expected.items())


class CollectedProducts(list):
    def __init__(self, products, collection):
        super().__init__(products)
        self.collection = collection


def exact_filter_text(text: str):
    return re.compile(r"^" + re.escape(text) + r"$")


def period_button(page, period: str, *, selected=False):
    selector = PERIOD_SELECTOR + ("[aria-pressed='true']" if selected else "")
    return page.locator(selector).filter(has_text=exact_filter_text(PERIOD_NAMES[period]))


def page_state(page) -> str:
    try:
        parsed = urlparse(page.url)
        location = (parsed.hostname or "") + parsed.path
    except Exception:
        location = "?"
    try:
        buttons = page.locator("button[class*='timeSelect_item']").count()
    except Exception:
        buttons = -1
    return f"page={location} 统计周期按钮={buttons}"


class RankingFilterBarTimeout(RuntimeError):
    pass


def wait_for_period_bar(page, stage: str = "统计周期尚未初始化") -> None:
    """等筛选栏渲染出来即可；不要求页面已经存在选中态。

    首屏较慢时只等到按钮出现，再由 ensure_list_selection 点击目标周期，
    避免“按钮已渲染但尚未标记选中”被误判为失败。
    """
    deadline = time.monotonic() + LIST_FILTER_TIMEOUT_MS / 1000
    while time.monotonic() < deadline:
        require_hot_video_page(page, stage)
        try:
            if page.locator(PERIOD_ANY_SELECTOR).count():
                return
        except PWError:
            if page.is_closed():
                raise
        page.wait_for_timeout(500)
    log(f"[列表诊断] {stage}：{page_state(page)}")
    require_hot_video_page(page, stage)
    raise RankingFilterBarTimeout(
        f"爆款视频榜单筛选失败：{stage}（{LIST_FILTER_TIMEOUT_MS / 1000:g} 秒内页面未渲染筛选栏）")


def raise_list_control_failure(page, stage: str, action: str, exc: PWError):
    reason = ranking_playwright_reason(exc)
    if isinstance(exc, PWTimeoutError):
        kind = "控件超时"
    elif reason == "页面上下文因导航失效":
        kind = "导航中断"
    else:
        kind = "定位器异常"
    message = f"爆款视频榜单{kind}：{stage}（{action}；{reason}）"
    log(f"[诊断][榜单{kind}] {message}")
    if not page.is_closed():
        require_hot_video_page(page, stage)
    raise RuntimeError(message) from exc


def wait_for_list_control(page, control, stage: str) -> None:
    try:
        control.wait_for(state="visible", timeout=LIST_FILTER_TIMEOUT_MS)
    except PWError as exc:
        raise_list_control_failure(page, stage, f"等待可见 {LIST_FILTER_TIMEOUT_MS / 1000:g} 秒", exc)


def ensure_list_selection(page, control, selected, name: str) -> bool:
    wait_for_list_control(page, control, f"找不到{name}控件")
    action = "检查选中状态"
    try:
        changed = not selected.is_visible()
        if changed:
            action = "点击控件"
            control.click(timeout=LIST_FILTER_TIMEOUT_MS)
    except PWError as exc:
        raise_list_control_failure(page, f"切换{name}", action, exc)
    wait_for_list_control(page, selected, f"{name}未进入选中状态")
    return changed


def select_list_filters(page, industry_id, subcategory_id, args) -> bool:
    # URL 参数只是初始值，切换后还要确认页面控件的真实选中状态。
    period = str(args.time_range)
    wait_for_period_bar(page)
    selected_time = period_button(page, period, selected=True)
    changed = ensure_list_selection(page, period_button(page, period), selected_time,
                                    f"统计周期「{PERIOD_NAMES[period]}」")

    level_name = re.compile(r"^Lv\s*" + re.escape(str(args.level)) + r"$")
    level = page.locator("div[class*='__valueItem___']:visible").filter(has_text=level_name)
    selected_level = page.locator("div[class*='__valueItemAllSelected___']:visible").filter(has_text=level_name)
    changed |= ensure_list_selection(page, level, selected_level, f"作者等级「Lv {args.level}」")

    sort_text = "新增结算金额" if str(args.sort) == "2" else "新增播放量"
    sort = page.locator("div[class*='sortOptions_item']:visible").filter(has_text=exact_filter_text(sort_text))
    selected_sort = page.locator("div[class*='sortOptions_item_selected']:visible").filter(has_text=exact_filter_text(sort_text))
    changed |= ensure_list_selection(page, sort, selected_sort, f"排序「{sort_text}」")

    parent = page.locator("span[class*='valueItem']:visible").filter(
        has_text=exact_filter_text(INDUSTRIES[industry_id]))
    if subcategory_id is None:
        wait_for_list_control(page, parent, f"找不到行业「{INDUSTRIES[industry_id]}」")
        try:
            parent.click(timeout=LIST_FILTER_TIMEOUT_MS)
        except PWError as exc:
            raise_list_control_failure(page, f"选择行业「{INDUSTRIES[industry_id]}」", "点击控件", exc)
    else:
        child_name = SUBCATEGORIES[industry_id][subcategory_id]
        child = page.locator("section[class*='childrenMenuItem']:visible").filter(
            has_text=exact_filter_text(child_name))
        last_timeout = None
        for _ in range(4):
            try:
                parent.hover(timeout=10000)
                child.wait_for(state="visible", timeout=4000)
                clicked = child.evaluate("""el => {
                    if (!el.getBoundingClientRect().width) return null;
                    if (el.className.includes('childrenItemSelected')) return false;
                    el.click();
                    return true;
                }""", timeout=4000)
                if clicked is not None:
                    changed |= clicked
                    break
            except PWTimeoutError as exc:
                if page.is_closed():
                    raise_list_control_failure(page, f"选择二级类目「{child_name}」", "查找类目菜单", exc)
                last_timeout = exc
            except PWError as exc:
                raise_list_control_failure(page, f"选择二级类目「{child_name}」", "操作类目菜单", exc)
            page.wait_for_timeout(300)
        else:
            if last_timeout is not None:
                raise_list_control_failure(page, f"选择二级类目「{child_name}」", "等待类目菜单（已重试）", last_timeout)
            require_hot_video_page(page, "选择二级类目")
            raise RuntimeError(f"二级类目菜单未能稳定显示：{child_name}")

    wait_for_list_control(page, selected_time, "切换类目后统计周期不匹配")
    wait_for_list_control(page, selected_level, "切换类目后作者等级不匹配")
    wait_for_list_control(page, selected_sort, "切换类目后排序不匹配")
    return changed


def collect_products(page, industry_id: int, args,
                     subcategory_id: Optional[int] = None, checkpoint=None) -> List[Dict[str, Any]]:
    pages: Dict[int, Dict[str, Any]] = {}
    requests: Dict[Any, int] = {}
    request_counts: Dict[int, int] = {}
    pending: Dict[int, Set[Any]] = {}
    failures: Dict[int, str] = {}
    request_parameters: Dict[int, Dict[str, str]] = {}
    scrolls = []
    reason = ""
    label = INDUSTRIES[industry_id] + (" > " + SUBCATEGORIES[industry_id][subcategory_id]
                                      if subcategory_id is not None else "")
    period = str(args.time_range)

    def capture_request(request):
        if not list_request_matches(request.url, industry_id, subcategory_id, args):
            return
        try:
            number = int(parse_qs(urlparse(request.url).query)["page"][0])
        except (ValueError, KeyError, TypeError):
            return
        if number < 1:
            return
        requests[request] = number
        request_counts[number] = request_counts.get(number, 0) + 1
        pending.setdefault(number, set()).add(request)
        failures.pop(number, None)
        request_parameters[number] = {k: v[0] for k, v in parse_qs(urlparse(request.url).query).items()
            if k in ("industry_id", "first_category_id", "level", "time_range_id",
                     "sort_id", "sort_type", "page", "page_size")}

    def capture_finished(request):
        # A response whose request predates this listener belongs to an older page visit.
        number = requests.pop(request, None)
        if number is None:
            return
        pending[number].discard(request)
        if number in pages:
            return
        try:
            response = request.response()
            request_meta = request_parameters.get(number, {})
            if response is None or response.status != 200:
                status = response.status if response else None
                failures[number] = f"榜单请求 HTTP 失败（status={status}）" if response else "榜单请求没有响应"
                log(f"[诊断][榜单响应] page={number} params={json.dumps(request_meta, ensure_ascii=False, sort_keys=True)} status={status} outcome=transport_error")
                return
            payload = response.json()
            if not isinstance(payload, dict) or payload.get("code", 0) not in (0, "0"):
                message = (payload.get("msg") or payload.get("message")) if isinstance(payload, dict) else ""
                code = payload.get("code") if isinstance(payload, dict) else None
                safe_message = str(message or "未提供错误消息")[:300]
                failures[number] = "榜单请求触发安全验证" if str(code) == "10001010A" else f"榜单接口业务失败（code={code}）：{safe_message}"
                log(f"[诊断][榜单响应] page={number} params={json.dumps(request_meta, ensure_ascii=False, sort_keys=True)} status={response.status} code={code} message={json.dumps(safe_message, ensure_ascii=False)} outcome=business_error")
                return
            data = payload.get("data")
            if not isinstance(data, dict) or not isinstance(data.get("video_list"), list) or not isinstance(data.get("has_more"), bool):
                failures[number] = "榜单响应结构变化，缺少 video_list 或布尔 has_more"
                return
            for video in data["video_list"]:
                basic = video.get("video_basic") if isinstance(video, dict) else None
                products = basic.get("product_list") if isinstance(basic, dict) else None
                if not isinstance(products, list) or any(
                        not isinstance(p, dict) or not p.get("product_id") or not p.get("promotion_id")
                        for p in products):
                    failures[number] = "榜单商品字段变化，缺少 product_id 或 promotion_id"
                    return
            # Keep the first validated response for each page. Duplicate callbacks cannot overwrite it.
            if number not in pages:
                pages[number] = data
                log(f"[诊断][榜单响应] page={number} params={json.dumps(request_meta, ensure_ascii=False, sort_keys=True)} status={response.status} code={payload.get('code', 0)} video_count={len(data['video_list'])} has_more={data['has_more']} outcome=accepted")
                log(f"[列表] {label} · {PERIOD_NAMES[period]}：第 {number} 页返回 {len(data['video_list'])} 条视频")
            failures.pop(number, None)
        except (ValueError, TypeError, PWError):
            failures[number] = "榜单响应无法解析为有效 JSON"

    def capture_failed(request):
        number = requests.pop(request, None)
        if number is not None:
            pending[number].discard(request)
            if number not in pages:
                try:
                    failure = request.failure
                    error_text = failure.get("errorText") if isinstance(failure, dict) else str(failure or "未知网络错误")
                except Exception:
                    error_text = "无法读取浏览器网络错误详情"
                failures[number] = f"榜单请求网络失败：{str(error_text)[:240]}"
                log(f"[诊断][榜单网络] page={number} params={json.dumps(request_parameters.get(number, {}), ensure_ascii=False, sort_keys=True)} error={json.dumps(str(error_text)[:240], ensure_ascii=False)}")

    def page_failed(number):
        failure = failures.get(number)
        if failure and any(marker in failure for marker in RISK_MARKERS):
            raise RiskControl(failure)
        return bool(failure and not pending.get(number))

    def wait_for_page(number, seconds, *, request_only=False):
        deadline = time.monotonic() + seconds
        next_page_check = time.monotonic() + 1
        while (number not in pages and not page_failed(number)
               and not (request_only and pending.get(number)) and time.monotonic() < deadline):
            page.wait_for_timeout(min(100, max(1, int((deadline - time.monotonic()) * 1000))))
            if time.monotonic() >= next_page_check:
                require_hot_video_page(page, f"等待榜单第 {number} 页")
                next_page_check = time.monotonic() + 1
        require_hot_video_page(page, f"等待榜单第 {number} 页")

    def snapshot():
        products, seen, page_snapshots = [], set(), []
        number = 1
        while number in pages:
            data = pages[number]
            page_products, video_ids = [], []
            for video in data["video_list"]:
                vb = video["video_basic"]
                video_ids.append(str(vb.get("id") or ""))
                for prod in vb["product_list"]:
                    product = {"industry_id": industry_id, "industry_name": INDUSTRIES[industry_id],
                        "subcategory_id": subcategory_id,
                        "subcategory_name": SUBCATEGORIES[industry_id].get(subcategory_id, ""),
                        "promotion_id": str(prod["promotion_id"]), "product_id": str(prod["product_id"]),
                        "name": prod.get("name") or "", "cover": prod.get("cover") or "",
                        "page_views": vb.get("page_views"), "likes": vb.get("likes"),
                        "gmv_range": vb.get("gmv_range"), "video_id": vb.get("id") or ""}
                    page_products.append(product)
                    if product["product_id"] not in seen:
                        seen.add(product["product_id"])
                        products.append(product)
            page_snapshots.append({"page": number, "has_more": data["has_more"],
                "video_ids": video_ids, "products": page_products})
            if data["has_more"] is False:
                break
            number += 1
        exhausted = bool(page_snapshots and page_snapshots[-1]["has_more"] is False)
        complete = len(products) >= args.products or exhausted
        meta = {"validated": bool(page_snapshots), "source_exhausted": exhausted,
            "status": "complete" if complete else "in_progress", "pages": [p["page"] for p in page_snapshots],
            "page_snapshots": page_snapshots, "collected_products": len(products),
            "query": {**query_signature(args, subcategory_id), "industry_id": str(industry_id)},
            "requests": [request_parameters[n] for n in sorted(request_parameters)],
            "request_counts": {str(n): count for n, count in request_counts.items()},
            "received_pages": sorted(pages), "pending_pages": sorted(n for n, active in pending.items() if active),
            "scrolls": list(scrolls), "api_errors": [failures[n] for n in sorted(failures) if n not in pages],
            "incomplete_reason": "" if complete else reason}
        return products, meta

    page.on("request", capture_request)
    page.on("requestfinished", capture_finished)
    page.on("requestfailed", capture_failed)
    log(f"[列表] {label} · {PERIOD_NAMES[period]} · Lv {args.level}")
    try:
        reuse = can_reuse_ranking_page(page, industry_id)
        if reuse:
            require_hot_video_page(page, "切换榜单筛选")
            log(f"[列表] 复用当前榜单页面 · 目标周期 {PERIOD_NAMES[period]}")
        else:
            open_hot_video_page(page, industry_id, args)
        try:
            changed = select_list_filters(page, industry_id, subcategory_id, args)
        except RankingFilterBarTimeout as exc:
            if page.is_closed():
                raise
            log(f"[列表] 筛选栏未渲染，刷新榜单后重试一次：{exc}")
            open_hot_video_page(page, industry_id, args)
            reuse = False
            changed = select_list_filters(page, industry_id, subcategory_id, args)
        if reuse and changed is False and not request_counts.get(1):
            # Already-selected filters can be no-ops. Require a fresh page 1 without reopening.
            wait_for_page(1, min(1, args.video_page_timeout), request_only=True)
            if not request_counts.get(1):
                alternate = "4" if period == "3" else "3"
                log("[列表] 筛选已选中但无新首页请求，在当前页重新应用目标周期")
                ensure_list_selection(page, period_button(page, alternate),
                                      period_button(page, alternate, selected=True),
                                      f"统计周期「{PERIOD_NAMES[alternate]}」")
                select_list_filters(page, industry_id, subcategory_id, args)
        wait_for_page(1, args.video_page_timeout)
        if 1 not in pages:
            page_failed(1)
            raise RuntimeError(f"{label} · {PERIOD_NAMES[period]} 未取得匹配首页响应：" +
                               (f"请求已发出，等待 {args.video_page_timeout:g} 秒仍未完成" if pending.get(1)
                                else failures.get(1, "筛选后未发出匹配的首页请求")))

        idle_checks = 0
        rearm_attempted = False
        last_saved = 0
        while True:
            products, meta = snapshot()
            if len(meta["pages"]) != last_saved:
                if checkpoint is not None and meta["status"] != "complete":
                    checkpoint(products, meta)
                last_saved = len(meta["pages"])
                idle_checks = 0
                rearm_attempted = False
            if meta["status"] == "complete":
                break
            target_page = len(meta["pages"]) + 1
            require_hot_video_page(page, f"等待榜单第 {target_page} 页")
            if target_page in pages:
                continue
            if page_failed(target_page):
                reason = f"第 {target_page} 页失败：{failures[target_page]}"
                break
            # An outstanding request owns the wait. Never trigger another page while it is in flight.
            if not pending.get(target_page):
                if len(scrolls) >= args.max_scroll:
                    reason = f"第 {target_page} 页未触发，已达到 {args.max_scroll} 次滚动上限"
                    break
                movement = scroll_hot_video_list(page, rearm=idle_checks > 0 and not rearm_attempted)
                scrolls.append({"page": target_page, **movement})
                status = movement.get("reason")
                if movement.get("rearmed"):
                    rearm_attempted = True
                elif not movement.get("moved") or movement.get("tail_visible"):
                    idle_checks += 1
                else:
                    idle_checks = 0
                wait_for_page(target_page, min(args.video_page_timeout, 2 if idle_checks else 0.5), request_only=True)
            if target_page not in pages and pending.get(target_page):
                wait_for_page(target_page, args.video_page_timeout)
                if target_page not in pages and not page_failed(target_page):
                    reason = f"第 {target_page} 页请求已发出，等待 {args.video_page_timeout:g} 秒仍未完成"
                    break
            if target_page not in pages and not page_failed(target_page):
                if idle_checks >= 3:
                    reason = f"第 {target_page} 页未捕获到匹配请求：{status or '榜单末尾已可见，但未触发续页'}"
                    break
                if idle_checks and not movement.get("rearmed"):
                    log(f"[列表] {label}：第 {target_page} 页尚无匹配请求，{status or '榜单末尾已可见'}（{idle_checks}/3）")
        products, meta = snapshot()
        if meta["status"] != "complete":
            meta.update(status="incomplete", incomplete_reason=reason or "榜单续页未完成")
        if checkpoint is not None:
            checkpoint(products, meta)
        log(f"[列表] {label}：取得 {min(args.products, len(products))} 个商品" +
            ("，平台列表已结束" if meta["source_exhausted"] else ""))
        return CollectedProducts(products[:args.products], meta)
    except Exception as exc:
        reason = str(exc)[:500]
        products, meta = snapshot()
        meta.update(status="incomplete", incomplete_reason=reason)
        if checkpoint is not None:
            checkpoint(products, meta)
        raise
    finally:
        page.remove_listener("request", capture_request)
        page.remove_listener("requestfinished", capture_finished)
        page.remove_listener("requestfailed", capture_failed)


def _sink(response, api_marker: str, out: List[Dict[str, Any]]) -> None:
    if api_marker not in response.url:
        return
    try:
        out.append(response.json())
    except Exception:
        pass


# ==========================================================================
# 第二层：商品详情 + 带货视频
# ==========================================================================

def video_request_params(response, promotion_id: str) -> Optional[Dict[str, Any]]:
    if DETAIL_API not in response.url:
        return None
    try:
        body = response.request.post_data_json or {}
    except Exception:
        return None
    params = pick(body, "dynamic_params", "sale_content_data_params")
    if (str(body.get("biz_id")) != str(promotion_id) or not isinstance(params, dict)
            or params.get("content_type") != "video"):
        return None
    return params


def video_page_button(page, direction):
    # 页面还有其他分页器，优先限定在“共 N 个视频”的容器中。
    panel = page.locator(PluginVideoDownloads.panel_selector)
    scope = panel if panel.count() == 1 else page
    section = scope.locator("div[class*='paginationContainer']").filter(
        has_text=re.compile(r"共\s*\d+\s*个视频"))
    selector = f"li.aurora-pagination-{direction}:visible"
    buttons = section.locator(selector)
    if buttons.count() == 1:
        return buttons.first
    buttons = scope.locator(selector)
    return buttons.first if buttons.count() == 1 else None


def video_next_button(page):
    return video_page_button(page, "next")


class PluginVideoDownloads:
    """Bind a card's download to the current page and Chrome's download GUID."""

    panel_selector = "[id^='rc-tabs-'][id$='-panel-content']:visible"
    card_selector = "div.aurora-spin-nested-loading > div > div > div > div:visible"
    filename_pattern = re.compile(r"([0-9]{10,25})(?:_.+)?\.mp4", re.IGNORECASE)
    guid_pattern = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE)
    maximum_bytes = 250 * 1024 * 1024
    preview_samples = (0.16, 0.47, 0.78)
    preview_frame_bytes = 48 * 48 * 3
    interaction_grace_ms = 5000
    download_interval_seconds = 10
    final_check_delay_seconds = 30

    def __init__(self, browser, out_dir: Path, timeout: float = 40):
        self.inbox = out_dir / "plugin-downloads"
        self.verified = out_dir / "plugin-videos"
        self.timeout = timeout
        self.observed_guids = set()
        self.capture = None
        self.requires_preview = False
        self.on_verified = None
        for directory in (self.inbox, self.verified):
            directory.mkdir(exist_ok=True)
            if directory.is_symlink() or directory.resolve().parent != out_dir.resolve():
                raise RuntimeError("插件下载目录必须位于本次采集目录内")
        self.session = browser.new_browser_cdp_session()
        self.session.on("Browser.downloadWillBegin", self.on_download_start)
        self.session.on("Browser.downloadProgress", self.on_download_progress)
        try:
            self.session.send("Browser.setDownloadBehavior", {
                "behavior": "allowAndName", "eventsEnabled": True,
                "downloadPath": str(self.inbox.resolve())})
        except Exception:
            self.session.detach()
            raise

    def close(self):
        try:
            self.session.send("Browser.setDownloadBehavior", {"behavior": "default"})
        finally:
            self.session.remove_listener("Browser.downloadWillBegin", self.on_download_start)
            self.session.remove_listener("Browser.downloadProgress", self.on_download_progress)
            self.session.detach()

    def on_download_start(self, event):
        guid = event.get("guid", "")
        if self.guid_pattern.fullmatch(guid):
            self.observed_guids.add(guid.casefold())
            if self.capture is not None:
                self.capture[0](event)

    def on_download_progress(self, event):
        if self.capture is not None:
            self.capture[1](event)

    @staticmethod
    def wait_with_risk_checks(page, seconds):
        check_risk(page)
        for _ in range(seconds):
            page.wait_for_timeout(1000)
            check_risk(page)

    def verified_file_exists(self, path):
        try:
            return not path.is_symlink() and path.is_file() and 0 < path.stat().st_size <= self.maximum_bytes
        except FileNotFoundError:
            return False

    def check_product_downloads(self, page, product, collected, completed):
        ids = list(dict.fromkeys(str(video["content_id"]) for video in collected))
        if not ids:
            return
        def is_missing(video_id):
            return not re.fullmatch(r"[0-9]{10,25}", video_id) or not self.verified_file_exists(
                self.verified / f"{video_id}.mp4")

        missing = [video_id for video_id in ids if is_missing(video_id)]
        if completed and missing:
            self.wait_with_risk_checks(page, self.final_check_delay_seconds)
            missing = [video_id for video_id in missing if is_missing(video_id)]
        log(f"      [插件盘点] 商品 {product['product_id']}：已核对 MP4 {len(ids) - len(missing)}/{len(ids)}，"
            f"缺失视频 ID：{', '.join(missing) if missing else '无'}")

    def download_page(self, page, items, wanted_ids, product):
        product_id = str(product.get("product_id") or "")
        promotion_id = str(product.get("promotion_id") or "")
        if not re.fullmatch(r"[0-9]{1,25}", product_id) or not re.fullmatch(r"[0-9]{1,25}", promotion_id):
            log("      [插件下载] 商品身份不完整，本页只采集元数据")
            return
        expected = urlparse(DETAIL_URL.format(pid=promotion_id))
        actual = urlparse(page.url)
        if (actual.scheme, actual.netloc, actual.path, parse_qs(actual.query).get("id")) != (
                expected.scheme, expected.netloc, expected.path, [promotion_id]):
            log(f"      [插件下载] {product_id} 商品页面与采集记录不一致，本页只采集元数据")
            return
        titles = [str(item.get("content_title") or "").strip() for item in items]
        # Prefer the exact MP4 URL in the page's own video-list response. This does
        # not click the extension or depend on a rendered video card.
        for item in items:
            video_id = str(item.get("content_id") or "")
            if video_id not in wanted_ids or not re.fullmatch(r"[0-9]{10,25}", video_id):
                continue
            target = self.verified / f"{video_id}.mp4"
            if self.verified_file_exists(target):
                continue
            source = (item.get("media_info") or {}).get("video_url")
            if not source:
                continue
            try:
                self.native_download_url(page, source, video_id, target)
            except (OSError, ValueError, PWTimeoutError) as exc:
                log(f"      [媒体直下] {product_id}/{video_id} 未完成：{exc}")
                continue
            log(f"      [媒体直下] {product_id}/{video_id} 已校验 MP4 文件")
            if self.on_verified is not None:
                self.on_verified(product_id, video_id)
        candidates = []
        check_risk(page)
        for item, title in zip(items, titles):
            video_id = str(item.get("content_id") or "")
            if video_id not in wanted_ids or not re.fullmatch(r"[0-9]{10,25}", video_id):
                continue
            target = self.verified / f"{video_id}.mp4"
            if self.verified_file_exists(target):
                continue
            evidence = None
            if title and titles.count(title) > 1:
                keys = ("content_title", "author_name", "publish_time", "format_sales", "format_sales_amount")
                signature = tuple(item.get(key) for key in keys)
                if any(not value for value in signature) or sum(
                        tuple(entry.get(key) for key in keys) == signature for entry in items) != 1:
                    log(f"      [插件下载] {product_id}/{video_id} 重复标题缺少唯一证据，未点击")
                    continue
                evidence = item
            try:
                card = self.card_for_video(page, video_id, title, evidence)
                box = card.bounding_box(timeout=1000) if card.count() == 1 else None
                if box is None:
                    raise ValueError(self.card_match_diagnostic(page, card, video_id, title))
            except (ValueError, PWTimeoutError) as exc:
                log(f"      [插件下载] {product_id}/{video_id} 无法识别卡片，未点击：{exc}")
                continue
            candidates.append((box, video_id, title, evidence))

        for _, video_id, title, evidence in self.in_visual_order(candidates):
            check_risk(page)
            target = self.verified / f"{video_id}.mp4"
            try:
                if evidence is not None:
                    self.download(page, video_id, title, target, evidence=evidence)
                else:
                    self.download(page, video_id, title, target)
            except (OSError, ValueError, PWTimeoutError) as exc:
                check_risk(page)
                log(f"      [插件下载] {product_id}/{video_id} 未取得可归档文件：{exc}")
                continue
            else:
                log(f"      [插件下载] {product_id}/{video_id} 已按卡片和下载事件核对")
                if self.on_verified is not None:
                    self.on_verified(product_id, video_id)
            self.wait_with_risk_checks(page, self.download_interval_seconds)

    @staticmethod
    def in_visual_order(candidates):
        rows = []
        for entry in sorted(candidates, key=lambda entry: entry[0]["y"]):
            box = entry[0]
            if not rows or box["y"] - rows[-1][0][0]["y"] > max(6, min(box["height"], rows[-1][0][0]["height"]) / 3):
                rows.append([])
            rows[-1].append(entry)
        return [entry for row in rows for entry in sorted(row, key=lambda entry: entry[0]["x"])]

    def card_for_video(self, page, video_id, title, evidence=None):
        panel = page.locator(self.panel_selector)
        cards = panel.locator('div[class*="contentCard"]')
        identity = f'[data-video-id="{video_id}"], [data-content-id="{video_id}"]'
        card = cards.and_(page.locator(identity)).or_(cards.filter(has=page.locator(identity)))
        if card.count() == 0 and title:
            exact_title = page.get_by_title(title, exact=True).or_(page.get_by_text(title, exact=True))
            card = cards.filter(has=exact_title)
            if evidence is not None:
                date = datetime.fromtimestamp(int(evidence["publish_time"])).strftime("%m/%d")
                for value in (evidence["author_name"], date, evidence["format_sales"], evidence["format_sales_amount"]):
                    card = card.filter(has=page.get_by_text(str(value), exact=True))
        return card

    def card_match_diagnostic(self, page, card, video_id, title):
        panel = page.locator(self.panel_selector)
        cards = panel.locator(self.card_selector)
        identity = f'[data-video-id="{video_id}"], [data-content-id="{video_id}"]'
        if os.environ.get("BUYIN_PLUGIN_DIAGNOSTICS") == "1":
            evidence = panel.evaluate_all("""panels => panels.slice(0, 2).map(panel => ({
                    text: (panel.innerText || '').slice(0, 12000),
                    nodes: Array.from(panel.querySelectorAll('div,p,a,video,img,button'))
                        .slice(0, 250).map(el => ({tag: el.tagName, cls: el.className,
                            title: el.getAttribute('title'),
                            text: (el.innerText || '').slice(0, 350),
                            videoId: el.getAttribute('data-video-id'),
                            contentId: el.getAttribute('data-content-id')}))
                }))""")
            save_json(self.inbox.parent / f"card-diagnostic-{video_id}.json",
                      {"videoId": video_id, "title": title, "panels": evidence})
        title_count = (page.get_by_title(title, exact=True).count() + page.get_by_text(title, exact=True).count()) if title else 0
        return (f"无法唯一匹配视频卡片（panel={panel.count()}, visibleCards={cards.count()}, "
                f"idMatches={page.locator(identity).count()}, titleMatches={title_count}, cardMatches={card.count()}）")

    def download(self, page, video_id, title, target, evidence=None):
        card = self.card_for_video(page, video_id, title, evidence)
        if card.count() != 1:
            raise ValueError(self.card_match_diagnostic(page, card, video_id, title))
        card.evaluate("""el => {
            const r = el.getBoundingClientRect();
            // Leave cards already in view alone except when a sticky header covers their controls.
            const topNode = document.elementFromPoint(r.left + r.width / 2, r.top + 8);
            if (r.top < 0 || r.bottom > innerHeight || r.left < 0 || r.right > innerWidth ||
                (topNode && !el.contains(topNode))) {
                el.scrollIntoView({block: 'nearest', inline: 'nearest', behavior: 'instant'});
                const top = el.getBoundingClientRect().top;
                const node = document.elementFromPoint(el.getBoundingClientRect().left + r.width / 2, top + 8);
                if (node && !el.contains(node) && top < 96) {
                    el.scrollIntoView({block: 'center', inline: 'nearest', behavior: 'instant'});
                }
            }
        }""", timeout=2500 + self.interaction_grace_ms)
        button, preview = self.wait_for_download_button(page, card, video_id, title, evidence)
        try:
            self.capture_download(page, video_id, target,
                                  lambda: self.activate_button(page, button, card if preview is None else None),
                                  lambda path: self.match_card_preview(page, card, path, preview))
        finally:
            button.dispose()
            if preview is not None:
                preview.dispose()

    def require_plugin_account(self, page):
        probe = page.evaluate("""() => {
            const root = document.querySelector('#DTS_ENTRY__dy_detail');
            const modal = root?.querySelector('.user-login-modal');
            if (!modal || getComputedStyle(modal).display === 'none') return null;
            return (modal.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 400);
        }""")
        if probe:
            raise RuntimeError('店透视插件未登录：请先打开“登录店透视”，完成账号登录后继续采集')

    def native_download(self, page, card, video_id, target):
        """Fallback when the extension button produces no download event."""
        target = Path(target)
        if self.verified_file_exists(target):
            return
        if not hasattr(card, 'evaluate'):
            raise ValueError('卡片不支持原生下载核对')
        source = card.evaluate("""el => {
            const video = el.querySelector('video');
            return video ? (video.currentSrc || video.src || '') : '';
        }""", timeout=2500)
        self.save_native_video(page, source, target, card_source=True)

    def native_download_url(self, page, source, video_id, target):
        """Download the exact MP4 URL returned in media_info, without relying on the card button."""
        target = Path(target)
        if self.verified_file_exists(target):
            return
        self.save_native_video(page, source, target)

    def save_native_video(self, page, source, target, *, card_source=False):
        if not isinstance(source, str) or not source:
            raise ValueError("MEDIA_HOST_REJECTED")
        downloader = media_downloader()
        agent = page.evaluate('() => navigator.userAgent')
        with tempfile.TemporaryDirectory(prefix=".buyin-media-", dir=target.parent) as directory:
            temporary = Path(directory) / "video.mp4.part"
            try:
                downloader.download_buyin_media(source, temporary, agent, card_source=card_source,
                                                max_bytes=self.maximum_bytes)
            except downloader.DownloadError as error:
                raise ValueError(str(error)) from None
            try:
                probe = json.loads(self.media_command("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe",
                    "-show_entries", "format=format_name", "-of", "json", str(temporary)]))
                formats = probe["format"]["format_name"].split(",")
            except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError):
                raise ValueError("MEDIA_INVALID_MP4") from None
            if "mp4" not in formats:
                raise ValueError("MEDIA_INVALID_MP4")
            temporary.replace(target)

    def wait_for_download_button(self, page, card, video_id, title, evidence):
        video = card.locator("video:visible")
        origin = page.url
        hover_target = video if video.count() == 1 else card
        try:
            self.require_plugin_account(page)
            hover_target.hover(timeout=2500 + self.interaction_grace_ms)
        except PWTimeoutError:
            # The player controls can sit above the video and intercept pointer
            # hit-testing. Hover the card header so the site's card-level
            # preview trigger still receives the mouse state.
            card.hover(position={"x": 16, "y": 16},
                       timeout=2500 + self.interaction_grace_ms)
            hover_target = card
        anchor = hover_target.evaluate("""el => {
            const {x, y, width, height} = el.getBoundingClientRect();
            return {x, y, width, height, src: el.currentSrc || el.src || ''};
        }""", timeout=2500)
        icon = "[title='下载视频'], [aria-label='下载视频']"
        buttons = page.get_by_role("button", name="下载视频", exact=True).or_(page.locator(
            f"button.dts-video-card-download, button:is({icon}), button:has({icon})"))
        labels = [title] if title else []
        if evidence:
            date = datetime.fromtimestamp(int(evidence["publish_time"])).strftime("%m/%d")
            labels.extend(str(value) for value in (evidence["author_name"], date,
                                                   evidence["format_sales"], evidence["format_sales_amount"]))
        deadline = time.monotonic() + self.interaction_grace_ms / 1000
        while time.monotonic() < deadline:
            check_risk(page)
            if page.url != origin or card.count() != 1:
                raise ValueError("悬浮后商品页面或目标视频卡片已变化，未点击")
            candidates = buttons.element_handles()
            matches = []
            selected = None
            try:
                for button in candidates:
                    if not button.is_visible() or not button.evaluate("""el => {
                        for (let node = el; node; node = node.parentElement) {
                            if (getComputedStyle(node).opacity === '0') return false;
                        }
                        return el.isConnected;
                    }"""):
                        continue
                    if card.evaluate("(el, button) => el.contains(button)", button, timeout=2500):
                        matches.append((button, None))
                    else:
                        player = self.match_hover_preview(button, anchor, video_id, labels)
                        if player is not None:
                            matches.append((button, player))
                if len(matches) > 1:
                    raise ValueError("悬浮后有多个下载按钮匹配同一视频，未点击")
                if matches:
                    selected = matches[0]
                    return selected
            finally:
                for button in candidates:
                    if selected is None or button is not selected[0]:
                        button.dispose()
                for button, player in matches:
                    if player is not None and (selected is None or button is not selected[0]):
                        player.dispose()
            page.wait_for_timeout(150)
        raise ValueError("悬浮后未找到属于目标视频的唯一下载按钮，未点击")

    @staticmethod
    def match_hover_preview(button, anchor, video_id, labels):
        # Portal buttons must prove ownership independently of the original card.
        result = button.evaluate_handle("""(button, {anchor, videoId, labels}) => {
            if (!button.isConnected) return null;
            const r = button.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            const identity = '[data-video-id], [data-content-id]';
            for (let scope = button.parentElement; scope && scope !== document.body; scope = scope.parentElement) {
                const players = Array.from(scope.querySelectorAll('video')).filter(video => {
                    const box = video.getBoundingClientRect();
                    return box.width > 0 && box.height > 0 && getComputedStyle(video).visibility === 'visible';
                });
                if (!players.length) continue;
                if (players.length !== 1) return null;
                const player = players[0], box = player.getBoundingClientRect();
                if (x < box.left + box.width / 2 || x > box.right + 12 ||
                    y < box.top - 12 || y > box.top + Math.min(64, box.height / 3)) return null;
                if (box.right <= anchor.x || box.bottom <= anchor.y ||
                    box.left >= anchor.x + anchor.width || box.top >= anchor.y + anchor.height) return null;
                const ids = [scope, ...scope.querySelectorAll(identity)].flatMap(node =>
                    ['data-video-id', 'data-content-id'].map(attr => node.getAttribute(attr)).filter(Boolean));
                if (ids.length) return ids.every(id => id === videoId) ? player : null;
                if (anchor.src && (player.currentSrc || player.src) === anchor.src) return player;
                if (labels.length && labels.every(label => Array.from(scope.querySelectorAll('*')).some(node =>
                    node.getAttribute('title') === label || (!node.children.length && node.textContent.trim() === label)))) {
                    return player;
                }
            }
            return null;
        }""", {"anchor": anchor, "videoId": video_id, "labels": labels})
        player = result.as_element()
        if player is None:
            result.dispose()
        return player

    def activate_button(self, page, button, inline_card=None):
        check_risk(page)
        try:
            button.click(trial=True, timeout=1200 + self.interaction_grace_ms)
        except PWTimeoutError:
            # A player's hover controls can cover the extension arrow. Activate
            # the same visible native button by keyboard rather than force-clicking.
            if inline_card is not None:
                inline_card.hover(timeout=2500 + self.interaction_grace_ms)
            if not button.is_visible() or not button.is_enabled():
                raise ValueError("下载按钮被遮挡且无法确认，未点击")
            button.focus()
            check_risk(page)
            if not button.evaluate("element => element.isConnected && element.ownerDocument.activeElement === element"):
                raise ValueError("下载按钮未取得键盘焦点，未点击")
            page.keyboard.press("Enter")
        else:
            check_risk(page)
            button.click(timeout=2500 + self.interaction_grace_ms)

    @staticmethod
    def media_command(tool, args, data=None):
        return subprocess.run([os.environ.get(tool.upper() + "_PATH", "").strip() or tool, *args],
                              input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                              check=True, timeout=8).stdout

    @staticmethod
    def frame_difference(first, second):
        if len(first) != 48 * 48 * 3 or len(first) != len(second):
            raise ValueError("视频画面采样不完整")
        differences = [abs(a - b) for a, b in zip(first, second)]
        return sum(differences) / len(differences), sum(d > 32 for d in differences) / len(differences)

    def match_card_preview(self, page, card, path, popup_player=None):
        probe = json.loads(self.media_command("ffprobe", ["-v", "error", "-protocol_whitelist", "file,pipe",
            "-show_entries", "format=format_name,duration", "-of", "json", str(path)]))["format"]
        duration = float(probe["duration"])
        if "mp4" not in probe["format_name"].split(",") or not math.isfinite(duration) or duration < 2:
            return False
        check_risk(page)
        player = popup_player or card.locator("video:visible")
        if popup_player is None:
            try:
                player.wait_for(state="visible", timeout=2000)
            except PWTimeoutError:
                return False
        elif not player.is_visible():
            return False
        canvas_id = "buyin-preview-check-" + path.name
        state = player.evaluate("""async v => {
            if (v.readyState < 1 && !v.error) {
                await new Promise(resolve => {
                    const done = () => {
                        clearTimeout(timer);
                        v.removeEventListener('loadedmetadata', done);
                        v.removeEventListener('error', done);
                        resolve();
                    };
                    const timer = setTimeout(done, 3000);
                    v.addEventListener('loadedmetadata', done);
                    v.addEventListener('error', done);
                });
            }
            return {src: v.currentSrc, time: v.currentTime, paused: v.paused, duration: v.duration};
        }""")
        # The ranking payload can report a different duration from the actual player.
        preview_duration = state.get("duration")
        if not state.get("src") or not isinstance(preview_duration, (int, float)) or \
                not math.isfinite(preview_duration) or abs(preview_duration - duration) > 0.3:
            return False
        options = ["-vf", "scale=48:48:flags=area,format=rgb24", "-an", "-c:v", "rawvideo",
                   "-threads", "1", "-f", "rawvideo", "pipe:1"]
        originals = []
        try:
            for fraction in self.preview_samples:
                check_risk(page)
                position = round(duration * fraction, 3)
                # Screenshot the visible canvas; do not read cross-origin canvas data from JavaScript.
                player.evaluate("""async (v, {id, src, position}) => {
                    const checkSource = () => {
                        if (!v.isConnected || v.currentSrc !== src || v.error) throw new Error('Preview changed');
                    };
                    const atTarget = () => !v.seeking && v.readyState >= 2 &&
                        Math.abs(v.currentTime - position) <= 0.01 && v.videoWidth && v.videoHeight;
                    checkSource();
                    v.pause();
                    if (!atTarget()) {
                        v.currentTime = position;
                        const deadline = performance.now() + 6000;
                        while (!atTarget() && performance.now() < deadline) {
                            await new Promise(resolve => setTimeout(resolve, 50));
                            checkSource();
                        }
                    }
                    if (!atTarget() || !v.paused) throw new Error('Preview seek timed out');
                    let canvas = document.getElementById(id);
                    if (!canvas) {
                        canvas = document.createElement('canvas'); canvas.id = id;
                        canvas.style.cssText = 'position:fixed;top:2px;left:2px;width:144px;height:144px;' +
                            'z-index:2147483647;pointer-events:none;background:#000';
                        document.body.append(canvas);
                    }
                    canvas.width = canvas.height = 144;
                    canvas.getContext('2d').drawImage(v, 0, 0, 144, 144);
                }""", {"id": canvas_id, "src": state["src"], "position": position})
                check_risk(page)
                screenshot = page.locator("#" + canvas_id).screenshot(timeout=2000, scale="css")
                visible = self.media_command("ffmpeg", ["-v", "error", "-f", "image2pipe", "-i", "pipe:0",
                    "-frames:v", "1", *options], screenshot)
                # Chrome may display the frame just before a seek time; FFmpeg -ss starts after it.
                offline = self.media_command("ffmpeg", ["-v", "error", "-protocol_whitelist", "file,pipe",
                    "-ss", f"{position - 0.1:.3f}", "-i", str(path), "-t", "0.2", "-fps_mode", "passthrough",
                    "-frames:v", "30", "-map", "0:v:0", *options])
                size = self.preview_frame_bytes
                if not offline or len(offline) % size:
                    return False
                matches = (self.frame_difference(visible, offline[i:i + size]) for i in range(0, len(offline), size))
                if not any(mean <= 9 and outliers <= 0.09 for mean, outliers in matches):
                    return False
                originals.append(visible)
            # Static or near-identical frames cannot establish the identity of a background file.
            return all(self.frame_difference(a, b)[0] >= 5 for i, a in enumerate(originals) for b in originals[:i])
        finally:
            if not page.is_closed():
                try:
                    page.locator("#" + canvas_id).evaluate_all("nodes => nodes.forEach(node => node.remove())")
                    if (popup_player is not None and player.is_visible()) or (popup_player is None and player.count() == 1):
                        player.evaluate("""(v, before) => {
                            if (v.currentSrc !== before.src) return;
                            v.currentTime = before.time;
                            if (!before.paused) v.play().catch(() => {});
                        }""", state)
                except PWError:
                    pass

    def capture_download(self, page, video_id, target, activate, verify_background=None):
        page_session = page.context.new_cdp_session(page)
        try:
            frame_id = page_session.send("Page.getFrameTree")["frameTree"]["frame"]["id"]
        finally:
            page_session.detach()
        origin_page = page.url
        started, progress, other_downloads = {}, {}, set()
        existing_files = self.observed_guids | {path.name.casefold() for path in self.inbox.iterdir()}

        def new_files():
            return [path for path in self.inbox.iterdir() if self.guid_pattern.fullmatch(path.name)
                    and path.name.casefold() not in existing_files]

        def on_start(event):
            guid = event.get("guid", "")
            if guid.casefold() in existing_files:
                return
            filename_id = self.filename_pattern.fullmatch(event.get("suggestedFilename", ""))
            if filename_id is not None and filename_id.group(1) == video_id:
                started[guid] = event.get("suggestedFilename", "")
            elif event.get("frameId") == frame_id:
                started[guid] = event.get("suggestedFilename", "")
            else:
                other_downloads.add(guid)

        def on_progress(event):
            guid = event.get("guid")
            if guid in started:
                progress[guid] = event

        def verify_file(path):
            try:
                return verify_background(path)
            except (subprocess.SubprocessError, PWError, KeyError, TypeError, ValueError, OSError) as exc:
                raise ValueError("下载无法和当前卡片的预览核对，文件待核对") from exc

        self.capture = (on_start, on_progress)
        archived = False
        try:
            activate()
            deadline = time.monotonic() + self.timeout
            last_completed = None
            candidate_seen = None
            while time.monotonic() < deadline:
                check_risk(page)
                if page.url != origin_page or len(started) > 1:
                    raise ValueError("页面已切换或同一次点击触发多个下载，未归档")
                files = new_files()
                if len(files) > 1 or (files and started and files[0].name not in started):
                    raise ValueError("同一次点击观察到多个下载，未归档")
                if started:
                    guid, name = next(iter(started.items()))
                    matched_id = self.filename_pattern.fullmatch(name)
                    if matched_id is not None and matched_id.group(1) != video_id:
                        raise ValueError("下载文件名包含其他视频 ID，未归档")
                    if matched_id is None and name.casefold() != "download.mp4":
                        raise ValueError("下载不是可识别的视频 MP4，未归档")
                    event = progress.get(guid, {})
                    received = event.get("receivedBytes", 0)
                    if event.get("state") == "canceled" or received > self.maximum_bytes:
                        raise ValueError("视频下载取消或超过 250MB，未归档")
                    if event.get("state") == "completed":
                        if last_completed is None:
                            last_completed = time.monotonic()
                        path = self.inbox / guid
                        if time.monotonic() - last_completed >= 0.3 and path in files and path.is_file() and not path.is_symlink():
                            if not 0 < path.stat().st_size == received <= self.maximum_bytes:
                                raise ValueError("下载文件大小与浏览器记录不一致，未归档")
                            if matched_id is None and self.requires_preview:
                                if verify_background is None or not verify_file(path):
                                    raise ValueError("下载文件名无视频 ID，且无法确认与当前卡片一致，未归档")
                                check_risk(page)
                                if page.url != origin_page or new_files() != [path] or len(started) != 1:
                                    raise ValueError("核对时页面或候选下载已变化，未归档")
                            path.replace(target)
                            archived = True
                            return
                elif verify_background is not None and files and not other_downloads:
                    path = files[0]
                    if path.is_symlink() or not path.is_file():
                        raise ValueError("后台下载不是普通文件，未归档")
                    stat = path.stat()
                    if not 0 < stat.st_size <= self.maximum_bytes:
                        raise ValueError("后台下载文件大小无效，未归档")
                    signature = (path, stat.st_size, stat.st_mtime_ns)
                    if candidate_seen is None or candidate_seen[0] != signature:
                        candidate_seen = (signature, time.monotonic())
                    elif time.monotonic() - candidate_seen[1] >= 0.75:
                        matched = verify_file(path)
                        check_risk(page)
                        current = path.stat()
                        if not matched or page.url != origin_page or new_files() != [path] or started or other_downloads or \
                                path.is_symlink() or (current.st_size, current.st_mtime_ns) != signature[1:]:
                            raise ValueError("后台下载与当前卡片的归属证据不足，文件待核对")
                        path.replace(target)
                        archived = True
                        log(f"      [插件下载] {video_id} 已用卡片预览的多个画面确认后台下载归属")
                        return
                page.wait_for_timeout(100)
            raise ValueError("未收到此视频卡片对应的完整 Chrome 下载事件，未归档")
        finally:
            self.capture = None
            if not archived:
                self.requires_preview = True


DEFAULT_VIDEO_PAGE_SIZE = 20


def last_page_is_short(pages: Dict[int, Dict[str, Any]]) -> bool:
    """接口单页返回条数少于请求条数，说明当前筛选已经没有下一页。

    平台通常会回传 count 请求条数；缺失时仅在总数也未知的情况按页面默认
    20 条兜底，避免拿不可靠的推断覆盖接口给出的总数。
    """
    if not pages:
        return False
    entry = pages[max(pages)]
    size, page_size = entry.get("size"), entry.get("page_size")
    try:
        page_size = int(page_size or 0)
    except (TypeError, ValueError):
        page_size = 0
    if page_size <= 0 and entry.get("total") is None and len(pages) == 1:
        page_size = DEFAULT_VIDEO_PAGE_SIZE
    return page_size > 0 and isinstance(size, int) and size < page_size


def collect_video_pages(page, payloads: List[Dict[str, Any]],
                        pages: Dict[int, Dict[str, Any]], args, product=None) -> Dict[str, Any]:
    exhausted = False
    reason = ""
    ended = False
    downloads = getattr(args, "plugin_downloads", None)
    repair_ids = getattr(args, "repair_video_ids", None)
    while True:
        collected = merge_videos(payloads)
        count = len(collected)
        totals = [p["total"] for p in pages.values() if p["total"] is not None]
        total = max(totals) if totals else None
        contiguous = bool(pages) and sorted(pages) == list(range(1, max(pages) + 1))
        short_last = contiguous and last_page_is_short(pages)
        if downloads is not None and contiguous and product is not None:
            current = merge_videos([pages[max(pages)]["payload"]])
            wanted_ids = repair_ids if repair_ids is not None else {str(v["content_id"]) for v in collected[:args.videos]}
            downloads.download_page(page, current, wanted_ids, product)
            if repair_ids is not None and all(downloads.verified_file_exists(downloads.verified / f"{vid}.mp4")
                                              for vid in repair_ids):
                break
        if (repair_ids is None or not getattr(args, "repair_all_pages", True)) and count >= args.videos:
            exhausted = contiguous and (short_last or (total is not None and count == total))
            break
        if not contiguous:
            reason = "未收到有效的视频首页响应"
            break
        if total == count == 0:
            exhausted = True
            ended = True
            break

        # 接口计数达到当前条数时，可用的下一页仍优先于计数。
        button = video_next_button(page)
        for _ in range(args.video_scroll):
            if button is not None:
                break
            page.evaluate("() => window.scrollBy(0, Math.max(200, innerHeight * 0.7))")
            page.wait_for_timeout(500)
            check_risk(page)
            button = video_next_button(page)
        if button is None:
            exhausted = short_last or (total is not None and count >= total)
            reason = "" if exhausted else "未找到唯一的视频下一页按钮"
            ended = True
            break
        disabled = (button.get_attribute("aria-disabled") == "true"
                    or "pagination-disabled" in (button.get_attribute("class") or "")
                    or button.locator("button:disabled").count() > 0)
        if disabled:
            exhausted = short_last or total is None or count >= total
            reason = "" if exhausted else f"分页已结束，但只取得 {count}/{total} 条视频"
            ended = True
            break

        expected = max(pages) + 1
        before = count
        try:
            button.scroll_into_view_if_needed(timeout=10000)
            human_delay(1.5, 0.4)
            button.click(timeout=10000)
            deadline = time.monotonic() + args.video_page_timeout
            while expected not in pages and time.monotonic() < deadline:
                page.wait_for_timeout(400)
                check_risk(page)
        except PWTimeoutError:
            reason = f"第 {expected} 页点击超时"
            break
        if expected not in pages:
            reason = f"第 {expected} 页未收到有效响应"
            break
        count = len(merge_videos(payloads))
        log(f"      [视频] 第 {expected} 页，去重后 {count} 条，目标 {args.videos} 条")
        if count <= before:
            exhausted = short_last
            reason = "" if exhausted else f"第 {expected} 页没有新增视频，停止以避免重复翻页"
            ended = True
            break

    collected = merge_videos(payloads)
    # 平台回传的总数与最后一页实际条数冲突时，以实际可采条数为准，
    # 否则“不足目标”会被误判成“还有没采到的视频”。
    if ended and short_last and isinstance(total, int) and total > len(collected):
        reason = reason or f"平台计数 {total} 与实际可采 {len(collected)} 条不一致，按实际条数记录"
        total = len(collected)
    if downloads is not None and product is not None:
        downloads.check_product_downloads(page, product, collected[:args.videos],
                                          completed=exhausted or len(collected) >= args.videos)
    return {"requested_videos": args.videos, "total_videos": total,
            "source_exhausted": exhausted, "pages": sorted(pages),
            "collected_videos": len(collected), "incomplete_reason": reason,
            "query": query_signature(args)}


def fetch_product(context, product: Dict[str, Any], args, page=None) -> Dict[str, Any]:
    core: List[Dict[str, Any]] = []
    videos: List[Dict[str, Any]] = []
    video_pages: Dict[int, Dict[str, Any]] = {}
    api_errors: List[str] = []
    header: Dict[str, Any] = {}
    active_query: Dict[str, Any] = {"value": None}
    owns_page = page is None
    if owns_page:
        page = context.new_page()

    def diagnostic_stage(stage):
        if os.environ.get("BUYIN_PLUGIN_DIAGNOSTICS") == "1":
            log(f"      [详情阶段] {product['product_id']} {stage}")

    def on_response(resp):
        if DETAIL_API not in resp.url:
            return
        if not owns_page:
            try:
                body = resp.request.post_data_json or {}
            except (ValueError, PWError):
                return
            if not isinstance(body, dict) or str(body.get("biz_id")) != str(product["promotion_id"]):
                return
        try:
            data = resp.json()
        except Exception:
            return
        if not isinstance(data, dict):
            return
        top_code = data.get("code", data.get("st", 0))
        top_message = str(data.get("msg") or data.get("message") or top_code or "")
        if str(top_code) == "10001010A" or any(marker in top_message for marker in RISK_MARKERS):
            api_errors.append(top_message or str(top_code))
            return
        if data.get("st", 0) not in (0, "0") or data.get("code", 0) not in (0, "0"):
            api_errors.append(top_message or str(data.get("st")))
            return
        model = pick(data, "data", "model") or {}
        if "sale_content_data" not in model:
            core.append(data)
            return
        params = video_request_params(resp, product["promotion_id"])
        content = model["sale_content_data"]
        if params is None or not isinstance(content, dict):
            return
        if active_query["value"] is not None and not matches_video_query(params, active_query["value"]):
            return
        if content.get("code", 0) not in (0, "0"):
            api_errors.append(str(content.get("msg") or content.get("code")))
            return
        if not isinstance(content.get("content_list"), list):
            return
        try:
            page_no = int(params["page_no"])
            total = int(content["count"]) if content.get("count") is not None else None
        except (KeyError, TypeError, ValueError):
            return
        if page_no < 1 or (total is not None and total < 0):
            return
        try:
            page_size = int(params.get("count"))
        except (TypeError, ValueError):
            page_size = 0
        videos.append(data)
        video_pages[page_no] = {"total": total, "payload": data, "params": dict(params),
                                "size": len(content.get("content_list") or []), "page_size": page_size}

    page.on("response", on_response)
    try:
        diagnostic_stage("开始导航")
        page.goto(DETAIL_URL.format(pid=product["promotion_id"]),
                  wait_until="domcontentloaded", timeout=60000)
        if isinstance(page.url, str):
            detail_host = urlparse(page.url).hostname or ""
            if detail_host == "douyinec.com" or detail_host.endswith(".douyinec.com") or is_buyin_login_page(page):
                raise RuntimeError("Buyin login required")
        diagnostic_stage("DOM 已加载")
        try:
            page.wait_for_load_state("networkidle", timeout=30000)
        except PWTimeoutError:
            pass
        page.wait_for_timeout(2000)
        diagnostic_stage("开始检查页面与读取商品头部")
        check_risk(page)

        # 有些商品不在接口的 product_infos 里，价格/佣金率从页面头部兜底读
        header = read_detail_header(page)

        diagnostic_stage("开始切换带货内容")

        wait_for_text(page, "带货数据", timeout_s=25)
        if click_tab_with_retry(page, "带货内容"):
            human_delay(2.2, 0.9)
        check_risk(page)
        diagnostic_stage("开始切换视频")
        if click_tab_with_retry(page, "视频"):
            deadline = time.time() + 20
            while time.time() < deadline and not videos:
                page.wait_for_timeout(800)
        check_risk(page)

        wanted_query = detail_video_query(args)
        if not any(matches_video_query(entry.get("params"), wanted_query)
                   for entry in video_pages.values()):
            current = next(iter(video_pages.values()), {}).get("params") or {}
            log(f"      [视频参数] 目标 {wanted_query}；页面当前 "
                f"{ {key: current.get(key) for key in wanted_query} }，尝试切换")
            clicked = click_video_query_option(page, wanted_query, require_panel=not video_pages)
            if clicked:
                deadline = time.time() + min(10, max(4, int(getattr(args, "video_page_timeout", 10))))
                while time.time() < deadline:
                    if any(matches_video_query(entry.get("params"), wanted_query) for entry in video_pages.values()):
                        break
                    page.wait_for_timeout(400)
                    check_risk(page)
            if not clicked:
                log("      [视频参数] 详情页未找到时间/排序控件，沿用页面默认")
            kept = {number: entry for number, entry in video_pages.items()
                    if matches_video_query(entry.get("params"), wanted_query)}
            if kept:
                active_query["value"] = dict(wanted_query)
                videos[:] = [entry["payload"] for _, entry in sorted(kept.items())]
                video_pages.clear()
                video_pages.update(kept)
                log(f"      [视频参数] 已切换（点击 {clicked}）：{wanted_query}")
            elif video_pages:
                log(f"      [视频参数] 未能切换（点击 {clicked}），沿用页面默认")
            else:
                log(f"      [视频参数] 尚未收到视频列表响应（点击 {clicked}），先按页面默认口径继续")

        diagnostic_stage(f"开始处理视频，共 {len(videos)} 个响应")

        collection = collect_video_pages(page, videos, video_pages, args, product)
        observed_params = next(iter(video_pages.values()), {}).get("params") or {}
        collection["video_query"] = active_query["value"] or {
            key: str(observed_params.get(key) or "") for key in ("time_range", "sort_field")}
        collection["video_query_aligned"] = matches_video_query(observed_params, wanted_query)
        snapshot = getattr(args, "video_page_snapshot", None)
        if snapshot is not None and video_pages:
            snapshot.update(product=product, pages={n: merge_videos([entry["payload"]])
                                                     for n, entry in video_pages.items()},
                            current=max(video_pages), url=page.url,
                            document=page.evaluate("() => performance.timeOrigin"))
        if not videos and os.environ.get("BUYIN_PLUGIN_DIAGNOSTICS") == "1":
            evidence = page.evaluate("""() => ({
                tabs: Array.from(document.querySelectorAll('[role=tab]')).map(el => ({
                    text: el.innerText, selected: el.getAttribute('aria-selected')})),
                headings: Array.from(document.querySelectorAll('h1,h2,h3')).map(el => el.innerText),
                notices: Array.from(document.querySelectorAll('[role=alert], .aurora-empty-description'))
                    .map(el => (el.innerText || '').slice(0, 300))
            })""")
            evidence["apiErrors"] = api_errors
            evidence["coreResponses"] = len(core)
            downloads = getattr(args, "plugin_downloads", None)
            if downloads is not None:
                save_json(downloads.inbox.parent / f"missing-video-{product['product_id']}.json", evidence)
            log(f"      [视频诊断] {json.dumps(evidence, ensure_ascii=False)}")
        if api_errors:
            collection["api_errors"] = api_errors
            for error in api_errors:
                if any(marker in error for marker in RISK_MARKERS):
                    raise RiskControl(error)
    finally:
        page.remove_listener("response", on_response)
        if owns_page:
            try:
                page.close()
            except Exception:
                pass

    info = merge_core(core, product)
    if info.get("price") is None and header.get("price") is not None:
        info["price"] = header["price"]
        info["price_source"] = "dom"
    if not info.get("cos_ratio") and header.get("cos_ratio"):
        info["cos_ratio"] = header["cos_ratio"]
        info["cos_ratio_source"] = "dom"
    # 缓存保留已请求到的整页，CSV 再按目标裁剪，调大目标时可直接复用。
    return {"info": info, "videos": merge_videos(videos), "collection": collection,
            "collected_at": datetime.now().astimezone().isoformat(timespec="seconds")}


def download_current_detail(page, args, snapshot, downloads, wanted):
    """Download committed IDs in page order, using only the live detail's pager."""
    if not snapshot or not wanted:
        return
    product = snapshot["product"]
    pages = snapshot["pages"]

    def page_ids(items):
        return [str(item["content_id"]) for item in items]

    def same_document():
        check_risk(page)
        return page.url == snapshot["url"] and page.evaluate("() => performance.timeOrigin") == snapshot["document"]

    actual_page = snapshot["current"]
    expected = None
    response_items = None

    def on_response(response):
        nonlocal response_items
        if expected is None or DETAIL_API not in response.url:
            return
        params = video_request_params(response, product["promotion_id"])
        if params is None or str(params.get("page_no")) != str(expected):
            return
        try:
            data = response.json()
        except (ValueError, PWError):
            return
        if not isinstance(data, dict) or any(data.get(key, 0) not in (0, "0") for key in ("st", "code")):
            return
        content = pick(data, "data", "model", "sale_content_data")
        if isinstance(content, dict) and content.get("code", 0) in (0, "0") and isinstance(content.get("content_list"), list):
            response_items = merge_videos([data])

    page.on("response", on_response)
    try:
        for target, items in sorted(pages.items()):
            ids = wanted.intersection(page_ids(items))
            wanted = wanted - ids
            if not ids:
                continue
            while actual_page != target:
                if not same_document():
                    raise ValueError("详情页已切换或刷新")
                step = 1 if target > actual_page else -1
                number = actual_page + step
                button = video_page_button(page, "next" if step == 1 else "prev")
                if button is None or (button.get_attribute("aria-disabled") == "true"
                                      or "pagination-disabled" in (button.get_attribute("class") or "")
                                      or button.locator("button:disabled").count() > 0):
                    raise ValueError(f"未找到可用的视频第 {number} 页控件")
                button.scroll_into_view_if_needed(timeout=10000)
                human_delay(1.5, 0.4)
                expected, response_items = number, None
                button.click(timeout=10000)
                deadline = time.monotonic() + args.video_page_timeout
                while response_items is None and time.monotonic() < deadline and same_document():
                    page.wait_for_timeout(200)
                if not same_document():
                    raise ValueError("翻页时详情页已切换或刷新")
                if response_items is None or page_ids(response_items) != page_ids(pages.get(number, [])):
                    raise ValueError(f"第 {number} 页未返回原先提交的视频清单")
                actual_page, expected = number, None
            if not same_document():
                raise ValueError("详情页已切换或刷新")
            if len(pages) > 1:
                # The response can arrive before the new cards render.
                deadline = time.monotonic() + args.video_page_timeout
                while not any(downloads.card_for_video(page, str(item["content_id"]),
                                                       str(item.get("content_title") or "").strip()).count() == 1
                              for item in items if str(item["content_id"]) in ids):
                    if time.monotonic() >= deadline:
                        raise ValueError(f"第 {target} 页已响应，但目标视频卡片未显示")
                    page.wait_for_timeout(200)
                if not same_document():
                    raise ValueError("等待视频卡片时详情页已切换或刷新")
            downloads.download_page(page, items, ids, product)
    except (ValueError, PWTimeoutError) as exc:
        log(f"      [插件翻页] {product['product_id']} 在原详情中停止下载：{exc}")
    finally:
        page.remove_listener("response", on_response)


def read_detail_header(page) -> Dict[str, Any]:
    """从商品详情页头部读「到手价 / 佣金率」，接口没给时兜底。"""
    try:
        return page.evaluate(
            r"""() => {
                const clean = (s) => (s || '').replace(/\s+/g, ' ').trim();
                const nodes = [...document.querySelectorAll('div,span')];
                const out = {};

                const label = nodes.find(el => el.children.length === 0
                                               && clean(el.textContent) === '到手价');
                if (label) {
                    let box = label;
                    for (let i = 0; i < 4 && box; i++) {
                        box = box.parentElement;
                        if (!box) break;
                        const m = clean(box.innerText).match(/¥\s*(\d+(?:\.\d+)?)/);
                        if (m) { out.price = parseFloat(m[1]); break; }
                    }
                }

                const cosLabel = nodes.find(el => el.children.length === 0
                                                  && clean(el.textContent).startsWith('佣金'));
                if (cosLabel) {
                    let box = cosLabel;
                    for (let i = 0; i < 4 && box; i++) {
                        box = box.parentElement;
                        if (!box) break;
                        const m = clean(box.innerText).match(/(\d+(?:\.\d+)?)\s*%/);
                        if (m) { out.cos_ratio = parseFloat(m[1]); break; }
                    }
                }
                return out;
            }"""
        ) or {}
    except Exception:
        return {}


def merge_core(payloads: List[Dict[str, Any]], product: Dict[str, Any]) -> Dict[str, Any]:
    result: Dict[str, Any] = {}
    want_pid = product.get("product_id")
    for payload in payloads:
        model = pick(payload, "data", "model") or {}

        base = pick(model, "product", "product_base") or {}
        if base.get("title"):
            result.setdefault("title", base["title"])
        if base.get("cover"):
            result.setdefault("cover", base["cover"])

        calc = pick(model, "promotion_data", "calculate_data") or {}
        if calc.get("sales") is not None:
            result["sales"] = calc.get("sales")
            result["sales_amount"] = cents(calc.get("sales_amount"))
            result["format_sales_amount"] = calc.get("format_sales_amount")
            result["conversion_text"] = calc.get("format_order_conversion_rate")
            result["conversion_rate"] = calc.get("order_conversion_rate")

        series = pick(model, "promotion_data", "calculate_data_list") or []
        if series:
            result["daily_series"] = series

        for info in pick(model, "shop_product_data", "product_infos") or []:
            if not isinstance(info, dict):
                continue
            if want_pid and str(info.get("product_id") or "") != str(want_pid):
                continue
            bm = info.get("base_model") or {}
            cos = pick(bm, "promotion_info", "cos_info", "cos") or {}
            price = pick(bm, "marketing_info", "price_desc", "price", "origin")
            if price is not None:
                result["price"] = cents(price)
            result["cos_fee"] = cents(pick(cos, "cos_fee", "origin"))
            result["cos_ratio"] = pick(cos, "cos_ratio", "origin")
            break
    return result


def merge_videos(payloads: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    seen: Set[str] = set()
    for payload in payloads:
        for item in pick(payload, "data", "model", "sale_content_data", "content_list") or []:
            cid = str(item.get("content_id") or "")
            if not cid or cid in seen:
                continue
            seen.add(cid)
            out.append(item)
    return out


def week_ratio(detail: Dict[str, Any], days: int = 7) -> Optional[float]:
    rows = []
    for row in detail.get("daily_series") or []:
        amount = row.get("sales_amount")
        if amount is None:
            continue
        rows.append((str(row.get("calculate_time") or ""), float(amount)))
    if not rows:
        return None
    rows.sort(key=lambda x: x[0])
    total = sum(v for _, v in rows)
    if total <= 0:
        return None
    return round(sum(v for _, v in rows[-days:]) / total, 4)


# ==========================================================================
# 组装行 + 评分
# ==========================================================================

def build_product_rows(products: List[Dict[str, Any]],
                       details: Dict[str, Dict[str, Any]],
                       display: bool) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for product in products:
        detail = (details.get(product["promotion_id"]) or {}).get("info") or {}
        sales_amount = detail.get("sales_amount")
        cos_ratio = detail.get("cos_ratio")
        gmv = None
        if sales_amount is not None and cos_ratio:
            try:
                gmv = round(sales_amount / (float(cos_ratio) / 100.0), 2)
            except (TypeError, ZeroDivisionError):
                gmv = None

        play = to_number(product.get("page_views"))
        likes = to_number(product.get("likes"))
        category_amount = to_number(product.get("gmv_range"))
        per_1000 = round(category_amount / play * 1000, 2) if (category_amount and play) else None

        row = {
            "商品主图": product["cover"] or detail.get("cover") or "",
            "商品标题": product["name"] or detail.get("title") or "",
            "商品ID": product["product_id"],
            "价格": detail.get("price"),
            "销量": detail.get("sales"),
            "总结算金额": detail.get("format_sales_amount") if display else sales_amount,
            "近月结算金额": detail.get("format_sales_amount") if display else sales_amount,
            "佣金率": f"{cos_ratio}%" if cos_ratio else "",
            "GMV(结算/佣金)": gmv,
            "转化率": detail.get("conversion_text") or "",
            "近周占比": week_ratio(detail),
            "总播放量": format_cn(play) if display else play,
            "类目结算金额": product.get("gmv_range") or "",
            "千次播放结算金额（类目结算金额/总播放量）": per_1000,
            "总点赞量": format_cn(likes) if display else likes,
            # 扩展列（写到单独文件）
            "行业类目": product["industry_name"],
            "一级类目ID": product.get("industry_id", ""),
            "二级类目": product.get("subcategory_name", ""),
            "二级类目ID": product.get("subcategory_id", "") or "",
            "推广ID": product["promotion_id"],
            "佣金金额": detail.get("cos_fee"),
            "详情状态": "OK" if detail else "缺失",
        }
        rows.append(row)
    return rows


def build_video_rows(products: List[Dict[str, Any]],
                     details: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for product in products:
        for item in (details.get(product["promotion_id"]) or {}).get("videos") or []:
            media = item.get("media_info") or {}
            duration = media.get("duration")
            rows.append({
                "行业类目": product["industry_name"],
                "一级类目ID": product.get("industry_id", ""),
                "二级类目": product.get("subcategory_name", ""),
                "二级类目ID": product.get("subcategory_id", "") or "",
                "商品ID": product["product_id"],
                "商品标题": product["name"],
                "视频ID": item.get("content_id") or "",
                "视频标题": item.get("content_title") or "",
                "视频封面": item.get("content_cover") or media.get("cover_url") or "",
                "带货达人": item.get("author_name") or "",
                "达人等级": item.get("author_level"),
                "达人粉丝数": item.get("author_fans_count"),
                "达人地区": item.get("author_resident") or "",
                "发布时间": ts_to_str(item.get("publish_time")),
                "播放量": item.get("play_count"),
                "点赞量": item.get("like_count"),
                "评论数": item.get("comment_count"),
                "分享数": item.get("share_count"),
                "本品销量": item.get("format_sales") or "",
                "本品结算金额": item.get("format_sales_amount") or "",
                "下单转化率": item.get("format_order_conversion_rate") or "",
                "点击率": item.get("click_rate"),
                "视频时长(秒)": round(duration / 1000, 2)
                if isinstance(duration, (int, float)) else "",
                "视频链接": f"https://www.douyin.com/video/{item.get('content_id') or ''}",
                "视频媒体地址": media.get("video_url") or "",
            })
    return rows


def score_products(rows: List[Dict[str, Any]], w_week: float, w_per1000: float) -> None:
    week = min_max_score([to_number(r.get("近周占比")) for r in rows])
    per = min_max_score([to_number(r.get("千次播放结算金额（类目结算金额/总播放量）")) for r in rows])
    for row, ws, ps in zip(rows, week, per):
        row["近周占比得分"] = ws
        row["千次播放结算得分"] = ps

    ordered = sorted(
        rows,
        key=lambda r: (to_number(r.get("千次播放结算金额（类目结算金额/总播放量）")) is None,
                       -(to_number(r.get("千次播放结算金额（类目结算金额/总播放量）")) or 0)),
    )
    for idx, row in enumerate(ordered, 1):
        row["千次播放结算排名"] = idx

    total = (w_week + w_per1000) or 1.0
    for row in rows:
        row["加权综合得分"] = round(
            (row.get("近周占比得分", 0) * w_week + row.get("千次播放结算得分", 0) * w_per1000) / total,
            2,
        )


def write_csv(rows: List[Dict[str, Any]], columns: List[str], path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    with tmp.open("w", newline="", encoding="utf-8-sig") as fh:
        writer = csv.DictWriter(fh, fieldnames=columns, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)
    tmp.replace(path)


def flush_outputs(products: List[Dict[str, Any]], details: Dict[str, Dict[str, Any]],
                  out_dir: Path, args) -> None:
    """每完成一个商品就刷新一次 CSV —— 中断也不丢已采数据。"""
    rows = build_product_rows(products, details, args.display_format)
    for product, row in zip(products, rows):
        detail = details.get(product["promotion_id"]) or {}
        meta = detail.get("collection") or {}
        row["视频采集状态"] = ("平台视频已采完" if detail_complete(detail, args.videos)
                             and len(detail.get("videos") or []) < args.videos
                             else "达到目标" if detail_complete(detail, args.videos) else "待补采")
        row["已采视频数"] = min(args.videos, len(detail.get("videos") or []))
        row["平台视频总数"] = meta.get("total_videos")
    score_products(rows, args.weight_week, args.weight_per1000)
    done = [p for p in products if p["promotion_id"] in details]

    write_csv(rows, PRODUCT_COLUMNS, out_dir / "buyin_products.csv")
    write_csv(
        [r for r in rows if r["详情状态"] == "OK"],
        PRODUCT_COLUMNS + PRODUCT_EXTRA_COLUMNS,
        out_dir / "buyin_products_full.csv",
    )
    export_details = {key: {**value, "videos": (value.get("videos") or [])[:args.videos]}
                      for key, value in details.items()}
    write_csv(build_video_rows(done, export_details), VIDEO_COLUMNS, out_dir / "buyin_videos.csv")


# ==========================================================================
# CLI / 主流程
# ==========================================================================

def positive_int(value: str) -> int:
    result = int(value)
    if result <= 0:
        raise argparse.ArgumentTypeError("必须是大于 0 的整数")
    return result


def batch_date(value: str) -> str:
    try:
        parsed = datetime.strptime(value, "%Y-%m-%d").strftime("%Y-%m-%d")
    except ValueError as exc:
        raise argparse.ArgumentTypeError("批次日期必须为有效的 YYYY-MM-DD 日期") from exc
    if parsed != value:
        raise argparse.ArgumentTypeError("批次日期必须为 YYYY-MM-DD 格式")
    return parsed


def parse_args(argv=None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description="巨量百应 类目->商品->带货视频 三层采集（可续采）")
    p.add_argument("--batch-date", type=batch_date, default=datetime.now().strftime("%Y-%m-%d"),
                   help="断点批次日期，默认启动当天；跨日续采时指定原日期，不是历史数据筛选")
    p.add_argument("--industries", default=DEFAULT_INDUSTRIES, help="行业类目 id，逗号分隔；all=网站全部行业")
    p.add_argument("--subcategories", default=DEFAULT_SUBCATEGORIES,
                   help="二级类目 ID，逗号分隔；all=所选行业下全部二级类目；none 或留空=行业整体")
    p.add_argument("--products", type=positive_int, default=DEFAULT_PRODUCTS_PER_INDUSTRY, help="每个类目取前 N 个商品")
    p.add_argument("--videos", type=positive_int, default=DEFAULT_VIDEOS_PER_PRODUCT, help="每个商品取前 N 个带货视频")
    p.add_argument("--level", default=DEFAULT_LEVEL, help="作者等级")
    p.add_argument("--time-range", default=DEFAULT_TIME_RANGE, help="3=近1周，4=近1个月")
    p.add_argument("--sort", default=DEFAULT_SORT, help="2=新增结算金额，1=新增播放量")
    p.add_argument("--page-id", default="edbc451b-64a9-48be-b744-de9d6e231106")
    p.add_argument("--max-scroll", type=int, default=40)
    p.add_argument("--video-scroll", type=int, default=8, help="查找视频分页器的最多滚动次数，不限制翻页数量")
    p.add_argument("--video-page-timeout", type=positive_int, default=25, help="等待每页视频有效响应的秒数")
    p.add_argument("--delay", nargs=2, type=float, default=list(DEFAULT_DELAY_SECONDS),
                   metavar=("MIN", "MAX"), help="商品之间随机停顿秒数")
    p.add_argument("--risk-wait", type=float, default=90.0, help="触发风控后的退避秒数")
    p.add_argument("--out-dir", default=str(OUT_DIR))
    p.add_argument("--cdp-url", default="", help="复用现有 Chrome 的调试地址；默认检测本工具已开启的 Chrome")
    p.add_argument("--login", action="store_true", help="只打开浏览器完成登录")
    p.add_argument("--headless", action="store_true")
    p.add_argument("--display-format", action="store_true",
                   help="金额/播放/点赞输出百应展示格式（¥140万+ / 200万+）")
    p.add_argument("--weight-week", type=float, default=1.0)
    p.add_argument("--weight-per1000", type=float, default=1.0)
    p.add_argument("--refresh-list", action="store_true", help="忽略已缓存的列表，重新抓商品列表")
    p.add_argument("--redo", default="",
                   help="强制重采这些推广ID（逗号分隔），忽略其断点缓存")
    p.add_argument("--restart", action="store_true", help="清空断点状态，从头再来")
    p.add_argument("--keep-json", action="store_true")
    args = p.parse_args(argv)
    if args.subcategories.strip().lower() == "none":
        args.subcategories = ""
    if str(args.time_range) not in ("3", "4") or str(args.sort) not in ("1", "2") or str(args.level) not in tuple(map(str, range(8))):
        p.error("时间范围仅支持 3/4，排序仅支持 1/2，等级仅支持 0～7")
    if args.products <= 0 or args.videos <= 0:
        p.error("顶部配置中的商品数和视频数必须大于 0")
    if args.max_scroll < 0 or args.video_scroll < 0:
        p.error("滚动次数不能为负数")
    if args.delay[0] < 0 or args.delay[1] < args.delay[0] or args.risk_wait < 0:
        p.error("停顿必须非负，且 MAX 不得小于 MIN")
    if args.industries.strip().lower() != "all":
        try:
            ids = [int(x) for x in args.industries.split(",") if x.strip()]
        except ValueError:
            p.error("行业类目必须是逗号分隔的数字或 all")
        if not ids:
            p.error("至少指定一个行业类目")
    subcategory_arg = args.subcategories.strip().lower()
    if subcategory_arg and subcategory_arg != "all":
        try:
            selected = [int(x.strip()) for x in args.subcategories.split(",") if x.strip()]
        except ValueError:
            p.error("二级类目必须是逗号分隔的数字 ID 或 all")
        if not selected:
            p.error("二级类目 ID 不能为空")
    return args


def collection_targets(args) -> List[tuple[int, Optional[int]]]:
    if args.industries.strip().lower() == "all":
        industry_ids = list(INDUSTRIES)
    else:
        industry_ids = [int(x.strip()) for x in args.industries.split(",") if x.strip()]
    industry_ids = list(dict.fromkeys(industry_ids))
    unknown = set(industry_ids) - INDUSTRIES.keys()
    if unknown:
        raise ValueError(f"网站当前没有这些一级类目：{sorted(unknown)}")
    subcategories = args.subcategories.strip().lower()
    if not subcategories:
        return [(industry_id, None) for industry_id in industry_ids]
    if subcategories == "all":
        return [(industry_id, child_id) for industry_id in industry_ids
                for child_id in SUBCATEGORIES[industry_id]]
    child_ids = list(dict.fromkeys(int(x.strip()) for x in args.subcategories.split(",") if x.strip()))
    parent = {child: industry for industry, children in SUBCATEGORIES.items() for child in children}
    unknown = set(child_ids) - parent.keys()
    if unknown:
        raise ValueError(f"网站当前没有这些二级类目：{sorted(unknown)}")
    if any(parent[child] not in industry_ids for child in child_ids):
        raise ValueError("指定的二级类目不属于 --industries 中的行业")
    return [(parent[child], child) for child in child_ids]


def main() -> int:
    args = parse_args()
    log(f"[批次] {args.batch_date}（缓存标识；页面返回数据按实际采集时间为准）")
    out_dir = Path(args.out_dir)
    st = state_dir(out_dir)

    if args.restart:
        for f in st.rglob("*.json"):
            f.unlink()
        log("[状态] 已清空断点，将从头采集。")

    with sync_playwright() as pw:
        endpoint = args.cdp_url or existing_chrome_endpoint()
        owns_context = not bool(endpoint)
        if endpoint:
            browser = pw.chromium.connect_over_cdp(endpoint)
            context = browser.contexts[0]
            if not args.login:
                close_stale_collector_pages(context)
            page = context.new_page()
            log("[浏览器] 复用已打开的 Chrome 登录态，新建采集标签页")
        else:
            PROFILE_DIR.mkdir(parents=True, exist_ok=True)
            context = pw.chromium.launch_persistent_context(
                str(PROFILE_DIR), channel=os.environ.get("BUYIN_CHROME_CHANNEL", "chrome"), headless=args.headless,
                viewport=None, slow_mo=60,
                args=["--disable-popup-blocking", "--disable-dev-shm-usage", "--disable-gpu", "--disable-software-rasterizer", "--start-maximized", "--remote-debugging-port=0"],
            )
            page = context.pages[0] if context.pages else context.new_page()

        try:
            if args.login:
                page.goto(LOGIN_URL, wait_until="domcontentloaded", timeout=60000)
                log("请在浏览器窗口扫码登录巨量百应...")
                ok = wait_for_login(page, timeout_s=1800)
                log("登录完成，登录态已保存。" if ok else "等待登录超时。")
                return 0 if ok else 1

            load_category_catalog(page, args, out_dir)
            try:
                targets = collection_targets(args)
            except ValueError as exc:
                log(f"[参数] {exc}")
                return 1
            if not targets:
                log("[类目] 所选行业没有可采集的二级类目")
                return 1
            log(f"[任务] {len(targets)} 个类目，每类最多 {args.products} 个商品，每商品最多 {args.videos} 个视频")

            check_risk(page)
            human_delay(1.5, 0.8)

            # ---------- 列表（带缓存） ----------
            all_products: List[Dict[str, Any]] = []
            incomplete_lists: List[tuple[int, Optional[int]]] = []
            for industry_id, subcategory_id in targets:
                category_name = SUBCATEGORIES.get(industry_id, {}).get(subcategory_id, "")
                cache_name = f"{industry_id}_{subcategory_id}.json" if subcategory_id else f"{industry_id}.json"
                cache = st / "lists" / cache_name
                cached = None if args.refresh_list else cached_product_list(
                    load_json(cache), args, subcategory_id)
                if cached is not None:
                    label = f"{INDUSTRIES.get(industry_id, industry_id)} > {category_name}" if subcategory_id else INDUSTRIES.get(industry_id, industry_id)
                    log(f"[列表] {label}: 使用缓存 {len(cached)} 个商品")
                    all_products.extend(cached)
                    continue
                try:
                    products = collect_products(page, industry_id, args, subcategory_id)
                except RiskControl as rc:
                    log(f"[列表] 风控信号（{rc}），退避 {args.risk_wait:.0f}s 后跳过该类目")
                    time.sleep(args.risk_wait)
                    incomplete_lists.append((industry_id, subcategory_id))
                    continue
                except (RuntimeError, PWTimeoutError) as exc:
                    log(f"[列表] 筛选或请求失败：{exc}（保留其他类目，待续采）")
                    incomplete_lists.append((industry_id, subcategory_id))
                    continue
                collection = getattr(products, "collection", {})
                save_json(cache, {"query": query_signature(args, subcategory_id), "products": products,
                                  "collection": collection})
                if len(products) < args.products and not collection.get("source_exhausted"):
                    incomplete_lists.append((industry_id, subcategory_id))
                    log(f"[列表] 数量不足：目标 {args.products}，实际 {len(products)}，下次将重新检查")
                all_products.extend(products)
                pause(2.0, 4.0)

            if not all_products:
                log("没有采集到商品。")
                flush_outputs([], {}, out_dir, args)
                return 2 if incomplete_lists else 0

            # ---------- 详情（断点续采） ----------
            details: Dict[str, Dict[str, Any]] = {}
            redo = {x.strip() for x in args.redo.split(",") if x.strip()}
            for product in all_products:
                if product["promotion_id"] in redo:
                    continue
                cached = load_json(st / "details" / f"{product['promotion_id']}.json")
                if detail_cache_matches(cached, args):
                    details[product["promotion_id"]] = cached

            todo = []
            todo_ids: Set[str] = set()
            for product in all_products:
                pid = product["promotion_id"]
                if pid not in todo_ids and not detail_complete(details.get(pid), args.videos):
                    todo.append(product)
                    todo_ids.add(pid)
            log("")
            unique_products = len({p["promotion_id"] for p in all_products})
            log(f"[详情] {len(all_products)} 条类目来源记录，去重后 {unique_products} 个商品："
                f"已完成 {unique_products - len(todo)}，待采集 {len(todo)}")

            # 先把已完成的部分落盘，保证中断状态下 CSV 也是最新的
            flush_outputs(all_products, details, out_dir, args)

            risk_wait = args.risk_wait
            for idx, product in enumerate(todo, 1):
                log(f"  ({idx}/{len(todo)}) {product['name'][:24]}  id={product['promotion_id']}")
                got: Dict[str, Any] = {}
                for _ in range(2):
                    try:
                        got = fetch_product(context, product, args)
                        break
                    except RiskControl as rc:
                        log(f"      -> 风控（{rc}），退避 {risk_wait:.0f}s 后重试")
                        time.sleep(risk_wait)
                        risk_wait = min(risk_wait * 1.6, 600.0)
                if not got:
                    log("      -> 本次未取到，跳过（下次运行会重试）")
                    pause(args.delay[0], args.delay[1])
                    continue

                got = preserve_partial_detail(details.get(product["promotion_id"]), got, args)
                details[product["promotion_id"]] = got
                save_json(st / "details" / f"{product['promotion_id']}.json", got)
                status = "完成" if detail_complete(got, args.videos) else "待补采"
                log(f"      -> 详情{'OK' if got['info'] else '缺失'} / 视频 {min(len(got['videos']), args.videos)} 条 / {status}")
                if got.get("collection", {}).get("incomplete_reason"):
                    log(f"      -> {got['collection']['incomplete_reason']}")
                flush_outputs(all_products, details, out_dir, args)
                pause(args.delay[0], args.delay[1])

            # ---------- 汇总 ----------
            flush_outputs(all_products, details, out_dir, args)
            done = sum(detail_complete(details.get(p["promotion_id"]), args.videos) for p in all_products)
            video_n = sum(min(args.videos, len((details.get(p["promotion_id"]) or {}).get("videos") or []))
                          for p in all_products)
            log("")
            complete = done == len(all_products) and not incomplete_lists
            log(f"{'完成' if complete else '未全部完成'}：商品 {done}/{len(all_products)}，带货视频 {video_n} 行")
            if not complete:
                log("未采全的数据已保留。重复运行同一命令可重试补采；本次退出码为 2。")
            log(f"商品表（对齐飞书）: {out_dir / 'buyin_products.csv'}")
            log(f"商品表（含附加列）: {out_dir / 'buyin_products_full.csv'}")
            log(f"带货视频表:        {out_dir / 'buyin_videos.csv'}")
            log(f"断点状态目录:      {st}")

            if args.keep_json:
                save_json(out_dir / "buyin_raw.json",
                          {"products": all_products, "details": details})
            return 0 if complete else 2
        except KeyboardInterrupt:
            log("")
            log("已手动中断。数据已落盘，重新执行同样的命令即可续采。")
            return 130
        finally:
            try:
                if owns_context:
                    context.close()
                else:
                    page.close()
            except Exception:
                pass


if __name__ == "__main__":
    sys.exit(main())
