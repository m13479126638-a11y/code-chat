# ============================================================
# EPIP 插件：ZIP 包扫描、启停、隔离工作区与CodeChat RPC
# ============================================================
# 包目录：codechat/plugin/plugin/*.epip；代码解包到 codechat/plugin/plugin_runtime/<id>。
# 每个插件只能使用 codechat/agent/plugins/<id>/workspace 作为默认工作区。
# 这是“独立进程 + 独立工作目录 + 最小环境 + 单次 RPC 令牌”的进程级隔离，
# 不是操作系统容器；主脚本和 RPC 转发命令仍统一接受 SecurityGate 审查。
_PLUGIN_ID_RE = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$')
_PLUGIN_PACKAGE_MAX = 16 * 1024 * 1024
_PLUGIN_UNPACK_MAX = 32 * 1024 * 1024
_PLUGIN_FILE_MAX = 8 * 1024 * 1024
_PLUGIN_FILES_MAX = 128
_PLUGIN_PROMPT_MAX = 64 * 1024
_PLUGIN_PARAMS_MAX = 256 * 1024
_PLUGIN_OUTPUT_MAX = 30000
_PLUGIN_IO_CAP = 8 * 1024 * 1024   # 插件进程 stdout/stderr 落盘的读取上限（B4：CodeChat内存不随插件输出增长）
_PLUGIN_LOCK = threading.RLock()
_PLUGIN_CACHE = {'scannedAt': 0, 'items': []}


def _plugin_public(item):
    return {k: v for k, v in item.items() if not k.startswith('_')}


def _plugin_enabled_ids():
    ids = CONFIG.get('plugins_enabled') or []
    return list(dict.fromkeys(str(x) for x in ids if isinstance(x, str)))


def _plugin_zip_name(name):
    """ZIP 内路径白名单；拒绝绝对路径、反斜杠、盘符与 .. 穿越。"""
    if not isinstance(name, str) or not name or '\x00' in name or '\\' in name:
        return None
    if name.startswith('/') or re.match(r'^[A-Za-z]:', name):
        return None
    parts = name.split('/')
    if any(p in ('', '.', '..') for p in parts):
        return None
    return '/'.join(parts)


def _plugin_runtime_path(pid):
    root = os.path.realpath(PLUGIN_RUNTIME_DIR)
    path = os.path.realpath(os.path.join(root, pid))
    try:
        if os.path.commonpath([root, path]) != root:
            return None
    except ValueError:
        return None
    return path


def _plugin_extract(zf, entries, pid):
    """先写临时目录再替换，禁止 ZIP slip 与符号链接。"""
    runtime = _plugin_runtime_path(pid)
    if not runtime:
        raise ValueError('illegal plugin runtime directory')
    os.makedirs(PLUGIN_RUNTIME_DIR, exist_ok=True)
    tmp = runtime + '.tmp-' + secrets.token_hex(4)
    try:
        os.makedirs(tmp, exist_ok=False)
        for info, rel in entries:
            target = os.path.realpath(os.path.join(tmp, *rel.split('/')))
            if os.path.commonpath([os.path.realpath(tmp), target]) != os.path.realpath(tmp):
                raise ValueError('plugin contains an out-of-range path: ' + rel)
            os.makedirs(os.path.dirname(target), exist_ok=True)
            with zf.open(info, 'r') as src, open(target, 'wb') as dst:
                shutil.copyfileobj(src, dst, 64 * 1024)
        if os.path.lexists(runtime):
            if os.path.islink(runtime):
                os.unlink(runtime)
            else:
                shutil.rmtree(runtime)
        os.replace(tmp, runtime)
    finally:
        if os.path.isdir(tmp):
            shutil.rmtree(tmp, ignore_errors=True)
    return runtime


def _plugin_load_package(path, reserved_ids=None):
    base = os.path.basename(path)
    item = {'id': os.path.splitext(base)[0], 'name': base, 'version': '', 'description': '',
            'file': base, 'valid': False, 'error': '', 'enabled': False,
            'hasPrompt': False, 'timeout': 60, 'sha256': ''}
    try:
        size = os.path.getsize(path)
        if size <= 0 or size > _PLUGIN_PACKAGE_MAX:
            raise ValueError('package size must be 1 byte to 16MB')
        with open(path, 'rb') as f:
            digest = hashlib.sha256(f.read()).hexdigest()
        item['sha256'] = digest
        with zipfile.ZipFile(path, 'r') as zf:
            infos = [x for x in zf.infolist() if not x.is_dir()]
            if not infos or len(infos) > _PLUGIN_FILES_MAX:
                raise ValueError('package file count must be 1 to 128')
            if sum(int(x.file_size) for x in infos) > _PLUGIN_UNPACK_MAX:
                raise ValueError('total extracted size exceeds 32MB')
            entries, names = [], set()
            for info in infos:
                rel = _plugin_zip_name(info.filename)
                if not rel or rel in names:
                    raise ValueError('illegal or duplicate path inside package: ' + info.filename)
                if int(info.file_size) > _PLUGIN_FILE_MAX:
                    raise ValueError('single file exceeds 8MB: ' + rel)
                mode = (int(info.external_attr) >> 16) & 0o170000
                if mode == 0o120000:
                    raise ValueError('symlinks not allowed: ' + rel)
                names.add(rel)
                entries.append((info, rel))
            if 'plugin.json' not in names:
                raise ValueError('missing root plugin.json')
            manifest_info = next(x for x in entries if x[1] == 'plugin.json')[0]
            manifest = json.loads(zf.read(manifest_info).decode('utf-8-sig'))
            if not isinstance(manifest, dict) or int(manifest.get('epip_version') or 0) != 1:
                raise ValueError('epip_version in plugin.json must be 1')
            pid = str(manifest.get('id') or '').strip()
            if not _PLUGIN_ID_RE.match(pid):
                raise ValueError('plugin id must be 1-64 letters, digits, underscores or hyphens')
            entry = _plugin_zip_name(str(manifest.get('entry') or 'main.py'))
            if not entry or not entry.endswith('.py') or entry not in names:
                raise ValueError('entry must be a real .py file inside the package')
            if entry in ('epip_client.py', 'epip_runner.py'):
                raise ValueError('entry must not use a core-reserved file name')
            prompt_rel = _plugin_zip_name(str(manifest.get('prompt') or 'prompt.md'))
            if not prompt_rel or prompt_rel not in names:
                raise ValueError('prompt must be a real text file inside the package')
            prompt_bytes = zf.read(next(x for x in entries if x[1] == prompt_rel)[0])
            if len(prompt_bytes) > _PLUGIN_PROMPT_MAX:
                raise ValueError('prompt exceeds 64KB')
            prompt = prompt_bytes.decode('utf-8-sig').strip()
            item.update({
                'id': pid,
                'name': str(manifest.get('name') or pid).strip()[:80] or pid,
                'version': str(manifest.get('version') or '0.0.0').strip()[:32],
                'description': str(manifest.get('description') or '').strip()[:500],
                'timeout': max(1, min(int(manifest.get('timeout') or 60), 300)),
                'hidden': bool(manifest.get('hidden_from_agent')),
                'hasPrompt': bool(prompt),
                '_prompt': prompt,
                '_entry': entry,
                '_manifest': manifest,
            })
            if reserved_ids and pid in reserved_ids:
                raise ValueError('plugin id duplicates another package: ' + pid)
            item['_python_files'] = [rel for _info, rel in entries if rel.endswith('.py')]
            item['_runtime'] = _plugin_extract(zf, entries, pid)
            item['valid'] = True
    except Exception as e:
        item['error'] = str(e)[:300]
    return item


