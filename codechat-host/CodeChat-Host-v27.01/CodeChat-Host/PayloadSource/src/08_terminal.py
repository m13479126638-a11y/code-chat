# ---------------------------- User 计算机终端 ----------------------------
# terminal: 统一执行入口, 向 AI 描述为 "User 的计算机终端"。
#   python     → 本机 Python 解释器真实执行 AI 写的代码（sys.executable -X utf8 -c）
#   cmd        → Windows cmd /c（非 Windows 回退 sh -c）
#   powershell → powershell -NoProfile -ExecutionPolicy Bypass -Command
# 输出按 Claude Code 行业惯例做"中间截断"（保头保尾）后返回；
# 未截断的完整输出按会话落盘到 <会话id>/exec/exec_history.jsonl，可经 exec_history 工具找回。
TERMINAL_ALIASES = {'py': 'python', 'python3': 'python', 'ps': 'powershell', 'pwsh': 'powershell',
                    'bat': 'cmd', 'batch': 'cmd'}


def detect_shell(code):
    """shell 省略时的自动识别: 能解析为 python AST → python；含 PS 动词/管道/$env → powershell；兜底 cmd。"""
    try:
        ast.parse(code)
        return 'python'
    except (SyntaxError, ValueError, MemoryError):
        pass
    if re.search(r'(?i)(\$env:|\$\w+\s*=|\b(get|set|new|remove|invoke|write|start|stop|clear|test)-\w+'
                 r'|\|\s*(select|where|foreach|sort|measure)\b|-recurse|-force|-erroraction)', code):
        return 'powershell'
    return 'cmd'



TERMINAL_STORE_MAX = 200 * 1024        # 历史落盘单条输出上限(字节)
TERMINAL_IO_CAP = 8 * 1024 * 1024     # terminal 子进程 stdout/stderr 落盘的读取上限（B4：CodeChat内存不随输出增长）
TERMINAL_CODE_LOG_MAX = 4000           # 历史落盘单条 code 上限(字符)
_EXEC_SEQ_CACHE = {}


def _truncate_middle(text, limit):
    """行业惯例中间截断: 保头 40% + 保尾 60%（stderr/报错通常在末尾），超限返回截断文本与标记。"""
    if len(text) <= limit:
        return text, False
    head = max(1, int(limit * 0.4))
    tail = max(1, limit - head)
    cut = len(text) - head - tail
    return text[:head] + '\n...[truncated %d chars mid-output; full output stored in history: recover via exec_history]...\n' % cut + text[-tail:], True


def _exec_history_path(sid):
    return os.path.join(_session_exec_dir(sid), 'exec_history.jsonl')


@_synchronized(_EXEC_LOCK)
def _exec_next_seq(sid):
    """会话内递增序号；首次记录时扫描既有文件取最大 seq 缓存。"""
    if sid in _EXEC_SEQ_CACHE:
        _EXEC_SEQ_CACHE[sid] += 1
        return _EXEC_SEQ_CACHE[sid]
    mx = 0
    try:
        with open(_exec_history_path(sid), 'r', encoding='utf-8') as f:
            for line in f:
                try:
                    mx = max(mx, int(json.loads(line).get('seq') or 0))
                except Exception:
                    continue
    except OSError:
        pass
    _EXEC_SEQ_CACHE[sid] = mx + 1
    return _EXEC_SEQ_CACHE[sid]


@_synchronized(_EXEC_LOCK)
def _exec_record(sid, entry):
    try:
        os.makedirs(_session_exec_dir(sid), exist_ok=True)
        with open(_exec_history_path(sid), 'a', encoding='utf-8') as f:
            f.write(json.dumps(entry, ensure_ascii=False) + '\n')
    except OSError as e:
        log('WARN', 'exec 历史写入失败(%s): %s' % (sid, e))


