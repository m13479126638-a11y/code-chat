
# ============================================================
# 当前会话记录存储布局（详见顶部 AGENT_ROOT 注释）
#   codechat/chat/<sessionId>/<sessionId>.json       完整会话快照
#   codechat/chat/<sessionId>/<sessionId>.log.txt    最近 500 条可读流水（不作导出数据源）
#   codechat/data/exec/<sessionId>/                  terminal 指令完整输出
#   codechat/chats_index.json                        当前会话索引
# ============================================================
_SESSION_ID_RE = re.compile(r'^[A-Za-z0-9_\-]{1,64}$')


def _sanitize_session_id(sid):
    """会话 id 白名单校验, 防路径穿越; 非法返回 None。"""
    sid = str(sid or '').strip()
    return sid if _SESSION_ID_RE.match(sid) else None


def _chat_json_path(sid):
    return os.path.join(_session_chat_dir(sid), sid + '.json')


def _chat_txt_path(sid):
    return os.path.join(_session_chat_dir(sid), sid + '.log.txt')


def _atomic_write(path, text):
    """唯一临时文件 + 原子替换：兼顾崩溃安全与同路径并发写。"""
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = '%s.%s.%s.tmp' % (path, os.getpid(), secrets.token_hex(4))
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            f.write(text)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass


def _load_chat_index():
    try:
        with open(_chat_index_path(), 'r', encoding='utf-8') as f:
            data = json.load(f)
        if isinstance(data, list):
            return data
    except Exception:
        pass
    return []


def _save_chat_index(items):
    """索引写入失败必须向上返回，不能让调用方伪报保存／删除成功。"""
    _atomic_write(_chat_index_path(), json.dumps(items, ensure_ascii=False))


# ============================================================
# API 密钥密码器——前端上传的 密码器.py 算法原样内置
# 密文(Base36)存本机配置；解密密钥(Base16 8位)只存浏览器；分离存储。
# ============================================================
import os
import base64
import hashlib
import hmac
import sys

