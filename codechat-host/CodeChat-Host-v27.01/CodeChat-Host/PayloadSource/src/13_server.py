# ============================================================
# 服务启动
# ============================================================
def start_server():
    """在 discovery 端口范围内寻找可用端口并启动 HTTP 服务(后台线程)"""
    global ACTIVE_PORT, HTTPD_INSTANCE
    preferred = int(CONFIG.get('port') or 8765)
    tried = [preferred] + [p for p in DISCOVERY_PORTS if p != preferred]
    httpd = None
    for port in tried:
        try:
            httpd = CoreHTTPServer(('127.0.0.1', port), CoreHandler)
            httpd.daemon_threads = True
            ACTIVE_PORT = port
            break
        except OSError:
            continue
    if httpd is None:
        log('ERROR', '端口 %d~%d 全部被占用, 服务无法启动' % (DISCOVERY_PORTS[0], DISCOVERY_PORTS[-1]))
        return None
    HTTPD_INSTANCE = httpd
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    return httpd


def console_url():
    return 'http://127.0.0.1:%d/' % ACTIVE_PORT


# ============================================================
# 桌面日志窗口 (tkinter)
# ============================================================
def run_gui(httpd):
    import tkinter as tk
    from tkinter import scrolledtext

    root = tk.Tk()
    root.title('CodeChat · CodeChat v%s' % VERSION)
    root.geometry('860x560')
    root.minsize(640, 400)

    # ---- 顶部信息栏 ----
    top = tk.Frame(root, bg='#f2f2f7')
    top.pack(fill='x', padx=8, pady=(8, 4))

    status_var = tk.StringVar(value='● 运行中  http://127.0.0.1:%d' % ACTIVE_PORT)
    tk.Label(top, textvariable=status_var, bg='#f2f2f7', fg='#1a7f37',
             font=('Microsoft YaHei UI', 10, 'bold')).pack(side='left', padx=(2, 12))

    sec_var = tk.StringVar(value='安全档位: T1')
    sec_lbl = tk.Label(top, textvariable=sec_var, bg='#f2f2f7', fg='#1a7f37',
                       font=('Microsoft YaHei UI', 9, 'bold'))
    sec_lbl.pack(side='left', padx=(0, 10))

    def open_console():
        webbrowser.open(console_url())
        log('INFO', '已打开网页控制台')

    def open_workspace():
        p = (CONFIG.get('allowed_dirs') or [BASE_DIR])[0]
        try:
            if os.name == 'nt':
                os.startfile(p)
            else:
                subprocess.Popen(['xdg-open', p])
        except Exception as e:
            log('ERROR', '打开工作目录失败: %s' % e)

    tk.Button(top, text='打开控制台', command=open_console, font=('Microsoft YaHei UI', 9)).pack(side='left', padx=2)
    tk.Button(top, text='工作目录', command=open_workspace, font=('Microsoft YaHei UI', 9)).pack(side='left', padx=2)

    hint = tk.Label(root, text='允许目录: %s    日志文件: %s (每条日志即时写入)' %
                    ('; '.join(CONFIG.get('allowed_dirs') or []), LOGGER.path),
                    anchor='w', fg='#8e8e93', font=('Microsoft YaHei UI', 8))
    hint.pack(fill='x', padx=10)

    # ---- 日志显示区 ----
    txt = scrolledtext.ScrolledText(root, font=('Consolas', 9), bg='#ffffff',
                                    fg='#1c1c1e', insertbackground='#1c1c1e',
                                    state='disabled', wrap='word')
    txt.pack(fill='both', expand=True, padx=8, pady=8)

    # 颜色规则: 警告/异常 = 红字
    txt.tag_config('INFO', foreground='#1c1c1e')
    txt.tag_config('OK', foreground='#1a7f37')
    txt.tag_config('CMD', foreground='#0969da')
    txt.tag_config('REVIEW', foreground='#8250df')
    txt.tag_config('WARN', foreground='#cf222e')                       # 警告: 红字
    txt.tag_config('ERROR', foreground='#cf222e', font=('Consolas', 9, 'bold'))  # 异常: 加粗红字

    btnbar = tk.Frame(root)
    btnbar.pack(fill='x', padx=8, pady=(0, 8))
    autoscroll_var = tk.BooleanVar(value=True)
    tk.Checkbutton(btnbar, text='自动滚动', variable=autoscroll_var,
                   font=('Microsoft YaHei UI', 9)).pack(side='left')

    def clear_view():
        txt.config(state='normal')
        txt.delete('1.0', 'end')
        txt.config(state='disabled')

    def quit_app():
        log('INFO', '用户关闭窗口, 服务停止')
        try:
            httpd.shutdown()
        except Exception:
            pass
        root.destroy()
        os._exit(0)

    tk.Button(btnbar, text='清空显示', command=clear_view,
              font=('Microsoft YaHei UI', 9)).pack(side='right', padx=2)
    tk.Button(btnbar, text='停止服务', command=quit_app,
              font=('Microsoft YaHei UI', 9), fg='#cf222e').pack(side='right', padx=2)
    root.protocol('WM_DELETE_WINDOW', quit_app)

    # ---- 日志队列 -> 窗口 (每 100ms 刷新一次显示) ----
    def drain():
        try:
            while True:
                entry = LOGGER._gui_queue.get_nowait()
                txt.config(state='normal')
                txt.insert('end', entry['line'] + '\n', entry['level'])
                txt.config(state='disabled')
                if autoscroll_var.get():
                    txt.see('end')
        except queue.Empty:
            pass
        root.after(100, drain)

    # 历史日志回放
    for ln in LOGGER.recent(100):
        m = re.search(r'\[(INFO|OK|CMD|REVIEW|WARN|ERROR)\s?\]', ln)
        txt.config(state='normal')
        txt.insert('end', ln + '\n', m.group(1) if m else 'INFO')
        txt.config(state='disabled')
    txt.see('end')

    def poll_sec():
        tier = str(CONFIG.get('security_tier') or 'T1').upper()
        sec_var.set('安全档位: ' + tier)
        sec_lbl.config(fg='#1a7f37')
        root.after(2000, poll_sec)

    root.after(100, drain)
    poll_sec()
    root.mainloop()