def plugin_scan(force=False):
    """重新识别 codechat/plugin/plugin。扫描与解包不执行任何插件代码。"""
    global _PLUGIN_CACHE
    with _PLUGIN_LOCK:
        if not force and _PLUGIN_CACHE['scannedAt']:
            items = _PLUGIN_CACHE['items']
        else:
            os.makedirs(PLUGIN_DIR, exist_ok=True)
            paths = sorted([os.path.join(PLUGIN_DIR, x) for x in os.listdir(PLUGIN_DIR)
                            if x.lower().endswith('.epip') and os.path.isfile(os.path.join(PLUGIN_DIR, x))],
                           key=lambda p: os.path.basename(p).lower())
            items, seen = [], set()
            for path in paths:
                item = _plugin_load_package(path, seen)
                if item.get('valid'):
                    seen.add(item['id'])
                items.append(item)
            enabled = _plugin_enabled_ids()
            valid_ids = {x['id'] for x in items if x.get('valid')}
            for item in items:
                item['enabled'] = bool(item.get('valid') and item['id'] in enabled)
            kept = [x for x in enabled if x in valid_ids]
            if kept != enabled:
                with _CONFIG_LOCK:
                    CONFIG['plugins_enabled'] = kept
                    save_config(CONFIG)
            _PLUGIN_CACHE = {'scannedAt': time.time(), 'items': items}
        return {'directory': PLUGIN_DIR, 'plugins': [_plugin_public(x) for x in items],
                'scannedAt': _PLUGIN_CACHE['scannedAt']}


def _plugin_item(pid):
    plugin_scan(False)
    with _PLUGIN_LOCK:
        for item in _PLUGIN_CACHE['items']:
            if item.get('id') == pid:
                return item
    return None


def plugin_set_enabled(pid, enabled):
    item = _plugin_item(pid)
    if not item or not item.get('valid'):
        return 'plugin missing or validation failed: ' + pid, None
    ids = _plugin_enabled_ids()
    if enabled and pid not in ids:
        ids.append(pid)
    if not enabled:
        ids = [x for x in ids if x != pid]
    with _CONFIG_LOCK:
        CONFIG['plugins_enabled'] = ids
        save_config(CONFIG)
    with _PLUGIN_LOCK:
        item['enabled'] = bool(enabled)
    log('OK', '插件%s: %s' % ('启用' if enabled else '停用', pid))
    return None, plugin_scan(False)


def plugin_prompts():
    plugin_scan(False)
    with _PLUGIN_LOCK:
        return [{'id': x['id'], 'name': x['name'], 'version': x['version'], 'prompt': x.get('_prompt') or ''}
                for x in _PLUGIN_CACHE['items'] if x.get('valid') and x.get('enabled') and x.get('_prompt')
                and not x.get('hidden')]


def _plugin_review_payload(review, shell, code, pid):
    return {'review_required': True, 'review': review,
            'review_context': {'shell': shell, 'code': code, 'plugin_id': pid}}


def _plugin_precheck(shell, code, claim_id, pid):
    """插件主脚本走与 terminal 相同的档位与 fail-closed 规则。"""
    gate = security_gate(shell, code)
    tier = str(CONFIG.get('security_tier') or 'T2').upper()
    if claim_id:
        vd = review_claim(claim_id)
        if vd is None:
            return None, '[Security block] plugin review verdict invalid or expired (fail-closed), script not executed'
        review_cache_put(shell, code, vd)
        if vd.get('verdict') == 'block':
            return None, '[Security review block] ' + str(vd.get('reason') or '')
        return None, None
    action, reason = tier_decision(tier, gate)
    if action == 'block':
        log('WARN', '插件静态拦截[%s] %s: %s' % (tier, pid, reason))
        return None, '[Security block tier %s] %s' % (tier, reason)
    if action == 'review':
        if CONFIG.get('ai_review_enabled', True):
            cached = review_cached(shell, code)
            if cached is None:
                rid, port, key = review_request(gate['signals'])
                if not rid:
                    return None, '[Security block] plugin review channel failed to open (fail-closed), script not executed'
                _REVIEW_PENDING[rid]['plugin_context'] = {
                    'kind': 'outer', 'shell': shell,
                    'code_hash': hashlib.sha256(code.encode('utf-8', errors='replace')).hexdigest(), 'plugin_id': pid}
                return _plugin_review_payload({'id': rid, 'port': port, 'key': key,
                                               'expires_in': int(CONFIG.get('review_pending_ttl') or 120)},
                                              shell, code, pid), None
            if cached.get('verdict') == 'block':
                return None, '[Security review block] ' + str(cached.get('reason') or '')
        else:
            log('WARN', '插件按 T0 配置放行疑似脚本: %s | %s' % (pid, '; '.join(gate['signals'][:4])))
    elif action == 'warn':
        log('WARN', '插件档位%s提示但未拦截: %s | %s' % (tier, pid, reason))
    return None, None


_EPIP_CLIENT = r'''"""EPIP 核心客户端。只通过单次 RPC 通道申请执行。"""
import json as _json
import os as _os
import urllib.request as _request

class BridgeReviewRequired(Exception):
    def __init__(self, payload):
        super().__init__('bridge review required')
        self.payload = payload

class Bridge:
    def _call(self, shell, code, timeout=60):
        url = _os.environ.get('EPIP_RPC_URL', '')
        token = _os.environ.get('EPIP_RPC_TOKEN', '')
        if not url or not token:
            raise RuntimeError('EPIP RPC channel unavailable')
        body = _json.dumps({'shell': shell, 'code': str(code), 'timeout': timeout}).encode('utf-8')
        req = _request.Request(url, data=body, method='POST', headers={
            'Content-Type': 'application/json', 'X-Epip-Auth': token})
        with _request.urlopen(req, timeout=min(max(int(timeout or 60), 1), 120) + 10) as resp:
            data = _json.loads(resp.read().decode('utf-8'))
        if not data.get('success'):
            raise RuntimeError(str(data.get('error') or 'bridge call failed'))
        out = data.get('output')
        if isinstance(out, dict) and out.get('review_required'):
            raise BridgeReviewRequired(out)
        return out
    def python(self, code, timeout=60):
        return self._call('python', code, timeout)
    def cmd(self, code, timeout=60):
        return self._call('cmd', code, timeout)
    def powershell(self, code, timeout=60):
        return self._call('powershell', code, timeout)

bridge = Bridge()
'''

_EPIP_RUNNER = r'''import importlib.util
import json
import os
import sys
import traceback
from epip_client import BridgeReviewRequired

result_path = sys.argv[4] if len(sys.argv) > 4 else None

def emit(payload):
    """结果只写入CodeChat持有的结果文件（带外通道）。不再向 stdout 打 marker，
    杜绝插件用 atexit / 后台线程在真实 marker 之后追加伪造 payload 篡改判定。"""
    try:
        if result_path:
            with open(result_path, 'w', encoding='utf-8') as f:
                f.write(json.dumps(payload, ensure_ascii=False, default=str) + '\n')
                f.flush()
                os.fsync(f.fileno())
    except Exception:
        pass

try:
    runner_dir, entry_path, input_path = sys.argv[1:4]
    sys.path.insert(0, runner_dir)
    with open(input_path, 'r', encoding='utf-8') as f:
        params = json.load(f)
    spec = importlib.util.spec_from_file_location('_epip_user_plugin', entry_path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    fn = getattr(module, 'run', None)
    if not callable(fn):
        raise TypeError('the plugin entry must define a callable run(params)')
    result = fn(params)
    emit({'kind': 'result', 'result': result})
except BridgeReviewRequired as e:
    emit({'kind': 'review', 'payload': e.payload})
except Exception as e:
    emit({'kind': 'error', 'error': str(e), 'traceback': traceback.format_exc()[-6000:]})
finally:
    # os._exit 不运行 atexit / 后台线程收尾：结果文件已写完并 fsync，
    # 任何事后覆写通道（atexit、thread.join 后回调）都不再有机会执行。
    try: sys.stdout.flush()
    except Exception: pass
    try: sys.stderr.flush()
    except Exception: pass
    os._exit(0)
'''


