# ============================================================
# 日志中心: 文件(即写即刷) + GUI 队列 + SSE 广播
# ============================================================

# ============================================================
# KaTeX 静态资产：EXE 托管时读内存载荷，独立运行时读 static/ 目录。
# 字体已以 data URI 内嵌进 CSS，无需额外字体文件。
# ============================================================
_STATIC_DIR = os.path.join(BASE_DIR, 'static')


def static_asset(name):
    safe = os.path.basename(str(name or ''))
    if not safe:
        return None
    if HOST_MANAGED:
        return HOST_STATIC_ASSETS.get(safe)
    path = os.path.join(_STATIC_DIR, safe)
    if not os.path.isfile(path):
        return None
    with open(path, 'rb') as _f:
        return _f.read()


class LogCenter:
    LEVELS = ('INFO', 'OK', 'CMD', 'REVIEW', 'WARN', 'ERROR')

    def __init__(self, path):
        self.path = path
        self._lock = threading.Lock()
        self._gui_queue = queue.Queue()
        self._subscribers = []          # SSE 订阅者队列列表
        self._sub_lock = threading.Lock()
        self.headless = False

    # ---- 核心写日志 ----
    def log(self, level, msg):
        if level not in self.LEVELS:
            level = 'INFO'
        ts = datetime.now().strftime('%Y-%m-%d %H:%M:%S')
        line = '[%s] [%-5s] %s' % (ts, level, msg)
        entry = {'time': ts, 'level': level, 'msg': str(msg), 'line': line}

        # 1) 写文件: 每条日志立即 flush + fsync 落盘刷新
        with self._lock:
            try:
                self._rotate_if_needed()
                with open(self.path, 'a', encoding='utf-8') as f:
                    f.write(line + '\n')
                    f.flush()
                    os.fsync(f.fileno())
            except OSError:
                pass

        # 2) 推送到桌面窗口
        try:
            self._gui_queue.put_nowait(entry)
        except queue.Full:
            pass

        # 3) 推送到网页控制台 (WARN/ERROR 额外发 alert 警报事件)
        with self._sub_lock:
            subs = list(self._subscribers)
        for q in subs:
            try:
                q.put_nowait(entry)
            except queue.Full:
                pass

        # 4) 无界面模式输出到控制台
        if self.headless:
            print(line, flush=True)

    def _rotate_if_needed(self):
        try:
            if os.path.exists(self.path) and os.path.getsize(self.path) > LOG_MAX_BYTES:
                bak = self.path + '.1'
                if os.path.exists(bak):
                    os.remove(bak)
                os.replace(self.path, bak)
        except OSError:
            pass

    # ---- SSE 订阅管理 ----
    def subscribe(self):
        q = queue.Queue(maxsize=1000)
        with self._sub_lock:
            self._subscribers.append(q)
        return q

    def unsubscribe(self, q):
        with self._sub_lock:
            if q in self._subscribers:
                self._subscribers.remove(q)

    def recent(self, n=200):
        """读取最近 n 行日志(供网页控制台初始化)"""
        try:
            with open(self.path, 'r', encoding='utf-8', errors='replace') as f:
                lines = f.readlines()
            return [ln.rstrip('\n') for ln in lines[-n:]]
        except OSError:
            return []


LOGGER = LogCenter(CONFIG.get('log_file') or DEFAULT_LOG_FILE)


def log(level, msg):
    LOGGER.log(level, msg)


# ============================================================
# CodeChat.exe 托管生命周期与 llama.cpp 自有进程清单
# ============================================================
HOST_LLAMA_REGISTRY = os.path.join(AGENT_ROOT, 'host', 'llama-owned.json')
_HOST_LLAMA_LOCK = threading.RLock()
_HOST_LLAMA_OWNED = {}
_HOST_LLAMA_CLEANED = False


def _host_save_llama_registry_locked():
    data = {'instance': HOST_INSTANCE_ID, 'pid': os.getpid(),
            'updated': time.time(), 'processes': list(_HOST_LLAMA_OWNED.values())}
    os.makedirs(os.path.dirname(HOST_LLAMA_REGISTRY), exist_ok=True)
    tmp = '%s.%s.tmp' % (HOST_LLAMA_REGISTRY, os.getpid())
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, HOST_LLAMA_REGISTRY)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass


