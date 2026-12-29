        /* ---------------- 上下文整理 ---------------- */
        function ctxTotalConsumed(ss) {
            const st = (ss && ss.stats) || {};
            return Math.max(0, Number(st.prompt) || 0) + Math.max(0, Number(st.completion) || 0);
        }

        /* 模式三非线性滑条映射：p∈[0,100]（默认 30%）
           0~30%: 8,192→32,768（斜率 81,920）；30~80%: 32,768→1,048,576（斜率 2,031,616）；
           80~90%: 1,048,576→1,835,008（斜率 7,864,320，最陡）；90~100%: 1,835,008→2,097,152（斜率 2,621,440，单调递增收于 2M） */
        function tokenSliderToValue(pos) {
            const p = Math.max(0, Math.min(100, Number(pos) || 0)) / 100;
            let v;
            if (p <= 0.30) v = 8192 + (p / 0.30) * (32768 - 8192);
            else if (p <= 0.80) v = 32768 + ((p - 0.30) / 0.50) * (1048576 - 32768);
            else if (p <= 0.90) v = 1048576 + ((p - 0.80) / 0.10) * (1835008 - 1048576);
            else v = 1835008 + ((p - 0.90) / 0.10) * (2097152 - 1835008);
            return Math.round(v);
        }
        function tokenValueToSlider(val) {
            const v = Math.max(8192, Math.min(2097152, Number(val) || 32768));
            let p;
            if (v <= 32768) p = (v - 8192) / (32768 - 8192) * 0.30;
            else if (v <= 1048576) p = 0.30 + (v - 32768) / (1048576 - 32768) * 0.50;
            else if (v <= 1835008) p = 0.80 + (v - 1048576) / (1835008 - 1048576) * 0.10;
            else p = 0.90 + (v - 1835008) / (2097152 - 1835008) * 0.10;
            return Math.max(0, Math.min(100, Math.round(p * 100)));
        }

        /* 当前上下文已占用 tokens（优先用最近一次真实 prompt_tokens，缺失时按可见上下文字符估算） */
        function ctxUsedTokens(ss) {
            const lu = ss && ss._lastUsage;
            if (lu && Number(lu.in) > 0) return Math.round(Number(lu.in));
            const chars = String(typeof contextText === 'function' ? contextText(ss) : '').length;
            return Math.round(chars / 3);
        }

        /* 往期轮次预测：滚动窗口（最近 20 轮）的「平均每轮模型调用次数 × (总消耗 tokens / 总调用次数)」 */
        function mode3Prediction(ss) {
            const arr = Array.isArray(ss.ctxRoundStats) ? ss.ctxRoundStats : [];
            if (!arr.length) return { expectedNext: 0, avgCalls: 0, avgPerCall: 0, samples: 0 };
            let sumC = 0, sumT = 0;
            for (const r of arr) { sumC += Number(r.c) || 0; sumT += Number(r.t) || 0; }
            const n = arr.length;
            const avgCalls = sumC / n;
            const avgPerCall = sumC > 0 ? sumT / sumC : 0;
            return { expectedNext: Math.round(avgCalls * avgPerCall), avgCalls, avgPerCall, samples: n };
        }

        function mode3Snapshot(ss) {
            const budget = Math.max(8192, Math.min(2097152, Number(S.settings.tokenBudget) || 32768));
            const xPct = Math.max(1, Math.min(50, Number(S.settings.tokenRemainPct) || 10));
            const ctxUsed = ctxUsedTokens(ss);
            const remaining = Math.max(0, budget - ctxUsed);
            const remainPct = budget > 0 ? remaining / budget * 100 : 100;
            const pred = mode3Prediction(ss);
            return { budget, xPct, ctxUsed, remaining, remainPct, pred };
        }

        async function maybeAutoSummarize(manual) {
            const ss = SESS();
            const lastSynced = ss.currentRound - 1;
            const upto = ss.summary ? ss.summary.upto : 0;
            /* 第三模式：剩余额度 x% 触发 + 高优先级往期调用预测触发（预计下轮消耗 > 剩余额度即提前整理） */
            if (S.settings.tokenMode) {
                const curC = Number(ss.stats && ss.stats.calls) || 0;
                const curT = ctxTotalConsumed(ss);
                if (!Array.isArray(ss.ctxRoundStats)) ss.ctxRoundStats = [];
                const prev = ss.ctxPrevTotals;
                if (prev && typeof prev.c === 'number' && prev.c <= curC && prev.t <= curT) {
                    const dc = curC - prev.c, dt = curT - prev.t;
                    if (dc > 0 || dt > 0) {
                        ss.ctxRoundStats.push({ c: dc, t: dt });
                        if (ss.ctxRoundStats.length > 20) ss.ctxRoundStats.shift();
                    }
                } else if (!prev || prev.c > curC || prev.t > curT) {
                    ss.ctxRoundStats = []; // 统计被手动重置，重新采样
                }
                ss.ctxPrevTotals = { c: curC, t: curT };

                const m = mode3Snapshot(ss);
                const predictTrig = !manual && m.pred.expectedNext > 0 && m.remaining < m.pred.expectedNext;
                const pctTrig = !manual && m.remainPct <= m.xPct;
                if (!manual && !predictTrig && !pctTrig) {
                    save();
                    try { if (typeof renderStats === 'function') renderStats(); } catch (_) {}
                    return;
                }
                let cutoff = lastSynced - S.settings.windowRounds;
                if (cutoff <= upto && lastSynced - 1 > upto) cutoff = lastSynced - 1;
                if (cutoff <= upto) {
                    save();
                    renderStats();
                    if (manual) sysMsg(ss, window.t('sum.tokenNothing', '模式三：当前保留轮次内已无可折叠历史，暂不裁剪（仍可手动减小保留轮数 N）。'));
                    renderAll();
                    return;
                }
                ss.summary = { upto: cutoff, text: '', trimmed: true, tokenMode: true };
                const reason = predictTrig || (manual && m.remaining < m.pred.expectedNext)
                    ? window.t('sum.tokenReasonPred', '高优先级预测触发：预计下一轮至少需 {exp} tokens，当前剩余额度仅 {rem} tokens')
                        .replace('{exp}', m.pred.expectedNext.toLocaleString()).replace('{rem}', m.remaining.toLocaleString())
                    : (manual
                        ? window.t('sum.tokenReasonManual', '手动触发')
                        : window.t('sum.tokenReasonPct', '剩余额度占比 {pct}% 已低于设定 {x}%')
                            .replace('{pct}', m.remainPct.toFixed(1)).replace('{x}', m.xPct));
                sysMsg(ss, window.t('sum.tokenTrimmed', '上下文已重排（模式三）：{r}；已将第1~{cut}轮折叠出上下文（保留最近 {n} 轮原文，预算额度 {b} tokens，完整记录仍可经 history query 回溯）。')
                    .replace('{r}', reason).replace('{cut}', cutoff).replace('{n}', S.settings.windowRounds).replace('{b}', m.budget.toLocaleString()));
                save();
                renderAll();
                return;
            }
            const cutoff = lastSynced - S.settings.windowRounds;
            if (cutoff <= upto) {
                if (manual) sysMsg(ss, window.t('sum.nothing', '暂无可整理的内容：保留窗口内均为原文。'));
                return;
            }
            const chunk = visibleEntries(ss).filter(e => e.round > upto && e.round <= cutoff);
            if (!chunk.length) return;
            /* 第二模式：超出窗口的对话直接丢弃，不调用纪要模型 —— 零摘要噪声、零额外 token 开销 */
            if (S.settings.trimMode) {
                ss.summary = { upto: cutoff, text: '', trimmed: true };
                sysMsg(ss, window.t('sum.trimmed', ' 上下文已整理（模式二): 第1~{cut}轮已直接丢弃不摘要，仅保留最近 {n} 轮原文{a}').replace('{cut}', cutoff).replace('{n}', S.settings.windowRounds).replace('{a}', ss.mode === 'agent' ? window.t('sum.trimmedAgentNote', '；主 AI 可用 history query 工具按需回溯') : ''));
                save();
                renderAll();
                return;
            }
            const prev = ss.summary ? '[Existing summary]\n' + ss.summary.text + '\n\n' : '';
            const prompt = 'You are a conversation summarization assistant. Merge the following content into an English summary of no more than 200 words. Preserve discussion topics and progress, each member\'s core viewpoints, conclusions, unresolved questions and user requirements. Output only the summary body without a title or numbered list.\n\n' +
                prev + '[New records - rounds ' + (upto + 1) + '-' + cutoff + ']\n' + groupTranscript(chunk);
            try {
                const text = await callLLM(S.settings.summaryProvider || 'bailian', S.settings.summaryModel, [{
                    role: 'user',
                    content: prompt
                }], 420, 0.3);
                ss.summary = { upto: cutoff, text };
                sysMsg(ss, window.t('sum.summarized', ' 上下文已整理：第1~{cut}轮压缩为纪要（{len}字），最近 {n} 轮保留原文').replace('{cut}', cutoff).replace('{len}', text.length).replace('{n}', S.settings.windowRounds));
            } catch (e) {
                sysMsg(ss, window.t('sum.failed', '纪要整理失败：{m}（不影响继续聊天）').replace('{m}', e.message));
            }
            save();
            renderAll();
        }

        /* ---------------- 用户发言 / 指令模式 ---------------- */
        const COMMANDS = [
            { cmd: '/chat', usage: '/chat -user "AI名" -prompt "内容"', desc: window.t('cmd.chatDesc', '单独对话：群聊模式下仅指定 AI 发言一轮（其余临时禁言）；Agent-2 模式下召唤指定成员应答'), modes: ['group', 'agent2'] },
            { cmd: '/upload', usage: '/upload', desc: window.t('cmd.uploadDesc', '上传文件注入上下文：txt / html / json / py / pdf / excel / word'), modes: ['group', 'agent', 'agent2'] },
            { cmd: '/scoreboard', usage: '/scoreboard list "AI名" ｜ /scoreboard add|remove|multiply|except "AI名" "数量"', desc: window.t('cmd.scoreboardDesc', '记分板查询 / 裁判手动改分（配合可编程编排 scoreboard 指令，群聊模式专用）'), modes: ['group'] }
        ];

        function sendUser() {
            const ss = SESS();
            const t = $('inpMsg').value.trim();
            if (!t) return;
            /* System 运行任务执行中追加用户发言：交由运行器单写并广播，避免本地/运行器双写分叉 */
            if (window._bgSessionBusy && window._bgSessionBusy[ss.id] && !t.startsWith('/')) {
                fetch('/host/bg-agent/user-msg', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ sessionId: ss.id, text: t })
                }).catch(() => {});
                $('inpMsg').value = '';
                updateCmdPanel();
                return;
            }
            if (t.startsWith('/')) { runCommand(t); return; }
            logPush(ss, { speaker: 'user', text: t, round: ss.currentRound });
            /* Agent 模式下新 user 输入 = 新工作：解除「已完成」锁定，使任务清单驱动的自动推进可再次生效 */
            if (ss.mode === 'agent') ss.agentFinished = false;
            $('inpMsg').value = '';
            updateCmdPanel();
            forceStickBottom = true;
            save();
            renderAll();
        }

        /* 指令模式：Shift+Enter / Ctrl+Enter 进入，Esc 退出。
           该模式下输入无需 "/" 前缀，Enter 直接执行指令；右上角显示红色 command 标识。 */
        let cmdMode = false;
        function setCmdMode(on) {
            cmdMode = !!on;
            const b = $('cmdBadge');
            if (b) b.style.display = cmdMode ? 'inline-block' : 'none';
            const inp = $('inpMsg');
            if (inp) inp.placeholder = cmdMode
                ? t('composer.phCmd', '指令模式：help 查看帮助；iconout ["目标"] 生成头像指令（Enter 执行，Esc 退出）')
                : t('chat.inputPlaceholder', '以 user: 身份发言（Enter 发送，Shift+Enter 换行）。输入 / 唤起指令模式。');
        }

        function runCommand(t) {
            const ss = SESS();
            if (t === '/') return;
            const head = t.split(/\s+/)[0].toLowerCase();
            if (head === '/upload') {
                $('inpMsg').value = '';
                updateCmdPanel();
                openUpload();
                return;
            }
            if (head === '/chat') {
                if (ss.mode === 'agent') {
                    sysMsg(ss, window.t('cmd.chatAgentNo', ' Agent 模式下 /chat 指令不可用：Agent 团队由主对话 AI 统一调度，请直接以 user 身份发言'));
                    return;
                }
                const parsed = parseChatCommand(t);
                if (!parsed) {
                    sysMsg(ss, window.t('cmd.chatUsage', ' /chat 指令格式：/chat -user "AI名" -prompt "内容"（例如 /chat -user "{name}" -prompt "你好"）').replace('{name}', (ss.members[0] ? ss.members[0].label : 'AI1')));
                    return;
                }
                $('inpMsg').value = '';
                updateCmdPanel();
                runChatCommand(parsed.target, parsed.content);
                return;
            }
            if (head === '/help') {
                sysMsg(ss, window.t('cmd.help', ' 指令帮助：\n/iconset "目标" image="data:image/png;base64,..." —— 设置头像（128×128 PNG，目标为用户名或 AI 成员名）\n/iconout ["目标"] —— 弹窗选图，自动裁剪 128×128 并生成 /iconset 指令\n（Chat/Agent/Agent-2 均可用；指令模式下无需 / 前缀）'));
                return;
            }
            if (head === '/iconout') {
                /* 选任意图片 → 自动裁剪 128×128 PNG → 生成 /iconset 指令填入输入框 */
                const tm = t.match(/^\/iconout\s+"([^"]+)"/i);
 const target = tm ? tm[1].trim() : 'user';
 const picker = document.createElement('input');
 picker.type = 'file';
 picker.accept = 'image/jpeg,image/png,image/webp,image/gif';
 picker.onchange = () => {
 const f = picker.files && picker.files[0];
 if (!f) return;
 const reader = new FileReader();
 reader.onload = () => {
 const img = new Image();
 img.onload = () => {
 const c = document.createElement('canvas');
 c.width = 128; c.height = 128;
 const ctx = c.getContext('2d');
 const s = Math.min(img.width, img.height);
 ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 128, 128);
 $('inpMsg').value = '/iconset "' + target + '" image="' + c.toDataURL('image/png') + '"';
 setCmdMode(false);
 sysMsg(ss, window.t('cmd.iconsetGenerated', ' 已生成 /iconset 指令（目标「{t}」），Enter 发送生效').replace('{t}', target));
 };
 img.onerror = () => sysMsg(ss, window.t('cv.imgParseFailed', ' 图片解析失败'));
 img.src = reader.result;
 };
 reader.readAsDataURL(f);
 };
 picker.click();
 return;
 }
 if (head === '/iconset') {
 /* /iconset "目标" image="data:image/png;base64,..."——设置任意发言者头像(128x128 PNG) */
 const m = t.match(/^\/iconset\s+"([^"]+)"\s+image="([^"]+)"\s*$/i);
 if (!m) {
 sysMsg(ss, window.t('cmd.iconsetUsage', ' /iconset 格式：/iconset "目标" image="data:image/png;base64,..."（目标为用户名或 AI 成员名，指令模式下可用 iconout 快速生成）'));
 return;
 }
 const target = m[1].trim();
 const dataUrl = m[2].trim();
 if (!/^data:image\/png;base64,/.test(dataUrl)) {
 sysMsg(ss, window.t('cmd.avatarPng', ' 头像必须是 PNG 格式（data:image/png;base64,...）'));
 return;
 }
 const img = new Image();
 img.onload = () => {
 if (img.width !== 128 || img.height !== 128) {
 sysMsg(ss, window.t('cmd.avatarSize', ' 头像分辨率须为 128×128（当前 {w}×{h}），请使用 iconout 指令自动生成').replace('{w}', img.width).replace('{h}', img.height));
 return;
 }
 S.icons = S.icons || {};
 S.icons[target] = dataUrl;
 $('inpMsg').value = '';
 updateCmdPanel();
 save();
 renderAll();
 corePushIcons(); // 头像配置同步到 CodeChat
 sysMsg(ss, window.t('cmd.avatarSet', ' 已设置「{t}」的头像（128×128 PNG）').replace('{t}', target));
 };
 img.onerror = () => sysMsg(ss, window.t('cmd.avatarInvalid', ' 图片数据无效，无法解析'));
 img.src = dataUrl;
 return;
 }
 if (head === '/scoreboard') {
 if (ss.mode !== 'group') {
 sysMsg(ss, window.t('cmd.scoreboardOnly', ' /scoreboard 仅 Chat 群聊模式可用'));
 return;
 }
 $('inpMsg').value = '';
 updateCmdPanel();
 runScoreboardCommand(ss, t);
 return;
 }
 sysMsg(ss, window.t('cmd.unknown', ' 未知指令「{c}」，可用指令：{list}').replace('{c}', head).replace('{list}', COMMANDS.map(c => c.cmd).join('、')));
 }

 function parseChatCommand(raw) {
 let s = raw.replace(/^\/chat/i, '').trim();
 s = s.replace(/^-(user|u)\s*/i, ''); // 发起人权限：以 user 身份发起
 const pm = s.match(/-(?:prompt|pront)\s*/i);
 let target = '',
 content = '';
 if (pm) {
 target = s.slice(0, pm.index).trim();
 content = s.slice(pm.index + pm[0].length).trim();
 } else {
 const sp = s.search(/\s/);
 if (sp < 0) { target = s; } else {
 target = s.slice(0, sp);
 content = s.slice(sp + 1).trim();
 }
 }
 target = target.replace(/^["']|["']$/g, '');
 content = content.replace(/^["']|["']$/g, '');
 if (!target || !content) return null;
 return { target, content };
 }

 function findMemberByName(ss, name) {
 return ss.members.find(m => m.label === name) ||
 ss.members.find(m => m.label.toLowerCase() === name.toLowerCase()) ||
 ss.members.find(m => m.label.includes(name) || name.includes(m.label));
 }

 /* /chat 核心：临时禁言其他成员，仅指定 AI 发言一轮，结束后恢复原状态 */
 async function runChatCommand(targetName, content) {
 const ss = SESS();
 if (S.running) { sysMsg(ss, window.t('chat.roundBusy2', '⏳ 当前有轮次进行中，请稍候再试')); return; }
 const tgt = findMemberByName(ss, targetName);
 if (!tgt) {
 sysMsg(ss, window.t('cmd.memberNotFound', ' 找不到成员「{name}」，当前成员：{list}').replace('{name}', targetName).replace('{list}', (ss.members.map(m => m.label).join('、') ||
 window.t('stats.none', '无'))));
 return;
 }
 logPush(ss, { speaker: 'user', text: content, round: ss.currentRound });
 forceStickBottom = true;
 if (ss.mode === 'agent2') {
 /* Agent-2：成员仅由 /chat 召唤，不做临时禁言，直接由指定成员应答一轮（纯聊天不依赖 CodeChat） */
 if (!tgt.enabled) {
 sysMsg(ss, window.t('cmd.memberDisabled', ' 成员「{n}」当前已停用，请先在成员列表开启「可被 /chat 召唤」').replace('{n}', tgt.label));
 save();
 renderAll();
 return;
 }
 sysMsg(ss, window.t('cmd.summon', ' /chat 召唤：本轮由「{n}」应答').replace('{n}', tgt.label));
 _agent2ChatTarget = tgt;
 try { await runRound(); } finally { _agent2ChatTarget = null; }
 return;
 }
 const backup = ss.members.map(m => m.enabled);
 ss.members.forEach(m => { m.enabled = (m === tgt); });
 sysMsg(ss, window.t('cmd.chatMode', ' /chat 指令模式：本轮仅「{n}」发言，其余成员已临时禁言，结束后自动恢复').replace('{n}', tgt.label));
 try { await runRound(); } finally {
 ss.members.forEach((m, i) => { m.enabled = backup[i]; });
 save();
 renderAll();
 sysMsg(ss, window.t('cmd.chatDone', ' /chat 结束：全体成员发言状态已恢复为修改前'));
 }
 }

 /* ---------------- 文件上传（/upload） ---------------- */
 const UPLOAD_MAX_CHARS = 8000;

 function openUpload() {
 if (S.running) { sysMsg(SESS(), window.t('chat.roundBusyUpload', '⏳ 当前有轮次进行中，请稍候再上传')); return; }
 $('filePicker').click();
 }

 async function handleUploadFiles(fileList) {
 const ss = SESS();
 const files = [...fileList];
 if (!files.length) return;
 for (const f of files) {
 sysMsg(ss, ' ' + window.t('upload.parsing', '正在解析文件「{name}」（{size} KB）…').replace('{name}', f.name).replace('{size}', (f.size / 1024).toFixed(1)));
 try {
 let text = await extractFileText(f);
 let note = '';
 if (text.length > UPLOAD_MAX_CHARS) {
 text = text.slice(0, UPLOAD_MAX_CHARS);
 note = '\n... (Content truncated: only the first ' + UPLOAD_MAX_CHARS + ' characters are injected into context.)';
 }
 if (!text.trim()) { sysMsg(ss, window.t('upload.noText', ' 文件「{name}」未提取到文本内容').replace('{name}', f.name)); continue; }
 logPush(ss, {
 speaker: 'user',
 text: '[Uploaded file "' + f.name + '" content]\n' + text + note,
 round: ss.currentRound,
 _isFile: true,
 _fileName: f.name,
 _fileContent: text + note
 });
 /* 同步写入工作区(浏览器)并登记清单：主AI简报、工作AI委派上下文、
 Python open() 三处共用，杜绝“工作AI找不到文件” */
 if (!ss.vfs) ss.vfs = {};
 ss.vfs[f.name] = text;
 ss._vfsStored = ss._vfsStored || {};
 ss._vfsStored[f.name] = false; /* 同名重传也必须再次同步 */
 if (!ss.uploads) ss.uploads = [];
 const uIdx = ss.uploads.findIndex(u => u.name === f.name);
 const uRec = { name: f.name, chars: text.length, at: Date.now() };
 if (uIdx >= 0) ss.uploads[uIdx] = uRec;
 else ss.uploads.push(uRec);
 sysMsg(ss, window.t('upload.injected', ' 文件「{name}」已注入上下文（{len} 字）并存入工作区(浏览器)：下一轮全部已启动的 AI 可见，委派给工作 AI 时会自动附带清单与摘录').replace('{name}', f.name).replace('{len}', text.length));
 } catch (e) {
 sysMsg(ss, window.t('upload.parseFailed', ' 文件「{name}」解析失败：{m}').replace('{name}', f.name).replace('{m}', e.message));
 }
 }
 save();
 renderAll();
 }

 const UPLOAD_MAX_BYTES = 20 * 1024 * 1024;
 const TEXT_FILE_EXTS = ['txt', 'md', 'json', 'py', 'csv', 'log'];
 function _hasBytes(bytes, sig, offset) {
 const at = offset || 0;
 return bytes.length >= at + sig.length && sig.every((v, i) => bytes[at + i] === v);
 }
 function detectFileKind(fileName, bytes) {
 const ext = (fileName.includes('.') ? fileName.split('.').pop() : '').toLowerCase();
 const supported = TEXT_FILE_EXTS.concat(['html', 'htm', 'pdf', 'xlsx', 'xls', 'docx', 'doc']);
 if (!supported.includes(ext)) throw new Error(window.t('upload.unsupported', '不支持的类型 {ext}（支持 txt / md / json / py / csv / log / html / pdf / excel / word）').replace('{ext}', ext ? '.' + ext : window.t('upload.noExt', '（无扩展名）')));
 if (ext === 'doc') throw new Error(window.t('upload.oldDoc', '旧版 .doc 暂不支持，请另存为 .docx 后重试'));
 const zip = _hasBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) || _hasBytes(bytes, [0x50, 0x4b, 0x05, 0x06]);
 const ole = _hasBytes(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
 const pdf = _hasBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
 if (ext === 'pdf') {
 if (!pdf) throw new Error(window.t('upload.notPdf', '文件内容不是有效 PDF（扩展名与实际格式不符）'));
 return 'pdf';
 }
 if (ext === 'docx' || ext === 'xlsx') {
 if (!zip) throw new Error(window.t('upload.notOoxml', '文件内容不是有效的 Office Open XML 文档（.docx/.xlsx 应为 ZIP 容器）'));
 const names = new TextDecoder('latin1').decode(bytes);
 const marker = ext === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
 if (!names.includes(marker)) throw new Error(window.t('upload.missingMarker', '文件扩展名为 .{ext}，但内容中缺少 {marker}，请确认没有改错扩展名').replace('{ext}', ext).replace('{marker}', marker));
 return ext;
 }
 if (ext === 'xls') {
 if (!ole) throw new Error(window.t('upload.notXls', '文件内容不是有效的旧版 Excel（.xls 应为 OLE 复合文档）'));
 return 'xls';
 }
 if (zip || ole || pdf) throw new Error(window.t('upload.binaryWrongExt', '文件实际为二进制文档，但扩展名为 .{ext}，请改用正确扩展名后重试').replace('{ext}', ext));
 return TEXT_FILE_EXTS.includes(ext) ? 'text' : 'html';
 }
 function decodeUploadText(bytes) {
 if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
 if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
 const swapped = new Uint8Array(bytes.subarray(2));
 for (let i = 0; i + 1 < swapped.length; i += 2) { const b = swapped[i]; swapped[i] = swapped[i + 1]; swapped[i + 1] = b; }
 return new TextDecoder('utf-16le').decode(swapped);
 }
 if (_hasBytes(bytes, [0xef, 0xbb, 0xbf])) return new TextDecoder('utf-8').decode(bytes.subarray(3));
 const sample = bytes.subarray(0, Math.min(bytes.length, 4096));
 if (sample.includes(0)) throw new Error(window.t('upload.binaryContent', '检测到二进制内容或未知文本编码，未按纯文本读取'));
 try {
 return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
 } catch (_) {
 try { return new TextDecoder('gb18030').decode(bytes); }
 catch (_) { throw new Error(window.t('upload.encoding', '文本编码无法识别（支持 UTF-8 / UTF-16 / GB18030）')); }
 }
 }
 async function extractFileText(f) {
 if (f.size > UPLOAD_MAX_BYTES) throw new Error(window.t('upload.tooLarge', '文件超过 20MB 上限'));
 const data = await f.arrayBuffer();
 const bytes = new Uint8Array(data);
 const kind = detectFileKind(f.name, bytes);
 if (kind === 'text') return decodeUploadText(bytes);
 if (kind === 'html') return htmlToText(decodeUploadText(bytes));
 if (kind === 'pdf') return await pdfToText(data);
 if (kind === 'xlsx' || kind === 'xls') return await excelToText(data);
 if (kind === 'docx') return await wordToText(data);
 throw new Error(window.t('upload.unrecognized', '无法识别文件内容'));
 }

 function htmlToText(html) {
 const doc = new DOMParser().parseFromString(html, 'text/html');
 doc.querySelectorAll('script,style,noscript,template').forEach(n => n.remove());
 return (doc.body ? doc.body.textContent : doc.documentElement.textContent || '')
 .replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
 }

 async function pdfToText(data) {
 await loadScript('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js');
 if (!window.pdfjsLib) throw new Error(window.t('upload.pdfNotReady', 'PDF 解析组件未就绪，请检查网络后重试'));
 pdfjsLib.GlobalWorkerOptions.workerSrc =
 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
 const doc = await pdfjsLib.getDocument({ data }).promise;
 const out = [];
 let length = 0;
 for (let i = 1; i <= doc.numPages; i++) {
 const page = await doc.getPage(i);
 const tc = await page.getTextContent();
 const text = '[Page ' + i + ']\n' + tc.items.map(it => it.str).join(' ');
 out.push(text); length += text.length;
 if (length > UPLOAD_MAX_CHARS * 1.5) break;
 }
 return out.join('\n');
 }

 async function excelToText(data) {
 await loadScript('https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js');
 if (!window.XLSX) throw new Error(window.t('upload.excelNotReady', 'Excel 解析组件未就绪，请检查网络后重试'));
 const wb = XLSX.read(data, { type: 'array' });
 return wb.SheetNames.map(n => '[Worksheet ' + n + ']\n' + XLSX.utils.sheet_to_csv(wb.Sheets[n])).join('\n\n');
 }

 async function wordToText(data) {
 await loadScript('https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js');
 if (!window.mammoth) throw new Error(window.t('upload.wordNotReady', 'Word 解析组件未就绪，请检查网络后重试'));
 const r = await mammoth.extractRawText({ arrayBuffer: data });
 return r.value;
 }

 /* ---------------- 指令面板 + 悬浮格式提示 ----------------
 * 检测用户输入, 按相似度匹配指令格式(指令名前缀 > usage 分段命中 > 子序列模糊),
 * 最像的 1-3 条格式悬浮展示在输入框上方, 无需下瞟面板; 面板因此只保留指令名列表 */
 function cmdMatchScore(c, kwRaw) {
 const k = kwRaw.trim().toLowerCase();
 if (!k || k === '/') return 1;
 const cmd = c.cmd.toLowerCase(), usage = c.usage.toLowerCase();
 let score = 0;
 if (cmd.indexOf(k) === 0) score = 100 + k.length;
 k.split(/\s+/).filter(Boolean).forEach((s, i) => {
 if (s === cmd) score = Math.max(score, 90);
 else if (usage.indexOf(s) === 0) score += 50 - i;
 else if (usage.indexOf(s) >= 0) score += 35 - i;
 else if (cmd.indexOf(s) >= 0) score += 25;
 else score -= 8;
 });
 if (score <= 0) { // 子序列兜底: /scb → /scoreboard
 const kk = k.replace(/[\s"'「」]/g, ''), uu = (cmd + ' ' + usage).replace(/[\s"'「」]/g, '');
 let pi = 0;
 for (let ci = 0; ci < kk.length; ci++) { pi = uu.indexOf(kk[ci], pi); if (pi < 0) break; pi++; }
 if (pi >= 0 && kk.length >= 2) score = 5;
 }
 return score;
 }
 function fillCmd(cmd, isOff) {
 if (cmd === '/upload') {
 $('inpMsg').value = '';
 updateCmdPanel();
 openUpload();
 return;
 }
 if (isOff) return;
 const el = $('inpMsg');
 if (cmd === '/chat') {
 const first = SESS().members[0] ? SESS().members[0].label : 'AI1';
 el.value = '/chat -user "' + first + '" -prompt ""';
 } else {
 el.value = cmd + ' ';
 }
 updateCmdPanel();
 el.focus();
 el.setSelectionRange(el.value.length, el.value.length);
 }
 function updateCmdPanel() {
 const inp = $('inpMsg');
 const panel = $('cmdPanel');
 const hint = $('cmdHint');
 const v = inp.value;
 if (v.indexOf('/') !== 0) {
 panel.style.display = 'none';
 hint.style.display = 'none';
 return;
 }
 const ss = SESS();
 /* 悬浮提示: 相似度最高的 1-3 条指令格式, 第一条高亮, 点击补全 */
 const top = COMMANDS.map(c => ({ c, s: cmdMatchScore(c, v) }))
 .filter(x => x.s > 0).sort((x, y) => y.s - x.s).slice(0, 3);
 if (!top.length) {
 hint.style.display = 'none';
 } else {
 hint.innerHTML = top.map((x, i) => {
 const dis = x.c.modes.indexOf(ss.mode) < 0;
 return '<div class="hintline' + (i === 0 ? ' active' : '') + (dis ? ' off' : '') + '" data-cmd="' + x.c.cmd + '">' +
 '<span class="hcmd">' + x.c.cmd + '</span>' +
 '<span class="husage">' + esc(x.c.usage) + '</span></div>';
 }).join('');
 hint.style.display = 'block';
 hint.querySelectorAll('.hintline').forEach(it => {
 it.addEventListener('click', () => fillCmd(it.dataset.cmd, it.classList.contains('off')));
 });
 }
 /* 下方面板精简: 只列指令名(格式详情已在悬浮提示里) */
 const kw = v.split(/\s/)[0].toLowerCase();
 const list = COMMANDS.filter(c => kw === '/' || c.cmd.toLowerCase().indexOf(kw) === 0);
 if (!list.length) { panel.style.display = 'none'; return; }
 panel.innerHTML = '<div class="cmd-title"> ' + window.t('cmd.cmdMode', '指令模式') + '</div>' + list.map(c => {
 const dis = c.modes.indexOf(ss.mode) < 0;
 return '<div class="cmditem' + (dis ? ' off' : '') + '" data-cmd="' + c.cmd + '"><b>' + c.cmd + '</b></div>';
 }).join('');
 panel.style.display = 'block';
 panel.querySelectorAll('.cmditem').forEach(it => {
 it.addEventListener('click', () => fillCmd(it.dataset.cmd, it.classList.contains('off')));
 });
 }

 /* ---------------- 编排程序 · 指令格式悬浮提示 ----------------
 * 光标位于 {…} 指令块内时，按已输入的键名前缀提示对应指令格式；
 * 一个 {…} 块完成后，提示用英文逗号 , 隔开再敲下一条指令。 */
 const PROG_HINTS = [
 { keys: ['list'], usage: '{"list"="a","b":"c"}', desc: window.t('orch.hintList', '轮次编排：a、b、c 同属一轮，全部结束后轮数才 +1；逗号 = 先后阶段（每阶段答完同步一次上下文），冒号 = 同阶段并行') },
 { keys: ['list_'], usage: '{"list_a"="名","名"}', desc: window.t('orch.hintListGroup', '分组定义：设定分组 a 的成员组成，list 指令中可直接引用组名 a') },
 { keys: ['see_'], usage: '{"see_a"="list_a"+"list_b"}', desc: window.t('orch.hintSee', '可见范围：设定 a 组成员能看到谁的发言（可写 list_分组 / 成员名 / all / system；无 see 指令 = 全员可见）') },
 { keys: ['scoreboards_'], usage: '{"scoreboards_a"="名","名"}', desc: window.t('orch.hintScoreboards', '记分板定义：范围 ±2,147,483,648 溢出截断；≥4 位自动千分位；除法四舍五入') },
 { keys: ['scoreboard_set'], usage: '{"scoreboard_set"="list_a";"item"="模板";"by"="scoreboards_a"}', desc: window.t('orch.hintScoreboardSet', '记分触发器：只扫作用域组的本轮发言、逐行匹配模板；槽位 **player** / (add/remove/multiply/except) / (N⁺)；action 缺省 = 点名玩家得分，speaker = 触发者得分') },
 { keys: ['execute'], usage: '{"execute"="scoreboards_a>5";"effect"="list_b","kick"}', desc: window.t('orch.hintExecute', '条件执行：> >= < <= = 检测分数；effect = kick(永久禁言至 recovery)/ban(条件期禁言)/recovery(复活)；或写 "say"="list_b"="文本" 由 system 播报（占位符 [name]、[scores=name]，边沿触发）') },
 { keys: ['system'], usage: '"system"', desc: window.t('orch.hintSystem', '虚拟玩家：不占 AI 调用，可进 list 排班 / list_ 组 / scoreboards_ 板 / scoreboard_set 作用域充当计分器；消息按 see_ 分流') }
 ];
 /* 指令键名相似度: 全等 > 用户多打 > 键名前缀 > 子序列模糊 */
 function hintKeyScore(names, typed) {
 const t = typed.toLowerCase();
 if (!t) return 1;
 let best = 0;
 names.forEach(nm => {
 const n = nm.toLowerCase();
 if (n === t) best = Math.max(best, 100);
 else if (t.indexOf(n) === 0) best = Math.max(best, 80);
 else if (n.indexOf(t) === 0) best = Math.max(best, 60 + t.length);
 else {
 let pi = 0;
 for (let ci = 0; ci < t.length; ci++) { pi = n.indexOf(t[ci], pi); if (pi < 0) break; pi++; }
 if (pi >= 0 && t.length >= 2) best = Math.max(best, 20);
 }
 });
 return best;
 }

 /* 镜像 div 法计算 textarea 光标的像素坐标（相对 textarea 左上角） */
 function progCaretPos(ta) {
 const div = document.createElement('div');
 const cs = getComputedStyle(ta);
 ['boxSizing', 'width', 'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
 'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
 'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textIndent',
 'tabSize'].forEach(p => { div.style[p] = cs[p]; });
 div.style.position = 'absolute';
 div.style.visibility = 'hidden';
 div.style.whiteSpace = 'pre-wrap';
 div.style.wordWrap = 'break-word';
 div.textContent = ta.value.substring(0, ta.selectionStart);
 const span = document.createElement('span');
 span.textContent = '​';
 div.appendChild(span);
 document.body.appendChild(div);
 const pos = {
 top: span.offsetTop - ta.scrollTop,
 left: span.offsetLeft - ta.scrollLeft,
 lh: parseFloat(cs.lineHeight) || 18
 };
 document.body.removeChild(div);
 return pos;
 }

 function updateProgHint() {
 const ta = $('inpProgram');
 const panel = $('progHint');
 if (!ta || !panel) return;
 if (document.activeElement !== ta || ta.disabled) { panel.style.display = 'none'; return; }
 const before = ta.value.substring(0, ta.selectionStart);
 const open = (before.match(/\{/g) || []).length;
 const close = (before.match(/\}/g) || []).length;
 let html = '';
 if (open > close) {
 /* 光标在 {…} 块内: 相似度匹配指令格式, 最像的排最前(最多 3 条) */
 const block = before.slice(before.lastIndexOf('{') + 1).replace(/^\s+/, '');
 const km = block.match(/^"([^"]*)"?/);
                const typed = km ? km[1] : '';
                const scored = typed
                    ? PROG_HINTS.map(h => ({ h, s: hintKeyScore(h.keys, typed) })).filter(x => x.s > 0)
                        .sort((x, y) => y.s - x.s).slice(0, 3)
                    : PROG_HINTS.map(h => ({ h, s: 1 }));
                html = '<div class="cmd-title"><img class="ico-line" src="img/code_icon_icon.png" alt="" style="width:14px;height:14px;vertical-align:-2px;margin-right:4px;">' + window.t('orch.cmdFormat', '指令格式') + '</div>' + scored.map((x, i) =>
                    '<div class="cmditem' + (i === 0 && typed ? ' active' : '') + '" style="cursor:default;">' +
                    '<b>' + esc(x.h.usage) + '</b>' +
                    '<span class="cmddesc">' + esc(x.h.desc) + '</span></div>').join('');
            } else if (open > 0 && /}\s*$/.test(before)) {
                /* 刚完成一个 {…} 块：提示用 , 隔开再敲下一条 */
                html = '<div class="cmd-title"><img class="ico-line" src="img/code_icon_icon.png" alt="" style="width:14px;height:14px;vertical-align:-2px;margin-right:4px;">' + window.t('orch.cmdFormat', '指令格式') + '</div>' +
                    '<div class="cmditem" style="cursor:default;"><b>},{</b>' +
                    '<span class="cmddesc">' + window.t('orch.blockDone', '本条指令已完成：敲英文逗号 , 隔开，再以 { 开始下一条指令') + '</span></div>';
            }
            if (!html) { panel.style.display = 'none'; return; }
            panel.innerHTML = html;
            panel.style.display = 'block';
            /* 悬浮在光标下一行；越出视口右/下边缘时自动内收 */
            const rect = ta.getBoundingClientRect();
            const c = progCaretPos(ta);
            const pw = panel.offsetWidth,
                ph = panel.offsetHeight;
            let left = rect.left + c.left + 4;
            let top = rect.top + c.top + c.lh + 6;
            if (left + pw > window.innerWidth - 8) left = window.innerWidth - pw - 8;
            if (left < 8) left = 8;
            if (top + ph > window.innerHeight - 8) top = rect.top + c.top - ph - 6;
            if (top < 8) top = 8;
            panel.style.left = left + 'px';
            panel.style.top = top + 'px';
        }

        function sysMsg(ss, text) {
            logPush(ss, { speaker: '__sys', text, round: ss.currentRound });
            save();
            renderAll();
        }
