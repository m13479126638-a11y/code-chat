# ============================================================

_AIORK = {
    'token': None, 'registered_at': 0,
    'quota_total': 500, 'quota_used': 0,
    'providers': {},        # 主前端注册快照: {name: {key, base}}
    'default_member': None, # 新建会话时的默认成员模板
}


def _aiork_active():
    """ai_ork 插件已安装且启用（否则端口等同死代码，一律 404）。"""
    try:
        for it in (plugin_scan(False).get('plugins') or []):
            if it.get('id') == 'ai_ork' and it.get('valid') and it.get('enabled'):
                return True
    except Exception:
        pass
    return False


def _aiork_authed(handler, body):
    tok = str(handler.headers.get('X-Ork-Token') or (body or {}).get('ork_token') or '')
    return bool(tok) and bool(_AIORK.get('token')) and \
        secrets.compare_digest(str(_AIORK['token']), tok)


def _aiork_session(sid):
    err, sess = agent_data_load(str(sid or ''))
    return sess if not err and isinstance(sess, dict) else None


def _aiork_save(sess):
    err, _meta = agent_data_save(sess)
    return err


def _aiork_guard_write(sess):
    """权限边界：ork 端口只能写它自己建的会话（_ork:true），用户手建会话只读。"""
    if not sess.get('_ork'):
        return 'this session was created by the user; the ork port is read-only: no modify/delete/write-back'
    return None


def _aiork_member_llm(mem):
    prov = str(mem.get('provider') or 'bailian')
    p = (_AIORK.get('providers') or {}).get(prov) or {}
    base = mem.get('base') or p.get('base') or ''
    key = mem.get('key') or p.get('key') or ''
    model = mem.get('model') or ''
    if not (base and key and model):
        return None, 'member %s has an incomplete LLM config (provider=%s missing base/key/model)' % (mem.get('label'), prov)
    return {'base': base, 'key': key, 'model': model}, None


def _aiork_call(sess, args):
    """call 指令：按会话消息窗构造上下文 → LLM 调用 → 默认写回会话消息流。"""
    if (_AIORK.get('quota_total') or 0) and (_AIORK.get('quota_used') or 0) >= _AIORK['quota_total']:
        return None, 'call quota exhausted (%d); reset or rotate the ork_token on the main frontend' % _AIORK['quota_total']
    members = [m for m in (sess.get('members') or []) if isinstance(m, dict)]
    mem = None
    want = str(args.get('member') or '')
    if want:
        mem = next((m for m in members if m.get('label') == want and m.get('on', True)), None)
        if mem is None:
            return None, 'member missing or not enabled: ' + want
    else:
        enabled = [m for m in members if m.get('on', True)]
        if not enabled:
            return None, 'the session has no enabled member'
        mem = enabled[0]
    llm, err = _aiork_member_llm(mem)
    if err:
        return None, err
    window = max(1, min(int(args.get('window') or 20), 200))
    hist = []
    for e in (sess.get('log') or [])[-window:]:
        if not isinstance(e, dict):
            continue
        sp = e.get('speaker'); tx = str(e.get('text') or '')
        if sp in ('__sys', '__scratch') or not tx.strip():
            continue
        hist.append('%s: %s' % (sp, tx))
    as_user = str(args.get('as_user') or '').strip()
    if as_user:
        hist.append('user: ' + as_user)
    user_content = ('\n'.join(hist))[:60000]
    system = str(args.get('system_override') or mem.get('persona') or
                 mem.get('system') or 'You are a helpful assistant.')
    _AIORK['quota_used'] = (_AIORK.get('quota_used') or 0) + 1
    log('INFO', 'ai_ork call: session=%s member=%s (quota %d/%d)' %
        (sess.get('id'), mem.get('label'), _AIORK['quota_used'], _AIORK.get('quota_total') or 0))
    try:
        content, _usage = _llm_chat_call(llm, [
            {'role': 'system', 'content': system},
            {'role': 'user', 'content': user_content},
        ], int(args.get('maxTokens') or mem.get('maxTokens') or 1024),
            timeout=int(args.get('timeout') or 120))
    except Exception as e:
        _AIORK['quota_used'] -= 1       # 失败不计额度
        return None, 'LLM call failed: %s' % e
    wb = args.get('no_writeback') is not True
    if wb:
        g = _aiork_guard_write(sess)
        if g:
            return {'output': content, 'member': mem.get('label'), 'writeback': False,
                    'warning': g}, None
        sess.setdefault('log', []).append({
            'speaker': mem.get('label'), 'text': content,
            'round': sess.get('currentRound') or 1, '_done': True})
        sess['currentRound'] = (sess.get('currentRound') or 1) + 1
        _aiork_save(sess)
    return {'output': content, 'member': mem.get('label'), 'writeback': wb}, None


def _aiork_new_session(args):
    """session new：建 Chat 会话（_ork:true），前端立即可见可操作。"""
    sid = secrets.token_hex(8)
    members = args.get('members')
    if not isinstance(members, list) or not members:
        dm = _AIORK.get('default_member') or {}
        members = [dict(dm, label=dm.get('label') or 'AI', on=True)]
    title = str(args.get('title') or 'AI Session')[:60]
    sess = {
        'id': sid,
        'mode': str(args.get('mode') or 'chat'),
        'title': title,
        'name': title,          # 会话列表索引取 name 字段，双写保证前端可见标题
        'createdAt': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'members': members,
        'currentRound': 1,
        'log': [],
        'tools': {'web': True, 'regex': True, 'calc': True},
        '_ork': True,
    }
    if isinstance(args.get('playbook'), str):
        sess['playbook'] = args['playbook'][:4000]
    err = _aiork_save(sess)
    if err:
        return None, 'session save failed: %s' % err
    log('INFO', 'ai_ork 新建会话: %s "%s"' % (sid, sess['title']))
    return {'id': sid, 'title': sess['title'], 'members': [m.get('label') for m in members]}, None


