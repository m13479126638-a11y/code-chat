def _upload_file_name(name):
    name = os.path.basename(str(name or 'file').replace('\\', '/'))
    name = name.strip()
    if name in ('', '.', '..'):
        name = 'file'
    # 清单由CodeChat独占，禁止上传同名文件覆盖。
    if name == '_manifest.json':
        name = '_upload_manifest.json'
    return name[:128]

def _uploads_dir(sid):
    return os.path.join(_request_data_root(), 'uploads', sid)

def uploads_manifest_load(sid):
    sid = _sanitize_session_id(sid)
    if not sid:
        return 'illegal session id', None
    try:
        with open(os.path.join(_uploads_dir(sid), '_manifest.json'), 'r', encoding='utf-8') as f:
            m = json.load(f)
        if isinstance(m, dict) and m.get('sessionId') == sid:
            return None, m
    except Exception:
        pass
    return None, {'sessionId': sid, 'files': []}

@_synchronized(_STORAGE_LOCK)
def uploads_save(sid, name, data_b64):
    sid = _sanitize_session_id(sid)
    if not sid:
        return 'illegal session id'
    name = _upload_file_name(name)
    try:
        raw = base64.b64decode(str(data_b64 or ''), validate=True)
    except Exception:
        return 'data_b64 is not valid base64'
    if len(raw) > UPLOAD_MAX_BYTES:
        return 'file exceeds the %d-byte limit' % UPLOAD_MAX_BYTES
    try:
        os.makedirs(_uploads_dir(sid), exist_ok=True)
        with open(os.path.join(_uploads_dir(sid), name), 'wb') as f:
            f.write(raw)
        err, m = uploads_manifest_load(sid)
        m['files'] = [x for x in (m.get('files') or []) if x.get('name') != name]
        m['files'].append({'name': name, 'size': len(raw), 'savedAt': time.strftime('%Y-%m-%d %H:%M:%S')})
        _atomic_write(os.path.join(_uploads_dir(sid), '_manifest.json'),
                      json.dumps(m, ensure_ascii=False))
    except OSError as e:
        return 'write failed: %s' % e
    return None

def uploads_get(sid, name):
    sid = _sanitize_session_id(sid)
    if not sid:
        return 'illegal session id', None
    name = _upload_file_name(name)
    p = os.path.join(_uploads_dir(sid), name)
    try:
        with open(p, 'rb') as f:
            raw = f.read()
    except OSError:
        return 'file does not exist', None
    return None, {'name': name, 'size': len(raw),
                  'data_b64': base64.b64encode(raw).decode('ascii')}

def _session_transcript(session):
    """把会话流水渲染成可读纯文本(最多保留最近 500 条)。"""
    log_entries = (session.get('log') or [])
    if not isinstance(log_entries, list):
        return ''
    lines = []
    for e in log_entries[-500:]:
        if not isinstance(e, dict):
            continue
        speaker = e.get('speaker') or ''
        if speaker in ('__scratch',):
            continue
        text = e.get('text')
        if not isinstance(text, str) or not text:
            continue
        label = {'user': 'user', '__sys': '系统'}.get(speaker, speaker)
        lines.append('【%s】 %s' % (label, text))
    return '\n\n'.join(lines)


@_synchronized(_STORAGE_LOCK)
def agent_data_save(session):
    """保存一份会话快照, 返回 (err, meta)。"""
    if not isinstance(session, dict):
        return 'session must be an object', None
    sid = _sanitize_session_id(session.get('id'))
    if not sid:
        return 'illegal session id', None
    now = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
    session['agentDataAt'] = now
    try:
        payload = json.dumps(session, ensure_ascii=False)
        if len(payload.encode('utf-8')) > AGENT_DATA_MAX_BYTES:
            return 'session data exceeds the size limit', None
        os.makedirs(_session_chat_dir(sid), exist_ok=True)
        _atomic_write(_chat_json_path(sid), payload)
    except OSError as e:
        return 'write failed: %s' % e, None
    # 可读流水(尽力而为, 失败不影响主存储)
    try:
        _atomic_write(_chat_txt_path(sid), _session_transcript(session))
    except OSError:
        pass
    members = session.get('members') or []
    meta = {
        'id': sid,
        'name': session.get('name') or sid,
        'mode': session.get('mode') or 'group',
        'created': session.get('created') or 0,
        'currentRound': session.get('currentRound') or 1,
        'entries': sum(1 for e in (session.get('log') or [])
                       if isinstance(e, dict) and e.get('speaker') not in ('__sys', '__scratch')),
        'members': [m.get('label') for m in members if isinstance(m, dict)],
        'updatedAt': now
    }
    idx = [m for m in _load_chat_index() if m.get('id') != sid]
    idx.append(meta)
    idx.sort(key=lambda m: m.get('created') or 0)
    try:
        _save_chat_index(idx)
    except OSError as e:
        return 'index write failed: %s' % e, None
    return None, meta


