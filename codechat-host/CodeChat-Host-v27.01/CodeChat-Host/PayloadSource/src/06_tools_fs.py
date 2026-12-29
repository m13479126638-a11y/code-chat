# ============================================================
# 工具实现
# ============================================================
def tool_cmd(params):
    """[已退役] 旧 CMD 工具由 terminal(shell=cmd) 取代: 控制台调试盒与旧调用经 dispatch 路由到 terminal。"""
    p2 = dict(params or {})
    p2.setdefault('shell', 'cmd')
    p2['code'] = p2.pop('command', p2.get('code', ''))
    return tool_terminal(p2)


def tool_list_dir(params):
    base = (CONFIG.get('_roots') or [BASE_DIR])[0]
    target = resolve_confined(str(params.get('path') or '.'), base)
    if target is None:
        log('WARN', 'blocked out-of-range dir list: %s' % params.get('path'))
        return None, 'path escapes the allowed range'
    if not os.path.isdir(target):
        return None, 'directory does not exist: %s' % target
    entries = []
    try:
        for name in sorted(os.listdir(target))[:2000]:
            p = os.path.join(target, name)
            try:
                st = os.stat(p)
                entries.append({
                    'name': name,
                    'type': 'dir' if os.path.isdir(p) else 'file',
                    'size': st.st_size,
                    'mtime': datetime.fromtimestamp(st.st_mtime).strftime('%Y-%m-%d %H:%M:%S')
                })
            except OSError:
                entries.append({'name': name, 'type': '?', 'size': 0, 'mtime': ''})
    except OSError as e:
        return None, 'directory read failed: %s' % e
    log('INFO', 'dir list: %s (%d entries)' % (target, len(entries)))
    return {'path': target, 'entries': entries}, None


def tool_read_file(params):
    base = (CONFIG.get('_roots') or [BASE_DIR])[0]
    rel = str(params.get('path') or '')
    target = resolve_confined(rel, base)
    if target is None:
        log('WARN', 'blocked out-of-range file read: %s' % rel)
        return None, 'path escapes the allowed range'
    if not os.path.isfile(target):
        return None, 'file does not exist: %s' % target
    max_bytes = max(1, min(int(params.get('max_bytes') or 262144), 1024 * 1024))
    try:
        with open(target, 'rb') as f:
            raw = f.read(max_bytes + 1)
    except OSError as e:
        return None, 'read failed: %s' % e
    truncated = len(raw) > max_bytes
    raw = raw[:max_bytes]
    log('INFO', 'file read: %s (%d bytes%s)' % (target, len(raw), ', truncated' if truncated else ''))
    return {
        'path': target, 'size': os.path.getsize(target),
        'content': raw.decode('utf-8', errors='replace'), 'truncated': truncated
    }, None


def tool_write_file(params):
    base = (CONFIG.get('_roots') or [BASE_DIR])[0]
    rel = str(params.get('path') or '')
    target = resolve_confined(rel, base)
    if target is None:
        log('WARN', 'blocked out-of-range file write: %s' % rel)
        return None, 'path escapes the allowed range'
    content = str(params.get('content') or '')
    mode = 'a' if params.get('mode') == 'a' else 'w'
    try:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with open(target, mode, encoding='utf-8') as f:
            n = f.write(content)
            f.flush()
            os.fsync(f.fileno())
    except OSError as e:
        log('ERROR', 'file write failed: %s | %s' % (target, e))
        return None, 'write failed: %s' % e
    log('OK', 'file write: %s (%d chars, %s)' % (target, n, '追加' if mode == 'a' else '覆盖'))
    return {'path': target, 'written_chars': n, 'mode': mode}, None


