        /* ================= EPIP 插件管理（运行时缓存，不写入 localStorage） ================= */
        const EPIP_STATE = {
            directory: '', plugins: [], prompts: [], scannedAt: 0,
            busy: false, loaded: false, error: '', notice: ''
        };
        const DSH_STATE = {
            directory: '', plugins: [], tools: [], pluginTools: [], runtime: [], scannedAt: 0,
            busy: false, loaded: false, error: '', notice: ''
        };

        function epipSupported() {
            return Array.isArray(S.core && S.core.tools) && S.core.tools.some(t => t.id === 'plugin');
        }

        function renderPlugins() {
            const listEl = $('pluginList'), summaryEl = $('pluginSummary'), dirEl = $('pluginDirectory');
            const noticeEl = $('pluginNotice'), refreshBtn = $('btnPluginRefresh');
            if (!listEl || !summaryEl || !dirEl || !noticeEl || !refreshBtn) return;
            const supported = coreConnected && epipSupported();
            const validCount = EPIP_STATE.plugins.filter(p => p.valid).length;
            const enabledCount = EPIP_STATE.plugins.filter(p => p.valid && p.enabled).length;
            refreshBtn.disabled = EPIP_STATE.busy || !supported;
            refreshBtn.textContent = EPIP_STATE.busy ? t('common.busy', '处理中…') : t('plugins.refresh', '↻ 刷新');
            if (!coreConnected) {
                summaryEl.innerHTML = '<strong>' + t('plugins.epipTitle', 'EPIP 插件') + '</strong>' + t('plugins.waiting', '等待 CodeChat 连接');
            } else if (!epipSupported()) {
                summaryEl.innerHTML = '<strong>' + t('plugins.epipTitle', 'EPIP 插件') + '</strong>' + t('plugins.needV2', '需要 CodeChat v2.0.0+');
            } else {
                summaryEl.innerHTML = '<strong>' + t('plugins.count', '{v} 个可用 · {e} 个已启用').replace('{v}', validCount).replace('{e}', enabledCount) + '</strong>' +
                    (EPIP_STATE.busy ? t('plugins.syncing', '正在与 CodeChat 同步') : t('plugins.stateSaved', '启用状态由 CodeChat 端保存'));
            }
            dirEl.textContent = t('plugins.dirLabel', '目录：') + (EPIP_STATE.directory || 'ai-agent/plugin/*.epip');
            if (!supported) {
                listEl.innerHTML = '<div class="plugin-empty">' + (coreConnected ?
                    t('plugins.noTool', '当前 CodeChat 未提供 plugin 工具。请升级 CodeChat 后重新握手。') : t('plugins.empty', '连接 CodeChat 后，可扫描并管理 .epip 插件。')) + '</div>';
            } else if (!EPIP_STATE.plugins.length) {
                listEl.innerHTML = '<div class="plugin-empty">' + (EPIP_STATE.loaded ?
                    t('plugins.dirEmpty', '目录中暂无 .epip 包。放入插件后点击「刷新」。') : t('plugins.reading', '正在读取插件目录…')) + '</div>';
            } else {
                listEl.innerHTML = EPIP_STATE.plugins.map(p => {
                    const state = p.valid ? (p.enabled ? t('plugins.enabled', '已启用') : t('plugins.disabled', '已停用')) : t('plugins.invalid', '校验失败');
                    const meta = [p.file, 'id: ' + p.id, state].filter(Boolean).join(' · ');
                    return '<div class="plugin-item' + (p.valid ? '' : ' is-disabled') + '">' +
                        '<div><div class="plugin-name">' + esc(p.name || p.id) +
                        '<span class="plugin-version">v' + esc(p.version || '0.0.0') + '</span>' +
                        (p.hidden ? '<span class="plugin-version" title="' + t('plugins.serviceTip', '服务插件：对 Agent 隐藏，启用后由 CodeChat 提供 HTTP 服务端口') + '"> ' + t('plugins.service', '服务') + '</span>' : '') + '</div>' +
                        '<div class="plugin-meta">' + esc(meta) + '</div>' +
                        (p.description ? '<div class="plugin-desc">' + esc(p.description) + '</div>' : '') +
                        (p.error ? '<div class="plugin-error">' + esc(p.error) + '</div>' : '') + '</div>' +
                        '<label class="ioswitch" title="' + (p.valid ? (p.enabled ? t('plugins.disable', '停用插件') : t('plugins.enable', '启用插件')) : t('plugins.cannotEnable', '校验失败，不可启用')) + '">' +
                        '<input class="plugin-toggle" type="checkbox" data-plugin-id="' + esc(p.id) + '" aria-label="' + t('plugins.enablePlugin', '启用插件') + ' ' +
 esc(p.name || p.id) + '"' + (p.valid && p.enabled ? ' checked' : '') +
                        ((EPIP_STATE.busy || !p.valid) ? ' disabled' : '') + '><span class="tr"></span></label></div>';
                }).join('');
            }
            noticeEl.textContent = EPIP_STATE.error || EPIP_STATE.notice;
            noticeEl.classList.toggle('error', !!EPIP_STATE.error);
        }

        async function loadEpipPlugins(refresh, quiet) {
            if (EPIP_STATE.busy) return;
            if (!coreConnected || !epipSupported()) {
                EPIP_STATE.prompts = [];
                EPIP_STATE.error = '';
                EPIP_STATE.notice = '';
                renderPlugins();
                return;
            }
            EPIP_STATE.busy = true;
            EPIP_STATE.error = '';
            EPIP_STATE.notice = refresh ? t('plugins.rescanning', '正在重新识别插件目录…') : '';
            renderPlugins();
            try {
                const data = await coreApi(refresh ? '/api/plugins/refresh' : '/api/plugins/list', {}, refresh ? 'POST' : 'GET');
                const promptData = await coreApi('/api/plugins/prompts', {}, 'GET');
                EPIP_STATE.directory = data.directory || '';
                EPIP_STATE.plugins = Array.isArray(data.plugins) ? data.plugins : [];
                EPIP_STATE.prompts = Array.isArray(promptData.prompts) ? promptData.prompts : [];
                EPIP_STATE.scannedAt = data.scannedAt || 0;
                EPIP_STATE.loaded = true;
                EPIP_STATE.notice = refresh ? t('plugins.refreshed', '刷新完成：重新识别 {n} 个包；未自动执行任何插件。').replace('{n}', EPIP_STATE.plugins.length) : '';
            } catch (e) {
                EPIP_STATE.prompts = [];
                EPIP_STATE.error = t('plugins.readFailed', '插件读取失败：') + ((e && e.message) || e);
                if (!quiet) EPIP_STATE.notice = '';
            } finally {
                EPIP_STATE.busy = false;
                renderPlugins();
                _renderAiorkPanel(EPIP_STATE.plugins || []);
            }
        }

        async function setEpipEnabled(pid, enabled) {
            if (EPIP_STATE.busy || !coreConnected) return;
            EPIP_STATE.busy = true;
            EPIP_STATE.error = '';
            EPIP_STATE.notice = enabled ? t('plugins.enabling', '正在启用插件…') : t('plugins.disabling', '正在停用插件…');
            renderPlugins();
            try {
                const data = await coreApi('/api/plugins/enabled', { id: pid, enabled: enabled });
                const promptData = await coreApi('/api/plugins/prompts', {}, 'GET');
                EPIP_STATE.directory = data.directory || EPIP_STATE.directory;
                EPIP_STATE.plugins = Array.isArray(data.plugins) ? data.plugins : EPIP_STATE.plugins;
                EPIP_STATE.prompts = Array.isArray(promptData.prompts) ? promptData.prompts : [];
                EPIP_STATE.scannedAt = data.scannedAt || EPIP_STATE.scannedAt;
                EPIP_STATE.loaded = true;
                EPIP_STATE.notice = enabled ?
                    t('plugins.enabledMsg', '已启用「{id}」：提示词将从下一轮起注入 Agent 主 AI；插件仍未自动执行。').replace('{id}', pid) :
                    t('plugins.disabledMsg', '已停用「{id}」：提示词已移除，CodeChat 端会拒绝后续执行。').replace('{id}', pid);
            } catch (e) {
                EPIP_STATE.error = t('plugins.toggleFailed', '启停失败：{msg}。请点击刷新核对 CodeChat 权威状态。').replace('{msg}', (e && e.message) || e);
            } finally {
                EPIP_STATE.busy = false;
                renderPlugins();
                _renderAiorkPanel(EPIP_STATE.plugins || []);
            }
        }

        function renderDshPlugins() {
            const list = $('dshList'), summary = $('dshSummary'), notice = $('dshNotice'), directory = $('dshDirectory');
            if (!list || !summary || !notice || !directory) return;
            const enabled = DSH_STATE.plugins.filter(p => p.valid && p.enabled).length;
            const loadedTools = (DSH_STATE.tools || []).length;
            summary.innerHTML = '<strong>' + t('plugins.dshTitle', 'DeepSeek Harness 工具插件') + '</strong>' + (coreConnected ?
                t('plugins.dshCount', '{e} 个已启用 · {t} 个工具已加载').replace('{e}', enabled).replace('{t}', loadedTools) : t('plugins.waiting', '等待 CodeChat 连接'));
            directory.textContent = t('plugins.dirLabel', '目录：') + (DSH_STATE.directory || 'codechat/data/dsh_plugin');
            if (!coreConnected) {
                list.innerHTML = '<div class="plugin-empty">' + t('plugins.dshNeedCore', '连接 CodeChat 后可管理 Harness 工具插件。') + '</div>';
            } else if (!DSH_STATE.plugins.length) {
                list.innerHTML = '<div class="plugin-empty">' + t('plugins.dshEmpty', '放入 .js/.mjs/.cjs/.ts/.mts 模块或含 dsh-plugin.json 的目录后刷新。TypeScript 需插件本地显式安装 typescript。') + '</div>';
            } else {
                const reports = Object.fromEntries((DSH_STATE.runtime || []).map(x => [x.id, x]));
                list.innerHTML = DSH_STATE.plugins.map(p => {
                    const runtime = reports[p.id] || {};
                    const error = p.error || runtime.error || '';
                    const tools = (DSH_STATE.tools || []).filter(t => t.pluginId === p.id).map(t => t.originalName ||
                        (t.function && t.function.name)).filter(Boolean);
                    const state = !p.valid ? t('plugins.invalid', '校验失败') : (p.enabled ? (runtime.loaded === false ? t('plugins.loadFailed', '加载失败') : t('plugins.enabled', '已启用')) : t('plugins.disabled', '已停用'));
                    return '<div class="plugin-item' + (p.valid ? '' : ' is-disabled') + '"><div>' +
                        '<div class="plugin-name">' + esc(p.name || p.id) + '<span class="plugin-version">v' + esc(p.version || '0.0.0') + '</span>' +
                        '<span class="plugin-version">DSH tools</span></div>' +
                        '<div class="plugin-meta">' + esc([p.file, 'id: ' + p.id, state].join(' · ')) + '</div>' +
                        (p.description ? '<div class="plugin-desc">' + esc(p.description) + '</div>' : '') +
                        (tools.length ? '<div class="plugin-desc">Tools: ' + esc(tools.join(', ')) + '</div>' : '') +
                        (error ? '<div class="plugin-error">' + esc(error) + '</div>' : '') + '</div>' +
                        '<label class="ioswitch" title="' + t('plugins.dshEnableTip', '启用会启动 Node 并执行 apply(ctx)；仅用于你明确信任的本机插件') + '">' +
                        '<input type="checkbox" data-dsh-id="' + esc(p.id) + '" aria-label="' + t('plugins.enableDsh', '启用 DeepSeek 插件') + ' ' + esc(p.id) + '"' +
                        (p.valid && p.enabled ? ' checked' : '') + ((DSH_STATE.busy || !p.valid) ? ' disabled' : '') +
                        '><span class="tr"></span></label></div>';
                }).join('');
            }
            notice.textContent = DSH_STATE.error || DSH_STATE.notice;
            notice.classList.toggle('error', !!DSH_STATE.error);
        }

        async function loadDshPlugins(refresh) {
            if (DSH_STATE.busy) return;
            if (!coreConnected) { DSH_STATE.pluginTools = []; renderDshPlugins(); return; }
            DSH_STATE.busy = true; DSH_STATE.error = '';
            DSH_STATE.notice = refresh ? t('plugins.dshScanning', '正在扫描并重新加载已启用的 Harness 插件…') : '';
            renderDshPlugins();
            try {
                const data = await coreApi(refresh ? '/api/plugins/dsh/refresh' : '/api/plugins/dsh/catalog', {}, refresh ? 'POST' : 'GET', 60000);
                DSH_STATE.directory = data.directory || '';
                DSH_STATE.plugins = Array.isArray(data.plugins) ? data.plugins : [];
                DSH_STATE.tools = Array.isArray(data.tools) ? data.tools : [];
                DSH_STATE.pluginTools = DSH_STATE.tools.map(x => Object.assign({ source: 'dsh' }, x));
                DSH_STATE.runtime = Array.isArray(data.runtime) ? data.runtime : [];
                DSH_STATE.scannedAt = data.scannedAt || 0;
                DSH_STATE.loaded = true;
                DSH_STATE.error = data.error || '';
                DSH_STATE.notice = refresh ? t('plugins.dshRefreshed', '刷新完成：静态扫描未执行停用插件；已启用插件已重新执行 apply(ctx)。') : '';
            } catch (e) {
                DSH_STATE.tools = []; DSH_STATE.pluginTools = [];
                DSH_STATE.error = t('plugins.dshReadFailed', 'DeepSeek 插件读取失败：') + (e.message || e);
            } finally { DSH_STATE.busy = false; renderDshPlugins(); }
        }

        async function setDshEnabled(pid, enabled) {
            if (DSH_STATE.busy || !coreConnected) return;
            DSH_STATE.busy = true; DSH_STATE.error = '';
            DSH_STATE.notice = enabled ? t('plugins.dshApplying', '正在启动 Node 并执行插件 apply(ctx)…') : t('plugins.dshRemoving', '正在卸载插件并执行清理函数…');
            renderDshPlugins();
            try {
                const data = await coreApi('/api/plugins/dsh/enabled', { id: pid, enabled: enabled }, 'POST', 60000);
                DSH_STATE.plugins = Array.isArray(data.plugins) ? data.plugins : DSH_STATE.plugins;
                DSH_STATE.tools = Array.isArray(data.tools) ? data.tools : [];
                DSH_STATE.pluginTools = DSH_STATE.tools.map(x => Object.assign({ source: 'dsh' }, x));
                DSH_STATE.runtime = Array.isArray(data.runtime) ? data.runtime : [];
                DSH_STATE.error = data.error || '';
                DSH_STATE.notice = enabled ? t('plugins.dshEnabledMsg', '插件启用流程完成；只有成功加载的工具会进入原生目录。') : t('plugins.dshDisabledMsg', '插件已停用，工具目录已移除。');
            } catch (e) { DSH_STATE.error = t('plugins.dshToggleFailed', 'DeepSeek 插件启停失败：') + (e.message || e); }
            finally { DSH_STATE.busy = false; renderDshPlugins(); }
        }

        /* ================= AI 编排端口面板（ai_ork 服务插件） =================
           死代码原则：未启用 ai_ork 时卡片隐藏、下列函数全部不执行 */
        const AIORK_UI = { token: null };

        function _aiorkFindPlugin(plugins) {
            return (plugins || []).find(p => p.id === 'ai_ork' && p.valid) || null;
        }

        function _renderAiorkPanel(plugins) {
            const card = $('cardAiOrk');
            if (!card) return;
            const p = _aiorkFindPlugin(plugins);
            const active = !!(p && p.enabled);
            card.style.display = active ? '' : 'none';   // 未启用 = 完全隐藏，等同死代码
            if (!active) { AIORK_UI.token = null; return; }
            $('aiorkStatus').textContent = AIORK_UI.token ?
                t('aiork.opened', '端口已开放：ork_token 已生成（额度见 register 返回）。token 仅本次页面加载内展示，刷新后请重新开放。') :
                t('aiork.notOpened', '端口运行中，尚未开放 token。点击「开放端口」生成 ork_token 供外部前端使用。');
            $('btnAiorkRotate').disabled = !AIORK_UI.token;
            $('aiorkTokenWrap').style.display = AIORK_UI.token ? '' : 'none';
            if (AIORK_UI.token) $('inpAiorkToken').value = AIORK_UI.token;
        }

        async function _aiorkRegister() {
            if (!coreConnected || !(S.core || {}).token) {
                $('aiorkStatus').textContent = t('aiork.noCore', 'CodeChat 未连接，无法开放端口。');
                return;
            }
            $('aiorkStatus').textContent = t('aiork.opening', '正在开放端口…');
            try {
                /* 推送服务商 key/base 快照（成员 key 只存浏览器，端口靠注册快照代发 LLM） */
                const providers = {};
                for (const k of Object.keys(S.providers || {})) {
                    const v = S.providers[k] || {};
                    if (v.key) providers[k] = { key: v.key, base: v.base || '' };
                }
                const ss = SESS();
                const m0 = ss && ss.members && ss.members[0];
                const r = await fetch((S.core.url || '').replace(/\/+$/, '') + '/api/aiork/register', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        quota: 500,
                        providers: providers,
                        default_member: m0 ? { label: m0.label, provider: m0.provider, model: m0.model } : null
                    })
                });
                const data = await r.json();
                if (!data.success) throw new Error(data.error || 'register failed');
                AIORK_UI.token = data.ork_token;
                $('aiorkStatus').textContent = t('aiork.openedWithQuota', '端口已开放：ork_token 已生成，call 额度 {n} 次。请立即复制给开发者前端；token 轮换后旧 token 立即失效。').replace('{n}', data.quota);
                $('aiorkTokenWrap').style.display = '';
                $('inpAiorkToken').value = data.ork_token;
                $('btnAiorkRotate').disabled = false;
            } catch (e) {
                $('aiorkStatus').textContent = t('aiork.openFailed', '开放端口失败：') + ((e && e.message) || e);
            }
        }

        /* ================= 后端权威存储 =================
           会话只使用 /api/codechat/* 全量 JSON 快照；设置只使用独立 frontend_config。 */
        function normalizeBridgeMembers(list, mode) {
            return (list || []).map((m, i) => {
                const label = typeof m === 'object' && m ? (m.label || m.name || ('AI' + (i + 1))) : String(m || ('AI' + (i + 1)));
                const role = mode === 'agent' ? (i === 0 ? 'lead' : 'worker') : (mode === 'agent2' && i === 0 ? 'lead' : 'chat');
                const base = mkMember(label, role, '');
                base.color = COLORS[i % COLORS.length];
                return typeof m === 'object' && m ? Object.assign(base, m, { label, role: m.role || role }) : base;
            });
        }

        /* ============ API 链路 (v5.0) ============
           连接桥后：内存中的 Key（后端解密回填或手输）→ 实测回传 → 非 API Key 错误即默认通过
           → 把正确的 Key 覆写进桥配置。判断依据为回传代码：HTTP 401/403 或错误体提示
           invalid_api_key / Incorrect API key / unauthorized 视为 Key 错误，其余（超时、5xx、
           限流等）一律默认通过。 */
        function isApiKeyError(e) {
            const msg = String((e && e.message) || e);
            if (/HTTP\s+(401|403)\b/.test(msg)) return true;
            if (/invalid_api_key|incorrect api key|api[\s_-]*key[^\n]{0,40}(invalid|error)|unauthorized/i.test(msg)) return true;
            return false;
        }

        /* ============ uploads 双写 + 按需拉取 ============
           文件内容主体存 CodeChat codechat/uploads/<会话id>/（_manifest.json 记录归属），
           浏览器只留文件名/大小元数据；聊天进行时随 save() 双写推送，
           渲染/复制/下载时按需拉取，不预载。 */
        function _b64encodeText(str) {
            const bytes = new TextEncoder().encode(str);
            let bin = '';
            for (let i = 0; i < bytes.length; i += 0x8000)
                bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
            return btoa(bin);
        }
        function _b64decodeText(b64) {
            const bin = atob(b64 || '');
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return new TextDecoder().decode(bytes);
        }

        /* 双写之 CodeChat：会话 vfs 中的文件推送到 uploads 目录（_vfsStored 防重传） */
        async function coreSaveUpload(ss, fileName) {
            if (!coreConnected || !ss || !ss.vfs || ss.vfs[fileName] === undefined) return;
            ss._vfsStored = ss._vfsStored || {};
            if (ss._vfsStored[fileName]) return;
            try {
                await coreApi('/api/uploads/save', {
                    session_id: ss.id, name: fileName,
                    data_b64: _b64encodeText(ss.vfs[fileName])
                });
                ss._vfsStored[fileName] = true;
            } catch (e) { /* 桥抖动：下次 save 重试（内容仍在内存） */ }
        }

        /* 按需拉取：内存无内容时从 CodeChat uploads 取回（渲染/复制/下载/AI 使用文件前调用） */
        async function ensureFileContent(ss, fileName) {
            if (!ss || !fileName) return '';
            if (ss.vfs && ss.vfs[fileName] !== undefined) return ss.vfs[fileName];
            if (!coreConnected) return '';
            try {
                const r = await coreApi('/api/uploads/get?session_id=' + encodeURIComponent(ss.id)
                    + '&name=' + encodeURIComponent(fileName), {}, 'GET');
                const content = _b64decodeText(r.file && r.file.data_b64);
                ss.vfs = ss.vfs || {};
                ss.vfs[fileName] = content;
                return content;
            } catch (e) { return ''; }
        }

        /* 零成本探测：GET {base}/models 检测 Key 有效性——不消耗任何 token、
           不依赖模型名（模型索引错误/限流/额度状态均不影响判定）。
           规则：仅当回传明确为 API Key 错误（401/403/invalid_api_key）时失败，其余一律默认通过。 */
        async function probeApiKey(prov) {
            const p = S.providers[prov];
            if (!p) throw new Error((PROV_NAME[prov] || prov) + ' ' + t('api.notConfigured', '未配置'));
            /* llama.cpp 本地接入：密钥可选，无 key 照常测连通性 */
            if (!p.key && prov !== 'llama') throw new Error((PROV_NAME[prov] || prov) + ' ' + t('api.noKey', '未填写 API Key'));
            let base = String(p.base || '').replace(/\/+$/, '');
            if (!base) throw new Error(t('api.noBase', '未填写 Base URL'));

            /* llama.cpp 本地服务：轻量握手（绝不调用 /chat/completions 推理端点——避免空耗电力）。
               路径：/health（服务级探活，不加载模型）优先，/v1/models 兜底；
               base 无 /v1 后缀自动补（llama-server 的 OpenAI 兼容面在 /v1/*）。
               注意：本地服务连接失败 = 未启动，绝不放行（与云端跨域兜底不同）。 */
            if (prov === 'llama') {
                if (!/\/v1$/.test(base)) base += '/v1';
                const root = base.replace(/\/v1$/, '');
                let lastErr = '';
                try {
                    const r = await fetch(root + '/health', { signal: AbortSignal.timeout(3000) });
                    if (r.ok) return true;   /* llama-server 在线（/health 不触碰模型） */
                    lastErr = 'HTTP ' + r.status;
                } catch (e) { lastErr = (e && e.message) || String(e); }
                try {
                    const r2 = await fetch(base + '/models', { headers: p.key ? { 'Authorization': 'Bearer ' + p.key } : {}, signal: AbortSignal.timeout(3000) });
                    if (r2.ok) return true;
                    lastErr = 'HTTP ' + r2.status;
                } catch (e) { lastErr = (e && e.message) || String(e); }
                throw new Error(t('api.llamaUnreachable', '无法连接 llama.cpp 服务（{root}）：{err}。请确认 llama-server 已启动（本检测仅走 /health 与 /v1/models 轻量握手，不调用推理端点）。')
                    .replace('{root}', root).replace('{err}', lastErr));
            }

            let res = null;
            try {
                res = await fetch(base + '/models', { headers: p.key ? { 'Authorization': 'Bearer ' + p.key } : {} });
            } catch (e) {
                return true;   // 云端网络层失败（跨域/DNS）：无法判定 Key，按规则默认通过
            }
            if (res.ok) return true;
            const t = await res.text();
            const msg = 'HTTP ' + res.status + (t ? ' · ' + t.slice(0, 180) : '');
            if (isApiKeyError(new Error(msg))) throw new Error(msg);   // 明确的 Key 错误才判失败
            return true;   // 其他一切（模型索引/限流/服务端): Key 视为有效
        }

        /* ================= llama.cpp 前端主导自启动 =================
           每次页面生命周期最多执行一次，且必须先完成 CodeChat 握手与 llama_sched 配置回读。
           顺序固定：现有配置连接 → CodeChat 进程侦察 → 有进程仅重试连接 / 无进程才 ensure main → 再连接。
           任何已有进程或状态侦察失败的分支都绝不调用 ensure，避免替换用户已有服务。 */
        let _llamaAutoStartStarted = false;
        let _llamaAutoStartPromise = null;
        function setLlamaAutoStartNote(text, ok) {
            const note = $('llNote');
            if (note) note.textContent = text;
            const result = $('testLlama');
            if (result) {
                result.textContent = text;
                result.style.color = ok ? '#30D158' : '#FF9F0A';
            }
        }
        async function runLlamaFrontendAutostart() {
            const cfg = llamaSchedCfg();
            if (!cfg.auto) return { ok: true, action: 'auto-off' };
            if (!coreConnected) return { ok: false, action: 'core-offline' };

            setLlamaAutoStartNote(t('llama.autoConnecting', 'llama.cpp 自启动：正在按现有配置连接…'), true);
            try {
                await probeApiKey('llama');
                setLlamaAutoStartNote(t('llama.alreadyConnected', ' llama.cpp 已连接，无需调度'), true);
                return { ok: true, action: 'connected' };
            } catch (e) { /* 只有首次连接失败才进入进程侦察。 */ }

            let status;
            try {
                status = await coreApi('/api/llama/status', {});
            } catch (e) {
                const msg = t('llama.statusFailed', ' llama.cpp 进程侦察失败，已停止自启动：') + e.message;
                setLlamaAutoStartNote(msg, false);
                return { ok: false, action: 'status-failed', error: e.message };
            }
            const output = status && status.output;
            const pids = output && Array.isArray(output.pids) ? output.pids : null;
            if (!pids) {
                const msg = t('llama.statusInvalid', ' llama.cpp 进程状态响应无效，已停止自启动');
                setLlamaAutoStartNote(msg, false);
                return { ok: false, action: 'status-invalid' };
            }

            if (pids.length > 0) {
                setLlamaAutoStartNote(t('llama.existingProcess', '检测到已有 llama.cpp 进程，正在重试连接；不会启动或替换模型…'), true);
                try {
                    await probeApiKey('llama');
                    setLlamaAutoStartNote(t('llama.existingConnected', ' 已连接现有 llama.cpp 进程'), true);
                    return { ok: true, action: 'existing-process-connected', pids: pids.slice() };
                } catch (e) {
                    const msg = t('llama.existingConnectFailed', ' 已有 llama.cpp 进程但连接仍失败，已结束尝试；未执行模型调度');
                    setLlamaAutoStartNote(msg, false);
                    return { ok: false, action: 'existing-process-connect-failed', error: e.message };
                }
            }

            setLlamaAutoStartNote(t('llama.noProcess', '未发现 llama.cpp 进程，正在通过 main.cmd 启动主模型…'), true);
            let ensured;
            try {
                /* main 启动与健康/端口/模型核验最长约 90 秒，不能使用普通请求的 20 秒超时。 */
                ensured = await coreApi('/api/llama/ensure', { task: 'main' }, 'POST', 120000);
            } catch (e) {
                const msg = t('llama.ensureFailed', ' main 模型调度失败：') + e.message;
                setLlamaAutoStartNote(msg, false);
                return { ok: false, action: 'ensure-failed', error: e.message };
            }
            const sched = ensured && ensured.output;
            if (!sched || sched.ok !== true) {
                const err = sched && sched.error ? sched.error : t('llama.noOkStatus', '调度响应缺少成功状态');
                setLlamaAutoStartNote(t('llama.ensureFailed', ' main 模型调度失败：') + err, false);
                return { ok: false, action: 'ensure-rejected', error: err };
            }
            const port = Number(sched.port);
            if (Number.isInteger(port) && port > 0 && port <= 65535) {
                /* ensure 已核验此端口上的目标模型；最终连接必须指向同一实例。 */
                S.providers.llama.base = '/llama/' + port + '/';
                const baseInput = $('inpBaseLlama');
                if (baseInput) baseInput.value = S.providers.llama.base;
                save();
            }
            setLlamaAutoStartNote(t('llama.mainVerified', 'main 模型已通过后端核验，正在连接…'), true);
            try {
                await probeApiKey('llama');
                setLlamaAutoStartNote(t('llama.mainConnected', ' main 模型已启动并连接'), true);
                return { ok: true, action: 'main-started-connected', port: sched.port || null };
            } catch (e) {
                const msg = t('llama.mainConnectFailed', ' main 模型已启动，但最终连接失败：') + e.message;
                setLlamaAutoStartNote(msg, false);
                return { ok: false, action: 'main-connect-failed', error: e.message };
            }
        }
        function startLlamaFrontendAutostart() {
            if (_llamaAutoStartStarted) return _llamaAutoStartPromise;
            _llamaAutoStartStarted = true;
            _llamaAutoStartPromise = runLlamaFrontendAutostart().catch(e => {
                const msg = t('llama.autoError', ' llama.cpp 自启动异常，已停止：') + e.message;
                setLlamaAutoStartNote(msg, false);
                return { ok: false, action: 'unexpected-error', error: e.message };
            });
            return _llamaAutoStartPromise;
        }


        /* 头像配置同步到 CodeChat：防抖推送 S.icons 到桥配置分区（/iconset 与 iconout 后触发） */
        let _iconsPushTimer = null;
        function corePushIcons() {
            if (!coreConnected || !S.icons) return;
            clearTimeout(_iconsPushTimer);
            _iconsPushTimer = setTimeout(() => {
                coreApi('/api/config/icons', { icons: S.icons }).catch(() => {});
            }, 800);
        }

        /* 保存：Key 送本机后端内部 C63 流水线加密后写入 core_config.json；浏览器不做持久化。 */
        async function _saveLlmToCore(prov, p) {
            if (!p || !p.key) return false;
            try {
                await coreApi('/api/config/llm', {
                    llm: { provider: prov, key: p.key, base: p.base || '', model: '' }
                });
                return true;
            } catch (e) { return false; }
        }

        function frontendConfigOf() {
            const copy = v => JSON.parse(JSON.stringify(v || {}));
            const settings = copy(S.settings);
            delete settings.replyLang;   // AI 输出语言由 UID 账户状态统一保存，不随用户名档案复制
            const providers = {};
            for (const name of ['bailian', 'deepseek', 'llama']) {
                providers[name] = { base: String((S.providers[name] || {}).base || '') };
            }
            return {
                format: 1,
                settings,
                ui: copy(S.ui),
                collapsed: copy(S.collapsed),
                cur: S.cur || '',
                providers,
                agentTools: copy(S.agentTools)
            };
        }

        function normalizeSession(ss) {
            if (!ss || typeof ss !== 'object') throw new Error(t('sess.invalidFormat', '会话格式无效'));
            ss.mode = ss.mode === 'chat' ? 'group' : (ss.mode || 'group');
            const base = mkSession(ss.name || t('sess.unnamed', '未命名会话'), ss.mode, [], {});
            for (const key of ['created', 'currNode', 'summary', 'currentRound', 'stats', 'task', 'scratch',
                'vfs', 'uploads', 'playbookId', 'agentFinished', 'program', 'taskList', 'taskMode', 'memo']) {
                if (ss[key] === undefined || ss[key] === null && ['taskList', 'memo', 'uploads', 'vfs'].includes(key)) {
                    ss[key] = JSON.parse(JSON.stringify(base[key]));
                }
            }
            ss.members = normalizeBridgeMembers(ss.members || [], ss.mode);
            ss.stats = Object.assign({}, base.stats, ss.stats || {});
            ss.taskList = Array.isArray(ss.taskList) ? ss.taskList : [];
            ss.memo = Array.isArray(ss.memo) ? ss.memo : [];
            ss.mcpTools = Array.isArray(ss.mcpTools) ? ss.mcpTools.map(String).filter(Boolean) : [];
            ss.tools = Array.isArray(ss.tools) ? ss.tools.map(String).filter(Boolean) : null;
            ss.uploads = Array.isArray(ss.uploads) ? ss.uploads : [];
            ss.vfs = ss.vfs && typeof ss.vfs === 'object' ? ss.vfs : {};
            ss.log = ensureBranchFields(Array.isArray(ss.log) ? ss.log : []);
            if (!ss.currNode && ss.log.length) ss.currNode = ss.log[ss.log.length - 1].id;
            if (!ss.created) ss.created = Date.now();
            if (!ss.taskMode) ss.taskMode = 'auto';
            ss._loaded = true;
            ss._backendOnly = false;
            return ss;
        }

        function sessionFromMeta(meta) {
            const mode = meta.mode === 'chat' ? 'group' : (meta.mode || 'group');
            const ss = mkSession(meta.name || t('sess.unnamed', '未命名会话'), mode, normalizeBridgeMembers(meta.members, mode));
            ss.id = meta.id;
            ss.created = meta.created || Date.now();
            ss.currentRound = meta.currentRound || 1;
            ss.log = [];
            ss._loaded = false;
            ss._backendOnly = true;
            return ss;
        }

        function applyFrontendConfig(cfg) {
            const f = freshState();
            S.settings = Object.assign(f.settings, (cfg && cfg.settings) || {});
            S.settings.replyLang = (S.account && S.account.replyLang) || 'zh';
            if (S.settings.trimMode && S.settings.autoSummary) S.settings.trimMode = false;
            if (S.settings.tokenMode && (S.settings.autoSummary || S.settings.trimMode)) S.settings.tokenMode = false;
            if (S.settings.tokenBudget === 20000) S.settings.tokenBudget = 32768;
            S.settings.tokenBudget = Math.max(8192, Math.min(2097152, Number(S.settings.tokenBudget) || 32768));
            S.settings.tokenRemainPct = Math.max(1, Math.min(50, Number(S.settings.tokenRemainPct) || 10));
            if (!cfg || !cfg.settings || !cfg.settings._nativeToolsOffMigrated) S.settings.deepseekNativeTools = false;
            S.settings._nativeToolsOffMigrated = true;
            if (!cfg || !cfg.settings || !cfg.settings._maxTokens8192Migrated) { if (S.settings.maxTokens === 512) S.settings.maxTokens = 8192; }
            S.settings._maxTokens8192Migrated = true;
            S.ui = Object.assign(f.ui, (cfg && cfg.ui) || {});
            S.ui.cursor = Object.assign(f.ui.cursor, ((cfg && cfg.ui) || {}).cursor || {});
            if (S.ui.theme !== 'dark') S.ui.theme = 'light';
            if (!['off', 'stream', 'universe'].includes(S.ui.coverEffect)) S.ui.coverEffect = 'stream';
            if (S.ui.glass && S.ui.mouse) S.ui.mouse = false;
            S.collapsed = Object.assign({}, (cfg && cfg.collapsed) || {});
            S.providers = S.providers || f.providers;
            for (const name of ['bailian', 'deepseek', 'llama']) {
                S.providers[name] = Object.assign(f.providers[name], S.providers[name] || {});
                const base = cfg && cfg.providers && cfg.providers[name] && cfg.providers[name].base;
                if (typeof base === 'string' && base) S.providers[name].base = base;
            }
            if (cfg && cfg.cur) S.cur = cfg.cur;
            /* 全局 AI 工具开关：默认全部启用，仅采纳显式布尔值 */
            S.agentTools = {};
            const at = (cfg && cfg.agentTools) || {};
            for (const k of Object.keys(at)) if (typeof at[k] === 'boolean') S.agentTools[k] = at[k];
        }

        function syncSettingsInputs() {
            const values = {
                inpKeyBailian: S.providers.bailian.key || '', inpBaseBailian: S.providers.bailian.base || '',
                inpKeyDeepseek: S.providers.deepseek.key || '', inpBaseDeepseek: S.providers.deepseek.base || '',
                inpKeyLlama: (S.providers.llama || {}).key || '', inpBaseLlama: (S.providers.llama || {}).base || ''
            };
            for (const [id, value] of Object.entries(values)) if ($(id)) $(id).value = value;
            if ($('chkDeepseekNativeTools')) $('chkDeepseekNativeTools').checked = S.settings.deepseekNativeTools === true;
        }

        async function loadBackendSession(ss, silent) {
            if (!ss || ss._loadingBackend) return false;
            if (ss._loaded === true && !ss._backendOnly) return true;
            ss._loadingBackend = true;
            try {
                const data = await coreApi('/api/codechat/load', { id: ss.id }, 'POST', 120000);
                if (!data.session || typeof data.session !== 'object') throw new Error(t('sess.emptyRecord', '会话记录为空'));
                Object.assign(ss, data.session, { id: ss.id });
                normalizeSession(ss);
                _sessionRevisions.set(ss.id, 0);
                _savedSessionRevisions.set(ss.id, 0);
                if (!silent) renderAll();
                return true;
            } catch (e) {
                if (!silent) alert('从本机 codechat 目录取回会话失败：' + e.message);
                return false;
            } finally { ss._loadingBackend = false; }
        }

        async function saveAndVerifySession(ss) {
            const rev = _sessionRevisions.get(ss.id) || 0;
            const snapshot = cleanSessionForSync(ss);
            await coreApi('/api/codechat/save', { session: snapshot }, 'POST', 120000);
            const check = await coreApi('/api/codechat/load', { id: ss.id }, 'POST', 120000);
            const remote = check.session;
            if (!remote || remote.id !== snapshot.id) throw new Error(t('sess.readbackFailed', '会话 {id} 回读校验失败').replace('{id}', ss.id));
            for (const key of SESSION_VERIFY_FIELDS) {
                if (JSON.stringify(remote[key] === undefined ? null : remote[key]) !==
                    JSON.stringify(snapshot[key] === undefined ? null : snapshot[key])) {
                    throw new Error(t('sess.fieldMismatch', '会话 {id} 的 {key} 回读不一致').replace('{id}', ss.id).replace('{key}', key));
                }
            }
            /* 只确认本次修订；校验期间若又产生新修订，保留给后续自动保存。 */
            _savedSessionRevisions.set(ss.id, rev);
        }

        async function initializeBackendState() {
            if (backendStateReady) return true;
            try {
                await initializeAccountState();
                const cfgResponse = await coreApi('/api/frontend/config', {}, 'GET');
                const listed = await coreApi('/api/codechat/list', {}, 'GET');
                const remoteList = Array.isArray(listed.chats) ? listed.chats.filter(x => x && x.id) : [];

                if (cfgResponse.exists && cfgResponse.config) applyFrontendConfig(cfgResponse.config);

                let createdSession = false;
                if (remoteList.length) {
                    S.sessions = remoteList.map(sessionFromMeta);
                    if (!S.sessions.some(x => x.id === S.cur)) S.cur = S.sessions[0].id;
                } else {
                    const fresh = normalizeSession(mkSession('AI Sync Group Chat', 'group', defaultMembers()));
                    S.sessions = [fresh];
                    S.cur = fresh.id;
                    createdSession = true;
                }

                const current = SESS();
                if (!current) throw new Error(t('sess.noCurrent', '没有可用的当前会话'));
                if (createdSession) {
                    await saveAndVerifySession(current);
                } else if (current._loaded !== true && !(await loadBackendSession(current, true))) {
                    throw new Error(t('sess.currentReadFailed', '当前会话读取失败'));
                }

                const configuredCur = cfgResponse.exists && cfgResponse.config ? (cfgResponse.config.cur || '') : '';
                if (!cfgResponse.exists || createdSession || configuredCur !== S.cur) {
                    const configRev = _configRevision;
                    await coreApi('/api/frontend/config', { config: frontendConfigOf() });
                    const verified = await coreApi('/api/frontend/config', {}, 'GET');
                    if (!verified.exists || !verified.config || verified.config.cur !== (S.cur || '')) {
                        throw new Error(t('sess.configReadbackFailed', '前端设置回读校验失败'));
                    }
                    const expected = frontendConfigOf();
                    for (const key of ['settings', 'ui', 'collapsed', 'providers', 'agentTools']) {
                        if (JSON.stringify(verified.config[key] || {}) !== JSON.stringify(expected[key] || {})) {
                            throw new Error(t('sess.configFieldMismatch', '前端设置的 {key} 回读不一致').replace('{key}', key));
                        }
                    }
                    _savedConfigRevision = configRev;
                }

                backendStateReady = true;
                const activeIds = new Set(S.sessions.map(ss => ss.id));
                for (const id of _sessionRevisions.keys()) if (!activeIds.has(id)) _sessionRevisions.delete(id);
                for (const id of _savedSessionRevisions.keys()) if (!activeIds.has(id)) _savedSessionRevisions.delete(id);
                for (const ss of S.sessions) {
                    if (!_sessionRevisions.has(ss.id)) _sessionRevisions.set(ss.id, 0);
                    if (!_savedSessionRevisions.has(ss.id)) _savedSessionRevisions.set(ss.id, 0);
                }
                S.running = false;
                S.pending = [];
                S.autoLeft = 0;
                syncSettingsInputs();
                applyUI();
                renderAll();
                return true;
            } catch (e) {
                backendStateReady = false;
                notePersistenceError(e);
                return false;
            }
        }

        /* 防抖之外的兜底：只提交有修订号的会话，未加载占位永不写入。 */
        setInterval(() => { if (coreConnected && backendStateReady) flushSave(); }, 15000);

        /* 临时网络故障只暂停同步；保留内存中的权威修订，恢复后续传且不写入聊天系统提示。 */
        function markCoreDown(reason) {
            if (!coreConnected) return;
            coreConnected = false;
            S.sessions.forEach(ss => { ss._coreNoticeDone = false; });
            renderBtns();
        }

        /* 固定同源 CodeChat 健康巡检；断线后自动重连，绝不扫描 8765～8775 或重载用户档案。 */
        setInterval(async () => {
            if (coreReconnecting) return;
            if (!coreConnected) { await confirmCoreConnection(); return; }
            try {
                const ctrl = new AbortController();
                const to = setTimeout(() => ctrl.abort(), 4000);
                const res = await fetch('/core/api/health', {
                    signal: ctrl.signal
                });
                clearTimeout(to);
                if (!res.ok) markCoreDown('HTTP ' + res.status);
            } catch (e) { markCoreDown(t('core.noResponse', '服务无响应')); }
        }, 15000);

        let coreReconnecting = false;
        async function confirmCoreConnection() {
            if (coreReconnecting) return false;
            coreReconnecting = true;
            const hadReady = backendStateReady;
            try {
                const res = await fetch('/core/api/handshake', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ client: 'code-chat', version: '27.01' })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.success) throw new Error(data.error || ('HTTP ' + res.status));

                coreConnected = true;
                S.core.url = '/core';
                S.core.tools = data.tools || [];
                __loadCoreMath(S.core.url);

                if (!hadReady) {
                    backendStateReady = false;
                    if (!(await initializeBackendState())) {
                        const msg = _persistenceError || t('core.unknownInitError', '未知初始化错误');
                        alert('本机聊天与设置初始化失败：' + msg + '\n\n请解决后端读写问题后重新连接。');
                        throw new Error(msg);
                    }
                    try {
                        const cfg = await coreApi('/api/config', {}, 'GET');
                        if (cfg.llama_sched && typeof cfg.llama_sched === 'object') {
                            S.settings.llamaSched = Object.assign(llamaSchedCfg(), cfg.llama_sched);
                        }
                        if (cfg.icons && typeof cfg.icons === 'object') {
                            if (!Object.keys(S.icons || {}).length) S.icons = cfg.icons;
                            else corePushIcons();
                        }
                    } catch (e) { }
                    try {
                        const lres2 = await coreApi('/api/config/llm', {}, 'GET');
                        const items = (lres2 && lres2.items) || {};
                        for (const prov of Object.keys(items)) {
                            if (!S.providers[prov]) continue;
                            const item = items[prov] || {};
                            if (item.key) S.providers[prov].key = item.key;
                            if (item.base) S.providers[prov].base = item.base;
                        }
                        if (!Object.keys(items).length) {
                            const lm = (lres2 && lres2.llm) || {};
                            if (lm.key) {
                                const prov = S.providers[lm.provider] ? lm.provider : 'bailian';
                                S.providers[prov].key = lm.key;
                                if (lm.base) S.providers[prov].base = lm.base;
                            }
                        }
                    } catch (e) { }
                }

                /* 初次初始化与临时断线恢复都静默进行，不向聊天写入“连接成功”。 */
                loadEpipPlugins(false, true);
                loadDshPlugins(false);
                S.sessions.forEach(s2 => { s2._coreNoticeDone = false; });
                syncSettingsInputs();
                renderAccountSettings();
                applyUI();
                applyUiLanguage();
                save();
                if (!(await flushSave())) throw new Error(_persistenceError || t('core.dataNotSaved', '数据尚未保存'));
                renderAll();
                await startLlamaFrontendAutostart();
                return true;
            } catch (e) {
                coreConnected = false;
                if (!hadReady) backendStateReady = false;
                renderAll();
                return false;
            } finally {
                coreReconnecting = false;
            }
        }