def _aiork_dispatch(op, args):
    """指令分发。权限边界：写操作仅限 _ork 会话；Chat 无工具能力，无执行类指令。"""
    def need_sid():
        sid = str(args.get('session_id') or args.get('sid') or '')
        if not sid:
            return None, 'missing session_id'
        sess = _aiork_session(sid)
        if sess is None:
            return None, 'session does not exist: ' + sid
        return sess, None

    if op == 'status':
        return {'active': True, 'quota_total': _AIORK.get('quota_total'),
                'quota_used': _AIORK.get('quota_used'),
                'registered_at': _AIORK.get('registered_at'),
                'providers': sorted((_AIORK.get('providers') or {}).keys())}, None

    if op == 'token rotate':
        _AIORK['token'] = secrets.token_urlsafe(24)
        _AIORK['quota_used'] = 0
        _AIORK['registered_at'] = time.time()
        log('INFO', 'ai_ork ork_token 已轮换')
        return {'ork_token': _AIORK['token']}, None

    if op == 'quota set':
        q = int(args.get('quota') or 0)
        if q < 0 or q > 1000000:
            return None, 'quota range 0-1000000'
        _AIORK['quota_total'] = q
        _AIORK['quota_used'] = 0
        return {'quota': q}, None

    if op == 'session new':
        return _aiork_new_session(args)

    if op == 'session list':
        idx = _load_chat_index()
        items = []
        for it in idx if isinstance(idx, list) else []:
            sid = it.get('sid') or it.get('id')
            sess = _aiork_session(sid)
            if sess and sess.get('_ork'):
                items.append({'id': sid, 'title': sess.get('title'),
                              'mode': sess.get('mode'),
                              'members': [m.get('label') for m in (sess.get('members') or []) if isinstance(m, dict)],
                              'messages': len(sess.get('log') or []),
                              'round': sess.get('currentRound'),
                              'updatedAt': sess.get('updatedAt')})
        filt = str(args.get('filter') or '')
        if filt:
            items = [x for x in items if filt in (x.get('title') or '')]
        return {'sessions': items}, None

    if op == 'session get':
        sess, err = need_sid()
        if err:
            return None, err
        brief = args.get('brief') is True
        out = {'id': sess.get('id'), 'title': sess.get('title'), 'mode': sess.get('mode'),
               'members': sess.get('members'), 'currentRound': sess.get('currentRound'),
               'scratch': sess.get('scratch'), 'summary': sess.get('_summ'),
               'ork': bool(sess.get('_ork'))}
        if not brief:
            out['log'] = sess.get('log') or []
        return out, None

    if op == 'session rename':
        sess, err = need_sid()
        if err:
            return None, err
        g = _aiork_guard_write(sess)
        if g:
            return None, g
        sess['title'] = str(args.get('title') or sess.get('title'))[:60]
        _aiork_save(sess)
        return {'id': sess.get('id'), 'title': sess['title']}, None

    if op == 'session clone':
        sess, err = need_sid()
        if err:
            return None, err
        clone = dict(sess)
        clone['id'] = secrets.token_hex(8)
        clone['title'] = str(args.get('title') or (sess.get('title') or '') + ' - Copy')[:60]
        clone['createdAt'] = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        clone['_ork'] = True
        clone['log'] = list(sess.get('log') or [])
        gerr = _aiork_save(clone)
        if gerr:
            return None, 'clone failed: %s' % gerr
        return {'id': clone['id'], 'title': clone['title']}, None

    if op == 'session del':
        sess, err = need_sid()
        if err:
            return None, err
        g = _aiork_guard_write(sess)
        if g:
            return None, g
        if args.get('confirm') is not True:
            return None, 'dangerous operation: pass confirm:true'
        agent_data_delete(sess.get('id'))
        log('WARN', 'ai_ork 删除会话: %s' % sess.get('id'))
        return {'deleted': sess.get('id')}, None

    if op == 'msg push':
        sess, err = need_sid()
        if err:
            return None, err
        g = _aiork_guard_write(sess)
        if g:
            return None, g
        role = str(args.get('role') or 'user')[:40]
        text = str(args.get('text') or '')
        if not text:
            return None, 'missing text'
        sess.setdefault('log', []).append({'speaker': role, 'text': text,
                                           'round': sess.get('currentRound') or 1})
        sess['currentRound'] = (sess.get('currentRound') or 1) + 1
        _aiork_save(sess)
        return {'index': len(sess['log']) - 1}, None

    if op == 'msg list':
        sess, err = need_sid()
        if err:
            return None, err
        log_list = sess.get('log') or []
        limit = max(1, min(int(args.get('limit') or 50), 500))
        off = max(0, int(args.get('offset') or 0))
        items = [{'index': i, 'speaker': e.get('speaker'), 'text': e.get('text'),
                  'round': e.get('round')}
                 for i, e in enumerate(log_list) if isinstance(e, dict)]
        return {'total': len(items), 'messages': items[off:off + limit]}, None

    if op == 'msg del':
        sess, err = need_sid()
        if err:
            return None, err
        g = _aiork_guard_write(sess)
        if g:
            return None, g
        i = int(args.get('index')) if args.get('index') is not None else -1
        logs = sess.get('log') or []
        if i < 0 or i >= len(logs):
            return None, 'index out of range'
        logs.pop(i)
        _aiork_save(sess)
        return {'deleted': i, 'total': len(logs)}, None

    if op == 'msg edit':
        sess, err = need_sid()
        if err:
            return None, err
        g = _aiork_guard_write(sess)
        if g:
            return None, g
        i = int(args.get('index')) if args.get('index') is not None else -1
        logs = sess.get('log') or []
        if i < 0 or i >= len(logs):
            return None, 'index out of range'
        logs[i]['text'] = str(args.get('text') or '')
        _aiork_save(sess)
        return {'edited': i}, None

    if op == 'msg truncate':
        sess, err = need_sid()
        if err:
            return None, err
        g = _aiork_guard_write(sess)
        if g:
            return None, g
        keep = max(0, int(args.get('keepLastN') or 20))
        logs = sess.get('log') or []
        if len(logs) > keep:
            sess['log'] = logs[-keep:]
            _aiork_save(sess)
        return {'total': len(sess['log'])}, None

    if op == 'call':
        sess, err = need_sid()
        if err:
            return None, err
        return _aiork_call(sess, args)

    return None, ('Unknown command: %s (available: status/token rotate/quota set/session new/list/get/rename/clone/del/'
                  'msg push/list/del/edit/truncate/call)' % op)


# ================= 服务插件函数面（/api/plugin/<pid>/<func>） =================
# 模型：服务插件只是"激活开关"——插件包无指令执行路径、无 RPC 终端路径，因此
# 不满足现有审查触发条件（无豁免、无特批）；无工作区、无文件、无常驻进程。
# 主要逻辑在游戏前端/游戏后端；CodeChat只做 ork_token 校验 + 函数分发。
# key 保管同 llama.cpp 模式：providers 快照由CodeChat持有（aiork register 时主前端推送），
# 调用方只知地址 + ork_token，结构上接触不到任何 API key。
_SVC_FUNCS = ('call_llm', 'status')


def _plugin_service_http(handler, path, body):
    """/api/plugin/<pid>/<func> 分发。前置四道闸门，任一不满足一律 404（死代码原则）。"""
    parts = [p for p in path.split('/') if p]
    if len(parts) != 4 or parts[0] != 'api' or parts[1] != 'plugin':
        return handler.send_json({'success': False, 'error': 'not found'}, 404)
    pid, func = parts[2], parts[3]
    item = _plugin_item(pid)
    if not item or not item.get('valid'):
        return handler.send_json({'success': False, 'error': 'Plugin not installed: ' + pid}, 404)
    if not item.get('enabled'):
        return handler.send_json({'success': False, 'error': 'Plugin not enabled: ' + pid}, 404)
    if not isinstance((item.get('_manifest') or {}).get('service'), dict):
        return handler.send_json({'success': False, 'error': 'Not a service plugin (manifest lacks a service declaration): ' + pid}, 404)
    if func not in _SVC_FUNCS:
        return handler.send_json({'success': False, 'error': 'unknown function: %s (available: %s)' % (func, ' / '.join(_SVC_FUNCS))}, 404)
    # 函数面复用 aiork 注册的 providers 快照与额度池：aiork 未启用 = 无 key 来源 = 404
    if not _aiork_active():
        return handler.send_json({'success': False, 'error': 'ai_ork plugin not installed or enabled (the function surface depends on its providers snapshot)'}, 404)
    if not _aiork_authed(handler, body):
        return handler.send_json({'success': False, 'error': 'invalid ork_token'}, 401)
    args = body.get('args') if isinstance((body or {}).get('args'), dict) else (body or {})
    if func == 'status':
        out, err = _svc_status(), None
    else:
        out, err = _svc_call_llm(args)
    if err:
        return handler.send_json({'success': False, 'error': err}, 400)
    return handler.send_json({'success': True, 'output': out})