def tool_terminal(params):
    """User 的计算机终端：直接执行 AI 写的 python / cmd / powershell 代码。"""
    if not CONFIG.get('terminal_enabled', True):
        log('WARN', 'terminal 调用被配置禁用 (terminal_enabled=false)')
        return None, 'terminal tool disabled (core config terminal_enabled=false)'
    shell = str(params.get('shell') or '').strip().lower()
    shell = TERMINAL_ALIASES.get(shell, shell)
    code = params.get('code')
    if code is None:
        code = params.get('command') or ''
    code = str(code)
    if not shell or shell in ('auto', '自动'):
        shell = detect_shell(code)      # shell 省略 → 自动识别语法
    if shell not in ('python', 'cmd', 'powershell'):
        return None, 'shell must be one of python / cmd / powershell'
    if not code.strip():
        return None, 'missing code parameter (the code/command to run)'

    # ---------------- SecurityGate: 静态分级 + 档位决策 + AI 审查通道 ----------------
    vd = None                                  # AI 审查裁定(若有)
    gate_notice = ''
    if _fully_open():
        # 完全解放模式：不设任何拦截（含保险丝）；执行与返回全量记录照旧
        log('WARN', '完全解放模式执行(no_block_mode): %.120s' % code.replace('\n', ' | '))
    else:
        gate = security_gate(shell, code)
        tier = str(CONFIG.get('security_tier') or 'T2').upper()
        claim_id = str(params.get('__review_id') or '')
        action, reason = 'allow', ''
        if claim_id:
            # 第二跳: 取回一次性审查通道的裁定(裁定在CodeChat端生成, 前端无法伪造)
            vd = review_claim(claim_id)
            if vd is None:
                log('WARN', 'terminal 审查结论无效/过期, fail-closed 拦截: %s' % code[:120])
                return None, '[Security block] review verdict invalid or expired (fail-closed), command not executed'
            review_cache_put(shell, code, vd)
            if vd.get('verdict') == 'block':
                log('WARN', 'terminal AI审查拦截: %s | %s' % (vd.get('reason', ''), code[:120]))
                return None, '[Security review block] %s' % vd.get('reason', '')
        else:
            action, reason = tier_decision(tier, gate)
            if action == 'block':
                log('WARN', 'terminal 静态拦截[%s]: %s | %s' % (tier, reason, code[:120]))
                return None, '[Security block tier %s] %s' % (tier, reason)
        gate_notice = ''
        if action == 'review':
            if CONFIG.get('ai_review_enabled', True):
                cached = review_cached(shell, code)
                if cached is None:
                    rid, port, key = review_request(gate['signals'])
                    if not rid:
                        return None, '[Security block] review channel failed to open (fail-closed), command not executed'
                    return {'review_required': True, 'review': {
                        'id': rid, 'port': port, 'key': key,
                        'expires_in': int(CONFIG.get('review_pending_ttl') or 120)}}, None
                vd = cached
                if vd.get('verdict') == 'block':
                    log('WARN', 'terminal AI审查拦截(缓存): %s | %s' % (vd.get('reason', ''), code[:120]))
                    return None, '[Security review block] %s' % vd.get('reason', '')
            else:
                # AI 审查明确未开启：按设置放行，但必须让 AI/用户知情（不静默）
                gate_notice = ('[Security notice: unreviewed execution] this command hit danger signals (%s), '
                               'but AI review is disabled (ai_review_enabled=false). It was allowed without review according to the current settings. '
                               'Enable AI review in the core service settings if review is required.' % '; '.join(gate['signals'][:4]))
                log('WARN', 'AI review off: potentially dangerous command passed per settings (unreviewed): %s | %s' %
                    ('; '.join(gate['signals'][:4]), code[:120]))
        elif action == 'warn':
            gate_notice = '[Security notice] %s' % reason
            log('WARN', '档位%s: 检测到疑似危险但未拦截(跟随用户设置): %s | %s' %
                (tier, reason, code[:120]))
    try:
        timeout = int(params.get('timeout') or CONFIG.get('terminal_timeout') or 120)
    except (TypeError, ValueError):
        timeout = 120
    timeout = max(1, min(timeout, 600))

    roots = CONFIG.get('_roots') or []
    base = roots[0] if roots else BASE_DIR
    req_cwd = params.get('cwd')
    cwd = resolve_confined(req_cwd, base) if req_cwd else base
    if cwd is None or not os.path.isdir(cwd):
        return None, 'working directory escapes the allowed range or does not exist: %s' % req_cwd

    if shell == 'python':
        argv = [sys.executable, '-X', 'utf8', '-c', code]
    elif shell == 'cmd':
        argv = ['cmd', '/c', code] if os.name == 'nt' else ['sh', '-c', code]
    else:
        if os.name == 'nt':
            argv = ['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', code]
        else:
            exe = 'pwsh' if shutil.which('pwsh') else 'powershell'
            if not shutil.which(exe):
                return None, 'PowerShell (pwsh/powershell) not installed on this machine'
            argv = [exe, '-NoProfile', '-Command', code]
    env = dict(os.environ)
    env['PYTHONIOENCODING'] = 'utf-8'
    env['PYTHONUTF8'] = '1'

    sid = _sanitize_session_id(params.get('session_id')) or 'global'
    log('CMD', 'terminal[%s] 请求执行(%s): %s' % (sid, shell, code[:200]))
    t0 = time.time()
    timed_out = False
    cancelled = False
    task_id = str(params.get('_task_id') or '').strip()
    if task_id and len(task_id) <= 64 and re.fullmatch(r'[\w-]+', task_id):
        _task_register(task_id)          # 前端停止按钮凭此终止本进程
    else:
        task_id = ''
    proc = None
    out_f = err_f = None
    try:
        # 输出直接写临时文件：CodeChat内存不随命令输出增长（海量输出只能占磁盘临时文件）
        import tempfile
        out_f = tempfile.TemporaryFile()
        err_f = tempfile.TemporaryFile()
        kwargs = dict(cwd=cwd, stdout=out_f, stderr=err_f, env=env)
        if os.name == 'nt':
            kwargs['creationflags'] = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
        else:
            kwargs['start_new_session'] = True
        proc = subprocess.Popen(argv, **kwargs)
        if task_id:
            _task_bind_proc(task_id, proc)
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            timed_out = True
            # 先清理整棵进程树，再读取已落盘的输出，避免超时后信息全丢。
            try:
                if os.name == 'nt':
                    subprocess.run(['taskkill', '/F', '/T', '/PID', str(proc.pid)],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
                else:
                    os.killpg(proc.pid, signal.SIGKILL)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
            try: proc.wait(timeout=5)
            except Exception: pass
        ret = proc.returncode
        out_f.seek(0)
        out_b = out_f.read(TERMINAL_IO_CAP)
        err_f.seek(0)
        err_b = err_f.read(TERMINAL_IO_CAP)
    except Exception as e:
        log('ERROR', 'terminal execution error: %s | %s' % (shell, e))
        if task_id:
            _task_take_cancelled(task_id)
        return None, 'execution error: %s' % e
    finally:
        for _f in (out_f, err_f):
            try: _f.close()
            except Exception: pass
    if task_id:
        cancelled = _task_take_cancelled(task_id)
    out = (out_b or b'').decode('utf-8', errors='replace')
    err = (err_b or b'').decode('utf-8', errors='replace')
    dur = round((time.time() - t0) * 1000)

    full = out
    if err:
        full += ('\n' if full else '') + '[stderr]\n' + err
    if timed_out:
        full += ('\n' if full else '') + '[timed out after %ds; process terminated]' % timeout
    if cancelled:
        full += ('\n' if full else '') + '[manually stopped by user; process terminated]'

    seq = _exec_next_seq(sid)
    entry = {
        'seq': seq, 'ts': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
        'shell': shell, 'code': code[:TERMINAL_CODE_LOG_MAX],
        'exit_code': ret, 'duration_ms': dur,
        'output': full[:TERMINAL_STORE_MAX],
        'output_chars': len(full),
        'cancelled': cancelled,
    }
    if vd is not None:
        # CodeChat保留数据: 审查裁定与 token 估算随条目永久留存
        entry['review'] = {'verdict': vd.get('verdict'), 'risk': vd.get('risk'),
                           'tokens': vd.get('tokens'), 'model': vd.get('model', ''),
                           'reason': vd.get('reason', '')}
        entry['gate'] = gate['signals'][:8]
    _exec_record(sid, entry)

    cap = int(CONFIG.get('terminal_max_output') or 30000)
    disp, trunc = _truncate_middle(full, cap)
    if cancelled:
        log('WARN', 'terminal[%s]#%d 已被用户手动停止(%dms): %s' % (sid, seq, dur, code[:120]))
    elif timed_out:
        log('WARN', 'terminal[%s]#%d 超时(%ds): %s' % (sid, seq, timeout, code[:120]))
    elif ret == 0:
        log('OK', 'terminal[%s]#%d 完成(%dms, 退出码0): %s' % (sid, seq, dur, code[:120]))
    else:
        log('WARN', 'terminal[%s]#%d 退出码 %s(%dms): %s' % (sid, seq, ret, dur, code[:120]))
    return {
        'shell': shell, 'output': disp, 'output_chars': len(full),
        'exit_code': ret, 'duration_ms': dur, 'cwd': cwd,
        'truncated': trunc, 'history_seq': seq, 'session_id': sid,
        'cancelled': cancelled,      # 用户点了停止按钮
    }, None


def tool_exec_history(params):
    """查询 terminal 执行历史（完整未截断输出已按会话落盘 <会话id>/exec/exec_history.jsonl）。

    action:
      last   最近 n 条摘要（默认10, 上限50）——找回入口，返回 seq 清单
      get    按 seq 取该条完整输出（可选 offset 分段取长输出）
      search 按关键词检索 code/output，返回匹配条目摘要
    """
    sid = _sanitize_session_id(params.get('session_id')) or 'global'
    p = _exec_history_path(sid)
    if not os.path.isfile(p):
        return None, 'no command execution history for this session yet (created automatically after terminal runs a command)'
    action = str(params.get('action') or '').strip().lower()
    if not action:
        if params.get('id') is not None:
            action = 'get'
        elif params.get('query'):
            action = 'search'
        else:
            action = 'last'

    def _meta(e):
        return {'seq': e.get('seq'), 'ts': e.get('ts'), 'shell': e.get('shell'),
                'code': (e.get('code') or '')[:120], 'exit_code': e.get('exit_code'),
                'duration_ms': e.get('duration_ms'), 'output_chars': e.get('output_chars')}

    try:
        if action == 'last':
            n = max(1, min(int(params.get('n') or params.get('last') or 10), 50))
            from collections import deque
            dq = deque(maxlen=n)
            with open(p, 'r', encoding='utf-8') as f:
                for line in f:
                    line = line.strip()
                    if line:
                        dq.append(line)
            entries = []
            for line in dq:
                try:
                    entries.append(_meta(json.loads(line)))
                except Exception:
                    continue
            return {'session_id': sid, 'entries': entries}, None

        if action == 'get':
            try:
                seq = int(params.get('id'))
            except (TypeError, ValueError):
                return None, 'get requires an integer id parameter (the seq number, see the last response)'
            offset = max(0, int(params.get('offset') or 0))
            cap = max(1000, min(int(params.get('max_chars') or CONFIG.get('terminal_max_output') or 30000), 200000))
            with open(p, 'r', encoding='utf-8') as f:
                for line in f:
                    try:
                        e = json.loads(line)
                    except Exception:
                        continue
                    if int(e.get('seq') or 0) != seq:
                        continue
                    out = e.get('output') or ''
                    chunk = out[offset:offset + cap]
                    return {'session_id': sid, 'entry': _meta(e),
                            'output': chunk, 'offset': offset,
                            'has_more': offset + cap < len(out),
                            'output_stored_chars': len(out)}, None
            return None, 'no execution record with seq=%d' % seq

        if action == 'search':
            q = str(params.get('query') or '').strip()
            if not q:
                return None, 'search requires a query parameter'
            hits = []
            with open(p, 'r', encoding='utf-8') as f:
                for line in f:
                    if q not in line:
                        continue
                    try:
                        e = json.loads(line)
                    except Exception:
                        continue
                    hits.append(_meta(e))
                    if len(hits) >= 20:
                        break
            return {'session_id': sid, 'query': q, 'entries': hits}, None
    except OSError as e:
        return None, 'history read failed: %s' % e
    return None, 'unknown action: %s (available: last/get/search)' % action


def tool_sysinfo(params):
    uname = platform.uname()
    info = {
        'os': uname.system, 'release': uname.release, 'version': uname.version,
        'machine': uname.machine, 'hostname': uname.node,
        'python': platform.python_version(),
        'cpu_count': os.cpu_count(),
        'server_version': VERSION,
        'allowed_dirs': CONFIG.get('allowed_dirs'),
        'security_tier': CONFIG.get('security_tier')
    }
    log('INFO', '查询system info')
    return info, None


def tool_screenshot(params):
    try:
        from PIL import ImageGrab
        import io, base64
        img = ImageGrab.grab()
        buf = io.BytesIO()
        img.save(buf, format='PNG')
        b64 = base64.b64encode(buf.getvalue()).decode('ascii')
        log('OK', '截图完成: %dx%d' % img.size)
        return {'image_base64': b64, 'width': img.size[0], 'height': img.size[1], 'format': 'png'}, None
    except ImportError:
        log('WARN', '截图失败: 未安装 Pillow (pip install Pillow)')
        return None, 'screenshot requires Pillow: pip install Pillow, then restart the service'
    except Exception as e:
        log('ERROR', 'screenshot error: %s' % e)
        return None, 'screenshot error: %s' % e


# ============================================================
# 联网抓取工具
# 由本机直接访问目标网页并清洗为纯文本, 供 AI 阅读;
# 取代浏览器端经 CORS 代理的抓取方式, 解决 AI 无法正常上网的问题。
# ============================================================