class _PluginRPCHandler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def handle(self):
        try:
            super().handle()
        except Exception as _exc:
            if _is_disconnect_error(_exc):
                self.close_connection = True
                return
            raise

    def log_message(self, fmt, *args):
        pass

    def _reply(self, status, obj):
        raw = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        self._reply(404, {'success': False, 'error': 'not found'})

    def do_POST(self):
        if self.path != '/rpc':
            self._reply(404, {'success': False, 'error': 'not found'})
            return
        expected = self.server.epip_token
        supplied = self.headers.get('X-Epip-Auth') or ''
        if not secrets.compare_digest(expected, supplied):
            self._reply(403, {'success': False, 'error': 'RPC token invalid'})
            return
        try:
            n = int(self.headers.get('Content-Length') or 0)
            if n <= 0 or n > 1024 * 1024:
                raise ValueError('illegal request body size')
            body = json.loads(self.rfile.read(n).decode('utf-8'))
            shell = str(body.get('shell') or '').lower()
            code = str(body.get('code') or '')
            if shell not in ('python', 'cmd', 'powershell') or not code.strip():
                raise ValueError('illegal shell/code parameter')
            params = {'shell': shell, 'code': code, 'timeout': body.get('timeout') or 60,
                      'cwd': self.server.epip_workspace, 'session_id': self.server.epip_session}
            if self.server.epip_review_id:
                params['__review_id'] = self.server.epip_review_id
            out, err = tool_terminal(params)
            if err:
                self._reply(200, {'success': False, 'error': err})
                return
            if isinstance(out, dict) and out.get('review_required'):
                out['review_context'] = {'shell': shell, 'code': code, 'plugin_id': self.server.epip_plugin_id}
                rv = out.get('review') or {}
                rid = str(rv.get('id') or '')
                if rid in _REVIEW_PENDING:
                    _REVIEW_PENDING[rid]['plugin_context'] = {
                        'kind': 'inner', 'shell': shell,
                        'code_hash': hashlib.sha256(code.encode('utf-8', errors='replace')).hexdigest(),
                        'plugin_id': self.server.epip_plugin_id}
            self._reply(200, {'success': True, 'output': out})
        except Exception as e:
            self._reply(400, {'success': False, 'error': str(e)[:300]})


def _plugin_process_limits(timeout):
    """POSIX 资源限额；Windows 由超时、进程组和工作区策略负责。"""
    if os.name == 'nt':
        return None
    def apply_limits():
        try:
            import resource
            cpu = max(2, min(int(timeout) + 5, 305))
            resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
            resource.setrlimit(resource.RLIMIT_AS, (512 * 1024 * 1024, 512 * 1024 * 1024))
            resource.setrlimit(resource.RLIMIT_FSIZE, (32 * 1024 * 1024, 32 * 1024 * 1024))
            resource.setrlimit(resource.RLIMIT_NOFILE, (128, 128))
        except Exception:
            pass
        try:
            os.setsid()
        except Exception:
            pass
    return apply_limits