def _svc_status():
    """端口状态：额度余量 + 快照成员/服务商（不含任何 key）。"""
    dm = (_AIORK.get('default_member') or {})
    return {'quota_total': _AIORK.get('quota_total'),
            'quota_used': _AIORK.get('quota_used'),
            'member': dm.get('label') or '',
            'providers': sorted((_AIORK.get('providers') or {}).keys())}


def _svc_call_llm(args):
    """call_llm：messages → text。复用 aiork 额度池（失败退还，fail-closed）。
    会话边界：函数面不写回任何会话（游戏状态由游戏侧自管）。"""
    if (_AIORK.get('quota_total') or 0) and (_AIORK.get('quota_used') or 0) >= _AIORK['quota_total']:
        return None, 'call quota exhausted (%d); reset or rotate the ork_token on the main frontend' % _AIORK['quota_total']
    dm = _AIORK.get('default_member')
    if not isinstance(dm, dict) or not dm:
        return None, 'no default_member configured (open the port from the main frontend AI-orchestration panel)'
    messages = (args or {}).get('messages')
    if not isinstance(messages, list) or not messages:
        return None, 'messages must be a non-empty message list [{"role":"system|user|assistant","content":"..."}]'
    norm = []
    for m in messages[:64]:
        if not isinstance(m, dict):
            return None, 'messages contains an illegal item (each must be an object)'
        role = str(m.get('role') or '').strip().lower()
        content = m.get('content')
        if role not in ('system', 'user', 'assistant') or not isinstance(content, str) or not content.strip():
            return None, 'each message must be {"role":"system|user|assistant","content":"non-empty string"}'
        norm.append({'role': role, 'content': content})
    llm, err = _aiork_member_llm(dict(dm, on=True))
    if err:
        return None, err
    _AIORK['quota_used'] = (_AIORK.get('quota_used') or 0) + 1
    log('INFO', 'ai_ork call_llm: member=%s msgs=%d (quota %d/%d)' %
        (dm.get('label'), len(norm), _AIORK['quota_used'], _AIORK.get('quota_total') or 0))
    try:
        content, usage = _llm_chat_call(llm, norm,
                                        int(args.get('max_tokens') or args.get('maxTokens') or
                                            dm.get('maxTokens') or 1024),
                                        timeout=int(args.get('timeout') or 120))
    except Exception as e:
        _AIORK['quota_used'] -= 1       # 失败不计额度
        return None, 'LLM call failed: %s' % e
    return {'text': content, 'member': dm.get('label'), 'usage': usage or {}}, None



# ================= llama.cpp 调度器（本地模型资源调度） =================
# 调度安全边界：端口在线不等于目标模型在线；只有同时通过进程、端口、模型核验才复用。
# 串行任务只停止已核验的主模型，只清理本调度器启动的进程，只恢复任务前确实运行的主模型。
_LLAMA_LOCK = threading.RLock()
_LLAMA_LEASES = {}
_SERIAL_PENDING = None
_LLAMA_TASKS = ('main', 'vision', 'audio')


def _llama_number(value, fallback=0.0, minimum=0.0, maximum=None):
    """配置数值解析：0 是合法值，不能被 or 默认值覆盖。"""
    if value is None or value == '':
        return fallback
    try:
        n = float(value)
    except (TypeError, ValueError):
        return fallback
    if n != n or n in (float('inf'), float('-inf')):
        return fallback
    n = max(minimum, n)
    return min(maximum, n) if maximum is not None else n


def _llama_arg(flat, *names):
    """读取 -m x / -m=x / --model "x y" / --model="x y" 等参数形态。"""
    for name in names:
        pattern = r'(?:^|\s)' + re.escape(name) + r'(?:\s*=\s*|\s+)'
        pattern += r'(?:"([^"]+)"|\'([^\']+)\'|([^\s^]+))'
        m = re.search(pattern, flat, re.I)
        if m:
            return next((x for x in m.groups() if x is not None), '').strip()
    return ''


def _llama_norm_path(path):
    if not path:
        return ''
    try:
        return os.path.normcase(os.path.realpath(os.path.abspath(os.path.expanduser(path))))
    except Exception:
        return os.path.normcase(str(path).replace('/', os.sep))


def _llama_same_path(a, b):
    a, b = _llama_norm_path(a), _llama_norm_path(b)
    return bool(a and b and a == b)


def llama_sched_parse(cmd_path):
    """解析用户 .cmd/.bat，保留原文件；支持引号、等号、续行与相对模型路径。

    返回中的 api_key 仅供CodeChat调用本地服务，HTTP parse/status 输出必须经
    _llama_public_info 过滤，避免把密钥回传到网页或日志。
    """
    try:
        if not cmd_path or not os.path.isfile(cmd_path):
            return None
        with open(cmd_path, 'r', encoding='utf-8-sig', errors='replace') as f:
            raw = f.read()
        lines = []
        for line in raw.splitlines():
            stripped = line.strip()
            if stripped.startswith('::') or stripped.lower().startswith('rem '):
                continue
            lines.append(line)
        flat = re.sub(r'\^\s*\r?\n', ' ', '\n'.join(lines))
        wd = ''
        m = re.search(r'(?:^|\n|\s)(?:cd\s+/d|cd|pushd)\s+"([^"]+)"', flat, re.I)
        if m:
            wd = m.group(1).strip()
        if not wd:
            wd = os.path.dirname(os.path.abspath(cmd_path))
        elif not os.path.isabs(wd):
            wd = os.path.join(os.path.dirname(os.path.abspath(cmd_path)), wd)
        wd = os.path.normpath(wd)
        m = re.search(r'"([^"]*llama-server(?:\.exe)?)"', flat, re.I) or \
            re.search(r'([^\s"^]*llama-server(?:\.exe)?)', flat, re.I)
        exe = m.group(1).strip() if m else ''
        model = _llama_arg(flat, '-m', '--model')
        model_abs = model
        if model and not os.path.isabs(model):
            model_abs = os.path.join(wd, model)
        model_abs = os.path.normpath(model_abs) if model else ''
        base = os.path.basename(model)
        size_gb = 0.0
        if model_abs and os.path.isfile(model_abs):
            try:
                size_gb = round(os.path.getsize(model_abs) / 1e9, 1)
            except OSError:
                pass
        sb = re.search(r'(\d+(?:\.\d+)?)s*b', base, re.I)
        size_b = float(sb.group(1)) if sb else 0.0
        qm = re.search(r'(q\d(?:_[a-z0-9]+)?|f16|bf16|f32)', base, re.I)
        quant = qm.group(1).lower() if qm else 'q4'

        def _int(value):
            try:
                return int(value)
            except (TypeError, ValueError):
                return 0

        port = _int(_llama_arg(flat, '--port')) or 8080
        if not 1 <= port <= 65535:
            port = 0
        return {
            'exe': exe, 'model': model, 'model_abs': model_abs,
            'sizeB': size_b, 'sizeGB': size_gb, 'quant': quant,
            'ctx': _int(_llama_arg(flat, '-c', '--ctx-size')),
            'ngl': _int(_llama_arg(flat, '-ngl', '--n-gpu-layers')),
            'port': port,
            'moe_cpu_layers': _int(_llama_arg(flat, '--n-cpu-moe')),
            'mmproj': bool(re.search(r'(?:^|\s)--mmproj(?:\s|=|$)', flat, re.I)),
            'api_key': _llama_arg(flat, '--api-key'),
            'workdir': wd, 'cmd': cmd_path,
        }
    except Exception:
        return None


