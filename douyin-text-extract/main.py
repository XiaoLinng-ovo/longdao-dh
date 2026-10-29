#!/usr/bin/env python3
"""抖音口播文案提取 CLI —— 「智能文案提取」技能的代码实现。

从任意目录运行均可：
    python3 main.py "<分享链接或整段分享文本>"
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from dyextract.cli import main

if __name__ == "__main__":
    raise SystemExit(main())
