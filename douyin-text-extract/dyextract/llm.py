"""可选的 LLM 加工：生成「优化朗读版」与「精简浓缩版」。

隐私优先设计：默认不启用；只有显式加 --polish 且配置了
OPENAI_API_KEY 时，才把口播原文发送到用户自配的 OpenAI 兼容端点
（可用本地模型服务）。未启用时成品对应区块为占位说明。
"""
from __future__ import annotations

import json
import os
import urllib.request

OPT_MARK = "===优化朗读版==="
BRIEF_MARK = "===精简浓缩版==="

_SYSTEM = "你是短视频文案编辑，擅长把口播原文整理成更适合朗读和传播的版本。"
_USER_TMPL = """下面是一段抖音视频的口播原文。请基于原文生成两个版本，严格遵守：不新增原文没有的事实、数据或结论；优化朗读版只调整断句、气口与流畅度，保持原意与口语风格；精简浓缩版只压缩提炼，保留关键信息点（产品、参数、价格、结论）。

口播原文：
{original}

请严格按以下格式输出：
{opt}
（内容）
{brief}
（内容）"""


class PolishError(Exception):
    """LLM 加工失败。"""


def polish(original: str) -> tuple[str, str]:
    """返回 (优化朗读版, 精简浓缩版)。"""
    base_url = os.environ.get("OPENAI_BASE_URL", "https://api.openai.com/v1")
    api_key = os.environ.get("OPENAI_API_KEY", "")
    model = os.environ.get("OPENAI_MODEL", "gpt-4o-mini")
    if not api_key:
        raise PolishError(
            "启用了 --polish 但未配置 OPENAI_API_KEY（可同时配置 OPENAI_BASE_URL / OPENAI_MODEL）"
        )
    body = json.dumps(
        {
            "model": model,
            "messages": [
                {"role": "system", "content": _SYSTEM},
                {
                    "role": "user",
                    "content": _USER_TMPL.format(
                        original=original, opt=OPT_MARK, brief=BRIEF_MARK
                    ),
                },
            ],
            "temperature": 0.3,
        }
    ).encode()
    req = urllib.request.Request(
        f"{base_url.rstrip('/')}/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            data = json.loads(resp.read().decode())
        content = data["choices"][0]["message"]["content"]
    except Exception as e:
        raise PolishError(f"LLM 调用失败：{e}") from e
    i, j = content.find(OPT_MARK), content.find(BRIEF_MARK)
    if i == -1 or j == -1 or j < i:
        return content.strip(), ""
    return (
        content[i + len(OPT_MARK): j].strip(),
        content[j + len(BRIEF_MARK):].strip(),
    )
