def _wf_http_get(url, timeout):
    """优先 requests, 缺失时回退 urllib, 返回 (状态码, 字节流, 最终URL)"""
    try:
        import requests
        resp = requests.get(url, headers={
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
                          'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        }, timeout=timeout, allow_redirects=True)
        enc = resp.apparent_encoding or resp.encoding or 'utf-8'
        return resp.status_code, resp.content, str(resp.url), enc
    except ImportError:
        from urllib.request import Request, urlopen
        req = Request(url, headers={
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) '
                          'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
        })
        with urlopen(req, timeout=timeout) as r:
            # urllib 回退也尊重响应 charset；缺省再按 UTF-8。
            return r.status, r.read(), r.geturl(), (r.headers.get_content_charset() or 'utf-8')


def _wf_html_to_text(raw_bytes, encoding):
    """HTML -> 纯文本: 优先 BeautifulSoup, 缺失时用正则粗清洗"""
    html = raw_bytes.decode(encoding or 'utf-8', errors='replace')
    try:
        from bs4 import BeautifulSoup
        soup = BeautifulSoup(html, 'html.parser')
        for tag in soup(['script', 'style', 'nav', 'footer', 'noscript', 'iframe']):
            tag.decompose()
        text = soup.get_text(separator='\n', strip=True)
        return '\n'.join(ln for ln in text.splitlines() if ln.strip())
    except ImportError:
        text = re.sub(r'<(script|style|noscript|iframe)[\s\S]*?</\1>', ' ', html, flags=re.I)
        text = re.sub(r'<br\s*/?>', '\n', text, flags=re.I)
        text = re.sub(r'</(p|div|li|tr|h[1-6]|section|article)>', '\n', text, flags=re.I)
        text = re.sub(r'<[^>]+>', ' ', text)
        import html as _html
        text = _html.unescape(text)
        text = re.sub(r'[ \t]+', ' ', text)
        text = re.sub(r'\n\s*\n+', '\n', text)
        return text.strip()


def tool_webfetch(params):
    """联网抓取网页正文。params: url(必填), max_chars, timeout, raw"""
    url = str(params.get('url') or '').strip()
    if not re.match(r'^https?://', url, re.I):
        return None, 'url parameter missing or not an http/https link: %s' % (url or '(empty)')
    max_chars = max(500, min(int(params.get('max_chars') or 6000), 50000))
    timeout = max(3, min(int(params.get('timeout') or 15), 60))
    t0 = time.time()
    log('INFO', 'webfetch: %s' % url)
    try:
        status, raw, final_url, enc = _wf_http_get(url, timeout)
    except Exception as e:
        log('WARN', 'webfetch 网络失败: %s | %s' % (url, e))
        return None, 'page fetch failed (network layer): %s -- check the local network/proxy, or retry with another URL' % e
    if status >= 400:
        log('WARN', 'webfetch HTTP %s: %s' % (status, url))
        return None, 'page fetch failed: HTTP %s (target site refused; try another source)' % status
    if params.get('raw'):
        text = raw.decode(enc or 'utf-8', errors='replace')
    else:
        text = _wf_html_to_text(raw, enc)
    truncated = len(text) > max_chars
    text = text[:max_chars]
    dur = round((time.time() - t0) * 1000)
    log('OK', 'webfetch 完成: %s (%d 字符, %dms%s)' % (final_url, len(text), dur, ', truncated' if truncated else ''))
    return {
        'url': final_url, 'status': status, 'chars': len(text), 'truncated': truncated,
        'duration_ms': dur,
        'text': text,
        'hint': 'if content is truncated, raise max_chars and fetch in segments; for JS-rendered pages set raw=true or drive a browser via keymouse' if truncated else ''
    }, None


# ============================================================
# 后台键鼠控制工具
# 原理: 通过 Win32 API 向目标窗口发送 WM_*/键盘消息,
# 不占用物理光标/键盘, 目标窗口无需置于前台。
# 依赖: pip install pywin32 psutil (仅 Windows 可用)
# ============================================================
_KM_STATE = {'hwnd': None, 'title': ''}   # 当前选中的目标窗口


def _km_imports():
    """延迟导入 Windows 专属依赖, 返回 (win32gui, win32api, win32con, win32process, psutil)"""
    try:
        import win32gui, win32api, win32con, win32process
    except ImportError:
        raise RuntimeError('keymouse control requires pywin32: pip install pywin32, then restart the service (Windows only)')
    try:
        import psutil
    except ImportError:
        raise RuntimeError('finding windows by process name requires psutil: pip install psutil, then restart the service')
    return win32gui, win32api, win32con, win32process, psutil


def _km_make_lparam(x, y):
    return (y << 16) | (x & 0xFFFF)


def _km_list_windows():
    win32gui, _a, _c, _p, _s = _km_imports()
    wins = []

    def cb(h, _):
        if win32gui.IsWindowVisible(h):
            t = win32gui.GetWindowText(h)
            if t:
                wins.append({'hwnd': h, 'title': t})
        return True
    win32gui.EnumWindows(cb, None)
    return wins


def _km_find_window(identifier):
    """按窗口标题关键词或进程名查找顶层窗口句柄"""
    win32gui, win32api, win32con, win32process, psutil = _km_imports()
    ident = str(identifier or '').strip()
    if not ident:
        return None, ''
    # 1) 直接按句柄数字
    if ident.isdigit():
        h = int(ident)
        if win32gui.IsWindow(h):
            return h, win32gui.GetWindowText(h)
    # 2) 按标题关键词
    found = []

    def cb(h, _):
        if ident.lower() in (win32gui.GetWindowText(h) or '').lower():
            found.append(h)
        return True
    win32gui.EnumWindows(cb, None)
    if found:
        return found[0], win32gui.GetWindowText(found[0])
    # 3) 按进程名
    pids = [p.info['pid'] for p in psutil.process_iter(['pid', 'name'])
            if p.info['name'] and ident.lower() in p.info['name'].lower()]
    if pids:
        result = []

        def cb2(h, _):
            if win32process.GetWindowThreadProcessId(h)[1] in pids and win32gui.IsWindowVisible(h):
                result.append(h)
            return True
        win32gui.EnumWindows(cb2, None)
        if result:
            return result[0], win32gui.GetWindowText(result[0])
    return None, ''


def _km_resolve_hwnd(params):
    """从参数解析目标窗口: 优先 hwnd > title > process > 已选择窗口"""
    if params.get('hwnd'):
        win32gui = _km_imports()[0]
        h = int(params['hwnd'])
        if win32gui.IsWindow(h):
            _KM_STATE['hwnd'] = h
            _KM_STATE['title'] = win32gui.GetWindowText(h)
            return h, None
        return None, 'hwnd %s is no longer a valid window' % h
    for key in ('title', 'process'):
        if params.get(key):
            h, t = _km_find_window(params[key])
            if h:
                _KM_STATE['hwnd'] = h
                _KM_STATE['title'] = t
                return h, None
            return None, 'no window/process matching "%s"; use action=list to see currently visible windows first' % params[key]
    if _KM_STATE['hwnd']:
        win32gui = _km_imports()[0]
        if win32gui.IsWindow(_KM_STATE['hwnd']):
            return _KM_STATE['hwnd'], None
        _KM_STATE['hwnd'] = None
        return None, 'the previously selected window has closed; select the target again with title/process or action=select'
    return None, 'no target window specified: pass title (window title keyword) / process (process name) / hwnd in the params, or action=select first'


# 虚拟键码映射在首次使用时构建
_KM_VK_MAP = None


def _km_vk_map():
    global _KM_VK_MAP
    if _KM_VK_MAP is None:
        win32con = _km_imports()[2]
        m = {
            'enter': win32con.VK_RETURN, 'return': win32con.VK_RETURN,
            'tab': win32con.VK_TAB, 'esc': win32con.VK_ESCAPE, 'escape': win32con.VK_ESCAPE,
            'space': win32con.VK_SPACE,
            'backspace': win32con.VK_BACK, 'delete': win32con.VK_DELETE,
            'up': win32con.VK_UP, 'down': win32con.VK_DOWN,
            'left': win32con.VK_LEFT, 'right': win32con.VK_RIGHT,
            'home': win32con.VK_HOME, 'end': win32con.VK_END,
            'pageup': win32con.VK_PRIOR, 'pagedown': win32con.VK_NEXT,
            'insert': win32con.VK_INSERT,
        }
        for i in range(1, 13):
            m['f%d' % i] = getattr(win32con, 'VK_F%d' % i)
        for i in range(26):
            m[chr(ord('a') + i)] = ord('A') + i
        for i in range(10):
            m[str(i)] = ord('0') + i
        _KM_VK_MAP = m
    return _KM_VK_MAP


def _km_key_down_up(hwnd, vk):
    win32gui, _a, win32con, _p, _s = _km_imports()
    win32gui.SendMessage(hwnd, win32con.WM_KEYDOWN, vk, 0x00000001)
    time.sleep(0.01)
    win32gui.SendMessage(hwnd, win32con.WM_KEYUP, vk, 0xC0000001)


def _km_click(hwnd, x, y, button):
    win32gui, win32api, win32con, _p, _s = _km_imports()
    lp = _km_make_lparam(x, y)
    if button == 'right':
        win32gui.SendMessage(hwnd, win32con.WM_RBUTTONDOWN, win32con.MK_RBUTTON, lp)
        time.sleep(0.02)
        win32gui.SendMessage(hwnd, win32con.WM_RBUTTONUP, 0, lp)
    else:
        win32gui.SendMessage(hwnd, win32con.WM_LBUTTONDOWN, win32con.MK_LBUTTON, lp)
        time.sleep(0.02)
        win32gui.SendMessage(hwnd, win32con.WM_LBUTTONUP, 0, lp)


_KM_USAGE = (
    'keymouse background keyboard/mouse usage (all coordinates are relative to the target window client area; the origin is the upper-left corner excluding the title bar):\n'
    '  {"action":"list"} -- list all visible windows (title+hwnd)\n'
    '  {"action":"select","title":"title keyword"} or {"action":"select","process":"process.exe"} -- select the target window\n'
    '  {"action":"locate"} -- return the selected window position/size for planning click coordinates\n'
    '  {"action":"move","x":100,"y":50} -- move the mouse in the background\n'
    '  {"action":"click","x":100,"y":50,"button":"left|right"} -- click in the background (add "double":true to double-click)\n'
    '  {"action":"scroll","x":100,"y":50,"delta":-360} -- scroll in the background (about 1 line per 120, negative scrolls down)\n'
    '  {"action":"drag","x1":10,"y1":10,"x2":200,"y2":200,"button":"left"} -- drag in the background\n'
    '  {"action":"key","key":"enter"} -- single key (a-z/0-9/enter/tab/esc/space/backspace/delete/up/down/left/right/home/end/pageup/pagedown/insert/f1-f12)\n'
    '  {"action":"type","text":"text to type"} -- type text in the background (unicode supported)\n'
    '  {"action":"hotkey","combo":"ctrl+c"} -- hotkey combo (ctrl/shift/alt + main key)\n'
    'Standard flow: list/select a window -> locate the coordinate range -> click/type/hotkey -> optionally verify the result with screenshot'
)


def tool_keymouse(params):
    """后台键鼠控制入口: 不干扰物理键鼠, 目标窗口无需前台"""
    if os.name != 'nt':
        return None, 'keymouse control depends on the Win32 API and supports Windows only'
    try:
        win32gui, win32api, win32con, win32process, psutil = _km_imports()
    except RuntimeError as e:
        log('WARN', 'keymouse 依赖缺失: %s' % e)
        return None, str(e)

    action = str(params.get('action') or '').lower()
    if not action:
        return None, 'missing action parameter.\n' + _KM_USAGE

    # ---- 无需目标窗口的动作 ----
    if action == 'list':
        wins = _km_list_windows()
        log('INFO', 'keymouse list: %d 个可见窗口' % len(wins))
        return {'windows': wins, 'count': len(wins),
                'selected': {'hwnd': _KM_STATE['hwnd'], 'title': _KM_STATE['title']},
                'hint': 'select the target window with action=select + title (title keyword) / process (process name)'}, None
    if action == 'help':
        return {'usage': _KM_USAGE}, None
    if action == 'select':
        ident = params.get('title') or params.get('process') or params.get('hwnd') or ''
        h, t = _km_find_window(str(ident))
        if not h:
            log('WARN', 'keymouse select 未找到: %s' % ident)
            return None, 'no window/process matching "%s"; use action=list to see visible windows' % ident
        _KM_STATE['hwnd'] = h
        _KM_STATE['title'] = t
        log('OK', 'keymouse 选中窗口: %s (hwnd=%s)' % (t, h))
        return {'selected': True, 'hwnd': h, 'title': t,
                'hint': 'selected; later actions may omit the title/process params'}, None

    # ---- 需要目标窗口的动作 ----
    hwnd, err = _km_resolve_hwnd(params)
    if err:
        log('WARN', 'keymouse %s 未指定有效窗口: %s' % (action, err))
        return None, err

    gi = lambda k, d=0: int(params.get(k) if params.get(k) is not None else d)

    if action == 'locate':
        rect = win32gui.GetWindowRect(hwnd)          # (left, top, right, bottom) 屏幕坐标
        client = win32gui.GetClientRect(hwnd)        # (0, 0, w, h) 客户区
        title = win32gui.GetWindowText(hwnd)
        return {
            'hwnd': hwnd, 'title': title,
            'screen_rect': {'left': rect[0], 'top': rect[1], 'right': rect[2], 'bottom': rect[3]},
            'client_size': {'width': client[2], 'height': client[3]},
            'hint': 'selected; later actions may omit the title/process params' % (client[2], client[3])
        }, None

    if action == 'move':
        win32gui.SendMessage(hwnd, win32con.WM_MOUSEMOVE, 0, _km_make_lparam(gi('x'), gi('y')))
        log('INFO', 'keymouse move: (%d,%d) -> %s' % (gi('x'), gi('y'), _KM_STATE['title']))
        return {'moved': True, 'x': gi('x'), 'y': gi('y'), 'window': _KM_STATE['title']}, None

    if action == 'click':
        x, y = gi('x'), gi('y')
        button = str(params.get('button') or 'left').lower()
        if button not in ('left', 'right'):
            return None, 'button must be left or right'
        times = 2 if params.get('double') else 1
        for i in range(times):
            _km_click(hwnd, x, y, button)
            if i == 0 and times == 2:
                time.sleep(0.05)
        log('OK', 'keymouse %s%s击: (%d,%d) -> %s' % (button, '双' if times == 2 else '单', x, y, _KM_STATE['title']))
        return {'clicked': True, 'x': x, 'y': y, 'button': button, 'double': times == 2,
                'window': _KM_STATE['title']}, None

    if action == 'scroll':
        x, y, delta = gi('x'), gi('y'), gi('delta', -120)
        pt = win32api.POINT()
        pt.x, pt.y = x, y
        win32gui.ClientToScreen(hwnd, pt)
        lp = _km_make_lparam(pt.x, pt.y)
        wp = ((delta & 0xFFFF) << 16)
        win32gui.SendMessage(hwnd, win32con.WM_MOUSEWHEEL, wp, lp)
        log('INFO', 'keymouse scroll: delta=%d -> %s' % (delta, _KM_STATE['title']))
        return {'scrolled': True, 'delta': delta, 'window': _KM_STATE['title']}, None

    if action == 'drag':
        x1, y1, x2, y2 = gi('x1'), gi('y1'), gi('x2'), gi('y2')
        win32gui.SendMessage(hwnd, win32con.WM_LBUTTONDOWN, win32con.MK_LBUTTON, _km_make_lparam(x1, y1))
        time.sleep(0.05)
        win32gui.SendMessage(hwnd, win32con.WM_MOUSEMOVE, win32con.MK_LBUTTON, _km_make_lparam(x2, y2))
        time.sleep(0.05)
        win32gui.SendMessage(hwnd, win32con.WM_LBUTTONUP, 0, _km_make_lparam(x2, y2))
        log('OK', 'keymouse drag: (%d,%d)->(%d,%d) -> %s' % (x1, y1, x2, y2, _KM_STATE['title']))
        return {'dragged': True, 'from': [x1, y1], 'to': [x2, y2], 'window': _KM_STATE['title']}, None

    if action == 'key':
        name = str(params.get('key') or '').strip()
        if not name:
            return None, 'key action missing the key parameter, e.g. {"action":"key","key":"enter"}'
        vk = _km_vk_map().get(name.lower())
        if vk is None:
            return None, 'unrecognized key name "%s"; supported: a-z/0-9/enter/tab/esc/space/backspace/delete/up/down/left/right/home/end/pageup/pagedown/insert/f1-f12' % name
        _km_key_down_up(hwnd, vk)
        log('OK', 'keymouse key: %s -> %s' % (name, _KM_STATE['title']))
        return {'pressed': name, 'window': _KM_STATE['title']}, None

    if action == 'type':
        text = str(params.get('text') or '')
        if not text:
            return None, 'type action missing the text parameter'
        for ch in text:
            vk = win32api.VkKeyScan(ch)
            if vk != -1:
                _km_key_down_up(hwnd, vk & 0xFF)
            win32gui.SendMessage(hwnd, win32con.WM_CHAR, ord(ch), 0)
            time.sleep(0.01)
        log('OK', 'keymouse type: %d 字符 -> %s' % (len(text), _KM_STATE['title']))
        return {'typed_chars': len(text), 'window': _KM_STATE['title']}, None

    if action == 'hotkey':
        combo = str(params.get('combo') or '').strip().lower()
        if not combo:
            return None, 'hotkey action missing the combo parameter, e.g. {"action":"hotkey","combo":"ctrl+v"}'
        mods = []
        main = None
        for k in [s.strip() for s in combo.split('+')]:
            if k in ('ctrl', 'control'):
                mods.append(win32con.VK_CONTROL)
            elif k == 'shift':
                mods.append(win32con.VK_SHIFT)
            elif k == 'alt':
                mods.append(win32con.VK_MENU)
            else:
                main = k
        vk_main = _km_vk_map().get(main or '')
        if vk_main is None:
            return None, 'unrecognized hotkey combo "%s" (the main key must be a-z/0-9/enter/f1-f12 etc.)' % combo
        for mod in mods:
            win32gui.SendMessage(hwnd, win32con.WM_KEYDOWN, mod, 0x00000001)
        time.sleep(0.02)
        _km_key_down_up(hwnd, vk_main)
        time.sleep(0.02)
        for mod in reversed(mods):
            win32gui.SendMessage(hwnd, win32con.WM_KEYUP, mod, 0xC0000001)
        log('OK', 'keymouse hotkey: %s -> %s' % (combo, _KM_STATE['title']))
        return {'hotkey': combo, 'window': _KM_STATE['title']}, None

    return None, 'unknown action: %s\n%s' % (action, _KM_USAGE)


# ============================================================
# 大文本文件工具
# 不整文件载入内存, 支持上百 MB 级 UTF-8 文本的
# 概览 / 头尾预览 / 区间读取 / 精确搜索 / 模糊相关度定位)
# ============================================================
_TF_CACHE = {}
_TF_MAX_RETURN = 50000        # read_range/peek 单次最大返回字符
_TF_MAX_MATCHES = 200         # search 单次最多返回命中数


def _tf_iter_text(path, chunk_bytes=1 << 20, encoding='utf-8'):
    """流式解码文本, 逐块 yield (文本块, 该块起始的全局字符偏移)"""
    import codecs
    dec = codecs.getincrementaldecoder(encoding)(errors='replace')
    off = 0
    with open(path, 'rb') as f:
        while True:
            raw = f.read(chunk_bytes)
            if not raw:
                break
            txt = dec.decode(raw)
            if txt:
                yield txt, off
                off += len(txt)
    tail = dec.decode(b'', final=True)
    if tail:
        yield tail, off


def _tf_open(params):
    """解析并校验 path, 返回 (绝对路径, 错误信息)"""
    base = (CONFIG.get('_roots') or [BASE_DIR])[0]
    rel = str(params.get('path') or '').strip().strip('"').strip("'")
    if not rel:
        return None, 'missing path parameter'
    target = resolve_confined(rel, base)
    if target is None:
        log('WARN', 'textfile 越界访问被拦截: %s' % rel)
        return None, 'path escapes the allowed range: %s' % rel
    if not os.path.isfile(target):
        return None, 'file does not exist: %s' % target
    return target, None


def _tf_info(path, encoding):
    st = os.stat(path)
    key = (path, st.st_size, int(st.st_mtime), encoding)
    if key in _TF_CACHE:
        return dict(_TF_CACHE[key])
    total_chars = 0
    total_lines = 0
    binary_hint = False
    last_tail = ''
    first = True
    for txt, _off in _tf_iter_text(path, encoding=encoding):
        if first:
            first = False
            if '\x00' in txt[:8192]:
                binary_hint = True
            if '\ufffd' in txt[:8192]:
                binary_hint = True
        total_chars += len(txt)
        total_lines += txt.count('\n')
        last_tail = txt[-1:]
    if total_chars and last_tail != '\n':
        total_lines += 1
    info = {
        'path': path,
        'size_bytes': st.st_size,
        'size_mb': round(st.st_size / 1048576, 2),
        'total_chars': total_chars,
        'total_lines': total_lines,
        'encoding': encoding,
        'binary_or_wrong_encoding_hint': binary_hint
    }
    if len(_TF_CACHE) > 32:
        _TF_CACHE.clear()
    _TF_CACHE[key] = info
    return dict(info)


def _tf_peek(path, params, encoding):
    head_chars = max(0, min(int(params.get('head_chars') or 2000), _TF_MAX_RETURN))
    tail_chars = max(0, min(int(params.get('tail_chars') or 0), _TF_MAX_RETURN))
    out = {}
    if head_chars:
        got = []
        remain = head_chars
        for txt, _off in _tf_iter_text(path, encoding=encoding):
            got.append(txt[:remain])
            remain -= len(txt)
            if remain <= 0:
                break
        out['head'] = ''.join(got)
    if tail_chars:
        # 从文件尾部按字节回读(utf-8 单字符最多4字节, 留足余量)
        with open(path, 'rb') as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - tail_chars * 4 - 16))
            raw = f.read()
        out['tail'] = raw.decode(encoding, errors='replace')[-tail_chars:]
    return out


