        /* ---------------- Agent 工具实现 ---------------- */
        /* AI 危险指令审查送审：CodeChat 开出的一次性临时端口(127.0.0.1) + 单次密钥。
           提交内容：近10k字对话(含AI思考,仅作参考) + 待执行代码 + LLM配置(内存明文,用完即焚)。
           返回 {ok:true, verdict} 或 {ok:false, error}。 */
        async function submitForReview(rv, ss, params) {
            try {
                /* 审查瘦身：只附近期对话正文（不带冗长 AI 思考过程），上限 4000 字符，降低每次送审输入 token 与首字延迟 */
                const cap = 4000;
                let conv = '';
                const log = (ss && ss.log) || [];
                for (let i = log.length - 1; i >= 0; i--) {
                    const e = log[i];
                    if (!e || e.speaker === '__sys' || e.speaker === 'system') continue;
                    const t = String(e.text || '').trim();
                    if (!t) continue;
                    const who = e.speaker === 'user' ? '[user]' : '[AI·' + e.speaker + ']';
                    let seg = who + ' ' + t.slice(0, 1200);
                    if (conv.length + seg.length > cap) {
                        if (!conv) conv = seg.slice(0, cap);   // 至少保留最近一条
                        break;
                    }
                    conv = seg + '\n' + conv;
                }
                let prov = '', model = '';
                const mems = (ss && ss.members) || [];
                for (const m of mems) {
                    if (m.provider && m.model) { prov = m.provider; model = m.model; break; }
                }
                if (!prov) { prov = S.settings.summaryProvider; model = S.settings.summaryModel; }
                const P = (S.providers || {})[prov];
                if (!P || !P.key) return { ok: false, error: 'No LLM configuration is available for the review model; review request cannot be submitted' };
                const body = {
                    id: rv.id,
                    llm: { provider: prov, base: P.base || '', model, key: P.key },
                    context: { shell: params.shell || '', code: params.code || '', conversation: conv }
                };
                const ctl = new AbortController();
                const timer = setTimeout(() => ctl.abort(), 30000);   // CodeChat 侧5s快速失败, 30s为网络余量
                let r;
                try {
                    r = await fetch('http://127.0.0.1:' + rv.port + '/review', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json', 'X-Review-Key': rv.key },
                        body: JSON.stringify(body),
                        signal: ctl.signal
                    });
                } finally { clearTimeout(timer); }
                let data = null;
                try { data = await r.json(); } catch (_) {}
                if (!r.ok || !data || !data.ok) return { ok: false, error: ((data && data.error) || ('HTTP ' + r.status)) };
                return { ok: true, verdict: data.verdict };
            } catch (e) {
                return { ok: false, error: (e && e.message) || String(e) };
            }
        }

        /* 微型 Markdown 渲染(终端产物 md 渲染键用): 标题/加粗/行内代码/列表/换行, 全程转义, 无HTML注入面 */
        function miniMd(src) {
            const escH = s => esc(s);
            return String(src || '').split('\n').map(line => {
                let t = escH(line);
                t = t.replace(/^###\s*(.+)$/, '<b>$1</b>')
                     .replace(/^##\s*(.+)$/, '<b>$1</b>')
                     .replace(/^#\s*(.+)$/, '<b>$1</b>')
                     .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
                     .replace(/`(.+?)`/g, '<code>$1</code>');
                if (/^\s*[-*]\s+/.test(line)) return '<div>· ' + t.replace(/^\s*[-*]\s+/, '') + '</div>';
                if (!line.trim()) return '<div style="height:6px"></div>';
                return '<div>' + t + '</div>';
            }).join('');
        }

        /* ============ CodeChat 工具调用通道（扁平化后所有本机能力共用） ============
           每个工具都是一等公民：ToolImpl.<id> 直接对应 CodeChat /core/api/tool/<id>，
           或浏览器内执行。安全审查循环（terminal/plugin）与 llama 调度租约都在此统一处理。 */
        async function coreToolPost(toolId, params, ss) {
            params = params && typeof params === 'object' ? params : {};
            // 注入当前会话号：terminal 输出与 exec_history 按会话归档到 CodeChat 端 <会话id>/exec/（AI 无需感知）
            if (ss && ss.id && (toolId === 'terminal' || toolId === 'exec_history' || toolId === 'plugin')) {
                params.session_id = ss.id;
            }
            // 任务号：CodeChat 端执行期间可凭它终止进程（停止按钮）。放在顶层 params，不进 params.params。
            const taskId = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
            S.activeToolTask = taskId;
            params._task_id = taskId;
            const url = '/core/api/tool/' + toolId;

            async function corePost(u, p) {
                try {
                    const resp = await fetch(u, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify(p)
                    });
                    if (!resp.ok) {
                        const err = await resp.text();
                        if (resp.status === 401) throw new Error('HTTP 401 · CodeChat access has expired or been revoked; revisit the host page and complete access approval again');
                        throw new Error('HTTP ' + resp.status + ' ' + err);
                    }
                    return await resp.json();
                } catch (e) {
                    /* 网络层失败 = CodeChat 暂时断开：保留状态并等待同源自动重连。 */
                    if (/failed to fetch|network|load failed|connection|timed? ?out|abort/i.test(e.message || '')) {
                        markCoreDown(t('core.noResponse', '服务无响应'));
                        throw new Error(e.message + ' - The CodeChat core service is disconnected. Keep the CodeChat host running and wait for automatic reconnection. Until reconnection, terminal, web fetch, keymouse and screenshot are unavailable; use browser tools where appropriate or ask the user to restore the host service.');
                    }
                    throw e;
                }
            }
            function formatOut(data) {
                if (!data || !data.success) return 'Tool execution failed: ' + ((data && data.error) || 'unknown error');
                // 截图返回 base64 太长，只提示长度
                if (toolId === 'screenshot' && data.output && data.output.image_base64) {
                    return 'Screenshot captured, base64 length ' + data.output.image_base64.length + ' (can be displayed separately)';
                }
                return typeof data.output === 'string' ? data.output : JSON.stringify(data.output, null, 2);
            }
            /* EPIP 视觉插件在执行前显式取 llama 租约。
               ensure 失败必须阻断，release 使用同一 lease，避免并发任务互相停模型。 */
            const _llamaTask = (toolId === 'plugin' && params.action === 'run' && params.id === 'llava_vision') ? 'vision' : null;
            let _llamaLease = '';
            if (_llamaTask) {
                try {
                    const ensured = await coreApi('/api/llama/ensure', { task: _llamaTask });
                    const sched = ensured.output || {};
                    if (!sched.ok) throw new Error(sched.error || 'llama.cpp scheduling failed');
                    _llamaLease = sched.lease || '';
                    if (!_llamaLease) throw new Error('llama.cpp scheduling response omitted the lease; uncontrolled execution was blocked');
                    params.params = params.params && typeof params.params === 'object' ? params.params : {};
                    if (sched.port && !params.params.server) params.params.server = 'http://127.0.0.1:' + sched.port;
                } catch (e) {
                    S.activeToolTask = null;
                    return 'Local llama.cpp scheduling failed: ' + (e && e.message || e);
                }
            }
            try {
                let data = await corePost(url, params);
                // ---- AI 危险指令审查：terminal 与 plugin 共用；插件可能先审主脚本、再审内部 RPC，故循环处理。 ----
                const reviewSeen = new Set();
                while (data && data.success && data.output && data.output.review_required &&
                    (toolId === 'terminal' || toolId === 'plugin')) {
                    const rv = data.output.review || {};
                    if (!rv.id || reviewSeen.has(rv.id) || reviewSeen.size >= 8) {
                        return '[Security block] review id invalid or round mismatch (fail-closed), content not executed';
                    }
                    reviewSeen.add(rv.id);
                    const reviewParams = toolId === 'plugin' ?
                        Object.assign({}, params, data.output.review_context || {}) : params;
                    if (toolId === 'plugin' && (!reviewParams.shell || !reviewParams.code)) {
                        return '[Security block] plugin review context incomplete (fail-closed), script not executed';
                    }
                    const vr = await submitForReview(rv, ss, reviewParams);
                    if (!vr || !vr.ok) {
                        return '[Security block] review channel unavailable or timed out (fail-closed), command not executed: ' +
                            ((vr && vr.error) || 'no response');
                    }
                    if (vr.verdict && vr.verdict.verdict === 'block') {
                        return '[Security review block] ' + (vr.verdict.reason || 'reviewer judged dangerous');
                    }
                    // 放行：携带一次性审查 id 重发，由 CodeChat 端取回服务端裁定；不可由前端伪造。
                    params.__review_id = rv.id;
                    data = await corePost(url, params);
                }
                /* 用户点了停止：丢弃 CodeChat 结果并明确告知，避免把已终止任务的残留输出再喂给 AI */
                if (!S.running && data && data.output && data.output.cancelled) {
                    return '[Stopped] the core-side task was manually terminated by user.';
                }
                return formatOut(data);
            } catch (e) {
                return 'Core service call failed: ' + (e && e.message || e);
            } finally {
                S.activeToolTask = null;   // 工具调用结束（含审查重试），解除停止按钮的跟踪
                if (_llamaTask && _llamaLease) {
                    try {
                        const released = await coreApi('/api/llama/release', { task: _llamaTask, lease: _llamaLease });
                        if (!released.output || released.output.ok === false) throw new Error((released.output && released.output.error) || 'invalid release response');
                    } catch (e) { console.warn('[llama] release failed:', e.message); }
                }
            }
        }

        /* 参数解析帮助：文本协议里本机工具接受"裸 URL"或"单行 JSON"两种写法 */
        function parseJsonArg(arg, fallback) {
            const t = String(arg || '').trim();
            if (!t) return fallback || {};
            try { const v = JSON.parse(t); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : (fallback || {}); }
            catch (e) { return fallback || {}; }
        }

        const ToolImpl = {
            /* 原生图像识别（批量模式：单模型逐个处理、无连续上下文，CodeChat 端复制到 temp 处理）。
               参数格式：image identify|路径1&路径2;路径3...
               可选第二行起写提示词注入（完全替换默认 Identify image content）。 */
            vision: async (arg, ss) => {
                const lines = String(arg || '').split('\n').filter(l => l.trim());
                if (!lines.length) return 'Error: usage: image identify|image paths separated by & or ; (up to 24 images; F:\\Photo\\1.png&2.png is supported)\nWrite a custom prompt on following lines to replace the default prompt completely';
                const images = [];
                for (const seg of lines[0].split(/[;；]/)) {
                    for (const p of seg.split(/[&＆]/)) {
                        const t = p.trim();
                        if (t) images.push(t);
                    }
                }
                if (!images.length) return 'Error: no image path provided';
                if (images.length > 24) return 'Error: at most 24 images per call (received ' + images.length + ')';
                const prompt = lines.length > 1 ? lines.slice(1).join('\n').trim() : '';
                return coreToolPost('vision', { images: images, prompt: prompt }, ss);
            },
            /* ---- 三个最高权限通用终端：直传 CodeChat terminal ---- */
            cmd: (arg, ss) => coreToolPost('terminal', { shell: 'cmd', code: String(arg || '') }, ss),
            powershell: (arg, ss) => coreToolPost('terminal', { shell: 'powershell', code: String(arg || '') }, ss),
            python: (arg, ss) => coreToolPost('terminal', { shell: 'python', code: String(arg || '') }, ss),
            /* ---- 本机能力（受限封装，均为 CodeChat 一等工具） ---- */
            async webfetch(arg, ss) {
                const t = String(arg || '').trim();
                const m = t.match(/https?:\/\/\S+/i);
                let params;
                if (m) {
                    params = { url: m[0] };
                    const extra = parseJsonArg(t.slice(t.indexOf(m[0]) + m[0].length), null);
                    if (extra && extra.max_chars) params.max_chars = extra.max_chars;
                    if (extra && extra.raw) params.raw = true;
                } else {
                    params = parseJsonArg(t, null);
                    if (!params.url) return 'Error: parameter must include a URL, format: web fetch|https://... (or single-line JSON {"url":"https://...","max_chars":6000})';
                }
                if (!params.max_chars) params.max_chars = 6000;
                const out = await coreToolPost('webfetch', params, ss);
                if (typeof out === 'string' && /\{"text"|"truncated"/.test(out.slice(0, 400))) {
                    try {
                        const o = JSON.parse(out);
                        let text = o.text || '(The page contains no text content)';
                        if (o.truncated) text += '\n\n[Content truncated. Re-call with {"url":"...","max_chars":20000} to retrieve more]';
                        return text;
                    } catch (e) { return out; }
                }
                return out;
            },
            textfile: (arg, ss) => {
                const params = parseJsonArg(arg, null);
                if (!params.action || !params.path) return 'Error: format: textfile|{"action":"info|peek|search|fuzzy|read_range","path":"file path",...} (single-line JSON)';
                return coreToolPost('textfile', params, ss);
            },
            keymouse: (arg, ss) => {
                const params = parseJsonArg(arg, null);
                if (!params.action) return 'Error: format: keymouse|{"action":"list|select|locate|click|type|key|hotkey|scroll|drag",...} (single-line JSON)';
                return coreToolPost('keymouse', params, ss);
            },
            screenshot: (arg, ss) => coreToolPost('screenshot', {}, ss),
            sysinfo: (arg, ss) => coreToolPost('sysinfo', {}, ss),
            exec_history: (arg, ss) => coreToolPost('exec_history', parseJsonArg(arg, { action: 'last' }), ss),
            plugin: (arg, ss) => {
                const params = parseJsonArg(arg, null);
                if (!params.action) return 'Error: format: plugins|{"action":"list|refresh|info|run","id":"plugin_id","params":{}} (single-line JSON)';
                return coreToolPost('plugin', params, ss);
            },
            /* 📈 函数图像：解析 f(x)[; g(x)…][; x=a..b][; y=c..d]，采样生成 SVG 卡片 */
            async plot(arg, ss) {
                const segs = String(arg).split(/[\n;；]+/).map(s => s.trim()).filter(Boolean);
                const exprs = [];
                let xr = null,
                    yr = null;
                for (const seg of segs) {
                    const rm = seg.match(/^([xy])\s*=\s*(-?[\d.eE+]+)\s*\.\.\s*(-?[\d.eE+]+)$/i);
                    if (rm) {
                        const a = parseFloat(rm[2]),
                            b = parseFloat(rm[3]);
                        if (!isFinite(a) || !isFinite(b) || a === b) return 'Error: interval ' + seg + ' invalid';
                        if (rm[1].toLowerCase() === 'x') xr = [Math.min(a, b), Math.max(a, b)];
                        else yr = [Math.min(a, b), Math.max(a, b)];
                        continue;
                    }
                    const ex = seg.replace(/^[yf]\s*(\(x\))?\s*=\s*/i, '').trim();
                    if (ex) exprs.push(ex);
                }
                if (!exprs.length) return 'Error: no function expression found, format: function plot|sin(x); x=-10..10';
                if (exprs.length > 4) return 'Error: at most 4 functions per plot';
                for (const ex of exprs) {
                    try { SciCalc.evaluate(ex.replace(/x/gi, '1')); } catch (e) {
                        return 'Error: expression "' + ex + '" cannot be parsed: ' + e.message;
                    }
                }
                if (!xr) xr = [-10, 10];
                const N = 520;
                const series = exprs.map(ex => {
                    const pts = [];
                    for (let i = 0; i <= N; i++) {
                        const x = xr[0] + (xr[1] - xr[0]) * i / N;
                        let y;
                        try { y = SciCalc.evaluate(ex.replace(/x/gi, '(' + x + ')')); } catch (e) { y = NaN; }
                        pts.push([x, typeof y === 'number' && isFinite(y) ? y : NaN]);
                    }
                    return { ex, pts };
                });
                if (!yr) {
                    let lo = Infinity,
                        hi = -Infinity;
                    for (const s of series) for (const p of s.pts) {
                        if (isFinite(p[1])) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; }
                    }
                    if (!isFinite(lo)) { lo = -10; hi = 10; }
                    if (hi - lo < 1e-9) { lo -= 1; hi += 1; }
                    const pad = (hi - lo) * 0.08;
                    yr = [lo - pad, hi + pad];
                }
                const svg = buildPlotSVG(series, xr, yr);
                const meta = 'x∈[' + SciCalc.formatNum(xr[0]) + ', ' + SciCalc.formatNum(xr[1]) + '] · y∈[' + SciCalc
                    .formatNum(yr[0]) + ', ' + SciCalc.formatNum(yr[1]) + ']';
                ss._lastPlot = { svg, exprs, meta };
                return 'Plotted ' + exprs.length + ' function plot(s) (' + meta + '): ' + exprs.join(', ') +
                    '; plot card generated for viewing and SVG download';
            },
            async query(arg) {
                const response = await fetch('/host/tool-query', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ query: String(arg || '').trim() })
                });
                const data = await response.json().catch(() => ({}));
                if (!response.ok || !data.success) return 'Tool execution error: ' + (data.error || ('HTTP ' + response.status));
                return String(data.text || '(No manual result)');
            },
            async time() {
                return new Date().toLocaleString('zh-CN', { hour12: false });
            },
            async inquiry() {
                /* 询问工具：不执行任何操作，返回固定文案（loop 识别 toolId 后结束本轮等 user） */
                return 'Inquiry sent, waiting for user to respond (round ends)';
            },
            async write(arg) {
                const text = arg.trim() || '(empty content)';
                return '📄TEXT_BLOCK_START📄\n' + text + '\n📄TEXT_BLOCK_END📄';
            },
            /* 🧠 记忆暂存：专用暂存区写入/更新/删除/清空。
               与滚动共享暂存 ss.scratch（12000 字滚动窗口）不同，
               ss.memo 长期保存、每轮完整注入主 AI，用于沉淀处理完成的数据。 */
            async memo(arg, ss) {
                if (!ss.memo) ss.memo = [];
                const t = String(arg || '').trim();
                if (!t) {
                    return ss.memo.length ?
                        'Dedicated scratch contains ' + ss.memo.length + ' entries:\n' + ss.memo.map(m => '* ' + m.title + ' (' + m.text
                            .length + ' characters)').join('\n') :
                        'Dedicated scratch is empty. Use memo|title|content to store processed key data.';
                }
                if (t === 'clear') { ss.memo = []; return ' dedicated scratch area cleared'; }
                const dm = t.match(/^(?:删除|delete)\s*[|｜]\s*(.+)$/i);
                if (dm) {
                    const k = dm[1].trim();
                    const i = ss.memo.findIndex(m => m.title === k || m.title.includes(k));
                    if (i < 0) return 'Scratch entry "' + k + '" not found (existing: ' + (ss.memo.map(m => m.title).join(', ') || 'none') + ')';
                    const gone = ss.memo.splice(i, 1)[0];
                    return 'Deleted scratch entry "' + gone.title + '"; remaining entries: ' + ss.memo.length;
                }
                let title = '',
                    text = '';
                const cut = (() => { const a = t.indexOf('|'), b = t.indexOf('｜'); return a < 0 ? b : (b < 0 ? a : Math.min(a, b)); })();
                if (cut >= 0) { title = t.slice(0, cut).trim(); text = t.slice(cut + 1).trim(); } else {
                    const ni = t.indexOf('\n');
                    if (ni >= 0) { title = t.slice(0, ni).trim(); text = t.slice(ni + 1).trim(); }
                }
                if (!title || !text) return 'Error: format: memo|title|content (content may continue on following lines; same title overwrites)';
                if (title.length > 40) title = title.slice(0, 40);
                const exist = ss.memo.find(m => m.title === title);
                if (exist) { exist.text = text; exist.at = Date.now(); } else {
                    ss.memo.push({ title, text, at: Date.now() });
                    while (ss.memo.length > 20) ss.memo.shift();
                }
                return 'Scratch entry ' + (exist ? 'updated' : 'stored') + ': "' + title + '" (' + text.length +
                    ' characters). Total entries: ' + ss.memo.length + '. The full scratch is injected every round and survives context compaction or trimming';
            },
            /* 📋 任务清单：多行批量操作。支持 新增|内容 / 完成|编号或关键词 / 打叉|编号 / 取消打叉|编号 / 取消勾选|编号 / 删除|编号 / 清空。
               打叉(❌)用于标记"确认无法完成/放弃"的项：与打勾一样视为已了结，不再驱动自动推进，防止 AI 被无法完成的任务卡住陷入死循环。 */
            async tasklist(arg, ss) {
                if (!ss.taskList) ss.taskList = [];
                const snapshot = () => ss.taskList.length ?
                    'Current checklist:\n' + ss.taskList.map(x => (x.done ? '[done]' : (x.crossed ? '[crossed]' : '[pending]')) + ' #' + x.id + ' ' +
                        x.text).join('\n') :
                    'Current checklist: (empty)';
                const lines = String(arg || '').split('\n').map(s => s.trim()).filter(Boolean);
                if (!lines.length) return snapshot();
                const findT = key => {
                    key = key.trim();
                    const num = key.match(/^#?(\d+)$/);
                    if (num) return ss.taskList.find(x => x.id === +num[1]);
                    return ss.taskList.find(x => !x.done && !x.crossed && x.text.includes(key)) || ss.taskList.find(x => x
                        .text.includes(key));
                };
                const out = [];
                for (const line of lines) {
                    let m = line.match(/^(新增|添加|add|\+)\s*[|｜:：]\s*(.+)$/i);
                    if (m) {
                        const text = m[2].trim();
                        if (!text) { out.push('Add failed: content is empty'); continue; }
                        const id = ss.taskList.reduce((mx, x) => Math.max(mx, x.id), 0) + 1;
                        ss.taskList.push({ id, text, done: false, at: Date.now() });
                        out.push('Added #' + id + ' ' + text);
                        continue;
                    }
                    m = line.match(/^(完成|勾选|打勾|done|✓|√)\s*[|｜:：]?\s*(.+)$/i);
                    if (m) {
                        for (const k of m[2].split(/[,，、]+/).map(s => s.trim()).filter(Boolean)) {
                            const t = findT(k);
                            if (t) { t.done = true; t.crossed = false; out.push('Completed #' + t.id + ' ' + t.text); } else out.push(
                                'Task not found: "' + k + '"');
                        }
                        continue;
                    }
                    /* 打叉：标记无法完成/放弃 —— 视为已了结，防止清单卡住导致循环空转 */
                    m = line.match(/^(打叉|叉掉|放弃|无法完成|标记失败|跳过|fail|skip|✗|✘|×)\s*[|｜:：]?\s*(.+)$/i);
                    if (m) {
                        for (const k of m[2].split(/[,，、]+/).map(s => s.trim()).filter(Boolean)) {
                            const t = findT(k);
                            if (t) { t.crossed = true; t.done = false; out.push('Crossed #' + t.id + ' ' + t.text + ' (settled; no longer drives auto-advance)'); } else out.push(
                                'Task not found: "' + k + '"');
                        }
                        continue;
                    }
                    m = line.match(/^(取消打叉|恢复|uncross|restore)\s*[|｜:：]?\s*(.+)$/i);
                    if (m) {
                        const t = findT(m[2]);
                        if (t) { t.crossed = false; out.push('Uncrossed #' + t.id + ' ' + t.text); } else out.push(
                            'Task not found: "' + m[2] + '"');
                        continue;
                    }
                    m = line.match(/^(取消勾选|重做|reopen)\s*[|｜:：]?\s*(.+)$/i);
                    if (m) {
                        const t = findT(m[2]);
                        if (t) { t.done = false; out.push('Reopened #' + t.id + ' ' + t.text); } else out.push(
                            'Task not found: "' + m[2] + '"');
                        continue;
                    }
                    m = line.match(/^(删除|移除|delete|remove)\s*[|｜:：]?\s*(.+)$/i);
                    if (m) {
                        const t = findT(m[2]);
                        if (t) { ss.taskList = ss.taskList.filter(x => x !== t); out.push('Deleted #' + t.id + ' ' + t.text); } else
                            out.push('Task not found: "' + m[2] + '"');
                        continue;
                    }
                    if (/^(清空|clear)$/i.test(line)) { ss.taskList = []; out.push('Checklist cleared'); continue; }
                    out.push('Unrecognized operation: "' + line + '". Supported: add|content, done|id, fail|id, uncross|id, reopen|id, delete|id, clear; multiple operations may be placed on separate lines');
                }
                return out.join('\n') + '\n' + snapshot();
            },
            /* 🕘 历史查询：检索当前激活分支的用户/AI 消息（含已被整理/丢弃轮次的原文），
               不含系统工具记录、错误消息或其他重答分支。
               参数：关键词 ｜ 单轮「3」｜ 范围「3..6」｜ 留空/all 看概况 */
            async history(arg, ss) {
                const a = String(arg || '').trim();
                const all = visibleEntries(ss);
                if (!all.length) return '(no conversation records in this session yet)';
                let m = a.match(/^(\d+)\s*(?:\.\.|—|-)\s*(\d+)$/);
                if (m) {
                    const r1 = Math.min(+m[1], +m[2]),
                        r2 = Math.max(+m[1], +m[2]);
                    const sel = all.filter(e => e.round >= r1 && e.round <= r2);
                    return sel.length ? ('[Rounds ' + r1 + '-' + r2 + ' - ' + sel.length + ' entries]\n' + groupTranscript(sel))
                        .slice(-3500) : 'No records in rounds ' + r1 + '-' + r2;
                }
                m = a.match(/^(\d+)$/);
                if (m) {
                    const sel = all.filter(e => e.round === +m[1]);
                    return sel.length ? ('[Round ' + m[1] + ' - ' + sel.length + ' entries]\n' + groupTranscript(sel)).slice(-3500) :
                        'No records in round ' + m[1];
                }
                if (!a || a === '全部' || a.toLowerCase() === 'all') {
                    const rounds = [...new Set(all.map(e => e.round))];
                    return 'Full history: ' + all.length + ' entries, covering rounds ' + rounds[0] + '-' + rounds[rounds.length - 1] +
                        ', including compacted or dropped rounds. Use a keyword or round range for precise retrieval, such as history query|pricing or history query|3..6';
                }
                const hits = all.filter(e => (e.text || '').includes(a) || e.speaker.includes(a));
                if (!hits.length) return 'No records containing "' + a + '"';
                const tail = hits.slice(-12);
                return 'Keyword "' + a + '" matched ' + hits.length + ' entries; showing the most recent ' + tail.length + ':\n' +
                    tail.map(e => '[Round ' + e.round + '] ' + e.speaker + ': ' + (e.text || '').slice(0, 300)).join(
                        '\n\n');
            }
        };

        /* ---------------- 函数图像 SVG 生成 ---------------- */
        function buildPlotSVG(series, xr, yr) {
            const W = 760,
                H = 440,
                ML = 56,
                MR = 16,
                MT = 34,
                MB = 40;
            const iw = W - ML - MR,
                ih = H - MT - MB;
            const colors = ['#0A84FF', '#FF453A', '#30D158', '#BF5AF2'];

            function niceStep(range, target) {
                const raw = range / target;
                const mag = Math.pow(10, Math.floor(Math.log10(raw)));
                const norm = raw / mag;
                return (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
            }
            const xs = niceStep(xr[1] - xr[0], 10),
                ys = niceStep(yr[1] - yr[0], 8);
            const X = v => ML + (v - xr[0]) / (xr[1] - xr[0]) * iw;
            const Y = v => MT + ih - (v - yr[0]) / (yr[1] - yr[0]) * ih;
            const lbl = v => String(parseFloat(v.toPrecision(10)));
            let g = '';
            for (let v = Math.ceil(xr[0] / xs) * xs, k = 0; v <= xr[1] + 1e-12 && k < 60; v += xs, k++) {
                const x = X(v).toFixed(1),
                    isZero = Math.abs(v) < xs / 2;
                g += '<line x1="' + x + '" y1="' + MT + '" x2="' + x + '" y2="' + (MT + ih) + '" stroke="' + (isZero ?
 '#9a9aa0' : '#e3e3e8') + '" stroke-width="' + (isZero ? 1.4 : 1) + '"/>' +
                    '<text x="' + x + '" y="' + (MT + ih + 16) + '" font-size="11" fill="#8e8e93" text-anchor="middle">' +
                    esc(lbl(v)) + '</text>';
            }
            for (let v = Math.ceil(yr[0] / ys) * ys, k = 0; v <= yr[1] + 1e-12 && k < 60; v += ys, k++) {
                const y = Y(v).toFixed(1),
                    isZero = Math.abs(v) < ys / 2;
                g += '<line x1="' + ML + '" y1="' + y + '" x2="' + (ML + iw) + '" y2="' + y + '" stroke="' + (isZero ?
 '#9a9aa0' : '#e3e3e8') + '" stroke-width="' + (isZero ? 1.4 : 1) + '"/>' +
                    '<text x="' + (ML - 6) + '" y="' + (+y + 4) + '" font-size="11" fill="#8e8e93" text-anchor="end">' +
                    esc(lbl(v)) + '</text>';
            }
            g += '<rect x="' + ML + '" y="' + MT + '" width="' + iw + '" height="' + ih + '" fill="none" stroke="#c7c7cc"/>';
            let paths = '';
            series.forEach((s, si) => {
                let d = '';
                const yRange = yr[1] - yr[0];
                for (let i = 0; i < s.pts.length; i++) {
                    const xv = s.pts[i][0],
                        yv = s.pts[i][1];
                    if (!isFinite(yv)) continue;
                    const px = X(xv).toFixed(1),
                        py = Y(yv).toFixed(1);
                    if (!d) d = 'M' + px + ' ' + py;
                    else {
                        const prevY = s.pts[i - 1][1];
                        if (!isFinite(prevY) || Math.abs(yv - prevY) > yRange) d += 'M' + px + ' ' + py; /* 渐近线断笔 */
                        else d += 'L' + px + ' ' + py;
                    }
                }
                if (d) paths += '<path d="' + d + '" fill="none" stroke="' + colors[si % colors.length] +
 '" stroke-width="2" clip-path="url(#plotClip)"/>';
            });
            const defs = '<defs><clipPath id="plotClip"><rect x="' + ML + '" y="' + MT + '" width="' + iw +
 '" height="' + ih + '"/></clipPath></defs>';
            let legend = '';
            series.forEach((s, si) => {
                const ly = MT + 16 + si * 18;
                legend += '<line x1="' + (ML + 10) + '" y1="' + (ly - 4) + '" x2="' + (ML + 30) + '" y2="' + (ly - 4) +
 '" stroke="' + colors[si % colors.length] + '" stroke-width="2.5"/>' +
                    '<text x="' + (ML + 36) + '" y="' + ly + '" font-size="12" fill="#3a3a3c">y = ' + esc(s.ex) +
                    '</text>';
            });
            return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H +
 '" font-family="-apple-system,BlinkMacSystemFont,PingFang SC,Microsoft YaHei,sans-serif">' +
                '<rect width="' + W + '" height="' + H + '" fill="#ffffff"/>' + defs + g + paths + legend + '</svg>';
        }