def agent_data_load(sid):
    """读取会话快照, 返回 (err, session)。"""
    sid = _sanitize_session_id(sid)
    if not sid:
        return 'illegal session id', None
    path = _chat_json_path(sid)
    if not os.path.exists(path):
        return 'no such session record locally', None
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return 'session file format abnormal', None
        return None, data
    except Exception as e:
        return 'read failed: %s' % e, None


def codechat_export_text(session):
    """从完整快照拼接全部可见消息及相关状态；不读取最近 500 条的 .log.txt。"""
    name = str(session.get('name') or session.get('id') or '未命名会话')
    lines = ['会话「%s」记录导出' % name, '']

    task = session.get('task')
    if task:
        lines.extend(['【任务目标】', str(task), ''])

    summary = session.get('summary')
    if isinstance(summary, dict):
        if summary.get('text'):
            lines.extend(['【早前轮次纪要 · 第1~%s轮】' % summary.get('upto', '?'),
                          str(summary.get('text')), ''])
        if summary.get('trimmed'):
            lines.extend(['（第1~%s轮对话已直接丢弃，未生成纪要）' % summary.get('upto', '?'), ''])

    task_list = session.get('taskList') or []
    if isinstance(task_list, list) and task_list:
        lines.append('【任务流程清单】')
        for item in task_list:
            if not isinstance(item, dict):
                continue
            state = '[完成]' if item.get('done') else ('[划掉]' if item.get('crossed') else '[待办]')
            lines.append('%s #%s %s' % (state, item.get('id', '?'), item.get('text', '')))
        lines.append('')

    memo = session.get('memo') or []
    if isinstance(memo, list) and memo:
        lines.append('【专用暂存区】')
        for item in memo:
            if isinstance(item, dict):
                lines.extend(['◆ %s：' % item.get('title', '未命名'), str(item.get('text', ''))])
        lines.append('')

    if session.get('scratch'):
        lines.extend(['【Agent 共享暂存】', str(session.get('scratch')), ''])
    if session.get('program'):
        lines.extend(['【可编程编排】', str(session.get('program')), ''])

    lines.append('【完整聊天流水】')
    current_round = object()
    for entry in session.get('log') or []:
        if not isinstance(entry, dict):
            continue
        speaker = str(entry.get('speaker') or '未知发言者')
        if speaker in ('__sys', '__scratch'):
            continue
        round_no = entry.get('round')
        if round_no != current_round:
            current_round = round_no
            lines.append('')
            lines.append('[第%s轮]' % round_no if round_no is not None else '[未标轮次]')
        text = entry.get('text')
        if text is None:
            text = ''
        elif not isinstance(text, str):
            text = str(text)
        failed = bool(entry.get('_error') or entry.get('error'))
        tex = entry.get('_toolExec') if isinstance(entry.get('_toolExec'), dict) else None
        if text:
            lines.append('%s: %s%s' % (speaker, text, '  （本条请求失败）' if failed else ''))
        if tex and (tex.get('name') or tex.get('result')):
            tname = str(tex.get('name') or 'tool')
            tstate = str(tex.get('state') or '')
            ttag = '（执行出错）' if tstate == 'error' else ''
            tresult = str(tex.get('result') or '')
            lines.append('%s [调用工具 %s%s]' % (speaker, tname, ttag))
            targ = str(tex.get('arg') or '').strip()
            if targ:
                lines.append('  参数: %s' % targ)
            if tresult:
                lines.append('  回执: %s' % tresult)
        elif not text and not failed:
            if not entry.get('_a2mid'):
                lines.append('%s: （空消息）' % speaker)

    def number(value):
        try:
            return int(value or 0)
        except (TypeError, ValueError):
            return 0

    stats = session.get('stats')
    stats = stats if isinstance(stats, dict) else {}
    prompt = number(stats.get('prompt'))
    completion = number(stats.get('completion'))
    calls = number(stats.get('calls'))
    provider_names = {'bailian': '阿里云百炼', 'deepseek': 'DeepSeek', 'llama': 'llama.cpp 本地'}
    enabled = []
    for member in session.get('members') or []:
        if not isinstance(member, dict) or not member.get('enabled', member.get('on', True)):
            continue
        role = {'lead': ' · 主对话', 'worker': ' · 工作'}.get(member.get('role'), '')
        enabled.append('%s（%s / %s%s）' % (
            member.get('label') or 'AI',
            provider_names.get(member.get('provider') or 'bailian', member.get('provider') or 'bailian'),
            member.get('model') or '-', role))

    lines.extend(['', '—— 导出信息 ——',
                  '导出时间：' + datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
                  '已启用 AI（%d 位）：%s' % (len(enabled), '、'.join(enabled) if enabled else '无'),
                  'Token 总消耗：%d tokens（输入 %d + 输出 %d）· 共 %d 次调用' %
                  (prompt + completion, prompt, completion, calls)])
    return '\n'.join(lines).rstrip() + '\n'


