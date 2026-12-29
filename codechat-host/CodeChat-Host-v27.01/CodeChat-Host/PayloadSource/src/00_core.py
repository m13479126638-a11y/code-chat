# 启动哨兵：进程开始执行即落盘（诊断双击闪退——无 boot.log = Python 启动器未运行本文件）
# 数据根目录锚定CodeChat程序目录(安全闭环: 终端监禁树/自保护锚点/避开漫游同步盘, 不放 %APPDATA%)
import os as _os, sys as _sys, time as _time
try:
    _bd = _os.environ.get('CODECHAT_HOST_DIR') or _os.path.dirname(_os.path.abspath(__file__))
    _root = _os.path.abspath(_os.environ.get('CODECHAT_HOME') or _os.path.join(_bd, 'codechat'))
    _os.makedirs(_root, exist_ok=True)
    with open(_os.path.join(_root, 'boot.log'), 'a', encoding='utf-8') as _bf:
        _bf.write('BOOT %s | Python %s | %s\n' % (_time.strftime('%Y-%m-%d %H:%M:%S'), _sys.version.split()[0], _sys.executable))
except Exception:
    pass

import json
import locale
import os
import platform
import ast
import hashlib
import queue
import random
import re
import secrets
import shlex
import signal
import shutil
import socket
import urllib.request
import zipfile
import string
import subprocess
import sys
import threading
import time
import traceback
import tempfile
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

def _is_disconnect_error(exc):
    """客户端/代理主动断开连接产生的异常（不视为服务故障）：
    BrokenPipe、ConnectionReset(Win 10054)、ConnectionAborted(Win 10053)、读写超时、连接被本端/对端关闭。"""
    if isinstance(exc, (ConnectionError, BrokenPipeError, TimeoutError)):
        return True
    if isinstance(exc, OSError):
        win = getattr(exc, 'winerror', None)
        if win in (53, 995, 10053, 10054, 10057, 10058):
            return True
        if exc.errno in (32, 53, 104, 103, 110):
            return True
    return False


class _QuietThreadingHTTPServer(ThreadingHTTPServer):
    """内部回环 HTTP 服务基类：浏览器关页、心跳取消、SSE 中止、Node 插件断连等静默丢弃，
    不再向 stderr 打印整段 socketserver 堆栈（否则宿主控制台会显示 [ERROR] [Python] Exception occurred）。"""
    daemon_threads = True

    def handle_error(self, request, client_address):
        exc = sys.exc_info()[1]
        if _is_disconnect_error(exc):
            return
        super().handle_error(request, client_address)

VERSION = '27.01'
SERVICE_NAME = 'CodeChat'
DISCOVERY_PORTS = list(range(8765, 8776))

if os.environ.get('CODECHAT_HOST_DIR'):
    BASE_DIR = os.path.abspath(os.environ['CODECHAT_HOST_DIR'])
elif getattr(sys, 'frozen', False):
    BASE_DIR = os.path.dirname(sys.executable)
else:
    BASE_DIR = os.path.dirname(os.path.abspath(__file__))

HOST_INSTANCE_ID = os.environ.get('CODECHAT_RUN_ID') or os.environ.get('CODECHAT_HOST_INSTANCE', '')  # 纯运行标识（llama 归属）
HOST_CREDENTIAL = os.environ.get('CODECHAT_CREDENTIAL', '')  # EXE 内嵌固定通讯凭证
HOST_MANAGED = bool(HOST_CREDENTIAL)
HOST_STOP_EVENT = threading.Event()
HOST_STOPPING = False
HTTPD_INSTANCE = None

# ---------- 数据根目录: 程序目录\codechat（监禁树内，不放 %APPDATA%） ----------
# 安全闭环: 数据与程序同树 → 终端监禁边界/CORE_SELF 存储位置特征天然覆盖;
# 且避开漫游同步/备份软件对 %APPDATA% 的收集面。
# 布局:
#   codechat\
#     ├─ core_config.json / core_log.txt / boot.log                 CodeChat配置与日志
#     ├─ users\<uidHash>\account.json                               UID 全局语言、名称与 AI 头像
#     ├─ users\<uidHash>\profiles\<profileHash>\                   当前用户名独立档案
#     │   ├─ frontend_config.json / chats_index.json
#     │   ├─ chat\<sid>\<sid>.json / uploads\<sid>\
#     │   └─ data\exec\<sid>\
#     ├─ data\plugin\ / data\plugin_runtime\                         插件与运行区
#     └─ agent\                                                      AI 本地工作区
AGENT_ROOT = os.path.abspath(os.environ.get('CODECHAT_HOME') or os.path.join(BASE_DIR, 'codechat'))
AGENT_DATA_DIR = AGENT_ROOT                      # CodeChat全局配置与日志仍位于此根目录
try:
    os.makedirs(AGENT_ROOT, exist_ok=True)
except OSError:
    pass

# ---------- UID 账户与用户名档案 ----------
# 壳端在代理请求时注入经访问控制验证的 X-CodeChat-UID；浏览器发来的同名头会被壳端移除。
_REQUEST_SCOPE = threading.local()
_ACCOUNT_LOCK = threading.RLock()