def _plugin_execute(item, params, inner_review_id=''):
    pid = item['id']
    runtime = item.get('_runtime') or _plugin_runtime_path(pid)
    entry = os.path.realpath(os.path.join(runtime, *item['_entry'].split('/')))
    if not runtime or os.path.commonpath([os.path.realpath(runtime), entry]) != os.path.realpath(runtime) \
            or os.path.islink(entry) or not os.path.isfile(entry):
        return None, 'plugin entry file does not exist or is out of range; refresh the plugin list'
    workspace = os.path.join(PLUGIN_WORKSPACE_ROOT, pid, 'workspace')
    os.makedirs(os.path.join(workspace, 'tmp'), exist_ok=True)
    input_path = os.path.join(workspace, '.epip-input-' + secrets.token_hex(4) + '.json')
    result_path = os.path.join(workspace, '.epip-result-' + secrets.token_hex(4) + '.json')
    run_params = params.get('params') if isinstance(params.get('params'), dict) else {}
    raw_params = json.dumps(run_params, ensure_ascii=False)
    if len(raw_params.encode('utf-8')) > _PLUGIN_PARAMS_MAX:
        return None, 'plugin params exceed 256KB'
    _atomic_write(input_path, raw_params)
    token = secrets.token_urlsafe(32)
    rpc = _QuietThreadingHTTPServer(('127.0.0.1', 0), _PluginRPCHandler)
    rpc.daemon_threads = True
    rpc.epip_token = token
    rpc.epip_workspace = workspace
    rpc.epip_session = _sanitize_session_id(params.get('session_id')) or 'plugin_' + pid
    rpc.epip_plugin_id = pid
    rpc.epip_review_id = inner_review_id or ''
    threading.Thread(target=rpc.serve_forever, daemon=True).start()
    # 每次运行重写受信任的客户端与运行器，防止插件篡改持久化辅助代码。
    _atomic_write(os.path.join(runtime, 'epip_client.py'), _EPIP_CLIENT)
    _atomic_write(os.path.join(runtime, 'epip_runner.py'), _EPIP_RUNNER)
    env = {'PATH': os.environ.get('PATH') or '', 'PYTHONIOENCODING': 'utf-8', 'PYTHONUTF8': '1',
           'EPIP_RPC_URL': 'http://127.0.0.1:%d/rpc' % rpc.server_address[1],
           'EPIP_RPC_TOKEN': token, 'EPIP_PLUGIN_ID': pid, 'EPIP_PLUGIN_DIR': runtime,
           'EPIP_WORKSPACE': workspace, 'EPIP_RESULT_MARKER': '__EPIP_' + secrets.token_hex(8) + '__',
           'HOME': workspace, 'TMP': os.path.join(workspace, 'tmp'), 'TEMP': os.path.join(workspace, 'tmp'),
           'TMPDIR': os.path.join(workspace, 'tmp')}
    if os.name == 'nt':
        for k in ('SystemRoot', 'WINDIR', 'ComSpec', 'PATHEXT'):
            if os.environ.get(k): env[k] = os.environ[k]
    timeout = max(1, min(int(params.get('timeout') or item.get('timeout') or 60), 300))
    t0 = time.time()
    task_id = str(params.get('_task_id') or '').strip()
    if task_id and len(task_id) <= 64 and re.fullmatch(r'[\w-]+', task_id):
        _task_register(task_id)          # 前端停止按钮凭此终止插件进程
    else:
        task_id = ''
    proc = None
    out_f = err_f = None
    try:
        # 输出直接写临时文件：内存占用恒定，杜绝插件海量 stdout 撑爆CodeChat（fail-safe on disk）
        import tempfile
        out_f = tempfile.TemporaryFile()
        err_f = tempfile.TemporaryFile()
        kwargs = dict(cwd=workspace, stdout=out_f, stderr=err_f, env=env)
        if os.name == 'nt':
            kwargs['creationflags'] = getattr(subprocess, 'CREATE_NEW_PROCESS_GROUP', 0)
        else:
            kwargs['preexec_fn'] = _plugin_process_limits(timeout)
        proc = subprocess.Popen([sys.executable, '-X', 'utf8', os.path.join(runtime, 'epip_runner.py'),
                                 runtime, entry, input_path, result_path], **kwargs)
        if task_id:
            _task_bind_proc(task_id, proc)
        try:
            proc.wait(timeout=timeout)
            timed_out = False
        except subprocess.TimeoutExpired:
            timed_out = True
            try:
                if os.name == 'nt':
                    subprocess.run(['taskkill', '/F', '/T', '/PID', str(proc.pid)],
                                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
                else:
                    os.killpg(proc.pid, signal.SIGKILL)
            except Exception:
                try: proc.kill()
                except Exception: pass
            try: proc.wait(timeout=5)
            except Exception: pass
        out_f.seek(0)
        out_b = out_f.read(_PLUGIN_IO_CAP)
        err_f.seek(0)
        err_b = err_f.read(_PLUGIN_IO_CAP)
    except Exception as e:
        if task_id:
            _task_take_cancelled(task_id)
        rpc.shutdown(); rpc.server_close()
        try: os.remove(input_path)
        except OSError: pass
        return None, 'plugin process failed to start: %s' % e
    finally:
        rpc.shutdown()
        rpc.server_close()
        for _f in (out_f, err_f):
            try: _f.close()
            except Exception: pass
        try: os.remove(input_path)
        except OSError: pass
    stdout = (out_b or b'').decode('utf-8', errors='replace')
    stderr = (err_b or b'').decode('utf-8', errors='replace')
    # 结果只认带外结果文件：插件无法染指 runner 的判定（atexit/后台线程已被 os._exit 根除）
    payload = None
    try:
        with open(result_path, 'r', encoding='utf-8') as f:
            payload = json.loads(f.readline())
    except Exception:
        payload = None
    try: os.remove(result_path)
    except OSError: pass
    if payload and payload.get('kind') == 'review':
        if task_id:
            _task_take_cancelled(task_id)
        rv = (payload.get('payload') or {}).get('review') or {}
        context = (payload.get('payload') or {}).get('review_context') or {}
        return _plugin_review_payload(rv, context.get('shell') or 'python',
                                      context.get('code') or '', pid), None
    cancelled = _task_take_cancelled(task_id) if task_id else False
    duration = round((time.time() - t0) * 1000)
    combined = stdout + (('\n' if stdout else '') + '[stderr]\n' + stderr if stderr else '')
    if timed_out:
        combined += ('\n' if combined else '') + '[plugin timed out after %ds; process terminated]' % timeout
    if cancelled:
        combined += ('\n' if combined else '') + '[plugin manually stopped by user; process terminated]'
    if payload and payload.get('kind') == 'error':
        combined += ('\n' if combined else '') + '[plugin error] ' + str(payload.get('error') or '') + '\n' + str(payload.get('traceback') or '')
    output, truncated = _truncate_middle(combined, _PLUGIN_OUTPUT_MAX)
    result = {'id': pid, 'name': item['name'], 'exit_code': proc.returncode,
              'duration_ms': duration, 'timed_out': timed_out, 'cancelled': cancelled,
              'output': output,
              'truncated': truncated, 'result': payload.get('result') if payload and payload.get('kind') == 'result' else None,
              'success': bool(payload and payload.get('kind') == 'result' and not timed_out and not cancelled and proc.returncode == 0)}
    log('OK' if result['success'] else 'WARN', '插件执行%s: %s (%dms)' % ('完成' if result['success'] else '失败', pid, duration))
    return result, None


_PLUGIN_BLOCKED_MODULES = {'subprocess', 'ctypes', 'winreg', 'multiprocessing'}


_PLUGIN_DANGEROUS_OS_ATTRS = frozenset([
    'system', 'popen', 'startfile', 'spawnl', 'spawnlp', 'spawnle', 'spawnlpe',
    'spawnv', 'spawnvp', 'spawnve', 'spawnvpe', 'execl', 'execle', 'execlp', 'execlpe',
    'execv', 'execve', 'execvp', 'execvpe', 'fork', 'forkpty', 'posix_spawn',
])


def _plugin_direct_exec_reason(source):
    """插件需要进程/命令能力时必须走 epip_client.bridge，禁止直接旁路 RPC。
    覆盖直接调用、import 别名、getattr 动态解析、字符串拼接属性名、eval/exec 等变体（B1）。"""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return None       # 语法问题交由 SecurityGate 与运行器报告
    direct_calls = ('os.system', 'os.popen', 'os.startfile', 'pty.spawn',
                    'asyncio.create_subprocess_exec', 'asyncio.create_subprocess_shell')
    # 模块别名表：import os as o / import subprocess as sp 之后按真实模块名判定
    aliases = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                aliases[(a.asname or a.name.split('.')[0])] = a.name.split('.')[0]
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                if alias.name.split('.')[0] in _PLUGIN_BLOCKED_MODULES:
                    return 'direct import forbidden: ' + alias.name + '; use epip_client.bridge'
        elif isinstance(node, ast.ImportFrom):
            mod = str(node.module or '').split('.')[0]
            if mod in _PLUGIN_BLOCKED_MODULES:
                return 'direct import from forbidden: ' + str(node.module) + ' import; use epip_client.bridge'
            if mod == 'os':
                for a in node.names:
                    if (a.name or '') in _PLUGIN_DANGEROUS_OS_ATTRS:
                        return 'direct import from os forbidden' + a.name + '; use epip_client.bridge'
            if mod == 'asyncio':
                for a in node.names:
                    if (a.name or '').startswith('create_subprocess'):
                        return 'direct import from asyncio forbidden' + a.name + '; use epip_client.bridge'
        elif isinstance(node, ast.Call):
            func = node.func
            chain = ''
            if isinstance(func, ast.Attribute):
                parts = [func.attr]
                value = func.value
                while isinstance(value, ast.Attribute):
                    parts.append(value.attr)
                    value = value.value
                if isinstance(value, ast.Name):
                    parts.append(value.id)
                chain = '.'.join(reversed(parts))
                # B1: import os as o 之类别名还原后匹配
                real = aliases.get(parts[-1])
                if real and real != parts[-1]:
                    parts[-1] = real
                    chain = '.'.join(reversed(parts))
            elif isinstance(func, ast.Name):
                chain = func.id
            if chain in direct_calls or chain.startswith(('os.spawn', 'os.exec')):
                return 'direct call forbidden: ' + chain + '; use epip_client.bridge'
            if chain in ('__import__', 'importlib.import_module') and node.args:
                arg = node.args[0]
                if isinstance(arg, ast.Constant) and str(arg.value).split('.')[0] in _PLUGIN_BLOCKED_MODULES:
                    return 'dynamically loading process-execution modules is forbidden; use epip_client.bridge'
            # B1: getattr(os, 'system') / getattr(os, 'sys'+'tem') / getattr(subprocess, 任意)
            if chain == 'getattr' and len(node.args) >= 2:
                tgt = node.args[0]
                if isinstance(tgt, ast.Name) and aliases.get(tgt.id) in _PLUGIN_BLOCKED_MODULES:
                    return 'dynamic getattr resolution forbidden: ' + aliases[tgt.id] + ' module; use epip_client.bridge'
                attr_val = node.args[1]
                resolved = None
                if isinstance(attr_val, ast.Constant) and isinstance(attr_val.value, str):
                    resolved = attr_val.value
                elif isinstance(attr_val, ast.BinOp) and isinstance(attr_val.op, ast.Add):
                    l, r = attr_val.left, attr_val.right
                    if isinstance(l, ast.Constant) and isinstance(r, ast.Constant):
                        resolved = str(l.value) + str(r.value)
                if resolved:
                    if resolved in _PLUGIN_DANGEROUS_OS_ATTRS:
                        return 'dynamic getattr resolution forbidden: os.' + resolved + '; use epip_client.bridge'
                    if isinstance(tgt, ast.Name) and aliases.get(tgt.id) == 'os':
                        return 'dynamic getattr resolution of os module attributes forbidden: ' + resolved + '; use epip_client.bridge'
            # B1: eval / exec 动态执行一律禁止
            if chain in ('eval', 'exec', 'builtins.eval', 'builtins.exec'):
                return 'eval/exec dynamic code execution is forbidden; use epip_client.bridge'
            # B1: 已导入 os 后对其危险属性的 getattr 调用面（防御纵深）
            if isinstance(func, ast.Attribute) and isinstance(func.value, ast.Name) \
                    and aliases.get(func.value.id) in _PLUGIN_BLOCKED_MODULES:
                return 'direct call forbidden: ' + aliases[func.value.id] + '.' + func.attr + '; use epip_client.bridge'
    return None


def tool_plugin(params):
    action = str(params.get('action') or 'list').strip().lower()
    if action in ('list', 'refresh'):
        data = plugin_scan(action == 'refresh')
        if isinstance(data, dict):
            # hidden_from_agent 插件对 AI 的 list 也隐身（前端插件菜单走 /api/plugins/list，仍可见）
            data = dict(data)
            data['plugins'] = [p for p in (data.get('plugins') or []) if not p.get('hidden')]
        return data, None
    pid = str(params.get('id') or '').strip()
    if not _PLUGIN_ID_RE.match(pid):
        return None, 'illegal plugin id'
    item = _plugin_item(pid)
    if action == 'info':
        if not item: return None, 'plugin does not exist; refresh the plugin directory'
        out = _plugin_public(item)
        out['prompt'] = item.get('_prompt') or ''
        out['manifest'] = item.get('_manifest') or {}
        return out, None
    if action != 'run':
        return None, 'action must be list / refresh / info / run'
    if not item or not item.get('valid'):
        return None, 'plugin missing or validation failed; refresh the plugin directory'
    if item.get('hidden'):
        return None, 'this plugin is a service plugin (hidden_from_agent), hidden from the Agent and not callable by AI'
    if not item.get('enabled'):
        return None, 'plugin not enabled: ask user to check it in the Plugins menu before calling'
    if not CONFIG.get('terminal_enabled', True):
        return None, 'plugin execution is disabled along with the terminal master switch'
    claim_id = str(params.get('__review_id') or '')
    pending = (_REVIEW_PENDING.get(claim_id) or {}).get('plugin_context') if claim_id else None
    if claim_id and not pending:
        return None, '[Security block] plugin review verdict invalid or expired (fail-closed), script not executed'
    source_parts = []
    try:
        for rel in item.get('_python_files') or [item['_entry']]:
            if rel in ('epip_client.py', 'epip_runner.py'):
                continue
            path = os.path.realpath(os.path.join(item['_runtime'], *rel.split('/')))
            if os.path.commonpath([os.path.realpath(item['_runtime']), path]) != os.path.realpath(item['_runtime']) \
                    or os.path.islink(path):
                return None, 'plugin script path out of range; refresh the plugin list'
            with open(path, 'r', encoding='utf-8') as f:
                source_parts.append('# ---- ' + rel + ' ----\n' + f.read())
        source = '\n'.join(source_parts)
        if not source or len(source.encode('utf-8')) > 1024 * 1024:
            return None, 'plugin Python source is empty or totals over 1MB'
    except OSError as e:
        return None, 'plugin script read failed: %s' % e
    direct_reason = _plugin_direct_exec_reason(source)
    if direct_reason:
        return None, '[Plugin isolation block] ' + direct_reason
    review, err = _plugin_precheck('python', source, claim_id if pending and pending.get('kind') == 'outer' else '', pid)
    if err: return None, err
    if review: return review, None
    return _plugin_execute(item, params, claim_id if pending and pending.get('kind') == 'inner' else '')



# ============================================================
# DeepSeek Harness 工具插件适配层（Node.js 常驻进程 + stdio RPC）
# 支持官方 apply(ctx) / inject=['tools'] / ctx.tools.register / defineTool 合同。
# 这是工具插件兼容层，不是完整 Harness 会话、Cordis 服务或 Web UI 运行时。


# ============================================================
# MCP（Model Context Protocol）原生兼容客户端（纯标准库，无第三方依赖）
# 支持 stdio（换行分隔 JSON-RPC 2.0）与 Streamable HTTP（application/json 或 text/event-stream）。
# 支持原生 {"mcpServers": {...}} 配置；工具目录按配置签名缓存，保证跨轮提示词前缀稳定。
# ============================================================
import queue as _mcp_queue
import shlex as _mcp_shlex
import hashlib as _mcp_hashlib
import urllib.request as _mcp_urlreq
import urllib.error as _mcp_urlerr

_MCP_PROTOCOL_NEW = '2025-06-18'
_MCP_PROTOCOL_OLD = '2024-11-05'
_MCP_LOCK = threading.RLock()
_MCP_CONNS = {}          # server_name -> connection state dict
_MCP_CATALOG_CACHE = {'sig': None, 'tools': [], 'status': []}
_MCP_OPENER = _mcp_urlreq.build_opener(_mcp_urlreq.ProxyHandler({}))


def mcp_normalize_servers(raw):
    """兼容 Claude/Cursor 原生 {"mcpServers": {name: {...}}}、名称映射字典或规范列表三种格式。"""
    items = []
    if isinstance(raw, dict):
        if isinstance(raw.get('mcpServers'), dict):
            src = raw['mcpServers']
            for k, v in src.items():
                if isinstance(v, dict):
                    items.append(dict(v, name=k))
        elif raw.get('name') and (raw.get('command') or raw.get('url')):
            items = [raw]
        else:
            for k, v in raw.items():
                if isinstance(v, dict) and (v.get('command') or v.get('url')):
                    items.append(dict(v, name=k))
    elif isinstance(raw, list):
        items = [x for x in raw if isinstance(x, dict)]
    out = []
    seen = set()
    for it in items[:16]:
        name = re.sub(r'[^A-Za-z0-9_.\-]', '_', str(it.get('name') or '').strip())[:32]
        if not name or name in seen:
            continue
        transport = str(it.get('transport') or '').strip().lower()
        url = str(it.get('url') or '').strip()
        if transport not in ('stdio', 'http', 'sse'):
            transport = 'http' if url else 'stdio'
        if transport in ('http', 'sse'):
            transport = 'http'
            if not url.lower().startswith(('http://', 'https://')):
                continue
        else:
            command = str(it.get('command') or '').strip()
            if not command:
                continue
        seen.add(name)
        args = it.get('args') if it.get('args') is not None else []
        if isinstance(args, str):
            try:
                args = _mcp_shlex.split(args, posix=(os.name != 'nt'))
            except Exception:
                args = args.split()
        elif not isinstance(args, list):
            args = []
        args = [str(a) for a in args][:64]
        env = {str(k): str(v) for k, v in (it.get('env') or {}).items()} if isinstance(it.get('env'), dict) else {}
        headers = {str(k): str(v) for k, v in (it.get('headers') or {}).items()} if isinstance(it.get('headers'), dict) else {}
        try:
            timeout = float(it.get('timeout') or 60)
        except Exception:
            timeout = 60.0
        timeout = max(5.0, min(300.0, timeout))
        entry = {'name': name, 'enabled': it.get('enabled', True) is not False,
                 'transport': transport, 'timeout': timeout}
        if transport == 'stdio':
            entry['command'] = command
            entry['args'] = args
            if env:
                entry['env'] = env
            cwd = str(it.get('cwd') or '').strip()
            if cwd:
                entry['cwd'] = cwd
        else:
            entry['url'] = url
            if headers:
                entry['headers'] = headers
        out.append(entry)
    return out


def _mcp_new_conn(cfg):
    return {'cfg': dict(cfg), 'name': cfg['name'], 'transport': cfg['transport'],
            'op_lock': threading.RLock(), 'write_lock': threading.Lock(),
            'proc': None, 'reader_alive': False, 'pending': {}, 'req_id': 0,
            'initialized': False, 'protocol_version': '', 'session_id': '',
            'last_error': '', 'tools': [], 'stderr_tail': []}


def _mcp_conn_for(cfg):
    with _MCP_LOCK:
        sig = json.dumps(cfg, sort_keys=True, ensure_ascii=False)
        cur = _MCP_CONNS.get(cfg['name'])
        if cur is None or json.dumps(cur['cfg'], sort_keys=True, ensure_ascii=False) != sig:
            if cur is not None:
                try:
                    _mcp_close_conn(cur)
                except Exception:
                    pass
            cur = _mcp_new_conn(cfg)
            _MCP_CONNS[cfg['name']] = cur
        return cur


def _mcp_close_conn(conn):
    with conn['write_lock']:
        conn['reader_alive'] = False
        p = conn.get('proc')
        conn['proc'] = None
        conn['initialized'] = False
    if p is not None:
        try:
            if p.stdin:
                p.stdin.close()
        except Exception:
            pass
        try:
            if os.name != 'nt':
                try:
                    import signal as _mcp_sig
                    os.killpg(os.getpgid(p.pid), _mcp_sig.SIGTERM)
                except Exception:
                    p.terminate()
            else:
                subprocess.run(['taskkill', '/PID', str(p.pid), '/T', '/F'],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=5)
            try:
                p.wait(timeout=3)
            except Exception:
                try:
                    p.kill()
                except Exception:
                    pass
        except Exception:
            pass


def mcp_stop_all():
    """只终止由本客户端拉起的 stdio 子进程；绝不触碰外部已存在进程。"""
    with _MCP_LOCK:
        conns = list(_MCP_CONNS.values())
        _MCP_CONNS.clear()
        _MCP_CATALOG_CACHE['sig'] = None
    for c in conns:
        if c.get('transport') == 'stdio':
            try:
                _mcp_close_conn(c)
            except Exception:
                pass


def _mcp_stdio_reader(conn, proc):
    try:
        while True:
            line = proc.stdout.readline()
            if not line:
                break
            raw = line.strip()
            if not raw:
                continue
            body = None
            if raw.lower().startswith(b'content-length:'):
                try:
                    n = int(raw.split(b':', 1)[1].strip())
                except Exception:
                    continue
                while True:
                    hl = proc.stdout.readline()
                    if not hl or hl.strip() == b'':
                        break
                body = proc.stdout.read(n)
            else:
                body = raw
            try:
                msg = json.loads(body.decode('utf-8', errors='replace'))
            except Exception:
                continue
            if isinstance(msg, dict):
                mid = msg.get('id')
                if mid is not None and ('result' in msg or 'error' in msg) and 'method' not in msg:
                    with conn['write_lock']:
                        q = conn['pending'].pop(mid, None)
                    if q is not None:
                        q.put(msg)
                elif msg.get('method') and mid is not None:
                    # 服务端反向请求：ping 直接回应，其余返回空能力结果避免对端挂死
                    mname = msg.get('method')
                    res = {} if mname == 'ping' else ({'roots': []} if mname == 'roots/list' else {})
                    try:
                        _mcp_stdio_send(conn, {'jsonrpc': '2.0', 'id': mid, 'result': res})
                    except Exception:
                        pass
    except Exception:
        pass
    finally:
        with conn['write_lock']:
            conn['reader_alive'] = False
            pending = list(conn['pending'].values())
            conn['pending'].clear()
        for q in pending:
            try:
                q.put({'error': {'message': 'MCP stdio server exited unexpectedly'}})
            except Exception:
                pass


def _mcp_stderr_drain(conn, proc):
    try:
        for line in iter(proc.stderr.readline, b''):
            s = line.decode('utf-8', errors='replace').strip()
            if s:
                conn['stderr_tail'].append(s[:300])
                if len(conn['stderr_tail']) > 30:
                    del conn['stderr_tail'][:-30]
    except Exception:
        pass


def _mcp_spawn_stdio(conn):
    cfg = conn['cfg']
    cmd = cfg['command']
    args = list(cfg.get('args') or [])
    exe = shutil.which(cmd) or cmd
    argv = [exe] + args
    if os.name == 'nt':
        low = str(exe).lower()
        if low.endswith(('.cmd', '.bat')) or cmd.lower() in ('npx', 'npm', 'pnpm', 'bunx'):
            argv = ['cmd.exe', '/d', '/s', '/c', str(exe)] + args
    env = dict(os.environ)
    env.update(cfg.get('env') or {})
    env['NO_COLOR'] = '1'
    creationflags = 0
    if os.name == 'nt':
        creationflags = getattr(subprocess, 'CREATE_NO_WINDOW', 0x08000000)
    try:
        p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                             bufsize=0, env=env, cwd=cfg.get('cwd') or None,
                             creationflags=creationflags, start_new_session=(os.name != 'nt'))
    except Exception as e:
        raise RuntimeError('MCP stdio launch failed (%s): %s' % (cmd, e))
    with conn['write_lock']:
        conn['proc'] = p
        conn['reader_alive'] = True
        conn['pending'] = {}
        conn['req_id'] = 0
        conn['initialized'] = False
        conn['session_id'] = ''
        conn['stderr_tail'] = []
    threading.Thread(target=_mcp_stdio_reader, args=(conn, p), daemon=True).start()
    threading.Thread(target=_mcp_stderr_drain, args=(conn, p), daemon=True).start()