def _llama_public_info(info):
    """对外解析结果白名单，绝不返回 api_key。"""
    if not info:
        return None
    keys = ('exe', 'model', 'model_abs', 'sizeB', 'sizeGB', 'quant', 'ctx',
            'ngl', 'port', 'moe_cpu_layers', 'mmproj', 'workdir', 'cmd')
    return {k: info.get(k) for k in keys}


def llama_mem_needed_gb(info):
    """模型文件体积 + 2GB 运行时余量；文件缺失时按参数量与量化估算。"""
    info = info or {}
    if info.get('sizeGB'):
        need = float(info['sizeGB']) + 2.0
    else:
        bpp = {'q4': 0.55, 'q5': 0.70, 'q6': 0.80, 'q8': 0.95,
               'f16': 1.90, 'bf16': 1.90, 'f32': 3.80}
        q = (info.get('quant') or 'q4').lower()
        b = next((v for k, v in bpp.items() if q.startswith(k)), 0.55)
        need = float(info.get('sizeB') or 0) * b + 2.0
    if info.get('ctx'):
        need += int(info['ctx']) * 0.00008
    return round(need, 1)


def llama_resources():
    """内存检测失败返回 None，调用方必须 fail-closed，不能把 0GB 当成可串行依据。"""
    out = {'mem_free_gb': None, 'vram_free_gb': None}
    try:
        import psutil
        out['mem_free_gb'] = round(psutil.virtual_memory().available / 1e9, 1)
    except Exception:
        pass
    try:
        r = subprocess.run(['nvidia-smi', '--query-gpu=memory.used,memory.total',
                            '--format=csv,noheader,nounits'],
                           capture_output=True, text=True, timeout=5)
        if r.returncode == 0 and r.stdout.strip():
            used, total = [float(x) for x in r.stdout.strip().splitlines()[0].split(',')]
            out['vram_free_gb'] = round((total - used) / 1024.0, 1)
    except Exception:
        pass
    return out


def llama_sched_decide(info, reserve_mb, resources=None):
    res = resources if resources is not None else llama_resources()
    y = res.get('mem_free_gb')
    if y is None:
        return 'error', 'Available memory could not be detected; scheduling stopped and no model will be stopped on this basis'
    x = llama_mem_needed_gb(info)
    n = _llama_number(reserve_mb, 1024.0) / 1024.0
    if y > x and (y - x) > n:
        return 'parallel', 'y=%.1fGB > x=%.1fGB and remaining %.1fGB > n=%.1fGB; start in parallel' % (y, x, y - x, n)
    return 'serial', 'y=%.1fGB <= x=%.1fGB or remaining memory is insufficient (n=%.1fGB); use serial threshold evaluation' % (y, x, n)


def _llama_proc_record(pid, cmdline, exe='', cwd=''):
    if isinstance(cmdline, (list, tuple)):
        cmdline = subprocess.list2cmdline([str(x) for x in cmdline])
    cmdline = str(cmdline or '')
    model = _llama_arg(cmdline, '-m', '--model')
    model_abs = model
    if model and not os.path.isabs(model) and cwd:
        model_abs = os.path.join(cwd, model)
    try:
        port = int(_llama_arg(cmdline, '--port') or 8080)
    except (TypeError, ValueError):
        port = 8080
    return {'pid': int(pid), 'cmdline': cmdline, 'exe': exe or '', 'cwd': cwd or '',
            'model': model, 'model_abs': os.path.normpath(model_abs) if model else '',
            'port': port}


def _llama_psutil_processes():
    import psutil
    out = []
    for p in psutil.process_iter(['pid', 'name', 'exe', 'cmdline', 'cwd']):
        try:
            d = p.info if hasattr(p, 'info') else p.as_dict()
            cmdline = d.get('cmdline') or []
            exe = d.get('exe') or ''
            name = d.get('name') or ''
            flat = subprocess.list2cmdline([str(x) for x in cmdline]) if isinstance(cmdline, (list, tuple)) else str(cmdline)
            if 'llama-server' not in (name + ' ' + exe + ' ' + flat).lower():
                continue
            out.append(_llama_proc_record(d['pid'], flat, exe, d.get('cwd') or ''))
        except (psutil.NoSuchProcess, psutil.AccessDenied, psutil.ZombieProcess):
            continue
        except Exception:
            continue
    return out


def _llama_windows_processes():
    import csv
    import io
    r = subprocess.run(['wmic', 'process', 'where', "name='llama-server.exe'",
                        'get', 'ProcessId,CommandLine,ExecutablePath', '/format:csv'],
                       capture_output=True, text=True, timeout=8)
    if r.returncode != 0:
        raise RuntimeError('WMIC process enumeration failed')
    out = []
    for row in csv.DictReader(io.StringIO(r.stdout)):
        cmd = row.get('CommandLine') or ''
        exe = row.get('ExecutablePath') or ''
        if 'llama-server' not in (cmd + ' ' + exe).lower():
            continue
        try:
            out.append(_llama_proc_record(int(row.get('ProcessId')), cmd, exe,
                                          os.path.dirname(exe) if exe else ''))
        except (TypeError, ValueError):
            continue
    return out


def _llama_powershell_processes():
    """新版 Windows 无 WMIC 时的进程枚举兜底。"""
    script = ("Get-CimInstance Win32_Process -Filter \"Name='llama-server.exe'\" | "
              "Select-Object ProcessId,CommandLine,ExecutablePath | ConvertTo-Json -Compress")
    r = subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', script],
                       capture_output=True, text=True, timeout=10)
    if r.returncode != 0 or not r.stdout.strip():
        raise RuntimeError('PowerShell process enumeration failed')
    data = json.loads(r.stdout)
    rows = data if isinstance(data, list) else [data]
    out = []
    for row in rows:
        try:
            cmd = row.get('CommandLine') or ''
            exe = row.get('ExecutablePath') or ''
            out.append(_llama_proc_record(int(row.get('ProcessId')), cmd, exe,
                                          os.path.dirname(exe) if exe else ''))
        except (TypeError, ValueError, AttributeError):
            continue
    return out


def _llama_procfs_processes():
    out = []
    for name in os.listdir('/proc'):
        if not name.isdigit():
            continue
        try:
            with open('/proc/%s/cmdline' % name, 'rb') as f:
                parts = [x.decode('utf-8', 'replace') for x in f.read().split(b'\0') if x]
            flat = subprocess.list2cmdline(parts)
            if 'llama-server' not in flat.lower():
                continue
            cwd = os.readlink('/proc/%s/cwd' % name)
            exe = os.readlink('/proc/%s/exe' % name)
            out.append(_llama_proc_record(int(name), flat, exe, cwd))
        except Exception:
            continue
    return out


def llama_processes():
    """跨平台枚举 llama-server；首选 psutil，WMIC/PowerShell//proc 作依赖缺失兜底。"""
    try:
        return _llama_psutil_processes()
    except Exception:
        pass
    if os.name == 'nt':
        try:
            return _llama_windows_processes()
        except Exception:
            pass
        try:
            return _llama_powershell_processes()
        except Exception:
            return []
    try:
        if os.path.isdir('/proc'):
            return _llama_procfs_processes()
    except Exception:
        pass
    return []