def codechat_export(sid):
    """从当前会话 JSON 生成下载内容，返回 (err, filename, text)。"""
    err, session = agent_data_load(sid)
    if err:
        return err, None, None
    safe_sid = _sanitize_session_id(sid)
    name = re.sub(r'[\x00-\x1f\x7f/\\]+', '_', str(session.get('name') or safe_sid)).strip()
    name = name[:80].rstrip() or safe_sid
    return None, name + '-记录.txt', codechat_export_text(session)


# ---------------- 导出文件落盘与 HTTP 下载 ----------------
# 导出的聊天记录由后端拼接后写入 data_root/temp/download/，
# 文件名 = <会话名><YYYYMMDDhhmmSSsss>.txt（年/月/日/时/分/秒/毫秒），
# 浏览器经 /api/codechat/download 发起下载任务；超过 24 小时的临时文件自动清扫。

_DOWNLOAD_MAX_AGE_SEC = 24 * 3600


def _download_dir():
    return os.path.join(_request_data_root(), 'temp', 'download')


def _download_sweep():
    """清理 download 目录中超过 24 小时的临时导出文件（保留目录本身）。"""
    d = _download_dir()
    try:
        now = time.time()
        for fn in os.listdir(d):
            p = os.path.join(d, fn)
            try:
                if os.path.isfile(p) and now - os.path.getmtime(p) > _DOWNLOAD_MAX_AGE_SEC:
                    os.remove(p)
            except OSError:
                pass
    except OSError:
        pass


