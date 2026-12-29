# ---------------- 默认配置 ----------------
# 档位常量(必须定义在 load_config 之前: 配置归一化依赖它)
SECURITY_TIERS = ('T0', 'T1', 'T2', 'T3', 'T4', 'T5')

DEFAULT_CONFIG = {
    'port': 8765,
    # 允许的工作目录(绝对路径), cmd 与文件工具均不得越出
    'allowed_dirs': [DEFAULT_WORKSPACE],
    # [旧白名单/黑名单/拼接限制已移除] 终端安全统一由 SecurityGate 档位体系承担;
    # 旧黑名单精华(shutdown/logoff/diskpart/takeown/icacls/bcdedit 等)已并入 _SYSTEM_HALT_RE
    'max_output_kb': 200,        # textfile 单次输出截断长度(KB)
    # User 计算机终端(terminal 工具): 统一执行 AI 编写的 python/cmd/powershell
    'terminal_enabled': True,    # 总开关(安全命门, 关闭后 terminal 拒绝一切执行)
    'terminal_timeout': 120,     # 默认超时(秒), 调用可覆盖, 上限 600
    'terminal_max_output': 30000,  # 返回给 AI 的输出截断(字符, 中间截断保头尾, Claude Code 惯例)
    'plugins_enabled': [],         # 已启用 EPIP 插件 id；CodeChat端为执行判定的唯一权威
    # SecurityGate 安全档位: T0沙箱 T1本地Agent工作档 T2标准 T3严格 T4极严白名单 T5全面+AI审查
    'security_tier': 'T1',       # 默认本地Agent工作档(程序执行/改名/联网自由, 危险删除/自毁照拦)
    'ai_review_enabled': True,   # T0 弹窗选项落盘值; T5 强制开启不受此开关控制
    'fuse_enabled': True,        # 核爆保险丝(界面不提供关闭, 仅手改配置)
    'no_block_mode': False,      # 完全解放模式勾选落盘值; 仅 T0+审查关时可在设置页勾选, 三重条件与生效
    'llama_sched': None,         # llama.cpp 调度设置（前端"更多选项>llama.cpp设置"同步: auto/cmdMain/cmdVision/cmdAudio/exeCpu/exeGpu/reserveMB/unloadBelowGB）
    'review_llm_timeout': 10,    # AI 审查首字节超时(秒): 无响应快速失败（避免云端 3s 超时白烧输入 token）; 有响应后解除超时持续处理
    'review_cache_ttl': 300,     # AI 裁定短期缓存(秒), 同码免重审提流畅性
    'review_max_context': 4000,  # 送审对话正文截取窗口(字符，不含 AI 思考)
    'review_max_tokens': 2048,   # 审查输出预算（单行 JSON 裁定足够，封顶 4096 防推理模型失控长思考）
    'review_pending_ttl': 120,
    'mcp_servers': [],              # MCP 服务器列表（stdio/http），由 更多选项→AI工具→MCP 配置维护   # 审查通道等待提交超时(秒), 超时清理未执行任何命令
    'log_file': DEFAULT_LOG_FILE,
    'open_console_on_start': True
}


# ============================================================
# 配置读写与并发保护
# ============================================================
_CONFIG_LOCK = threading.RLock()
_STORAGE_LOCK = threading.RLock()
_EXEC_LOCK = threading.RLock()


def _synchronized(lock):
    """串行化同一资源的读改写；原子写负责崩溃安全，锁负责避免丢更新。"""
    def deco(fn):
        def wrapped(*args, **kwargs):
            with lock:
                return fn(*args, **kwargs)
        wrapped.__name__ = fn.__name__
        wrapped.__doc__ = fn.__doc__
        return wrapped
    return deco


def load_config():
    cfg = dict(DEFAULT_CONFIG)
    if os.path.exists(CONFIG_PATH):
        try:
            with open(CONFIG_PATH, 'r', encoding='utf-8') as f:
                saved = json.load(f)
            if isinstance(saved, dict):
                cfg.update(saved)
            # 档位归一化(双保险): 配置文件中的非法/小写档位统一纠正, 防 UI 显示错位
            _t = str(cfg.get('security_tier') or 'T1').upper().strip()
            cfg['security_tier'] = _t if _t in SECURITY_TIERS else 'T1'
        except Exception:
            # 配置文件损坏时备份并重建
            try:
                os.replace(CONFIG_PATH, CONFIG_PATH + '.broken')
            except OSError:
                pass
    # 日志文件集中数据根目录; 配置未指定日志路径时指向默认位置并落盘
    cur_log = cfg.get('log_file') or ''
    if not cur_log:
        cfg['log_file'] = DEFAULT_LOG_FILE
        try:
            save_config(cfg)
        except OSError:
            pass
    if not os.path.exists(CONFIG_PATH):
        save_config(cfg)
    # 预解析允许目录
    cfg['_roots'] = [os.path.normcase(os.path.realpath(p)) for p in cfg.get('allowed_dirs') or []]
    for p in cfg.get('allowed_dirs') or []:
        try:
            os.makedirs(p, exist_ok=True)
        except OSError:
            pass
    return cfg