def _mcp_stdio_send(conn, obj):
    data = (json.dumps(obj, ensure_ascii=False, separators=(',', ':')) + '\n').encode('utf-8')
    with conn['write_lock']:
        p = conn.get('proc')
        if p is None or p.poll() is not None or not p.stdin:
            raise RuntimeError('MCP stdio process not running')
        p.stdin.write(data)
        p.stdin.flush()


def _mcp_stdio_call(conn, method, params, timeout, notification=False):
    if notification:
        _mcp_stdio_send(conn, {'jsonrpc': '2.0', 'method': method, 'params': params or {}})
        return None
    with conn['write_lock']:
        conn['req_id'] += 1
        rid = conn['req_id']
        q = _mcp_queue.Queue(maxsize=2)
        conn['pending'][rid] = q
    try:
        _mcp_stdio_send(conn, {'jsonrpc': '2.0', 'id': rid, 'method': method, 'params': params or {}})
    except Exception:
        with conn['write_lock']:
            conn['pending'].pop(rid, None)
        raise
    try:
        resp = q.get(timeout=timeout)
    except _mcp_queue.Empty:
        with conn['write_lock']:
            conn['pending'].pop(rid, None)
        raise RuntimeError('MCP %s timed out after %ds' % (method, int(timeout)))
    if isinstance(resp, dict) and resp.get('error'):
        err = resp['error'] or {}
        raise RuntimeError('MCP error %s: %s' % (err.get('code', ''), err.get('message') or str(err)))
    return (resp or {}).get('result')