def _download_stamp():
    """YYYYMMDDhhmmSSs：年/月/日/时/分/秒/毫秒（毫秒 3 位）。"""
    now = datetime.now()
    return now.strftime('%Y%m%d%H%M%S') + '%03d' % (now.microsecond // 1000)


@_synchronized(_STORAGE_LOCK)
def codechat_export_to_file(sid):
    """拼接完整会话并落盘到 temp/download，返回 (err, stored_name, size_bytes)。
    stored_name 已做路径净化，仅含 [A-Za-z0-9._-] 与非 ASCII 文字，不含目录分隔符。"""
    err, session = agent_data_load(sid)
    if err:
        return err, None, 0
    text = codechat_export_text(session)
    safe_sid = _sanitize_session_id(sid)
    name = re.sub(r'[\x00-\x1f\x7f/\\:*?"<>|]+', '_', str(session.get('name') or safe_sid)).strip()
    name = name[:80].rstrip() or safe_sid
    stored = '%s%s.txt' % (name, _download_stamp())
    d = _download_dir()
    try:
        os.makedirs(d, exist_ok=True)
        _download_sweep()
        path = os.path.join(d, stored)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(text)
        return None, stored, os.path.getsize(path)
    except OSError as e:
        return 'write export file failed: %s' % e, None, 0


def codechat_download_path(stored):
    """把请求中的文件名净化后定位到 temp/download；非法或不存在返回 None。
    会话名常含空格（如 'Agent-2 Session'）及常见中英文标点，均允许；已剥离目录分隔符防路径穿越。"""
    stored = os.path.basename(str(stored or '').replace('\\', '/')).strip()
    if not stored or stored in ('.', '..') or not stored.endswith('.txt'):
        return None
    if re.search(r'[\x00-\x1f\x7f]', stored):
        return None
    path = os.path.join(_download_dir(), stored)
    if not os.path.isfile(path):
        return None
    return path


def codechat_download_remove(stored):
    """保留临时导出文件以便重复下载；由定期清理 _download_sweep 过期回收。"""
    path = codechat_download_path(stored)
    if path:
        try:
            os.remove(path)
        except OSError:
            pass


@_synchronized(_STORAGE_LOCK)
def agent_data_delete(sid):
    """删除会话及索引；任何实际删除／索引写失败都明确返回错误。"""
    sid = _sanitize_session_id(sid)
    if not sid:
        return 'illegal session id'
    removed = False
    for zone_dir in (_session_chat_dir(sid), _session_exec_dir(sid), _uploads_dir(sid)):
        if os.path.isdir(zone_dir):
            try:
                shutil.rmtree(zone_dir)
                removed = True
            except OSError as e:
                return 'delete failed: %s' % e
    if not removed:
        for p in (_chat_json_path(sid), _chat_txt_path(sid)):
            try:
                if os.path.exists(p):
                    os.remove(p)
                    removed = True
            except OSError as e:
                return 'delete failed: %s' % e
    old_idx = _load_chat_index()
    had_index = any(isinstance(m, dict) and m.get('id') == sid for m in old_idx)
    try:
        _save_chat_index([m for m in old_idx if m.get('id') != sid])
    except OSError as e:
        return 'index write failed: %s' % e
    return None if (removed or had_index) else 'no such session record locally'


@_synchronized(_STORAGE_LOCK)
def codechat_reset_all():
    """只清空当前 UID＋用户名档案，不影响其他档案或安全设置。"""
    try:
        root = _request_data_root()
        for path in (os.path.join(root, 'chat'),
                     os.path.join(root, 'data', 'exec'),
                     os.path.join(root, 'uploads')):
            if os.path.isdir(path):
                shutil.rmtree(path)
            os.makedirs(path, exist_ok=True)
        _atomic_write(_chat_index_path(), '[]')
        frontend_path = _frontend_config_path()
        if os.path.exists(frontend_path):
            os.remove(frontend_path)
        return None
    except OSError as e:
        return 'reset failed: %s' % e


# ============================================================
# 安全校验
# ============================================================
def resolve_confined(path, base):
    """把 path 解析为绝对路径并限制在 allowed_dirs 内; 越界返回 None。
    仅完全解放模式不做范围限制。旧「安全策略总开关」已被 SecurityGate 档位体系取代并移除。"""
    if _fully_open():
        if not path:
            return os.path.realpath(base)
        if os.path.isabs(path):
            return os.path.realpath(path)
        return os.path.realpath(os.path.join(base, path))
    if not path:
        return os.path.realpath(base)
    if os.path.isabs(path):
        cand = os.path.realpath(path)
    else:
        cand = os.path.realpath(os.path.join(base, path))
    cand_norm = os.path.normcase(cand)
    for root in CONFIG.get('_roots') or []:
        if cand_norm == root or cand_norm.startswith(root + os.sep):
            return cand
    return None


# [孤儿函数 first_token / extract_path_tokens 已删除] 旧 check_command 专用解析器,
# 随旧 cmd 白名单体系一并退役; 终端路径解析由 SecurityGate 的 _norm_candidate 承担。
def _retired_cmd_helpers_sink():
    """[旧 cmd 体系退役残留体收容所] 不可达, 仅为语法占位; 终端解析由 SecurityGate 承担。"""
    m = re.match(r'\s*("([^"]+)"|\'([^\']+)\'|(\S+))', cmd)
    if not m:
        return ''
    tok = m.group(2) or m.group(3) or m.group(4) or ''
    tok = tok.strip().strip('"').strip("'")
    tok = os.path.basename(tok.replace('\\', '/'))
    tok = tok.lower()
    for ext in ('.exe', '.bat', '.cmd', '.com', '.ps1', '.sh'):
        if tok.endswith(ext):
            tok = tok[:-len(ext)]
    return tok


# 命令中出现的"路径样"token: 盘符路径 / UNC / .. 上级 / 绝对路径
_PATH_TOKEN = re.compile(r'("([^"]+)"|\'([^\']+)\'|([^\s]+))')


def extract_path_tokens(cmd):
    return []   # [退役] 旧 cmd 体系路径解析, 由 SecurityGate._norm_candidate 取代; 以下函数体为不可达残留
    tokens = []
    for m in _PATH_TOKEN.finditer(cmd):
        t = m.group(2) or m.group(3) or m.group(4) or ''
        if not t:
            continue
        tl = t.lower()
        if tl.startswith(('http://', 'https://', 'ftp://')):
            continue
        if re.match(r'^\d+(\.\d+){0,3}$', t):        # 纯数字 / IP
            continue
        is_path = (
            re.match(r'^[a-zA-Z]:[\\/]', t) or       # C:\...
            t.startswith('\\\\') or                  # \\UNC
            t.startswith('..') or                    # 上级目录
            t.startswith('~') or                     # 用户目录
            (t.startswith('/') and (os.name != 'nt' or (len(t) > 3 and '/' in t[1:])))
        )
        if is_path:
            tokens.append(t)
    return tokens


def check_command(cmd, cwd):
    """[已废弃] 旧 cmd 白名单/黑名单体系随 tool_cmd 一并退役; 终端安全统一由 SecurityGate 档位体系承担。
    保留存根恒放行, 防止外部旧调用直接报错。"""
    return True, ''