def llama_proc_pids(port=None):
    return [p['pid'] for p in llama_processes()
            if port is None or int(p.get('port') or 8080) == int(port)]


def _llama_same_model(a, b):
    a_abs, b_abs = (a or {}).get('model_abs'), (b or {}).get('model_abs')
    if a_abs and b_abs:
        return _llama_same_path(a_abs, b_abs)
    a_raw, b_raw = (a or {}).get('model'), (b or {}).get('model')
    # 无绝对路径时仅接受完整原始参数一致，避免同文件名不同目录误杀。
    return bool(a_raw and b_raw and os.path.normcase(a_raw) == os.path.normcase(b_raw))


def llama_model_running(info, processes=None):
    if not info or not info.get('model'):
        return []
    procs = llama_processes() if processes is None else processes
    return [p for p in procs if _llama_same_model(info, p)]


def llama_server_online(port, api_key=''):
    if not port:
        return False
    try:
        req = urllib.request.Request('http://127.0.0.1:%d/health' % int(port))
        if api_key:
            req.add_header('Authorization', 'Bearer ' + api_key)
        with urllib.request.urlopen(req, timeout=2) as resp:
            return resp.status == 200
    except Exception:
        return False


def llama_task_online(task, info=None, processes=None):
    """健康检查之外，必须存在同端口且模型路径匹配的 llama-server 进程。"""
    if isinstance(task, dict):
        info = task
        task = ''
    info = info or llama_sched_parse(llama_cmd_path(task))
    if not info or not info.get('port'):
        return False
    procs = llama_processes() if processes is None else processes
    return any(int(p.get('port') or 8080) == int(info['port'])
               for p in llama_model_running(info, procs)) and \
        llama_server_online(info['port'], info.get('api_key') or '')


def llama_wait_online(task, info, timeout=90, before_pids=None):
    """等待已有或新启动进程完成模型加载；超时绝不退化成只看端口。"""
    deadline = time.monotonic() + max(0.1, float(timeout))
    before = set(before_pids or [])
    last = 'Service is not ready yet'
    while time.monotonic() < deadline:
        procs = llama_processes()
        matches = [p for p in llama_model_running(info, procs)
                   if int(p.get('port') or 8080) == int(info.get('port') or 0)]
        if matches and llama_server_online(info['port'], info.get('api_key') or ''):
            new = [p for p in matches if p['pid'] not in before]
            return True, new, 'Health check and model path verification passed'
        last = 'Target model process %s; /health is not ready' % ('found' if matches else 'not found')
        time.sleep(0.4)
    return False, [], last + ' (wait timed out)'


def _llama_pids_mem_gb(pids):
    total = 0.0
    try:
        import psutil
        for pid in set(pids or []):
            try:
                total += psutil.Process(int(pid)).memory_info().rss / 1e9
            except Exception:
                pass
        return round(total, 1)
    except Exception:
        return None


def llama_main_mem_gb(port=None):
    info = llama_sched_parse(llama_cmd_path('main'))
    if not info:
        return 0.0
    pids = [p['pid'] for p in llama_model_running(info)
            if port is None or int(p.get('port') or 8080) == int(port)]
    value = _llama_pids_mem_gb(pids)
    return value if value is not None else 0.0


def llama_stop(port=None, pids=None):
    """显式停止指定 PID，或手动 stop API 指定端口的 llama 进程。"""
    if pids is None:
        targets = llama_proc_pids(port)
    else:
        targets = [int(p) for p in set(pids or [])]
    for pid in targets:
        try:
            if os.name == 'nt':
                subprocess.run(['taskkill', '/F', '/T', '/PID', str(pid)],
                               capture_output=True, timeout=8)
            else:
                try:
                    import psutil
                    proc = psutil.Process(pid)
                    children = proc.children(recursive=True)
                    for child in children:
                        child.terminate()
                    proc.terminate()
                except Exception:
                    os.kill(pid, signal.SIGTERM)
        except Exception:
            pass
    return targets


def _llama_wait_pids_gone(pids, timeout=10):
    """停止后等待进程真正退出，避免同端口目标模型抢先启动。"""
    wanted = set(int(p) for p in (pids or []))
    if not wanted:
        return True
    deadline = time.monotonic() + max(0.1, float(timeout))
    while time.monotonic() < deadline:
        current = {p['pid'] for p in llama_processes()}
        if not wanted.intersection(current):
            return True
        time.sleep(0.2)
    return False


def llama_cmd_path(task):
    return os.path.join(LLAMA_CMD_DIR, {'main': 'main.cmd', 'vision': 'vision.cmd',
                                       'audio': 'audio.cmd'}.get(task, ''))


def llama_cmd_status():
    out = {}
    for task, name in (('main', 'main.cmd'), ('vision', 'vision.cmd'), ('audio', 'audio.cmd')):
        p = os.path.join(LLAMA_CMD_DIR, name)
        out[task] = {'exists': os.path.isfile(p), 'path': p}
    out['dir'] = LLAMA_CMD_DIR
    return out


def _llama_launch(cmd_path, use_gpu=None, exe_override=None):
    """启动脚本副本，返回 (ok, msg, temp_path)；临时文件由调用方在等待后清理。"""
    if HOST_STOPPING:
        return False, 'CodeChat is shutting down; new llama.cpp launches are blocked', ''
    info = llama_sched_parse(cmd_path)
    if not info:
        return False, 'CMD parsing failed or the file does not exist: %s' % cmd_path, ''
    if not info.get('port'):
        return False, 'Invalid --port in CMD script; expected 1-65535', ''
    cfg = CONFIG.get('llama_sched') or {}
    if exe_override is None and use_gpu is not None:
        exe_override = (cfg.get('exeGpu') if use_gpu else cfg.get('exeCpu')) or ''
    work, tmp_path = cmd_path, ''
    if exe_override:
        if not info.get('exe'):
            return False, 'Cannot switch executable: no quoted llama-server path was found in the script', ''
        if not os.path.isfile(exe_override):
            return False, 'Configured llama-server path does not exist: %s' % exe_override, ''
        fd = -1
        try:
            with open(cmd_path, 'r', encoding='utf-8-sig', errors='replace') as f:
                content = f.read()
            fd, tmp_path = tempfile.mkstemp(prefix='.sched-', suffix='.cmd',
                                            dir=os.path.dirname(os.path.abspath(cmd_path)))
            # 恢复原版的 Windows CRLF：CMD 的 ^ 续行不能写成纯 LF，否则 -m 等参数可能被拆成独立命令。
            with os.fdopen(fd, 'w', encoding='utf-8', newline='\r\n') as f:
                fd = -1
                f.write(content.replace(info['exe'], exe_override, 1))
            work = tmp_path
        except Exception as e:
            if fd >= 0:
                os.close(fd)
            if tmp_path:
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass
            return False, 'Executable replacement failed: %s' % e, ''
    try:
        subprocess.Popen(['cmd', '/c', 'start', '', '/min', work], shell=False,
                         creationflags=getattr(subprocess, 'CREATE_NEW_CONSOLE', 0))
        return True, 'Launch submitted: %s' % os.path.basename(cmd_path), tmp_path
    except Exception as e:
        if tmp_path:
            try:
                os.remove(tmp_path)
            except OSError:
                pass
        return False, 'Launch failed: %s' % e, ''


