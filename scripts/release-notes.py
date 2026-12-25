#!/usr/bin/env python3
"""从 CHANGELOG.md 提取某个版本的 release notes。

v0.9.8 的 tag 合并了 0.9.2–0.9.8 七个版本（中间没有单独 tag），
所以该版本把这几节一起输出；其余版本只输出自己的那一节。
"""
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CHANGELOG = ROOT / "CHANGELOG.md"

FOOTER = """
---

**Install**
- VS Code Marketplace: https://marketplace.visualstudio.com/items?itemName=cinsight.insight-c
- Open VSX (Cursor / VS Code forks): https://open-vsx.org/extension/cinsight/code-insight
- Offline VSIX: download the asset attached to this release (published versions only).

**安装**
- VS Code Marketplace：https://marketplace.visualstudio.com/items?itemName=cinsight.insight-c
- Open VSX（Cursor / VS Code 分支）：https://open-vsx.org/extension/cinsight/code-insight
- 离线 VSIX：下载本 Release 附件（仅已发布到市场的版本）。
"""


def sections(text: str) -> dict[str, str]:
    """返回 version -> 该版本段落（含 `## x.y.z` 标题行）。"""
    result: dict[str, str] = {}
    current: str | None = None
    buf: list[str] = []
    for line in text.splitlines():
        m = re.match(r"^##\s+(\d+\.\d+\.\d+)\b", line)
        if m:
            if current is not None:
                result[current] = "\n".join(buf).strip() + "\n"
            current = m.group(1)
            buf = [line]
        elif current is not None:
            buf.append(line)
    if current is not None:
        result[current] = "\n".join(buf).strip() + "\n"
    return result


def notes(version: str) -> str:
    all_sections = sections(CHANGELOG.read_text(encoding="utf-8"))
    parts: list[str] = []
    if version == "0.9.8":
        # 0.9.2–0.9.7 未单独打 tag，合并进 0.9.8 的 release notes。
        for v in ["0.9.8", "0.9.7", "0.9.6", "0.9.5", "0.9.4", "0.9.3", "0.9.2"]:
            if v in all_sections:
                parts.append(all_sections[v])
    else:
        if version in all_sections:
            parts.append(all_sections[version])
    if not parts:
        parts.append(f"## {version}\n\nSee the repository history for the changes in this release.\n")
    return "\n".join(parts).strip() + "\n" + FOOTER


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: release-notes.py <version>")
    print(notes(sys.argv[1]))
