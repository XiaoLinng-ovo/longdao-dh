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
import json
import os
import random
import re
import stat
import sys
import time
from uuid import uuid4
from datetime import datetime, timedelta, timezone
from urllib.parse import parse_qs, urlparse
from urllib.request import urlopen
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from playwright.sync_api import TimeoutError as PWTimeoutError
from playwright.sync_api import Error as PWError
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent
PROFILE_DIR = ROOT / ".chrome-profile"
OUT_DIR = ROOT / DEFAULT_OUTPUT_FOLDER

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
PERIOD_SELECTOR = "button[class*='timeSelect_item'][aria-pressed]:visible"
LIST_FILTER_TIMEOUT_MS = 15000
RANKING_RECHECK_WAIT_MS = 5000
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
]


# ==========================================================================
# 基础工具
# ==========================================================================

def log(msg: str) -> None:
    print(msg, flush=True)


class RiskControl(Exception):
    """页面出现风控/验证信号。"""


class PlatformRetryRequired(Exception):
    """平台要求稍后重试；保留进度并等待手动恢复。"""


RISK_MARKERS = (
    "安全验证", "验证码", "环境存在风险",
    "滑动验证", "操作过于频繁", "访问异常",
)
PLATFORM_RETRY_MARKER = "请稍后重试"


def platform_stop_signal(text: str, source: str, *codes):
    marker = next((marker for marker in RISK_MARKERS if marker in text), None)
    codes = tuple(str(code) for code in codes if isinstance(code, (str, int)))
    # Log only known messages and short business identifiers, not response bodies.
    safe_codes = [code for code in codes if re.fullmatch(r"[0-9]{1,12}[A-Z]?", code)]
    context = source + (f" code={','.join(safe_codes)}" if safe_codes else "")
    if "10001010A" in codes or marker:
        return RiskControl(f"{context}：{marker or '安全验证'}")
    if PLATFORM_RETRY_MARKER in text:
        return PlatformRetryRequired(f"{context}：{PLATFORM_RETRY_MARKER}")
    return None