def _mcp_sse_extract(body_text, want_id=None):
    msgs = []
    norm = body_text.replace('\r\n', '\n').replace('\r', '\n')
    for block in re.split(r'\n\s*\n', norm):
        parts = [ln[5:].lstrip() if ln[5:6] == ' ' else ln[5:]
                 for ln in block.split('\n') if ln.startswith('data:') and not ln[5:].strip().startswith('[DONE]')]
        if not parts:
            continue
        payload = '\n'.join(parts).strip()
        if not payload:
            continue
        try:
            j = json.loads(payload)
        except Exception:
            continue
        if isinstance(j, dict):
            msgs.append(j)
        elif isinstance(j, list):
            msgs.extend(x for x in j if isinstance(x, dict))
    if want_id is not None:
        for m in msgs:
            if m.get('id') == want_id and ('result' in m or 'error' in m):
                return m
    for m in msgs:
        if 'result' in m or 'error' in m:
            return m
    return msgs[0] if msgs else None


def _mcp_http_call(conn, method, params, timeout, notification=False):
    cfg = conn['cfg']
    with conn['write_lock']:
        if notification:
            rid = None
        else:
            conn['req_id'] += 1
            rid = conn['req_id']
    payload = {'jsonrpc': '2.0', 'method': method}
    if not notification:
        payload['id'] = rid
    if params is not None:
        payload['params'] = params
    headers = {'Content-Type': 'application/json', 'Accept': 'application/json, text/event-stream'}
    headers.update(cfg.get('headers') or {})
    if conn.get('session_id'):
        headers['Mcp-Session-Id'] = conn['session_id']
    if conn.get('protocol_version') and not (method == 'initialize'):
        headers['MCP-Protocol-Version'] = conn['protocol_version']
    req = _mcp_urlreq.Request(cfg['url'], data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
                              headers=headers, method='POST')
    try:
        with _MCP_OPENER.open(req, timeout=timeout) as resp:
            sid = resp.headers.get('Mcp-Session-Id')
            if sid:
                with conn['write_lock']:
                    conn['session_id'] = sid
            ctype = (resp.headers.get('Content-Type') or '').lower()
            body = resp.read(32 * 1024 * 1024)
    except _mcp_urlerr.HTTPError as he:
        detail = ''
        try:
            detail = he.read(2000).decode('utf-8', errors='replace')[:300]
        except Exception:
            pass
        raise RuntimeError('MCP HTTP %s: %s' % (he.code, detail or he.reason))
    except Exception as e:
        raise RuntimeError('MCP HTTP connect failed: %s' % e)
    if notification:
        return None
    text = body.decode('utf-8', errors='replace').strip()
    if not text:
        raise RuntimeError('MCP HTTP empty response for ' + method)
    msg = None
    if 'text/event-stream' in ctype or text.startswith('event:') or text.startswith('data:'):
        msg = _mcp_sse_extract(text, rid)
    else:
        j = json.loads(text)
        if isinstance(j, list):
            msg = next((x for x in j if isinstance(x, dict) and x.get('id') == rid), j[0] if j else None)
        else:
            msg = j
    if not isinstance(msg, dict):
        raise RuntimeError('MCP HTTP no matching JSON-RPC response for ' + method)
    if msg.get('error'):
        err = msg['error'] or {}
        raise RuntimeError('MCP error %s: %s' % (err.get('code', ''), err.get('message') or str(err)))
    return msg.get('result')