# ============================================================
# 主入口
# ============================================================
def main():
    global HOST_STOPPING
    headless = '--headless' in sys.argv or HOST_MANAGED
    no_browser = '--no-browser' in sys.argv or HOST_MANAGED
    LOGGER.headless = headless
    if HOST_MANAGED:
        HOST_STOPPING = False
        def _host_signal(_signum, _frame):
            _host_request_shutdown()
        try:
            signal.signal(signal.SIGTERM, _host_signal)
        except Exception:
            pass

    log('INFO', '=' * 56)
    log('INFO', '%s v%s starting...' % (SERVICE_NAME, VERSION))
    log('INFO', 'Runtime: Python %s / %s' % (sys.version.split()[0], platform.platform()))
    log('INFO', 'Working dir: %s' % os.getcwd())
    log('INFO', 'Allowed work dir: %s' % ('; '.join(CONFIG.get('allowed_dirs') or [])))
    log('INFO', 'Security: SecurityGate tier %s (ai_review=%s, fuse=%s) | terminal timeout=%ss, truncate=%s chars' % (
        CONFIG.get('security_tier'), CONFIG.get('ai_review_enabled'),
        CONFIG.get('fuse_enabled'), CONFIG.get('terminal_timeout'),
        CONFIG.get('terminal_max_output')))

    httpd = start_server()
    if httpd is None:
        if not headless:
            try:
                import tkinter.messagebox as mb
                mb.showerror('CodeChat', '端口 8765~8775 均被占用, 无法启动')
            except Exception:
                pass
        sys.exit(1)

    if HOST_MANAGED:
        log('OK', 'CodeChat core started on 127.0.0.1:%d; direct browser access is disabled' % ACTIVE_PORT)
    else:
        log('OK', 'Service started: http://127.0.0.1:%d (Web console /, API /api/...)' % ACTIVE_PORT)
    if HOST_MANAGED:
        print('CODECHAT_READY ' + json.dumps({
            'instance': HOST_INSTANCE_ID, 'pid': os.getpid(), 'port': ACTIVE_PORT,
            'version': VERSION,
        }), flush=True)

    # llama.cpp 自启动由前端在握手和配置回读后统一编排。
    # CodeChat进程本身不得抢先启动模型，以免绕过“先连接、再查进程、无进程才启动 main”的顺序。
    # 自动打开网页控制台（EXE 托管时由宿主打开同源 HTTPS 页面）
    if not no_browser and CONFIG.get('open_console_on_start', True):
        try:
            webbrowser.open(console_url())
            log('INFO', '已自动打开网页控制台')
        except Exception as e:
            log('WARN', '自动打开网页控制台失败: %s' % e)

    if headless:
        log('INFO', 'Headless mode running, press Ctrl+C to exit')
        try:
            while not HOST_STOP_EVENT.wait(1):
                pass
        except KeyboardInterrupt:
            _host_request_shutdown()
            log('INFO', '服务已停止')
    else:
        try:
            run_gui(httpd)
        except Exception:
            # GUI 初始化失败（无桌面/显示驱动等）→ 自动降级无头模式，服务不中断
            log('WARN', 'GUI init failed; falling back to headless mode:\n%s' % traceback.format_exc())
            print('[降级] GUI 初始化失败，已转为无头模式。服务继续运行，按 Ctrl+C 停止。')
            try:
                while True:
                    time.sleep(1)
            except KeyboardInterrupt:
                _host_request_shutdown()
                log('INFO', '服务已停止')

    _host_request_shutdown()
    try:
        httpd.shutdown()
        httpd.server_close()
    finally:
        _host_shutdown_llama()


