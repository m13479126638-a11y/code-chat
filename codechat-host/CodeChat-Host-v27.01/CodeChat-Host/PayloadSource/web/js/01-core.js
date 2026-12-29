'use strict';
        /* ================= UI 描述文件机制（web/ui/app.json + web/ui/i18n/） =================
           原则：页面功能 / 布局 / 文案由 UI 文件决定，本文件只是解释器。
           单独修改 app.json / i18n 不会破坏核心功能：加载失败、字段缺失、未知组件
           一律回退 DEFAULT_UI / 跳过并告警；组件经 registerComponent 注册后按名装配。 */
        const DEFAULT_UI = {
            schema: 2, lang: 'zh',
            cover: { title: 'Code Chat', modes: ['chat', 'agent', 'agent2'] },
            views: {
                welcome: { component: 'welcomeCover', props: { modes: ['chat', 'agent', 'agent2'] } },
                chat:   { component: 'chatView',   features: ['orchestration', 'members'] },
                agent:  { component: 'agentView',  features: ['cmd', 'powershell', 'python', 'webfetch', 'textfile', 'keymouse', 'screenshot', 'sysinfo', 'exec_history', 'plugin', 'vision', 'plot', 'memo', 'tasklist', 'history', 'time', 'inquiry', 'query'] },
                agent2: { component: 'agent2View', features: ['cmd', 'powershell', 'python', 'webfetch', 'textfile', 'keymouse', 'screenshot', 'sysinfo', 'exec_history', 'plugin', 'vision', 'plot', 'time', 'write', 'memo', 'tasklist', 'history', 'query', 'inquiry'] }
            },
            sidebar: [
                { id: 'cardSess',    component: 'sessionList',     titleKey: 'sidebar.sessions', modes: ['chat', 'agent', 'agent2'], open: true },
                { id: 'cardApi',     component: 'apiSettings',     titleKey: 'sidebar.api',      modes: ['chat', 'agent', 'agent2'], open: true },
                { id: 'cardPlugins', component: 'plugins',         titleKey: 'sidebar.plugins',  modes: ['chat', 'agent', 'agent2'], feature: 'plugins' },
                { id: 'cardAiork',   component: 'aiork',           titleKey: 'sidebar.aiork',    modes: ['chat', 'agent', 'agent2'], feature: 'aiork' },
                { id: 'cardCtx',     component: 'contextSettings', titleKey: 'sidebar.context',  modes: ['chat', 'agent', 'agent2'] },
                { id: 'cardTask',    component: 'agentTaskHub',    titleKey: 'sidebar.taskHub',  modes: ['agent'] },
                { id: 'cardUi',      component: 'uiTweaks',        titleKey: 'sidebar.ui',       modes: ['chat', 'agent', 'agent2'] },
                { id: 'cardMembers', component: 'memberList',      titleKey: 'sidebar.members',  modes: ['chat', 'agent'] },
                { id: 'cardOrch',    component: 'orchestration',   titleKey: 'sidebar.orch',     modes: ['chat'], feature: 'orchestration' },
                { id: 'cardSys',     component: 'system',          titleKey: 'sidebar.system',   modes: ['chat', 'agent', 'agent2'] }
            ],
            moreSettings: {
                tabs: [
                    { id: 'more-system',   component: 'systemSettings', titleKey: 'more.system' },
                    { id: 'more-security', component: 'securitySettings', titleKey: 'more.security' },
                    { id: 'more-llamacpp', component: 'llamaSettings',  titleKey: 'more.llamacpp', feature: 'llama' },
                    { id: 'more-plugins',  component: 'pluginSettings', titleKey: 'more.plugins',  feature: 'plugins' },
                    { id: 'more-ui',       component: 'uiSettings',     titleKey: 'more.ui' }
                ]
            },
            features: { plugins: true, aiork: true, llama: true, vision: true, agent2: true, plot: true, orchestration: true }
        };
        let UI = JSON.parse(JSON.stringify(DEFAULT_UI));
        let I18N = {};
        let LANGUAGES = [];
        const COMPONENTS = {};
        const MODE_VIEW = { group: 'chat', agent: 'agent', agent2: 'agent2' };
        function registerComponent(name, def) { COMPONENTS[name] = def; }
        function uiPanelEnabled(panel) {
            if (!panel || !panel.component) return false;
            if (panel.feature && UI.features && UI.features[panel.feature] === false) return false;
            return true;
        }
        function _i18nGet(source, key) {
            if (!source || typeof source !== 'object') return undefined;
            if (Object.prototype.hasOwnProperty.call(source, key) && typeof source[key] !== 'object') return source[key];
            let cur = source;
            for (const part of String(key).split('.')) {
                if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
                cur = cur[part];
            }
            return typeof cur === 'string' || typeof cur === 'number' ? cur : undefined;
        }
        function t(key, fallback) {
            const lang = (typeof S !== 'undefined' && S.account && S.account.language) || UI.lang || 'zh';
            const v = _i18nGet(I18N[lang], key);
            if (v != null) return v;
            const vz = _i18nGet(I18N.zh, key);
            return vz != null ? vz : (fallback != null ? fallback : key);
        }
        function applyUiLanguage() {
            const account = typeof S !== 'undefined' && S.account ? S.account : { language: 'zh' };
            const lang = account.language || 'zh';
            /* 语言仅影响文字渲染：通知已加载的安全控制台 iframe 换字，不重载页面、不改变前端状态 */
            try {
                const sf = document.getElementById('securityFrame');
                if (sf && sf.contentWindow && sf.src && sf.src.indexOf('about:blank') !== 0) {
                    sf.contentWindow.postMessage({ type: 'cc-console-lang', lang }, location.origin);
                }
            } catch (e) {}
            document.documentElement.lang = lang === 'zh' ? 'zh-CN' : lang;
            document.querySelectorAll('[data-i18n]').forEach(el => {
                if (!el.dataset.i18nFallback) el.dataset.i18nFallback = el.textContent;
                el.textContent = t(el.dataset.i18n, el.dataset.i18nFallback);
            });
            document.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
                if (!el.dataset.i18nFallback) el.dataset.i18nFallback = el.getAttribute('placeholder') || '';
                el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder, el.dataset.i18nFallback));
            });
            document.querySelectorAll('[data-i18n-title]').forEach(el => {
                if (!el.dataset.i18nFallback) el.dataset.i18nFallback = el.getAttribute('title') || '';
                el.setAttribute('title', t(el.dataset.i18nTitle, el.dataset.i18nFallback));
            });
            document.querySelectorAll('[data-i18n-html]').forEach(el => {
                if (!el.dataset.i18nFallback) el.dataset.i18nFallback = el.innerHTML;
                el.innerHTML = t(el.dataset.i18nHtml, el.dataset.i18nFallback);
            });
            document.querySelectorAll('[data-i18n-aria]').forEach(el => {
                if (!el.dataset.i18nFallback) el.dataset.i18nFallback = el.getAttribute('aria-label') || '';
                el.setAttribute('aria-label', t(el.dataset.i18nAria, el.dataset.i18nFallback));
            });
            for (const panel of (UI.sidebar || [])) {
                const h3 = $(panel.id) && $(panel.id).querySelector('h3');
                if (!h3 || !panel.titleKey) continue;
                const textNode = Array.from(h3.childNodes).find(n => n.nodeType === Node.TEXT_NODE && n.nodeValue.trim());
                if (textNode) textNode.nodeValue = t(panel.titleKey, textNode.nodeValue.trim());
            }
            const coverInput = document.querySelector('.cv-input-placeholder');
            if (coverInput) coverInput.dataset.ph = t('welcome.inputPlaceholder', coverInput.dataset.ph || '');
            const send = $('btnSend');
            if (send && typeof currentUserName === 'function') send.textContent = t('chat.sendAs', '发送（{name}）').replace('{name}', currentUserName());
            const msg = $('inpMsg');
            if (msg && typeof currentUserName === 'function') msg.placeholder = t('chat.inputPlaceholder', '以 {name}: 身份发言（Enter 发送，Shift+Enter 换行）。输入 / 唤起指令模式。').replace('{name}', currentUserName());
            /* 语言切换后重渲染全部 JS 动态面板，保证无中文残留 */
            try {
                if (typeof S !== 'undefined' && S && Array.isArray(S.sessions)) {
                    if (typeof renderAll === 'function') renderAll();
                    if (typeof renderDshPlugins === 'function') renderDshPlugins();
                    if (typeof renderAgentToolsSettings === 'function' &&
                        document.querySelector('.mw-tab[data-mtab="tools"]')?.classList.contains('on')) renderAgentToolsSettings();
                    if (typeof updateCmdPanel === 'function') updateCmdPanel();
                    if (typeof updateCoverThemeButton === 'function') updateCoverThemeButton();
                    if (typeof renderThinkEffortMenu === 'function') renderThinkEffortMenu();
                    if (typeof renderWizTools2 === 'function' && $('wizMask') && $('wizMask').classList.contains('show')) renderWizTools2();
                    if (typeof cvRefreshGreeting === 'function') cvRefreshGreeting();
                }
            } catch (e) { /* 初始化早期调用时面板函数尚未就绪，忽略 */ }
        }
        function _uiMerge(base, over) {
            if (!over || typeof over !== 'object') return base;
            for (const k of Object.keys(over)) {
                const bv = base[k], ov = over[k];
                if (Array.isArray(bv) || Array.isArray(ov)) base[k] = Array.isArray(ov) ? ov : bv;
                else if (bv && ov && typeof bv === 'object' && typeof ov === 'object') _uiMerge(bv, ov);
                else if (ov !== undefined) base[k] = ov;
            }
            return base;
        }
        /* 异步加载 UI 描述与文案；任何失败都静默回退内置默认（不破坏首屏）。 */
        async function loadUiDescription() {
            try {
                const r = await fetch('ui/app.json', { cache: 'no-cache' });
                if (r.ok) {
                    const j = await r.json();
                    if (j && typeof j === 'object') UI = _uiMerge(JSON.parse(JSON.stringify(DEFAULT_UI)), j);
                }
            } catch (e) { /* 回退 DEFAULT_UI */ }
            /* 可选语言完全由内嵌 ui/i18n/*.json 驱动；新增文件即可注册，无需修改代码或清单。 */
            I18N = {};
            LANGUAGES = [];
            try {
                const r = await fetch('/host/i18n/languages', { cache: 'no-store' });
                if (r.ok) {
                    const catalog = await r.json();
                    LANGUAGES = Array.isArray(catalog.languages) ? catalog.languages.filter(x => x && x.code && x.url) : [];
                }
            } catch (e) { LANGUAGES = []; }
            for (const language of LANGUAGES) {
                try {
                    const r = await fetch(language.url, { cache: 'no-store' });
                    if (r.ok) I18N[language.code] = await r.json();
                } catch (e) { }
            }
            applyUiLanguage();
            /* ---- 风格三级体系：L1 主题文件（整换肤）→ L2 tokens（品牌化微调，最后注入优先级最高） ---- */
            if (UI.themeCss) {
                const id = 'ui-theme-css';
                let link = document.getElementById(id);
                if (!link) {
                    link = document.createElement('link');
                    link.id = id;
                    link.rel = 'stylesheet';
                    document.head.appendChild(link);
                }
                link.href = UI.themeCss;
            }
            if (UI.tokens && typeof UI.tokens === 'object') {
                let st = document.getElementById('ui-tokens-css');
                if (!st) {
                    st = document.createElement('style');
                    st.id = 'ui-tokens-css';
                    document.head.appendChild(st);
                }
                st.textContent = ':root{' + Object.keys(UI.tokens).map(function (k) {
                    return k + ':' + UI.tokens[k];
                }).join(';') + '}';
            }
        }
        function currentViewDef() {
            const v = MODE_VIEW[S && S.mode] || 'chat';
            return (UI.views && UI.views[v]) || null;
        }

        const COLORS = ['#0A84FF', '#FF9F0A', '#BF5AF2', '#30D158', '#FF453A', '#AC8E68', '#5E5CE6', '#FF375F'];
        const DEFAULT_PERSONAS = [
            'A rigorous and rational analyst who values logic and facts',
            'An enthusiastic creative contributor who proposes new ideas',
            'A considerate coordinator who summarizes well and respects every viewpoint',
            'A witty and incisive reviewer who is direct but friendly'
        ];
        const PROV_NAME = {
            get bailian() { return t('api.bailian', '阿里云百炼'); },
            get deepseek() { return 'DeepSeek'; },
            get llama() { return t('api.llamaCpp', 'llama.cpp 本地'); }
        };
        const PROV_DEFAULT_MODEL = { bailian: 'qwen-plus', deepseek: 'deepseek-v4-pro', llama: 'local-model' };
        /* ================= AI 工具总注册表（扁平化统一管理） =================
           不再区分"CodeChat 端工具"与"浏览器自带工具"——对 AI 而言每个工具都是平级能力，
           只有"能调用的"和"被用户在 更多设置→AI工具 里禁用的"。
           cat: term=通用终端(最高权限) / core=本机能力(受限封装) / app=浏览器与记忆。 */
        const AGENT_TOOLS = [
            { id: 'cmd', name: 'cmd', cat: 'term', alias: ['cmd', 'bat', 'cmd terminal'], desc: 'Execute a CMD command on the user computer; a highest-privilege general-purpose tool for anything dedicated tools cannot express' },
            { id: 'powershell', name: 'powershell', cat: 'term', alias: ['powershell', 'ps', 'pwsh', 'powershell terminal'], desc: 'Execute a PowerShell command on the user computer; a highest-privilege general-purpose tool' },
            { id: 'python', name: 'python', cat: 'term', alias: ['python', 'py', 'python terminal'], desc: 'Execute Python code on the user computer; a highest-privilege general-purpose tool for code, computation, files and system operations' },
            { id: 'webfetch', name: 'web fetch', cat: 'core', alias: ['web', 'fetch', 'browse', 'webfetch', 'web fetch'], desc: 'Fetch a web page from the user machine and return cleaned plain text (params: url, optional max_chars)' },
            { id: 'textfile', name: 'textfile', cat: 'core', alias: ['textfile', 'large file'], desc: 'Large local text file segmented processing: action=info/peek/search/fuzzy/read_range; never read huge files wholesale' },
            { id: 'keymouse', name: 'keymouse', cat: 'core', alias: ['keymouse', 'keyboard mouse'], desc: 'Background keyboard/mouse control via Win32 messages: action=list/select/locate/click/type/key/hotkey/scroll/drag' },
            { id: 'screenshot', name: 'screenshot', cat: 'core', alias: ['screenshot', 'screen'], desc: 'Capture the current screen (requires Pillow)' },
            { id: 'sysinfo', name: 'system info', cat: 'core', alias: ['sysinfo', 'system info', 'system'], desc: 'Return OS and core service info' },
            { id: 'exec_history', name: 'exec history', cat: 'core', alias: ['exec history', 'exec_history', 'output recovery'], desc: 'Recover full terminal output after truncation: action=last latest summary / get by id / search by keyword' },
            { id: 'plugin', name: 'plugins', cat: 'core', alias: ['plugin', 'plugins', 'epip'], desc: 'Call a user-enabled .epip plugin: action=list/refresh/info/run; run requires id and optional params' },
            { id: 'vision', name: 'image identify', cat: 'core', alias: ['vision', 'image', 'identify', 'llava'], desc: 'Native batch image recognition: up to 24 image paths (F:\\Photo\\1.png&2.png supported), optional custom prompt on following lines' },
            { id: 'plot', name: 'function plot', cat: 'app', alias: ['plot', 'graph', 'chart'], desc: 'Render y=f(x) plots as SVG cards, with multiple functions and custom x/y ranges' },
            { id: 'time', name: 'current time', cat: 'app', alias: ['time', 'date', 'now', 'clock'], desc: 'Return the current local date and time' },
            { id: 'write', name: 'write text', cat: 'app', alias: ['write', 'text', 'format'], desc: 'Generate formatted plain text such as code, lists and structured notes' },
            { id: 'memo', name: 'memo', cat: 'app', alias: ['stored', 'memo'], desc: 'Store processed key data and conclusions in dedicated long-term scratch memory, injected every round and preserved through context compaction' },
            { id: 'tasklist', name: 'task list', cat: 'app', alias: ['todo', 'tasks', 'checklist', 'task list'], desc: 'Manage the long-term task checklist: add subtasks, complete, cross out, delete or clear items' },
            { id: 'history', name: 'history query', cat: 'app', alias: ['history', 'log'], desc: 'Search the complete conversation history of the active branch by keyword or round range, including earlier compacted or dropped rounds' },
            { id: 'query', name: 'Query tool', cat: 'app', alias: ['query', 'query tool', 'tool query', '查询工具'], desc: 'Query the embedded CodeChat manual for features and tool usage. Pass a tool name or feature keyword; leave empty for the manual index.' },
            { id: 'inquiry', name: 'inquiry', cat: 'app', alias: ['inquiry', 'ask', 'question'], desc: 'Ask user a question or request confirmation; takes no argument and ends the round while awaiting a response' }
        ];
        /* Agent-2 与 Agent 共用同一注册表：所有工具平级，只在提示词用法上区分模式 */
        const AGENT2_TOOL_DEFS = AGENT_TOOLS;
        /* Agent-2 默认不注入的非高频工具（任务清单/记忆暂存及按需类工具），减少模型选工具负担；用户可在会话工具里手动勾选 */ 
        const AGENT2_DEFAULT_EXCLUDED = ['tasklist', 'memo', 'vision', 'write', 'plot', 'sysinfo'];
        const AGENT2_TERMINAL_IDS = ['cmd', 'powershell', 'python'];

        const PLAYBOOKS = [
            {
                id: 'research',
                name: 'Research',
                icon: '',
                keys: ['调研', '查找', '搜索', '检索', '资料', '文献', '竞品', '行业', '市场', '新闻', '收集', '整理资料', '网页', '链接', '对比分析', '查一下', '查资料'],
                doc: '[Workflow]\n' +
                    '1. Define the research question: split the user request into 2-5 verifiable subquestions.\n' +
                    '2. Gather primary sources: use <tool_call>{"name":"web fetch","arguments":{"url":"https://..."}}</tool_call> on authoritative pages; prefer official sites, encyclopedias and documentation.\n' +
                    '3. Extract facts: cross-check important conclusions with at least two sources and quote the key lines you relied on.\n' +
                    '4. Delegate in parallel: dispatch subquestions to worker AIs with [#delegate]=, stating the subquestion, known findings and expected output format.\n' +
                    '5. Deliver a structured report covering background, findings, comparisons and conclusions; cite sources and dates, put the full report in [#reply]= for the user to copy.\n' +
                    '[Delivery standard] Separate facts from opinions, cite all data, never invent unavailable information, and identify evidence gaps explicitly.'
            },
            {
                id: 'data',
                name: 'Data Analysis',
                icon: '',
                keys: ['数据', '统计', '表格', 'excel', 'csv', '图表', '分析', '指标', '均值', '趋势', '占比', '增长率', '销售', '财报', '可视化'],
                doc: '[Workflow]\n' +
                    '1. Locate the data: uploaded files are listed in the upload context; read them with <tool_call>{"name":"python","arguments":{"code":"print(open(\'file name\',encoding=\'utf-8\').read())"}}</tool_call>, or use the web fetch tool for online data.\n' +
                    '2. Clean and understand: inspect the first rows on the computer terminal (shell python), confirm the structure, and handle missing values, anomalies and units.\n' +
                    '3. Calculate metrics with the computer terminal (shell python) to derive totals, means, extrema, proportions, growth rates and related measures.\n' +
                    '4. Present results: use the function plot tool for functions or trend fitting; save tables on the user computer via the terminal (python writing CSV/MD files).\n' +
                    '5. Conclude with 3-5 findings that answer the original question, each tied to concrete numbers.\n' +
                    '[Delivery standard] Lead with conclusions, use only genuinely calculated figures, never invent estimates, and state definitions and assumptions.'
            },
            {
                id: 'write',
                name: 'Writing',
                icon: '',
                keys: ['写作', '写一', '文案', '作文', '文章', '报告', '演讲稿', '邮件', '宣传', '脚本', '故事', '诗歌', '总结一', '起草', '撰写', '润色', '改写', '翻译'],
                doc: '[Workflow]\n' +
                    '1. Clarify the audience, purpose, tone and required length; if unclear, ask the user in [#reply]= before drafting.\n' +
                    '2. Outline 3-7 sections, then develop each section into prose.\n' +
                    '3. For long documents, assign chapters to worker AIs with [#delegate]= and specify each chapter topic, length and style.\n' +
                    '4. Draft short pieces with the write text tool, or deliver longer work directly in [#reply]= for the user to copy or save.\n' +
                    '5. Review coherence, repetition and factual accuracy, then provide a concise delivery note.\n' +
                    '[Delivery standard] Provide a complete structure with a title, sections and closing; follow the requested style and make the result ready to copy and use.'
            },
            {
                id: 'code',
                name: 'Software Engineering',
                icon: '',
                keys: ['代码', '程序', '函数', '脚本', 'html', '网页', 'python', 'javascript', 'js', 'css', 'bug', '开发', '实现一个', '做一个', '编程', '算法', '页面'],
                doc: '[Workflow]\n' +
                    '1. Clarify inputs, outputs, runtime environment and edge cases; if requirements are ambiguous, propose an implementation outline for user confirmation.\n' +
                    '2. Design the structure, preferring a deliverable single file when appropriate; define modules and key comments first.\n' +
                    '3. Create files on the user computer with <tool_call>{"name":"python","arguments":{"code":"open(\'name.html\',\'w\',encoding=\'utf-8\').write(\'full content\')"}}</tool_call>; for web deliverables write complete .html, for scripts .py or .js; also paste the key code in [#reply]=.\n' +
                    '4. Test Python by actually running it on the user computer terminal (shell python); perform at least syntax and logic checks for web and JavaScript code.\n' +
                    '5. Fix defects and overwrite via the terminal, then list delivered files, usage instructions and known limitations.\n' +
                    '[Delivery standard] Code must be runnable, commented and free of placeholder TODOs; computational features must be verified by real execution.'
            },
            {
                id: 'math',
                name: 'Mathematics',
                icon: '',
                keys: ['计算', '方程', '求解', '函数', '积分', '导数', '微分', '概率', '几何', '证明', '等于多少', 'sin', 'cos', '开方', '对数', '矩阵', '数列'],
                doc: '[Workflow]\n' +
                    '1. Identify the task type: numerical calculation, function analysis, proof or applied modeling.\n' +
                    '2. Evaluate numerical work step by step on the user computer terminal (shell python), including trigonometric, logarithmic, root, factorial and power operations; retain intermediate results.\n' +
                    '3. For function analysis, use the function plot tool to inspect zeros, extrema, monotonic intervals and periodicity.\n' +
                    '4. Verify by substitution or an independent calculation path.\n' +
                    '5. Present the final answer first, then key steps and formulas; use [#delegate]= for an independent worker review of complex derivations.\n' +
                    '[Delivery standard] Verify answers with real tool calculations, format formulas correctly, and state domains, units and preconditions.'
            },
            {
                id: 'summary',
                name: 'Summarization',
                icon: '',
                keys: ['摘要', '概括', '提炼', '要点', '大纲', '速读', '总结这篇', '总结下', '梳理', '归纳', '读书笔记'],
                doc: '[Workflow]\n' +
                    '1. Locate the source: uploaded files are in the workspace and can be read with Python open("file name"); use the web fetch tool for online articles.\n' +
                    '2. Identify the section and topic structure first; split long documents into manageable parts.\n' +
                    '3. Summarize in layers: a one-sentence overview, 3-7 core findings, and key data or quotations supporting each finding.\n' +
                    '4. For very long documents, delegate sections with [#delegate]=, then merge and deduplicate the results.\n' +
                    '5. Save the summary as summary.md on the user computer via the python tool, and provide the readable core version in [#reply]=.\n' +
                    '[Delivery standard] Preserve key facts, figures and source attribution; do not omit essential information or add claims absent from the source.'
            }
        ];

        /* 自动匹配工作文档：按关键词加权打分，返回最匹配的 Playbook（无匹配返回 null） */
        function detectPlaybook(ss) {
            const hay = ((ss.task || '') + '\n' + ss.log.filter(e => e.speaker === 'user').slice(-6).map(e => e.text || '')
                .join('\n')).toLowerCase();
            if (!hay.trim()) return null;
            let best = null,
                bestScore = 0;
            for (const pb of PLAYBOOKS) {
                let score = 0;
                for (const k of pb.keys) {
                    const kk = k.toLowerCase();
                    if (hay.includes(kk)) score += kk.length >= 2 ? 2 : 1;
                }
                if (score > bestScore) { bestScore = score; best = pb; }
            }
            return bestScore >= 3 ? best : null;
        }
        const $ = id => document.getElementById(id);