def _llama_remove_temp(path):
    if not path:
        return
    try:
        os.remove(path)
    except OSError:
        pass


def _llama_track_manual(cmd_path, info, before_pids):
    """手动 start 也必须进入自有 PID 清单；只认领启动前不存在的新进程。"""
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        try:
            new = [p for p in llama_model_running(info)
                   if p['pid'] not in before_pids and
                   int(p.get('port') or 8080) == int(info.get('port') or 0)]
            if new:
                task = next((name for name in _LLAMA_TASKS
                             if _llama_same_path(cmd_path, llama_cmd_path(name))), '')
                pids = [p['pid'] for p in new]
                _host_register_llama(task, info, pids, 'manual')
                if HOST_STOPPING:
                    stopped = _llama_stop_owned(info, pids)
                    if _llama_wait_pids_gone(stopped):
                        _host_unregister_llama(stopped)
                return
        except Exception:
            pass
        time.sleep(0.3)


def llama_start(cmd_path, use_gpu=None, exe_override=None):
    """手动启动 API 兼容包装；自动清理唯一临时脚本，不使用固定 .sched.tmp.cmd。"""
    info = llama_sched_parse(cmd_path)
    before = set(llama_proc_pids())
    ok, msg, tmp = _llama_launch(cmd_path, use_gpu=use_gpu, exe_override=exe_override)
    if ok and info:
        tracker = threading.Thread(target=_llama_track_manual, args=(cmd_path, info, before), daemon=True)
        tracker.start()
    if tmp:
        timer = threading.Timer(120.0, _llama_remove_temp, args=(tmp,))
        timer.daemon = True
        timer.start()
    return ok, msg


def _llama_new_lease(task, info, mode, why, owned_pids=None, serial=False):
    lease = secrets.token_urlsafe(18)
    record = {'task': task, 'port': info['port'], 'model_abs': info.get('model_abs') or '',
              'owned_pids': set(owned_pids or []), 'mode': mode, 'serial': bool(serial),
              'ts': time.time()}
    _LLAMA_LEASES[lease] = record
    if serial and _SERIAL_PENDING is not None:
        _SERIAL_PENDING['leases'].add(lease)
    if record['owned_pids']:
        _host_register_llama(task, info, record['owned_pids'], 'ensure:' + mode)
    return {'ok': True, 'mode': mode, 'why': why, 'port': info['port'],
            'lease': lease, 'needGB': llama_mem_needed_gb(info),
            'owned_pids': sorted(record['owned_pids'])}


def _llama_error(error, **extra):
    out = {'ok': False, 'error': error}
    out.update(extra)
    return out


def _llama_stop_owned(info, pids):
    """只停止仍匹配目标任务端口与模型的自有 PID，降低 PID 复用误杀风险。"""
    wanted = set(int(p) for p in (pids or []))
    if not wanted:
        return []
    current = llama_processes()
    targets = [p['pid'] for p in llama_model_running(info, current)
               if p['pid'] in wanted and int(p.get('port') or 8080) == int(info.get('port') or 0)]
    return llama_stop(pids=targets) if targets else []


def _llama_restore_main(pending):
    """恢复任务前确实运行的主模型；恢复失败保留 pending，允许同一租约重试。"""
    if not pending or not pending.get('main_was_running'):
        return True, 'Main model was not running before the task; no restoration needed'
    info = pending.get('main_info') or {}
    cmd = pending.get('main_cmd') or ''
    if not cmd or not info:
        return False, 'Main model was running before the task, but main.cmd is unavailable; safe restoration is impossible'
    if llama_task_online('main', info):
        return True, 'Main model is already online'
    before = set(llama_proc_pids())
    ok, msg, tmp = _llama_launch(cmd, use_gpu=True)
    if not ok:
        return False, 'Failed to launch main model restoration: ' + msg
    try:
        timeout = _llama_number((CONFIG.get('llama_sched') or {}).get('startupTimeoutSec'), 90, 5, 600)
        ready, new, detail = llama_wait_online('main', info, timeout, before)
        if not ready:
            _llama_stop_owned(info, [p['pid'] for p in llama_model_running(info)
                                     if p['pid'] not in before])
            return False, 'Restored main model failed readiness verification: ' + detail
        _host_register_llama('main', info, [p['pid'] for p in new], 'serial-restore')
        return True, 'Main model restored and passed health/model verification'
    finally:
        _llama_remove_temp(tmp)


def _llama_conflicts(info, processes):
    return [p for p in processes if int(p.get('port') or 8080) == int(info.get('port') or 0)
            and not _llama_same_model(info, p)]


