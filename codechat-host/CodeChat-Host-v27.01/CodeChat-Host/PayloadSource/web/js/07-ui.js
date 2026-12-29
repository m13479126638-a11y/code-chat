        /* ---------------- 连续轮次 ---------------- */
        async function runAuto() {
            if (S.autoLeft > 0 || S.running) return;
            const ss = SESS();
            if (ss.mode === 'agent2') return;   // Agent-2 由 user 发言与 /chat 指令驱动，无连续进行
            if (ss.mode === 'agent') {
                S.autoLeft = -1;
                renderBtns();
                /* 任务驱动循环：清单有未勾选/未打叉项时主 AI 被持续驱动，全部 ✅/❌ 即停；
                   无 [END] 机制，清单是唯一驱动；护栏轮数防失控空转 */
                const hasPending = () => (ss.taskList || []).some(t => !t.done && !t.crossed);
                let guard = 0;
                const GUARD_MAX = 60;
                while (S.autoLeft === -1 && !ss.agentFinished && hasPending() && guard < GUARD_MAX) {
                    await runRound();
                    guard++;
                    if (!ss.agentFinished) await sleep(700);
                }
                if (!ss.agentFinished && S.autoLeft === -1) {
                    sysMsg(ss, t('chat.autoGuard', ' 已连续运行 {n} 轮仍未完成，已自动暂停防止空转。请检查任务清单（可手动勾选 或打叉 ），再以 user 发言或点「▶ 进行一轮」继续').replace('{n}', GUARD_MAX));
                }
                S.autoLeft = 0;
                renderBtns();
            } else {
                let n = parseInt($('inpAutoN').value, 10);
                n = Math.max(1, Math.min(99, isNaN(n) ? 1 : n));
                S.autoLeft = n;
                renderBtns();
                while (S.autoLeft > 0) {
                    S.autoLeft--;
                    renderBtns();
                    await runRound();
                    if (S.autoLeft > 0) await sleep(700);
                }
                S.autoLeft = 0;
                renderBtns();
            }
        }

        /* ---------------- 渲染：仅聊天区域 ----------------
         * 粘性滚动：仅当用户本就停留在底部（或刚发言/切会话等强制场景）
         * 才在重绘后跟随滚到最底；用户向上翻阅历史时不再被流式输出
         * 反复拽回底部。chatStick 由 #chat 的 scroll 事件实时维护。 */
        let chatStick = true,
            forceStickBottom = true;

        function nearBottomNow(el) {
            return el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }

        function updateBottomBtn(el) {
            el = el || $('chat');
            const btn = $('btnBottom');
            if (!el || !btn) return;
            const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
            btn.classList.toggle('show', dist > 120);
        }

        /* UID 全局 AI 头像优先；成员自定义头像作为回退，用户头像不受 AI 设置影响。 */
        function avatarImgFor(speaker, isUser) {
            if (!isUser && S.account && S.account.aiAvatar) return S.account.aiAvatar;
            return (S.icons && S.icons[speaker]) || null;
        }
        function avatarHtml(ss, speaker, isUser) {
            const img = avatarImgFor(speaker, isUser);
            if (img) return '<div class="avatar img"><img src="' + img + '" alt=""></div>';
            const bg = isUser ? 'linear-gradient(180deg,#34c759,#30D158)' : memberColor(ss, speaker);
            return '<div class="avatar" style="background:' + bg + '">' + esc(avatarText(speakerDisplayName(speaker))) + '</div>';
        }

        function renderChatOnly() {
            _liveRefs.clear();
            const ss = SESS();
            const el = $('chat');
            const stick = forceStickBottom || chatStick;
            forceStickBottom = false;
            /* 视口锚定（非贴底时): 捕获视口顶部第一个气泡的 entry 引用与偏移。
               重建后按气泡身份恢复——AI 流式输出触发的重建不再把阅读位置导到空处 */
            detachMsgAnchoring();
            let vpAnchor = null;
            if (!stick) {
                const er0 = el.getBoundingClientRect();
                for (const n of el.querySelectorAll('.msg')) {
                    const r = n.getBoundingClientRect();
                    if (r.bottom > er0.top + 4 && n.__entry) {
                        vpAnchor = { entry: n.__entry, offset: r.top - er0.top };
                        break;
                    }
                }
            }
            /* 流式重建 DOM 前记录各思考面板滚动位置：已在底部则跟随最新内容，
               用户主动上翻则保持其阅读位置，不再被每次输出拽回顶行 */
            const thinkScrolls = {};
            el.querySelectorAll('.think-body[data-ei]').forEach(tb => {
                thinkScrolls[tb.dataset.ei] = {
                    top: tb.scrollTop,
                    stick: tb.scrollHeight - tb.scrollTop - tb.clientHeight < 40
                };
            });
            el.innerHTML = '';
            let lastRound = 0;
            activePath(ss).forEach((e, _pi) => { const ei = ss.log.indexOf(e);   /* ei=log 下标：供 data-ei/折叠定位，分支后不与 path 索引错位 */
                /* loop 中间步隐藏主体：数据保留在 log（含 CodeChat 同步），思考/工具详情并入最终步的"调用了 N 次工具"折叠卡 */
                if (e._a2mid) return;
                if (e.speaker === '__sys') {
                    /* 工具调用过程提示不渲染（CodeChat exec_history 仍有完整记录），⚠ 错误提示仍显示 */
                    if (/^\u{1F527}/u.test(e.text || '') || /调用工具「/.test(e.text || '')) return;
                    if (e._isTextBlock) {
                        el.insertAdjacentHTML('beforeend', renderTextBlock(e._textBlockContent || e.text));
                        return;
                    }
                    if (e._isFileEdit) {
                        el.insertAdjacentHTML('beforeend', '<div class="msg ai" style="max-width:85%;">' + renderFileCard(e,
                            ei, e.text) + '</div>');
                        return;
                    }
                    if (e._isPyRun) {
                        el.insertAdjacentHTML('beforeend', renderPyCard(e, ei));
                        return;
                    }
                    if (e._isPlot) {
                        el.insertAdjacentHTML('beforeend', renderPlotCard(e, ei));
                        return;
                    }
                    if (/^🚀 Agent-2 (?:会话已创建|session created)/.test(String(e.text || ''))) return;
                    el.insertAdjacentHTML('beforeend', '<div class="sysline"><span>' + esc(e.text) + '</span></div>');
                    return;
                }
                if (e.round !== lastRound && e.round > 0) {
                    lastRound = e.round;
                    const tag = e.round < ss.currentRound ? t('chat.roundSynced', '已同步') : (S.running ? t('chat.roundActive', '进行中') : t('chat.roundPending', '待同步'));
                    el.insertAdjacentHTML('beforeend', '<div class="divider-line"><span>' + t('chat.roundDivider', '第 {n} 轮 · {tag}').replace('{n}', e.round).replace('{tag}', tag) +
                        '</span></div>');
                }
                const node = msgNode(ss, e, ei);
                el.appendChild(node);
                attachMsgAnchoring(node);   /* 气泡定位：内容高度变化时保持阅读位置（照搬 llama.cpp） */
                if (e._streaming) {
                    _liveRefs.set(e, {
                        root: node,
                        bubble: node.querySelector('.bubble'),
                        think: node.querySelector('.think-body')
                    });
                }
            });
            for (const lb of S.pending) {
                const div = document.createElement('div');
                div.className = 'msg ai';
                const c = ss.members.find(m => m.label === lb);
                const color = c ? c.color : '#8e8e93';
                div.innerHTML = '<div class="avatar" style="background:' + color + '">' + esc(avatarText(lb)) +
                    '</div>' +
                    '<div class="bubble-wrap"><div class="meta">' + esc(lb) + t('chat.typing', ' 正在输入…') + '</div>' +
                    '<div class="bubble"><span class="dots"><i></i><i></i><i></i></span></div></div>';
                el.appendChild(div);
            }
            if (ss._backendOnly) {
                el.innerHTML = '<div class="empty-hint">' + t('chat.backendOnlyTitle', '该会话完整记录保存在本机 codechat 目录') + '<br>' +
                    (coreConnected ? t('chat.backendOnlyLoading', '后端已连接，正在取回…（若长时间未显示，请重新点击左侧该会话）') :
                        t('chat.backendOnlyOffline', '后端连接中断，重新握手后点击左侧该会话即可恢复')) +
                    '</div>';
                updateBottomBtn(el);
                return;
            }
            if (!ss.log.length && !S.pending.length) el.innerHTML = '';
            el.querySelectorAll('.think-body[data-ei]').forEach(tb => {
                const st = thinkScrolls[tb.dataset.ei];
                tb.scrollTop = (!st || st.stick) ? tb.scrollHeight : st.top;
            });
            /* KaTeX 数学公式渲染：保留原始 auto-render 方案，并补全 \[…\] 与原生数学环境的触发。 */
            /* KaTeX 数学公式渲染：严格排除代码块/行内代码/工具卡/思考正文；含 shell $变量 时关闭单 $ 定界符，避免代码变斜体公式 */
            if (window.renderMathInElement && el.querySelector('.msg:not(.ai):not(.user), .think-body')) {
                /* 气泡已由 renderChatMarkdown 直接渲染 KaTeX；auto-render 仅作其他非气泡区域兜底 */
                try {
                    const baseDelims = [
                        { left: '$$', right: '$$', display: true },
                        { left: '$', right: '$', display: false },
                        { left: '\\(', right: '\\)', display: false },
                        { left: '\\begin{equation}', right: '\\end{equation}', display: true },
                        { left: '\\begin{align}', right: '\\end{align}', display: true },
                        { left: '\\begin{alignat}', right: '\\end{alignat}', display: true },
                        { left: '\\begin{gather}', right: '\\end{gather}', display: true },
                        { left: '\\begin{CD}', right: '\\end{CD}', display: true },
                        { left: '\\[', right: '\\]', display: true }
                    ];
                    const walkRoots = [el].concat(Array.from(el.querySelectorAll('.bubble')));
                    walkRoots.forEach(root => {
                        const txt = root.textContent || '';
                        if (!/[$\\]/.test(txt)) return;
                        const hasShellVar = /\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]+\}|\$\(/.test(txt);
                        const delims = hasShellVar ? baseDelims.filter(d => d.left !== '$') : baseDelims;
                        renderMathInElement(root, {
                            delimiters: delims,
                            ignoredTags: ['script', 'noscript', 'style', 'textarea', 'pre', 'code', 'option', 'annotation'],
                            ignoredClasses: ['bubble', 'katex', 'think-body', 'tool-panel', 'sum-panel', 'term-code', 'term-out', 'no-katex'],
                            throwOnError: false
                        });
                    });
                } catch (e) { }
            }
            if (stick) el.scrollTop = el.scrollHeight;
            else if (vpAnchor) {
                /* 按气泡身份恢复视口：文字位置可能变了，气泡位置是锚 */
                const er2 = el.getBoundingClientRect();
                for (const n of el.querySelectorAll('.msg')) {
                    if (n.__entry === vpAnchor.entry) {
                        el.scrollTop += (n.getBoundingClientRect().top - er2.top) - vpAnchor.offset;
                        break;
                    }
                }
            }
            updateBottomBtn(el);
            /* 渲染后二次钳制: 流式→完成态内容骤减时, 同帧设置的 scrollTop 可能粘在陈旧值上,
               导致滚动条底部出现空白、内容上移(用着用着偏移累积)。布局稳定后强制重钳。 */
            requestAnimationFrame(() => {
                el.scrollTop = Math.min(el.scrollTop, el.scrollHeight - el.clientHeight);
                if (stick) el.scrollTop = el.scrollHeight;
                updateBottomBtn(el);
            });
        }

        /* 全局定位：entry → 当前气泡节点（文字反复重建，气泡身份稳定）。
           所有导航/跳转/锚定以气泡为定位单元；找不到返回 null（条目已被整理移除等）。 */
        function locateEntry(entry) {
            const el = $('chat');
            if (!el || !entry) return null;
            for (const n of el.querySelectorAll('.msg')) {
                if (n.__entry === entry) return n;
            }
            return null;
        }

        const _liveRefs = new Map();     // entry -> {root, bubble, think}
        const _srPending = new Set();
        let _srRaf = null, _srTimer = null, _srLast = 0;

        function _streamUpdate(entry) {
            if (entry && entry._done) return;   // 完成态: 陈旧流式尾帧不再触发重建(防滚动竞争)
            const cur2 = SESS();
            /* Agent-2 局部更新：只有思考/工具面板结构变化时才重建整区。 */
            if (cur2 && cur2.mode === 'agent2') {
                const a2 = parseLead(entry._content || '');
                const sig = [!!a2.analysis, a2.tool || '', !!entry._thinking].join('|');
                const live = _liveRefs.get(entry);
                if (live && live.root.isConnected && entry._a2Sig === sig) {
                    if (live.bubble) live.bubble.innerHTML = renderChatMarkdown(a2ReplyText(entry._content || '')) + '<span class="stream-cursor"></span>';
                    if (live.think) {
                        live.think.textContent = (a2.analysis ? a2.analysis + (entry._thinking ? '\n\n' : '') : '') + (entry._thinking || '');
                        live.think.scrollTop = live.think.scrollHeight;
                    }
                    const chatEl = $('chat');
                    if (chatEl && (forceStickBottom || chatStick)) chatEl.scrollTop = chatEl.scrollHeight;
                    updateBottomBtn(chatEl);
                    return;
                }
                entry._a2Sig = sig;
                renderChatOnly();
                return;
            }
            const ref = _liveRefs.get(entry);
            /* 引用缺失/节点已脱离文档/思考面板刚开始输出但 DOM 中还没有
               → 退化为一次全量重建（同时会重建引用表） */
            if (!ref || !ref.root.isConnected || (entry._thinking && !ref.think)) {
                renderChatOnly();
                return;
            }
            if (ref.bubble) {
                ref.bubble.innerHTML = renderChatMarkdown(entry._content || '') + '<span class="stream-cursor"></span>';
            }
            if (ref.think) {
                ref.think.textContent = entry._thinking;
                ref.think.scrollTop = ref.think.scrollHeight;   // 思考面板跟随最新
            }
            const el = $('chat');
            if (el && (forceStickBottom || chatStick)) el.scrollTop = el.scrollHeight;
            updateBottomBtn(el);
        }

        function scheduleStreamRender(entry) {
            _srPending.add(entry);
            if (_srRaf !== null || _srTimer !== null) return;
            const run = () => {
                _srRaf = null; _srTimer = null;
                _srLast = performance.now();
                const batch = Array.from(_srPending);
                _srPending.clear();
                for (const e of batch) _streamUpdate(e);
            };
            const gap = performance.now() - _srLast;
            if (gap >= 60) {
                _srRaf = requestAnimationFrame(run);
            } else {
                /* 距上次渲染不足 60ms：延后合并，文本再长也不会高频卡死 */
                _srTimer = setTimeout(() => { _srRaf = requestAnimationFrame(run); }, 60 - gap);
            }
        }

        function renderTextBlock(content) {
            const title = ' ' + t('chat.formattedText', '格式化文本');
            const body = esc(content);
            return `<div class="msg ai" style="max-width:85%;"><div class="bubble-wrap">
                                    <div class="meta">✍️ ${t('chat.textToolMeta', '系统 · 文本工具')}</div>
                                    <div class="bubble text-block">
                                      <div class="tb-title">${title}</div>
                                      <div class="tb-body">${body}</div>
                                    </div>
                                  </div></div>`;
        }

        function fileIcon(ext) {
            const m = {
                html: '', htm: '', py: '', json: '', txt: '', md: '', log: '',
                pdf: '', xlsx: '', xls: '', csv: '', docx: '', doc: '', js: '', css: '', xml: ''
            };
            return m[ext] || '';
        }

        /* 标准代码卡片（市面通用样式): 文件名/语言徽标/复制/下载/折叠头 + 行号代码体，默认收起 */
        function renderFileCard(e, ei, subtitle) {
            const name = e._fileName || 'file';
            /* 按需拉取：内容不在内存（浏览器只存了元数据）→ 从 CodeChat uploads 取回 */
            let content = e._fileContent || ((SESS().vfs || {})[name]) || '';
            if (!content && name && coreConnected && !e._fileLoading) {
                e._fileLoading = true;
                ensureFileContent(SESS(), name).then(() => { e._fileLoading = false; renderAll(); });
            }
            const ext = (name.split('.').pop() || '').toLowerCase();
            const lines = content.split('\n').length;
            const open = !!e._fileOpen;
            const numbered = content.split('\n').map((l, i) => '<span class="fl-ln">' + (i + 1) + '</span>' + esc(l)).join(
                '\n');
            return '<div class="bubble-wrap fc-wrap">' +
                '<div class="meta">' + esc(subtitle || (t('card.file', ' 文件 · ') + name)) + '</div>' +
                '<div class="filecard">' +
                '<div class="fc-head" data-act="file" data-ei="' + ei + '">' +
                '<span class="fc-icon">' + fileIcon(ext) + '</span>' +
                '<span class="fc-name">' + esc(name) + '</span>' +
                '<span class="fc-badge">' + esc(ext ? ext.toUpperCase() : 'FILE') + '</span>' +
                '<span class="fc-meta">' + t('card.lineChars', '{l} 行 · {c} 字').replace('{l}', lines).replace('{c}', content.length) + '</span>' +
                '<button class="fc-btn" data-act="copy" data-ei="' + ei + '">' + t('common.copy', '复制') + '</button>' +
                '<button class="fc-btn" data-act="dl" data-ei="' + ei + '">' + t('common.download', '下载') + '</button>' +
                '<span class="fc-caret">' + (open ? '▾' : '▸') + '</span>' +
                '</div>' +
                (open ? '<div class="fc-body">' + numbered + '</div>' : '') +
                '</div></div>';
        }

        /* Python 执行卡片：代码默认收起，输出为终端风格 */
        function renderPyCard(e, ei) {
            const open = !!e._pyOpen;
            const codeLines = (e._pyCode || '').split('\n').length;
            return '<div class="msg ai" style="max-width:85%;"><div class="bubble-wrap fc-wrap">' +
                '<div class="meta"> ' + t('card.pythonExec', 'Python 执行') + '</div>' +
                '<div class="filecard pycard">' +
                '<div class="fc-head" data-act="pycode" data-ei="' + ei + '">' +
                '<span class="fc-icon"></span>' +
                '<span class="fc-name">python_code.py</span>' +
                '<span class="fc-badge">PY</span>' +
                '<span class="fc-meta">' + t('card.codeLines', '{n} 行代码 · 点击{a}').replace('{n}', codeLines).replace('{a}', open ? t('card.collapse', '收起') : t('card.expand', '展开')) + '</span>' +
                '<button class="fc-btn" data-act="copycode" data-ei="' + ei + '">' + t('card.copyCode', '复制代码') + '</button>' +
                '<span class="fc-caret">' + (open ? '▾' : '▸') + '</span>' +
                '</div>' +
                (open ? '<div class="fc-body">' + esc(e._pyCode || '') + '</div>' : '') +
                '<div class="py-out">' + esc(e._pyOut || t('card.noOutput', '（无输出）')) + '</div>' +
                '</div></div></div>';
        }

        /* 函数图像卡片（plot 工具): SVG 内联展示，可折叠/复制表达式/下载 */
        function renderPlotCard(e, ei) {
            const open = e._plotOpen !== false;
            return '<div class="msg ai" style="max-width:85%;"><div class="bubble-wrap fc-wrap">' +
                '<div class="meta">' + esc(e.text || t('card.plot', ' 函数图像')) + '</div>' +
                '<div class="filecard plotcard">' +
                '<div class="fc-head" data-act="plotopen" data-ei="' + ei + '">' +
                '<span class="fc-icon"></span>' +
                '<span class="fc-name">' + t('card.plot', '函数图像') + '</span>' +
                '<span class="fc-badge">SVG</span>' +
                '<span class="fc-meta">' + esc(e._plotMeta || '') + '</span>' +
                '<button class="fc-btn" data-act="copyplot" data-ei="' + ei + '">' + t('card.copyExpr', '复制表达式') + '</button>' +
                '<button class="fc-btn" data-act="dlplot" data-ei="' + ei + '">' + t('card.dlSvg', '下载SVG') + '</button>' +
                '<span class="fc-caret">' + (open ? '▾' : '▸') + '</span>' +
                '</div>' +
                (open ? '<div class="plot-body">' + (e._plotSvg || '') + '</div>' : '') +
                '</div></div></div>';
        }

        /* Claude Code 式排版：正文先剥离协议残片，再把围栏代码块渲染为 <pre><code>、行内代码渲染为 <code>。
           全程 HTML 转义无 XSS；代码块内部绝不做加粗/公式替换，KaTeX 也不会进入 <pre>/<code>。 */
        function cleanToolProtocolSafe(text) {
            if (typeof cleanToolProtocolText === 'function') return cleanToolProtocolText(text);
            return String(text || '').replace(/<tool_call>[\s\S]*?<\/tool_call>\s*/gi, '').replace(/<tool_call>[\s\S]*$/i, '');
        }

        function a2ReplyText(raw) {
            const rawS = String(raw || '');
            const cleaned = cleanToolProtocolSafe(rawS);
            const m = cleaned.match(/(?:^|\n)\s*\[#reply\](?:[ \t]*=[ \t]*|[ \t]+)?([\s\S]*)$/i);
            if (m) return m[1].trim();
            /* 尚未出现回复标记（仍在工具调用/分析阶段）：气泡保持安静，不展示模型自言自语或半截 JSON */
            if (/<tool_call/i.test(rawS) || /<function\b/i.test(rawS) || /DSML/i.test(rawS) || /\b(?:Note: previous|Let me|I need to|I will now)\b/i.test(cleaned)) return '';
            const a2 = parseLead(cleaned);
            return a2.reply || '';
        }

        const _katexHtmlCache = new Map();
        function katexHtml(src, displayMode) {
            const tex = String(src || '').trim();
            if (!tex) return '';
            const key = (displayMode ? 'D:' : 'I:') + tex;
            if (_katexHtmlCache.has(key)) return _katexHtmlCache.get(key);
            let out = esc(tex);
            if (window.katex && typeof window.katex.renderToString === 'function') {
                try { out = window.katex.renderToString(tex, { displayMode: !!displayMode, throwOnError: false, strict: false }); } catch (_) {}
            }
            if (_katexHtmlCache.size > 600) _katexHtmlCache.clear();
            _katexHtmlCache.set(key, out);
            return out;
        }

        /* 识别未标注语言的纯公式代码块：含常见 LaTeX 数学命令且无编程语法特征 */
        function looksLikeLatexBlock(code) {
            const s = String(code || '').trim();
            if (!s || !/\\[A-Za-z]+/.test(s)) return false;
            if (/\b(def|import|from|class|function|const|let|var|return|print|echo|sudo|pip|npm)\b|\b(if|for|while)\s*\(|console\.|=>|#include|public\s+static/m.test(s)) return false;
            return /\\(frac|dfrac|tfrac|sqrt|sum|prod|int|iint|begin|end|pi|infty|pm|mp|cdot|times|div|le|ge|ne|approx|equiv|Rightarrow|rightarrow|to|in|alpha|beta|gamma|delta|epsilon|theta|lambda|mu|nu|rho|sigma|tau|phi|omega|nabla|partial|binom|text|mathbf|mathbb|mathcal|sin|cos|tan|log|ln|lim)\b/.test(s);
        }

        function renderLatexBlockHtml(code) {
            const s = String(code || '').replace(/\r\n/g, '\n');
            let chunks;
            if (/\\begin\{/.test(s)) chunks = [s.trim()];
            else chunks = s.split(/\n+/).map(x => x.trim()).filter(Boolean);
            return chunks.map(c => '<div class="md-math-block no-katex">' + katexHtml(c, true) + '</div>').join('');
        }

        function splitMdTableRow(line) {
            let s = String(line || '').trim();
            if (s.startsWith('|')) s = s.slice(1);
            if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
            const cells = [];
            let cur = '';
            for (let i = 0; i < s.length; i++) {
                if (s[i] === '\\' && s[i + 1] === '|') { cur += '|'; i++; }
                else if (s[i] === '|') { cells.push(cur.trim()); cur = ''; }
                else cur += s[i];
            }
            cells.push(cur.trim());
            return cells;
        }

        function svgToB64(s) {
            const bytes = new TextEncoder().encode(String(s || ''));
            let bin = '';
            for (let i = 0; i < bytes.length; i += 4096) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 4096));
            return btoa(bin);
        }

        function svgPreviewHtml(svgSrc) {
            const raw = String(svgSrc || '').trim();
            const m = raw.match(/<svg\b[^>]*>[\s\S]*?<\/svg>/i);
            if (!m) return '';
            const s = m[0];
            const b64 = svgToB64(s);
            return '<div class="md-svg-card no-katex" data-svg-b64="' + b64 + '">' +
                '<div class="md-svg-head"><span>SVG 预览</span><button type="button" class="md-svg-dl-btn">下载 .svg</button></div>' +
                '<div class="md-svg-body"><img class="md-svg-img" src="data:image/svg+xml;base64,' + b64 + '" alt="SVG 预览"></div>' +
                '<details class="md-svg-src"><summary>查看 SVG 源码</summary><pre class="md-pre no-katex"><code>' + esc(s) + '</code></pre></details>' +
                '</div>';
        }

        if (!window._ccSvgDlBound) {
            window._ccSvgDlBound = true;
            document.addEventListener('click', e => {
                const btn = e.target && e.target.closest ? e.target.closest('.md-svg-dl-btn') : null;
                if (!btn) return;
                const card = btn.closest('.md-svg-card');
                if (!card) return;
                try {
                    const bin = Uint8Array.from(atob(card.getAttribute('data-svg-b64') || ''), ch => ch.charCodeAt(0));
                    const url = URL.createObjectURL(new Blob([bin], { type: 'image/svg+xml;charset=utf-8' }));
                    const a = document.createElement('a');
                    a.href = url; a.download = 'drawing.svg';
                    document.body.appendChild(a); a.click();
                    setTimeout(() => { try { a.remove(); URL.revokeObjectURL(url); } catch (_) {} }, 3000);
                } catch (_) {}
            });
        }

        function renderChatMarkdown(src) {
            const text = latexDocShell(cleanToolProtocolSafe(src).replace(/(?:^|\n)[ \t]*\[#reply\](?:[ \t]*=[ \t]*|[ \t]+)/i, m => m.charAt(0) === '\n' ? '\n' : ''));
            if (!text.trim()) return '';
            const stash = [];
            const put = html => '\u0000ST' + (stash.push(html) - 1) + '\u0000';

            /* 1) 行内代码最先保护（其中的 $ / \ 不做公式识别） */
            let t = text.replace(/`([^`\n]+)`/g, (_, c) => put('<code class="md-inline">' + esc(c) + '</code>'));

            /* 2) 围栏代码块：latex/tex/math 或纯 LaTeX 公式块渲染为公式，其余保持原代码块 */
            t = t.replace(/```([A-Za-z0-9_+#.-]*)[ \t]*\n?([\s\S]*?)(?:```|$)/g, (_, lang, code) => {
                const lg = String(lang || '').toLowerCase();
                if (lg === 'svg') {
                    const card = svgPreviewHtml(code);
                    if (card) return '\n' + put(card) + '\n';
                }
                if (lg === 'latex' || lg === 'tex' || lg === 'math' || lg === 'katex' || (!lg || lg === 'text' || lg === 'plain') && looksLikeLatexBlock(code)) {
                    return '\n' + put(renderLatexBlockHtml(code)) + '\n';
                }
                if (!lg || lg === 'text' || lg === 'plain' || lg === 'html') {
                    const card = svgPreviewHtml(code);
                    if (card) return '\n' + put(card) + '\n';
                }
                return '\n' + put('<pre class="md-pre no-katex"><code>' + esc(String(code).replace(/\n$/, '')) + '</code></pre>') + '\n';
            });
            /* 正文裸 <svg>...</svg>（未包代码块）也直接渲染成图，源码折叠可展开 */
            t = t.replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, m => {
                const card = svgPreviewHtml(m);
                return card ? '\n' + put(card) + '\n' : m;
            });

            /* 3) 公式提取（先于表格拆分：公式里的 | 不会破坏表格列；先匹配 $ 定界符避免环境正则拆散 $ 对） */
            t = t.replace(/\$\$([\s\S]+?)\$\$/g, (_, m) => put(katexHtml(m, true)));
            t = t.replace(/\\\[([\s\S]+?)\\\]/g, (_, m) => put(katexHtml(m, true)));
            t = t.replace(/\\\(([\s\S]+?)\\\)/g, (_, m) => put(katexHtml(m, false)));
            const envRe = /\\begin\{(equation\*?|align\*?|alignat\*?|gather\*?|CD)\}([\s\S]*?)\\end\{\1\}/g;
            t = t.replace(envRe, m => put('<div class="md-math-block no-katex">' + katexHtml(m, true) + '</div>'));
            /* Pandoc 规则 $...$：开 $ 后不跟空格，闭 $ 前不跟空格且后不接数字（避免金额 $100/$200 误判） */
            t = t.replace(/(^|[^\\$])\$([^\s$](?:[^$\n]*[^\s$])?)\$(?!\d)/g, (_, pre, m) => pre + put(katexHtml(m, false)));
            /* 未被 $ 包裹的行内 \begin{pmatrix}/cases 等环境 */
            t = t.replace(/\\begin\{(pmatrix|bmatrix|vmatrix|Bmatrix|matrix|smallmatrix|cases|array)\}([\s\S]*?)\\end\{\1\}/g, m => put(katexHtml(m, false)));
            /* 正文中独立成行的裸 LaTeX 公式（无中文、含明确数学结构，如 \int... / \frac...） */
            t = t.replace(/^\s*(\\(?:frac|dfrac|tfrac|sqrt|sum|prod|int|iint|lim)(?![A-Za-z])[^\n]*)$/gm, line => {
                if (!looksLikeLatexBlock(line) || /[\u4e00-\u9fff]/.test(line)) return line;
                return '\n' + put('<div class="md-math-block no-katex">' + katexHtml(line.trim(), true) + '</div>') + '\n';
            });

            /* 4) HTML 转义（占位符为 \u0000STn\u0000 不受影响），再做表格与行内格式 */
            t = esc(t);
            const inlineFmt = s => s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/\u0000ST(\d+)\u0000/g, (_, i) => stash[+i] || '');

            const lines = t.split('\n');
            const outLines = [];
            const sepRe = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
            for (let i = 0; i < lines.length; i++) {
                const ln = lines[i];
                if (ln.includes('|') && i + 1 < lines.length && lines[i + 1].includes('-') && sepRe.test(lines[i + 1]) && lines[i + 1].includes('|')) {
                    const headCells = splitMdTableRow(ln);
                    const sepCells = splitMdTableRow(lines[i + 1]);
                    const aligns = sepCells.map(c => /^:-/.test(c) ? (/ -$/.test(c) ? 'center' : 'left') : (c.endsWith(':') ? 'right' : 'left'));
                    const alignOf = idx => {
                        const a = aligns[idx] || '';
                        if (sepCells[idx] && sepCells[idx].startsWith(':') && sepCells[idx].endsWith(':')) return ' style="text-align:center"';
                        if (sepCells[idx] && sepCells[idx].endsWith(':')) return ' style="text-align:right"';
                        return '';
                    };
                    let th = '<thead><tr>' + headCells.map((c, idx) => '<th' + alignOf(idx) + '>' + inlineFmt(c) + '</th>').join('') + '</tr></thead>';
                    const bodyRows = [];
                    let j = i + 2;
                    for (; j < lines.length; j++) {
                        const rl = lines[j];
                        if (!rl.trim() || !rl.includes('|') || /^\s*\u0000ST\d+\u0000\s*$/.test(rl)) break;
                        const rc = splitMdTableRow(rl);
                        bodyRows.push('<tr>' + rc.map((c, idx) => '<td' + alignOf(idx) + '>' + inlineFmt(c) + '</td>').join('') + '</tr>');
                    }
                    const tb = bodyRows.length ? '<tbody>' + bodyRows.join('') + '</tbody>' : '';
                    const tableHtml = '<div class="md-table-wrap no-katex"><table class="md-table">' + th + tb + '</table></div>';
                    outLines.push(put(tableHtml));
                    i = j - 1;
                } else {
                    outLines.push(inlineFmt(ln));
                }
            }
            let html = outLines.join('\n');
            html = html.replace(/\n{3,}/g, '\n\n');
            html = html.replace(/\n{0,2}\u0000ST(\d+)\u0000\n{0,2}/g, (m, i, off, full) => {
                const item = stash[+i] || '';
                const isBlock = item.startsWith('<pre') || item.startsWith('<div class="md-table-wrap') || item.startsWith('<div class="md-math-block') || item.startsWith('<div class="md-svg-card');
                return isBlock ? '\n' + item + '\n' : m;
            });
            html = html.replace(/\u0000ST(\d+)\u0000/g, (_, i) => stash[+i] || '');
            return html.replace(/^\n+|\n+$/g, '');
        }

        function toolBriefSummary(toolName, arg) {
            const raw = String(arg == null ? '' : arg);
            let obj = null;
            try { obj = JSON.parse(raw); } catch (_) {}
            const p = (obj && typeof obj === 'object') ? (obj.params || obj.arguments || obj) : null;
            const firstLine = s => String(s || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean)[0] || '';
            let brief = '';
            if (p && typeof p === 'object') {
                if (p.code != null) brief = firstLine(p.code);
                else if (p.command != null) brief = firstLine(p.command);
                else if (p.url != null) brief = String(p.url);
                else if (p.path != null) brief = String(p.path);
                else if (p.file_path != null) brief = String(p.file_path);
                else if (p.query != null) brief = String(p.query);
                else brief = firstLine(JSON.stringify(p));
            } else brief = firstLine(raw);
            if (brief.length > 80) brief = brief.slice(0, 80) + '…';
            return { brief: brief, pretty: (() => { try { return JSON.stringify(JSON.parse(raw), null, 2); } catch (_) { return raw; } })() };
        }

        function toolStepRowHtml(x) {
            const tx = x._toolExec || {};
            const name = tx.name || 'tool';
            const st = tx.state === 'running' ? 'running' : (tx.state === 'error' ? 'error' : 'done');
            const stLabel = st === 'running' ? t('chat.toolRunning', '执行中…') : st === 'error' ? t('chat.toolErrorShort', '执行出错') : t('chat.toolDoneShort', '已完成');
            const info = toolBriefSummary(name, tx.arg);
            let out = String(tx.result == null ? '' : tx.result);
            if (out.length > 1600) out = out.slice(0, 1600) + '\n…（已截断显示）';
            return '<div class="tool-step st-' + st + '">' +
                '<div class="tool-step-head"><span class="tool-dot"></span>' +
                '<span class="tool-step-name">' + esc(name) + '</span>' +
                (info.brief ? '<span class="tool-step-brief">' + esc(info.brief) + '</span>' : '') +
                '<span class="tool-step-state">' + stLabel + '</span></div>' +
                (info.pretty.trim() ? '<pre class="term-code tool-io-pre">' + esc(info.pretty) + '</pre>' : '') +
                (out.trim() ? '<pre class="term-out tool-io-out">' + esc(out) + '</pre>' : '') +
                '</div>';
        }

        function msgNode(ss, e, ei) {
            const isUser = e.speaker === 'user';
            const div = document.createElement('div');
            div.className = 'msg ' + (isUser ? 'user' : 'ai');
            /* 气泡身份：文字会被反复重建/映射，定位单元永远是气泡（entry 引用）。
               全局导航/视口锚定统一走 locateEntry()，禁止用 log 下标或文字匹配定位 */
            div.__entry = e;

            if (e._isTextBlock) {
                div.innerHTML = renderTextBlock(e._textBlockContent || e.text);
                return div;
            }

            if (e._isFile) {
                div.className = 'msg ai';
                div.style.maxWidth = '85%';
                div.innerHTML = renderFileCard(e, ei, t('card.uploaded', ' user 上传「{name}」 · 已注入上下文').replace('{name}', e._fileName || t('card.fileFallback', '文件')));
                return div;
            }

            let displayText = e.text;
            let isTextBlock = false;
            let blockContent = '';
            if (typeof displayText === 'string' && displayText.includes('📄TEXT_BLOCK_START📄')) {
                isTextBlock = true;
                blockContent = displayText.replace(/📄TEXT_BLOCK_START📄\n/, '').replace(/\n📄TEXT_BLOCK_END📄/, '');
                displayText = ' ' + t('chat.generatedText', '生成了一份格式化文本');
            }

            const pendingTag = (!isUser || e.round < ss.currentRound) ? '' : ' <span class="pending-tag">· ' + t('chat.pendingSync', '待同步') + '</span>';
            const meta = '<div class="meta">' + esc(speakerDisplayName(e.speaker)) + ' · ' + t('chat.roundN', '第{r}轮').replace('{r}', e.round) + pendingTag + buildMsgOps(ss, e) + '</div>';

            let bubbleContent;
            if (isTextBlock) {
                const title = ' ' + t('chat.formattedText', '格式化文本');
                const body = esc(blockContent);
                const bubbleHtml =
                    `<div class="bubble text-block"><div class="tb-title">${title}</div><div class="tb-body">${body}</div></div>`;
                const avatar = avatarHtml(ss, e.speaker, isUser);
                div.innerHTML = avatar + '<div class="bubble-wrap">' + meta + bubbleHtml + '</div>';
                return div;
            }

            /* Agent-2：实时解析「分析/工具/回复」格式——气泡只展示回复，
               思考链默认展开本轮，工具调用渲染为「工具执行」窗口（无工具则不生成） */
            const isA2AI = ss.mode === 'agent2' && !isUser;
            let a2 = null;
            if (isA2AI) a2 = parseLead(cleanToolProtocolSafe(e._streaming ? (e._content || '') : (displayText || '')));

            if (e._streaming) {
                const content = e._content || '';
                bubbleContent = isA2AI ? (renderChatMarkdown(a2ReplyText(content)) + '<span class="stream-cursor"></span>') :
                    renderChatMarkdown(content) + '<span class="stream-cursor"></span>';
            } else {
                bubbleContent = isA2AI ? renderChatMarkdown(a2ReplyText(displayText)) : renderChatMarkdown(displayText);
            }

            let thinkHtml = '';
            if (e._thinking || (isA2AI && a2.analysis)) {
                const live = e._streaming && !e._done;
                /* Agent-2 默认展开「本轮」思考链（用户手动折叠后记住选择） */
                const open = e._thinkOpen !== undefined ? !!e._thinkOpen : live;
                let thinkText = e._thinking || '';
                if (isA2AI && a2.analysis && a2.analysis !== a2.reply) thinkText = cleanToolProtocolSafe(a2.analysis) + (thinkText ? '\n\n' + thinkText : '');
                thinkHtml = '<div class="think-panel' + (live ? ' live' : '') + '">' +
                    '<div class="think-head" data-act="think" data-ei="' + ei + '"> ' + (live ? t('chat.thinking', '正在思考…') :
                        t('chat.thinkProcess', '思考过程')) +
                    '<span class="think-caret">' + (open ? '▾' : '▸') + '</span></div>' +
                    (open ? '<div class="think-body" data-ei="' + ei + '">' + esc(thinkText) + '</div>' : '') +
                    '</div>';
            }

            let toolHtml = '';
            if (isA2AI) {
                const toolName = a2.tool || (e._toolExec && e._toolExec.name);
                if (toolName) {
                    const liveT = e._streaming && !e._done;
                    const tex = e._toolExec || null;
                    const running = liveT || (tex && tex.state === 'running');
                    const stateTxt = liveT ? t('chat.parsing', '解析中…') : (tex ? (tex.state === 'running' ? t('chat.running', '执行中…') : (tex.state ===
                        'error' ? t('chat.execError', '执行出错') : t('chat.done', '已完成'))) : t('chat.called', '已调用'));
                    const openT = e._toolOpen !== undefined ? !!e._toolOpen : !!running;
                    // 终端调用判定: ①JSON声明terminal ②直达语法(参数即代码) ③结果带终端签名 —— 三种形态都进黑色代码框
                    const argStr = (a2.toolArg || (tex && tex.arg)) || t('card.none', '（无）');
                    const tOut0 = (tex && tex.result) || '';
                    /* 终端判定以回执签名为准(exit_code 是 terminal 独有字段):
                       ① JSON写terminal ②直达语法(参数即代码) ③任何形态只要回执是终端回执 —— 都进黑色代码框 */
                    let isTermCall = /"tool"\s*:\s*"terminal"/.test(argStr);
                    try {
                        const oj0 = JSON.parse(tOut0);
                        if (oj0 && typeof oj0 === 'object' && ('exit_code' in oj0)) isTermCall = true;
                    } catch (_) {}
                    let tbodyHtml;
                    if (isTermCall) {
                        let tShell = '',
                            tCode = argStr,
                            tOut = tOut0,
                            tMeta = '',
                            tRender = '';
                        try {
                            const rj = JSON.parse(argStr);
                            const p = rj.params || {};
                            if (rj.tool === 'terminal') {
                                tShell = p.shell || '';
                                tCode = p.code || argStr;
                            }
                        } catch (_) {}
                        /* 直达语法: 从终端回执JSON补 shell */
                        try {
                            const oj0 = JSON.parse(tOut);
                            if (oj0 && typeof oj0 === 'object' && ('exit_code' in oj0) && !tShell) {
                                tShell = oj0.shell || '';
                            }
                        } catch (_) {}
                        try {
                            const oj = JSON.parse(tOut);
                            if (oj && typeof oj === 'object') {
                                const raw = (oj.output != null ? oj.output : '');
                                tMeta = 'exit=' + oj.exit_code + ' · ' + (oj.duration_ms || 0) + 'ms' +
                                    (oj.truncated ? t('card.truncated', ' · 已截断(可用 exec_history 找回完整输出)') : '');
                                const rk = String(oj.render || '').toLowerCase();
                                if (rk === 'svg') {
                                    /* <img> 容器渲染: 浏览器对 <img> 内 SVG 不执行脚本, 天然免疫XSS */
                                    tRender = '<div class="term-render"><img src="data:image/svg+xml;utf8,' +
 encodeURIComponent(raw) + '" alt="SVG产物"></div>';
                                    tOut = t('card.svgRendered', '(SVG 产物已渲染 · 原始 {n} 字)').replace('{n}', raw.length);
                                } else if (/^(png|jpg|jpeg|gif|webp)$/.test(rk)) {
                                    tRender = '<div class="term-render"><img src="data:image/' + rk + ';base64,' +
 encodeURIComponent(raw.trim()) + '" alt="图片产物"></div>';
                                    tOut = t('card.imgRendered', '(图片产物已渲染 · base64 {n} 字符)').replace('{n}', raw.length);
                                } else if (rk === 'md') {
                                    tRender = '<div class="term-render md">' + miniMd(raw) + '</div>';
                                    tOut = t('card.mdRendered', '(Markdown 产物已渲染 · 原始 {n} 字)').replace('{n}', raw.length);
                                } else if (rk === 'json') {
                                    try { tOut = JSON.stringify(JSON.parse(raw), null, 2); }
                                    catch (_) { tOut = raw; }
                                } else {
                                    tOut = raw || JSON.stringify(oj, null, 2);
                                }
                            }
                        } catch (_) {}
                        tbodyHtml = '<div class="term-call">' +
                            '<div class="term-head"> ' + t('card.termCall', '终端调用') + ' · ' + esc(tShell || 'shell') +
                            ' <span class="term-state">' + esc(stateTxt) + '</span></div>' +
                            '<pre class="term-code">' + esc(tCode) + '</pre>' +
                            tRender +
                            (tOut ? '<div class="term-out-label">' + t('card.termOut', '终端回应') + (tMeta ? ' · ' + esc(tMeta) : '') +
                                '</div><pre class="term-out">' + esc(tOut) + '</pre>' : '') +
                            '</div>';
                    } else {
                        tbodyHtml = toolStepRowHtml({ _toolExec: { name: toolName, arg: argStr, state: tex ? tex.state : 'done', result: (tex && tex.result) || tOut0 || '' } });
                    }
                    toolHtml = '<div class="think-panel tool-panel' + (running ? ' live' : '') + '">' +
                        '<div class="think-head" data-act="tool" data-ei="' + ei + '"> ' + t('chat.toolExec', '工具执行') + ' · ' + esc(toolName) +
                        '<span class="think-caret">' + (openT ? '▾' : '▸') + '</span></div>' +
                        (openT ? '<div class="think-body" data-ei="' + ei + '">' + tbodyHtml + '</div>' : '') +
                        '</div>';
                }
            }
            /* Claude Code 式工具折叠组：主气泡只留最终结果；折叠卡内为干净的工具时间线（名称+参数摘要+状态+<pre>输入输出），
               绝不渲染模型中间思考或原始协议文本。 */
            let sumHtml = '';
            if (isA2AI && e._a2toolCount > 0) {
                const openS = e._toolSumOpen === true;
                let sumBody = '';
                if (openS) {
                    const mids = (ss.log || []).filter(x => x._a2mid && x.round === e.round &&
                        x.speaker === e.speaker && x._toolExec);
                    sumBody = mids.map(x => toolStepRowHtml(x)).join('') ||
                        '<div class="tool-empty">' + esc(t('chat.noMidSteps', '（无工具执行记录）')) + '</div>';
                }
                sumHtml = '<div class="think-panel sum-panel">' +
                    '<div class="think-head" data-act="toolsum" data-ei="' + ei + '"> ' + t('chat.toolCount', '调用了 {n} 次工具').replace('{n}', e._a2toolCount) +
                    '<span class="think-caret">' + (openS ? '▾' : '▸') + '</span></div>' +
                    (openS ? '<div class="sum-body">' + sumBody + '</div>' : '') +
                    '</div>';
            }
            const showBubble = !isA2AI || !!bubbleContent || !!e._streaming || !!(e._error || e.error);
            const bubble = showBubble ? '<div class="bubble' + ((e._error || e.error) ? ' err' : '') + '">' + bubbleContent + '</div>' : '';
            if (isA2AI && !isUser && !e._streaming && !bubble && !thinkHtml && !sumHtml && !toolHtml && !(e._error || e.error)) {
                /* 不渲染只有名字没有任何内容的空壳 AI 条目 */
                div.style.display = 'none';
                return div;
            }
            const avatar = avatarHtml(ss, e.speaker, isUser);
            div.innerHTML = avatar + '<div class="bubble-wrap">' + meta + thinkHtml + sumHtml + toolHtml +
                bubble + '</div>';
            return div;
        }

        function memberColor(ss, label) {
            const m = ss.members.find(x => x.label === label);
            return m ? m.color : '#8e8e93';
        }

        function renderChat() { renderChatOnly(); }

        function renderHeader() {
            const ss = SESS();
            if ($('groupName').value !== ss.name) $('groupName').value = ss.name;
            $('inpMsg').placeholder = t('composer.phShort', '输入消息…');
            const _ico = name => '<img class="mode-ico" src="img/' + name + '" alt="">';
            if (ss.mode === 'agent') {
                $('roundBadge').innerHTML = _ico('icon-agent.png') + 'Agent';
            } else if (ss.mode === 'agent2') {
                $('roundBadge').innerHTML = _ico('icon-agent2.png') + 'Agent-2';
            } else {
                $('roundBadge').innerHTML = _ico('icon-chat.png') + t('header.roundN', '第 {n} 轮').replace('{n}', ss.currentRound);
            }
            const done = ss.currentRound - 1;
            $('syncStatus').textContent = S.running ?
                (ss.mode === 'agent' ? t('header.agentThinking', 'Agent 思考中…') : (ss.mode === 'agent2' ? t('header.a2Replying', 'Agent-2 应答中…') : t('header.roundRunning', '第 {n} 轮进行中… 等待 {p} 位成员').replace('{n}', ss.currentRound).replace('{p}', S.pending.length))) :
                (done === 0 ? t('header.notStarted', '尚未开始') : t('header.syncedTo', '✓ 已同步至第 {n} 轮').replace('{n}', done));
        }

        /* ================= 更多设置 → AI 工具（全局工具开关） =================
           列出 AI 能调用的所有工具，默认全部启用；取消勾选即禁用，
           AI 调用被禁用的工具时收到 "Tool disabled" 结果。设置保存在 frontend_config.json，
           对全部 Agent / Agent-2 会话全局生效（不随会话或用户名档案变化）。 */
        const AI_TOOL_GROUPS = [
            { cat: 'term', titleKey: 'tools.catTerm', zh: '通用终端（最高权限，直接操作本机）' },
            { cat: 'core', titleKey: 'tools.catCore', zh: '本机能力（受限封装）' },
            { cat: 'app', titleKey: 'tools.catApp', zh: '浏览器与记忆' }
        ];
        let _agentToolsSettingsWired = false;
        function renderAgentToolsSettings() {
            const pane = $('mwTools');
            if (!pane) return;
            try {
                _renderAgentToolsSettingsInner(pane);
            } catch (e) {
                pane.innerHTML = '<div class="hint" style="color:#FF453A;">' + t('tools.renderError', 'AI 工具列表渲染失败：') + esc(String(e && e.message || e)) + '</div>';
            }
        }
        let _mcpToolsInitTried = false;
        function _renderAgentToolsSettingsInner(pane) {
            const mcpDefs = (typeof mcpToolDefs === 'function') ? mcpToolDefs() : [];
            const enabledCount = AGENT_TOOLS.filter(t => toolEnabled(t.id)).length;
            let html = '<div class="hint" style="margin:2px 0 10px;">' +
                t('tools.intro1', '这里列出 AI 能调用的所有工具，调整对<b>全部 Agent 会话</b>全局生效，并保存到本机 frontend_config.json。<br>默认全部启用；取消勾选即禁用——AI 调用被禁用的工具时会收到「该工具已被用户禁用」的结果。当前启用 {on} / {total}。').replace('{on}', enabledCount).replace('{total}', AGENT_TOOLS.length) + '</div>';
            for (const g of AI_TOOL_GROUPS) {
                const tools = AGENT_TOOLS.filter(t => t.cat === g.cat);
                if (!tools.length) continue;
                html += '<div class="swrow" style="margin-top:6px;"><span><b>' + t(g.titleKey, g.zh) + '</b></span></div>' +
                    '<div class="toolgrid" style="margin-bottom:8px;">' + tools.map(tool =>
                        '<label><input type="checkbox" data-aitid="' + tool.id + '"' + (toolEnabled(tool.id) ? ' checked' : '') +
                        '><span><b>' + esc(t('tools.name.' + tool.id, tool.name)) + '</b><span>' + esc(t('tools.desc.' + tool.id, tool.desc)) + '</span></span></label>'
                    ).join('') + '</div>';
            }
            if (mcpDefs.length) {
                html += '<div class="swrow" style="margin-top:6px;"><span><b>' + esc(t('mcp.groupTools', 'MCP 外部工具')) + ' (' + mcpDefs.length + ')</b></span></div>' +
                    '<div class="toolgrid" style="margin-bottom:8px;">' + mcpDefs.map(tool =>
                        '<label><input type="checkbox" data-aitid="' + esc(tool.id) + '"' + (toolEnabled(tool.id) ? ' checked' : '') +
                        '><span><b>' + esc(tool.mcpServer + ' · ' + tool.mcpTool) + '</b><span>' + esc(tool.desc) + '</span></span></label>'
                    ).join('') + '</div>';
            }
            const initServersText = (window._mcpUiText != null) ? window._mcpUiText : JSON.stringify({ mcpServers: {} }, null, 2);
            html += '<div class="swrow" style="margin-top:12px;"><span><b>' + esc(t('mcp.cfgTitle', 'MCP 服务器（原生兼容 mcpServers 配置）')) + '</b></span></div>' +
                '<div style="background:var(--surface,#fff);border:1px solid var(--line);border-radius:12px;padding:12px 14px;margin-bottom:10px;">' +
                '<div class="hint" style="margin-bottom:8px;line-height:1.6;">' + esc(t('mcp.cfgDesc', '直接粘贴 mcpServers JSON 配置')) + '</div>' +
                '<textarea id="taMcpServers" class="mcp-json-editor" rows="6" spellcheck="false" style="width:100%;box-sizing:border-box;resize:vertical;">' + esc(initServersText) + '</textarea>' +
                '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;align-items:center;">' +
                '<button type="button" class="btn-blue pill" id="btnMcpSaveReload" style="font-size:12px;padding:6px 14px;">' + esc(t('mcp.saveBtn', '保存并连接 MCP')) + '</button>' +
                '<button type="button" class="btn-gray pill" id="btnMcpRefreshTools" style="font-size:12px;padding:6px 14px;background:var(--bgGray,#f2f4f8);border:1px solid var(--line);">' + esc(t('mcp.refreshBtn', '重新发现工具')) + '</button></div>' +
                '<div id="mcpServerStatus" class="hint" style="margin-top:8px;line-height:1.6;">' + mcpStatusHtml(window.MCP_STATE ? window.MCP_STATE.status : []) + '</div>' +
                '</div>';
            html += '<div class="hint">' + t('tools.securityHint', '终端安全档位、审查策略等安全设置见「 安全设置」页。') + '</div>';
            pane.innerHTML = html;
            if (!_agentToolsSettingsWired) {
                _agentToolsSettingsWired = true;
                pane.addEventListener('change', (ev) => {
                    const ck = ev.target && ev.target.matches && ev.target.matches('input[data-aitid]') ? ev.target : null;
                    if (!ck) return;
                    if (!S.agentTools || typeof S.agentTools !== 'object') S.agentTools = {};
                    if (ck.checked) delete S.agentTools[ck.dataset.aitid];   // 缺省=true，只记录显式禁用
                    else S.agentTools[ck.dataset.aitid] = false;
                    save(true);
                    renderAgentToolsSettings();   // 刷新头部启用计数
                });
                pane.addEventListener('input', (ev) => {
                    if (ev.target && ev.target.id === 'taMcpServers') window._mcpUiText = ev.target.value;
                });
                pane.addEventListener('click', async (ev) => {
                    const b1 = ev.target && ev.target.closest && ev.target.closest('#btnMcpSaveReload');
                    const b2 = ev.target && ev.target.closest && ev.target.closest('#btnMcpRefreshTools');
                    if (b1) { await mcpSaveFromUi(); }
                    else if (b2) { await mcpRefreshFromUi(); }
                });
            }
            if (!window._mcpCfgLoaded && typeof mcpLoadConfigIntoUi === 'function') {
                mcpLoadConfigIntoUi().catch(() => {});
            }
            if (!_mcpToolsInitTried && typeof refreshMcpTools === 'function') {
                _mcpToolsInitTried = true;
                refreshMcpTools(false).then(() => {
                    if ($('mwTools') && window.MCP_STATE.tools.length) renderAgentToolsSettings();
                }).catch(() => {});
            }
        }

        function renderStats() {
            const ss = SESS();
            const upto = ss.summary ? ss.summary.upto : 0;
            const verbatim = Math.max(0, (ss.currentRound - 1) - upto);

            const en = ss.members.filter(m => m.enabled);
            const nb = en.filter(m => (m.provider || 'bailian') === 'bailian').length;
            const mix = [];
            if (nb) mix.push(t('stats.bailianMix', '百炼×{n}').replace('{n}', nb));
            if (en.length - nb) mix.push('DeepSeek×' + (en.length - nb));
            const _taskModeNames = { auto: t('task.modeAutoShort', '按需'), on: t('task.modeOnShort', '强制'), off: t('task.modeOffShort', '已关闭') };
            let extra = '';
            if (ss.mode === 'agent2') {
                extra = '\n ' + t('stats.scratch', '滚动暂存：{n} chars', ) .replace('{n}', ss.scratch.length) + ', ' + t('stats.toolsEnabled', '工具：{n} 个启用').replace('{n}', agent2ToolDefs(ss).filter(t => t.cat !== 'mcp').length) +
                    (ss._agentDataAt ? t('stats.agentDataSaved', ' · 已存 agent-data') : '') +
                    ((ss.uploads || []).length ? t('stats.uploaded', ' · 已上传：{n} 个').replace('{n}', ss.uploads.length) : '');
            }
            if (ss.mode === 'agent') {
                const pb = detectPlaybook(ss);
                const tl = ss.taskList || [],
                    tdone = tl.filter(t => t.done).length,
                    tcross = tl.filter(t => !t.done && t.crossed).length;
                extra = '\n ' + t('stats.scratchMemo', '滚动暂存：{s} chars, 专用暂存：{m} 条').replace('{s}', ss.scratch.length).replace('{m}', (ss.memo || []).length) +
                    ' · ' + t('stats.toolsEnabled', '工具：{n} 个启用').replace('{n}', AGENT_TOOLS.filter(t => toolEnabled(t.id)).length) +
                    '\n' + t('stats.taskList', '任务清单：') + (tl.length ? '' + tdone + ' · ' + tcross + ' · ' + t('stats.taskTotal', '共{n}项').replace('{n}', tl.length) : t('stats.taskNone', '未建立')) + '（' + _taskModeNames[ss.taskMode || 'auto'] + '）' +
                    ' · ' + t('stats.playbook', '工作文档：') + (pb ? pb.icon + ' ' + pb.name : t('stats.playbookNone', '未匹配')) +
                    ((ss.uploads || []).length ? t('stats.uploaded', ' · 已上传：{n} 个').replace('{n}', ss.uploads.length) : '');
            }
            const totalTokens = ss.stats.prompt + ss.stats.completion;

            /* ===== 上下文仪表盘（照搬 llama.cpp context-stats.svelte.ts 的 ContextGauge）=====
               currentRead=lastUsage.in（prompt_tokens 实读）· currentOutput=lastUsage.out（completion_tokens）
               contextUsed=read+output · contextTotal=settings.ctxSize（0=未知，退化为无百分比条）
               cumulativeRead/Output=stats.prompt/completion（存量数据零迁移） */
            const lu = ss._lastUsage || null;
            const curRead = lu ? lu.in : 0;
            const curOut = lu ? lu.out : 0;
            const ctxSize = S.settings.ctxSize || 0;
            const used = curRead + curOut;
            const _f = n => n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : String(n);
            let gauge;
            if (ctxSize > 0) {
                const pct = Math.min(100, Math.round(used / ctxSize * 100));
                const fill = Math.round(pct / 10);
                gauge = '<span title="context used / model context size"> ' + t('stats.gauge', '上下文 [{bar}] {used}/{total} ({pct}%) · 可用 {free}').replace('{bar}', '▓'.repeat(fill) + '░'.repeat(10 - fill)).replace('{used}', _f(used)).replace('{total}', _f(ctxSize)).replace('{pct}', pct).replace('{free}', _f(Math.max(0, ctxSize - used))) + '</span>';
            } else {
                gauge = '<span title="' + t('stats.gaugeNoLimitTitle', '在 AI 设置里填模型上下文上限可显示百分比') + '"> ' + t('stats.gaugeNoLimit', '上下文已用 {n} tokens（未设上限）').replace('{n}', _f(used)) + '</span>';
            }
            const sendEst = lu
                ? '<span title="' + t('stats.sendEstTitle', '下次发送估计 = 上次实读 prompt_tokens；新增消息会在此基础上增加') + '"> ' + t('stats.sendEst', '本次读取 {in} · 输出 {out} tokens').replace('{in}', curRead.toLocaleString()).replace('{out}', curOut.toLocaleString()) + (lu.est ? '（' + t('stats.estTag', '估算') + '）' : '（' + t('stats.realTag', '实测') + '）') + '</span>'
                : '<span title="' + t('stats.noUsageTitle', '完成一次 AI 回复后显示真实 token 数') + '"> ' + t('stats.noUsage', '尚未调用，暂无实读数据') + '</span>';
            // 使用 innerHTML 以支持内联按钮
            const _statsHtml =
                ' ' + t('stats.ctxLine', '上下文：原文 {n} 轮{s}').replace('{n}', verbatim).replace('{s}', ss.summary ? (ss.summary.trimmed ? (ss.summary.tokenMode ? t('stats.tokenTrimmed', '（第1~{upto}轮已折叠 · 第三模式）').replace('{upto}', upto) : t('stats.trimmed', '（第1~{upto}轮已丢弃 · 第二模式）').replace('{upto}', upto)) : t('stats.withSummary', ' + 纪要({n}字)').replace('{n}', ss.summary.text.length)) : t('stats.noSummary', '（无纪要）')) +
                '\n' + gauge +
                '\n' + sendEst + '（' + t('stats.started', '已启动 {n} 位：{mix}').replace('{n}', en.length).replace('{mix}', mix.join(' · ') || t('stats.none', '无')) + '）' +
                '\n ' + t('stats.total', '本会话累计：{calls} 次调用 · 总消耗 {tokens} tokens（读 {pin} + 写 {pout}）')
                    .replace('{calls}', ss.stats.calls).replace('{tokens}', totalTokens)
                    .replace('{pin}', ss.stats.prompt).replace('{pout}', ss.stats.completion) +
                '<button class="reset-stat-btn" onclick="resetStats()" title="' + t('stats.resetTitle', '重置当前会话的Token消耗与调用次数统计') + '">' + t('stats.reset', '重置') + '</button>' +
                extra;
            const _csEl = $('ctxStats');
            if (_csEl && renderStats._lastHtml !== _statsHtml) {
                renderStats._lastHtml = _statsHtml;
                _csEl.innerHTML = _statsHtml;
            }
            updateTokenModeProgress(ss);
        }

        function updateTokenModeProgress(ss) {
            const el = $('tokenModeProgress');
            ss = ss || SESS();
            const lab = $('tokenSliderValLab');
            if (lab) {
                const v = Math.max(8192, Math.min(2097152, Number(S.settings.tokenBudget) || 32768));
                const pos = $('inpTokenSlider') ? $('inpTokenSlider').value : tokenValueToSlider(v);
                lab.textContent = Number(pos) + '% · ' + v.toLocaleString();
            }
            if (!el) return;
            if (!S.settings.tokenMode || !ss || !ss.stats || typeof mode3Snapshot !== 'function') { el.textContent = ''; return; }
            const m = mode3Snapshot(ss);
            el.textContent = t('ctx.tokenProgress2', '当前上下文约 {u} / 预算 {b} tokens，剩余额度 {r}（{p}%）；预计下轮需约 {e} tokens（近 {n} 轮均值）。触发规则：剩余 < 预计下轮消耗【优先】或 剩余 ≤ {x}%。')
                .replace('{u}', m.ctxUsed.toLocaleString()).replace('{b}', m.budget.toLocaleString())
                .replace('{r}', m.remaining.toLocaleString()).replace('{p}', m.remainPct.toFixed(1))
                .replace('{e}', m.pred.expectedNext.toLocaleString()).replace('{n}', m.pred.samples).replace('{x}', m.xPct);
        }

        /* ---------- 重置统计信息 ---------- */
        function resetStats() {
            const ss = SESS();
            ss.stats.calls = 0;
            ss.stats.prompt = 0;
            ss.stats.completion = 0;
            save();
            renderStats(); // 只刷新统计区域，更轻量
            // 同时刷新一下 header 中的轮次显示（但统计重置不影响轮次，无需额外操作）
            // 如果希望完全刷新，可调用 renderAll()，但 renderStats 已够
        }

        function renderMembers() {
            const ss = SESS();
            const box = $('memberList');
            box.innerHTML = '';
            ss.members.forEach(m => {
                const prov = m.provider || 'bailian';
                const think = m.thinking || 'auto';
                const div = document.createElement('div');
                div.className = 'member';
                div.style.borderLeftColor = m.color;
                div.innerHTML =
                    '<div class="mrow">' +
                    '<span class="avatar" style="background:' + m.color + '">' + esc(avatarText(m.label)) + '</span>' +
                    '<input class="mname" value="' + esc(m.label) + '">' +
                    roleBadge(m) +
                    ((ss.kicked || []).indexOf(m.label) >= 0 ? '<span title="' + t('members.kicked', '已被踢出（永久禁言，等待 recovery）') + '" style="margin-left:4px;cursor:default"></span>' :
                        ((ss.bans || []).indexOf(m.label) >= 0 ? '<span title="' + t('members.banned', '禁言中') + '" style="margin-left:4px;cursor:default"></span>' : '')) +
                    '</div>' +
                    '<div class="mprovrow">' +
                    '<select class="mprov">' +
                    '<option value="bailian"' + (prov === 'bailian' ? ' selected' : '') + '>' + t('api.bailian', '阿里云百炼') + '</option>' +
                    '<option value="deepseek"' + (prov === 'deepseek' ? ' selected' : '') + '>DeepSeek</option>' +
                    '<option value="llama"' + (prov === 'llama' ? ' selected' : '') + '>' + t('api.llamaLocal', 'llama.cpp（本地）') + '</option>' +
                    '</select>' +
                    '<input class="mmodel" type="text" value="' + esc(m.model) + '" placeholder="' + t('members.modelId', '模型 ID') + '">' +
                    '</div>' +
                    '<div class="llnote" style="font-size:12px;color:#8a919c;min-height:16px"></div>' +
                    '<div class="mprovrow">' +
                    '<span class="tlab">' + t('members.thinking', '思考模式') + '</span>' +
                    '<select class="mthink">' +
                    '<option value="auto"' + (think === 'auto' ? ' selected' : '') + '>' + t('members.thinkAuto', '跟随模型') + '</option>' +
                    '<option value="on"' + (think === 'on' ? ' selected' : '') + '>' + t('common.on', '开启') + '</option>' +
                    '<option value="off"' + (think === 'off' ? ' selected' : '') + '>' + t('common.off', '关闭') + '</option>' +
                    '</select>' +
                    '</div>' +
                    '<textarea class="mpersona" rows="2" placeholder="' + (m.role === 'chat' ? t('members.personaChat', '人设（可选）') :
 t('members.personaRole', '职责描述（可选）')) + '">' + esc(m.persona) + '</textarea>' +
                    '<div class="swrow" style="margin-top:8px;">' +
                    '<span>' + (ss.mode === 'agent2' ? (m.role === 'lead' ? t('members.a2LeadToggle', '随「进行一轮」应答') : t('members.a2MemberToggle', '可被 /chat 召唤')) :
                        t('members.speakToggle', '参与本轮发言')) + '<div class="sub">' + (ss.mode === 'agent2' ? (m.role === 'lead' ?
                            t('members.a2LeadSub', '主 AI 由「▶ 进行一轮」触发') : t('members.a2MemberSub', '关闭后 /chat 无法召唤该成员')) : t('members.speakSub', '关闭后该成员将跳过本轮')) +
                    '</div></span>' +
                    '<label class="ioswitch"><input type="checkbox" class="mon"' + (m.enabled ? ' checked' : '') +
                    '><span class="tr"></span></label>' +
                    '</div>' +
                    '<button class="mdel"> ' + t('members.delete', '删除成员') + '</button>';
                const modelInput = div.querySelector('.mmodel');
                modelInput.setAttribute('list', prov === 'deepseek' ? 'modelListDeepseek' : 'modelListBailian');
                div.querySelector('.mname').addEventListener('change', ev => {
                    m.label = ev.target.value.trim() || m.label;
                    save();
                    renderAll();
                });
                div.querySelector('.mon').addEventListener('change', ev => {
                    m.enabled = ev.target.checked;
                    save();
                    renderAll();
                });
                div.querySelector('.mprov').addEventListener('change', ev => {
                    m.provider = ev.target.value;
                    m.model = PROV_DEFAULT_MODEL[m.provider];
                    save();
                    renderAll();
                    if (m.provider === 'llama') {
                        const _card = ev.target.closest('.mem-card') || document;
                        detectLlamaModel(_card.querySelector('.mmodel'), _card.querySelector('.llnote'));
                    }
                });
                div.querySelector('.mthink').addEventListener('change', ev => {
                    m.thinking = ev.target.value;
                    save();
                });
                modelInput.addEventListener('change', ev => {
                    m.model = ev.target.value.trim();
                    save();
                    renderStats();
                });
                div.querySelector('.mpersona').addEventListener('change', ev => {
                    m.persona = ev.target.value.trim();
                    save();
                });
                div.querySelector('.mdel').addEventListener('click', () => {
                    if ((ss.mode === 'agent' || ss.mode === 'agent2') && m.role === 'lead') {
                        alert(t('members.leadUndeletable', '主对话 AI 不可删除（{mode} 模式必需）').replace('{mode}', ss.mode === 'agent2' ? 'Agent-2' : 'Agent'));
                        return;
                    }
                    if (!confirm(t('members.removeConfirm', '把 {name} 移出？（其历史发言保留在共享记录中）').replace('{name}', m.label))) return;
                    ss.members = ss.members.filter(x => x.id !== m.id);
                    save();
                    renderAll();
                });
                box.appendChild(div);
            });
            $('btnAdd').style.display = ((ss.mode === 'agent' && ss.members.filter(m => m.role === 'worker').length >=
                    4) || (ss.mode === 'agent2' && ss.members.length >= 5)) ? 'none' : '';
        }

        function roleBadge(m) {
            if (m.role === 'lead') return '<span style="font-size:10px;background:var(--tint);color:#fff;border-radius:6px;padding:1px 6px;">' + t('members.roleLead', '主对话') + '</span>';
            if (m.role === 'worker') return '<span style="font-size:10px;background:#FF9F0A;color:#fff;border-radius:6px;padding:1px 6px;">' + t('members.roleWorker', '工作') + '</span>';
            return '';
        }

        function renderSessions() {
            const box = $('sessList');
            box.innerHTML = '';
            [...S.sessions].sort((a, b) => b.created - a.created).forEach(ss => {
                const div = document.createElement('div');
                div.className = 'sess' + (ss.id === S.cur ? ' cur' : '');
                const d = new Date(ss.created);
                div.innerHTML = '<span style="font-size:16px;">' + (ss.mode === 'agent' ? '<img class="ico-line" src="img/icon-agent.png" alt="" style="width:16px;height:16px;vertical-align:-3px;">' : (ss.mode ===
                        'agent2' ? '<img class="ico-line" src="img/icon-agent2.png" alt="" style="width:16px;height:16px;vertical-align:-3px;">' : '<img class="ico-line" src="img/chat_icon_icon.png" alt="" style="width:16px;height:16px;vertical-align:-3px;">')) + '</span>' +
                    '<div style="flex:1;min-width:0;"><div class="sname">' + esc(ss.name) + '</div>' +
                    '<div class="smeta">' + (d.getMonth() + 1) + '/' + d.getDate() + ' · ' + t('sess.roundMembers', '第{r}轮 · {n}成员').replace('{r}', ss.currentRound).replace('{n}', ss.members.length) + '</div></div>' +
                    (S.sessions.length > 1 ? '<button class="sdel">' + t('sess.del', '删') + '</button>' : '');
                div.addEventListener('click', async ev => {
                    if (ev.target.classList.contains('sdel')) return;
                    if (S.running) { alert(t('chat.roundBusy', '当前轮次进行中，请稍候')); return; }
                    if (ss._backendOnly || ss._loaded === false) {
                        if (!backendStateReady) {
                            alert(t('sess.waitBackend', '该会话完整记录只保存在本机 codechat 目录，请等待后端连接与数据初始化完成。'));
                            return;
                        }
                        if (!(await loadBackendSession(ss, false))) return;
                    }
                    S.cur = ss.id;
                    forceStickBottom = true;
                    chatStick = true;
                    save();
                    renderAll();
                });
                const del = div.querySelector('.sdel');
                if (del) del.addEventListener('click', async () => {
                    if (S.running) { alert(t('chat.roundBusy', '当前轮次进行中，请稍候')); return; }
                    if (!confirm(t('sess.delConfirm', '删除会话「{name}」？本机聊天、执行记录与上传文件均不可恢复').replace('{name}', ss.name))) return;
                    if (!backendStateReady) { alert(t('sess.backendNotReady', '后端未就绪，未删除任何数据。')); return; }
                    del.disabled = true;
                    try {
                        if (!(await flushSave())) throw new Error(t('sess.unsavedBeforeDel', '删除前有未保存的数据，请先重试保存'));
                        await coreApi('/api/codechat/delete', { id: ss.id });
                        _sessionRevisions.delete(ss.id);
                        _savedSessionRevisions.delete(ss.id);
                        S.sessions = S.sessions.filter(x => x.id !== ss.id);
                        if (S.cur === ss.id) S.cur = S.sessions[0].id;
                        forceStickBottom = true;
                        chatStick = true;
                        save();
                        renderAll();
                    } catch (e) {
                        del.disabled = false;
                        alert(t('sess.delFailed', '删除失败：{msg}\n\n会话仍保留，请稍后重试。').replace('{msg}', e.message));
                    }
                });
                box.appendChild(div);
            });
        }

        function renderBtns() {
            const ss = SESS();
            const isAgent = !!ss && (ss.mode === 'agent' || ss.mode === 'agent2');
            const bgBusy = !!(window._bgSessionBusy && ss && window._bgSessionBusy[ss.id]);
            const busy = S.running || S.autoLeft !== 0 || bgBusy;
            $('btnRound').disabled = busy;
            /* Agent 模式下「连续进行」直接禁用：任务清单有未了结项时，
               系统会在每轮 AI 回复完成后自动推进（直到全部打勾或打叉），无需手动连续 */
            /* Agent-2 半自动化（单轮内工具 loop + 护栏自动续轮): 连续进行按钮无意义，直接隐藏 */
            const hideAuto = ss.mode === 'agent2';
            $('btnAuto').style.display = hideAuto ? 'none' : '';
            $('inpAutoN').style.display = hideAuto ? 'none' : '';
            $('btnAuto').disabled = busy || isAgent;
            $('btnAuto').textContent = S.autoLeft > 0 ? t('chat.autoLeft', '连续中(剩{n})').replace('{n}', S.autoLeft) : (S.autoLeft === -1 ?
                t('chat.autoRunning', '连续中…') : t('chat.autoRun', '连续进行'));
            $('btnAuto').title = isAgent ? (ss.mode === 'agent2' ?
                t('chat.autoTitleA2', 'Agent-2 模式下由 user 发言与 /chat 指令驱动，无需连续进行') :
                t('chat.autoTitleAgent', 'Agent 模式下不可用：任务清单存在未完成项时，系统会在每轮 AI 回复完成后自动推进，直到全部打勾 或打叉 ')) :
                '';
            $('inpAutoN').disabled = busy || isAgent;
            $('inpAutoN').title = isAgent ? (ss.mode === 'agent2' ? t('chat.autoNTitleA2', 'Agent-2 模式不适用连续轮数') :
                t('chat.autoNTitleAgent', 'Agent 模式下连续轮数不适用（由任务清单自动驱动）')) : t('composer.autoNTitle', '连续轮数');
            /* Agent 连续模式 autoLeft === -1 时停止按钮同样可用（修复原先恒禁用的问题） */
            $('btnStop').disabled = !(S.running || S.autoLeft !== 0 || bgBusy);
        }

        function renderOrchestration() {
            const ss = SESS();
            if ($('inpProgram').value !== (ss.program || '')) $('inpProgram').value = ss.program || '';
            /* 可编程编排仅 Chat 群聊模式可用 */
            const isChat = ss.mode === 'group';
            $('inpProgram').disabled = !isChat;
            $('orchModeHint').style.display = isChat ? 'none' : '';
        }