@_synchronized(_CONFIG_LOCK)
def save_config(cfg=None):
    # API Key 只以 C63 密文写入 api_credentials；core_config.json 永不保存明文 llm 字段。
    data = {k: v for k, v in (cfg or CONFIG).items()
            if not k.startswith('_') and k != 'llm'}
    os.makedirs(os.path.dirname(CONFIG_PATH), exist_ok=True)
    tmp = '%s.%s.%s.tmp' % (CONFIG_PATH, os.getpid(), secrets.token_hex(4))
    try:
        with open(tmp, 'w', encoding='utf-8') as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, CONFIG_PATH)
    finally:
        try:
            if os.path.exists(tmp):
                os.remove(tmp)
        except OSError:
            pass


# 数据根锚定程序目录, 无迁移层(测试版无向前兼容义务)
CONFIG = load_config()


# ============================================================
# 前端设置独立配置：只保存非敏感选项，聊天快照不放在这里。
# ============================================================
FRONTEND_CONFIG_MAX_BYTES = 1024 * 1024
_FRONTEND_SECRET_KEYS = {
    'key', 'apikey', 'cipherkey', 'keycipher', 'keyciphertext',
    'token', 'bridgetoken', 'authorization', 'password', 'secret',
}


def _frontend_json_check(value, depth=0):
    """限制配置结构，并拒绝把凭据字段无意序列化到 frontend_config.json。"""
    if depth > 16:
        return 'frontend config nesting is too deep'
    if value is None or isinstance(value, (bool, int, float, str)):
        return None
    if isinstance(value, list):
        for item in value:
            err = _frontend_json_check(item, depth + 1)
            if err:
                return err
        return None
    if isinstance(value, dict):
        for key, item in value.items():
            if not isinstance(key, str):
                return 'frontend config keys must be strings'
            normalized = re.sub(r'[^a-z0-9]', '', key.lower())
            if normalized in _FRONTEND_SECRET_KEYS:
                return 'sensitive field is not allowed in frontend config: ' + key
            err = _frontend_json_check(item, depth + 1)
            if err:
                return err
        return None
    return 'frontend config contains a non-JSON value'


def frontend_config_load():
    """返回 (err, config, exists)；只读取当前独立配置，缺文件不是错误。"""
    path = _frontend_config_path()
    if not os.path.exists(path):
        return None, None, False
    try:
        with open(path, 'r', encoding='utf-8') as f:
            data = json.load(f)
        if not isinstance(data, dict):
            return 'frontend config must be an object', None, True
        return None, data, True
    except Exception as e:
        return 'frontend config read failed: %s' % e, None, True


@_synchronized(_CONFIG_LOCK)
def frontend_config_save(config):
    """校验并原子写前端设置，返回 (err, saved_config)。"""
    if not isinstance(config, dict):
        return 'frontend config must be an object', None
    settings = config.get('settings') or {}
    ui = config.get('ui') or {}
    collapsed = config.get('collapsed') or {}
    providers = config.get('providers') or {}
    agent_tools = config.get('agentTools') or {}
    if not all(isinstance(x, dict) for x in (settings, ui, collapsed, providers, agent_tools)):
        return 'settings/ui/collapsed/providers/agentTools must be objects', None
    if not all(isinstance(k, str) and re.fullmatch(r'[A-Za-z0-9_\-]{1,32}', k) and isinstance(v, bool)
               for k, v in agent_tools.items()):
        return 'agentTools must map tool ids (1-32 alnum/_/-) to booleans', None
    cur = config.get('cur')
    if cur is not None and not isinstance(cur, str):
        return 'cur must be a string or null', None
    if cur and not re.match(r'^[A-Za-z0-9_\-]{1,64}$', cur):
        return 'cur is not a legal session id', None
    clean_providers = {}
    for name in ('bailian', 'deepseek', 'llama'):
        item = providers.get(name) or {}
        if not isinstance(item, dict):
            return 'provider config must be an object: ' + name, None
        base = item.get('base') or ''
        if not isinstance(base, str) or len(base) > 2048:
            return 'provider base must be a string of at most 2048 characters', None
        clean_providers[name] = {'base': base}
    data = {
        'format': 1,
        'settings': settings,
        'ui': ui,
        'collapsed': collapsed,
        'cur': cur or '',
        'providers': clean_providers,
        'agentTools': agent_tools,
        'updatedAt': datetime.now().strftime('%Y-%m-%d %H:%M:%S'),
    }
    err = _frontend_json_check(data)
    if err:
        return err, None
    try:
        payload = json.dumps(data, ensure_ascii=False, indent=2)
        if len(payload.encode('utf-8')) > FRONTEND_CONFIG_MAX_BYTES:
            return 'frontend config exceeds the 1MiB limit', None
        _atomic_write(_frontend_config_path(), payload)
        return None, data
    except (OSError, TypeError, ValueError) as e:
        return 'frontend config write failed: %s' % e, None