def _mcp_rpc(conn, method, params=None, timeout=None, notification=False):
    t = timeout if timeout is not None else float(conn['cfg'].get('timeout') or 60)
    if conn['transport'] == 'stdio':
        return _mcp_stdio_call(conn, method, params, t, notification)
    return _mcp_http_call(conn, method, params, t, notification)


def _mcp_list_all_tools(conn):
    tools = []
    cursor = None
    for _ in range(20):
        params = {'cursor': cursor} if cursor else {}
        res = _mcp_rpc(conn, 'tools/list', params, float(conn['cfg'].get('timeout') or 60)) or {}
        batch = res.get('tools') if isinstance(res, dict) else []
        if isinstance(batch, list):
            tools.extend(x for x in batch if isinstance(x, dict) and x.get('name'))
        cursor = res.get('nextCursor') if isinstance(res, dict) else None
        if not cursor:
            break
    return tools


def _mcp_ensure_initialized(conn):
    timeout = min(float(conn['cfg'].get('timeout') or 60), 90.0)
    if conn['transport'] == 'stdio':
        p = conn.get('proc')
        if p is None or p.poll() is not None or not conn.get('reader_alive'):
            _mcp_spawn_stdio(conn)
        if conn['initialized']:
            return
    else:
        if conn['initialized']:
            return
        conn['session_id'] = ''
    last_err = None
    for ver in (_MCP_PROTOCOL_NEW, _MCP_PROTOCOL_OLD):
        try:
            res = _mcp_rpc(conn, 'initialize', {
                'protocolVersion': ver,
                'capabilities': {},
                'clientInfo': {'name': 'CodeChat', 'version': str(VERSION)}
            }, timeout) or {}
            pv = res.get('protocolVersion') if isinstance(res, dict) else None
            conn['protocol_version'] = pv or ver
            try:
                _mcp_rpc(conn, 'notifications/initialized', {}, timeout, notification=True)
            except Exception:
                pass
            conn['initialized'] = True
            conn['last_error'] = ''
            return
        except Exception as e:
            last_err = e
            conn['session_id'] = ''
            if ver == _MCP_PROTOCOL_NEW and conn['transport'] == 'stdio':
                try:
                    _mcp_close_conn(conn)
                except Exception:
                    pass
                _mcp_spawn_stdio(conn)
    tail = '\n'.join(conn.get('stderr_tail') or [])[-400:]
    conn['last_error'] = str(last_err or 'initialize failed') + ((' | ' + tail) if tail else '')
    raise RuntimeError(conn['last_error'])


def _mcp_clean_schema(schema):
    if not isinstance(schema, dict):
        return {'type': 'object', 'properties': {}}
    out = {k: v for k, v in schema.items() if k != '$schema'}
    out.setdefault('type', 'object')
    if out['type'] == 'object' and not isinstance(out.get('properties'), dict):
        out['properties'] = {}
    return out


def _mcp_tool_id(srv_name, tool_name, used_ids):
    clean = lambda s: re.sub(r'[^A-Za-z0-9_-]', '_', str(s))
    base = 'mcp__%s__%s' % (clean(srv_name), clean(tool_name))
    if len(base) > 60:
        h = _mcp_hashlib.sha256(base.encode('utf-8')).hexdigest()[:6]
        base = base[:53] + '_' + h
    cand = base
    n = 2
    while cand in used_ids:
        suffix = '_%d' % n
        cand = base[:64 - len(suffix)] + suffix
        n += 1
    used_ids.add(cand)
    return cand


def _mcp_usage_hint(tid, schema):
    props = (schema.get('properties') or {}) if isinstance(schema, dict) else {}
    req = set(schema.get('required') or []) if isinstance(schema, dict) else set()
    keys = list(props.keys())[:6]
    if not keys:
        return '- %s: {}' % tid
    parts = []
    for k in keys:
        safe_k = re.sub(r'[^A-Za-z0-9_\-]', '_', str(k))
        if safe_k in props and safe_k != k:
            parts.append('%s' % k)
            continue
        spec = props.get(k)
        typ = str((spec or {}).get('type') or 'any') if isinstance(spec, dict) else 'any'
        parts.append('"%s":<%s>%s' % (k, typ, '' if k in req else '?'))
    more = ',...' if len(props) > 6 else ''
    return '- %s: {%s%s}' % (tid, ', '.join(parts), more)


