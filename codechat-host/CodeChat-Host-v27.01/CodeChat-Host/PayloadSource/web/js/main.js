        /* ================= 封面 · Stream 数据流光 ================= */
        const coverStage = $('coverStage');
        let coverActive = true;
        let cvUniverse = null;
        const CV_IDLE_MS = 4000;
        let cvIdleTimer = null, cvIdleLast = 0;

        /* ---- Canvas 动画 ---- */
        const cvCanvas = $('cvCanvas');
        const cvCtx = cvCanvas.getContext('2d', { alpha: false });
        const cvCfg = { spacing: 20, glowLen: 80, speed: 300, intensity: 1.00, lineOpacity: 0.60 };
        const CV_DEFAULT = Object.assign({}, cvCfg);
        /* desktopset 持久化：封面当前值即上次设置值（默认出厂值）——wide/spd/lon 为 0~1 百分比 */
        try {
            const _dsk = (S.settings && S.settings.desktopset) || null;
            if (_dsk) {
                const _R = { wide: ['spacing', 20, 60], speed: ['speed', 20, 300], lon: ['glowLen', 80, 320] };
                for (const _k in _R) {
                    const _v = _dsk[_k];
                    if (typeof _v === 'number' && _v >= 0 && _v <= 1) {
                        cvCfg[_R[_k][0]] = _R[_k][1] + Math.round(_v * 100) / 100 * (_R[_k][2] - _R[_k][1]);
                    }
                }
            }
        } catch (e) {}
        const CV_DEF = [
            { key: 'spacing',     labelKey: 'cv.spacing',     zh: '线条间距（px）',   min: 20,  max: 60,  step: 2,    fmt: v => v.toFixed(0) },
            { key: 'glowLen',     labelKey: 'cv.glowLen',     zh: '光带长度（px）',   min: 80,  max: 320, step: 10,   fmt: v => v.toFixed(0) },
            { key: 'speed',       labelKey: 'cv.speed',       zh: '流动速度（px/s）', min: 20,  max: 300, step: 10,   fmt: v => v.toFixed(0) },
            { key: 'intensity',   labelKey: 'cv.intensity',   zh: '光带亮度',         min: 0.3, max: 1,   step: 0.05, fmt: v => v.toFixed(2) },
            { key: 'lineOpacity', labelKey: 'cv.lineOpacity', zh: '线条透明度',       min: 0.2, max: 1,   step: 0.05, fmt: v => v.toFixed(2) }
        ];
        let cvW = 0, cvH = 0, cvDiag = 0, cvHalf = 0, cvLines = [], cvGlowTex = null;
        let cvTime = 0, cvLast = 0, cvRaf = null;

        function cvHash(i) {
            const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
            return x - Math.floor(x);
        }

        function cvResize() {
            const rect = cvCanvas.getBoundingClientRect();
            cvW = Math.max(1, rect.width);
            cvH = Math.max(1, rect.height);
            const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
            cvCanvas.width = Math.round(cvW * dpr);
            cvCanvas.height = Math.round(cvH * dpr);
            cvCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
            cvDiag = Math.sqrt(cvW * cvW + cvH * cvH);
            cvHalf = cvDiag / 2;
            cvBuildLines();
            cvBuildGlow();
        }

        function cvBuildLines() {
            const spacing = cvCfg.spacing;
            const count = Math.ceil(cvHalf / spacing);
            const total = cvDiag + cvCfg.glowLen * 2;
            cvLines = [];
            let idx = 0;
            for (let i = -count; i <= count; i++) {
                cvLines.push({ y: i * spacing, phaseOffset: cvHash(idx++) * total });
            }
        }

        function cvBuildGlow() {
            const len = cvCfg.glowLen;
            const dpr = 2, h = 3;
            const c = document.createElement('canvas');
            c.width = Math.ceil(len * dpr);
            c.height = Math.ceil(h * dpr);
            const g = c.getContext('2d');
            g.scale(dpr, dpr);
            const grad = g.createLinearGradient(0, 0, len, 0);
            grad.addColorStop(0,   'rgba(10,132,255,0)');
            grad.addColorStop(0.4, 'rgba(10,132,255,0.55)');
            grad.addColorStop(0.5, 'rgba(10,132,255,0.95)');
            grad.addColorStop(0.6, 'rgba(10,132,255,0.55)');
            grad.addColorStop(1,   'rgba(10,132,255,0)');
            g.fillStyle = grad;
            g.fillRect(0, 1, len, 1);
            cvGlowTex = c;
        }

        function cvRender() {
            const darkCover = S.ui.theme === 'dark';
            cvCtx.fillStyle = darkCover ? '#000000' : '#ffffff';
            cvCtx.fillRect(0, 0, cvW, cvH);
            if (!cvGlowTex || !cvLines.length) return;
            const len = cvCfg.glowLen;
            const total = cvDiag + len * 2;
            cvCtx.save();
            cvCtx.translate(cvW / 2, cvH / 2);
            cvCtx.rotate(-Math.PI / 4);
            cvCtx.strokeStyle = darkCover ? '#202a44' : '#E7EAF0';
            cvCtx.globalAlpha = cvCfg.lineOpacity;
            cvCtx.lineWidth = 1;
            cvCtx.beginPath();
            for (let i = 0; i < cvLines.length; i++) {
                const py = cvLines[i].y + 0.5;
                cvCtx.moveTo(-cvHalf, py);
                cvCtx.lineTo(cvHalf, py);
            }
            cvCtx.stroke();
            cvCtx.globalAlpha = cvCfg.intensity;
            for (let j = 0; j < cvLines.length; j++) {
                const line = cvLines[j];
                let phase = (cvTime * cvCfg.speed + line.phaseOffset) % total;
                if (phase < 0) phase += total;
                const x = -cvHalf - len + phase;
                if (x + len < -cvHalf || x > cvHalf) continue;
                cvCtx.drawImage(cvGlowTex, x, line.y - 1, len, 3);
            }
            cvCtx.restore();
            cvCtx.globalAlpha = 1;
        }

        function cvFrame(now) {
            if (!coverActive || document.hidden) { cvRaf = null; return; }
            if (!cvLast) cvLast = now;
            let dt = (now - cvLast) / 1000;
            cvLast = now;
            if (!isFinite(dt) || dt <= 0) dt = 1 / 60;
            if (dt > 1 / 30) dt = 1 / 30;
            cvTime += dt;
            cvRender();
            cvRaf = requestAnimationFrame(cvFrame);
        }

        function cvStart() {
            if (document.hidden || !coverActive || cvCoverEffect() !== 'stream') return;
            if (cvRaf) cancelAnimationFrame(cvRaf);
            cvLast = 0;
            cvRaf = requestAnimationFrame(cvFrame);
        }
        function cvStop() {
            if (cvRaf) cancelAnimationFrame(cvRaf);
            cvRaf = null;
        }

        function cvCoverEffect() {
            const mode = S.ui && S.ui.coverEffect;
            return ['off', 'stream', 'universe'].includes(mode) ? mode : 'stream';
        }

        function cvRenderOff() {
            const darkCover = S.ui.theme === 'dark';
            cvCtx.fillStyle = darkCover ? '#000000' : '#FBFCFE';
            cvCtx.fillRect(0, 0, cvW, cvH);
        }

        function cvShowWelcomeText() {
            coverStage.classList.remove('cover-idle');
        }

        function cvScheduleIdle() {
            clearTimeout(cvIdleTimer);
            cvIdleTimer = null;
            if (!coverActive) return;
            cvIdleTimer = setTimeout(() => {
                if (coverActive) coverStage.classList.add('cover-idle');
            }, CV_IDLE_MS);
        }

        function cvActivity() {
            if (!coverActive) return;
            cvShowWelcomeText();
            const now = performance.now();
            if (now - cvIdleLast < 180) return;
            cvIdleLast = now;
            cvScheduleIdle();
        }

        /* 三种欢迎页效果共用一块画布；关=主题纯色，数据流光与宇宙各自独占动画循环。 */
        function applyCoverEffect() {
            const mode = cvCoverEffect();
            coverStage.dataset.effect = mode;
            if ($('selCoverEffect')) $('selCoverEffect').value = mode;
            if (mode === 'universe') {
                cvStop();
                if (coverActive && !document.hidden) {
                    if (!cvUniverse) cvUniverse = createCodeChatUniverse(cvCanvas);
                    cvUniverse.start();
                } else if (cvUniverse) cvUniverse.stop();
            } else {
                if (cvUniverse) cvUniverse.stop();
                if (coverActive) {
                    cvResize();
                    if (mode === 'stream') cvStart();
                    else {
                        cvStop();
                        cvRenderOff();
                    }
                }
            }
            cvShowWelcomeText();
            cvScheduleIdle();
        }

        if (window.ResizeObserver) {
            let cvRoTimer = null;
            new ResizeObserver(() => {
                if (!coverActive || cvCoverEffect() === 'universe') return;
                if (cvRoTimer) clearTimeout(cvRoTimer);
                cvRoTimer = setTimeout(() => {
                    cvResize();
                    if (cvCoverEffect() === 'off') cvRenderOff();
                }, 100);
            }).observe(cvCanvas.parentElement);
        } else {
            window.addEventListener('resize', () => {
                if (!coverActive || cvCoverEffect() === 'universe') return;
                cvResize();
                if (cvCoverEffect() === 'off') cvRenderOff();
            });
        }

        /* ---- 标题入场 + 打字机 ---- */
        const cvTitleWrap = $('cvTitleWrap');
        const cvTypedEl = $('cvTyped');
        const cvCursorEl = $('cvCursor');
        const cvInputShell = $('cvInputShell');
        const cvModeRow = $('cvModeRow');
        function cvGreetings() {
            return [
                t('cv.greet1', '你好，今天要聊点什么？'),
                t('cv.greet2', '你好，今天想推进什么？'),
                t('cv.greet3', '你好，今天先处理哪件事？'),
                t('cv.greet4', '你好，我们从哪里开始？'),
                t('cv.greet5', '你好，需要我汇总哪部分进展？'),
                t('cv.greet6', '你好，我能帮什么忙吗？'),
                t('cv.greet7', '欢迎回来，选择要继续的项目。')
            ];
        }
        let cvText = cvGreetings()[0];
        let cvIntroPlayed = false;

        const cvCharTimes = () => {
            const t = [0, 350];
            const start = 1100;
            const remaining = cvText.length - 2;
            const step = 1200 / remaining;
            for (let i = 0; i < remaining; i++) t[2 + i] = start + i * step;
            return t;
        };

        function cvPlayIntro() {
            if (cvIntroPlayed) return;
            cvIntroPlayed = true;
            const _g = cvGreetings();
            cvText = _g[Math.floor(Math.random() * _g.length)];
            cvTitleWrap.classList.add('in');
            setTimeout(cvStartTyping, 620);
        }

        let cvTypeGen = 0;
        function cvRefreshGreeting() {
            const _g = cvGreetings();
            cvText = _g[Math.floor(Math.random() * _g.length)];
            cvTypeGen++;
            if (cvCursorEl.classList.contains('typing')) {
                cvCursorEl.classList.remove('typing');
                cvTypedEl.textContent = '';
                setTimeout(() => { if (!cvCmdMode) cvStartTyping(); }, 60);
            }
        }
        function cvStartTyping() {
            cvCursorEl.classList.add('typing');
            const gen = cvTypeGen;
            const times = cvCharTimes();
            let i = 0;
            const n = cvText.length;
            (function show() {
                if (cvCmdMode || gen !== cvTypeGen) return;   // 指令模式或语言切换时中止旧打字循环
                cvTypedEl.textContent = cvText.slice(0, i + 1);
                i++;
                if (i >= n) {
                    cvCursorEl.classList.remove('typing');
                    setTimeout(() => {
                        cvInputShell.classList.add('in');
                        cvModeRow.classList.add('in');
                    }, 280);
                    return;
                }
                let delay = times[i] - times[i - 1];
                if (delay < 0) delay = 0;
                setTimeout(show, delay);
            })();
        }

        function cvResetIntro() {
            cvIntroPlayed = false;
            cvTypedEl.textContent = '';
            cvTitleWrap.classList.remove('in');
            cvInputShell.classList.remove('in');
            cvModeRow.classList.remove('in');
        }

        /* ---- 进入 / 返回 ---- */
        function enterCover() {
            coverActive = true;
            coverStage.style.display = 'flex';
            requestAnimationFrame(() => coverStage.classList.remove('hide'));
            cvResetIntro();
            cvPlayIntro();
            applyCoverEffect();
        }

        function leaveCover() {
            if (!coverActive) return;
            coverActive = false;
            coverStage.classList.add('hide');
            cvStop();
            if (cvUniverse) cvUniverse.stop();
            clearTimeout(cvIdleTimer);
            cvIdleTimer = null;
            cvShowWelcomeText();
            setTimeout(() => { if (!coverActive) coverStage.style.display = 'none'; }, 520);
        }

        /* 点击输入框：进入默认 Chat 界面（无有效会话时自动补默认成员） */
        function enterDefaultChat() {
            const ss = SESS();
            if (ss && !String(ss.name || '').trim()) {
                ss.name = 'Default Group Chat';
                save();
            }
            leaveCover();
            renderAll();
        }

        /* 三个模式入口：进入主界面并弹出对应模式的设置向导 */
        function coverNewSession(mode) {
            if (S.running) return;
            leaveCover();
            renderAll();
            openWiz();
            setWizMode(mode);
        }

        /* ---- 封面元素 3D 浮动（鼠标滑动跟随） ---- */
        const cvTiltEls = [cvInputShell, $('cvNewGroup'), $('cvNewAgent'), $('cvNewAgent2')];
        const cvTILT_EASE = 'transform .16s ease-out';
        const cvTILT_BACK = 'transform .7s cubic-bezier(.34,1.56,.64,1)';
        cvTiltEls.forEach(el => {
            if (!el) return;
            el.addEventListener('mousemove', e => {
                if (!coverActive) return;
                const r = el.getBoundingClientRect();
                const px = (e.clientX - r.left) / r.width - .5;
                const py = (e.clientY - r.top) / r.height - .5;
                el.style.transition = cvTILT_EASE;
                el.style.transform =
                    'perspective(640px) rotateX(' + (-py * 7).toFixed(2) + 'deg)' +
                    ' rotateY(' + (px * 9).toFixed(2) + 'deg) translateY(-3px) scale(1.015)';
            });
            el.addEventListener('mouseleave', () => {
                el.style.transition = cvTILT_BACK;
                el.style.transform = '';
            });
            el.addEventListener('mousedown', () => {
                el.style.transition = 'transform .1s ease';
                el.style.transform += ' scale(0.98)';
            });
        });

        /* ================= 欢迎界面指令模式 =================
           Shift+Enter / Ctrl+Enter 在封面就地进入指令模式——不进入任何会话，
           「你好」位置变为静态可输入指令行；Enter 执行 help / iconout；
           按两下 Esc 重新加载页面退出。 */
        let cvCmdMode = false;
        let cvEscArmed = 0;
        let cvDropState = null;   // iconout 拖图等待：{target, dataUrl, name}
        let cvLastIconCmd = '';   // 最近一次 iconout 生成的完整指令（iconout copy 复制它）
        let cvLastEncryCmd = '';   // 最近一次 encry 完整结果（encry copy 复制它）
        let cvLastDecryText = '';  // 最近一次 decry 解密出的明文（decry copy 复制它）

        /* 拖入图片 → 裁剪 128×128 → 设置头像并输出完整指令 */
        function cvApplyImage(dataUrl, target) {
            const img = new Image();
            img.onload = () => {
                const c = document.createElement('canvas');
                c.width = 128; c.height = 128;
                const ctx = c.getContext('2d');
                const s = Math.min(img.width, img.height);
                ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 128, 128);
                const out = c.toDataURL('image/png');
                S.icons = S.icons || {};
                S.icons[target] = out;
                save();
                corePushIcons();   // 头像配置同步到 CodeChat
                cvLastIconCmd = '/iconset "' + target + '" image="' + out + '"';
                cvShowOut(t('cv.iconSet', ' 头像已设置并保存。完整指令：\n{cmd}\n——输入框已填入 iconout copy，按 Enter 自动复制').replace('{cmd}', cvLastIconCmd));
                const sp = cvInputShell.querySelector('.cv-input-placeholder');
                if (sp) { sp.innerHTML = 'iconout copy'; sp.focus(); }
            };
            img.onerror = () => cvShowOut(t('cv.imgParseFailed', ' 图片解析失败'));
            img.src = dataUrl;
        }
        function cvEnterCmdMode() {
            if (cvCmdMode) return;
            cvCmdMode = true;
            cvTypedEl.textContent = '';
            cvCursorEl.style.display = 'none';
            const badge = document.createElement('span');   // command 显示于页面右上角
            badge.id = 'cvCmdBadge';
            badge.textContent = t('cv.cmdBadge', 'command');
            document.body.appendChild(badge);
            document.body.classList.remove('cursoron');   // 指令模式不使用自带光标，恢复系统光标
            /* 输入位置 = 底部输入框：转为非动态可输入文本框 */
            cvInputShell.style.transition = 'opacity .3s';
            const sp = cvInputShell.querySelector('.cv-input-placeholder');
            cvInputShell.style.opacity = '1';
            if (sp) { sp.focus(); }
        }
        function cvShowOut(html) {   // 指令反馈：小字边框框承载
            let box = $('cvCmdOut');
            if (!box) {
                cvTypedEl.style.display = 'none';
                if (cvCursorEl) cvCursorEl.style.display = 'none';
                box = document.createElement('div');
                box.id = 'cvCmdOut';
                cvTitleWrap.appendChild(box);
            }
            box.innerHTML = html;
        }
        /* 指令+复制按钮：完整指令一键复制暂存 */
        function cvShowOutCmd(cmdText, note) {
            let box = $('cvCmdOut');
            if (!box) {
                cvTypedEl.style.display = 'none';
                if (cvCursorEl) cvCursorEl.style.display = 'none';
                box = document.createElement('div');
                box.id = 'cvCmdOut';
                cvTitleWrap.appendChild(box);
            }
            box.innerHTML = '';
            if (note) {
                const n = document.createElement('div');
                n.textContent = note;
                box.appendChild(n);
            }
            const btn = document.createElement('button');
            btn.className = 'cv-copy-btn';
            btn.textContent = t('cv.copyCmd', ' 复制指令');
            btn.onclick = () => {
                const done = () => {
                    btn.textContent = t('cv.copied', ' 已复制');
                    setTimeout(() => { btn.textContent = t('cv.copyCmd', ' 复制指令'); }, 1600);
                };
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(cmdText).then(done).catch(() => cvFallbackCopy(cmdText, done));
                } else cvFallbackCopy(cmdText, done);
            };
            box.appendChild(btn);
            const pre = document.createElement('div');
            pre.textContent = cmdText;
            pre.style.marginTop = '6px';
            box.appendChild(pre);
        }
        function cvFallbackCopy(text, cb) {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            try { document.execCommand('copy'); } catch (e) {}
            ta.remove();
            if (cb) cb();
        }

        /* 通用 "key=value" 引号参数解析（apiset/desktopset/encry/decry 共用） */
        function cvParseQParams(s) {
            const kv = {};
            String(s || '').replace(/(\w+)\s*=\s*"([^"]*)"/g, (a, k, v) => { kv[k.toLowerCase()] = v; });
 return kv;
 }
 function cvFillInput(txt) { // 指令执行后回填输入框（用户直接回车执行下一条）
 const sp = cvInputShell.querySelector('.cv-input-placeholder');
 if (sp) { sp.innerHTML = txt; sp.focus(); }
 }
 function cvMaskKey(k) { return k.length > 8 ? k.slice(0, 4) + '…' + k.slice(-4) : '****'; }

 /* apiset：apiset bailian|deepseek key="..." url="..." —— 立即生效 */
 async function cvCmdApiset(t) {
 const m = t.match(/^apiset\s+(\S+)([\s\S]*)$/i);
 if (!m) { cvShowOut(t('cv.apisetUsage', ' 格式：apiset bailian|deepseek key="..." url="..."（url 可省略）')); return; }
 const target = m[1].toLowerCase();
 const kv = cvParseQParams(m[2]);
 const key = (kv.key || '').trim(), url = (kv.url || '').trim();
 if (target !== 'bailian' && target !== 'deepseek') {
 cvShowOut(t('cv.unknownProv', ' 未知服务商「{p}」（可用：bailian / deepseek）').replace('{p}', target));
 return;
 }
 if (!key) { cvShowOut(t('cv.apisetNeedKey', ' apiset {p} 需要 key="API Key"').replace('{p}', target)); return; }
 S.providers[target].key = key;
 if (url) S.providers[target].base = url;
 save();
 let msg = t('cv.apisetOk', ' {p} 已设置：key="{k}"{u}').replace('{p}', PROV_NAME[target] || target).replace('{k}', cvMaskKey(key)).replace('{u}', url ? ' url=' + url : '');
 if (coreConnected) {
 await _saveLlmToCore(target, S.providers[target]);
 msg += t('cv.savedToCore', '，已加密保存到 CodeChat');
 } else msg += t('cv.keyPending', '（CodeChat 未连接，Key 暂存浏览器，连接后自动补存）');
 cvShowOut(msg);
 }

 /* desktopset：desktopset wide="0~1" speed="0~1" lon="0~1"（百分比，0.01 精度） */
 function cvCmdDesktopset(t) {
 const kv = {}, bad = [];
 String(t).replace(/(\w+)\s*=\s*"([^"]*)"/g, (a, k, v) => {
                const f = parseFloat(v);
                if (isNaN(f) || f < 0 || f > 1) { bad.push(k); return; }
                kv[k.toLowerCase()] = Math.round(f * 100) / 100;
            });
            if (bad.length || !Object.keys(kv).length) {
                cvShowOut(t('cv.desktopsetUsage', ' 格式：desktopset wide="0~1" speed="0~1" lon="0~1"（百分比，0.01 精度，可只给部分参数）'));
                return;
            }
            const R = { wide: ['spacing', 20, 60, t('cv.spacing', '线条间距')], speed: ['speed', 20, 300, t('cv.speedShort', '流动速度')], lon: ['glowLen', 80, 320, t('cv.glowLenShort', '光带长度')] };
            S.settings.desktopset = S.settings.desktopset || {};
            const parts = [];
            for (const k in R) {
                if (kv[k] === undefined) continue;
                cvCfg[R[k][0]] = R[k][1] + kv[k] * (R[k][2] - R[k][1]);
                S.settings.desktopset[k] = kv[k];
                parts.push(R[k][3] + '=' + kv[k] + ' → ' + Math.round(cvCfg[R[k][0]]));
            }
            cvBuildLines();
            cvBuildGlow();
            save();
            cvShowOut(t('cv.desktopsetOk', ' 已立即生效并保存：{parts}（0=最疏/最慢/最短，1=最密/最快/最长）').replace('{parts}', parts.join(t('common.comma', '，'))));
        }

        /* encry/decry：复用 CodeChat API 密码器；桥未接入时直接返回 null */
        async function cvCmdEncry(t, mode) {
            const kv = cvParseQParams(t.replace(/^\w+\s+/, ''));
            const key = kv.key || '';
            if (!key) {
                cvShowOut(mode === 'encry' ? t('cv.encryUsage', ' 格式：encry key="密钥(≤768B)" text="内容(≤16KB)"')
                    : t('cv.decryUsage', ' 格式：decry key="密钥" ciphertext="密文"'));
                return;
            }
            if (mode === 'encry') {
                const text = kv.text || '';
                if (!text) { cvShowOut(t('cv.encryNeedText', ' encry 需要 text="待加密内容"')); return; }
                if (!coreConnected) { cvShowOut('null'); return; }
                cvShowOut(t('cv.encrypting', ' CodeChat 加密中…'));
                try {
                    const r = await coreApi('/api/tool/encry', { key, text });
                    const ct = r && r.output && r.output.ciphertext;
                    if (!ct) { cvShowOut(t('cv.noCiphertext', ' CodeChat 未返回密文')); return; }
                    cvLastEncryCmd = 'key="' + key + '" ciphertext="' + ct + '"';
                    cvShowOutCmd(cvLastEncryCmd, t('cv.encrypted', ' 加密完成（{n} 字 → 密文 {c} 字符）——输入框已填入 encry copy，按 Enter 自动复制').replace('{n}', text.length).replace('{c}', ct.length));
                    cvFillInput('encry copy');
                } catch (e) { cvShowOut(t('cv.encryptFailed', ' 加密失败：') + e.message); }
            } else {
                const ct = kv.ciphertext || '';
                if (!ct) { cvShowOut(t('cv.decryNeedCt', ' decry 需要 ciphertext="密文"')); return; }
                if (!coreConnected) { cvShowOut('null'); return; }
                cvShowOut(t('cv.decrypting', ' CodeChat 解密中…'));
                try {
                    const r = await coreApi('/api/tool/decry', { key, ciphertext: ct });
                    const plain = r && r.output && r.output.text;
                    if (plain === undefined || plain === null) { cvShowOut(t('cv.noPlaintext', ' CodeChat 未返回明文')); return; }
                    cvLastDecryText = String(plain);
                    cvShowOutCmd(cvLastDecryText, t('cv.decrypted', ' 解密完成——输入框已填入 decry copy，按 Enter 复制明文'));
                    cvFillInput('decry copy');
                } catch (e) { cvShowOut(t('cv.decryptFailed', ' 解密失败：') + e.message); }
            }
        }

        function cvRunCmd(raw) {
            const t = (raw || '').trim();
            const low = t.toLowerCase().replace(/^\//, '');
            if (!t) return;
            if (low === 'help') {
                cvShowOut(t('cv.help', '指令帮助\nhelp —— 显示帮助\niconout ["目标"] —— 选图设置头像（128×128 PNG，默认目标 user）\napiset bailian|deepseek key="..." url="..." —— 设置 API Key，立即生效；CodeChat 在线自动保存到本机后端\ndesktopset wide="0~1" speed="0~1" lon="0~1" —— 封面线条：间距/速度/光带长度（百分比，0.01 精度，可只给部分）\nencry key="..." text="..." —— 加密文本（key≤768B，text≤16KB，需 CodeChat 在线；完成后输入框自动填入 encry copy，回车复制）\ndecry key="..." ciphertext="..." —— 解密 encry 密文（需 CodeChat 在线）'));
                return;
            }
            if (low === 'encry copy') {
                if (!cvLastEncryCmd) { cvShowOut(t('cv.nothingToCopyE', ' 暂无可复制的内容——先执行 encry 生成')); return; }
                const doneE = () => cvShowOut(t('cv.copiedCipher', ' 已复制 key= 与 ciphertext='));
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(cvLastEncryCmd).then(doneE).catch(() => cvFallbackCopy(cvLastEncryCmd, doneE));
                } else cvFallbackCopy(cvLastEncryCmd, doneE);
                return;
            }
            if (low === 'decry copy') {
                if (!cvLastDecryText) { cvShowOut(t('cv.nothingToCopyD', ' 暂无可复制的内容——先执行 decry 解密')); return; }
                const doneD = () => cvShowOut(t('cv.copiedPlain', ' 已复制解密明文'));
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(cvLastDecryText).then(doneD).catch(() => cvFallbackCopy(cvLastDecryText, doneD));
                } else cvFallbackCopy(cvLastDecryText, doneD);
                return;
            }
            if (low.indexOf('apiset') === 0) { cvCmdApiset(t); return; }
            if (low.indexOf('desktopset') === 0) { cvCmdDesktopset(t); return; }
            if (low.indexOf('encry') === 0) { cvCmdEncry(t, 'encry'); return; }
            if (low.indexOf('decry') === 0) { cvCmdEncry(t, 'decry'); return; }
            if (low === 'iconout copy' || low === 'copy') {
                /* 一键复制最近一次生成的完整指令 */
                if (!cvLastIconCmd) { cvShowOut(t('cv.nothingToCopyI', ' 暂无可复制的指令——先执行 iconout 生成')); return; }
                const done = () => cvShowOut(t('cv.copiedIcon', ' 已复制到剪贴板（可粘贴到任意会话输入框使用）'));
                if (navigator.clipboard && navigator.clipboard.writeText) {
                    navigator.clipboard.writeText(cvLastIconCmd).then(done).catch(() => cvFallbackCopy(cvLastIconCmd, done));
                } else cvFallbackCopy(cvLastIconCmd, done);
                return;
            }
            if (low.indexOf('iconout') === 0) {
                /* 拖放交互：等待用户把图片拖入窗口，Enter 确认（无系统弹窗） */
                const tm = t.match(/iconout\s+"([^"]+)"/i);
 const target = tm ? tm[1].trim() : 'user';
 cvDropState = { target: target, dataUrl: '', name: '' };
 cvShowOut(t('cv.dropImage', ' 等待图片：请将要设为头像的图片拖入窗口任意位置，然后按 Enter 确认（Esc 取消）'));
 return;
 }
 cvShowOut(t('cv.unknownCmd', ' 未知指令：help / iconout ["目标"] / apiset / desktopset / encry / decry'));
        }
        /* 窗口拖放：指令模式且 iconout 等待中接收图片 */
        window.addEventListener('dragover', e => { if (cvCmdMode) e.preventDefault(); });
        window.addEventListener('drop', e => {
            if (!cvCmdMode || !cvDropState) return;
            e.preventDefault();
            const f = e.dataTransfer.files && e.dataTransfer.files[0];
            if (!f) return;
            if (!/^image\//.test(f.type)) { cvShowOut(t('cv.notImage', ' 拖入的不是图片文件，请拖入 .jpg / .png 等图片')); return; }
            const r = new FileReader();
            r.onload = () => {
                cvDropState.dataUrl = r.result;
                cvDropState.name = f.name;
                cvShowOut(t('cv.imageReceived', '已接收图片：{name}（{size} KB）\n按 Enter 确认设置头像，Esc 取消').replace('{name}', f.name).replace('{size}', Math.max(1, Math.round(f.size / 1024))));
            };
            r.readAsDataURL(f);
        });
        cvTypedEl.addEventListener('keydown', e => {
            if (!cvCmdMode) return;
            if (e.key === 'Enter') {
                e.preventDefault();
                cvRunCmd(cvTypedEl.textContent);
            } else if (e.key === 'Escape') {
                e.preventDefault();
                const now = Date.now();
                if (now - cvEscArmed < 1500) { location.reload(); return; }   // 两下 Esc 重载页面
                cvEscArmed = now;
                cvTypedEl.textContent = '';
            }
        });

        cvInputShell.addEventListener('click', () => {
            /* 指令模式下点击不进入会话，仅聚焦输入 */
            const sp = cvInputShell.querySelector('.cv-input-placeholder');
            if (cvCmdMode) { if (sp) sp.focus(); return; }
            const txt = (sp && sp.textContent || '').trim();
            enterDefaultChat();
            if (txt) {
                if (/^(\/?)(help|iconout|iconset|apiset|desktopset|encry|decry)\b/i.test(txt)) setCmdMode(true);
                $('inpMsg').value = txt;
            }
        });
        cvInputShell.addEventListener('keydown', e => {
            if (e.key === 'Enter' && (e.shiftKey || e.ctrlKey)) {
                e.preventDefault();
                cvEnterCmdMode();          // 组合键：就地指令模式（不进入会话）
                return;
            }
            if (e.key === 'Enter') {
                e.preventDefault();
                const sp = cvInputShell.querySelector('.cv-input-placeholder');
                const txt = (sp && sp.textContent || '').trim();
                if (cvCmdMode) {
                    if (cvDropState) {          // 拖图确认
                        if (!cvDropState.dataUrl) {
                            cvShowOut(t('cv.noImageYet', ' 尚未拖入图片：请将图片拖入窗口后按 Enter'));
                            return;
                        }
                        const ds = cvDropState;
                        cvDropState = null;
                        cvApplyImage(ds.dataUrl, ds.target);
                        if (sp) { sp.innerHTML = '<br>'; sp.focus(); }
                        return;
                    }
                    cvRunCmd(txt);              // 常规指令就地执行后保持可编辑
                    if (sp) { sp.innerHTML = '<br>'; sp.focus(); }
                    return;
                }
                enterDefaultChat();
                if (txt) {
                    if (/^(\/?)(help|iconout|iconset|apiset|desktopset|encry|decry)\b/i.test(txt)) setCmdMode(true);
                    $('inpMsg').value = txt;
                }
                return;
            }
            if (e.key === 'Escape') {
                e.preventDefault();
                if (cvCmdMode) {
                    if (cvDropState) {          // 第一次 Esc 取消拖图等待
                        cvDropState = null;
                        cvShowOut(t('cv.dropCancelled', '已取消图片接收，可继续输入指令'));
                        return;
                    }
                    const now = Date.now();     // 两下 Esc 重新加载页面退出指令模式
                    if (now - cvEscArmed < 1500) { location.reload(); return; }
                    cvEscArmed = now;
                    const sp = cvInputShell.querySelector('.cv-input-placeholder');
                    if (sp) sp.textContent = '';
                    return;
                }
                const sp = cvInputShell.querySelector('.cv-input-placeholder');
                if (sp) sp.textContent = '';
            }
        });
        /* 封面组合键：Shift+Enter / Ctrl+Enter 就地进入指令模式（不进入会话） */
        document.addEventListener('keydown', e => {
            if (coverActive && e.key === 'Enter' && (e.shiftKey || e.ctrlKey)) {
                e.preventDefault();
                cvEnterCmdMode();
            }
        });
        $('cvNewGroup').addEventListener('click', () => coverNewSession('group'));
        $('cvNewAgent').addEventListener('click', () => coverNewSession('agent'));
        $('cvNewAgent2').addEventListener('click', () => coverNewSession('agent2'));
        $('btnGoCover').addEventListener('click', () => { if (!S.running) enterCover(); });

        document.addEventListener('visibilitychange', () => {
            ensureLoop();
            if (document.hidden) {
                cvStop();
                if (cvUniverse) cvUniverse.stop();
            } else if (coverActive) applyCoverEffect();
        });
        for (const type of ['pointermove', 'pointerdown', 'touchstart', 'wheel', 'keydown']) {
            document.addEventListener(type, cvActivity, { passive: true });
        }

        /* ---- 封面启动 ---- */
        applyCoverEffect();
        (function cvWaitGesture() {
            const onMove = () => {
                document.removeEventListener('pointermove', onMove);
                document.removeEventListener('touchstart', onMove);
                cvPlayIntro();
            };
            document.addEventListener('pointermove', onMove, { passive: true });
            document.addEventListener('touchstart', onMove, { passive: true });
            // 不依赖首次指针手势：桌面与触屏都会自动进入可见内容。
            setTimeout(cvPlayIntro, 500);
        })();

        /* ---------------- 启动 ---------------- */
        const uiDescriptionReady = loadUiDescription();   // 动态语言目录与 UI 描述
        initMoreWinCards();
        bindSettings();
        bindAccountSettings();
        renderAll();
        applyUI();
        confirmCoreConnection();
        /* 启动 System 账户实时观察流：浏览器只是视图，刷新/断网重连不影响运行器执行任务 */
        setTimeout(() => { try { if (typeof initSystemStreamClient === 'function') initSystemStreamClient(); } catch (e) {} }, 300);