def _tf_read_range(path, params, encoding):
    max_chars = max(1, min(int(params.get('max_chars') or _TF_MAX_RETURN), _TF_MAX_RETURN))
    # ---- 按行区间 ----
    if params.get('start_line') is not None:
        start_line = max(1, int(params.get('start_line') or 1))
        end_line = max(start_line, min(int(params.get('end_line') or start_line + 200), start_line + 2000))
        buf = []
        nchars = 0
        cur = 0
        carry = ''
        done = False
        for txt, _off in _tf_iter_text(path, encoding=encoding):
            carry += txt
            lines = carry.split('\n')
            carry = lines.pop()      # 最后一段可能行未完整
            for ln in lines:
                cur += 1
                if start_line <= cur <= end_line and nchars < max_chars:
                    buf.append(ln)
                    nchars += len(ln) + 1
                if cur >= end_line or nchars >= max_chars:
                    done = True
                    break
            if done:
                break
        if not done and carry:
            cur += 1
            if start_line <= cur <= end_line:
                buf.append(carry)
        return {
            'mode': 'lines', 'start_line': start_line, 'end_line': min(end_line, cur),
            'text': '\n'.join(buf), 'returned_chars': nchars
        }
    # ---- 按字符区间 ----
    start = max(0, int(params.get('start_char') or 0))
    end = int(params.get('end_char') or (start + max_chars))
    end = max(start + 1, min(end, start + max_chars))
    buf = []
    for txt, off in _tf_iter_text(path, encoding=encoding):
        chunk_end = off + len(txt)
        if chunk_end <= start:
            continue
        if off >= end:
            break
        s = max(start - off, 0)
        e = min(end - off, len(txt))
        buf.append(txt[s:e])
        if chunk_end >= end:
            break
    return {
        'mode': 'chars', 'start_char': start, 'end_char': end,
        'text': ''.join(buf), 'returned_chars': sum(len(x) for x in buf)
    }