def _crash_guard():
    try:
        main()
    except SystemExit:
        raise
    except Exception:
        err = traceback.format_exc()
        try:
            log('ERROR', '服务运行异常:\n%s' % err)
        except Exception:
            pass
        try:
            os.makedirs(AGENT_DATA_DIR, exist_ok=True)
            with open(os.path.join(AGENT_ROOT, 'crash.log'), 'w', encoding='utf-8') as _f:
                _f.write(err)
        except OSError:
            pass
        try:
            with open(os.path.join(BASE_DIR, 'crash.log'), 'w', encoding='utf-8') as _f2:   # 双路兜底
                _f2.write(err)
        except OSError:
            pass
        try:
            traceback.print_exc()
        except Exception:
            pass
        try:
            import tkinter.messagebox as _mb
            _mb.showerror('CodeChat - 运行异常',
                          '服务发生异常（完整详情见 codechat/crash.log）:\n\n' + err[-800:])
        except Exception:
            pass
        sys.exit(1)


# ============================================================
# AI 编排端口（ai_ork 服务插件）
# 死代码原则：本区全部逻辑仅在插件 ai_ork 已安装且勾选启用时激活；
# 未启用时 /api/aiork/* 一律 404，前端面板隐藏 —— 零暴露、零开销。
# 架构红线：Chat 模式无工具能力 —— 本端口不提供任何代码/终端/工具执行指令。

# ================= 工具注册表 =================
# 由 11_dsh_vision.py 迁入（原错置：视觉分片不应持有全局注册表）。
# 位置约束：必须在 06~11 全部分片之后（函数对象就绪）——本文件在序列后段，安全。
TOOLS = {
    'plugin':     {'fn': tool_plugin,      'name': 'EPIP plugins', 'desc': 'Call a user-enabled .epip plugin: action=list/refresh/info/run; run requires id and an optional params object. Plugin main scripts and RPC-forwarded python/cmd/powershell commands are reviewed by the core service security policy'},
    'terminal':   {'fn': tool_terminal,   'name': 'User computer terminal', 'desc': 'directly executes python/cmd/powershell code (params: shell/code; fresh process per call, timeout and output-truncation protection)'},
    'exec_history': {'fn': tool_exec_history, 'name': 'exec_history', 'desc': 'Command-history recovery: action=last latest summary / get full text by id / search by keyword; recover full output here after terminal truncation'},
    'cmd':        {'fn': tool_cmd,        'name': 'CMD debug (terminal)', 'desc': 'legacy console debug box: superseded by terminal(shell=cmd) on the same SecurityGate tier system'},
    'textfile':   {'fn': tool_textfile,   'name': 'textfile',  'desc': 'Large-file segmented reading: info/peek/search/fuzzy/read_range'},
    'webfetch':   {'fn': tool_webfetch,   'name': 'web_fetch',    'desc': 'For going online: fetches a web page locally and returns cleaned plain text'},
    'keymouse':   {'fn': tool_keymouse,   'name': 'keymouse',    'desc': 'Background keyboard/mouse control via Win32 messages'},
    'list_dir':   {'fn': tool_list_dir,   'name': 'dirlist',      'desc': 'List a directory (file list + total size)'},
    'read_file':  {'fn': tool_read_file,  'name': 'file_read',      'desc': 'Read a file as text (images via data URL, size-limited)'},
    'write_file': {'fn': tool_write_file, 'name': 'file_write',      'desc': 'Write a text file (size-limited)'},
    'vision':     {'fn': tool_vision,    'name': 'image identify', 'desc': 'Native batch image recognition (Code Chat built-in, unrelated to EPIP plugins): params images=[paths up to 24], prompt optional (replaces the default "Identify image content" entirely when given)'},
    'sysinfo':    {'fn': tool_sysinfo,    'name': 'system info',    'desc': 'return OS and core service info'},
    'screenshot': {'fn': tool_screenshot, 'name': 'screenshot',  'desc': 'capture the current screen (requires Pillow)'},
    'encry':      {'fn': tool_encry,      'name': 'text encryption',    'desc': 'B36 text encryption: params text (required, <=16KB) and key (required, <=768B); returns Base36 ciphertext'},
    'decry':      {'fn': tool_decry,      'name': 'text decryption',    'desc': 'decrypt ciphertext produced by encry: params ciphertext (required) and key (required); returns plaintext'}
}