def prefer_stop_signal(current, incoming):
    return incoming if current is None or (incoming is not None and isinstance(incoming, RiskControl)) else current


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
    if "/verify" in page.url or "captcha" in page.url.lower():
        raise RiskControl("页面：跳转到验证页")
    signal = platform_stop_signal(page_text(page), "页面")
    if signal is not None:
        raise signal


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
        const candidates = [...document.querySelectorAll("[class*='hotCardList'] [class*='infinit']")];
        const lists = candidates.filter(visible);
        if (lists.length !== 1) {
            const el = candidates[0];
            // An empty ranking can render a zero-height scroller rather than an empty-state label.
            if (candidates.length === 1 && el.childElementCount === 0 &&
                el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height === 0 &&
                getComputedStyle(el).visibility === 'visible') {
                return { found: false, empty_container: true, reason: '榜单容器已渲染，无视频卡片' };
            }
            return { found: false, reason: '榜单容器缺失或不唯一' };
        }
        const list = lists[0];
        if ([...list.querySelectorAll("[class*='noMore']")].some(el =>
            visible(el) && el.textContent.trim().startsWith('暂无更多视频创意'))) {
            return { found: true, moved: false, tail_visible: true, end_marker: true,
                reason: '百应榜单显示暂无更多视频创意' };
        }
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
        const top = list.getBoundingClientRect().top;
        const allCardsVisible = atTail && top >= 0 && clips.every(({el}) => top >= bounds(el).top - epsilon)
            && list.children.length > 0 && [...list.children].every(el =>
                el.className.includes('firstCard') && visible(el));
        return { found: true, moved: false, tail_visible: atTail,
            visible_cards: allCardsVisible ? list.children.length : 0,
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
    if is_buyin_login_page(page):
        raise RuntimeError("Buyin login required")
    raise RuntimeError(f"{stage}：未进入百应爆款视频榜单，当前页面 {url.hostname or ''}{url.path}")


def open_hot_video_page(page, industry_id, args) -> None:
    page.goto(HOT_VIDEO_URL.format(industry=industry_id, level=args.level,
              time_range=args.time_range, sort=args.sort, page_id=args.page_id),
              wait_until="domcontentloaded", timeout=60000)
    if is_buyin_login_page(page):
        if not wait_for_login(page, timeout_s=120):
            raise RuntimeError("Buyin login required")
    require_hot_video_page(page, "打开榜单")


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


def wait_for_list_control(page, control, stage: str) -> None:
    try:
        control.wait_for(state="visible", timeout=LIST_FILTER_TIMEOUT_MS)
    except PWError as exc:
        if page.is_closed():
            raise
        require_hot_video_page(page, stage)
        raise RuntimeError(f"爆款视频榜单筛选失败：{stage}") from exc


def ensure_list_selection(page, control, selected, name: str) -> None:
    wait_for_list_control(page, control, f"找不到{name}控件")
    if not selected.is_visible():
        try:
            control.click(timeout=LIST_FILTER_TIMEOUT_MS)
        except PWError as exc:
            if page.is_closed():
                raise
            require_hot_video_page(page, f"切换{name}")
            raise RuntimeError(f"爆款视频榜单筛选失败：无法点击{name}") from exc
    wait_for_list_control(page, selected, f"{name}未进入选中状态")


def select_list_filters(page, industry_id, subcategory_id, args) -> None:
    # URL 参数只是初始值，切换后还要确认页面控件的真实选中状态。
    period = str(args.time_range)
    selected_time = period_button(page, period, selected=True)
    wait_for_list_control(page, page.locator(PERIOD_SELECTOR + "[aria-pressed='true']"), "统计周期尚未初始化")
    ensure_list_selection(page, period_button(page, period), selected_time,
                          f"统计周期「{PERIOD_NAMES[period]}」")

    level_name = re.compile(r"^Lv\s*" + re.escape(str(args.level)) + r"$")
    level = page.locator("div[class*='__valueItem___']:visible").filter(has_text=level_name)
    selected_level = page.locator("div[class*='__valueItemAllSelected___']:visible").filter(has_text=level_name)
    ensure_list_selection(page, level, selected_level, f"作者等级「Lv {args.level}」")

    sort_text = "新增结算金额" if str(args.sort) == "2" else "新增播放量"
    sort = page.locator("div[class*='sortOptions_item']:visible").filter(has_text=exact_filter_text(sort_text))
    selected_sort = page.locator("div[class*='sortOptions_item_selected']:visible").filter(has_text=exact_filter_text(sort_text))
    ensure_list_selection(page, sort, selected_sort, f"排序「{sort_text}」")

    parent = page.locator("span[class*='valueItem']:visible").filter(
        has_text=exact_filter_text(INDUSTRIES[industry_id]))
    if subcategory_id is None:
        wait_for_list_control(page, parent, f"找不到行业「{INDUSTRIES[industry_id]}」")
        parent.click(timeout=LIST_FILTER_TIMEOUT_MS)
    else:
        child_name = SUBCATEGORIES[industry_id][subcategory_id]
        child = page.locator("section[class*='childrenMenuItem']:visible").filter(
            has_text=exact_filter_text(child_name))
        for _ in range(4):
            try:
                parent.hover(timeout=10000)
                child.wait_for(state="visible", timeout=4000)
                if child.evaluate("""el => {
                    if (!el.getBoundingClientRect().width) return false;
                    if (!el.className.includes('childrenItemSelected')) el.click();
                    return true;
                }""", timeout=4000):
                    break
            except PWError:
                if page.is_closed():
                    raise
            page.wait_for_timeout(300)
        else:
            require_hot_video_page(page, "选择二级类目")
            raise RuntimeError(f"二级类目菜单未能稳定显示：{child_name}")

    wait_for_list_control(page, selected_time, "切换类目后统计周期不匹配")
    wait_for_list_control(page, selected_level, "切换类目后作者等级不匹配")
    wait_for_list_control(page, selected_sort, "切换类目后排序不匹配")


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
    short_ranking_confirmed = False
    refreshed = False
    settling_after_refresh = False
    initial_tail = None
    stop_signal = None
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
        nonlocal stop_signal
        # A response whose request predates this listener belongs to an older page visit.
        number = requests.pop(request, None)
        if number is None:
            return
        pending[number].discard(request)
        if number in pages and not (settling_after_refresh and number == 1 and not pages[1]["video_list"]):
            return
        try:
            response = request.response()
            if response is None or response.status != 200:
                failures[number] = f"HTTP {response.status}" if response else "榜单请求没有响应"
                return
            payload = response.json()
            if not isinstance(payload, dict) or payload.get("code", 0) not in (0, "0"):
                message = (payload.get("msg") or payload.get("message")) if isinstance(payload, dict) else ""
                code = payload.get("code") if isinstance(payload, dict) else None
                signal = platform_stop_signal(str(message or ""), f"榜单接口 第 {number} 页", code)
                stop_signal = prefer_stop_signal(stop_signal, signal)
                failures[number] = str(signal or "榜单接口返回业务错误")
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
            # On refresh, allow a hydrated homepage to replace the empty initial result.
            if number not in pages or (settling_after_refresh and number == 1 and data["video_list"]):
                pages[number] = data
                log(f"[列表] {label} · {PERIOD_NAMES[period]}：第 {number} 页返回 {len(data['video_list'])} 条视频")
            failures.pop(number, None)
        except (ValueError, TypeError, PWError):
            failures[number] = "榜单响应无法解析为有效 JSON"

    def capture_failed(request):
        number = requests.pop(request, None)
        if number is not None:
            pending[number].discard(request)
            if number not in pages or (settling_after_refresh and number == 1 and not pages[1]["video_list"]):
                failures[number] = "榜单请求网络失败"

    def page_failed(number):
        if stop_signal is not None:
            raise stop_signal
        failure = failures.get(number)
        return bool(failure and not pending.get(number))

    def wait_for_page(number, seconds, *, request_only=False):
        deadline = time.monotonic() + seconds
        next_page_check = time.monotonic() + 1
        def needs_response():
            return number not in pages or (settling_after_refresh and number == 1
                and not pages[1]["video_list"] and bool(pending.get(1)))
        while (needs_response() and not page_failed(number)
               and not (request_only and pending.get(number)) and time.monotonic() < deadline):
            page.wait_for_timeout(min(100, max(1, int((deadline - time.monotonic()) * 1000))))
            if time.monotonic() >= next_page_check:
                require_hot_video_page(page, f"等待榜单第 {number} 页")
                next_page_check = time.monotonic() + 1
        page_failed(number)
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
        exhausted = short_ranking_confirmed or bool(page_snapshots and page_snapshots[-1]["has_more"] is False)
        complete = len(products) >= args.products or exhausted
        meta = {"validated": bool(page_snapshots), "source_exhausted": exhausted,
            "status": "complete" if complete else "in_progress", "pages": [p["page"] for p in page_snapshots],
            "page_snapshots": page_snapshots, "collected_products": len(products),
            "ranking_refreshed": refreshed, "short_ranking_confirmed": short_ranking_confirmed,
            "empty_first_page_confirmed": bool(exhausted and not products and page_snapshots and not page_snapshots[0]["video_ids"]),
            "query": {**query_signature(args, subcategory_id), "industry_id": str(industry_id)},
            "requests": [request_parameters[n] for n in sorted(request_parameters)],
            "request_counts": {str(n): count for n, count in request_counts.items()},
            "received_pages": sorted(pages), "pending_pages": sorted(n for n, active in pending.items() if active),
            "scrolls": list(scrolls), "api_errors": [failures[n] for n in sorted(failures) if n not in pages],
            "incomplete_reason": "" if complete else reason}
        return products, meta

    def require_first_page(stage):
        wait_for_page(1, args.video_page_timeout)
        failed = page_failed(1)
        if 1 not in pages or (not pages[1]["video_list"] and (failed or pending.get(1))):
            raise RuntimeError(f"{label} · {PERIOD_NAMES[period]} {stage}未取得匹配首页响应：" +
                               (f"请求已发出，等待 {args.video_page_timeout:g} 秒仍未完成" if pending.get(1)
                                else failures.get(1, "筛选后未发出匹配的首页请求")))

    def refresh_ranking(count, tail=None):
        nonlocal refreshed, initial_tail, settling_after_refresh
        require_hot_video_page(page, "复核榜单前")
        refreshed, initial_tail = True, tail
        log(f"[列表] {label} · {PERIOD_NAMES[period]}：目前取得 {count} 个商品，刷新一次后等待 5 秒复核")
        # Ignore the old document's requests and callbacks during navigation.
        page.remove_listener("request", capture_request)

        def on_navigation(frame):
            if frame == page.main_frame:
                page.on("request", capture_request)
                page.remove_listener("framenavigated", on_navigation)

        for records in (pages, requests, request_counts, pending, failures, request_parameters, scrolls):
            records.clear()
        page.on("framenavigated", on_navigation)
        try:
            settling_after_refresh = True
            try:
                page.reload(wait_until="domcontentloaded", timeout=60000)
            finally:
                page.remove_listener("framenavigated", on_navigation)
            require_hot_video_page(page, "刷新榜单")
            select_list_filters(page, industry_id, subcategory_id, args)
            page.wait_for_timeout(RANKING_RECHECK_WAIT_MS)
            require_first_page("刷新后")
        finally:
            settling_after_refresh = False

    def tail_evidence(meta, target_page):
        recent = scrolls[-3:]
        if (len(recent) != 3 or any(n >= target_page for n in request_counts)
                or any(s["page"] != target_page for s in recent)):
            return None
        if all(s.get("end_marker") for s in recent):
            return ("end_marker",)
        if (target_page == 2 and not pages[1]["video_list"]
                and all(s.get("empty_container") for s in recent)):
            return ("empty",)
        # has_more can be true on a short first page. Only infer an end if every API
        # card is visible without scrolling and the same result survives a reload.
        if target_page == 2 and meta["collected_products"] and all(
                s.get("visible_cards") == len(pages[1]["video_list"]) for s in recent) and not any(
                s.get("moved") for s in scrolls):
            first = meta["page_snapshots"][0]
            return (tuple(first["video_ids"]), tuple((p["product_id"], p["promotion_id"]) for p in first["products"]))
        return None

    page.on("request", capture_request)
    page.on("requestfinished", capture_finished)
    page.on("requestfailed", capture_failed)
    log(f"[列表] {label} · {PERIOD_NAMES[period]} · Lv {args.level}")
    try:
        previous_period = "4" if period == "3" else "3"
        if is_hot_video_page(page) and period_button(page, previous_period, selected=True).is_visible():
            require_hot_video_page(page, "切换榜单筛选")
        else:
            open_hot_video_page(page, industry_id, args)
        page_failed(1)
        select_list_filters(page, industry_id, subcategory_id, args)
        require_first_page("")

        idle_checks = 0
        rearm_attempted = False
        last_saved = 0
        while True:
            if stop_signal is not None:
                raise stop_signal
            products, meta = snapshot()
            if not products and not refreshed:
                refresh_ranking(0, ("empty",) if not pages[1]["video_list"] else None)
                idle_checks, rearm_attempted, last_saved = 0, False, 0
                continue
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
                    evidence = tail_evidence(meta, target_page)
                    if evidence == ("end_marker",) or (refreshed and evidence is not None and evidence == initial_tail):
                        short_ranking_confirmed = True
                        break
                    if not refreshed and evidence is not None:
                        refresh_ranking(len(products), evidence)
                        idle_checks, rearm_attempted, last_saved = 0, False, 0
                        continue
                    reason = f"第 {target_page} 页未捕获到匹配请求：{status or '榜单末尾已可见，但未触发续页'}"
                    break
                if idle_checks and not movement.get("rearmed"):
                    log(f"[列表] {label}：第 {target_page} 页尚无匹配请求，{status or '榜单末尾已可见'}（{idle_checks}/3）")
        products, meta = snapshot()
        if meta["status"] != "complete":
            meta.update(status="incomplete", incomplete_reason=reason or "榜单续页未完成")
        if checkpoint is not None:
            checkpoint(products, meta)
        if not products and meta["source_exhausted"]:
            log(f"[列表] {label} · {PERIOD_NAMES[period]}：当前筛选条件下，该类目确无商品")
        else:
            log(f"[列表] {label}：取得 {min(args.products, len(products))} 个商品" +
                ("，榜单已结束，按实际数量采集" if meta["source_exhausted"] else ""))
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


class PluginDownloadError(ValueError):
    def __init__(self, reason, **status):
        self.reason = reason
        self.status = status
        super().__init__(reason)


class PluginVideoDownloads:
    """Serial card downloads, isolated on disk and published by source video ID."""

    panel_selector = "[id^='rc-tabs-'][id$='-panel-content']:visible"
    card_selector = "div.aurora-spin-nested-loading > div > div > div > div:visible"
    guid_pattern = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", re.IGNORECASE)
    filename_id_pattern = re.compile(r"^([0-9]{10,25})(?=$|[_.\- (])")
    maximum_bytes = 250 * 1024 * 1024
    download_stable_seconds = 0.75
    download_completion_grace_seconds = 5
    maximum_download_seconds = 60 * 60
    interaction_grace_ms = 5000
    download_interval_seconds = 10
    final_check_delay_seconds = 30
    auto_recovery_attempts = 2
    auto_recovery_reasons = frozenset({
        "download-event-missing", "plugin-browser-error", "download-canceled",
        "download-session-rebind-failed",
    })

    def __init__(self, browser, out_dir: Path, timeout: float = 40, *, plugin_extension_id=None):
        self.plugin_extension_id = plugin_extension_id
        self.browser = browser
        self.inbox = out_dir / "plugin-downloads"
        self.verified = out_dir / "plugin-videos"
        self.timeout = timeout  # Maximum idle time without received-byte growth.
        self.observed_guids = set()
        self.capture = None
        self.clicks_blocked = False
        self.on_verified = None
        self.on_failure = None
        self.bound_page_key = None
        self.session_generation = 0
        for directory in (self.inbox, self.verified):
            directory.mkdir(exist_ok=True)
            if directory.is_symlink() or directory.resolve().parent != out_dir.resolve():
                raise RuntimeError("插件下载目录必须位于本次采集目录内")
        self.session = None
        try:
            self._attach_session(self.inbox)
        except Exception as exc:
            raise PluginDownloadError("download-session-rebind-failed") from exc

    def _attach_session(self, directory):
        session = self.browser.new_browser_cdp_session()
        session.on("Browser.downloadWillBegin", self.on_download_start)
        session.on("Browser.downloadProgress", self.on_download_progress)
        try:
            session.send("Browser.setDownloadBehavior", {
                "behavior": "allow", "eventsEnabled": True,
                "downloadPath": str(directory.resolve())})
        except Exception:
            try:
                session.remove_listener("Browser.downloadWillBegin", self.on_download_start)
                session.remove_listener("Browser.downloadProgress", self.on_download_progress)
                session.detach()
            finally:
                raise
        self.session = session
        self.session_generation += 1

    def set_download_directory(self, directory):
        # Keep the extension's suggested filename (often videoId_title.mp4).
        self.session.send("Browser.setDownloadBehavior", {
            "behavior": "allow", "eventsEnabled": True,
            "downloadPath": str(directory.resolve())})

    def rebind(self, page=None, reason="health-check"):
        """Recreate the Browser CDP session after a page switch or lost callbacks."""
        if self.capture is not None:
            raise PluginDownloadError("download-session-busy")
        old = self.session
        if old is not None:
            try:
                old.send("Browser.setDownloadBehavior", {"behavior": "default"})
            except Exception:
                pass
            try:
                old.remove_listener("Browser.downloadWillBegin", self.on_download_start)
                old.remove_listener("Browser.downloadProgress", self.on_download_progress)
            except Exception:
                pass
            try:
                old.detach()
            except Exception:
                pass
        try:
            self._attach_session(self.inbox)
        except Exception as exc:
            raise PluginDownloadError("download-session-rebind-failed") from exc
        self.bound_page_key = self._page_key(page) if page is not None else None
        log(f"      [插件回调] 已重绑下载回调 generation={self.session_generation} reason={reason}")

    @staticmethod
    def _page_key(page):
        return (id(page), getattr(page, "url", ""))

    def ensure_page_binding(self, page):
        """Probe the session and rebind when the detail page/context changed."""
        key = self._page_key(page)
        if self.bound_page_key != key:
            self.rebind(page, "detail-page-changed")
            return
        try:
            self.session.send("Browser.getVersion")
        except Exception:
            self.rebind(page, "cdp-session-unavailable")

    def notify_page_changed(self, page, reason="detail-page-changed"):
        # An old ambiguous attempt is isolated in its own directory. A new
        # detail page can therefore safely resume after rebinding callbacks.
        self.clicks_blocked = False
        self.rebind(page, reason)

    def close(self):
        if self.session is None:
            return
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
        guid = str(event.get("guid") or "")
        if self.guid_pattern.fullmatch(guid):
            self.observed_guids.add(guid.casefold())
        if self.capture is not None:
            self.capture[1](event)

    def plugin_download_records(self, page, directory):
        # Chrome does not always emit browser CDP events for extension-owned
        # downloads. Read only this extension's records for this fresh directory.
        if not self.plugin_extension_id:
            return {}, "download-plugin-extension-id-missing"
        prefix = f"chrome-extension://{self.plugin_extension_id}/"
        failure = "download-plugin-worker-unavailable"
        for worker in reversed(page.context.service_workers):
            if not worker.url.startswith(prefix):
                continue
            failure = "download-plugin-history-unavailable"
            try:
                records = worker.evaluate("""async ({attempt, extensionId}) => {
                    const api = globalThis.chrome?.downloads;
                    if (!api?.search || chrome.runtime?.id !== extensionId) return null;
                    const rows = await Promise.race([api.search({query: [attempt]}),
                        new Promise(resolve => setTimeout(() => resolve(null), 500))]);
                    return rows?.filter(row => row.byExtensionId === extensionId && row.filename)
                        .map(({id, filename, state, bytesReceived}) => ({id, filename, state, bytesReceived}));
                }""", {"attempt": directory.name, "extensionId": self.plugin_extension_id})
            except PWError:
                # An idle service worker can restart while being queried.
                continue
            if records is not None:
                return {record['id']: record for record in records
                        if Path(record['filename']).parent == directory}, None
        return {}, failure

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
        if completed and missing and not self.clicks_blocked:
            self.wait_with_risk_checks(page, self.final_check_delay_seconds)
            missing = [video_id for video_id in missing if is_missing(video_id)]
        log(f"      [插件盘点] 商品 {product['product_id']}：已核对 MP4 {len(ids) - len(missing)}/{len(ids)}，"
            f"缺失视频 ID：{', '.join(missing) if missing else '无'}")

    def download_page(self, page, items, wanted_ids, product):
        product_id = str(product.get("product_id") or "")
        promotion_id = str(product.get("promotion_id") or "")
        def report_identity_failure(code):
            for item in items:
                video_id = str(item.get("content_id") or "")
                if video_id in wanted_ids and re.fullmatch(r"[0-9]{10,25}", video_id):
                    if not self.verified_file_exists(self.verified / f"{video_id}.mp4"):
                        self.report_failure(product_id, video_id, code)

        self.ensure_page_binding(page)
        if self.clicks_blocked:
            report_identity_failure("download-session-blocked")
            return
        if not re.fullmatch(r"[0-9]{1,25}", product_id) or not re.fullmatch(r"[0-9]{1,25}", promotion_id):
            log("      [插件下载] 商品身份不完整，本页只采集元数据")
            report_identity_failure("product-identity-incomplete")
            return
        expected = urlparse(DETAIL_URL.format(pid=promotion_id))
        actual = urlparse(page.url)
        if (actual.scheme, actual.netloc, actual.path, parse_qs(actual.query).get("id")) != (
                expected.scheme, expected.netloc, expected.path, [promotion_id]):
            log(f"      [插件下载] {product_id} 商品页面与采集记录不一致，本页只采集元数据")
            report_identity_failure("product-page-mismatch")
            return
        titles = [str(item.get("content_title") or "").strip() for item in items]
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
                    self.report_failure(product_id, video_id, "card-identity-ambiguous")
                    continue
                evidence = item
            try:
                card = self.card_for_video(page, video_id, title, evidence)
                box = card.bounding_box(timeout=1000) if card.count() == 1 else None
                if box is None:
                    raise ValueError(self.card_match_diagnostic(page, card, video_id, title))
            except (ValueError, PWTimeoutError) as exc:
                log(f"      [插件下载] {product_id}/{video_id} 无法识别卡片，未点击：{exc}")
                self.report_failure(product_id, video_id, "card-not-found-or-ambiguous")
                continue
            candidates.append((box, video_id, title, evidence))

        for _, video_id, title, evidence in self.in_visual_order(candidates):
            check_risk(page)
            target = self.verified / f"{video_id}.mp4"
            if self.verified_file_exists(target):
                continue
            if self.clicks_blocked:
                self.report_failure(product_id, video_id, "download-session-blocked")
                continue
            recovered = False
            for attempt in range(self.auto_recovery_attempts + 1):
                try:
                    log(f"      [插件下载] {product_id}/{video_id} 开始单条下载 attempt={attempt + 1}")
                    self.ensure_page_binding(page)
                    if evidence is not None:
                        self.download(page, video_id, title, target, evidence=evidence)
                    else:
                        self.download(page, video_id, title, target)
                except (OSError, ValueError, PWTimeoutError) as exc:
                    check_risk(page)
                    reason = exc.reason if isinstance(exc, PluginDownloadError) else "plugin-operation-unconfirmed"
                    status = exc.status if isinstance(exc, PluginDownloadError) else {}
                    can_retry = (attempt < self.auto_recovery_attempts and
                                 isinstance(exc, PluginDownloadError) and
                                 exc.reason in self.auto_recovery_reasons)
                    if can_retry:
                        log(f"      [插件回调] {product_id}/{video_id} 检测到 {reason}，自动重绑后重试")
                        self.clicks_blocked = False
                        self.rebind(page, f"download-recovery:{reason}")
                        page.wait_for_timeout(250)
                        continue
                    log(f"      [插件下载] {product_id}/{video_id} 未取得可归档文件 reason={reason}")
                    self.report_failure(product_id, video_id, reason, **status)
                    break
                else:
                    recovered = attempt > 0
                    log(f"      [插件下载] {product_id}/{video_id} 文件已认领，准备入库"
                        f"{('（自动恢复）' if recovered else '')}")
                    if self.on_verified is not None:
                        self.on_verified(product_id, video_id)
                    self.wait_with_risk_checks(page, self.download_interval_seconds)
                    break

    def report_failure(self, product_id, video_id, code, **status):
        if self.on_failure is not None and re.fullmatch(r"[0-9]{1,25}", product_id) and re.fullmatch(r"[0-9]{10,25}", video_id):
            self.on_failure(product_id, video_id, code, status)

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
        cards = panel.locator(self.card_selector)
        identity = f'[data-video-id="{video_id}"], [data-content-id="{video_id}"]'
        card = cards.and_(page.locator(identity)).or_(cards.filter(has=page.locator(identity)))
        if card.count() == 0 and title:
            exact_title = page.get_by_title(title, exact=True).or_(page.get_by_text(title, exact=True))
            explicit_id = page.locator("[data-video-id]:not([data-video-id='']), [data-content-id]:not([data-content-id=''])")
            card = cards.filter(has=exact_title, has_not=explicit_id).and_(page.locator(
                ":not([data-video-id]:not([data-video-id=''])):not([data-content-id]:not([data-content-id='']))"))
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
        check_risk(page)
        origin = page.url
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
        card_node = card.element_handle(timeout=2500)
        button = popup = None
        try:
            button, popup = self.wait_for_download_button(page, card, video_id, title, evidence)

            def confirm_binding():
                check_risk(page)
                current_card = self.card_for_video(page, video_id, title, evidence)
                if (page.url != origin or current_card.count() != 1 or
                        not current_card.evaluate("(el, original) => el === original", card_node, timeout=1000)):
                    raise PluginDownloadError("download-button-rebound")
                resolved, current_popup = self.wait_for_download_button(
                    page, current_card, video_id, title, evidence, hover=False)
                try:
                    if not resolved.evaluate("(el, button) => el === button", button):
                        raise PluginDownloadError("download-button-rebound")
                finally:
                    self.dispose_handles(resolved, current_popup)

            self.capture_download(page, video_id, target, lambda arm: self.activate_button(
                page, button, confirm_binding, arm, inline_card=card if popup is None else None))
        except PluginDownloadError as exc:
            if exc.reason.startswith("download-button-"):
                self.log_failure(video_id, "pre-click-error", exc)
            raise
        except PWError:
            check_risk(page)
            error = PluginDownloadError("plugin-browser-error")
            self.log_failure(video_id, "browser-error", error)
            raise error from None
        finally:
            self.dispose_handles(button, popup, card_node)

    @staticmethod
    def dispose_handles(*handles):
        for handle in handles:
            if handle is not None:
                try:
                    handle.dispose()
                except PWError:
                    pass

    @staticmethod
    def log_failure(video_id, stage, error):
        status = "".join(f" {key}={value}" for key, value in error.status.items())
        log(f"      [插件核对] video={video_id} stage={stage} reason={error.reason}{status}")

    def wait_for_download_button(self, page, card, video_id, title, evidence, *, hover=True):
        video = card.locator("video:visible")
        origin = page.url
        hover_target = video if video.count() == 1 else card
        if hover:
            try:
                hover_target.hover(timeout=2500 + self.interaction_grace_ms)
            except PWTimeoutError:
                # A video control may intercept the hover intended for the card.
                check_risk(page)
                card.hover(position={"x": 16, "y": 16}, timeout=2500 + self.interaction_grace_ms)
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
                raise PluginDownloadError("download-button-rebound")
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
                    raise PluginDownloadError("download-button-rebound", matches=len(matches))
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
            if not hover:
                raise PluginDownloadError("download-button-rebound")
            page.wait_for_timeout(150)
        raise PluginDownloadError("download-button-not-found")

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

    def activate_button(self, page, button, confirm_binding, arm, inline_card=None):
        check_risk(page)
        try:
            button.click(trial=True, timeout=1200 + self.interaction_grace_ms)
        except PWTimeoutError:
            # A player's hover controls can cover the extension arrow. Activate
            # the same visible native button by keyboard rather than force-clicking.
            check_risk(page)
            if inline_card is not None:
                inline_card.hover(timeout=2500 + self.interaction_grace_ms)
            if not button.is_visible() or not button.is_enabled():
                raise PluginDownloadError("download-button-not-actionable")
            button.focus()
            confirm_binding()
            if not button.evaluate("element => element.isConnected && element.ownerDocument.activeElement === element"):
                raise PluginDownloadError("download-button-not-actionable")
            arm()
            page.keyboard.press("Enter")
        else:
            confirm_binding()
            arm()
            button.click(timeout=2500 + self.interaction_grace_ms)

    def capture_download(self, page, video_id, target, activate):
        if self.clicks_blocked or self.capture is not None:
            raise PluginDownloadError("download-session-blocked")
        check_risk(page)
        origin_page = page.url
        candidates, progress = {}, {}
        existing = set()
        started_at = None
        armed = archived = safe_to_continue = False
        # A fresh directory per click means old files and Chrome's name-collision
        # suffixes from earlier products cannot become candidates for this video.
        if not re.fullmatch(r"[0-9]{10,25}", video_id):
            raise PluginDownloadError("download-file-id-mismatch")
        attempt = self.inbox.resolve() / f"{video_id}-{uuid4().hex}"
        attempt.mkdir()

        def filename_id(name):
            # The source ID, when present, is a prefix, not a number in the title.
            if self.guid_pattern.fullmatch(name):
                return None
            match = self.filename_id_pattern.match(name)
            return match.group(1) if match else None

        def assert_name_identity(name):
            claimed_id = filename_id(name)
            if claimed_id and claimed_id != video_id:
                raise PluginDownloadError("download-file-id-mismatch")
            return claimed_id == video_id

        def arm():
            nonlocal armed, existing, started_at
            existing = self.observed_guids.copy()
            self.capture = (on_start, on_progress)
            started_at = time.monotonic()
            armed = True

        def on_start(event):
            guid = event["guid"].casefold()
            if guid in existing:
                return
            candidates[guid] = event
            log(f"      [插件核对] video={video_id} stage=cdp-start association=attempt")

        def on_progress(event):
            guid = str(event.get("guid") or "").casefold()
            if self.guid_pattern.fullmatch(guid) and guid not in existing:
                state = event.get("state")
                if state in {"completed", "canceled"} and progress.get(guid, {}).get("state") != state:
                    received = event.get('receivedBytes', 0)
                    log(f"      [插件核对] video={video_id} stage=cdp-progress state={state} receivedBytes={received}")
                progress[guid] = event

        def check_candidate():
            check_risk(page)
            if page.url != origin_page:
                raise PluginDownloadError("download-page-changed")
            files, partial = [], []
            for path in attempt.iterdir():
                # Chromium writes these before publishing the completed filename.
                name = path.name.casefold()
                if name.endswith((".crdownload", ".part", ".tmp", ".download")) or name.startswith((".org.chromium.", ".com.google.chrome.")):
                    partial.append(path)
                else:
                    files.append(path)
            if len(set(candidates) | set(progress)) > 1 or len(files) > 1:
                raise PluginDownloadError("download-multiple-candidates")
            return files, partial

        def file_signature(path):
            info = path.lstat()
            if not stat.S_ISREG(info.st_mode):
                raise PluginDownloadError("download-file-not-regular")
            if not 0 < info.st_size <= self.maximum_bytes:
                raise PluginDownloadError("download-file-size-invalid")
            return info.st_size, info.st_mtime_ns, info.st_dev, info.st_ino

        try:
            self.set_download_directory(attempt)
            log(f"      [插件核对] video={video_id} stage=before-click")
            activate(arm)
            if not armed:
                raise PluginDownloadError("download-event-missing")
            hard_deadline = started_at + self.maximum_download_seconds
            idle_deadline = started_at + self.timeout
            seen = None
            waiting_for_rename = False
            plugin_records = {}
            history_failures = set()
            history_read = False
            next_history_check = 0
            peak_bytes = 0
            grace_logged = False
            while True:
                files, partial = check_candidate()
                now = time.monotonic()
                cutoff = min(idle_deadline + self.download_completion_grace_seconds, hard_deadline)
                if now >= cutoff:
                    break
                safe_to_continue = False
                if now >= next_history_check:
                    records, history_failure = self.plugin_download_records(page, attempt)
                    plugin_records.update(records)
                    if history_failure:
                        history_failures.add(history_failure)
                    else:
                        history_read = True
                    next_history_check = time.monotonic() + 0.3
                    # Browser events can be dispatched during the history query.
                    files, partial = check_candidate()
                if len(plugin_records) > 1:
                    raise PluginDownloadError("download-multiple-candidates")
                record = next(iter(plugin_records.values()), {})
                guid = next(iter(set(candidates) | set(progress)), None)
                start = candidates.get(guid, {})
                event = progress.get(guid, {})
                suggested = start.get("suggestedFilename") or ""
                suggested_matches_id = assert_name_identity(suggested)
                state = event.get("state")
                plugin_state = record.get("state")
                if state == "canceled" or plugin_state == "interrupted":
                    safe_to_continue = not files and not partial
                    raise PluginDownloadError("download-canceled")
                # Use a high-water mark, not a sum: these sources observe the same download.
                byte_counts = [event.get("receivedBytes"), record.get("bytesReceived")]
                if len(files) + len(partial) == 1:
                    try:
                        info = (files + partial)[0].lstat()
                        if stat.S_ISREG(info.st_mode):
                            byte_counts.append(info.st_size)
                    except FileNotFoundError:
                        pass  # Chrome may be renaming the temporary file.
                observed_bytes = max((int(value) for value in byte_counts
                    if type(value) in (int, float) and 0 <= value < float('inf')), default=0)
                now = time.monotonic()
                # A sample returned after the final confirmation window cannot reopen it.
                if now >= cutoff:
                    break
                if observed_bytes > peak_bytes:
                    peak_bytes = observed_bytes
                    idle_deadline = now + self.timeout
                    cutoff = min(idle_deadline + self.download_completion_grace_seconds, hard_deadline)
                    grace_logged = False
                elif now >= idle_deadline:
                    if not (candidates or progress or plugin_records or partial or peak_bytes):
                        break
                    if not grace_logged:
                        grace_logged = True
                        next_history_check = 0
                        log(f"      [插件核对] video={video_id} stage=completion-grace receivedBytes={peak_bytes}")
                if len(files) == 1 and not partial:
                    path = files[0]
                    named = assert_name_identity(path.name)
                    reported = event.get("filePath")
                    reported_path = Path(reported) if isinstance(reported, str) and reported else None
                    # Browser.filePath is optional; if present, it must identify this file.
                    if reported_path is not None and reported_path.resolve() != path.resolve():
                        raise PluginDownloadError("download-unattributed")
                    guid_named = self.guid_pattern.fullmatch(path.name)
                    if guid_named and guid is not None and path.name.casefold() != guid:
                        raise PluginDownloadError("download-unattributed")
                    if record and Path(record['filename']) != path:
                        raise PluginDownloadError("download-unattributed")
                    # Explicit source ID is enough when the final Chrome filename
                    # is published without a CDP event. Otherwise require a completed
                    # single download in the isolated folder and a matching filename/path.
                    path_agrees = (reported_path is not None or
                        (guid_named and path.name.casefold() == guid) or path.name.casefold() == suggested.casefold() or
                        (named and (not suggested or suggested_matches_id)))
                    history_matches = plugin_state == "complete"
                    event_matches = state == "completed" and path_agrees
                    name_matches = named and state != "inProgress" and not record and (not guid or path_agrees)
                    method = None if plugin_state == "in_progress" else (
                        "plugin-history" if history_matches else "browser-event" if event_matches else
                        "video-id-filename" if name_matches else None)
                    if method:
                        safe_to_continue = history_matches or event_matches
                        try:
                            signature = file_signature(path)
                        except FileNotFoundError:
                            seen = None
                            page.wait_for_timeout(100)
                            continue
                        received = record.get("bytesReceived") if history_matches else event.get("receivedBytes")
                        current = (path, signature, method)
                        now = time.monotonic()
                        if now >= cutoff:
                            break
                        if seen is None or seen[0] != current:
                            seen = (current, now)
                        elif now - seen[1] >= self.download_stable_seconds:
                            if (history_matches or (event_matches and isinstance(received, (int, float)) and received > 0)) and received != signature[0]:
                                raise PluginDownloadError("download-file-size-mismatch")
                            try:
                                path.replace(target)
                            except PermissionError as exc:
                                # A Windows scanner can briefly hold a completed file open.
                                if getattr(exc, 'winerror', None) not in (32, 33):
                                    raise
                                waiting_for_rename = True
                                page.wait_for_timeout(100)
                                continue
                            archived = True
                            log(f"      [插件下载] video={video_id} stage=archived bytes={signature[0]} association={method}")
                            return
                    else:
                        seen = None
                else:
                    seen = None
                page.wait_for_timeout(100)
            completed = int(any(event.get("state") == "completed" for event in progress.values()) or
                            any(row.get("state") == "complete" for row in plugin_records.values()))
            total_timeout = now >= hard_deadline
            if total_timeout:
                reason = "download-total-timeout"
            elif waiting_for_rename and safe_to_continue:
                reason = "download-file-io-error"
            elif files and not partial and (completed or not (candidates or progress or plugin_records)):
                if not (history_read or candidates or progress or plugin_records) and history_failures:
                    reason = next(failure for failure in (
                        "download-plugin-extension-id-missing", "download-plugin-history-unavailable",
                        "download-plugin-worker-unavailable") if failure in history_failures)
                else:
                    reason = "download-unattributed"
            else:
                reason = ("download-file-not-ready" if completed else
                          "download-incomplete" if candidates or progress or partial or plugin_records
                          else "download-event-missing")
            raise PluginDownloadError(reason, candidates=max(len(set(candidates) | set(progress)), len(plugin_records)),
                completed=completed, files=len(files), receivedBytes=peak_bytes,
                limitSeconds=self.maximum_download_seconds if total_timeout else self.timeout)
        except PluginDownloadError as exc:
            if not exc.reason.startswith("download-button-"):
                self.log_failure(video_id, "download-error", exc)
            raise
        except OSError:
            error = PluginDownloadError("download-file-io-error")
            self.log_failure(video_id, "download-error", error)
            raise error from None
        finally:
            self.capture = None
            if armed and not archived:
                # An extension can start a timed-out download after the next click.
                self.clicks_blocked = not safe_to_continue
            if archived or not armed:
                try:
                    attempt.rmdir()
                except OSError:
                    pass


def collect_video_pages(page, payloads: List[Dict[str, Any]],
                        pages: Dict[int, Dict[str, Any]], args, product=None, *, check_detail=None) -> Dict[str, Any]:
    exhausted = False
    reason = ""
    downloads = getattr(args, "plugin_downloads", None)
    repair_ids = getattr(args, "repair_video_ids", None)
    guard = check_detail or (lambda: check_risk(page))
    while True:
        guard()
        collected = merge_videos(payloads)
        count = len(collected)
        totals = [p["total"] for p in pages.values() if p["total"] is not None]
        total = max(totals) if totals else None
        contiguous = bool(pages) and sorted(pages) == list(range(1, max(pages) + 1))
        if downloads is not None and contiguous and product is not None:
            current = merge_videos([pages[max(pages)]["payload"]])
            wanted_ids = repair_ids if repair_ids is not None else {str(v["content_id"]) for v in collected[:args.videos]}
            downloads.download_page(page, current, wanted_ids, product)
            if repair_ids is not None and all(downloads.verified_file_exists(downloads.verified / f"{vid}.mp4")
                                              for vid in repair_ids):
                break
        if (repair_ids is None or not getattr(args, "repair_all_pages", True)) and count >= args.videos:
            exhausted = contiguous and total is not None and count == total
            break
        if not contiguous:
            reason = "未收到有效的视频首页响应"
            break
        if total == count == 0:
            exhausted = True
            break

        # 接口计数达到当前条数时，可用的下一页仍优先于计数。
        button = video_next_button(page)
        for _ in range(args.video_scroll):
            if button is not None:
                break
            page.evaluate("() => window.scrollBy(0, Math.max(200, innerHeight * 0.7))")
            page.wait_for_timeout(500)
            guard()
            button = video_next_button(page)
        if button is None:
            exhausted = total is not None and count >= total
            reason = "" if exhausted else "未找到唯一的视频下一页按钮"
            break
        disabled = (button.get_attribute("aria-disabled") == "true"
                    or "pagination-disabled" in (button.get_attribute("class") or "")
                    or button.locator("button:disabled").count() > 0)
        if disabled:
            exhausted = total is None or count >= total
            reason = "" if exhausted else f"分页已结束，但只取得 {count}/{total} 条视频"
            break

        expected = max(pages) + 1
        before = count
        try:
            button.scroll_into_view_if_needed(timeout=10000)
            human_delay(1.5, 0.4)
            guard()
            button.click(timeout=10000)
            deadline = time.monotonic() + args.video_page_timeout
            while expected not in pages and time.monotonic() < deadline:
                page.wait_for_timeout(400)
                guard()
        except PWTimeoutError:
            reason = f"第 {expected} 页点击超时"
            break
        if expected not in pages:
            reason = f"第 {expected} 页未收到有效响应"
            break
        count = len(merge_videos(payloads))
        log(f"      [视频] 第 {expected} 页，去重后 {count} 条，目标 {args.videos} 条")
        if count <= before:
            reason = f"第 {expected} 页没有新增视频，停止以避免重复翻页"
            break

    collected = merge_videos(payloads)
    guard()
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
    stop_signal = None
    header: Dict[str, Any] = {}
    owns_page = page is None
    if owns_page:
        page = context.new_page()

    def diagnostic_stage(stage):
        if os.environ.get("BUYIN_PLUGIN_DIAGNOSTICS") == "1":
            log(f"      [详情阶段] {product['product_id']} {stage}")

    def on_response(resp):
        nonlocal stop_signal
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
        if data.get("st", 0) not in (0, "0") or data.get("code", 0) not in (0, "0"):
            signal = platform_stop_signal(str(data.get("msg") or data.get("message") or ""),
                                           "商品详情接口", data.get("code"), data.get("st"))
            stop_signal = prefer_stop_signal(stop_signal, signal)
            api_errors.append(str(signal or "商品详情接口返回业务错误"))
            return
        model = pick(data, "data", "model") or {}
        if "sale_content_data" not in model:
            core.append(data)
            return
        params = video_request_params(resp, product["promotion_id"])
        content = model["sale_content_data"]
        if params is None or not isinstance(content, dict):
            return
        if content.get("code", 0) not in (0, "0"):
            signal = platform_stop_signal(str(content.get("msg") or content.get("message") or ""),
                                           "商品视频接口", content.get("code"))
            stop_signal = prefer_stop_signal(stop_signal, signal)
            api_errors.append(str(signal or "商品视频接口返回业务错误"))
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
        videos.append(data)
        video_pages[page_no] = {"total": total, "payload": data}

    def check_detail():
        if isinstance(stop_signal, RiskControl):
            raise stop_signal
        check_risk(page)
        if stop_signal is not None:
            raise stop_signal

    page.on("response", on_response)
    try:
        diagnostic_stage("开始导航")
        page.goto(DETAIL_URL.format(pid=product["promotion_id"]),
                  wait_until="domcontentloaded", timeout=60000)
        diagnostic_stage("DOM 已加载")
        try:
            page.wait_for_load_state("networkidle", timeout=30000)
        except PWTimeoutError:
            pass
        page.wait_for_timeout(2000)
        diagnostic_stage("开始检查页面与读取商品头部")
        check_detail()

        # 有些商品不在接口的 product_infos 里，价格/佣金率从页面头部兜底读
        header = read_detail_header(page)

        diagnostic_stage("开始切换带货内容")

        wait_for_text(page, "带货数据", timeout_s=25)
        check_detail()
        if click_tab_with_retry(page, "带货内容"):
            human_delay(2.2, 0.9)
        check_detail()
        diagnostic_stage("开始切换视频")
        if click_tab_with_retry(page, "视频"):
            deadline = time.time() + 20
            while time.time() < deadline and not videos:
                page.wait_for_timeout(800)
                check_detail()
        check_detail()

        diagnostic_stage(f"开始处理视频，共 {len(videos)} 个响应")

        collection = collect_video_pages(page, videos, video_pages, args, product, check_detail=check_detail)
        check_detail()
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
        if isinstance(stop_signal, RiskControl):
            raise stop_signal
        check_risk(page)
        if stop_signal is not None:
            raise stop_signal
        return page.url == snapshot["url"] and page.evaluate("() => performance.timeOrigin") == snapshot["document"]

    actual_page = snapshot["current"]
    expected = None
    response_items = None
    stop_signal = None
    remaining = set(wanted)

    def on_response(response):
        nonlocal response_items, stop_signal
        if expected is None or DETAIL_API not in response.url:
            return
        params = video_request_params(response, product["promotion_id"])
        if params is None or str(params.get("page_no")) != str(expected):
            return
        try:
            data = response.json()
        except (ValueError, PWError):
            return
        if not isinstance(data, dict):
            return
        if any(data.get(key, 0) not in (0, "0") for key in ("st", "code")):
            signal = platform_stop_signal(str(data.get("msg") or data.get("message") or ""),
                                           f"原视频翻页接口 第 {expected} 页", data.get("code"), data.get("st"))
            stop_signal = prefer_stop_signal(stop_signal, signal)
            return
        content = pick(data, "data", "model", "sale_content_data")
        if not isinstance(content, dict):
            return
        if content.get("code", 0) not in (0, "0"):
            signal = platform_stop_signal(str(content.get("msg") or content.get("message") or ""),
                                           f"原视频翻页接口 第 {expected} 页", content.get("code"))
            stop_signal = prefer_stop_signal(stop_signal, signal)
            return
        if isinstance(content.get("content_list"), list):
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
                    raise PluginDownloadError("detail-document-changed")
                step = 1 if target > actual_page else -1
                number = actual_page + step
                button = video_page_button(page, "next" if step == 1 else "prev")
                if button is None or (button.get_attribute("aria-disabled") == "true"
                                      or "pagination-disabled" in (button.get_attribute("class") or "")
                                      or button.locator("button:disabled").count() > 0):
                    raise PluginDownloadError("detail-pager-unavailable", pageNumber=number)
                button.scroll_into_view_if_needed(timeout=10000)
                human_delay(1.5, 0.4)
                if not same_document():
                    raise PluginDownloadError("detail-document-changed")
                expected, response_items = number, None
                button.click(timeout=10000)
                deadline = time.monotonic() + args.video_page_timeout
                while response_items is None and time.monotonic() < deadline and same_document():
                    page.wait_for_timeout(200)
                if not same_document():
                    raise PluginDownloadError("detail-document-changed")
                if response_items is None:
                    raise PluginDownloadError("detail-page-response-missing", pageNumber=number)
                if page_ids(response_items) != page_ids(pages.get(number, [])):
                    raise PluginDownloadError("detail-page-content-changed", pageNumber=number)
                actual_page, expected = number, None
                if hasattr(downloads, "notify_page_changed"):
                    downloads.notify_page_changed(page, f"detail-pagination:{number}")
            if not same_document():
                raise PluginDownloadError("detail-document-changed")
            if len(pages) > 1:
                # The response can arrive before the new cards render.
                deadline = time.monotonic() + args.video_page_timeout
                while not any(downloads.card_for_video(page, str(item["content_id"]),
                                                       str(item.get("content_title") or "").strip()).count() == 1
                              for item in items if str(item["content_id"]) in ids):
                    if time.monotonic() >= deadline:
                        raise PluginDownloadError("detail-page-cards-not-visible", pageNumber=target)
                    page.wait_for_timeout(200)
                if not same_document():
                    raise PluginDownloadError("detail-document-changed")
            downloads.download_page(page, items, ids, product)
            remaining.difference_update(ids)
    except (ValueError, PWTimeoutError) as exc:
        same_document()
        code = exc.reason if isinstance(exc, PluginDownloadError) else "detail-pagination-unconfirmed"
        status = exc.status if isinstance(exc, PluginDownloadError) else {}
        log(f"      [插件翻页] {product['product_id']} 在原详情中停止下载 reason={code}")
        for video_id in sorted(remaining):
            downloads.report_failure(str(product['product_id']), video_id, code, **status)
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
    p.add_argument("--risk-wait", type=float, default=90.0, help=argparse.SUPPRESS)  # Retained for old launch commands.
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
            page = context.new_page()
            log("[浏览器] 复用已打开的 Chrome 登录态，新建采集标签页")
        else:
            PROFILE_DIR.mkdir(parents=True, exist_ok=True)
            context = pw.chromium.launch_persistent_context(
                str(PROFILE_DIR), channel="chrome", headless=args.headless,
                viewport=None, slow_mo=60,
                args=["--disable-popup-blocking", "--start-maximized", "--remote-debugging-port=0"],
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

            for idx, product in enumerate(todo, 1):
                log(f"  ({idx}/{len(todo)}) {product['name'][:24]}  id={product['promotion_id']}")
                got = fetch_product(context, product, args)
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
        except (RiskControl, PlatformRetryRequired) as exc:
            log(f"[暂停] {exc}。已保存的进度不变，请确认平台恢复后手动续采。")
            return 2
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