def _tf_search(path, params, encoding):
    query = str(params.get('query') or '')
    if not query:
        return None, 'search missing the query parameter'
    ctx = max(0, min(int(params.get('context') or 30), 200))
    max_matches = max(1, min(int(params.get('max_matches') or 50), _TF_MAX_MATCHES))
    qlen = len(query)
    matches = []
    total = 0
    carry = ''
    for txt, off in _tf_iter_text(path, encoding=encoding):
        data = carry + txt
        base = off - len(carry)
        pos = 0
        while True:
            i = data.find(query, pos)
            if i < 0:
                break
            total += 1
            if len(matches) < max_matches:
                gpos = base + i
                s = max(0, i - ctx)
                e = min(len(data), i + qlen + ctx)
                snippet = data[s:e]
                if s > 0:
                    snippet = '…' + snippet
                if e < len(data):
                    snippet = snippet + '…'
                matches.append({'char_pos': gpos, 'snippet': snippet})
            pos = i + qlen
        carry = data[-(qlen - 1):] if qlen > 1 else ''
    return {
        'query': query, 'total_matches': total,
        'returned': len(matches), 'matches': matches,
        'hint': 'when there are too many hits, raise context or use fuzzy to locate the high-score ranges first' if total > max_matches else ''
    }, None


def _tf_fuzzy_subs(query):
    """生成查询词的全部连续子串(utf-8 字节)及权重; 长度≥2"""
    subs = []
    qlen = len(query)
    for l in range(2, qlen + 1):
        for i in range(0, qlen - l + 1):
            subs.append((query[i:i + l].encode('utf-8'), l))
    return subs