def llama_ensure(task, allow_serial=True):
    """获取一个任务租约。每次成功调用都必须用返回的同一 lease release。"""
    if HOST_STOPPING:
        return _llama_error('CodeChat is shutting down; llama.cpp scheduling is disabled')
    task = str(task or '').strip().lower()
    if task not in _LLAMA_TASKS:
        return _llama_error('Unknown llama task: %s (expected main/vision/audio)' % task)
    with _LLAMA_LOCK:
        global _SERIAL_PENDING
        cfg = CONFIG.get('llama_sched') or {}
        cmd = llama_cmd_path(task)
        if not os.path.isfile(cmd):
            return _llama_error('Missing %s (%s); place the corresponding .cmd file in codechat\\data\\cmd\\ and refresh the page' %
                                (os.path.basename(cmd), LLAMA_CMD_DIR))
        info = llama_sched_parse(cmd)
        if not info:
            return _llama_error('CMD parsing failed: %s' % cmd)
        if not info.get('model'):
            return _llama_error('%s has no -m/--model; target model cannot be verified' % os.path.basename(cmd))
        if not info.get('port'):
            return _llama_error('%s has an invalid --port; expected 1-65535' % os.path.basename(cmd))
        if task == 'main' and _SERIAL_PENDING:
            return _llama_error('A serial task is still active and the main model remains paused; complete and release the current vision/audio task first')

        procs = llama_processes()
        if llama_task_online(task, info, procs):
            serial = task != 'main' and _SERIAL_PENDING is not None
            return _llama_new_lease(task, info, 'online',
                                    'Target process, port, model and /health were all verified', serial=serial)

        existing = [p for p in llama_model_running(info, procs)
                    if int(p.get('port') or 8080) == int(info['port'])]
        if existing:
            # 已启动但仍在加载时不重复启动第二个相同模型进程。
            timeout = _llama_number(cfg.get('startupTimeoutSec'), 90, 5, 600)
            ready, _new, detail = llama_wait_online(task, info, timeout, set(llama_proc_pids()))
            if ready:
                serial = task != 'main' and _SERIAL_PENDING is not None
                return _llama_new_lease(task, info, 'online', detail, serial=serial)
            return _llama_error('Target model process already exists but is not ready; no duplicate was started: ' + detail)

        conflicts = _llama_conflicts(info, procs)
        if task == 'main':
            if conflicts or llama_server_online(info['port'], info.get('api_key') or ''):
                return _llama_error('Main model port %d is occupied by another service/model; refusing to replace or stop an unfamiliar process' % info['port'])
            before = set(p['pid'] for p in procs)
            ok, msg, tmp = _llama_launch(cmd, use_gpu=True)
            if not ok:
                return _llama_error(msg)
            try:
                timeout = _llama_number(cfg.get('startupTimeoutSec'), 90, 5, 600)
                ready, new, detail = llama_wait_online(task, info, timeout, before)
                if not ready:
                    _llama_stop_owned(info, [p['pid'] for p in llama_model_running(info)
                                             if p['pid'] not in before])
                    return _llama_error('Main model failed readiness verification after launch: ' + detail)
                return _llama_new_lease(task, info, 'start', detail, [p['pid'] for p in new])
            finally:
                _llama_remove_temp(tmp)

        main_cmd = llama_cmd_path('main')
        main_info = llama_sched_parse(main_cmd) if os.path.isfile(main_cmd) else None
        main_procs = llama_model_running(main_info, procs) if main_info else []
        main_same_port = any(int(p.get('port') or 8080) == int(info['port']) for p in main_procs)
        foreign = [p for p in conflicts if p not in main_procs]
        if foreign:
            return _llama_error('Target port %d is occupied by a non-main llama-server (PID %s); refusing to stop it as the main model' %
                                (info['port'], ','.join(str(p['pid']) for p in foreign)))
        if conflicts and not main_same_port:
            return _llama_error('Target port %d has a process that cannot be verified as the main model; scheduling aborted' % info['port'])
        if llama_server_online(info['port'], info.get('api_key') or '') and not main_same_port:
            return _llama_error('Target port %d has an online /health endpoint but no matching target-model process; refusing to reuse or replace it' % info['port'])

        mode, why = llama_sched_decide(info, cfg.get('reserveMB') if cfg.get('reserveMB') is not None else 1024)
        if mode == 'error':
            return _llama_error(why)
        if main_same_port:
            mode = 'serial'
            why += '; target port matches the main model (%d), forcing serial mode' % info['port']
        if mode == 'serial' and not allow_serial:
            return _llama_error('Autostart permits parallel services only: ' + why, abandon=True)
        if mode == 'serial':
            all_llama = procs
            if not main_info and all_llama:
                return _llama_error('Serial scheduling is required, but main.cmd is missing or unparsable; main-model processes cannot be identified, so nothing will be stopped')
            main_mem = _llama_pids_mem_gb([p['pid'] for p in main_procs])
            if main_mem is None:
                return _llama_error('Could not read main-model process memory; serial unload decision aborted')
            threshold = _llama_number(cfg.get('unloadBelowGB') if cfg.get('unloadBelowGB') is not None else 8,
                                      8, 0, 256)
            if main_mem > threshold:
                return _llama_error('Main AI currently uses %.1fGB > threshold a=%.1fGB; %s task abandoned and no process was stopped' %
                                    (main_mem, threshold, 'image recognition' if task == 'vision' else task),
                                    abandon=True, mainMemGB=main_mem)
            if main_procs and not main_cmd:
                return _llama_error('Main model is running but main.cmd is missing; refusing to stop a main model that cannot be restored')
            main_was_running = bool(main_procs)
            if _SERIAL_PENDING is not None and main_procs:
                return _llama_error('New main-model processes were detected while a serial restoration record already exists; scheduling aborted to avoid overwriting state')
            stopped = []
            if _SERIAL_PENDING is None and main_was_running:
                # 先确认主模型真正停止，再建立恢复记录；停止失败不产生半完成的 pending 状态。
                stopped = llama_stop(pids=[p['pid'] for p in main_procs])
                if not _llama_wait_pids_gone(stopped):
                    return _llama_error('Main-model processes did not exit within the time limit; target model was not started. Check process permissions')
            if _SERIAL_PENDING is None and main_was_running:
                _SERIAL_PENDING = {
                    'main_cmd': main_cmd, 'main_info': main_info,
                    'main_was_running': True,
                    'main_pids': [p['pid'] for p in main_procs],
                    'stopped_pids': list(stopped), 'leases': set(), 'ts': time.time(),
                }
                # 已并行运行的其他非主任务也纳入恢复屏障，避免提前重启主模型。
                for lease_id, rec in _LLAMA_LEASES.items():
                    if rec['task'] != 'main':
                        rec['serial'] = True
                        _SERIAL_PENDING['leases'].add(lease_id)
            why += '; main AI uses %.1fGB <= a=%.1fGB; verified and stopped %d main-model process(es)' % (
                main_mem, threshold, len(main_procs))

        before = set(p['pid'] for p in procs)
        ok, msg, tmp = _llama_launch(cmd, use_gpu=False)
        if not ok:
            restore = {'ok': True, 'msg': 'Target model has not been started'}
            if mode == 'serial' and _SERIAL_PENDING and not _SERIAL_PENDING.get('leases'):
                restore_ok, restore_msg = _llama_restore_main(_SERIAL_PENDING)
                restore = {'ok': restore_ok, 'msg': restore_msg}
                if restore_ok:
                    _SERIAL_PENDING = None
            return _llama_error(msg, restore=restore)
        try:
            timeout = _llama_number(cfg.get('startupTimeoutSec'), 90, 5, 600)
            ready, new, detail = llama_wait_online(task, info, timeout, before)
            if not ready:
                started = [p['pid'] for p in llama_model_running(info) if p['pid'] not in before]
                stopped = _llama_stop_owned(info, started)
                restore = {'ok': True, 'msg': 'No restoration needed'}
                if mode == 'serial' and _SERIAL_PENDING and not _SERIAL_PENDING.get('leases'):
                    restore_ok, restore_msg = _llama_restore_main(_SERIAL_PENDING)
                    restore = {'ok': restore_ok, 'msg': restore_msg}
                    if restore_ok:
                        _SERIAL_PENDING = None
                elif mode == 'serial' and _SERIAL_PENDING:
                    restore = {'ok': True, 'msg': 'Other serial tasks still hold valid leases; main model remains paused'}
                return _llama_error('Target model failed health/port/model verification after launch: ' + detail,
                                    stopped_task_pids=stopped, restore=restore)
            serial = mode == 'serial' and _SERIAL_PENDING is not None
            return _llama_new_lease(task, info, mode, why + '; ' + detail,
                                    [p['pid'] for p in new], serial=serial)
        finally:
            _llama_remove_temp(tmp)


