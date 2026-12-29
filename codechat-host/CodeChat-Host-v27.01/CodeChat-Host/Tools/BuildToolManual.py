#!/usr/bin/env python3
"""构建期把 CodeChat 手册按 UTF-8 明文写入内嵌 .t 资源；运行时只读内存。"""
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / 'BuildSources' / 'ToolManual.txt'
OUTPUT = ROOT / 'Payload' / 'ToolManual.t'


def main():
    data = SOURCE.read_bytes()
    data.decode('utf-8')  # 构建期确认是合法 UTF-8。
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_bytes(data)
    print(f'Plain UTF-8 tool manual embedded resource generated: {OUTPUT.name}, {len(data)} bytes')


if __name__ == '__main__':
    main()