def _tf_fuzzy_scan(arr, n, subs, chunk_size, block_lo, block_hi, scan_lo, scan_hi):
    """在字节区间 [scan_lo, scan_hi) 内扫描全部子串, 只给块号 ∈ [block_lo, block_hi)
    的块记分。返回长度为 (block_hi-block_lo) 的得分数组(对应该块区间)。
    供串行路径与多进程 worker 共用。"""
    import numpy as np
    from numpy.lib.stride_tricks import sliding_window_view
    seg = arr[scan_lo:scan_hi]
    seg_n = scan_hi - scan_lo
    local = np.zeros(block_hi - block_lo, dtype=np.float64)
    for sub_b, w in subs:
        L = len(sub_b)
        if L > seg_n:
            continue
        win = sliding_window_view(seg, L)
        qa = np.frombuffer(sub_b, dtype=np.uint8)
        m = np.all(win == qa, axis=1)
        pos = np.nonzero(m)[0]
        if not pos.size:
            continue
        blocks = (pos + scan_lo) // chunk_size   # 命中位置所属的全局块号
        keep = (blocks >= block_lo) & (blocks < block_hi)
        blocks = blocks[keep]
        if blocks.size:
            np.add.at(local, blocks - block_lo, w)
    return local


def _tf_fuzzy_worker(job):
    """多进程 worker: 处理一个文件分段。job=(path, scan_lo, scan_hi, block_lo, block_hi, chunk_size, subs)"""
    import numpy as np
    path, scan_lo, scan_hi, block_lo, block_hi, chunk_size, subs = job
    arr = np.memmap(path, dtype=np.uint8, mode='r')
    return _tf_fuzzy_scan(arr, int(arr.shape[0]), subs, chunk_size, block_lo, block_hi, scan_lo, scan_hi)