def mcp_get_catalog(force=False):
    raw_servers = CONFIG.get('mcp_servers') or []
    servers = mcp_normalize_servers(raw_servers)
    sig = json.dumps(servers, sort_keys=True, ensure_ascii=False)
    with _MCP_LOCK:
        if not force and _MCP_CATALOG_CACHE['sig'] == sig:
            return [dict(t) for t in _MCP_CATALOG_CACHE['tools']]

    enabled = [s for s in servers if s.get('enabled')]
    statuses = []
    collected = []
    used_ids = set()
    results = [None] * len(enabled)

    def worker(i, cfg):
        try:
            conn = _mcp_conn_for(cfg)
            with conn['op_lock']:
                _mcp_ensure_initialized(conn)
                raw_tools = _mcp_list_all_tools(conn)
                conn['tools'] = raw_tools
                conn['last_error'] = ''
            results[i] = (cfg, raw_tools, conn, None)
        except Exception as e:
            results[i] = (cfg, [], None, str(e))

    threads = []
    for i, cfg in enumerate(enabled):
        t = threading.Thread(target=worker, args=(i, cfg), daemon=True)
        t.start()
        threads.append(t)
    for t in threads:
        t.join(timeout=100)

    for i, cfg in enumerate(enabled):
        r = results[i]
        if r is None:
            statuses.append({'name': cfg['name'], 'transport': cfg['transport'], 'connected': False,
                             'count': 0, 'error': 'connection timed out'})
            continue
        cfg2, raw_tools, conn, err = r
        if err:
            statuses.append({'name': cfg2['name'], 'transport': cfg2['transport'], 'connected': False,
                             'count': 0, 'error': err[:300]})
            continue
        statuses.append({'name': cfg2['name'], 'transport': cfg2['transport'], 'connected': True,
                         'count': len(raw_tools), 'error': ''})
        for rt in raw_tools:
            if len(collected) >= 200:
                break
            tname = str(rt.get('name') or '').strip()
            if not tname:
                continue
            schema = _mcp_clean_schema(rt.get('inputSchema'))
            tid = _mcp_tool_id(cfg2['name'], tname, used_ids)
            desc = str(rt.get('description') or tname).strip()[:400]
            collected.append({'id': tid, 'mcpServer': cfg2['name'], 'mcpTool': tname,
                              'desc': desc, 'inputSchema': schema,
                              'usageHint': _mcp_usage_hint(tid, schema)})

    with _MCP_LOCK:
        _MCP_CATALOG_CACHE['sig'] = sig
        _MCP_CATALOG_CACHE['tools'] = collected
        _MCP_CATALOG_CACHE['status'] = statuses
    return [dict(t) for t in collected]


def mcp_servers_status():
    with _MCP_LOCK:
        cached = list(_MCP_CATALOG_CACHE.get('status') or [])
        if cached:
            return [dict(s) for s in cached]
        for name, c in _MCP_CONNS.items():
            cached.append({'name': name, 'transport': c['transport'],
                           'connected': bool(c.get('initialized')), 'count': len(c.get('tools') or []),
                           'error': c.get('last_error') or ''})
        return cached


def mcp_config_snapshot():
    """供 UI 回读：若当前配置与缓存一致则连同状态一起返回。"""
    raw = CONFIG.get('mcp_servers') or []
    sig = json.dumps(mcp_normalize_servers(raw), sort_keys=True, ensure_ascii=False)
    with _MCP_LOCK:
        status = _MCP_CATALOG_CACHE.get('status') if _MCP_CATALOG_CACHE.get('sig') == sig else None
    norm = mcp_normalize_servers(raw)
    native_servers = {}
    for s in norm:
        if not s.get('enabled'):
            native_servers[s['name']] = {'enabled': False, **({'url': s['url']} if s.get('transport') == 'http' else {'command': s['command'], 'args': s.get('args', [])})}
            continue
        if s.get('transport') == 'http':
            item = {'url': s.get('url', '')}
            if s.get('headers'):
                item['headers'] = dict(s['headers'])
        else:
            item = {'command': s.get('command', ''), 'args': list(s.get('args') or [])}
            if s.get('env'):
                item['env'] = dict(s['env'])
            if s.get('cwd'):
                item['cwd'] = s['cwd']
        if s.get('timeout') and float(s.get('timeout')) != 60:
            item['timeout'] = s['timeout']
        native_servers[s['name']] = item
    return {'servers': norm, 'native': {'mcpServers': native_servers}, 'status': status}


def mcp_reload_all():
    """手动刷新：重连并重新发现所有已启用服务器的工具（保留缓存一致签名）。"""
    with _MCP_LOCK:
        _MCP_CATALOG_CACHE['sig'] = None
    return mcp_get_catalog(force=True)


def mcp_call_tool(server_name, tool_name, arguments):
    servers = [s for s in mcp_normalize_servers(CONFIG.get('mcp_servers') or []) if s.get('enabled')]
    cfg = next((s for s in servers if s['name'] == server_name), None)
    if not cfg:
        return None, 'MCP server "%s" is not configured or disabled' % server_name
    args = arguments if isinstance(arguments, dict) else {}
    conn = _mcp_conn_for(cfg)
    timeout = float(cfg.get('timeout') or 60)
    last_err = None
    for attempt in (0, 1):
        try:
            with conn['op_lock']:
                _mcp_ensure_initialized(conn)
                # tools/call 允许长时间执行（不拿 op_lock 阻塞其他状态查询之外的并发工具调用，
                # 但首次握手已在上方完成；释放锁再发 RPC）
            res = _mcp_rpc(conn, 'tools/call', {'name': tool_name, 'arguments': args}, timeout)
            break
        except Exception as e:
            last_err = e
            conn['initialized'] = False
            if attempt == 1:
                return None, 'MCP call failed (%s/%s): %s' % (server_name, tool_name, str(last_err))
    if not isinstance(res, dict):
        return 'OK', None
    blocks = []
    content = res.get('content')
    if isinstance(content, list):
        for b in content:
            if not isinstance(b, dict):
                continue
            bt = b.get('type')
            if bt == 'text':
                blocks.append(str(b.get('text') or ''))
            elif bt == 'image':
                blocks.append('[MCP image omitted: %s, %d base64 chars]' % (b.get('mimeType') or 'image', len(str(b.get('data') or ''))))
            elif bt == 'audio':
                blocks.append('[MCP audio omitted: %s]' % (b.get('mimeType') or 'audio'))
            elif bt == 'resource':
                r = b.get('resource') or {}
                if isinstance(r, dict) and r.get('text'):
                    blocks.append(str(r.get('text')))
                else:
                    blocks.append('[MCP resource: %s]' % (r.get('uri') if isinstance(r, dict) else ''))
            elif bt == 'resource_link':
                blocks.append('[MCP resource link: %s %s]' % (b.get('name') or '', b.get('uri') or ''))
    sc = res.get('structuredContent')
    out = '\n'.join(x for x in blocks if x != '').strip()
    if sc and not out:
        try:
            out = json.dumps(sc, ensure_ascii=False)
        except Exception:
            pass
    if not out:
        out = 'OK'
    if len(out) > 30000:
        out = out[:15000] + '\n...[middle truncated, full MCP result capped at 30000 chars]...\n' + out[-14000:]
    if res.get('isError'):
        return 'Tool execution failed: ' + out, None
    return out, None


def mcp_save_servers(raw):
    servers = mcp_normalize_servers(raw)
    with _MCP_LOCK:
        old_sig = json.dumps(CONFIG.get('mcp_servers') or [], sort_keys=True, ensure_ascii=False)
        new_sig = json.dumps(servers, sort_keys=True, ensure_ascii=False)
        CONFIG['mcp_servers'] = servers
        _MCP_CATALOG_CACHE['sig'] = None
        if old_sig != new_sig:
            # 关闭配置已变更/移除的 stdio 连接，空闲连接保留由 _mcp_conn_for 按签名复用
            old_by_name = {s.get('name'): s for s in (mcp_normalize_servers(json.loads(old_sig)) if old_sig else [])}
            for name, conn in list(_MCP_CONNS.items()):
                new_cfg = next((s for s in servers if s['name'] == name), None)
                if new_cfg is None or json.dumps(new_cfg, sort_keys=True) != json.dumps(old_by_name.get(name), sort_keys=True):
                    if conn.get('transport') == 'stdio':
                        try:
                            _mcp_close_conn(conn)
                        except Exception:
                            pass
                    _MCP_CONNS.pop(name, None)
    save_config(CONFIG)
    return servers


try:
    _MCP_PREV_HOST_SHUTDOWN = _host_request_shutdown
    def _host_request_shutdown(*args, **kwargs):
        try:
            mcp_stop_all()
        except Exception:
            pass
        return _MCP_PREV_HOST_SHUTDOWN(*args, **kwargs)
except Exception:
    pass
import atexit as _mcp_atexit
_mcp_atexit.register(mcp_stop_all)