def _host_load_llama_registry():
    if not HOST_MANAGED:
        return
    try:
        with open(HOST_LLAMA_REGISTRY, 'r', encoding='utf-8') as f:
            data = json.load(f)
        if data.get('instance') != HOST_INSTANCE_ID:
            return
        rows = data.get('processes') or []
        with _HOST_LLAMA_LOCK:
            for row in rows:
                if isinstance(row, dict) and int(row.get('pid') or 0) > 0:
                    _HOST_LLAMA_OWNED[int(row['pid'])] = row
    except Exception:
        pass


def _host_register_llama(task, info, pids, source):
    """只登记本次启动且已通过模型/端口核验的 PID；外部已有模型永不写入。"""
    if not HOST_MANAGED:
        return
    wanted = set(int(p) for p in (pids or []) if int(p) > 0)
    if not wanted:
        return
    starts = {}
    try:
        import psutil
        for pid in wanted:
            try:
                starts[pid] = float(psutil.Process(pid).create_time())
            except Exception:
                pass
    except Exception:
        pass
    with _HOST_LLAMA_LOCK:
        for pid in wanted:
            _HOST_LLAMA_OWNED[pid] = {
                'instance': HOST_INSTANCE_ID, 'pid': pid, 'task': str(task or ''),
                'source': str(source or ''), 'port': int((info or {}).get('port') or 0),
                'model': (info or {}).get('model') or '',
                'model_abs': (info or {}).get('model_abs') or '',
                'process_start': starts.get(pid) or 0.0,
                'registered': time.time(),
            }
        try:
            _host_save_llama_registry_locked()
        except OSError as e:
            log('WARN', 'llama.cpp 自有 PID 清单写入失败: %s' % e)


def _host_unregister_llama(pids):
    if not HOST_MANAGED:
        return
    with _HOST_LLAMA_LOCK:
        for pid in set(int(p) for p in (pids or [])):
            _HOST_LLAMA_OWNED.pop(pid, None)
        try:
            _host_save_llama_registry_locked()
        except OSError:
            pass


def _host_shutdown_llama():
    """关闭屏障：禁止恢复/新启动，只清理登记为本实例所有的模型进程。"""
    global HOST_STOPPING, _SERIAL_PENDING, _HOST_LLAMA_CLEANED
    if not HOST_MANAGED:
        return
    with _HOST_LLAMA_LOCK:
        if _HOST_LLAMA_CLEANED:
            return
        _HOST_LLAMA_CLEANED = True
    HOST_STOPPING = True
    records = {}
    try:
        with _LLAMA_LOCK:
            for rec in _LLAMA_LEASES.values():
                for pid in rec.get('owned_pids') or set():
                    records[int(pid)] = {
                        'pid': int(pid), 'task': rec.get('task') or '',
                        'port': rec.get('port') or 0,
                        'model_abs': rec.get('model_abs') or '', 'model': rec.get('model_abs') or '',
                    }
            _LLAMA_LEASES.clear()
            # 丢弃串行恢复记录，关闭过程中绝不重新拉起 main。
            _SERIAL_PENDING = None
        with _HOST_LLAMA_LOCK:
            for pid, rec in _HOST_LLAMA_OWNED.items():
                records[int(pid)] = dict(rec)
    except Exception:
        pass
    stopped = []
    for rec in records.values():
        try:
            info = {'port': int(rec.get('port') or 0), 'model': rec.get('model') or rec.get('model_abs') or '',
                    'model_abs': rec.get('model_abs') or ''}
            stopped.extend(_llama_stop_owned(info, [int(rec['pid'])]))
        except Exception:
            pass
    if stopped:
        _llama_wait_pids_gone(stopped, timeout=10)
    _host_unregister_llama(stopped or records.keys())
    try:
        log('INFO', 'CodeChat 托管关闭：已清理 %d 个自有 llama.cpp PID' % len(stopped))
    except Exception:
        pass


def _host_request_shutdown():
    global HOST_STOPPING
    HOST_STOPPING = True
    HOST_STOP_EVENT.set()


_host_load_llama_registry()
if HOST_MANAGED:
    import atexit
    atexit.register(_host_shutdown_llama)