def _tf_fuzzy(path, params):
    """模糊相关度分析: 以查询词的全部连续子串对
    每个 1000 字节块打分, 返回得分最高的块区间。需要 numpy。
    自动检测全部 CPU 核心并行扫描各文件分段, 大幅缩短大文件等待时间;
    注意: query 越长子串数呈平方级增长(30字≈465个子串), 全文件逐一匹配,
    过长会导致搜索时间成倍拉长甚至超时, 建议 2~16 字的关键短语。"""
    query = str(params.get('query') or '')
    if len(query) < 2:
        return None, 'fuzzy analysis query needs at least 2 characters'
    if len(query) > 30:
        return None, ('fuzzy analysis query is limited to 30 characters (received %d). A longer query expands into quadratically more substrings; '
                      'whole-file matching time grows multiplicatively and may time out. Shorten it to a 2-16 character key phrase or split it into several keyword groups.' % len(query))
    try:
        import numpy as np
    except ImportError:
        return None, 'fuzzy analysis needs numpy: pip install numpy, then restart the service'
    chunk_size = max(200, min(int(params.get('chunk_size') or 1000), 10000))
    arr = np.memmap(path, dtype=np.uint8, mode='r')
    n = int(arr.shape[0])
    if n == 0:
        return None, 'file is empty'
    n_blocks = (n + chunk_size - 1) // chunk_size
    subs = _tf_fuzzy_subs(query)
    max_w = len(query)
    max_sub_bytes = max(len(s[0]) for s in subs)
    overlap = max(0, max_sub_bytes - 1)     # 分段间重叠, 防止跨段匹配漏计

    scores = np.zeros(n_blocks, dtype=np.float64)
    cores = os.cpu_count() or 1
    # 小文件或单核环境直接串行, 避免进程启动开销
    use_parallel = cores > 1 and n >= 4 * 1024 * 1024 and len(subs) > 0
    if use_parallel:
        workers = min(cores, max(2, n // (1024 * 1024)))   # 每核至少约 1MB 才划算
        seg_len = (n + workers - 1) // workers
        # 段边界对齐到块边界, 保证块归属唯一
        jobs = []
        for wi in range(workers):
            block_lo = (wi * seg_len) // chunk_size
            block_hi = min(n_blocks, ((wi + 1) * seg_len + chunk_size - 1) // chunk_size)
            if block_lo >= block_hi:
                continue
            scan_lo = block_lo * chunk_size
            scan_hi = min(n, block_hi * chunk_size + overlap)
            jobs.append((path, scan_lo, scan_hi, block_lo, block_hi, chunk_size, subs))
        if len(jobs) <= 1:
            use_parallel = False
        else:
            try:
                if HOST_MANAGED and os.name == 'nt':
                    # Windows spawn 需要可导入的磁盘主模块；内存宿主使用线程池，
                    # NumPy 的重计算会释放 GIL，且各 worker 使用独立局部数组。
                    from concurrent.futures import ThreadPoolExecutor
                    with ThreadPoolExecutor(max_workers=len(jobs)) as pool:
                        for job, local in zip(jobs, pool.map(_tf_fuzzy_worker, jobs)):
                            block_lo = job[3]
                            scores[block_lo:block_lo + len(local)] += local
                    log('OK', 'fuzzy 内存宿主多线程并行: %d 线程 %d 段' % (len(jobs), len(jobs)))
                else:
                    from concurrent.futures import ProcessPoolExecutor
                    with ProcessPoolExecutor(max_workers=len(jobs)) as pool:
                        for job, local in zip(jobs, pool.map(_tf_fuzzy_worker, jobs)):
                            block_lo = job[3]
                            scores[block_lo:block_lo + len(local)] += local
                    log('OK', 'fuzzy 多核并行: %d 核 %d 段' % (len(jobs), len(jobs)))
            except Exception as e:
                log('WARN', 'fuzzy 多进程不可用(%s), 回退为单核串行扫描' % e)
                use_parallel = False
    if not use_parallel:
        scores += _tf_fuzzy_scan(arr, n, subs, chunk_size, 0, n_blocks, 0, n)

    probs = np.clip(scores / (chunk_size * max_w) * 100.0, 0.0, 100.0)
    order = np.argsort(probs)[::-1][:10]
    blocks = []
    for bi in order:
        score = float(probs[bi])
        if score <= 0:
            continue
        b0 = int(bi) * chunk_size
        b1 = min(b0 + chunk_size, n)
        snippet = bytes(arr[b0:b0 + 120]).decode('utf-8', errors='replace')
        blocks.append({
            'byte_start': b0, 'byte_end': b1,
            'score': round(score, 2),
            'head_snippet': snippet
        })
    return {
        'query': query, 'block_bytes': chunk_size, 'total_blocks': n_blocks,
        'cores_used': (len(jobs) if use_parallel else 1), 'cpu_cores': cores,
        'avg_score': round(float(probs.mean()), 2),
        'top_blocks': blocks,
        'hint': ('Close-read high-score blocks with read_range start_char/end_char. Byte offsets approximate character offsets only for pure ASCII; use search to locate non-ASCII text precisely. '
                 'Longer fuzzy queries generate quadratically more substrings and multiplicatively longer searches that may time out; use a 2-16 character key phrase.')
    }, None


def tool_textfile(params):
    """大文本文件处理入口: action = info / peek / read_range / search / count / fuzzy"""
    target, err = _tf_open(params)
    if err:
        return None, err
    action = str(params.get('action') or 'info').lower()
    encoding = str(params.get('encoding') or 'utf-8')
    size = os.path.getsize(target)
    t0 = time.time()
    log('INFO', 'textfile: action=%s path=%s (%.2f MB)' % (action, target, size / 1048576))

    if action == 'info':
        info = _tf_info(target, encoding)
        log('OK', 'textfile info: %s 字符, %s 行 (%.0fms)' %
            (info['total_chars'], info['total_lines'], (time.time() - t0) * 1000))
        return info, None
    if action == 'peek':
        out = _tf_peek(target, params, encoding)
        out['path'] = target
        return out, None
    if action == 'read_range':
        out = _tf_read_range(target, params, encoding)
        out['path'] = target
        return out, None
    if action == 'search':
        out, err = _tf_search(target, params, encoding)
        if err:
            return None, err
        log('OK', 'textfile search: "%s" 命中 %d 处 (%.0fms)' %
            (params.get('query'), out['total_matches'], (time.time() - t0) * 1000))
        return out, None
    if action == 'count':
        q = str(params.get('query') or '')
        if not q:
            return None, 'count missing the query parameter'
        total = 0
        carry = ''
        for txt, _off in _tf_iter_text(target, encoding=encoding):
            data = carry + txt
            total += data.count(q)
            carry = data[-(len(q) - 1):] if len(q) > 1 else ''
        return {'query': q, 'count': total}, None
    if action == 'fuzzy':
        out, err = _tf_fuzzy(target, params)
        if err:
            log('WARN', 'textfile fuzzy 失败: %s' % err)
            return None, err
        log('OK', 'textfile fuzzy: "%s" 最高分块 %.2f (%.0fms)' % (
            params.get('query'),
            out['top_blocks'][0]['score'] if out['top_blocks'] else 0,
            (time.time() - t0) * 1000))
        return out, None
    return None, 'unknown action: %s (available: info/peek/read_range/search/count/fuzzy)' % action

# ---------------------------- B36 文本加解密工具 ----------------------------
# 通用 B36 密码器（encrypt/decrypt），供网页端 encry/decry 指令和后续工具调用使用；不用于 API Key。
def tool_encry(params):
    """加密任意文本。key ≤768B，text ≤16KB。"""
    text = params.get('text')
    key = params.get('key')
    if text is None or str(text) == '':
        return None, 'missing text parameter'
    if key is None or str(key) == '':
        return None, 'missing key parameter'
    text, key = str(text), str(key)
    if len(key.encode('utf-8')) > 768:
        return None, 'key exceeds the 768-byte limit'
    if len(text.encode('utf-8')) > 16384:
        return None, 'text exceeds the 16KB limit'
    try:
        return {'ciphertext': encrypt(text, key)}, None
    except Exception as e:
        return None, 'encryption failed: %s' % e

def tool_decry(params):
    """解密 encry 产出的密文。"""
    cipher = params.get('ciphertext')
    key = params.get('key')
    if not cipher or not key:
        return None, 'missing ciphertext or key parameter'
    try:
        return {'text': decrypt(str(cipher), str(key))}, None
    except Exception as e:
        return None, 'decrypt failed: %s' % e

