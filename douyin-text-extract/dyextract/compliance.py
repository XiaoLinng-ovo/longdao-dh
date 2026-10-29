"""违禁 / 敏感词扫描（技能固定区块之一）。

规则引擎，仅作通用合规参考，不代表任何平台官方审核意见。
RULES 中每条为正则（中文无词边界，用常见搭配做负向预查降误报）。
"""
from __future__ import annotations

import re
from dataclasses import dataclass

RULES: list[tuple[str, list[str]]] = [
    ("医疗健康功效", [r"血压", r"治疗", r"疗效", r"医疗器械", r"降糖", r"降压", r"抗癌", r"消炎", r"壮阳"]),
    (
        "绝对化 / 夸大用语",
        [
            r"最好", r"最强", r"最佳", r"最优", r"最低", r"最高",
            r"第一(?!(次|天|步|时间|印象|眼|版|集|章|节|反应|选择))",
            r"唯一", r"独家", r"首选", r"全球领先", r"业界领先", r"行业领先",
            r"遥遥领先", r"国家级", r"顶级", r"极致", r"史上最", r"销量第一",
        ],
    ),
    ("金融收益承诺", [r"稳赚", r"保本", r"高收益", r"无风险"]),
]


@dataclass
class Finding:
    category: str
    phrase: str
    context: str


def scan(text: str) -> list[Finding]:
    """扫描文本，每类每个短语只报告第一处（附上下文）。"""
    findings: list[Finding] = []
    for category, patterns in RULES:
        for pattern in patterns:
            m = re.search(pattern, text)
            if not m:
                continue
            s, e = max(0, m.start() - 12), min(len(text), m.end() + 12)
            findings.append(Finding(category, m.group(0), text[s:e]))
    return findings