def llama_release(task, lease=None):
    """按租约释放；无匹配租约绝不停进程。同一任务最后一个租约才清理其自有进程。"""
    task = str(task or '').strip().lower()
    with _LLAMA_LOCK:
        global _SERIAL_PENDING
        rec = _LLAMA_LEASES.get(lease or '')
        if not rec or rec.get('task') != task:
            return _llama_error('Lease does not exist, was already released, or does not match the task; no process was stopped',
                                stopped_task_pids=[], restored=False)
        rec = _LLAMA_LEASES.pop(lease)
        if _SERIAL_PENDING:
            _SERIAL_PENDING.get('leases', set()).discard(lease)
        remaining = [k for k, v in _LLAMA_LEASES.items() if v.get('task') == task]
        out = {'stopped_task_pids': [], 'restored': False, 'remaining_task_leases': len(remaining)}
        if remaining:
            # 把本租约记录的自有 PID 交给剩余租约，确保最后一次释放仍能完整清理。
            _LLAMA_LEASES[remaining[0]]['owned_pids'].update(rec.get('owned_pids') or set())
            return dict({'ok': True}, output=out, **out)
        info = llama_sched_parse(llama_cmd_path(task)) or {
            'model': '', 'model_abs': rec.get('model_abs') or '', 'port': rec.get('port') or 0}
        if not info.get('model') and info.get('model_abs'):
            info['model'] = info['model_abs']
        out['stopped_task_pids'] = _llama_stop_owned(info, rec.get('owned_pids') or set())
        if out['stopped_task_pids'] and not _llama_wait_pids_gone(out['stopped_task_pids']):
            _LLAMA_LEASES[lease] = rec
            if _SERIAL_PENDING and rec.get('serial'):
                _SERIAL_PENDING.setdefault('leases', set()).add(lease)
            return _llama_error('Target-model processes did not exit within the time limit; main model was not restored. Retry with the same lease', **out)
        restore_ok, restore_msg = True, 'No main-model restoration needed'
        if _SERIAL_PENDING and not _SERIAL_PENDING.get('leases'):
            restore_ok, restore_msg = _llama_restore_main(_SERIAL_PENDING)
            out['restored'] = restore_ok
            out['restart_main'] = restore_msg
            if restore_ok:
                _SERIAL_PENDING = None
            else:
                # 目标清理已完成，但恢复失败；保留租约与 pending，调用方可安全重试恢复。
                _LLAMA_LEASES[lease] = rec
                _SERIAL_PENDING.setdefault('leases', set()).add(lease)
                rec['owned_pids'] = set()
                return _llama_error(restore_msg, **out)
        out['restart_main'] = restore_msg
        _host_unregister_llama(out['stopped_task_pids'])
        return dict({'ok': True}, output=out, **out)


def llama_autostart():
    """CodeChat自启动：main 按需启动；vision/audio 仅在资源与端口允许并行时启动。"""
    if HOST_STOPPING:
        return {}
    cfg = CONFIG.get('llama_sched') or {}
    if not cfg.get('auto'):
        return {}
    results = {}
    if os.path.isfile(llama_cmd_path('main')):
        results['main'] = llama_ensure('main')
    for task in ('vision', 'audio'):
        if os.path.isfile(llama_cmd_path(task)):
            results[task] = llama_ensure(task, allow_serial=False)
    for task, result in results.items():
        if result.get('ok'):
            log('OK', 'llama.cpp 自启动 %s: %s（端口 %s）' %
                (task, result.get('mode'), result.get('port')))
        else:
            log('WARN', 'llama.cpp 自启动 %s  skipped/failed: %s' % (task, result.get('error')))
    return results


def _llama_sched_http(handler, path, body):
    """/api/llama/* 调度端点（统一实例凭证闸门内）。"""
    args = body.get('args') if isinstance((body or {}).get('args'), dict) else (body or {})
    cfg = CONFIG.get('llama_sched') or {}
    if path.endswith('/parse'):
        info = llama_sched_parse(args.get('cmd') or llama_cmd_path('vision'))
        if not info:
            return handler.send_json({'success': False, 'error': 'CMD parsing failed'}, 400)
        return handler.send_json({'success': True, 'output': {
            'info': _llama_public_info(info), 'needGB': llama_mem_needed_gb(info)}})
    if path.endswith('/resources'):
        return handler.send_json({'success': True, 'output': llama_resources()})
    if path.endswith('/cmds'):
        return handler.send_json({'success': True, 'output': llama_cmd_status()})
    if path.endswith('/ensure'):
        return handler.send_json({'success': True, 'output': llama_ensure(args.get('task') or 'vision')})
    if path.endswith('/release'):
        return handler.send_json({'success': True, 'output': llama_release(
            args.get('task') or 'vision', args.get('lease') or '')})
    if path.endswith('/decide'):
        info = llama_sched_parse(args.get('cmd') or llama_cmd_path('vision'))
        if not info:
            return handler.send_json({'success': False, 'error': 'CMD parsing failed'}, 400)
        reserve = args.get('reserveMB') if args.get('reserveMB') is not None else cfg.get('reserveMB')
        if reserve is None:
            reserve = 1024
        resources = llama_resources()
        mode, why = llama_sched_decide(info, reserve, resources)
        return handler.send_json({'success': True, 'output': {
            'mode': mode, 'why': why, 'needGB': llama_mem_needed_gb(info), 'resources': resources}})
    if path.endswith('/start'):
        ok, msg = llama_start(args.get('cmd') or '', exe_override=args.get('exeOverride') or None)
        return handler.send_json({'success': ok, 'output': msg} if ok else
                                 {'success': False, 'error': msg}, 200 if ok else 400)
    if path.endswith('/stop'):
        pids = llama_stop(args.get('port'))
        return handler.send_json({'success': True, 'output': 'Stop requested for %d process(es): %s' % (len(pids), pids)})
    if path.endswith('/status'):
        procs = llama_processes()
        tasks = {}
        for name in _LLAMA_TASKS:
            info = llama_sched_parse(llama_cmd_path(name))
            task_procs = llama_model_running(info, procs) if info else []
            tasks[name] = {
                'exists': bool(info), 'online': llama_task_online(name, info, procs) if info else False,
                'port': info.get('port') if info else None,
                'model': os.path.basename(info.get('model') or '') if info else '',
                'pids': [p['pid'] for p in task_procs],
                'needGB': llama_mem_needed_gb(info) if info else None,
            }
        return handler.send_json({'success': True, 'output': {
            'pids': [p['pid'] for p in procs], 'online': any(x['online'] for x in tasks.values()),
            'tasks': tasks, 'serial_pending': bool(_SERIAL_PENDING),
            'active_leases': len(_LLAMA_LEASES)}})
    return handler.send_json({'success': False, 'error': 'unknown op'}, 404)


def _aiork_http(handler, path, body):
    """/api/aiork/* 分发。死代码原则：插件未安装/未启用 → 404，无任何副作用。"""
    if not _aiork_active():
        return handler.send_json({'success': False, 'error': 'ai_ork plugin is not installed or enabled'}, 404)
    if path == '/api/aiork/register':
        if not token_ok(handler.headers):
            return handler.send_json({'success': False, 'error': 'invalid token'}, 401)
        _AIORK['token'] = secrets.token_urlsafe(24)
        _AIORK['registered_at'] = time.time()
        _AIORK['quota_used'] = 0
        _AIORK['quota_total'] = max(0, min(int(body.get('quota') or 500), 1000000))
        _AIORK['providers'] = body.get('providers') if isinstance(body.get('providers'), dict) else {}
        dm = body.get('default_member')
        _AIORK['default_member'] = dm if isinstance(dm, dict) else None
        log('INFO', 'ai_ork 端口已开放，ork_token 已生成（额度 %d）' % _AIORK['quota_total'])
        return handler.send_json({'success': True, 'ork_token': _AIORK['token'],
                                  'quota': _AIORK['quota_total']})
    if path != '/api/aiork/exec':
        return handler.send_json({'success': False, 'error': 'not found'}, 404)
    if not _aiork_authed(handler, body):
        return handler.send_json({'success': False, 'error': 'invalid ork_token'}, 401)
    out, err = _aiork_dispatch(str(body.get('op') or ''), body.get('args') or {})
    if err:
        return handler.send_json({'success': False, 'error': err}, 400)
    return handler.send_json({'success': True, 'output': out})


if __name__ == '__main__':
    # 多进程(fuzzy 多核并行)在打包 exe/Windows spawn 环境下必需
    import multiprocessing
    multiprocessing.freeze_support()
    _crash_guard()

