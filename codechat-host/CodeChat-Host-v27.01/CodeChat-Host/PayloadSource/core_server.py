# -*- coding: utf-8 -*-
"""CodeChat 核心服务 v27.01（模块化构建）
唯一入口：将 src/ 下按序号排列的分片按顺序拼接后执行，行为与单文件版一致。
直接运行 python core_server.py 即可；multiprocessing spawn 语义不变。"""
import os as _os
import sys as _sys

_HERE = _os.path.dirname(_os.path.abspath(__file__))
_SRC = _os.path.join(_HERE, 'src')

if not _os.path.isdir(_SRC):
    _sys.stderr.write('[core] 缺少 src/ 源码目录，请检查安装包完整性。\n')
    _sys.exit(1)

_chunks = []
for _name in sorted(_os.listdir(_SRC)):
    if _name.endswith('.py'):
        with open(_os.path.join(_SRC, _name), 'rb') as _fp:
            _chunks.append(_fp.read().decode('utf-8'))
if not _chunks:
    _sys.stderr.write('[core] src/ 目录中没有源码分片。\n')
    _sys.exit(1)

exec(compile('\n'.join(_chunks), _os.path.join(_HERE, 'core_server.py'), 'exec'), globals())
