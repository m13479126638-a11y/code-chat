        /* ---------------- Agent 任务中枢面板 ---------------- */
        function renderTaskPanel() {
            const ss = SESS();
            const box = $('taskListBox');
            if (!box) return;
            const isAgent = ss.mode === 'agent';
            /* Agent-2 移除任务中枢：整卡隐藏 */
            const cardT = $('cardTask');
            if (cardT) cardT.style.display = ss.mode === 'agent2' ? 'none' : '';
            if ($('selTaskMode').value !== (ss.taskMode || 'auto')) $('selTaskMode').value = ss.taskMode || 'auto';
            $('taskModeHint').style.display = isAgent ? 'none' : '';
            $('selTaskMode').disabled = !isAgent;
            $('inpTaskAdd').disabled = !isAgent;
            $('btnTaskAdd').disabled = !isAgent;

            const tl = ss.taskList || [];
            const done = tl.filter(t => t.done).length;
            const crossed = tl.filter(t => !t.done && t.crossed).length;
            let html = '<div style="font-size:12.5px;color:#3a3a3c;"><img class="ico-line" src="img/task_icon_icon.png" alt="" style="width:15px;height:15px;vertical-align:-2px;margin-right:5px;">' + t('task.panelTitle', '任务流程清单 · 长期记忆（{d} · {c} · 共{n}）').replace('{d}', done).replace('{c}', crossed).replace('{n}', tl.length) + '</div>';
            if (!tl.length) {
                html += '<div class="hint">' + t('task.empty', '（空）主 AI 会在多步骤任务时自动建立；你也可以手动添加。') + (isAgent ?
                    '' : t('task.agentOnly', '（仅 Agent 模式）')) + '</div>';
            } else {
                html += tl.map(t =>
                    '<div class="taskitem' + (t.done ? ' done' : '') + (!t.done && t.crossed ? ' crossed' : '') + '">' +
                    '<input type="checkbox" data-tid="' + t.id + '"' + (t.done ? ' checked' : '') + (isAgent ? '' :
                        ' disabled') + '>' +
                    '<span class="tasktext">' + (!t.done && t.crossed ? ' ' : '') + '#' + t.id + ' ' + esc(t.text) +
                    '</span>' +
                    '<button class="taskx" data-tid="' + t.id + '" title="' + (!t.done && t.crossed ?
 t('task.uncross', '取消打叉：恢复为待办') : t('task.cross', '打叉：标记无法完成/放弃（视为已了结，防止清单卡住空转）')) + '"' + (isAgent ?
                        '' : ' disabled') + '>' + (!t.done && t.crossed ? '↩' : '✗') + '</button>' +
                    '<button class="taskdel" data-tid="' + t.id + '" title="' + t('common.delete', '删除') + '"' + (isAgent ? '' : ' disabled') +
                    '>×</button></div>').join('');
            }
            box.innerHTML = html;
            box.querySelectorAll('input[type=checkbox]').forEach(ck => ck.addEventListener('change', () => {
                const t = (ss.taskList || []).find(x => x.id === +ck.dataset.tid);
                if (t) { t.done = ck.checked; if (t.done) t.crossed = false; save(); renderTaskPanel(); renderStats(); }
            }));
            box.querySelectorAll('.taskx').forEach(btn => btn.addEventListener('click', () => {
                const t = (ss.taskList || []).find(x => x.id === +btn.dataset.tid);
                if (t) {
                    t.crossed = !(t.crossed && !t.done);
                    if (t.crossed) t.done = false;
                    save();
                    renderTaskPanel();
                    renderStats();
                }
            }));
            box.querySelectorAll('.taskdel').forEach(btn => btn.addEventListener('click', () => {
                ss.taskList = (ss.taskList || []).filter(x => x.id !== +btn.dataset.tid);
                save();
                renderTaskPanel();
                renderStats();
            }));

            const memo = ss.memo || [];
            $('memoListBox').innerHTML = memo.length ?
                memo.map(m => '<div class="memoitem"><b>◆ ' + esc(m.title) + '</b><span>' + t('task.chars', '{n} 字').replace('{n}', m.text.length) +
                    '</span></div>').join('') :
                '<div class="hint">' + t('task.memoEmpty', '（空）主 AI 用「记忆暂存」工具把处理完成的数据沉淀到这里，长期保存。') + '</div>';
        }


        /* ================= 全局 Tokens 消耗横条 ================= */
        window._gTok = window._gTok || { hit: 0, miss: 0, out: 0 };
        let _gTokVer = 0, _gTokLastFetch = 0;

        function bumpGlobalTokens(hit, miss, out) {
            hit = Number(hit) || 0; miss = Number(miss) || 0; out = Number(out) || 0;
            if (!hit && !miss && !out) return;
            window._gTok.hit += hit; window._gTok.miss += miss; window._gTok.out += out;
            _gTokVer++;
            renderGlobalTokenBars();
        }

        async function refreshGlobalTokens(force, minGapMs) {
            const now = Date.now();
            if (typeof coreConnected !== 'undefined' && !coreConnected) return;
            if (typeof coreApi !== 'function') return;
            const gap = minGapMs != null ? minGapMs : 10000;
            if (!force && now - _gTokLastFetch < gap) return;
            _gTokLastFetch = now;
            const v0 = _gTokVer;
            try {
                const d = await coreApi('/api/config/token-usage', {}, 'GET');
                if (v0 !== _gTokVer) return;   // 拉取期间已有新消耗入账，跳过旧快照防回退
                if (!force && typeof _hasPendingUsage === 'function' && _hasPendingUsage()) return; // 尚有未落库增量，不回退横条
                let t = d && d.total;
                if (!t && d && d.usage) {
                    t = { hit: 0, miss: 0, out: 0 };
                    Object.values(d.usage).forEach(it => {
                        if (!it || typeof it !== 'object') return;
                        const inp = Number(it.input) || 0, h = Number(it.hit) || 0;
                        t.hit += h;
                        t.miss += (it.miss != null ? Number(it.miss) : Math.max(0, inp - h)) || 0;
                        t.out += Number(it.output) || 0;
                    });
                }
                if (t) {
                    window._gTok = { hit: Number(t.hit) || 0, miss: Number(t.miss) || 0, out: Number(t.output != null ? t.output : t.out) || 0 };
                    renderGlobalTokenBars();
                }
            } catch (e) { /* 离线时保留当前已知数值 */ }
        }

        function renderGlobalTokenBars() {
            const hosts = [$('sysTokenBar'), $('mwSysTokenBar')].filter(Boolean);
            if (!hosts.length) return;
            const isEn = typeof S !== 'undefined' && S.account && S.account.language === 'en';
            const sep = isEn ? ': ' : '：';
            const wrap = v => isEn ? (' (' + v + ')') : ('（' + v + '）');
            const g = window._gTok || { hit: 0, miss: 0, out: 0 };
            const hit = Math.max(0, g.hit || 0), miss = Math.max(0, g.miss || 0), out = Math.max(0, g.out || 0);
            const total = hit + miss + out;
            const fmt = n => Number(n || 0).toLocaleString('en-US');
            const pct = v => (total > 0 ? (v / total * 100).toFixed(3) : '0.000') + '%';
            const ph = total > 0 ? (hit / total * 100) : 0;
            const pm = total > 0 ? (miss / total * 100) : 0;
            const po = total > 0 ? Math.max(0, 100 - ph - pm) : 0;
            const rows = [
                { c: '#31D176', label: t('tokbar.hit', '输入缓存命中'), v: hit },
                { c: '#ABD8B4', label: t('tokbar.miss', '输入未命中'), v: miss },
                { c: '#0490E4', label: t('tokbar.out', '输出'), v: out }
            ];
            const html =
                '<div class="tokbar-box">' +
                    '<div class="tokbar-head"><span>' + esc(t('tokbar.title', '全局 Tokens 消耗')) + '</span><span>' + esc(t('tokbar.total', '总消耗')) + sep + fmt(total) + ' tokens</span></div>' +
                    '<div class="tokbar-track">' +
                        '<div class="tokbar-seg" style="width:' + ph.toFixed(3) + '%;background:#31D176"></div>' +
                        '<div class="tokbar-seg" style="width:' + pm.toFixed(3) + '%;background:#ABD8B4"></div>' +
                        '<div class="tokbar-seg" style="width:' + po.toFixed(3) + '%;background:#0490E4"></div>' +
                    '</div>' +
                    '<div class="tokbar-legend">' +
                        rows.map(r => '<div class="tokbar-item"><span class="tok-dot" style="background:' + r.c + '"></span><span>' + esc(r.label) + sep + fmt(r.v) + ' tokens' + wrap(pct(r.v)) + '</span></div>').join('') +
                        '<div class="tokbar-total">' + esc(t('tokbar.total', '总消耗')) + sep + fmt(total) + ' tokens</div>' +
                    '</div>' +
                '</div>';
            hosts.forEach(h => { if (h.innerHTML !== html) h.innerHTML = html; });
            refreshGlobalTokens(false);
        }

        /* ---------- 随鼠标移动检测刷新 Token 统计 ----------
           鼠标移动时立即刷新显示并把未落库的消耗推到后端，随后拉取最新全局总账；
           仅做节流（显示 80ms、上报 250ms、拉总账 1.2s），数值未变不重写 DOM。 */
        if (!window._tokMouseRefreshBound) {
            window._tokMouseRefreshBound = true;
            let _tmRenderTs = 0, _tmSyncTs = 0;
            document.addEventListener('mousemove', () => {
                const now = Date.now();
                if (now - _tmRenderTs >= 120) {
                    _tmRenderTs = now;
                    try { renderStats(); } catch (e) {}
                    try { renderGlobalTokenBars(); } catch (e) {}
                }
                if (now - _tmSyncTs >= 250) {
                    _tmSyncTs = now;
                    const pend = typeof _hasPendingUsage === 'function' && _hasPendingUsage();
                    if (pend && typeof _flushUsageNow === 'function') {
                        _flushUsageNow().then(() => { try { refreshGlobalTokens(false, 800); } catch (e) {} });
                    } else {
                        try { refreshGlobalTokens(false, 2000); } catch (e) {}
                    }
                }
            }, { passive: true });
        }

        function renderAll() {
            renderGlobalTokenBars();
            syncBodyMode();   // v5.0 会话模式与 body class 同步（防 Agent-2 样式泄漏）
            renderChat();
            renderHeader();
            renderStats();
            renderMembers();
            renderSessions();
            renderBtns();
            renderSessToolsSidebar(false);
            renderOrchestration();
            renderTaskPanel();
            renderPlugins();
            /* 后端快照按需装载；未加载的占位绝不允许进入保存队列。 */
            const _rs = SESS();
            if (_rs && backendStateReady && (_rs._backendOnly || _rs._loaded === false)) {
                loadBackendSession(_rs, false);
            }
        }

        /* 会话模式与 body class 同步：Agent-2 专用样式/排版仅在该模式会话下生效 */
        function syncBodyMode() {
            const _ss = SESS();
            document.body.classList.toggle('agent2mode', !!(_ss && _ss.mode === 'agent2'));
        }

        /* ---------------- 视觉效果 ---------------- */
        const canvas = $('starCanvas');
        const c2 = canvas.getContext('2d');
        let stars = [],
            shoot = null,
            rafId = null;
        const M = { x: 0, y: 0, tx: 0, ty: 0 };
        const dot = $('cursorDot'),
            ring = $('cursorRing');
        const cur = { x: -100, y: -100, s: 1 };
        let rawX = -100,
            rawY = -100;
        /* 光标失焦自愈：自定义光标位置只能靠 mousemove 同步。
           失焦(弹文件框/Alt+Tab)期间系统光标接管；重新聚焦后保持系统光标，
           直到下一次 mousemove 把光标点拉回真实位置，避免"隐身/错位" */
        let cursorSyncPending = false;

        function sizeCanvas() {
            const w = canvas.parentElement.clientWidth,
                h = canvas.parentElement.clientHeight;
            if (!w || !h) return;
            const dpr = window.devicePixelRatio || 1;
            canvas.width = w * dpr;
            canvas.height = h * dpr;
            c2.setTransform(dpr, 0, 0, dpr, 0, 0);
            stars = [];
            const n = Math.max(60, Math.round(w * h / 9000));
            for (let i = 0; i < n; i++) {
                stars.push({
                    x: Math.random() * w,
                    y: Math.random() * h,
                    r: Math.random() * 1.3 + 0.3,
                    d: Math.random() * 0.7 + 0.3,
                    p: Math.random() * Math.PI * 2,
                    s: Math.random() * 1.5 + 0.5
                });
            }
        }

        function tick(t) {
            if (document.hidden) { rafId = null; return; }
            M.x += (M.tx - M.x) * 0.06;
            M.y += (M.ty - M.y) * 0.06;
            const root = document.documentElement.style;
            root.setProperty('--mx', M.x.toFixed(4));
            root.setProperty('--my', M.y.toFixed(4));
            if (S.ui.cursor.on) {
                dot.style.transform = 'translate3d(' + rawX + 'px,' + rawY + 'px,0) translate(-50%,-50%)';
                const ease = Math.max(0.02, 1 - S.ui.cursor.inertia);
                cur.x += (rawX - cur.x) * ease;
                cur.y += (rawY - cur.y) * ease;
                ring.style.transform = 'translate3d(' + cur.x + 'px,' + cur.y + 'px,0) translate(-50%,-50%) scale(' + cur
                    .s + ')';
            }
            if (S.ui.stars) {
                const w = canvas.clientWidth,
                    h = canvas.clientHeight;
                c2.clearRect(0, 0, w, h);
                for (const s of stars) {
                    const a = 0.3 + 0.7 * Math.abs(Math.sin(t / 1000 * s.s + s.p));
                    c2.globalAlpha = a * s.d;
                    c2.beginPath();
                    c2.arc(s.x + M.x * 26 * s.d, s.y + M.y * 18 * s.d, s.r, 0, 7);
                    c2.fillStyle = '#ffffff';
                    c2.fill();
                }
                c2.globalAlpha = 1;
                if (!shoot && Math.random() < 0.004) {
                    shoot = {
                        x: Math.random() * w * 0.7,
                        y: Math.random() * h * 0.3,
                        vx: 6 + Math.random() * 4,
                        vy: 2.5 + Math.random() * 2,
                        life: 1
                    };
                }
                if (shoot) {
                    shoot.x += shoot.vx;
                    shoot.y += shoot.vy;
                    shoot.life -= 0.02;
                    const g = c2.createLinearGradient(shoot.x, shoot.y, shoot.x - shoot.vx * 8, shoot.y - shoot.vy * 8);
                    g.addColorStop(0, 'rgba(255,255,255,' + Math.max(0, shoot.life) + ')');
                    g.addColorStop(1, 'rgba(255,255,255,0)');
                    c2.strokeStyle = g;
                    c2.lineWidth = 1.5;
                    c2.beginPath();
                    c2.moveTo(shoot.x, shoot.y);
                    c2.lineTo(shoot.x - shoot.vx * 8, shoot.y - shoot.vy * 8);
                    c2.stroke();
                    if (shoot.life <= 0 || shoot.x > w + 120) shoot = null;
                }
            }
            rafId = requestAnimationFrame(tick);
        }

        function ensureLoop() {
            const need = !document.hidden && (S.ui.stars || (S.ui.mouse && !S.ui.glass) || S.ui.cursor.on);
            if (need && rafId === null) rafId = requestAnimationFrame(tick);
            else if (!need && rafId !== null) {
                cancelAnimationFrame(rafId);
                rafId = null;
                document.documentElement.style.setProperty('--mx', 0);
                document.documentElement.style.setProperty('--my', 0);
            }
        }

        function applyCursorStyle() {
            const c = S.ui.cursor;
            ring.style.width = ring.style.height = c.size + 'px';
            ring.style.border = c.thk + 'px solid ' + c.color;
            ring.style.opacity = c.op;
            dot.style.width = dot.style.height = c.dot + 'px';
            dot.style.background = c.color;
            dot.style.opacity = c.op;
        }

        /* 鼠标皮肤默认色随主题：浅色 #000000，深色 #FFFFFF；用户手动取色后保留自定义色 */
        function syncCursorDefaultColor() {
            if (!S || !S.ui || !S.ui.cursor) return;
            if (!S.ui.cursor.colorCustom) {
                S.ui.cursor.color = document.body.classList.contains('dark') ? '#FFFFFF' : '#000000';
            }
            const inp = $('inpCurColor');
            if (inp) inp.value = S.ui.cursor.color;
            applyCursorStyle();
        }

        function toggleTheme() {
            S.ui.theme = S.ui.theme === 'dark' ? 'light' : 'dark';
            save();
            applyUI();
        }

        /* ================= 思考设置（灯泡按钮六档菜单） ================= */
        const THINK_EFFORT_DEFS = [
            { id: 'default', zh: '默认', en: 'Default' },
            { id: 'off', zh: '关闭', en: 'Off' },
            { id: 'low', zh: '低', en: 'Low' },
            { id: 'medium', zh: '中', en: 'Medium' },
            { id: 'high', zh: '高', en: 'High' },
            { id: 'max', zh: '最高', en: 'Max' }
        ];

        function renderThinkEffortMenu() {
            const cur = (S.settings && S.settings.reasoningEffort) || 'default';
            const item = THINK_EFFORT_DEFS.find(d => d.id === cur) || THINK_EFFORT_DEFS[0];
            const lbl = $('thinkEffortLabel');
            if (lbl) lbl.textContent = t('thinkEffort.' + item.id, item.zh);
            const btn = $('btnThinkEffort');
            if (btn) btn.classList.toggle('active', item.id !== 'default');
            const menu = $('thinkEffortMenu');
            if (menu) {
                menu.innerHTML = THINK_EFFORT_DEFS.map(d =>
                    '<button type="button" class="think-effort-item' + (d.id === item.id ? ' on' : '') + '" role="menuitemradio" aria-checked="' + (d.id === item.id) + '" data-effort="' + d.id + '">' +
                    '<span class="te-check">✓</span><span>' + esc(t('thinkEffort.' + d.id, d.zh)) + '</span></button>'
                ).join('');
            }
        }

        function toggleThinkEffortMenu(open) {
            const menu = $('thinkEffortMenu'), btn = $('btnThinkEffort');
            if (!menu || !btn) return;
            const willOpen = open != null ? !!open : menu.classList.contains('hidden');
            if (willOpen) renderThinkEffortMenu();
            menu.classList.toggle('hidden', !willOpen);
            btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        }

        function applyUI() {
            const dark = S.ui.theme === 'dark';
            document.body.classList.toggle('dark', dark);
            if (typeof syncCursorDefaultColor === 'function') syncCursorDefaultColor();
            document.documentElement.dataset.theme = dark ? 'dark' : 'light';
            $('chkDark').checked = dark;
            $('btnTheme').textContent = dark ? '◑' : '◐';
            $('btnTheme').title = dark ? t('cover.toLight', '切换到浅色主题') : t('cover.toDark', '切换到深色主题');
            updateCoverThemeButton();
            try { renderThinkEffortMenu(); } catch (e) {}
            const mouseFxOn = S.ui.mouse && !S.ui.glass;
            document.body.classList.toggle('glass', S.ui.glass);
            document.body.classList.toggle('starmode', S.ui.stars);
            syncBodyMode();
            document.body.classList.toggle('mousefx', mouseFxOn);
            document.body.classList.toggle('cursoron', S.ui.cursor.on);   // 鼠标皮肤恢复可用
            document.documentElement.style.setProperty('--bgOpacity', S.ui.bgOpacity / 100);
            $('chkGlass').checked = S.ui.glass;
            $('chkStars').checked = S.ui.stars;
            $('chkMouse').checked = mouseFxOn;
            $('chkMouse').disabled = S.ui.glass;
            const msr = $('mouseSwrow');
            if (msr) msr.classList.toggle('locked', S.ui.glass);
            const mlh = $('mouseLockHint');
            if (mlh) mlh.style.display = S.ui.glass ? '' : 'none';
            $('rngOpacity').value = S.ui.bgOpacity;
            $('opacityVal').textContent = S.ui.bgOpacity + '%';
            $('chkCursor').checked = S.ui.cursor.on;
            $('rngCurSize').value = S.ui.cursor.size;
            $('curSizeVal').textContent = S.ui.cursor.size + 'px';
            $('rngCurThk').value = S.ui.cursor.thk;
            $('curThkVal').textContent = S.ui.cursor.thk + 'px';
            $('rngCurInertia').value = Math.round(S.ui.cursor.inertia * 100);
            $('curInertiaVal').textContent = Math.round(S.ui.cursor.inertia * 100) + '%';
            $('rngCurDot').value = S.ui.cursor.dot;
            $('curDotVal').textContent = S.ui.cursor.dot + 'px';
            $('rngCurOp').value = Math.round(S.ui.cursor.op * 100);
            $('curOpVal').textContent = Math.round(S.ui.cursor.op * 100) + '%';
            syncCursorDefaultColor();
            if ($('selCoverEffect')) $('selCoverEffect').value = ['off', 'stream', 'universe'].includes(S.ui.coverEffect) ? S.ui.coverEffect : 'stream';
            if (typeof applyCoverEffect === 'function') applyCoverEffect();
            if (S.ui.stars) sizeCanvas();
            ensureLoop();
        }
        window.addEventListener('mousemove', e => {
            M.tx = (e.clientX / window.innerWidth - 0.5) * 2;
            M.ty = (e.clientY / window.innerHeight - 0.5) * 2;
            rawX = e.clientX;
            rawY = e.clientY;
            if (cursorSyncPending && S.ui.cursor.on) {   // 位置已同步，恢复自定义光标
                cursorSyncPending = false;
                document.body.classList.add('cursoron');
                cur.x = rawX;
                cur.y = rawY;   // 环直接跳到位，不做惯性飘移
            }
        });
        window.addEventListener('blur', () => {          // 失焦：系统光标接管，防错位残留
            if (!S.ui.cursor.on) return;
            document.body.classList.remove('cursoron');
            dot.style.opacity = '0';
            ring.style.opacity = '0';
        });
        window.addEventListener('focus', () => {         // 聚焦：位置未同步，继续用系统光标等 mousemove
            if (!S.ui.cursor.on) return;
            cursorSyncPending = true;
            setTimeout(() => {   // 兜底：若鼠标未动，1.2 秒后仍恢复（位置可能略有偏差但不再隐身）
                if (cursorSyncPending) {
                    cursorSyncPending = false;
                    document.body.classList.add('cursoron');
                    dot.style.opacity = S.ui.cursor.op;
                    ring.style.opacity = S.ui.cursor.op;
                }
            }, 1200);
        });
        document.addEventListener('mouseover', e => {
            if (!S.ui.cursor.on) return;
            cur.s = e.target.closest('button,a,input,select,textarea,.card h3,.sess') ? 1.3 : 1;
        });
        window.addEventListener('resize', () => { if (S.ui.stars) sizeCanvas(); });

        function updateCoverThemeButton() {
            const btn = $('btnCoverTheme');
            if (!btn) return;
            const dark = S.ui.theme === 'dark';
            btn.textContent = dark ? t('cover.light', '◑ 浅色') : t('cover.dark', '◐ 深色');
        }

        /* ---------------- 新建会话向导 ---------------- */
        let wizMode = 'group';
        let wizWorkers = 2;
        let wizMembers2 = 1;   // Agent-2 可选 AI 成员数

        function wizMemberRow(m, kind) {
            const prov = m.provider || 'bailian';
            return '<div class="wpick' + (m.enabled ? ' on' : '') + '" data-kind="' + kind + '" data-id="' + m.id + '">' +
                '<div class="whead"><label class="ioswitch"><input type="checkbox" class="wck"' + (m.enabled ?
                    ' checked' : '') + '><span class="tr"></span></label>' +
                '<span class="wn">' + esc(m.label) + '</span>' +
                (kind === 'lead' ?
                    '<span style="font-size:10px;background:var(--tint);color:#fff;border-radius:6px;padding:1px 6px;">' + t('members.roleLead', '主对话') + '</span>' :
                    '') +
                (kind === 'worker' ?
                    '<span style="font-size:10px;background:#FF9F0A;color:#fff;border-radius:6px;padding:1px 6px;">' + t('members.roleWorker', '工作') + '</span>' :
                    '') +
                '</div>' +
                '<div class="wbody" style="' + (m.enabled ? '' : 'display:none;') + '">' +
                '<div class="row2"><label>' + t('wiz.name', '名称') + '<input type="text" class="wname" value="' + esc(m.label) + '"></label>' +
                '<label>' + t('wiz.persona', '人设 / 职责') + '<input type="text" class="wpersona" value="' + esc(m.persona) + '" placeholder="' + t('wiz.optional', '可选') + '"></label></div>' +
                '<div class="row2"><label>' + t('wiz.provider', '服务商') + '<select class="wprov">' +
                '<option value="bailian"' + (prov === 'bailian' ? ' selected' : '') + '>' + t('api.bailian', '阿里云百炼') + '</option>' +
                '<option value="deepseek"' + (prov === 'deepseek' ? ' selected' : '') + '>DeepSeek</option>' +
                '<option value="llama"' + (prov === 'llama' ? ' selected' : '') + '>' + t('api.llamaLocal', 'llama.cpp（本地）') + '</option>' +
                '</select></label>' +
                '<label>' + t('wiz.model', '模型') + '<input type="text" class="wmodel" value="' + esc(m.model) + '"></label></div>' +
                '<div class="llnote" style="font-size:12px;color:#8a919c;min-height:16px"></div>' +
                '</div></div>';
        }

        let wizBuiltinChecked = new Set();
        let wizMcpChecked = new Set();

        function renderWizTools2() {
            const root = $('wizTools2');
            if (!root) return;
            if (!wizBuiltinChecked) wizBuiltinChecked = new Set(AGENT2_TOOL_DEFS.filter(t => toolEnabled(t.id) && AGENT2_DEFAULT_EXCLUDED.indexOf(t.id) < 0).map(t => t.id));
            if (!wizMcpChecked) wizMcpChecked = new Set();
            const defs = (typeof mcpToolDefs === 'function') ? mcpToolDefs() : [];
            const valid = new Set(defs.map(d => d.id));
            for (const id of Array.from(wizMcpChecked)) if (!valid.has(id)) wizMcpChecked.delete(id);
            const bHead = t('mcp.wizBuiltin', '内置工具');
            const mHead = t('mcp.wizMcpHead', 'MCP 外部工具（默认不选 · 需额外勾选）');
            let html = '<div class="hint" style="margin-bottom:4px;">' + esc(t('mcp.wizIntro', '勾选的工具才会注入本会话提示词')) + '</div>' +
                '<div class="wsec" style="margin-top:8px;">' + esc(bHead) + '（' + wizBuiltinChecked.size + ' / ' + AGENT2_TOOL_DEFS.length + '）</div>' +
                '<div class="toolgrid">' + AGENT2_TOOL_DEFS.map(tool =>
                    '<label title="' + esc(t('tools.desc.' + tool.id, tool.desc)) + '"><input type="checkbox" data-wiztool="' + esc(tool.id) + '"' + (wizBuiltinChecked.has(tool.id) ? ' checked' : '') +
                    '><span><b>' + esc(t('tools.name.' + tool.id, tool.name)) + '</b><span>' + esc(t('tools.desc.' + tool.id, tool.desc)) + '</span></span></label>'
                ).join('') + '</div>' +
                '<div class="wsec" style="margin-top:10px;">' + esc(mHead) + ' · ' + wizMcpChecked.size + '</div>';
            if (!defs.length) {
                html += '<div class="hint" style="margin-bottom:4px;">' + esc(t('mcp.wizMcpEmpty', '暂无已连接的 MCP 工具')) + '</div>';
            } else {
                html += '<div class="toolgrid">' + defs.map(tool =>
                    '<label><input type="checkbox" data-wizmcp="' + esc(tool.id) + '"' + (wizMcpChecked.has(tool.id) ? ' checked' : '') +
                    '><span><b>' + esc(tool.mcpServer + ' · ' + tool.mcpTool) + '</b><span>' + esc(tool.desc) + '</span></span></label>'
                ).join('') + '</div>';
            }
            root.innerHTML = html;
        }

        function openWiz() {
            const ss = SESS();
            $('wizName').value = '';
            $('wizGoal').value = '';
            $('wizGoal2').value = '';
            $('wizErr').textContent = '';
            wizMode = 'group';
            wizWorkers = 2;
            wizMembers2 = 1;
            setWizMode('group');
            $('wizGroupList').innerHTML = [
                Object.assign(mkMember('AI1', 'chat', DEFAULT_PERSONAS[0]), { color: COLORS[0] }),
                Object.assign(mkMember('AI2', 'chat', DEFAULT_PERSONAS[1]), { color: COLORS[1] })
            ].map(m => wizMemberRow(m, 'chat')).join('');
            const lead = Object.assign(mkMember('Lead AI', 'lead',
                'Skilled at breaking down tasks and coordinating a team'), { color: '#0A84FF' });
            $('wizLead').innerHTML = wizMemberRow(Object.assign({}, lead, { enabled: true }), 'lead');
            renderWizWorkers();
            $('wizTools').innerHTML = '<div class="hint">' + t('wiz.toolsHint', '工具不再随会话单独配置：AI 可用工具由 更多设置 → AI工具 统一管理（默认全部启用），调整对全部 Agent 生效。') + '</div>';
            /* Agent-2 预填：主 AI + 可选成员 + 工具（已移除任务清单/记忆暂存） */
            const lead2 = Object.assign(mkMember('Lead AI', 'lead', 'Friendly and patient, with clear explanations of complex problems'), { color: '#5E5CE6' });
            $('wizLead2').innerHTML = wizMemberRow(Object.assign({}, lead2, { enabled: true }), 'lead');
            renderWizMembers2();
            wizBuiltinChecked = new Set(AGENT2_TOOL_DEFS.filter(t => toolEnabled(t.id) && AGENT2_DEFAULT_EXCLUDED.indexOf(t.id) < 0).map(t => t.id));
            wizMcpChecked = new Set();
            renderWizTools2();
            if (typeof refreshMcpTools === 'function') {
                refreshMcpTools(false).then(() => { if ($('wizMask') && $('wizMask').classList.contains('show') && wizMode === 'agent2') renderWizTools2(); }).catch(() => {});
            }
            $('wizMask').classList.add('show');
            wireWizRows($('wiz'));
        }

        function renderWizWorkers() {
            const ss = SESS();
            let html = '';
            for (let i = 0; i < wizWorkers; i++) {
                const tpl = Object.assign(mkMember('Worker AI' + (i + 1), 'worker', ['Research and source organization',
                    'Data analysis and calculation', 'Writing and drafting', 'Proofreading and review'
                ][i] || ''), { color: COLORS[(i + 1) % COLORS.length] });
                html += wizMemberRow(Object.assign({}, tpl, { enabled: true }), 'worker');
            }
            $('wizWorkers').innerHTML = html;
            $('btnWizAddWorker').style.opacity = wizWorkers >= 4 ? .4 : 1;
        }

        function renderWizMembers2() {
            const ss = SESS();
            let html = '';
            for (let i = 0; i < wizMembers2; i++) {
                const tpl = Object.assign(mkMember('AI Member' + (i + 1), 'chat', ['Research and verification',
                    'Data analysis and calculation', 'Writing and editing', 'Critical review'
                ][i] || ''), { color: COLORS[(i + 2) % COLORS.length] });
                html += wizMemberRow(Object.assign({}, tpl, { enabled: true }), 'member2');
            }
            $('wizMembers2').innerHTML = html;
            $('btnWizAddMember2').style.opacity = wizMembers2 >= 4 ? .4 : 1;
        }

        function wireWizRows(root) {
            root.querySelectorAll('.wpick').forEach(pk => {
                const ck = pk.querySelector('.wck');
                ck.addEventListener('change', () => {
                    pk.classList.toggle('on', ck.checked);
                    pk.querySelector('.wbody').style.display = ck.checked ? '' : 'none';
                });
                const prov = pk.querySelector('.wprov');
                if (prov) prov.addEventListener('change', () => {
                    pk.querySelector('.wmodel').value = PROV_DEFAULT_MODEL[prov.value];
                    if (prov.value === 'llama') {
                        detectLlamaModel(pk.querySelector('.wmodel'), pk.querySelector('.llnote'));
                    }
                });
            });
        }

        function setWizMode(m) {
            wizMode = m;
            $('segGroup').classList.toggle('on', m === 'group');
            $('segAgent').classList.toggle('on', m === 'agent');
            $('segAgent2').classList.toggle('on', m === 'agent2');
            $('wizGroup').style.display = m === 'group' ? '' : 'none';
            $('wizAgent').style.display = m === 'agent' ? '' : 'none';
            $('wizAgent2').style.display = m === 'agent2' ? '' : 'none';
            if (m === 'agent2') renderWizTools2();
        }

        function collectWizMembers(rootSel, role) {
            const out = [];
            document.querySelectorAll(rootSel + ' .wpick').forEach(pk => {
                if (!pk.querySelector('.wck').checked) return;
                out.push({
                    id: 'm' + Date.now() + Math.random().toString(36).slice(2, 6),
                    label: pk.querySelector('.wname').value.trim() || 'AI',
                    role,
                    provider: pk.querySelector('.wprov').value,
                    model: pk.querySelector('.wmodel').value.trim() || 'qwen3.8-plus',
                    thinking: 'auto',
                    persona: pk.querySelector('.wpersona').value.trim(),
                    color: COLORS[out.length % COLORS.length],
                    enabled: true
                });
            });
            return out;
        }

        function createFromWiz() {
            const name = $('wizName').value.trim();
            $('wizErr').textContent = '';
            let members, task = '',
                tools = null;
            if (wizMode === 'group') {
                members = [];   /* 纯用户群聊，允许零 AI 成员创建 */
            } else if (wizMode === 'agent2') {
                const leads = collectWizMembers('#wizLead2', 'lead');
                if (!leads.length) { $('wizErr').textContent = t('wiz.needLead2', 'Agent-2 模式：主 AI 必选，请勾选'); return; }
                const mems = collectWizMembers('#wizMembers2', 'chat');
                members = leads.concat(mems.slice(0, 4));
                task = $('wizGoal2').value.trim();
            } else {
                const leads = collectWizMembers('#wizLead', 'lead');
                const workers = collectWizMembers('#wizWorkers', 'worker');
                if (!leads.length) { $('wizErr').textContent = t('wiz.needLead', 'Agent 模式：主对话 AI 必选，请勾选'); return; }
                members = leads.concat(workers.slice(0, 4));
                task = $('wizGoal').value.trim();
            }
            const ss = mkSession(name || (wizMode === 'group' ? 'New Group Chat' : (wizMode === 'agent2' ?
                    'Agent-2 Session' : 'Agent Task Group')), wizMode, members,
                { task, tools: wizMode === 'agent2' ? Array.from(wizBuiltinChecked) : null, mcpTools: wizMode === 'agent2' ? Array.from(wizMcpChecked) : [] });
            S.sessions.push(ss);
            S.cur = ss.id;
            $('wizMask').classList.remove('show');
            if ((ss.mode === 'agent' || ss.mode === 'agent2') && task) logPush(ss, { speaker: 'user', text: task, round: 1 });
            if (ss.mode === 'agent2') {
                if (!coreConnected) sysMsg(ss,
                    t('wiz.a2Offline', ' Agent-2 模式需要内部 CodeChat 在线才能对话：请保持 CodeChat 宿主运行并等待自动重连（连接后，聊天记录会实时同步到本机 codechat 目录）'));
            }
            forceStickBottom = true;
            chatStick = true;
            save();
            renderAll();
        }

        /* ---------------- 侧边栏「本会话工具」（Agent-2 提示词注入配置） ---------------- */
        let _sessToolsSig = '';

        function renderSessToolsSidebar(force) {
            const box = $('sessToolsBox'), list = $('sessToolsList');
            if (!box || !list) return;
            const ss = SESS();
            if (!ss || ss.mode !== 'agent2') { box.style.display = 'none'; _sessToolsSig = ''; return; }
            box.style.display = '';
            const mcpDefs = (typeof mcpToolDefs === 'function') ? mcpToolDefs() : [];
            const builtinOn = Array.isArray(ss.tools) ? ss.tools : null;
            const mcpOn = new Set(Array.isArray(ss.mcpTools) ? ss.mcpTools : []);
            const langNow = (S.account && S.account.language) || 'zh';
            const sig = [langNow, ss.id, mcpDefs.map(d => d.id).join(','), builtinOn === null ? '*' : builtinOn.join(','), Array.from(mcpOn).join(',')].join('|');
            if (!force && sig === _sessToolsSig) return;
            _sessToolsSig = sig;
            const bRow = (t2) => {
                const on = (typeof sessionToolAllowed === 'function' ? sessionToolAllowed(ss, t2.id) : (builtinOn === null || builtinOn.indexOf(t2.id) >= 0));
                return '<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;padding:2px 4px;border-radius:6px;" title="' + esc(t('tools.desc.' + t2.id, t2.desc)) + '">' +
                    '<input type="checkbox" data-stool="' + esc(t2.id) + '"' + (on ? ' checked' : '') + ' style="margin:0;flex:none;">' +
                    '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(t('tools.name.' + t2.id, t2.name)) + '</span></label>';
            };
            let html = '<div style="font-size:11px;color:var(--text-3);margin:2px 0;">' + esc(t('mcp.builtinLabel', '内置工具')) + '</div>' + AGENT2_TOOL_DEFS.map(bRow).join('');
            html += '<div style="font-size:11px;color:var(--text-3);margin:6px 0 2px;">' + esc(t('mcp.mcpLabel', 'MCP 外部工具')) + '</div>';
            if (!mcpDefs.length) html += '<div class="hint" style="font-size:11px;">' + esc(t('mcp.noMcp', '未连接 MCP 服务器')) + '</div>';
            else html += mcpDefs.map(d =>
                '<label style="display:flex;align-items:center;gap:6px;font-size:12px;cursor:pointer;padding:2px 4px;border-radius:6px;" title="' + esc(d.desc) + '">' +
                '<input type="checkbox" data-stool="' + esc(d.id) + '"' + (mcpOn.has(d.id) ? ' checked' : '') + ' style="margin:0;flex:none;">' +
                '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(d.mcpServer + ' · ' + d.mcpTool) + '</span></label>'
            ).join('');
            list.innerHTML = html;
        }

        /* ---------------- 控件绑定 ---------------- */
        function bindSettings() {
            /* 服务商 */
            $('inpKeyBailian').value = S.providers.bailian.key;
            $('inpBaseBailian').value = S.providers.bailian.base;
            $('inpKeyDeepseek').value = S.providers.deepseek.key;
            $('inpBaseDeepseek').value = S.providers.deepseek.base;
            $('chkDeepseekNativeTools').checked = S.settings.deepseekNativeTools === true;
            /* llama.cpp 本地接入（密钥可选）；旧会话数据可能无 llama，用默认兜底 */
            if (!S.providers.llama) S.providers.llama = freshState().providers.llama;
            $('inpKeyLlama').value = S.providers.llama.key;
            $('inpBaseLlama').value = S.providers.llama.base;
            $('inpKeyBailian').addEventListener('change', e => {
                S.providers.bailian.key = e.target.value.trim();
                save();
            });
            $('inpBaseBailian').addEventListener('change', e => {
                S.providers.bailian.base = e.target.value.trim() ||
                    freshState().providers.bailian.base;
                save();
            });
            $('inpKeyDeepseek').addEventListener('change', e => {
                S.providers.deepseek.key = e.target.value.trim();
                save();
            });
            $('inpBaseDeepseek').addEventListener('change', e => {
                S.providers.deepseek.base = e.target.value.trim() ||
                    freshState().providers.deepseek.base;
                save();
            });
            $('chkDeepseekNativeTools').addEventListener('change', e => {
                S.settings.deepseekNativeTools = !!e.target.checked;
                save();
            });
            $('inpKeyLlama').addEventListener('change', e => {
                S.providers.llama.key = e.target.value.trim();
                save();
            });
            $('inpBaseLlama').addEventListener('change', e => {
                S.providers.llama.base = e.target.value.trim() ||
                    freshState().providers.llama.base;
                save();
            });
            document.querySelectorAll('.btnTest').forEach(btn => {
                btn.addEventListener('click', async () => {
                    const prov = btn.dataset.prov;
                    const resEl = $('test' + prov[0].toUpperCase() + prov.slice(1));
                    resEl.textContent = t('api.testing', '测试中…');
                    try {
                        await probeApiKey(prov);   // 零成本探测（不再发真实生成请求）
                        resEl.textContent = t('api.testOk', ' 连接成功');
                        /* v5.0 测试成功后立即保存：桥在线 → 写入桥配置文件（浏览器不留 Key）；
                           桥离线 → Key 暂存浏览器（连接桥后重新测试即可推送保存） */
                        if (coreConnected) {
                            try {
                                if (!(await _saveLlmToCore(prov, S.providers[prov]))) throw new Error(t('api.coreSaveUnconfirmed', 'CodeChat 未确认密文保存'));
                                resEl.textContent = t('api.testOkSaved', ' 连接成功，已加密保存到 CodeChat');
                            } catch (e2) { resEl.textContent = t('api.testOkSaveFailed', ' 连接成功（CodeChat 保存失败: {msg}）').replace('{msg}', e2.message); }
                        }
                    } catch (e) { resEl.textContent = ' ' + e.message; }
                    save();
                    renderStats();
                });
            });

            /* EPIP：刷新只扫描/解包；勾选只更新 CodeChat 启用状态，均不执行插件。 */
            $('btnPluginRefresh').addEventListener('click', async () => { await loadEpipPlugins(true, false); await loadDshPlugins(true); });
            $('pluginList').addEventListener('change', e => {
                const ck = e.target.closest('.plugin-toggle');
                if (!ck) return;
                setEpipEnabled(ck.dataset.pluginId || '', ck.checked);
            });
            $('dshList').addEventListener('change', e => {
                const input = e.target.closest('input[data-dsh-id]');
                if (input) setDshEnabled(input.dataset.dshId, input.checked);
            });

            $('inpWindow').value = S.settings.windowRounds;
            $('selSumProv').value = S.settings.summaryProvider || 'bailian';
            $('inpSumModel').value = S.settings.summaryModel;
            $('chkAutoSum').checked = S.settings.autoSummary;
            $('chkTokenMode').checked = !!S.settings.tokenMode;
            $('inpTokenBudget').value = S.settings.tokenBudget || 32768;
            $('inpTokenSlider').value = tokenValueToSlider(S.settings.tokenBudget || 32768);
            $('inpTokenRemainPct').value = S.settings.tokenRemainPct || 10;
            $('inpMaxTok').value = S.settings.maxTokens;
            $('inpCtxSize').value = S.settings.ctxSize || 0;
            $('inpTemp').value = S.settings.temperature;
            $('inpMaxChars').value = S.settings.maxChars;
            $('selReplyLang').value = S.settings.replyLang || 'zh';

            function syncSumModelList() {
                if (S.settings.summaryProvider === 'deepseek') $('inpSumModel').setAttribute('list', 'modelListDeepseek');
                else if (S.settings.summaryProvider === 'llama') $('inpSumModel').removeAttribute('list');
                else $('inpSumModel').setAttribute('list', 'modelListBailian');
            }
            async function detectLlamaSummaryModel() {
                const p = S.providers.llama || {};
                let base = String(p.base || '/llama/8080/').replace(/\/+$/, '');
                if (!/\/v1$/.test(base)) base += '/v1';
                try {
                    const r = await fetch(base + '/models', { headers: p.key ? { Authorization: 'Bearer ' + p.key } : {}, signal: AbortSignal.timeout(3000) });
                    if (r.ok) {
                        const j = await r.json();
                        const id = j.data && j.data[0] && j.data[0].id;
                        if (id) return String(id);
                    }
                } catch (_) {}
                return '';
            }
            syncSumModelList();
            $('inpWindow').addEventListener('change', e => {
                S.settings.windowRounds = Math.max(1, Math.min(50, +e.target.value || 6));
                save();
                renderStats();
            });
            $('selSumProv').addEventListener('change', e => {
                S.settings.summaryProvider = e.target.value;
                if (S.settings.summaryProvider === 'deepseek') S.settings.summaryModel = 'deepseek-v4-pro';
                else if (S.settings.summaryProvider === 'llama') S.settings.summaryModel = 'local-model';
                else S.settings.summaryModel = 'qwen3.8-plus';
                $('inpSumModel').value = S.settings.summaryModel;
                syncSumModelList();
                save();
                if (S.settings.summaryProvider === 'llama') {
                    detectLlamaSummaryModel().then(id => {
                        if (!id || S.settings.summaryProvider !== 'llama') return;
                        S.settings.summaryModel = id;
                        $('inpSumModel').value = id;
                        save();
                    });
                }
            });
            $('inpSumModel').addEventListener('change', e => {
                const fallback = S.settings.summaryProvider === 'llama' ? 'local-model' : (S.settings.summaryProvider === 'deepseek' ? 'deepseek-v4-pro' : 'qwen3.8-plus');
                S.settings.summaryModel = e.target.value.trim() || fallback;
                e.target.value = S.settings.summaryModel;
                save();
            });
            $('chkAutoSum').addEventListener('change', e => {
                S.settings.autoSummary = e.target.checked;
                if (S.settings.autoSummary) {
                    S.settings.trimMode = false;
                    S.settings.tokenMode = false;
                    $('chkTrimMode').checked = false;
                    $('chkTokenMode').checked = false;
                }
                syncTrimUI();
                save();
                renderStats();
            });
            $('chkTokenMode').addEventListener('change', e => {
                S.settings.tokenMode = e.target.checked;
                if (S.settings.tokenMode) {
                    S.settings.autoSummary = false;
                    S.settings.trimMode = false;
                    $('chkAutoSum').checked = false;
                    $('chkTrimMode').checked = false;
                    const ss = SESS();
                    if (ss && ss.stats) ss.ctxTokenBase = (Number(ss.stats.prompt) || 0) + (Number(ss.stats.completion) || 0);
                }
                syncTrimUI();
                save();
                renderStats();
            });
            $('inpTokenSlider').addEventListener('input', e => {
                S.settings.tokenBudget = tokenSliderToValue(e.target.value);
                $('inpTokenBudget').value = S.settings.tokenBudget;
                save();
                renderStats();
            });
            $('inpTokenBudget').addEventListener('change', e => {
                S.settings.tokenBudget = Math.max(8192, Math.min(2097152, +e.target.value || 32768));
                e.target.value = S.settings.tokenBudget;
                $('inpTokenSlider').value = tokenValueToSlider(S.settings.tokenBudget);
                save();
                renderStats();
            });
            $('inpTokenRemainPct').addEventListener('change', e => {
                S.settings.tokenRemainPct = Math.max(1, Math.min(50, +e.target.value || 10));
                e.target.value = S.settings.tokenRemainPct;
                save();
                renderStats();
            });
            $('inpMaxTok').addEventListener('change', e => {
                S.settings.maxTokens = Math.max(16, Math.min(65536, +e.target.value || 8192));
                e.target.value = S.settings.maxTokens;
                save();
            });
            $('inpCtxSize').addEventListener('change', e => {
                S.settings.ctxSize = Math.max(0, Math.min(1000000, +e.target.value || 0));
                e.target.value = S.settings.ctxSize;
                save();
                renderStats();
            });
            $('inpTemp').addEventListener('change', e => {
                S.settings.temperature = Math.max(0, Math.min(2, +e.target.value || 0.8));
                save();
            });
            $('inpMaxChars').addEventListener('change', e => {
                S.settings.maxChars = Math.max(30, Math.min(2000, +e.target.value || 100));
                save();
            });
            $('btnSumNow').addEventListener('click', () => maybeAutoSummarize(true));

            function syncTrimUI() {
                const on = !!S.settings.trimMode || !!S.settings.tokenMode;
                $('selSumProv').disabled = on;
                $('inpSumModel').disabled = on;
                $('selSumProv').style.opacity = on ? .45 : 1;
                $('inpSumModel').style.opacity = on ? .45 : 1;
                if (typeof updateTokenModeProgress === 'function') updateTokenModeProgress();
            }
            $('chkTrimMode').checked = !!S.settings.trimMode;
            syncTrimUI();
            $('chkTrimMode').addEventListener('change', e => {
                S.settings.trimMode = e.target.checked;
                if (S.settings.trimMode) {
                    S.settings.autoSummary = false;
                    S.settings.tokenMode = false;
                    $('chkAutoSum').checked = false;
                    $('chkTokenMode').checked = false;
                }
                syncTrimUI();
                save();
                renderStats();
            });

            /* ---------------- Agent 任务中枢绑定 ---------------- */
            $('selTaskMode').addEventListener('change', e => {
                SESS().taskMode = e.target.value;
                save();
                renderStats();
            });
            const addTaskManual = () => {
                const ss = SESS();
                if (ss.mode !== 'agent') return;
                const t = $('inpTaskAdd').value.trim();
                if (!t) return;
                if (!ss.taskList) ss.taskList = [];
                const id = ss.taskList.reduce((mx, x) => Math.max(mx, x.id), 0) + 1;
                ss.taskList.push({ id, text: t, done: false, at: Date.now() });
                $('inpTaskAdd').value = '';
                save();
                renderTaskPanel();
                renderStats();
            };
            $('btnTaskAdd').addEventListener('click', addTaskManual);
            $('inpTaskAdd').addEventListener('keydown', e => {
                if (e.key === 'Enter') { e.preventDefault(); addTaskManual(); }
            });
            $('btnMemoClear').addEventListener('click', () => {
                const ss = SESS();
                if (!ss.memo || !ss.memo.length) return;
                if (!confirm(t('task.memoClearConfirm', '清空专用暂存区全部 {n} 条已沉淀数据？（不可撤销）').replace('{n}', ss.memo.length))) return;
                ss.memo = [];
                save();
                renderTaskPanel();
                renderStats();
            });

            /* 视觉效果 */
            $('chkDark').addEventListener('change', toggleTheme);
            $('btnTheme').addEventListener('click', toggleTheme);
            /* 思考设置灯泡按钮与六档弹出菜单 */
            const _teWrap = $('thinkEffortWrap'), _teBtn = $('btnThinkEffort'), _teMenu = $('thinkEffortMenu');
            if (_teWrap && _teBtn && _teMenu) {
                _teBtn.addEventListener('click', e => { e.stopPropagation(); toggleThinkEffortMenu(); });
                _teMenu.addEventListener('click', e => {
                    e.stopPropagation();
                    const it = e.target.closest('.think-effort-item');
                    if (!it) return;
                    const v = it.getAttribute('data-effort');
                    if (THINK_EFFORT_DEFS.some(d => d.id === v)) {
                        S.settings.reasoningEffort = v;
                        try { save(); } catch (err) {}
                        renderThinkEffortMenu();
                    }
                    toggleThinkEffortMenu(false);
                });
                document.addEventListener('click', e => { if (!_teWrap.contains(e.target)) toggleThinkEffortMenu(false); });
                document.addEventListener('keydown', e => { if (e.key === 'Escape') toggleThinkEffortMenu(false); });
                window.addEventListener('resize', () => toggleThinkEffortMenu(false));
            }
            /* 新建向导工具勾选：内置默认按原模式开启，MCP 默认不选 */
            const _wizT2 = $('wizTools2');
            if (_wizT2 && !_wizT2._mcpWired) {
                _wizT2._mcpWired = true;
                _wizT2.addEventListener('change', e => {
                    const ck = e.target && e.target.matches ? e.target : null;
                    if (!ck || !ck.matches('input[data-wiztool],input[data-wizmcp]')) return;
                    if (ck.dataset.wiztool) {
                        if (ck.checked) wizBuiltinChecked.add(ck.dataset.wiztool); else wizBuiltinChecked.delete(ck.dataset.wiztool);
                    } else {
                        if (ck.checked) wizMcpChecked.add(ck.dataset.wizmcp); else wizMcpChecked.delete(ck.dataset.wizmcp);
                    }
                    // 只刷新标题计数，不重建整个网格以免点击跳闪
                    const wsecs = _wizT2.querySelectorAll('.wsec');
                    if (wsecs.length >= 2) {
                        wsecs[0].textContent = t('mcp.wizBuiltin', '内置工具') + '（' + wizBuiltinChecked.size + ' / ' + AGENT2_TOOL_DEFS.length + '）';
                        wsecs[1].textContent = t('mcp.wizMcpHead', 'MCP 外部工具（默认不选 · 需额外勾选）') + ' · ' + wizMcpChecked.size;
                    }
                });
            }
            /* 侧边栏会话级工具开关（只改当前会话 ss.tools / ss.mcpTools） */
            const _stBox = $('sessToolsBox');
            if (_stBox && !_stBox._wired) {
                _stBox._wired = true;
                _stBox.addEventListener('change', e => {
                    const ck = e.target && e.target.matches && e.target.matches('input[data-stool]') ? e.target : null;
                    if (!ck) return;
                    const ss = SESS();
                    if (!ss || ss.mode !== 'agent2') return;
                    const id = ck.dataset.stool;
                    if (id.indexOf('mcp__') === 0) {
                        if (!Array.isArray(ss.mcpTools)) ss.mcpTools = [];
                        ss.mcpTools = ss.mcpTools.filter(x => x !== id);
                        if (ck.checked) ss.mcpTools.push(id);
                    } else {
                        if (!Array.isArray(ss.tools)) ss.tools = AGENT_TOOLS.filter(t => AGENT2_DEFAULT_EXCLUDED.indexOf(t.id) < 0).map(t => t.id);
                        ss.tools = ss.tools.filter(x => x !== id);
                        if (ck.checked) ss.tools.push(id);
                    }
                    _sessToolsSig = '';
                    try { save(true); } catch (_) {}
                });
                const _stDef = $('btnSessToolsDefault');
                if (_stDef) _stDef.addEventListener('click', () => {
                    const ss = SESS();
                    if (!ss || ss.mode !== 'agent2') return;
                    ss.tools = null;
                    ss.mcpTools = [];
                    _sessToolsSig = '';
                    try { save(true); } catch (_) {}
                    renderSessToolsSidebar(true);
                });
            }
            $('btnCoverTheme').addEventListener('click', toggleTheme);
            $('selCoverEffect').addEventListener('change', e => {
                S.ui.coverEffect = ['off', 'stream', 'universe'].includes(e.target.value) ? e.target.value : 'stream';
                save();
                applyCoverEffect();
            });
            $('chkGlass').addEventListener('change', e => {
                S.ui.glass = e.target.checked;
                if (S.ui.glass && S.ui.mouse) S.ui.mouse = false;
                save();
                applyUI();
            });
            $('chkStars').addEventListener('change', e => {
                S.ui.stars = e.target.checked;
                save();
                applyUI();
            });
            $('chkMouse').addEventListener('change', e => {
                if (S.ui.glass) {
                    S.ui.mouse = false;
                    e.target.checked = false;
                    applyUI();
                    return;
                }
                S.ui.mouse = e.target.checked;
                save();
                applyUI();
            });
            $('rngOpacity').addEventListener('input', e => {
                S.ui.bgOpacity = +e.target.value;
                $('opacityVal').textContent = S.ui.bgOpacity + '%';
                document.documentElement.style.setProperty('--bgOpacity', S.ui.bgOpacity / 100);
                save();
            });
            $('chkCursor').addEventListener('change', e => {
                S.ui.cursor.on = e.target.checked;
                save();
                applyUI();
            });
            $('rngCurSize').addEventListener('input', e => {
                S.ui.cursor.size = +e.target.value;
                $('curSizeVal').textContent = S.ui.cursor.size + 'px';
                applyCursorStyle();
                save();
            });
            $('rngCurThk').addEventListener('input', e => {
                S.ui.cursor.thk = +e.target.value;
                $('curThkVal').textContent = S.ui.cursor.thk + 'px';
                applyCursorStyle();
                save();
            });
            $('rngCurInertia').addEventListener('input', e => {
                S.ui.cursor.inertia = (+e.target.value) / 100;
                $('curInertiaVal').textContent = e.target.value + '%';
                save();
            });
            $('rngCurDot').addEventListener('input', e => {
                S.ui.cursor.dot = +e.target.value;
                $('curDotVal').textContent = S.ui.cursor.dot + 'px';
                applyCursorStyle();
                save();
            });
            $('rngCurOp').addEventListener('input', e => {
                S.ui.cursor.op = (+e.target.value) / 100;
                $('curOpVal').textContent = e.target.value + '%';
                applyCursorStyle();
                save();
            });
            $('inpCurColor').addEventListener('input', e => {
                S.ui.cursor.colorCustom = true; S.ui.cursor.color = e.target.value;
                applyCursorStyle();
                save();
            });

            /* 卡片折叠 */
            document.querySelectorAll('.card').forEach(card => {
                if (!card.id) return;
                if (S.collapsed[card.id] !== false) {
                    card.classList.add('collapsed');
                    S.collapsed[card.id] = true;
                }
                const h3 = card.querySelector('h3');
                if (!h3) return;
                h3.addEventListener('click', e => {
                    if (e.target.closest('button') || e.target.closest('input')) return;
                    card.classList.toggle('collapsed');
                    S.collapsed[card.id] = card.classList.contains('collapsed');
                    save();
                });
            });

            /* 会话 */
            $('btnNewSess').addEventListener('click', () => { if (!S.running) openWiz(); });
            $('btnWizCancel').addEventListener('click', () => $('wizMask').classList.remove('show'));
            $('wizMask').addEventListener('click', e => {
                if (e.target === $('wizMask')) $('wizMask').classList.remove('show');
            });
            $('segGroup').addEventListener('click', () => setWizMode('group'));
            $('segAgent').addEventListener('click', () => setWizMode('agent'));
            $('segAgent2').addEventListener('click', () => setWizMode('agent2'));
            $('btnWizAddWorker').addEventListener('click', () => {
                if (wizWorkers >= 4) return;
                wizWorkers++;
                renderWizWorkers();
                wireWizRows($('wizWorkers'));
            });
            $('btnWizAddMember2').addEventListener('click', () => {
                if (wizMembers2 >= 4) return;
                wizMembers2++;
                renderWizMembers2();
                wireWizRows($('wizMembers2'));
            });
            $('btnWizCreate').addEventListener('click', createFromWiz);

            /* 成员 */
            $('btnAdd').addEventListener('click', () => {
                const ss = SESS();
                if (ss.mode === 'agent2') {
                    if (ss.members.length >= 5) return;
                    let i = 1;
                    while (ss.members.some(m => m.label === 'AI Member' + i)) i++;
                    ss.members.push(Object.assign(mkMember('AI Member' + i, 'chat', ''), {
                        color: COLORS[(i + 1) % COLORS.length]
                    }));
                } else if (ss.mode === 'agent') {
                    const wc = ss.members.filter(m => m.role === 'worker').length;
                    if (wc >= 4) return;
                    ss.members.push(Object.assign(mkMember('Worker AI' + (wc + 1), 'worker', ''), {
                        color: COLORS[(wc + 1) % COLORS.length]
                    }));
                } else {
                    let i = 1;
                    while (ss.members.some(m => m.label === 'AI' + i)) i++;
                    ss.members.push(Object.assign(mkMember('AI' + i, 'chat', ''), {
                        color: COLORS[(i - 1) % COLORS.length]
                    }));
                }
                save();
                renderAll();
            });

            /* 发言与轮次 */
            $('btnSend').addEventListener('click', sendUser);
            $('btnUpload').addEventListener('click', openUpload);
            $('filePicker').addEventListener('change', e => {
                handleUploadFiles(e.target.files);
                e.target.value = '';
            });
            $('inpMsg').addEventListener('input', updateCmdPanel);
            /* 粘性滚动：用户滚动时实时更新“是否停留在底部”，
               流式重绘仅在用户本来就在底部时才跟随 */
            $('chat').addEventListener('scroll', () => {
                const el = $('chat');
                chatStick = nearBottomNow(el);
                updateBottomBtn(el);
            });
            $('btnBottom').addEventListener('click', () => {
                const el = $('chat');
                el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
                chatStick = true;
                updateBottomBtn(el);
            });
            $('chat').addEventListener('click', async ev => {
                const t = ev.target.closest('[data-act]');
                if (!t) return;
                const e = SESS().log[+t.dataset.ei];
                if (!e) return;
                const act = t.dataset.act;
                if (act === 'think') {
                    /* 思考过程默认折叠（Claude Code 风格干净主视图），点击展开/收起 */
                    const ss2 = SESS();
                    const defOpen = !!(e._streaming && !e._done);
                    e._thinkOpen = !(e._thinkOpen !== undefined ? e._thinkOpen : defOpen);
                    save();
                    renderChatOnly();
                } else if (act === 'tool') {
                    const ss3 = SESS();
                    const defOpenT = !!(e._toolExec && e._toolExec.state === 'running');
                    e._toolOpen = !(e._toolOpen !== undefined ? e._toolOpen : defOpenT);
                    save();
                    renderChatOnly();
                } else if (act === 'toolsum') { e._toolSumOpen = !(e._toolSumOpen === true); save(); renderChatOnly(); } else
                    if (act === 'file') { e._fileOpen = !e._fileOpen; save(); renderChatOnly(); } else
                        if (act === 'pycode') { e._pyOpen = !e._pyOpen; save(); renderChatOnly(); } else
                            if (act === 'plotopen') { e._plotOpen = (e._plotOpen === false); save(); renderChatOnly(); } else
                                if (act === 'copy' || act === 'copycode' || act === 'copyplot') {
                                    let txt = act === 'copyplot' ? (e._plotExpr || '') : (e._pyCode || '');
                                    if (act === 'copy') {
                                        txt = await ensureFileContent(SESS(), e._fileName);
                                        e._fileContent = txt;
                                    }
                                    try {
                                        await navigator.clipboard.writeText(txt || '');
                                        const old = t.textContent;
                                        t.textContent = (typeof i18nT === 'function' ? i18nT : window.t)('common.copied', '✓ 已复制');
                                        setTimeout(() => { t.textContent = old; }, 1200);
                                    } catch (_) { sysMsg(SESS(), (typeof i18nT === 'function' ? i18nT : window.t)('common.copyFailed', ' 复制失败：浏览器未授权剪贴板')); }
                                } else
                                    if (act === 'dl') {
                                        const content = await ensureFileContent(SESS(), e._fileName);
                                        e._fileContent = content;
                                        const blob = new Blob([content || ''], { type: 'text/plain;charset=utf-8' });
                                        const a = document.createElement('a');
                                        a.href = URL.createObjectURL(blob);
                                        const originalName = e._fileName || 'file.txt';
                                        a.download = /\.(pdf|xlsx?|docx)$/i.test(originalName) ? originalName + '.txt' : originalName;
                                        a.click();
                                        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
                                    } else
                                        if (act === 'dlplot') {
                                            const blob = new Blob([e._plotSvg || ''], { type: 'image/svg+xml;charset=utf-8' });
                                            const a = document.createElement('a');
                                            a.href = URL.createObjectURL(blob);
                                            a.download = t('card.plotFile', '函数图像.svg');
                                            a.click();
                                            URL.revokeObjectURL(a.href);
                                        }
                ev.stopPropagation();
            });
            $('inpMsg').addEventListener('keydown', e => {
                if (e.key === 'Enter' && (e.shiftKey || e.ctrlKey)) {
                    return;   // 组合键 = 换行继续输入（文本域默认行为），不发送
                }
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (cmdMode) {   // 指令模式：Enter 执行，无需 "/" 前缀
                        const v = e.target.value.trim();
                        e.target.value = '';
                        if (v) runCommand('/' + v.replace(/^\//, ''));
                        return;
                    }
                    sendUser();
                } else if (e.key === 'Escape' && cmdMode) { setCmdMode(false); }
            });
            $('btnRound').addEventListener('click', () => { forceStickBottom = true; runRound(); });
            $('btnAuto').addEventListener('click', () => { forceStickBottom = true; runAuto(); });
            $('btnStop').addEventListener('click', stopRunning);

            /* 系统设置与注销由 10-account.js 绑定；不再提供前端关机或数据重置。 */

            /* 头部 */
            $('btnAiorkOpen').addEventListener('click', _aiorkRegister);
            $('btnAiorkRotate').addEventListener('click', _aiorkRegister);   // register 每次生成新 token=轮换
            $('btnExport').addEventListener('click', async () => {
                const ss = SESS();
                if (!ss || !backendStateReady) {
                    alert(t('export.notReady', '本机数据服务尚未就绪，暂时不能导出。'));
                    return;
                }
                const btn = $('btnExport');
                btn.disabled = true;
                try {
                    /* 先让最新快照落盘；正文由后端读取完整 JSON 并拼接、
                       写入 codechat/temp/download/<会话名><时间戳到毫秒>.txt。 */
                    save();
                    if (!(await flushSave())) {
                        alert(t('export.unsaved', '仍有数据未保存到本机，已取消导出。'));
                        return;
                    }
                    const res = await fetch('/core/api/codechat/export', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ id: ss.id })
                    });
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok || !data.success) {
                        throw new Error(data.error || ('HTTP ' + res.status));
                    }
                    /* 先经 fetch 拉取附件：确认 HTTP 200 后再触发浏览器原生下载，避免直接跳链接打开 404 错误页；
                       文件名取响应 Content-Disposition（含 UTF-8 filename*），缺失时回退后端返回值。 */
                    const dlRes = await fetch('/core/api/codechat/download?file=' + encodeURIComponent(data.file), { cache: 'no-store' });
                    if (!dlRes.ok) {
                        const errTxt = await dlRes.text().catch(() => '');
                        throw new Error(t('export.downloadFailed', '下载文件失败（HTTP {n}）').replace('{n}', dlRes.status) + (errTxt && errTxt.length < 120 ? '：' + errTxt : ''));
                    }
                    let fname = data.file || 'export.txt';
                    const cd = dlRes.headers.get('Content-Disposition') || '';
                    const mStar = cd.match(/filename\*=UTF-8''([^;]+)/i);
                    if (mStar) { try { fname = decodeURIComponent(mStar[1]); } catch (_) {} }
                    else { const mPlain = cd.match(/filename="?([^";]+)"?/i); if (mPlain) fname = mPlain[1]; }
                    const blob = await dlRes.blob();
                    const objUrl = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = objUrl;
                    a.download = fname;
                    a.rel = 'noopener';
                    document.body.appendChild(a);
                    a.click();
                    setTimeout(() => { try { a.remove(); URL.revokeObjectURL(objUrl); } catch (_) {} }, 5000);
                } catch (e) {
                    alert(t('export.failed', '导出失败：') + e.message);
                } finally {
                    btn.disabled = false;
                }
            });
            $('btnClear').addEventListener('click', () => {
                const ss = SESS();
                if (!confirm(t('chat.clearConfirm', '清空当前会话「{name}」的记录与纪要，回到第 1 轮？').replace('{name}', ss.name))) return;
                ss.log = [];
                ss.summary = null;
                ss.currentRound = 1;
                ss.scratch = '';
                ss.taskList = [];
                ss.memo = [];
                ss.agentFinished = false;
                ss.playbookId = null;
                /* 一并清理上传文件清单及其在工作区中的副本（保留 AI 后续产出的文件） */
                (ss.uploads || []).forEach(u => { if (ss.vfs) delete ss.vfs[u.name]; });
                ss.uploads = [];
                forceStickBottom = true;
                save();
                renderAll();
            });
            $('groupName').addEventListener('change', e => {
                SESS().name = e.target.value.trim() || t('sess.unnamed', '未命名会话');
                save();
                renderAll();
            });

            /* 可编程编排（仅 Chat 群聊模式，按会话保存） */
            $('inpProgram').addEventListener('change', e => {
                SESS().program = e.target.value;
                save();
            });
            /* 编排程序指令格式悬浮提示：输入 / 移动光标 / 点击时刷新，失焦隐藏 */
            ['input', 'keyup', 'click'].forEach(ev => $('inpProgram').addEventListener(ev, updateProgHint));
            $('inpProgram').addEventListener('scroll', updateProgHint);
            $('inpProgram').addEventListener('blur', () => setTimeout(() => { $('progHint').style.display = 'none'; }, 150));
            $('inpProgram').addEventListener('keydown', e => {
                if (e.key === 'Escape') $('progHint').style.display = 'none';
            });
            $('btnMenu').addEventListener('click', () => {
                $('sidebar').classList.toggle('hidden');
                setTimeout(() => { if (S.ui.stars) sizeCanvas(); }, 300);
            });
        }

        /* 同源 CodeChat 状态：CodeChat 只回环监听，仅接受壳端代理请求。 */
        let coreConnected = false;

        /* ---------------- codechat 后端权威同步 ----------------
           全量快照保留完整 log 及 summary/taskList/memo/scratch/tools 等字段；
           浏览器不再承担业务副本，运行态字段在写入前剔除。 */
        const AD_TRANSIENT = ['_streaming', '_content', '_done', '_deltaLive', '_error', '_errMsg',
            '_lastPlot', '_backendOnly', '_loaded', '_loadingBackend',
            '_agentDataAt', '_coreNoticeDone', '_vfsStored', '_bridgeWriting', '_bridgeWriteQueued'
        ];

        function cleanSessionForSync(ss) {
            return JSON.parse(JSON.stringify(ss, (k, v) => AD_TRANSIENT.indexOf(k) >= 0 ? undefined : v));
        }

        const SESSION_VERIFY_FIELDS = ['id', 'name', 'mode', 'created', 'log', 'members', 'summary',
            'currentRound', 'stats', 'task', 'scratch', 'vfs', 'uploads', 'playbookId', 'program',
            'taskList', 'taskMode', 'memo', 'agentFinished', 'currNode', 'mcpTools', 'tools'];
        async function coreApi(path, body, method, timeoutMs) {
            const url = '/core' + path;
            const ctrl = new AbortController();
            const to = setTimeout(() => ctrl.abort(), timeoutMs || 20000);
            try {
                const res = await fetch(url, {
                    method: method || 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: method === 'GET' ? undefined : JSON.stringify(body || {}),
                    signal: ctrl.signal
                });
                const data = await res.json();
                /* 部分 GET（如 /api/config）直接返回业务对象，没有 success 包装；
                   HTTP 成功且未明确 success:false 即为传输成功，业务失败由调用方检查 output.ok。 */
                if (!res.ok || data.success === false) throw new Error(data.error || ('HTTP ' + res.status));
                return data;
            } finally { clearTimeout(to); }
        }