def _bind_request_scope(handler):
    uid = str(handler.headers.get('X-CodeChat-UID') or '').strip().lower()
    if HOST_MANAGED and not re.fullmatch(r'[0-9a-f]{64}', uid):
        return False
    _REQUEST_SCOPE.uid = uid
    _REQUEST_SCOPE.account = _account_state_load(uid) if uid else None
    return True


def _clean_user_name(value):
    name = str(value or '').strip()
    if not name:
        raise ValueError('user name cannot be empty')
    if len(name) > 32 or any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise ValueError('user name must be 1-32 printable characters')
    return name


def _clean_language_code(value):
    code = str(value or '').strip()
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,24}', code or ''):
        raise ValueError('invalid language code')
    return code


def _account_state_load(uid=None):
    state = {'currentName': 'User', 'language': 'zh', 'replyLang': 'zh', 'aiAvatar': ''}
    uid = _REQUEST_SCOPE.uid if uid is None else uid
    if not uid:
        return state
    path = os.path.join(AGENT_ROOT, 'users', uid, 'account.json')
    try:
        with open(path, 'r', encoding='utf-8') as f:
            saved = json.load(f)
        if isinstance(saved, dict):
            try:
                state['currentName'] = _clean_user_name(saved.get('currentName') or 'User')
                state['language'] = _clean_language_code(saved.get('language') or 'zh')
                state['replyLang'] = _clean_language_code(saved.get('replyLang') or 'zh')
                avatar = saved.get('aiAvatar') or ''
                if isinstance(avatar, str) and len(avatar) <= 2 * 1024 * 1024:
                    state['aiAvatar'] = avatar
            except (TypeError, ValueError):
                pass
    except (OSError, ValueError, TypeError):
        pass
    return state


def _account_state_save(changes):
    uid = getattr(_REQUEST_SCOPE, 'uid', '')
    if not uid:
        raise ValueError('managed UID is required')
    if not isinstance(changes, dict):
        raise ValueError('account state must be an object')
    with _ACCOUNT_LOCK:
        state = _account_state_load(uid)
        for key in ('currentName', 'language', 'replyLang', 'aiAvatar'):
            if key not in changes:
                continue
            value = changes[key]
            if key == 'currentName':
                state[key] = _clean_user_name(value)
            elif key in ('language', 'replyLang'):
                state[key] = _clean_language_code(value)
            else:
                if not isinstance(value, str) or len(value) > 2 * 1024 * 1024:
                    raise ValueError('AI avatar must be a data URL within 2MiB')
                if value and not re.match(r'^data:image/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$', value):
                    raise ValueError('AI avatar must be a PNG, JPEG or WebP data URL')
                state[key] = value
        state['updatedAt'] = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        path = os.path.join(AGENT_ROOT, 'users', uid, 'account.json')
        _atomic_write(path, json.dumps(state, ensure_ascii=False, indent=2))
        _REQUEST_SCOPE.account = state
        return state


def _request_data_root():
    uid = getattr(_REQUEST_SCOPE, 'uid', '')
    if not uid:
        return AGENT_ROOT
    account = getattr(_REQUEST_SCOPE, 'account', None) or _account_state_load(uid)
    profile = hashlib.sha256((uid + '\0' + account['currentName'].casefold()).encode('utf-8')).hexdigest()[:32]
    return os.path.join(AGENT_ROOT, 'users', uid, 'profiles', profile)


def _frontend_config_path():
    return os.path.join(_request_data_root(), 'frontend_config.json')


def _chat_index_path():
    return os.path.join(_request_data_root(), 'chats_index.json')


def _session_chat_dir(sid):
    return os.path.join(_request_data_root(), 'chat', sid)


def _session_exec_dir(sid):
    return os.path.join(_request_data_root(), 'data', 'exec', sid)

CONFIG_PATH = os.path.join(AGENT_DATA_DIR, 'core_config.json')
DEFAULT_WORKSPACE = os.path.join(AGENT_ROOT, 'agent')
DEFAULT_LOG_FILE = os.path.join(AGENT_DATA_DIR, 'core_log.txt')
LOG_MAX_BYTES = 5 * 1024 * 1024
# 会话记录体积可能较大(含完整聊天流水), 单独放宽 body 上限
AGENT_DATA_MAX_BYTES = 40 * 1024 * 1024

# EPIP 插件目录与运行区（扫描不执行，启用不自动执行）——位于数据根 codechat 内
PLUGIN_DIR = os.path.join(AGENT_ROOT, 'data', 'plugin')
PLUGIN_RUNTIME_DIR = os.path.join(AGENT_ROOT, 'data', 'plugin_runtime')
LLAMA_CMD_DIR = os.path.join(AGENT_ROOT, 'data', 'cmd')   # main.cmd / vision.cmd / audio.cmd 严格名称
PLUGIN_WORKSPACE_ROOT = os.path.join(DEFAULT_WORKSPACE, 'plugins')


# 启动即确保必要目录存在（减少用户手动创建）
for _d in (PLUGIN_DIR, PLUGIN_RUNTIME_DIR, LLAMA_CMD_DIR,
           DEFAULT_WORKSPACE, os.path.join(DEFAULT_WORKSPACE, 'temp')):
    try:
        os.makedirs(_d, exist_ok=True)
    except OSError:
        pass

