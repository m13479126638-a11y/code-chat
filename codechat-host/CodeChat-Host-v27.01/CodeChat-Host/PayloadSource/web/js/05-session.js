        /* ---------------- 轮次引擎：群聊模式 ---------------- */
        /* ---------------- 可编程编排 DSL ----------------
         * {"list"="a","b":"c"}          一轮的构成: abc 同属一轮, 全部结束后轮数才 +1;
         *                               逗号 = 先后阶段(每阶段答完同步一次上下文), 冒号 = 同阶段并行
         * {"list_a"="名","名"}          定义分组 a 的成员组成
         * {"see_a"="list_a"+"list_b"}   a 组成员的可见范围(引用分组 / 成员名 / all);
         *                               无 see 指令 = 全员可见, 随原始上下文机制
         * ----- 记分板 / 奖惩(仅可编程模式, 即编写了 list 时生效; 定义前缀 scoreboards_ 带 s) -----
         * 数值规则: 设计目标 ±2,147,483,648(溢出截断并提示); 显示不保留小数,
         *           ≥4 位自动千分位(1,000); except(除法) 保留 2 位小数后四舍五入至整数
         * {"scoreboards_a"="名","名"}    定义记分板 scoreboards_a 的成员(初始 0 分); 板名可用 "set" 等
         * {"scoreboard_set"="list_a";"item"="模板";"by"="scoreboards_a";"action"="**player**"}
         *                               触发器: 每个 tick(阶段同步点) 全量重放 —— 自动读取已归档的
         *                               全部原文(list_a 成员的发言), 逐行匹配模板并重算记分板;
         *                               命中后把 **player** 映射为记分板成员并改分(action 缺省即此,
         *                               也可写 speaker = 谁触发谁得分); 模板槽位: **player** / 四则枚举
         *                               (add/remove/multiply/except) / (N⁺)正整数 / (N)非负整数,
         *                               其余字符为字面量(两侧容忍空格, 任意位置匹配);
         *                               保留字 ** ( ) ; 不得在字面量中出现
         * {"execute"="scoreboards_a>5";"effect"="list_b","kick"}
         *                               逐成员检测记分板: 分数满足条件的成员若属于 list_b 则生效;
         *                               kick = 锁存永久禁言(直到 recovery 命中) / ban = 条件满足期间禁言
         *                               (分数回落自动解禁) / recovery = 恢复发言;
         *                               也可写 "say"="list_b"="文本" 替代/追加 effect: 条件满足的当 tick
         *                               由虚拟玩家 system 播报一次(边沿触发, 回落后重新武装);
         *                               文本占位符: [name] = 命中玩家名, [scores=name] = 其本板分数,
         *                               [scores=板内名] = 指定玩家分数;
         * system 虚拟玩家(一等公民, 同一套架构): 可被 list 排班 / 进 list_ 组 / 上记分板 /
         * 进 scoreboard_set 作用域(充当计分器, 其发言可被扫描记分); 不占 AI 调用, 发言来自 say 播报;
         * 其消息按 see_ 正常分流 — 受限成员需在 see 引用中加入 system 才能看到;
         * say 文本保留字: [name] / [scores=..] 会被替换, 字面量请避开;
         * 同 tick 多条 execute 按书写顺序执行(kick 与 recovery 命中同一人时顺序即优先级);
         * (N⁺) 仅接受半角, 全角加号会报枚举槽错误
         * /scoreboard list "AI名"        查询各板积分(常规系统提示, 仅用户可见, 不走 system 虚拟玩家)
         * /scoreboard add|remove|multiply|except "AI名" "数量"   裁判手动改分(系统提示确认, 立即重放生效)
         * ------------------------------------------------------------ */
        function parseProgram(text) {
            const prog = { stages: [], groups: {}, sees: {}, scoreboards: {}, scoreSets: [], executes: [], errors: [] };
            const src = String(text || '').trim();
            if (!src) return prog;
            /* 平衡大括号扫描: 指令块可嵌套模板槽位 {}, 深度归零才算一块 */
            const blocks = [];
            let depth = 0, start = -1;
            for (let i = 0; i < src.length; i++) {
                const c = src[i];
                if (c === '{') { if (depth === 0) start = i; depth++; }
                else if (c === '}') {
                    if (depth > 0) {
                        depth--;
                        if (depth === 0) blocks.push(src.slice(start, i + 1));
                    } else prog.errors.push(window.t('orch.auto.51', '大括号不配对: 多余的 }'));
                }
            }
            if (depth > 0) prog.errors.push(window.t('orch.auto.54', '大括号不配对: 存在未闭合的 {'));
            if (!blocks.length) prog.errors.push(window.t('orch.auto.55', '未找到任何 {…} 指令块'));
            blocks.forEach(b => {
                const m = b.slice(1, -1).match(/^\s*"([^"]+)"\s*=\s*([\s\S]+)$/);
 if (!m) { prog.errors.push(window.t('orch.auto.58', '指令块格式错误: ') + b); return; }
 const key = m[1].trim();
 const tokens = [];
 const re = /"([^"]*)"|([,:+])/g;
                let tm;
                while ((tm = re.exec(m[2]))) {
                    if (tm[1] !== undefined) tokens.push({ t: 's', v: tm[1].trim() });
                    else tokens.push({ t: tm[2] });
                }
                const strs = tokens.filter(x => x.t === 's').map(x => x.v).filter(Boolean);
                if (key === 'list') {
                    const stages = [];
                    let cur = [];
                    tokens.forEach(x => {
                        if (x.t === 's') cur.push(x.v);
                        else if (x.t === ',') { if (cur.length) stages.push(cur); cur = []; }
                        /* 冒号 = 并入当前阶段(并行), 不另起阶段 */
                    });
                    if (cur.length) stages.push(cur);
                    prog.stages = stages.filter(s => s.length);
                    if (!prog.stages.length) prog.errors.push(window.t('orch.auto.78', 'list 指令未定义任何发言者'));
                } else if (key === 'scoreboard_set') {
                    parseScoreSet(prog, m[2]);
                } else if (key === 'execute') {
                    parseExecute(prog, m[2]);
                } else if (key.indexOf('list_') === 0) {
                    const nm = key.slice(5);
                    if (prog.groups[nm]) prog.errors.push(window.t('orch.auto.85', '重复定义分组: "') + key + '"');
                    else prog.groups[nm] = strs;
                } else if (key.indexOf('see_') === 0) {
                    const nm = key.slice(4);
                    if (prog.sees[nm]) prog.errors.push(window.t('orch.auto.89', '重复定义视野: "') + key + '"');
                    else prog.sees[nm] = strs;
                } else if (key.indexOf('scoreboards_') === 0) {
                    /* 定义前缀用 scoreboards_(带 s), 与 scoreboard_set 指令区分 — 板名 "set" 可用 */
                    if (key === 'scoreboards_') prog.errors.push(window.t('orch.auto.93', '记分板名不能为空: "') + key + '"');
                    else if (prog.scoreboards[key]) prog.errors.push(window.t('orch.auto.94', '重复定义记分板: "') + key + '"');
                    else if (!strs.length) prog.errors.push(window.t('orch.auto.95', '记分板 "') + key + window.t('orch.auto.95.11', '" 未定义任何成员'));
                    else prog.scoreboards[key] = strs;   // 以完整名 scoreboards_a 存储, 与 by/execute 引用一致
                } else {
                    prog.errors.push(window.t('orch.auto.98', '未知指令: "') + key + window.t('orch.auto.98.13', '"（支持 list / list_组名 / see_组名 / scoreboards_板名 / scoreboard_set / execute）'));
                }
            });
            /* 后置校验(所有块解析完后, 允许前向引用): 交叉引用必须存在 */
            const groupKnown = ref => prog.groups[ref] || (ref.indexOf('list_') === 0 && prog.groups[ref.slice(5)]);
            prog.scoreSets.forEach(set => {
                if (!prog.scoreboards[set.board]) prog.errors.push(window.t('orch.auto.104', 'scoreboard_set 指向不存在的记分板: "') + set.board + '"');
                set.scopeRefs.forEach(ref => {
                    if (!groupKnown(ref)) prog.errors.push(window.t('orch.auto.106', 'scoreboard_set 作用域未定义的分组: "') + ref + '"');
                });
            });
            const writtenBoards = {};
            prog.scoreSets.forEach(s => { writtenBoards[s.board] = true; });
            prog.executes.forEach(rule => {
                if (!prog.scoreboards[rule.board]) prog.errors.push(window.t('orch.auto.112', 'execute 指向不存在的记分板: "') + rule.board + '"');
                else if (!writtenBoards[rule.board]) prog.errors.push(window.t('orch.auto.113', 'execute 检测的记分板没有任何 scoreboard_set 在写入分数: "') + rule.board + '"');
                rule.targetRefs.forEach(ref => {
                    if (!groupKnown(ref)) prog.errors.push(window.t('orch.auto.115', 'execute 效果目标未定义的分组: "') + ref + '"');
                });
                (rule.says || []).forEach(say => say.targetRefs.forEach(ref => {
                    if (!groupKnown(ref)) prog.errors.push(window.t('orch.auto.118', 'execute say 目标未定义的分组: "') + ref + '"');
                }));
            });
            return prog;
        }
        /* 按 ; 切段, 忽略引号内的 ; (引号内的 ; 由 compileTemplate 以"保留字"再拦一次) */
        function splitSemi(body) {
            const segs = [];
            let cur = '', inQ = false;
            for (let k = 0; k < body.length; k++) {
                const ch = body[k];
                if (ch === '"') inQ = !inQ;
 if (ch === ';' && !inQ) { segs.push(cur); cur = ''; }
 else cur += ch;
 }
 segs.push(cur);
 return segs.map(s => s.trim()).filter(Boolean);
 }
 /* scoreboard_set 块内容: "list_a";"item"="模板";"by"="scoreboard_a";"action"="**player**" */
 function parseScoreSet(prog, body) {
 const segs = splitSemi(body);
 const set = { scopeRefs: [], template: '', board: '', action: '**player**', re: null };
 segs.forEach((seg, i) => {
 const bare = seg.match(/^"([^"]*)"$/);
                if (i === 0 && bare) {
                    /* 第一段 = 作用域分组引用, 支持 "list_a"+"list_b" */
                    const qs = seg.match(/"([^"]*)"/g) || [];
 qs.forEach(q => set.scopeRefs.push(q.slice(1, -1).trim()));
 return;
 }
 const kv = seg.match(/^"([^"]+)"\s*[:=]\s*"([^"]*)"$/);
 if (!kv) { prog.errors.push(window.t('orch.auto.149', 'scoreboard_set 段格式错误: ') + seg); return; }
 const k = kv[1].trim(), v = kv[2];
 if (k === 'item') set.template = v;
 else if (k === 'by') set.board = v.trim();
 else if (k === 'action') set.action = v.trim();
 else prog.errors.push(window.t('orch.auto.154', 'scoreboard_set 未知子键: "') + k + window.t('orch.auto.154.22', '"（支持 item / by / action）'));
 });
 if (!set.scopeRefs.length) prog.errors.push(window.t('orch.auto.156', 'scoreboard_set 第一段必须是作用域分组引用, 如 "list_a"'));
 if (!set.template) prog.errors.push(window.t('orch.auto.157', 'scoreboard_set 缺少 "item"="识别模板"'));
 if (!set.board) prog.errors.push(window.t('orch.auto.158', 'scoreboard_set 缺少 "by"="记分板名"'));
 if (set.action !== '**player**' && set.action !== 'speaker')
 prog.errors.push(window.t('orch.auto.160', 'scoreboard_set 的 action 只能是 **player** 或 speaker: "') + set.action + '"');
 if (!set.template || !set.board) return;
 const tpl = compileTemplate(set.template);
 if (tpl.errors.length) { prog.errors.push.apply(prog.errors, tpl.errors); return; }
 set.re = tpl.re;
 prog.scoreSets.push(set);
 }
 /* execute 块内容: "scoreboard_a>5";"effect"="list_b","kick" */
 function parseExecute(prog, body) {
 const segs = splitSemi(body);
 const rule = { board: '', op: '', n: 0, targetRefs: [], effect: '', says: [] };
 segs.forEach(seg => {
 const bare = seg.match(/^"([^"]*)"$/);
                if (bare && !rule.board) {
                    const cm = bare[1].trim().match(/^(.+?)(>=|<=|>|<|=)(.+)$/);
                    if (!cm) { prog.errors.push(window.t('orch.auto.175', 'execute 条件格式错误: "') + bare[1].trim() + window.t('orch.auto.175.28', '"（应为 记分板名>正整数）')); return; }
                    rule.board = cm[1].trim();
                    rule.op = cm[2];
                    if (!/^\d+$/.test(cm[3].trim()) || parseInt(cm[3].trim(), 10) < 1)
                        prog.errors.push(window.t('orch.auto.179', 'execute 的 N 必须是正整数: "') + cm[3].trim() + '"');
                    else rule.n = parseInt(cm[3].trim(), 10);
                    return;
                }
                const kv = seg.match(/^"([^"]+)"\s*[:=]\s*([\s\S]+)$/);
 if (!kv) { prog.errors.push(window.t('orch.auto.184', 'execute 段无法识别: ') + seg); return; }
 const sub = kv[1].trim();
 if (sub === 'say') {
 /* "say"="list_a"="文本" — 条件满足的当 tick 由虚拟玩家 system 播报 */
 const sm = kv[2].match(/^((?:"[^"]*"(?:\s*\+\s*)?)+)\s*[:=]\s*"([\s\S]*)"\s*$/);
                    if (!sm) { prog.errors.push(window.t('orch.auto.189', 'say 段格式错误: ') + seg + window.t('orch.auto.189.32', '（应为 "say"="目标分组"="文本"）')); return; }
                    const refs = (sm[1].match(/"([^"]*)"/g) || []).map(q => q.slice(1, -1).trim()).filter(Boolean);
 if (!refs.length) { prog.errors.push(window.t('orch.auto.191', 'say 缺少目标分组: ') + seg); return; }
 if (!sm[2].trim()) { prog.errors.push(window.t('orch.auto.192', 'say 文本不能为空: ') + seg); return; }
 rule.says.push({ targetRefs: refs, text: sm[2] });
 return;
 }
 if (sub !== 'effect') { prog.errors.push(window.t('orch.auto.196', 'execute 未知子键: "') + sub + window.t('orch.auto.196.36', '"（条件段 + "effect"="目标分组","效果" 或 "say"="目标分组"="文本"）')); return; }
 const strs = (kv[2].match(/"([^"]*)"/g) || []).map(q => q.slice(1, -1).trim()).filter(Boolean);
                if (strs.length < 2) { prog.errors.push(window.t('orch.auto.198', 'effect 需要 "目标分组","效果" 两项: ') + seg); return; }
                rule.effect = strs[strs.length - 1];
                rule.targetRefs = strs.slice(0, -1);
            });
            if (!rule.board) prog.errors.push(window.t('orch.auto.202', 'execute 缺少条件段, 如 "scoreboard_a>5"'));
            if (!rule.effect && !rule.says.length) prog.errors.push(window.t('orch.auto.203', 'execute 需要 "effect"="目标分组","效果" 或 "say"="目标分组"="文本"'));
            if (rule.effect && ['kick', 'ban', 'recovery'].indexOf(rule.effect) < 0)
                prog.errors.push(window.t('orch.auto.205', 'effect 效果只能是 kick / ban / recovery: "') + rule.effect + '"');
            if (rule.board && rule.op && rule.n && (rule.effect || rule.says.length)) prog.executes.push(rule);
        }
        /* 识别模板 → 全局匹配正则; 槽位: **player** / (add/remove/multiply/except) 四则枚举
         * / (N⁺) 正整数 / (N) 非负整数; 其余为字面量(两侧容忍任意空格); 保留字 ** ( ) ; */
        function compileTemplate(tpl) {
            const out = { re: null, errors: [] };
            let src = '', i = 0;
            let nPlayer = 0, nOp = 0, nNum = 0;
            const lit = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
            while (i < tpl.length) {
                if (tpl.startsWith('**player**', i)) { nPlayer++; src += '(?<p>.+?)'; i += 10; }
                else if (tpl.startsWith('**', i)) { out.errors.push(window.t('orch.auto.217', '模板中 ** 只能用于 **player**（第 ') + (i + 1) + window.t('orch.auto.217.42', ' 字符起出现非法 **）')); return out; }
                else if (tpl[i] === '(') {
                    const j = tpl.indexOf(')', i + 1);
                    if (j < 0) { out.errors.push(window.t('orch.auto.220', '模板槽位 ( 未闭合: "') + tpl + '"'); return out; }
                    const inner = tpl.slice(i + 1, j).trim();
                    if (inner === 'N⁺' || inner === 'N+') { nNum++; src += '(?<n>[1-9]\\d*)'; }
                    else if (inner === 'N') { nNum++; src += '(?<n>\\d+)'; }
                    else {
                        const opts = inner.split('/').map(s => s.trim()).filter(Boolean);
                        const OPS = ['add', 'remove', 'multiply', 'except'];
                        if (!opts.length || !opts.every(o => OPS.indexOf(o) >= 0)) {
                            out.errors.push(window.t('orch.auto.228', '枚举槽只能是 add/remove/multiply/except 的子集: (') + inner + ')'); return out;
                        }
                        nOp++; src += '(?<op>' + opts.map(o => o.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')';
                    }
                    i = j + 1;
                }
                else if (tpl[i] === ')') { out.errors.push(window.t('orch.auto.234', '模板中出现多余的 )（第 ') + (i + 1) + window.t('orch.auto.234.46', ' 字符）: "') + tpl + '"'); return out; }
                else if (tpl[i] === ';') { out.errors.push(window.t('orch.auto.235', '模板中不允许出现 ;: "') + tpl + '"'); return out; }
                else {
                    let k = i;
                    while (k < tpl.length && !tpl.startsWith('**', k) && tpl[k] !== '(' && tpl[k] !== ')' && tpl[k] !== ';') k++;
                    src += lit(tpl.slice(i, k));
                    i = k;
                }
            }
            if (nPlayer !== 1 || nOp !== 1 || nNum !== 1) {
                out.errors.push(window.t('orch.auto.244', '模板必须恰好包含一个 **player** 槽、一个四则枚举槽、一个数字槽（当前 ') +
                    nPlayer + '/' + nOp + '/' + nNum + '）: "' + tpl + '"');
                return out;
            }
            out.re = new RegExp(src, 'g');
            return out;
        }
        /* 编排元素 → 成员名列表（元素可为分组名、list_分组名 或成员名） */
        function expandElement(prog, el) {
            if (prog.groups[el]) return prog.groups[el].slice();
            if (el.indexOf('list_') === 0 && prog.groups[el.slice(5)]) return prog.groups[el.slice(5)].slice();
            return [el];
        }
        /* system 虚拟玩家(一等公民): 可被 list 排班 / 进 list_ 组 / 被 see_ 分流 / 上记分板 /
         * 进 scoreboard_set 作用域充当计分器; 不占 AI 调用, 发言来自 say 播报 */
        const SYSTEM_MEMBER = { label: 'system', enabled: true, virtual: true };
        function resolveMember(ss, label) {
            return ss.members.find(x => x.label === label && x.enabled) ||
                (label === 'system' ? SYSTEM_MEMBER : null);
        }
        function stageMembers(ss, prog, stage) {
            const out = [];
            stage.forEach(el => {
                expandElement(prog, el).forEach(label => {
                    const m = resolveMember(ss, label);
                    if (m && !out.includes(m)) out.push(m);
                });
            });
            return out;
        }
        /* 成员可见范围: null = 全部可见(默认); 否则为可见发言者的名字集合(始终包含自己) */
        function visibleSetFor(prog, m) {
            const myGroups = Object.keys(prog.groups).filter(g => prog.groups[g].includes(m.label));
            let restricted = false;
            const allowed = new Set([m.label]);
            myGroups.forEach(g => {
                const see = prog.sees[g];
                if (!see) return;                       // 所在组无 see 指令 → 不限制
                restricted = true;
                see.forEach(ref => expandElement(prog, ref).forEach(l => allowed.add(l)));
            });
            if (allowed.has('all')) return null;
            return restricted ? allowed : null;
        }
        /* 可编程模式下的成员上下文: 可见域过滤后的历史 + 本轮已同步的阶段发言 */
        function contextForMember(ss, prog, m, R) {
            const upto = ss.summary ? ss.summary.upto : 0;
            const vis = visibleSetFor(prog, m);
            const canSee = e => !vis || e.speaker === 'user' || vis.has(e.speaker);
            const parts = [];
            /* 受限视野成员不注入汇总纪要(纪要可能混入其不可见内容, 防游戏信息泄漏) */
            if (ss.summary && !vis && ss.summary.text) parts.push('[Summary of earlier rounds 1-' + upto + ']\n' + ss.summary.text);
            else if (ss.summary && !vis && ss.summary.trimmed) parts.push('Earlier rounds 1-' + upto +
                ' were removed without summarization under the current context-window retention setting.');
            const hist = visibleEntries(ss).filter(e => e.round > upto && e.round < R && canSee(e));
            if (hist.length) parts.push('[Recent full records]\n' + groupTranscript(hist));
            const cur = ss.log.filter(e => e.round === R && canSee(e) && !e._error &&
                (e.speaker === 'user' ? true : (e._done && e.text)));
            if (cur.length) parts.push('[Messages synchronized this round]\n' + cur.map(e => speakerDisplayName(e.speaker) + ': ' + e.text).join('\n'));
            if (vis) parts.push('Restricted visibility: you can only see messages permitted by the orchestration program.');
            if (!parts.length) parts.push('(no history yet: this is the first round; greet everyone and briefly introduce yourself.)');
            return parts.join('\n\n');
        }

        /* ---------------- 记分板 / 奖惩引擎 ---------------- */
        function ensureGameState(ss) {
            if (!ss.scores) ss.scores = {};
            if (!ss.kicked) ss.kicked = [];
            if (!ss.bans) ss.bans = [];
        }
        function gameMuted(ss, label) {
            return (ss.kicked || []).indexOf(label) >= 0 || (ss.bans || []).indexOf(label) >= 0;
        }
        /* 全存储: 归档本轮已完成的成员发言原文(每个 tick 重放记分的依据, 不受上下文裁剪影响) */
        function archiveRoundSpeeches(ss, R) {
            ss.log.forEach(e => {
                if (e.round === R && e._done && !e._error && e.text &&
                    e.speaker !== 'user' && e.speaker !== '__sys' && !e._archived) {
                    e._archived = true;
                    ss._seq = (ss._seq || 0) + 1;
                    ss.rawArchive = ss.rawArchive || [];
                    ss.rawArchive.push({ speaker: e.speaker, text: e.text, round: e.round, seq: ss._seq });
                }
            });
        }
        /* system 虚拟玩家发言: 不参与游戏(不进发言列表/不触发记分), 但消息进入所有 AI 的上下文 */
        function systemSay(ss, text) {
            logPush(ss, { speaker: 'system', text, round: ss.currentRound, _done: true });
            save();
            renderAll();
        }
        /* say 文本占位符: [name] = 命中玩家名; [scores=name] = 其在本板分数; [scores=板内名] = 指定玩家分数 */
        function fillSayText(tpl, label, board, sc) {
            return String(tpl).replace(/\[name\]/g, label)
                .replace(/\[scores=([^\]]*)\]/g, (m, who) =>
                    formatScore(sc[who.trim() === 'name' ? label : who.trim()] || 0));
        }
        /* 数值规则: 设计目标 ±2,147,483,648, 溢出截断; 不显示小数;
         * except(除法) 保留 2 位小数精度后四舍五入至整数 */
        const SCORE_LIMIT = 2147483648;
        function clampScore(v) { return v > SCORE_LIMIT ? SCORE_LIMIT : v < -SCORE_LIMIT ? -SCORE_LIMIT : v; }
        /* 原始求值(不截断): except 除零返回 null */
        function rawScore(old, op, n) {
            if (op === 'add') return old + n;
            if (op === 'remove') return Math.max(0, old - n);
            if (op === 'multiply') return old * n;
            if (op === 'except') return n === 0 ? null : Math.round(old / n);
            return old;
        }
        function calcScore(old, op, n) {
            const v = rawScore(old, op, n);
            return v === null ? null : clampScore(v);
        }
        /* 分数显示: 整数, ≥4 位自动千分位(1,000 / 12,345,678) */
        function formatScore(v) {
            return Math.round(v).toLocaleString('en-US');
        }
        /* 每个 tick(阶段同步点): 自动读取已归档的全部原文, 逐行匹配模板并重算记分板。
         * 分数不增量累加, 完全由 原文 × 当前模板 决定 —— 漏识别、中途改模板, 下一 tick 自愈。
         * 系统通知按事件签名去重, 只对每个 tick 新出现的事件播报一次。 */
        function runScoreSets(ss, prog, R) {
            ensureGameState(ss);
            prog.scoreSets.forEach(set => {
                const members = prog.scoreboards[set.board] || [];
                const scope = new Set();
                set.scopeRefs.forEach(ref => expandElement(prog, ref).forEach(l => scope.add(l)));
                /* 收集全部命中事件(归档原文, 全存储, 不受上下文裁剪影响) */
                const events = [];
                (ss.rawArchive || []).forEach(ev => {
                    if (ev.round > R || !scope.has(ev.speaker)) return;
                    ev.text.split('\n').forEach(line => {
                        set.re.lastIndex = 0;
                        let mm;
                        while ((mm = set.re.exec(line))) {
                            const who = mm.groups.p.trim();
                            if (members.indexOf(who) < 0) continue;   // 非板内成员, 跳过本次匹配
                            events.push({ target: set.action === 'speaker' ? ev.speaker : who,
                                op: mm.groups.op, n: parseInt(mm.groups.n, 10),
                                by: ev.speaker, line, round: ev.round, seq: ev.seq });
                            if (mm[0].length === 0) set.re.lastIndex++;
                        }
                    });
                });
                /* 裁判手动改分(/scoreboard 指令)作为事件参与重放, 按 seq 与发言事件统一排序 */
                (ss.manualOps || []).forEach(op => {
                    if (op.board !== set.board) return;
                    events.push({ target: op.target, op: op.op, n: op.n, by: 'user', line: window.t('orch.auto.390', '(裁判)'), round: op.seq, seq: op.seq });
                });
                events.sort((a, b) => (a.seq || 0) - (b.seq || 0));
                /* 全量重放求分 */
                const sc = ss.scores[set.board] = {};
                const notified = ss._scoreNotified = ss._scoreNotified || [];
                events.forEach(ev => {
                    const old = sc[ev.target] || 0;
                    const sig = set.board + '|' + ev.target + '|' + ev.op + '|' + ev.n + '|' + ev.by + '|' + ev.round + '|' + ev.line;
                    const raw = rawScore(old, ev.op, ev.n);
                    if (raw === null) {
                        if (notified.indexOf(sig) < 0) {
                            notified.push(sig);
                            sysMsg(ss, window.t('orch.auto.403', ' 记分忽略：') + ev.by + window.t('orch.auto.403.51', ' 对 ') + ev.target + window.t('orch.auto.403.52', ' 执行 except 0（除数不能为 0）'));
                        }
                        return;
                    }
                    const v = clampScore(raw);
                    if (raw !== v && notified.indexOf(sig + '#overflow') < 0) {
                        notified.push(sig + '#overflow');
                        sysMsg(ss, window.t('orch.auto.410', ' 分数溢出：') + ev.target + ' ' + ev.op + ' ' + ev.n + ' = ' + formatScore(raw) + window.t('orch.auto.410.54', ' 超出 ±2,147,483,648，已截断为 ') + formatScore(v));
                    }
                    sc[ev.target] = v;
                    if (notified.indexOf(sig) < 0) {
                        notified.push(sig);
                        sysMsg(ss, window.t('orch.auto.415', ' 记分：') + ev.target + ' ' + ev.op + ' ' + ev.n + ' → ' + formatScore(v) + window.t('orch.auto.415.56', ' 分（') + set.board + window.t('orch.auto.415.57', '，触发：') + ev.by + '）');
                    }
                });
                if (notified.length > 500) ss._scoreNotified = notified.slice(-500);
            });
        }
        /* 阶段同步点: 评估 execute 规则; ban 每阶段重算(回落自动解禁), kick 锁存, recovery 解除;
         * say = 边沿触发: 条件满足的当 tick 由虚拟玩家 system 播报一次, 条件回落后自动重新武装 */
        function runExecutes(ss, prog, R) {
            ensureGameState(ss);
            const bans = new Set();
            const sayHits = [];
            prog.executes.forEach((rule, ri) => {
                const sc = ss.scores[rule.board] || {};
                const targets = new Set();
                rule.targetRefs.forEach(ref => expandElement(prog, ref).forEach(l => targets.add(l)));
                const sayTargets = (rule.says || []).map(say => {
                    const st = new Set();
                    say.targetRefs.forEach(ref => expandElement(prog, ref).forEach(l => st.add(l)));
                    return st;
                });
                Object.keys(sc).forEach(label => {
                    const v = sc[label];
                    const hit = rule.op === '>' ? v > rule.n : rule.op === '>=' ? v >= rule.n
                        : rule.op === '<' ? v < rule.n : rule.op === '<=' ? v <= rule.n : v === rule.n;
                    if (targets.has(label)) {
                        if (hit) {
                            if (rule.effect === 'kick') {
                                if (ss.kicked.indexOf(label) < 0) {
                                    ss.kicked.push(label);
                                    sysMsg(ss, ' ' + label + window.t('orch.auto.445', ' 被踢出群聊（永久禁言，直到 recovery 命中）'));
                                }
                            } else if (rule.effect === 'ban') {
                                if (!bans.has(label)) {
                                    bans.add(label);
                                    if ((ss.bans || []).indexOf(label) < 0) sysMsg(ss, ' ' + label + window.t('orch.auto.450', ' 被禁言（条件满足期间，回落自动解禁）'));
                                }
                            } else if (rule.effect === 'recovery') {
                                bans.delete(label);
                                if (ss.kicked.indexOf(label) >= 0) {
                                    ss.kicked = ss.kicked.filter(x => x !== label);
                                    sysMsg(ss, ' ' + label + window.t('orch.auto.456', ' 被复活，恢复发言'));
                                }
                            }
                        } else if (rule.effect === 'ban') {
                            /* 未命中即解禁(在下方统一 diff 播报) */
                        }
                    }
                    if (hit) {
                        sayTargets.forEach((st, si) => {
                            if (st.has(label)) sayHits.push({ key: ri + '.' + si + '|' + label, label, text: rule.says[si].text, board: rule.board });
                        });
                    }
                });
            });
            (ss.bans || []).forEach(l => {
                if (!bans.has(l)) sysMsg(ss, ' ' + l + window.t('orch.auto.471', ' 解禁（条件已不再满足）'));
            });
            ss.bans = Array.from(bans);
            /* say 边沿触发播报 */
            const prevFired = ss._sayFired || {};
            const nowFired = {};
            sayHits.forEach(h => {
                nowFired[h.key] = true;
                if (!prevFired[h.key]) {
                    systemSay(ss, fillSayText(h.text, h.label, h.board, ss.scores[h.board] || {}));
                }
            });
            ss._sayFired = nowFired;
        }
        /* /scoreboard 用户指令: list 查询 / add|remove|multiply|except 裁判手动改分
         * 手动改分作为 manualOps 事件进入重放, 不会被下一 tick 的原文重放覆盖 */
        function runScoreboardCommand(ss, raw) {
            const prog = parseProgram(ss.program);
            if (prog.errors.length) {
                sysMsg(ss, window.t('orch.auto.490', ' 编排程序存在错误，/scoreboard 不可用：') + prog.errors.join('；'));
                return;
            }
            const m = raw.match(/^\/scoreboard\s+(list|add|remove|multiply|except)\b/i);
            if (!m) {
                sysMsg(ss, window.t('orch.auto.495', ' /scoreboard 指令格式：/scoreboard list "AI名" 或 /scoreboard add|remove|multiply|except "AI名" "数量"'));
                return;
            }
            const op = m[1].toLowerCase();
            const args = (raw.match(/"([^"]*)"/g) || []).map(q => q.slice(1, -1));
 const boardsOf = who => Object.keys(prog.scoreboards).filter(b => (prog.scoreboards[b] || []).indexOf(who) >= 0);
 if (op === 'list') {
 const who = args[0];
 if (!who) { sysMsg(ss, window.t('orch.auto.503', ' /scoreboard list 需要 "AI名"')); return; }
 const boards = boardsOf(who);
 if (!boards.length) { sysMsg(ss, '「' + who + window.t('orch.auto.505', '」不在任何记分板中')); return; }
 ensureGameState(ss);
 const parts = boards.map(b => b + ' = ' + formatScore((ss.scores[b] || {})[who] || 0) + window.t('orch.auto.507', ' 分'));
 sysMsg(ss, ' 「' + who + window.t('orch.auto.508', '」当前积分：') + parts.join('；'));
 return;
 }
 const who = args[0], nStr = args[1];
 if (!who || !/^\d+$/.test(nStr || '')) {
 sysMsg(ss, ' /scoreboard ' + op + window.t('orch.auto.513', ' 需要 "AI名" "数量"（非负整数）'));
 return;
 }
 const n = parseInt(nStr, 10);
 if (op === 'except' && n === 0) { sysMsg(ss, window.t('orch.auto.517', ' except 的除数不能为 0')); return; }
 const boards = boardsOf(who);
 if (!boards.length) { sysMsg(ss, '「' + who + window.t('orch.auto.519', '」不在任何记分板中，未执行')); return; }
 const writable = boards.filter(b => prog.scoreSets.some(s => s.board === b));
 const skipped = boards.filter(b => writable.indexOf(b) < 0);
 if (skipped.length) {
 sysMsg(ss, ' 「' + who + window.t('orch.auto.523', '」所在记分板 ') + skipped.join('、') + window.t('orch.auto.523.72', ' 没有 scoreboard_set 触发器：这些板的改分被跳过'));
 }
 if (!writable.length) return;
 if (!prog.stages.length) {
 sysMsg(ss, window.t('orch.auto.527', ' 当前未编写 {"list"=...}（非可编程模式): 改分已记录，但踢人/禁言/视野分流均不生效'));
 }
 ensureGameState(ss);
 ss.manualOps = ss.manualOps || [];
 const notes = [];
 writable.forEach(b => {
 ss._seq = (ss._seq || 0) + 1;
 ss.manualOps.push({ board: b, target: who, op: op, n: n, seq: ss._seq });
 const old = (ss.scores[b] || {})[who] || 0;
 const v = calcScore(old, op, n);
 notes.push(b + '：' + formatScore(old) + ' → ' + formatScore(v === null ? old : v) + window.t('orch.auto.537', ' 分'));
 });
 save();
 sysMsg(ss, window.t('orch.auto.540', ' 裁判改分：「') + who + '」' + op + ' ' + n + '（' + notes.join('；') + '）');
 /* 立即重放一次: 手动改分马上生效, 并即时评估 execute(踢人/禁言/say 播报) */
 runScoreSets(ss, prog, ss.currentRound);
 runExecutes(ss, prog, ss.currentRound);
 }

 async function runGroupRound(ss) {
 /* 轮数取当前激活路径末尾 entry 的 round：重问/重生成时本轮 = 被重答消息所在轮 */
 const _p = activePath(ss);
 const R = _p.length ? (_p[_p.length - 1].round || ss.currentRound || 1) : (ss.currentRound || 1);
 const prog = parseProgram(ss.program);
 if (prog.errors.length) {
 sysMsg(ss, window.t('orch.auto.552', ' 编排程序错误：') + prog.errors.join('；') + window.t('orch.auto.552.77', '（本轮未执行，请修正「可编程编排」中的指令）'));
 return;
 }
 const programmed = prog.stages.length > 0;
 /* 记分板/奖惩指令仅在可编程模式(编写了 list)下生效 */
 if (!programmed && (prog.scoreSets.length || prog.executes.length || Object.keys(prog.scoreboards).length)) {
 if (ss._noprogWarnedFor !== String(ss.program)) {
 ss._noprogWarnedFor = String(ss.program);
 sysMsg(ss, window.t('orch.auto.560', ' 检测到 scoreboards_ / scoreboard_set / execute 指令但未编写 {"list"=...}：按默认模式运行，记分指令未生效（程序变更后会再次提示）'));
 }
 }
 if (programmed) ensureGameState(ss);
 const noKey = ss.members.find(m => m.enabled && providerKeyMissing(m.provider));
 if (noKey) {
 sysMsg(ss, window.t('orch.auto.566', '请先填写 ') + PROV_NAME[noKey.provider || 'bailian'] + window.t('orch.auto.566.80', ' 的 API Key（') + noKey.label +
 window.t('orch.auto.567', ' 正在使用）'));
 return;
 }

 const ctxBase = contextText(ss); // 默认模式: 轮初快照一次
 const stages = programmed ? prog.stages : [null]; // null = 全体已启动成员并行(原始机制)
 let anySpoke = false;

 for (let si = 0; si < stages.length; si++) {
 const speakers = stages[si] ? stageMembers(ss, prog, stages[si]) : ss.members.filter(m => m.enabled);
 /* 可编程模式: 被踢()/禁言()成员不再发言 */
 const active = programmed ? speakers.filter(m => !gameMuted(ss, m.label)) : speakers;
 if (!active.length) {
 if (programmed && speakers.length) sysMsg(ss, window.t('orch.auto.580', '⏭ 第 ') + (si + 1) + window.t('orch.auto.580.83', ' 阶段成员全部处于禁言/被踢状态，本阶段跳过'));
 continue;
 }
 /* system 虚拟玩家不占 AI 调用: 其发言(say 播报)已在同步点落库, 这里只跑真实成员 */
 const aiActive = active.filter(m => m.label !== 'system');
 if (!aiActive.length) continue;
 anySpoke = true;
 S.pending = aiActive.map(m => m.label);
 renderAll();

 const streamEntries = aiActive.map(m => {
 const entry = {
 speaker: m.label,
 text: '',
 round: R,
 _streaming: true,
 _content: '',
 _thinking: '',
 _done: false,
 _error: false,
 _errMsg: ''
 };
 logPush(ss, entry);
 return entry;
 });

 const runOne = async (m, idx) => {
 const entry = streamEntries[idx];
 /* 可编程模式: 按可见域现算上下文; 默认模式: 用轮初快照 */
 const ctx = programmed ? contextForMember(ss, prog, m, R) : ctxBase;
 const messages = [
 { role: 'system', content: systemPrompt(ss, m) },
 { role: 'user', content: ctx + '\n\n--- Round ' + R + ': it is now your turn to speak as ' + m.label + '. ---' }
 ];
 try {
 const full = await callLLM(
 m.provider,
 m.model,
 messages,
 S.settings.maxTokens,
 S.settings.temperature,
 m.thinking,
 true,
 (chunk) => {
 entry._content += chunk;
 scheduleStreamRender(entry, (u) => { entry._usage = u; });
 },
 (rch) => {
 entry._thinking += rch;
 scheduleStreamRender(entry);
 }
 );
 entry.text = full;
 entry._done = true;
 entry._streaming = false;
 } catch (err) {
 entry.text = err.message === 'AI stopped output' ? window.t('orch.auto.636.85', 'AI已停止输出') : window.t('orch.auto.636.86', ' 调用失败：') + err.message;
 entry._error = true;
 entry._errMsg = err.message;
 entry._done = true;
 entry._streaming = false;
 } finally {
 S.pending = S.pending.filter(x => x !== m.label);
 renderChatOnly();
 save();
 }
 };
 await Promise.all(aiActive.map((m, i) => runOne(m, i))); // 同阶段并行
 /* ---- 阶段同步点 ---- */
 if (programmed) {
 archiveRoundSpeeches(ss, R);
 runScoreSets(ss, prog, R);
 runExecutes(ss, prog, R);
 }
 ss.log.forEach(e => { if (e._streaming) e._streaming = false; });
 save();
 renderAll();
 }

 if (!anySpoke) {
 sysMsg(ss, window.t('orch.auto.660', ' 编排程序本轮未匹配到任何已启动成员，轮次未推进（请检查分组与成员名）'));
 S.pending = [];
 renderAll();
 return;
 }
 /* ---- 一轮的全部阶段结束, 轮数计数器 +1 ---- */
 ss.currentRound = nextRoundOf(ss); /* 跨分支最大轮数+1，重问不虚涨 */
 save();
 renderAll();
 }

 /* ---------------- 轮次引擎：Agent 模式 ---------------- */
 /* 严格工具名解析：只接受注册表中的规范名/别名精确匹配（大小写与空白不敏感），无模糊容错。
 返回 toolId；未匹配返回 null。terminal 直达快捷语法（python|/cmd|/powershell|）属显式语法，保留。 */
 function resolveToolId(rawName, pool) {
 const norm = s => String(s || '').trim().replace(/\s+/g, ' ').toLowerCase();
 const tn = norm(rawName);
 if (!tn) return null;
 const t = pool.find(x => norm(x.name.replace(/^[^ ]+ /, '')) === tn ||
 (x.alias || []).some(a => norm(a) === tn));
 return t ? t.id : null;
 }

 /* ================= 统一工具调用协议 =================
 业界标准范式（Hermes/Qwen 事实标准，llama.cpp/vLLM 内置同款解析器）：
 AI 输出 <tool_call>{"name":"<tool>","arguments":{...}}</tool_call> 块发起调用，
           支持同一步内多个并行块；块从展示文本中剥离，结果以 <tool_response> 回注。
           原生 Function Calling（云端 provider）仍为首选路径，本解析器是统一兜底。 */
        /* 剥离展示文本中的所有工具协议块与残片（含未闭合 <tool_call>、孤立闭标签） */
        function cleanToolProtocolText(text) {
            return String(text || '')
                .replace(/<｜tool▁call▁begin｜>|<\|tool_call\|>/g, '<tool_call>')
            .replace(/<｜tool▁call▁end｜>|<\|\/tool_call\|>/g, '</tool_call>')
            .replace(/<tool_call>[\s\S]*?<\/tool_call>\s*/gi, '')
                .replace(/<tool_call>[\s\S]*$/i, '')
                .replace(/<[|｜]{1,2}DSML[|｜]{1,2}\s+calls[\s\S]*?(?:<\/[|｜]{1,2}DSML[|｜]{1,2}\s+calls\s*>|$)/gi, '')
                .replace(/<[|｜]{1,2}DSML[|｜]{1,2}\s+invoke[\s\S]*?(?:<\/[|｜]{1,2}DSML[|｜]{1,2}\s+invoke\s*>|$)/gi, '')
                .replace(/<[^\n>]{0,20}DSML[^\n>]{0,40}>?/g, '')
                .replace(/<function\b[^>\n]*>[\s\S]*?(?:<\/function\s*>|$)/gi, '')
                .replace(/<\/?(?:function|parameter)\b[^>]*>?/gi, '')
                .replace(/<(?:tool_call|tool_response|function|parameter)\b[^>\n]{0,60}$/i, '')
                .replace(/<\/?(?:tool_call|tool_response)>/gi, '')
            .replace(/^[ \t]*\[#reply\][ \t]*=[ \t]*/gim, '')
            .replace(/^[ \t]*Note:\s*previous malformed[ \t]*(?:blocks?|tool)[^\n]*(?:\n|$)/gim, '')
                .replace(/\n{3,}/g, '\n\n')
                .trim();
        }

        /* 容错解析 <tool_call> 内的 JSON：弱模型常在 "code" 字符串里直接换行/制表或加尾逗号导致严格 JSON.parse 失败，
           进而触发「malformed → 模型自责重发」的循环。先严格解析，再依次尝试平衡花括号截取、字符串内控制字符转义与尾逗号清理。 */
        function parseToolJsonLenient(rawBody) {
            const body = String(rawBody || '').trim()
                .replace(/^```(?:json|javascript|js)?\s*/i, '').replace(/\s*```$/i, '').trim();
            const tryParse = t => { try { const v = JSON.parse(t); return (v && typeof v === 'object' && !Array.isArray(v)) ? v : null; } catch (_) { return null; } };
            let v = tryParse(body);
            if (v) return v;

            /* 截取首个平衡 { ... }（忽略字符串内的花括号） */
            const start = body.indexOf('{');
            if (start < 0) return null;
            let depth = 0, inStr = false, escCh = false, end = -1;
            for (let i = start; i < body.length; i++) {
                const c = body[i];
                if (inStr) {
                    if (escCh) escCh = false;
                    else if (c === '\\') escCh = true;
                    else if (c === '"') inStr = false;
                } else {
                    if (c === '"') inStr = true;
                    else if (c === '{') depth++;
                    else if (c === '}') { depth--; if (depth === 0) { end = i + 1; break; } }
                }
            }
            const cand = end > start ? body.slice(start, end) : body.slice(start);
            v = tryParse(cand);
            if (v) return v;

            /* 字符串字面量内部裸控制字符（换行/回车/制表）转义 + 字符串外尾逗号移除 */
            let out = '', strMode = false, escMode = false;
            for (let i = 0; i < cand.length; i++) {
                const ch = cand[i];
                if (strMode) {
                    if (escMode) { out += ch; escMode = false; continue; }
                    if (ch === '\\') { out += ch; escMode = true; continue; }
                    if (ch === '"') { out += ch; strMode = false; continue; }
                    if (ch === '\n') { out += '\\n'; continue; }
                    if (ch === '\r') { out += '\\r'; continue; }
                    if (ch === '\t') { out += '\\t'; continue; }
                    const cc = ch.charCodeAt(0);
                    if (cc < 32) { out += '\\u' + ('000' + cc.toString(16)).slice(-4); continue; }
                    out += ch;
                } else {
                    if (ch === '"') { out += ch; strMode = true; continue; }
                    if (ch === ',') {
                        let j = i + 1;
                        while (j < cand.length && /\s/.test(cand[j])) j++;
                        if (cand[j] === '}' || cand[j] === ']') continue; // 丢弃尾逗号
                    }
                    out += ch;
                }
            }
            return tryParse(out);
        }

        function normalizeToolTokens(text) {
            return String(text || '')
                .replace(/<｜tool▁call▁begin｜>|<\|tool_call\|>/g, '<tool_call>')
                .replace(/<｜tool▁call▁end｜>|<\|\/tool_call\|>/g, '</tool_call>');
        }

        /* DeepSeek 文本模式下偶发直接吐模型内建 DSML 工具标签（<｜｜DSML｜｜ calls>...）：
           提取为与 <tool_call> 一致的 { name, arguments } 调用并整体从展示文本剥除，绝不把裸协议标签糊进气泡。 */
        function parseDsmlToolCalls(src) {
            let s = String(src || '');
            if (!/DSML/.test(s)) return { calls: [], text: s };
            const calls = [];
            const paramRe = /<[|｜]{1,2}DSML[|｜]{1,2}\s+parameter\s+name="([^"]+)"([^>]*)>([\s\S]*?)(?:<\/[|｜]{1,2}DSML[|｜]{1,2}\s+parameter\s*>|$)/gi;
            const extractInvoke = (name, body) => {
                const args = {};
                let pm;
                const pr = new RegExp(paramRe.source, 'gi');
                while ((pm = pr.exec(String(body || ''))) !== null) {
                    const pname = pm[1].trim();
                    const raw = String(pm[3] || '').replace(/\n$/, '');
                    if (pm[2].includes('string="false"')) {
                        try { args[pname] = JSON.parse(raw.trim()); } catch (_) { args[pname] = raw; }
                    } else args[pname] = raw;
                }
                if (name) calls.push({ name: name.trim(), arguments: args });
            };
            /* 先整段匹配 <...DSML... calls> ... </...DSML... calls>（含未闭合尾段） */
            s = s.replace(/<[|｜]{1,2}DSML[|｜]{1,2}\s+calls[^>]*>([\s\S]*?)(?:<\/[|｜]{1,2}DSML[|｜]{1,2}\s+calls\s*>|$)/gi, (_, inner) => {
                const invRe = /<[|｜]{1,2}DSML[|｜]{1,2}\s+invoke\s+name="([^"]+)"[^>]*>([\s\S]*?)(?:<\/[|｜]{1,2}DSML[|｜]{1,2}\s+invoke\s*>|(?=<[|｜]{1,2}DSML[|｜]{1,2}\s+invoke\s)|$)/gi;
                let im;
                while ((im = invRe.exec(inner)) !== null) extractInvoke(im[1], im[2]);
                return '\n';
            });
            /* 兜底：不在 calls 包裹里的散 invoke */
            s = s.replace(/<[|｜]{1,2}DSML[|｜]{1,2}\s+invoke\s+name="([^"]+)"[^>]*>([\s\S]*?)(?:<\/[|｜]{1,2}DSML[|｜]{1,2}\s+invoke\s*>|$)/gi, (_, name, body) => {
                extractInvoke(name, body);
                return '\n';
            });
            /* 残留半个 DSML 标签（如截断的 <｜｜DSML）也一并清掉，不泄漏到气泡 */
            s = s.replace(/<[^\n>]{0,20}DSML[^\n>]{0,40}>?/g, '');
            return { calls, text: s };
        }

        /* Qwen / Hermes 本地模型常见函数 XML 方言（llama.cpp 本地 Qwen4 等）：
           <function=python><parameter=code>...原始多行代码...</parameter></function>
           兼容包在 <tool_call> 内或独立输出、未闭合尾块（仅当参数均已闭合时挽救），参数值保留原始换行与缩进。 */
        /* Qwen / Hermes 本地模型常见函数 XML 方言参数解析（保留原始换行与缩进） */
        function coerceXmlParam(raw, key) {
            let v = String(raw || '').replace(/^\r?\n/, '').replace(/\r?\n$/, '');
            if (key === 'code' && v.indexOf('\n') < 0 && v.indexOf('\\n') >= 0) {
                /* 模型把整段代码写在单行并用字面量 \n 分隔：还原为真实换行便于执行 */
                v = v.replace(/\\n/g, '\n').replace(/\\t/g, '    ');
                return v;
            }
            const SCALAR_KEEP_STR = new Set(['code', 'input', 'command', 'script', 'text', 'path', 'url', 'query', 'content', 'id', 'keyword', 'title']);
            const t = v.trim();
            if (!SCALAR_KEEP_STR.has(key)) {
                if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
                if (t === 'true') return true;
                if (t === 'false') return false;
                if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
                    try { return JSON.parse(t); } catch (_) {}
                }
            }
            return v;
        }

        /* 工具 XML 开标签兼容：<function=python> / <function python> / <function name="python"> */
        const FN_OPEN_SRC = "<function\\s*(?:=\\s*|\\s+(?:(?:name|tool)\\s*=\\s*)?)(?:\"([A-Za-z0-9_.:\\-]+)\"|\\'([^\\']+)\\'|([A-Za-z0-9_.:\\-]+))[^>]*>";
        const PARAM_OPEN_SRC = "<parameter\\s*(?:=\\s*|\\s+(?:(?:name|key)\\s*=\\s*)?)(?:\"([A-Za-z0-9_.:\\-]+)\"|\\'([^\\']+)\\'|([A-Za-z0-9_.:\\-]+))[^>]*>";
        function fnOpenRegex() { return new RegExp(FN_OPEN_SRC, 'gi'); }

        function parseXmlParams(inner) {
            const args = {};
            const openP = (inner.match(/<parameter\b/gi) || []).length;
            const closedP = (inner.match(/<\/parameter\s*>/gi) || []).length;
            const pre = new RegExp(PARAM_OPEN_SRC + '([\\s\\S]*?)(?:<\\/parameter\\s*>|(?=<parameter\\b)|(?=<\\/function)|$)', 'gi');
            let pm;
            while ((pm = pre.exec(inner)) !== null) {
                const key = (pm[1] || pm[2] || pm[3] || '').trim();
                if (key) args[key] = coerceXmlParam(pm[4], key);
            }
            return { args, complete: openP === closedP };
        }

        function parseXmlFunctionsInner(src) {
            const s0 = String(src || '');
            const calls = [];
            const re = fnOpenRegex();
            let cur = 0, m, textOut = '';
            while ((m = re.exec(s0)) !== null) {
                if (m.index < cur) continue;
                textOut += s0.slice(cur, m.index);
                const name = (m[1] || m[2] || m[3] || '').trim();
                const openEnd = m.index + m[0].length;
                const rest = s0.slice(openEnd);
                const stopRe = /<\/function\s*>|(?=<function\s*(?:=|\s+(?:(?:name|tool)\s*=\s*)?))/i;
                const sm = stopRe.exec(rest);
                const segEnd = sm ? sm.index : rest.length;
                const inner = rest.slice(0, segEnd);
                const { args, complete } = parseXmlParams(inner);
                if (name && complete) calls.push({ name, arguments: args });
                cur = sm && /^<\/function/i.test(sm[0]) ? openEnd + segEnd + sm[0].length : openEnd + segEnd;
                re.lastIndex = cur;
            }
            textOut += s0.slice(cur);
            textOut = textOut.replace(/<\/?(?:function|parameter)\b[^>]*>?/gi, '');
            return { calls, text: textOut };
        }

        /* Python 字典风格（单引号、True/False/None、字符串内真实换行）转 JSON 文本 */
        function pythonishToJson(src) {
            const body = String(src || '').trim();
            const sIdx = body.search(/[\[{]/);
            if (sIdx < 0) return null;
            const t = body.slice(sIdx);
            let out = '', inStr = false, q = '', esc = false;
            for (let i = 0; i < t.length; i++) {
                const c = t[i];
                if (inStr) {
                    if (esc) {
                        if (q === "'" && c === "'") out += "'";
                        else if (q === "'" && c === '"') out += '"';
                        else { out += '\\' + c; }
                        esc = false;
                    } else if (c === '\\') { esc = true; }
                    else if (c === q) { out += '"'; inStr = false; }
                    else if (c === '"') { out += '\\"'; }
                    else if (c === '\n') { out += '\\n'; }
                    else if (c === '\r') { out += '\\r'; }
                    else if (c === '\t') { out += '\\t'; }
                    else { out += c; }
                } else {
                    if (c === '"' || c === "'") { inStr = true; q = c; out += '"'; }
                    else if (c === 'T' && t.substr(i, 4) === 'True') { out += 'true'; i += 3; }
                    else if (c === 'F' && t.substr(i, 5) === 'False') { out += 'false'; i += 4; }
                    else if (c === 'N' && t.substr(i, 4) === 'None') { out += 'null'; i += 3; }
                    else { out += c; }
                }
            }
            out = out.replace(/,\s*([}\]])/g, '$1');
            try { return JSON.parse(out); } catch (_) { return null; }
        }

        function parseToolJsonDeep(rawBody) {
            const t = String(rawBody || '').trim().replace(/^```(?:json|javascript|js|python)?\s*/i, '').replace(/\s*```$/i, '').trim();
            if (t.startsWith('[')) {
                try { return JSON.parse(t); } catch (_) { return pythonishToJson(t); }
            }
            const v = parseToolJsonLenient(t);
            if (v && typeof v === 'object') return v;
            return pythonishToJson(t);
        }

        /* 从解析出的对象中提取参数对象：兼容 arguments / args / parameters / input对象 / 顶层散字段 */
        function extractArgsFromObj(obj) {
            if (typeof obj === 'string') {
                const ts = obj.trim();
                if (ts.startsWith('{') || ts.startsWith('[')) {
                    const p = parseToolJsonDeep(ts);
                    if (p && typeof p === 'object') return p;
                }
                return obj;
            }
            if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return obj === undefined ? {} : obj;
            let args;
            if (obj.arguments !== undefined) args = obj.arguments;
            else if (obj.args !== undefined) args = obj.args;
            else if (obj.parameters !== undefined) args = obj.parameters;
            else if (obj.input !== undefined && typeof obj.input === 'object' && obj.input !== null) args = obj.input;
            if (args !== undefined) {
                if (typeof args === 'string') {
                    const ts = args.trim();
                    if (ts.startsWith('{')) { const p = parseToolJsonDeep(ts); if (p && !Array.isArray(p)) return p; }
                }
                return args;
            }
            const skip = { name: 1, tool: 1, type: 1, id: 1, call_id: 1 };
            const rest = {};
            for (const k of Object.keys(obj)) if (!skip[k]) rest[k] = obj[k];
            return Object.keys(rest).length ? rest : {};
        }

        function parseInnerToolContent(inner) {
            const body = String(inner || '').trim().replace(/^```(?:json|javascript|js|python)?\s*/i, '').replace(/\s*```$/i, '').trim();
            const calls = [];
            const obj = body ? parseToolJsonDeep(body) : null;
            const pushOne = o => {
                if (o && typeof o === 'object' && !Array.isArray(o)) {
                    const nm = String(o.name !== undefined ? o.name : (o.tool !== undefined ? o.tool : '')).trim();
                    if (nm) { calls.push({ name: nm, arguments: extractArgsFromObj(o) }); return true; }
                    const keys = Object.keys(o).filter(k => !['type', 'id', 'call_id'].includes(k));
                    if (keys.length === 1 && typeof o[keys[0]] === 'object' && o[keys[0]] !== null) {
                        calls.push({ name: keys[0], arguments: o[keys[0]] });
                        return true;
                    }
                }
                return false;
            };
            if (Array.isArray(obj)) {
                for (const item of obj) pushOne(item);
                if (!calls.length) calls.push({ name: '', arguments: undefined, _malformed: body.slice(0, 200) });
                return calls;
            }
            if (obj && pushOne(obj)) return calls;
            /* JSON 失败但内含 <function=...> XML 方言则走 XML 提取 */
            if (fnOpenRegex().test(body)) {
                const fx = parseXmlFunctionsInner(body);
                if (fx.calls.length) return fx.calls;
            }
            /* 原文里只有工具名加代码文本（无 JSON 包装）时不瞎猜参数，报出真实片段让模型重写 */
            calls.push({ name: '', arguments: undefined, _malformed: body ? body.slice(0, 200) : '(empty tool_call block)' });
            return calls;
        }

        const TOOL_CALL_TOKEN_RE = /<tool_call\s*>|<function\s*(?:=\s*|\s+(?:(?:name|tool)\s*=\s*)?)(?:"[A-Za-z0-9_.:\-]+"|'[^']+'|[A-Za-z0-9_.:\-]+)\s*>/gi;
        /* 单遍扫描器：<tool_call> 与 <function= 谁在前先消费谁并推进游标，绝不让两段预处理互相掏成空壳 */
        function parseToolCalls(text) {
            const calls = [];
            const dsml = parseDsmlToolCalls(text);
            if (dsml.calls.length) calls.push(...dsml.calls);
            const src = normalizeToolTokens(dsml.text);
            let cur = 0, textOut = '';
            TOOL_CALL_TOKEN_RE.lastIndex = 0;
            let m;
            while ((m = TOOL_CALL_TOKEN_RE.exec(src)) !== null) {
                if (m.index < cur) continue;
                textOut += src.slice(cur, m.index);
                const openEnd = m.index + m[0].length;
                if (/^<tool_call/i.test(m[0])) {
                    const closeRe = /<\/tool_call\s*>/gi;
                    closeRe.lastIndex = openEnd;
                    const cm = closeRe.exec(src);
                    const closeIdx = cm ? cm.index : src.length;
                    const inner = src.slice(openEnd, closeIdx);
                    calls.push(...parseInnerToolContent(inner));
                    cur = cm ? closeIdx + cm[0].length : src.length;
                    textOut += '\n';
                } else {
                    /* <function= 单块：遇到 </function>、下一个 <function= 或 <tool_call> 即截断 */
                    const rest = src.slice(openEnd);
                    const stopRe = /<\/function\s*>|(?=<function\s*=\s*[A-Za-z0-9_.\-])|<tool_call\s*>/i;
                    const sm = stopRe.exec(rest);
                    const segEnd = sm ? sm.index : rest.length;
                    const rawSeg = src.slice(m.index, openEnd + segEnd);
                    const fx = parseXmlFunctionsInner(rawSeg);
                    if (fx.calls.length) calls.push(...fx.calls);
                    cur = sm && /^<\/function/i.test(sm[0]) ? openEnd + segEnd + sm[0].length : openEnd + segEnd;
                    textOut += '\n';
                }
                TOOL_CALL_TOKEN_RE.lastIndex = cur;
            }
            textOut += src.slice(cur);
            textOut = textOut.replace(/<\/?tool_call\s*>/gi, '').replace(/\n{3,}/g, '\n\n').trim();
            return { calls, text: textOut };
        }

        function toolArgsToLegacy(toolId, args) {
            /* 字符串参数：若本身是 JSON 对象字符串（模型把 arguments 又编码成字符串）则解包按对象映射；否则原样透传裸字符串 */
            if (typeof args === 'string') {
                const ts = args.trim();
                if (ts.startsWith('{')) {
                    try { const j = JSON.parse(ts); if (j && typeof j === 'object' && !Array.isArray(j)) args = j; else return args; }
                    catch (_) { return args; }
                } else return args;
            }
            const a = (args && typeof args === 'object' && !Array.isArray(args)) ? args : {};
            switch (toolId) {
                case 'cmd':
                case 'powershell':
                case 'python':
                    return String(a.code !== undefined ? a.code : (a.command !== undefined ? a.command : (a.script !== undefined ? a.script : (a.text !== undefined && typeof a.text === 'string' ? a.text : (a.input !== undefined && typeof a.input === 'string' ? a.input : '')))));
                case 'webfetch': {
                    if (a.url) {
                        const extra = {};
                        if (a.max_chars !== undefined) extra.max_chars = a.max_chars;
                        if (a.raw) extra.raw = true;
                        return Object.keys(extra).length ? JSON.stringify(Object.assign({ url: String(a.url) }, extra)) : String(a.url);
                    }
                    return JSON.stringify(a);
                }
                case 'vision': {
                    const imgs = Array.isArray(a.images) ? a.images.map(String).join('&') :
                        String(a.paths !== undefined ? a.paths : (a.images !== undefined ? a.images : (a.path || '')));
                    const prompt = String(a.prompt || '');
                    return prompt ? imgs + '\n' + prompt : imgs;
                }
                case 'inquiry':
                    return String(a.question !== undefined ? a.question : (a.text || ''));
                case 'write':
                    return String(a.text !== undefined ? a.text : (a.content || ''));
                case 'memo': {
                    const act = String(a.action || '').toLowerCase();
                    if (act === 'clear') return 'clear';
                    if (act === 'delete') return 'delete|' + String(a.title || '');
                    return String(a.title || '') + '|' + String(a.content !== undefined ? a.content : (a.text || ''));
                }
                case 'tasklist': {
                    if (Array.isArray(a.ops)) {
                        return a.ops.map(o => {
                            const op = String(o.op || o.action || '').toLowerCase();
                            const tail = o.content !== undefined ? o.content : (o.id !== undefined ? o.id : (o.no || ''));
                            return op + (tail !== '' ? '|' + tail : '');
                        }).join('\n');
                    }
                    const op = String(a.op || a.action || '').toLowerCase();
                    if (!op) return '';
                    const tail = a.content !== undefined ? a.content :
                        (a.id !== undefined ? a.id : (a.no !== undefined ? a.no : ''));
                    return op + (tail !== '' ? '|' + tail : '');
                }
                case 'history':
                    return String(a.query !== undefined ? a.query :
                        (a.keyword !== undefined ? a.keyword : (a.rounds !== undefined ? a.rounds.join('..') : '')));
                case 'query':
                    return String(a.topic !== undefined ? a.topic : (a.q !== undefined ? a.q : (a.query || '')));
                case 'plot': {
                    const exprs = Array.isArray(a.exprs) ? a.exprs.map(String) :
                        (a.expr !== undefined ? [String(a.expr)] : (a.f !== undefined ? [String(a.f)] : []));
                    let s = exprs.join('; ');
                    if (a.x !== undefined) s += '; x=' + (Array.isArray(a.x) ? a.x[0] + '..' + a.x[1] : a.x);
                    if (a.y !== undefined) s += '; y=' + (Array.isArray(a.y) ? a.y[0] + '..' + a.y[1] : a.y);
                    return s;
                }
                case 'textfile':
                case 'keymouse':
                case 'exec_history':
                case 'plugin':
                    return JSON.stringify(a);
                default:
                    return a.input !== undefined ? String(a.input) : JSON.stringify(a);
            }
        }

        /* 严格协议解析：只认 [#field]= 机器标记（不再承载工具调用，
           工具调用一律走 <tool_call> 块，见 parseToolCalls）。
           字段：[#analysis]= [#delegate]= [#reply]=（大小写不敏感，其余一字不改） */
        const LEAD_MARK_RE = /^\[#(analysis|delegate|reply)\](?:[ \t]*=[ \t]*|[ \t]*)(.*)$/i;
        function parseLead(text) {
            const out = { analysis: '', assigns: [], reply: '' };
            const lines = text.split('\n');
            let curKey = null;
            const KEY_MAP = { analysis: 'analysis', delegate: 'delegate', reply: 'reply' };
            for (const raw of lines) {
                const line = raw.trim();
                const m = line.match(LEAD_MARK_RE);
                if (m) {
                    curKey = KEY_MAP[m[1].toLowerCase()];
                    const val = m[2];
                    if (curKey === 'analysis') out.analysis = val;
                    else if (curKey === 'delegate') {
                        const i = val.indexOf('|');
                        if (i > 0) out.assigns.push({ to: val.slice(0, i).trim(), task: val.slice(i + 1).trim() });
                    } else if (curKey === 'reply') out.reply = val;
                } else if (curKey === 'reply' && line) out.reply += '\n' + line;
                else if (curKey === 'analysis' && line) out.analysis += ' ' + line;
            }
            if (!out.reply) out.reply = text.trim();
            return out;
        }

        /* 文本输出 → 执行计划：剥离 <tool_call> 块 → parseLead 字段 → 拼接工具计划。
           plan 承载第一个调用块，plan.extraCalls 保留同批其余独立调用（执行层顺序批量执行并合并回传，不再丢弃白烧输出 token）。
           display 为剥离调用块后的干净文本（用于 entry 展示与 reply 兜底）。 */
        function planFromTextOutput(full, pool) {
            const tc = parseToolCalls(full);
            const plan = parseLead(tc.text);
            plan._display = tc.text;
            const resolveCall = call => {
                if (!call.name) return { tool: '', toolArg: '', _malformed: call._malformed || '' };
                const known = resolveToolId(call.name, pool || AGENT_TOOLS);
                if (known && String(known).indexOf('mcp__') === 0) {
                    const rawArgs = (call.arguments && typeof call.arguments === 'object') ? JSON.stringify(call.arguments) :
                        String(call.arguments === undefined ? '{}' : call.arguments);
                    return { tool: known, toolArg: rawArgs || '{}' };
                }
                return { tool: known || call.name, toolArg: known ? toolArgsToLegacy(known, call.arguments) : String(call.arguments === undefined ? '' :
                    (typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments))) };
            };
            if (tc.calls.length) {
                Object.assign(plan, resolveCall(tc.calls[0]));
                if (tc.calls.length > 1) plan.extraCalls = tc.calls.slice(1, 4).map(resolveCall); // 单步最多顺带执行 4 个块，防弱模型一次刷爆
            }
            return plan;
        }

        async function runAgentRound(ss) {
            const lead = ss.members.find(m => m.role === 'lead' && m.enabled);
            if (!lead) { sysMsg(ss, window.t('orch.auto.854', '请先在成员中启动 1 个「主对话」角色')); return; }
            const noKeyLead = providerKeyMissing(lead.provider);
            if (noKeyLead) {
                sysMsg(ss, window.t('orch.auto.857', '请先填写 ') + PROV_NAME[lead.provider || 'bailian'] + window.t('orch.auto.857.90', ' 的 API Key（') + lead.label +
                    window.t('orch.auto.858', ' 正在使用）'));
                return;
            }

            /* 工作文档自动匹配：任务类型变化时向群内播报一次 */
            const pbNow = detectPlaybook(ss);
            const pbIdNow = pbNow ? pbNow.id : null;
            if (pbIdNow !== ss.playbookId) {
                ss.playbookId = pbIdNow;
                if (pbNow) sysMsg(ss, window.t('orch.auto.867', ' 已匹配工作文档「') + pbNow.icon + ' ' + pbNow.name +
                    window.t('orch.auto.868', '」：主 AI 识别任务后将默认遵循该文档的流程、工具链与交付规范进行拆解与调度'));
                save();
            }

            /* 轮数取当前激活路径末尾 entry 的 round：重问/重生成时本轮 = 被重答消息所在轮 */
            const _p = activePath(ss);
            const R = _p.length ? (_p[_p.length - 1].round || ss.currentRound || 1) : (ss.currentRound || 1);
            S.pending = [lead.label];
            renderAll();

            const upBrief = await uploadContext(ss, 600);
            /* 前缀缓存友好（DeepSeek/百炼上下文缓存、llama.cpp KV 复用）：稳定 system 与历史对话在前，
               每轮变化的 taskList/memo/scratch 与 Round 标记全部放到尾部，避免旧简报变化打穿全部前缀缓存。 */
            const brief = '[Task goal]\n' + (ss.task || '(not set yet - ask user first)') +
                '\n\n[Conversation record]\n' + contextText(ss) +
                (taskListText(ss) ? '\n\n' + taskListText(ss) : '') +
                (memoText(ss) ? '\n\n' + memoText(ss) : '') +
                '\n\n[Rolling shared scratch - recent tool flow]\n' + (ss.scratch ? ss.scratch.slice(-3500) : '(empty)') +
                (upBrief ? '\n\n' + upBrief : '') +
                '\n\n--- Round ' + R + '. Output your actions in the required format. ---';

            const leadEntry = {
                speaker: lead.label,
                text: '',
                round: R,
                _streaming: true,
                _content: '',
                _thinking: '',
                _done: false,
                _error: false,
                _errMsg: ''
            };
            logPush(ss, leadEntry);
            renderChatOnly();

            let plan;
            try {
                const full = await callLLM(
                    lead.provider,
                    lead.model,
                    [{ role: 'system', content: leadPrompt(ss) }, { role: 'user', content: brief }],
                    S.settings.maxTokens,
                    S.settings.temperature,
                    lead.thinking,
                    true,
                    (chunk) => {
                        leadEntry._content += chunk;
                        scheduleStreamRender(leadEntry);
                    },
                    (rch) => {
                        leadEntry._thinking += rch;
                        scheduleStreamRender(leadEntry);
                    }
                );
                plan = planFromTextOutput(full, agent2ToolDefs(ss));
                leadEntry.text = plan._display || full;
                leadEntry._done = true;
                leadEntry._streaming = false;
            } catch (e) {
                leadEntry.text = e.message === 'AI stopped output' ? window.t('orch.auto.925.95', 'AI已停止输出') : window.t('orch.auto.925.96', ' 主AI调用失败：') + e.message;
                leadEntry._error = true;
                leadEntry._done = true;
                leadEntry._streaming = false;
                ss.currentRound = nextRoundOf(ss);   /* 跨分支最大轮数+1，重问不虚涨 */
                S.pending = [];
                save();
                renderAll();
                return;
            }
            S.pending = S.pending.filter(x => x !== lead.label);

            let scratchAdd = '[Round ' + R + ' decision] ' + (plan.analysis || '(no analysis)');
            save();            renderAll();

            if (plan.tool !== undefined && plan.tool !== null) {
                /* 工具名已在 planFromTextOutput 中按注册表严格解析为规范 id；
                   终端（cmd/powershell/python）与其他工具完全平级，无直达语法。 */
                let toolId = plan.tool && ToolImpl[plan.tool] && toolEnabled(plan.tool) ? plan.tool : null;
                let result;
                if (toolId && ToolImpl[toolId]) {
                    try { result = await ToolImpl[toolId](plan.toolArg, ss); } catch (e) {
                        result = 'Tool execution error: ' + e
                            .message;
                    }
                    if (toolId === 'webfetch' && result && !result.startsWith('Core service call failed') && !result.startsWith('Tool execution failed') && !result.startsWith('Error')) {
                        ss.scratch = (ss.scratch + '\n\n[Fetched source ' + new Date().toLocaleTimeString('zh-CN') + ']\n' + result)
                            .slice(-10000);
                    }
                    if (toolId === 'plot' && ss._lastPlot) {
                        const pl = ss._lastPlot;
                        delete ss._lastPlot;
                        logPush(ss, {
                            speaker: '__sys',
                            text: ' ' + lead.label + window.t('orch.auto.960', ' 绘制了函数图像（') + pl.exprs.join(', ') + '）',
                            round: R,
                            _isPlot: true,
                            _plotSvg: pl.svg,
                            _plotExpr: pl.exprs.join('; '),
                            _plotMeta: pl.meta
                        });
                        scratchAdd += '\n[Function plot] Plotted ' + pl.exprs.join(', ') + '(' + pl.meta + '); SVG plot card generated';
                    } else if (toolId === 'write') {
                        logPush(ss, {
                            speaker: '__sys',
                            text: ' ' + lead.label + window.t('orch.auto.971', ' 生成了一份格式化文本'),
                            round: R,
                            _isTextBlock: true,
                            _textBlockContent: result.replace(/📄TEXT_BLOCK_START📄\n/, '').replace(/\n📄TEXT_BLOCK_END📄/,
                                '')
                        });
                        scratchAdd += '\n[Write text] Formatted text generated';
                    } else {
                        /* 历史查询/记忆暂存/任务清单的结果对后续推进更关键，给更大的暂存回放窗口 */
                        const keep = (toolId === 'history' || toolId === 'memo' || toolId === 'tasklist') ? 3000 : 1500;
                        scratchAdd += '\n[Tool result - ' + plan.tool + '] ' + result.slice(0, keep);

                    }
                } else {
                    if (plan._malformed !== undefined) {
                        result = 'Tool call malformed: the <tool_call> block is not valid JSON (' +
                            (plan._malformed || 'unparseable') + '). Re-emit exactly: <tool_call>{"name":"<tool>","arguments":{...}}</tool_call>';
 } else {
 const known = resolveToolId(plan.tool, AGENT_TOOLS);
 result = known && !toolEnabled(known) ?
 'Tool disabled: ' + plan.tool + ' (disabled by the user in Settings → AI Tools)' :
 'Tool unavailable: ' + plan.tool + ' (Available: ' + AGENT_TOOLS.filter(t => toolEnabled(t.id)).map(t => t.name)
 .join(', ') + ')';
 }
 scratchAdd += '\n[Tool error] ' + result;
 logPush(ss, { speaker: '__sys', text: ' ' + result, round: R });
 }
 save();
 renderAll();
 }

 if (plan.assigns.length) {
 const workers = ss.members.filter(m => m.role === 'worker' && m.enabled);
 const valid = plan.assigns.filter(a => workers.find(w => w.label === a.to)).slice(0, 4);
 if (valid.length) {
 S.pending = valid.map(a => a.to);
 renderAll();
 await Promise.all(valid.map(async a => {
 const w = workers.find(x => x.label === a.to);
 /* 上下文修复：委派时把上传文件清单与内容摘录一并注入，
 工作 AI 不再“找不到文件” */
 const upForWorker = await uploadContext(ss, 1600);
 const wCtx = '[Overall task]\n' + (ss.task || '(not set)') + '\n\n[Subtask assigned by ' + lead.label + ']\n' +
 a.task +
 (upForWorker ? '\n\n' + upForWorker : '') +
 '\n\n[Available background - shared scratch excerpt]\n' + (ss.scratch ? ss.scratch.slice(-3000) :
 '(empty)');
 const wEntry = {
 speaker: w.label,
 text: '',
 round: R,
 _streaming: true,
 _content: '',
 _thinking: '',
 _done: false,
 _error: false,
 _errMsg: ''
 };
 logPush(ss, wEntry);
 renderChatOnly();
 try {
 const full = await callLLM(
 w.provider,
 w.model,
 [{ role: 'system', content: workerPrompt(ss, w) }, {
 role: 'user',
 content: wCtx
 }],
 S.settings.maxTokens,
 S.settings.temperature,
 w.thinking,
 true,
 (chunk) => {
 wEntry._content += chunk;
 scheduleStreamRender(wEntry);
 },
 (rch) => {
 wEntry._thinking += rch;
 scheduleStreamRender(wEntry);
 }
 );
 wEntry.text = full;
 wEntry._done = true;
 wEntry._streaming = false;
 scratchAdd += '\n[Worker output - ' + w.label + '] ' + full.slice(0, 800);
 } catch (e) {
 wEntry.text = e.message === 'AI stopped output' ? window.t('orch.auto.1062.101', 'AI已停止输出') : window.t('orch.auto.1062.102', ' 调用失败：') + e.message;
 wEntry._error = true;
 wEntry._done = true;
 wEntry._streaming = false;
 } finally {
 S.pending = S.pending.filter(x => x !== w.label);
 save();
 renderAll();
 }
 }));
 }
 }

 ss.scratch = (ss.scratch + '\n' + scratchAdd).slice(-10000);
 ss.currentRound = nextRoundOf(ss); /* 跨分支最大轮数+1，重问不虚涨 */
 ss.log.forEach(e => { if (e._streaming) e._streaming = false; });
 }

 /* DeepSeek API 原生 Function Calling：统一目录只描述能力，执行仍复用原 ToolImpl。
 内置工具一律使用 input 传参；三个终端独立接收 code；EPIP 使用 epip_run；DSH 使用独立命名空间。 */
 function nativeAgent2Prompt(ss, speaker) {
 return 'You are "' + speaker.label + '", talking directly with user in an Agent-2 session' +
 (speaker.persona ? '. Your persona: ' + speaker.persona : '') + '.\n' +
 '[Tools] DeepSeek native function calling is enabled. Call the provided functions when needed. ' +
 'Tool results return as role=tool messages correlated by tool_call_id. Do not emit <tool_call> blocks or [#analysis]= / [#reply]= markers.\n' +
 '[Reply] When no more tool is needed, answer naturally in ' + replyLanguageName() +
 '. Do not describe your hidden reasoning or the transport protocol. If user is just chatting, answer directly without forcing a tool call. For SVG drawing requests, output the complete SVG inside a fenced ```svg code block in your final reply so it renders inline.\n' +
 '[Tool policy] Use real-time/file/computation tools only when needed. Prefer a dedicated function when it directly fits. ' +
 'When dedicated functions are inconvenient or insufficient, use the independent cmd, powershell or python functions as general-purpose tools. ' +
 'All tools are equal first-class capabilities; call each function directly by its own name. On failure, read the error and correct the arguments; never fabricate results.\n' +
 ((speaker.role === 'lead' || ss.members[0] === speaker) ? epipPromptSection(ss, true) : '');
 }

 async function refreshNativePluginCatalog() {
 if (!coreConnected) return [];
 const data = await coreApi('/api/tools/catalog', {}, 'GET', 60000);
 DSH_STATE.pluginTools = Array.isArray(data.tools) ? data.tools : [];
 DSH_STATE.runtime = Array.isArray(data.dsh_runtime) ? data.dsh_runtime : [];
 DSH_STATE.error = data.dsh_error || '';
 return DSH_STATE.pluginTools;
 }

 function nativeCatalog(ss) {
 const records = [];
 for (const tool of agent2ToolDefs(ss)) {
 if (tool.cat === 'mcp') {
 const mcpParams = tool.inputSchema && typeof tool.inputSchema === 'object' ? tool.inputSchema : { type: 'object', properties: {} };
 records.push({ descriptor: { type: 'function', function: { name: tool.id,
 description: (tool.desc || tool.id).slice(0, 1024), parameters: mcpParams } },
 source: 'mcp', toolId: tool.id });
 continue;
 }
 const isTerminal = AGENT2_TERMINAL_IDS.includes(tool.id);
 const parameters = isTerminal ? {
 type: 'object', properties: {
 code: { type: 'string', description: tool.id === 'python' ? 'Python code to execute on the user computer' :
 (tool.id === 'cmd' ? 'CMD command to execute' : 'PowerShell command to execute') }
 }, required: ['code'], additionalProperties: false
 } : ({
 type: 'object', properties: { input: { type: 'string', description: tool.desc + ' (write complex parameters as single-line JSON in input)' } },
 required: tool.id === 'query' || tool.id === 'time' || tool.id === 'screenshot' || tool.id === 'sysinfo' || tool.id === 'inquiry' ? [] : ['input'], additionalProperties: false
 });
 records.push({ descriptor: { type: 'function', function: { name: tool.id, description: tool.desc, parameters } },
 source: isTerminal ? 'terminal' : 'builtin', toolId: tool.id, shell: isTerminal ? tool.id : '' });
 }
 for (const descriptor of DSH_STATE.pluginTools || []) {
 const name = descriptor && descriptor.function && descriptor.function.name;
 if (!name || records.some(x => x.descriptor.function.name === name)) continue;
 if (descriptor.source === 'epip' && !agent2ToolEnabled(ss, 'plugin')) continue;
 records.push({ descriptor: { type: 'function', function: descriptor.function },
 source: descriptor.source, toolId: descriptor.source === 'epip' ? 'plugin' : 'dsh', raw: descriptor });
 }
 return records;
 }

 function nativePlan(call) {
 return { analysis: '', reply: '', tool: call.function.name, toolArg: call.function.arguments,
 nativeCall: call, nativeError: call.argumentError || '' };
 }

 function nativeArgument(record, call) {
 if (call.argumentError) return call.argumentError;
 const args = call.args || {};
 if (record.source === 'mcp') return JSON.stringify(call.args || {});
 if (record.source === 'terminal') return String(args.code || '');
 if (record.source === 'builtin') return String(args.input || '');
 if (record.source === 'epip') return JSON.stringify({ action: 'run', id: String(args.id || ''),
 params: args.params && typeof args.params === 'object' ? args.params : {} });
 if (record.source === 'dsh') return JSON.stringify({ id: record.raw.pluginId, name: record.descriptor.function.name,
 arguments: args, call_id: call.id });
 return JSON.stringify(args);
 }

 /* DSH 执行也进入既有工具面板与 scratch；任务号让停止按钮终止 Node 运行时。 */
 ToolImpl.dsh = async (arg) => {
 let req;
 try { req = JSON.parse(arg); } catch (e) { return 'Tool execution error: invalid DSH request'; }
 const taskId = 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
 S.activeToolTask = taskId;
 try {
 const data = await coreApi('/api/plugins/dsh/run', Object.assign({}, req, { _task_id: taskId, timeout: 60 }), 'POST', 70000);
 return data.output && data.output.content !== undefined ? String(data.output.content) : JSON.stringify(data.output || {});
 } catch (e) { return 'Tool execution error: ' + (e.message || e); }
 finally { S.activeToolTask = null; }
 };
 ToolImpl.native_error = async arg => 'Tool execution error: ' + String(arg || 'invalid native tool call');

 function toolResultFailed(result) {
 const text = String(result || '');
 return text.startsWith('Tool unavailable:') || text.startsWith('Tool disabled:') ||
 text.startsWith('Tool execution failed:') ||
 text.startsWith('Tool execution error:') ||
 text.startsWith('[Security block') || text.startsWith('[Security review block]') ||
 text.startsWith('[Stopped]');
 }

 /* ---------------- Agent-2 轮次引擎 ----------------
 与 Agent 的差异：无任务中枢、无委派、无 [结束] 循环、无自动推进；
 「▶ 进行一轮」只触发主 AI，其余成员仅由 /chat 指令召唤。
 对话不再依赖 CodeChat 在线（纯聊天随时可用）；
 只有调用本机工具时才需要 CodeChat，断线时工具调用返回明确错误。 */
 let _agent2ChatTarget = null; // /chat 指定的本轮应答成员

 async function runAgent2Round(ss) {
 /* 同步最新 MCP 工具目录（命中后端签名缓存，毫秒级返回），确保 System 运行器与用户端目录一致 */
 try { await refreshMcpTools(false); } catch (_) {}
 const target = _agent2ChatTarget;
 _agent2ChatTarget = null;
 const speaker = target || ss.members.find(m => m.role === 'lead' && m.enabled) || ss.members.find(m =>
 m.role === 'lead');
 if (!speaker) { sysMsg(ss, window.t('orch.auto.1181', '请先在成员中保留 1 个「主对话」角色')); return; }
 if (!coreConnected && !ss._coreOfflineNoted) {
 ss._coreOfflineNoted = true;
 sysMsg(ss, window.t('orch.auto.1184', ' CodeChat 暂未连接：纯聊天不受影响；调用本机工具前请保持 CodeChat 宿主运行并等待自动重连。'));
 }
 if (providerKeyMissing(speaker.provider)) {
 sysMsg(ss, window.t('orch.auto.1187', '请先填写 ') + PROV_NAME[speaker.provider || 'bailian'] + window.t('orch.auto.1187.106', ' 的 API Key（') + speaker.label +
 window.t('orch.auto.1188', ' 正在使用）'));
 return;
 }

 /* 轮数取当前激活路径末尾 entry 的 round：重问/重生成时本轮 = 被重答消息所在轮 */
 const _p = activePath(ss);
 const R = _p.length ? (_p[_p.length - 1].round || ss.currentRound || 1) : (ss.currentRound || 1);
 S.pending = [speaker.label];
 renderAll();

 const others = ss.members.filter(m => m !== speaker).map(m => m.label);
 const upBrief = await uploadContext(ss, 600);
 /* 前缀缓存友好：稳定 system 之后紧接只追加增长的历史对话记录；易变的 scratch 回顾、上传摘录与轮次预算放最尾部，
    跨轮复用 [system + 历史对话] 前缀（DeepSeek/百炼缓存命中、llama.cpp KV 复用），首轮内步进也共享同一前缀。 */
 const baseBrief = (target ?
 '[Summoned via /chat] user asked you ("' + speaker.label + '") to answer the latest message.\n\n' :
 '[Regular round] You (the main AI) answer the latest message from user.\n\n') +
 (others.length ? '[Other members] ' + others.join(', ') + ' (silent this round, ignore them)\n\n' : '') +
 '[Conversation record]\n' + contextText(ss) + '\n\n' +
 (upBrief ? upBrief + '\n\n' : '') +
 (ss.scratch ? '[Recent tool results recap]\n' + ss.scratch.slice(-3500) + '\n\n' : '');

 /* 单轮 agentic loop：本轮内 AI 可连续调用工具，工具结果直接回传继续；
 直到 AI 输出不带 <tool_call> 块的回复（答复或向 user 提问），本轮才结束。
 单轮内上下文不做裁剪（loopLog 完整保留）；护栏防止空转。 */
 const TOOL_STEP_MAX = (typeof AGENT2_TOOL_STEP_MAX !== 'undefined' ? AGENT2_TOOL_STEP_MAX : 12);
 let step = 0, toolsExecuted = 0, hitGuard = false, scratchAdd = '';
 /* Claude Code 式真实多轮上下文：system + user(任务) 后，每一步以真实 assistant 轮与 <tool_response> 轮交替，
    模型始终处于标准对话角色中，不再把自身回复和工具结果混成一团 user 文本反复堆叠。 */
 const textMessages = [
     { role: 'system', content: speaker.provider === 'llama' ? llamaProviderPrompt(ss, speaker) : agent2Prompt(ss, speaker) },
     { role: 'user', content: baseBrief + '[Round ' + R + ' quota] Up to ' + TOOL_STEP_MAX + ' tool calls in this round. Tool results come back to you inside <tool_response> blocks.' }
 ];
 const nativeMode = speaker.provider === 'deepseek' && S.settings.deepseekNativeTools === true;
 const nativeState = { messages: [], tools: [], records: {}, pending: [] };
 if (nativeMode) {
 try { await refreshNativePluginCatalog(); }
 catch (e) { DSH_STATE.error = window.t('orch.auto.1218', '统一插件目录读取失败：') + (e.message || e); }
 const records = nativeCatalog(ss);
 for (const record of records) nativeState.records[record.descriptor.function.name] = record;
 nativeState.tools = records.map(x => x.descriptor);
 nativeState.messages = [
 { role: 'system', content: nativeAgent2Prompt(ss, speaker) },
 { role: 'user', content: baseBrief + '[Tool quota] At most ' + TOOL_STEP_MAX + ' native tool calls in this round.' }
 ];
 }

 while (true) {
 step++;

 const entry = {
 speaker: speaker.label,
 text: '',
 round: R,
 _streaming: true,
 _content: '',
 _thinking: '',
 _done: false,
 _error: false,
 _errMsg: ''
 };
 logPush(ss, entry);
 renderChatOnly();

 let plan;
 let full = ''; // 提升作用域: try 外的 inquiry 扫描/执行目标还原需要读取完整输出
 try {
 if (nativeMode && nativeState.pending.length) {
 plan = nativePlan(nativeState.pending.shift());
 full = '';
 } else if (nativeMode) {
 const response = await callLLM(
 speaker.provider, speaker.model, nativeState.messages,
 S.settings.maxTokens, S.settings.temperature, speaker.thinking, true,
 (chunk) => { entry._content += chunk; scheduleStreamRender(entry); },
 (rch) => { entry._thinking += rch; scheduleStreamRender(entry); },
 null, { tools: nativeState.tools }
 );
 const calls = response.toolCalls || [];
 full = response.text || (calls.length ? '' : '(Error)');
 if (calls.length) {
 nativeState.messages.push({ role: 'assistant', content: response.text || null,
 tool_calls: calls.map(c => ({ id: c.id, type: 'function', function: c.function })) });
 nativeState.pending = calls.slice();
 }
 plan = nativeState.pending.length ? nativePlan(nativeState.pending.shift()) :
 { analysis: '', reply: full, tool: null };
 } else {
 full = await callLLM(
 speaker.provider,
 speaker.model,
 textMessages,
 S.settings.maxTokens,
 S.settings.temperature,
 speaker.thinking,
 true,
 (chunk) => {
 entry._content += chunk;
 scheduleStreamRender(entry);
 },
 (rch) => {
 entry._thinking += rch;
 scheduleStreamRender(entry);
 }
 );
 plan = planFromTextOutput(full);
 }
 /* 正文与工具彻底分离：工具步不把未解析协议/自言自语写进气泡正文，只走 _toolExec 结构化卡片；
    最终回复步也只展示剥离所有 <tool_call> 残片后的干净文本。 */
 let _cleanTxt = cleanToolProtocolText(plan._display !== undefined ? plan._display : full);
 if (plan.tool === 'inquiry') {
 const _q = String(plan.toolArg || '').trim();
 if (_q && !String(plan.reply || '').trim()) _cleanTxt = '[#reply]=' + _q;
 }
 entry.text = ((plan.tool && plan.tool !== 'inquiry') || plan._malformed !== undefined) ? '' : _cleanTxt;
 entry._done = true;
 entry._streaming = false;
 if (!nativeMode) textMessages.push({ role: 'assistant', content: String(full || '') });
 } catch (e) {
 entry.text = e.message === 'AI stopped output' ? window.t('orch.auto.1303.110', 'AI已停止输出') : window.t('orch.auto.1303.111', ' 调用失败：') + e.message;
 entry._error = true;
 entry._done = true;
 entry._streaming = false;
 S.pending = [];
 save();
 renderAll();
 break; // LLM 调用失败 → 结束本轮（由下方统一收尾）
 }
 S.pending = S.pending.filter(x => x !== speaker.label);

 const _stepNote = plan.analysis || (plan.reply || '').split('\n')[0].slice(0, 100) || '(empty)';
 scratchAdd += (scratchAdd ? '\n' : '') +
 '[R' + R + ' step ' + step + ' - ' + speaker.label + '] ' + _stepNote;

 if (!S.running) break; // 用户点了「停止」
 if (plan.tool && toolsExecuted >= TOOL_STEP_MAX) {
 /* 对齐业界最终化方案（OpenCode 末步 tool_choice:'none' + tRPC-Agent 尾置总结指令）：
    达到本轮工具次数上限后不再硬断或刷系统灰字，也不执行超额工具；保留工具定义避免缓存前缀剧变，
    用平静、不带威胁措辞的自然语言提示让模型基于已有信息总结进度与剩余事项。 */
 const limitMsg = "You've reached this round's tool-call limit (" + TOOL_STEP_MAX + " tool calls). No more tools can run until the next user turn. Briefly summarize in " + replyLanguageName() + " what you have done so far and what is left to do, starting with [#reply]=. Do not output any <tool_call>. If more tool work is still needed, mention briefly that the user can continue by replying with a follow-up message or clicking 进行一轮 (a new turn has a fresh budget).";
 entry._thinking = '';
 try {
     let finalFull = '';
     const onTok = (chunk) => { entry._content += chunk; scheduleStreamRender(entry); };
     const onThk = (rch) => { entry._thinking += rch; scheduleStreamRender(entry); };
     if (nativeMode) {
         while (nativeState.pending.length) {
             const pend = nativeState.pending.shift();
             nativeState.messages.push({ role: 'tool', tool_call_id: (pend && pend.id) || '', content: 'Tool not executed: this round tool budget was exhausted.' });
         }
         nativeState.messages.push({ role: 'user', content: limitMsg });
         const resp = await callLLM(speaker.provider, speaker.model, nativeState.messages, S.settings.maxTokens, S.settings.temperature, speaker.thinking, true, onTok, onThk, null, { tools: nativeState.tools, toolChoice: 'none' });
         finalFull = resp.text || '';
     } else {
         textMessages.push({ role: 'user', content: limitMsg });
         entry._content = '';
         finalFull = await callLLM(speaker.provider, speaker.model, textMessages, S.settings.maxTokens, S.settings.temperature, speaker.thinking, true, onTok, onThk);
     }
     let cleanedFinal = cleanToolProtocolText(finalFull);
     /* 输出退化/为空兜底：用极简普通指令再试一次（不重复全大写限制措辞） */
     if (cleanedFinal.replace(/\[#reply\]/ig, '').trim().length < 4 && S.running) {
         if (nativeMode) {
             nativeState.messages.push({ role: 'assistant', content: finalFull || '' });
             nativeState.messages.push({ role: 'user', content: 'Briefly summarize what you did and what is left in plain text, in ' + replyLanguageName() + '.' });
         } else {
             textMessages.push({ role: 'assistant', content: String(finalFull || '') });
             textMessages.push({ role: 'user', content: 'Briefly summarize what you did and what is left in plain text, in ' + replyLanguageName() + '.' });
         }
         entry._content = '';
         if (nativeMode) {
             const resp2 = await callLLM(speaker.provider, speaker.model, nativeState.messages, S.settings.maxTokens, S.settings.temperature, speaker.thinking, true, onTok, onThk, null, { tools: nativeState.tools, toolChoice: 'none' });
             finalFull = resp2.text || '';
         } else finalFull = await callLLM(speaker.provider, speaker.model, textMessages, S.settings.maxTokens, S.settings.temperature, speaker.thinking, true, onTok, onThk);
         cleanedFinal = cleanToolProtocolText(finalFull);
     }
     const fp = parseLead(cleanedFinal);
     entry.text = String((fp.reply || cleanedFinal) || '').trim() || window.t('orch.toolLimitFallback', '本轮工具调用次数已达上限（{n} 次），已为你整理当前进展。可发送「继续」或点击「进行一轮」继续剩余工作。').replace('{n}', TOOL_STEP_MAX);
     scratchAdd += '\n[Tool budget reached] ' + TOOL_STEP_MAX + ' calls used; emitted final progress summary without tools.';
 } catch (limitErr) {
     entry.text = window.t('orch.toolLimitFallback', '本轮工具调用次数已达上限（{n} 次），已为你整理当前进展。可发送「继续」或点击「进行一轮」继续剩余工作。').replace('{n}', TOOL_STEP_MAX);
 }
 entry._done = true;
 entry._streaming = false;
 S.pending = S.pending.filter(x => x !== speaker.label);
 save();
 renderAll();
 break;
 }
 if (!plan.tool && plan._malformed === undefined) break; /* AI 未调用工具（答复/向 user 提问）→ 本轮结束 */

 { // ===== 工具执行块（批量执行本步所有 <tool_call> 并合并回传，不再丢弃已生成的并行块） =====
 const availableTools = agent2ToolDefs(ss);
 const execOneTool = async (pItem, eObj) => {
     eObj._toolExec = { name: pItem.tool, arg: pItem.toolArg, state: 'running', result: '' };
     save();
     renderAll();

     const nativeRecord = nativeMode && pItem.nativeCall ? nativeState.records[pItem.tool] : null;
     let toolId;
     if (nativeRecord) {
         toolId = pItem.nativeError ? 'native_error' : nativeRecord.toolId;
         pItem.toolArg = nativeArgument(nativeRecord, pItem.nativeCall);
     } else {
         toolId = pItem.tool && ToolImpl[pItem.tool] && toolEnabled(pItem.tool) ? pItem.tool :
             resolveToolId(pItem.tool, AGENT_TOOLS.concat(mcpToolDefs()));
     }
     let result;
     if (pItem._malformed !== undefined) {
         result = 'Tool call malformed: unsupported or incomplete tool-call syntax. Re-emit exactly: <tool_call>{"name":"<tool_name>","arguments":{...}}</tool_call> (or JSON with arguments/parameters object).';
         toolId = null;
         scratchAdd += '\n[Tool error] ' + result + ' | raw: ' + String(pItem._malformed || '').slice(0, 200);
         eObj._toolExec.name = (pItem.tool && pItem.tool !== 'tool_call') ? pItem.tool : 'tool_call (parse error)';
         eObj._toolExec.arg = String(pItem._malformed || '').slice(0, 2000);
         pItem.toolArg = eObj._toolExec.arg;
     } else if (toolId && typeof sessionToolAllowed === 'function' && !sessionToolAllowed(ss, toolId)) {
         result = 'Tool disabled: ' + toolId + ' (not enabled for this Agent-2 session. The user can enable it in 聊天设置 → 本会话工具.)';
         scratchAdd += '\n[Tool error] ' + result;
     } else if (toolId && !toolEnabled(toolId)) {
         result = 'Tool disabled: ' + toolId + ' (disabled by the user in Settings → AI Tools)';
         scratchAdd += '\n[Tool error] ' + result;
     } else if (toolId && ToolImpl[toolId]) {
         try { result = await ToolImpl[toolId](pItem.toolArg, ss); } catch (e) {
             result = 'Tool execution error: ' + e.message;
         }
         if (toolId === 'webfetch' && result && !result.startsWith('Core service call failed') && !result.startsWith('Tool execution failed') && !result.startsWith('Error')) {
             ss.scratch = (ss.scratch + '\n\n[Fetched source ' + new Date().toLocaleTimeString('zh-CN') + ']\n' +
                 result).slice(-10000);
         }
         if (toolId === 'plot' && ss._lastPlot) {
         } else if (toolId === 'plot' && ss._lastPlot) {
             const pl = ss._lastPlot;
             delete ss._lastPlot;
             logPush(ss, {
                 speaker: '__sys',
                 text: ' ' + speaker.label + window.t('orch.auto.1367', ' 绘制了函数图像（') + pl.exprs.join(', ') + '）',
                 round: R,
                 _isPlot: true,
                 _plotSvg: pl.svg,
                 _plotExpr: pl.exprs.join('; '),
                 _plotMeta: pl.meta
             });
             scratchAdd += '\n[Function plot] Plotted ' + pl.exprs.join(', ') + '(' + pl.meta + '); SVG plot card generated';
         } else if (toolId === 'write') {
             logPush(ss, {
                 speaker: '__sys',
                 text: ' ' + speaker.label + window.t('orch.auto.1378', ' 生成了一份格式化文本'),
                 round: R,
                 _isTextBlock: true,
                 _textBlockContent: result.replace(/📄TEXT_BLOCK_START📄\n/, '').replace(
                     /\n📄TEXT_BLOCK_END📄/, '')
             });
             scratchAdd += '\n[Write text] Formatted text generated';
         } else {
             const keep = toolId === 'history' ? 3000 : 1500;
             scratchAdd += '\n[Tool result - ' + pItem.tool + '] ' + result.slice(0, keep);
         }
     } else {
         const known2 = resolveToolId(pItem.tool, AGENT_TOOLS.concat(mcpToolDefs()));
         result = known2 && !toolEnabled(known2) ?
             'Tool disabled: ' + pItem.tool + ' (disabled by the user in Settings → AI Tools)' :
             'Tool unavailable: ' + pItem.tool + ' (Available: ' + availableTools.map(t => t.name).join(', ') + ')';
         scratchAdd += '\n[Tool error] ' + result;
     }
     eObj._toolExec.state = toolResultFailed(result) ? 'error' : 'done';
     eObj._toolExec.result = String(result || '').slice(0, 2000);
     toolsExecuted++;
     save();
     renderAll();
     return { toolId: toolId || pItem.tool || 'tool', result, nativeCall: pItem.nativeCall || null };
 };

 const batchItems = [plan].concat(!nativeMode && Array.isArray(plan.extraCalls) ? plan.extraCalls : []);
 const batchResults = [];
 let stopBatch = false, inquiryBatch = false;
 for (let bi = 0; bi < batchItems.length; bi++) {
     if (!S.running) { stopBatch = true; break; }
     const item = batchItems[bi];
     if (toolsExecuted >= TOOL_STEP_MAX && bi > 0) {
         batchResults.push({ toolId: item.tool || 'tool', result: 'Tool not executed: this round tool budget (' + TOOL_STEP_MAX + ') was already used up by earlier calls in this batch.' });
         continue;
     }
     const targetEntry = bi === 0 ? entry : logPush(ss, { speaker: speaker.label, text: '', round: R, _streaming: false, _done: true });
     const r = await execOneTool(item, targetEntry);
     targetEntry._done = true;
     targetEntry._streaming = false;
     batchResults.push(r);
     if (r.toolId === 'inquiry') { inquiryBatch = true; break; }
     if (!S.running) { stopBatch = true; break; }
 }

 const _rem = Math.max(0, TOOL_STEP_MAX - toolsExecuted);
 let _quotaNote = '[Tool budget: ' + _rem + ' of ' + TOOL_STEP_MAX + ' tool calls remaining]';
 if (_rem === 0) _quotaNote += ' You have used all ' + TOOL_STEP_MAX + ' allowed tool calls for this round. You cannot call more tools now — give your final user-facing answer starting with [#reply]= based on what you have (no <tool_call>).';
 else if (_rem <= 3) _quotaNote += ' Budget is nearly used up: prioritize the most important remaining step, or wrap up with [#reply]= soon. If the task cannot finish within the remaining budget, be ready to summarize progress and what is left.';
 else _quotaNote += ' If you still need a tool, output a <tool_call> JSON block (independent lookups may be batched one per line); otherwise give your final answer starting with [#reply]=.';

 if (nativeMode) {
     for (const r of batchResults) {
         if (r.nativeCall) nativeState.messages.push({ role: 'tool', tool_call_id: r.nativeCall.id,
             content: String(r.result || '').slice(0, 60000) + '\n\n' + _quotaNote });
     }
 } else if (batchResults.length) {
     /* 所有工具结果合并进一个 user 消息回传，保持 user/assistant 角色交替与对话模板兼容 */
     const multi = batchResults.length > 1;
     const bodyBlocks = batchResults.map(r => '<tool_response' + (multi ? ' name="' + String(r.toolId || 'tool').replace(/"/g, '') + '"' : '') + '>\n' +
         String(r.result || '').slice(0, 30000) + '\n</tool_response>').join('\n');
     textMessages.push({ role: 'user', content: bodyBlocks + '\n' + _quotaNote });
 }

 /* 工具报错作为 tool_response 回传给模型自行修正重试；只有用户主动停止或向用户提问才结束本轮 */
 if (stopBatch || inquiryBatch) break;
            }   // ===== 工具执行块结束，回到 while 继续本轮 =====

            }   // ===== while（单轮 agentic loop）结束 =====

            /* 本轮多步骤折叠标记：中间步(_a2mid)渲染时隐藏主体并入最终步的汇总折叠卡 */
            const _mySteps = ss.log.filter(x => x.round === R && x.speaker === speaker.label);
            const _toolN = _mySteps.filter(x => x._toolExec).length;
            _mySteps.forEach((x, i) => {
                if (i < _mySteps.length - 1) x._a2mid = true;
                else x._a2toolCount = _toolN;
            });
            ss.scratch = (ss.scratch + '\n' + scratchAdd).slice(-10000);
            ss.currentRound = nextRoundOf(ss);   /* 跨分支最大轮数+1，重问不虚涨 */   /* 整个 loop 完成才计一轮 */
            ss.log.forEach(e => { if (e._streaming) e._streaming = false; });
        }

 /* ================= System 账户单流视图客户端（浏览器只读观察，单写者为内嵌运行器） =================
    一条 EventSource 按严格递增 seq 接收事件；网络波动/刷新后由浏览器原生 EventSource
    携带 Last-Event-ID 自动重连补发漏掉事件；文本增量幂等按 pos 追加并走原生 scheduleStreamRender。 */
 window._bgSessionBusy = window._bgSessionBusy || {};
 function initSystemStreamClient() {
     if (window.BG_RUNNER || window._ccStreamEs) return;
     window._lastStreamSeq = 0;
     const es = new EventSource('/host/stream/events');
     window._ccStreamEs = es;
     es.onmessage = ev => {
         try {
             const env = JSON.parse(ev.data);
             handleSystemStreamEvent(env);
         } catch (e) { /* 忽略单帧解析异常，后续帧仍按序处理 */ }
     };
     /* es.onerror 无需手动处理：原生 EventSource 按服务端 retry:1500 自动重连并带 Last-Event-ID */
 }

 function scheduleStreamStructuralRender() {
     if (window._ssStructTimer) return;
     window._ssStructTimer = setTimeout(() => {
         window._ssStructTimer = null;
         try { renderAll(); } catch (_) { try { renderChatOnly(); } catch (__) {} }
     }, 45);
 }

 function upsertStreamEntry(ss, inc) {
     if (!ss || !inc || !inc.id) return null;
     const log = ss.log || (ss.log = []);
     const local = log.find(x => x && x.id === inc.id);
     if (local) {
         const keepC = local._content, keepTh = local._thinking;
         delete local._streaming; delete local._content; delete local._done;
         Object.assign(local, inc);
         /* entry 基线事件携带创建时 _content（通常空）；非流式或基线快照不覆盖实时正文由 c 事件推进 */
         return local;
     }
     const copy = Object.assign({}, inc);
     if (copy._streaming) copy._content = String(copy._content || '');
     const pIdx = copy.parentId ? log.findIndex(x => x && x.id === copy.parentId) : -1;
     if (pIdx >= 0) log.splice(pIdx + 1, 0, copy); else log.push(copy);
     return copy;
 }

 function upsertStreamSession(sObj) {
     if (!sObj || !sObj.id) return null;
     let prev = S.sessions.find(x => x && x.id === sObj.id);
     if (!prev) {
         prev = Object.assign({}, sObj, { _loaded: true, _backendOnly: false });
         if (Array.isArray(prev.log)) prev.log.forEach(e => { if (e) delete e._deltaLive; });
         S.sessions.push(prev);
         return prev;
     }
     const oldById = new Map();
     (prev.log || []).forEach(e => { if (e && e.id) oldById.set(e.id, e); });
     const mergedLog = [];
     for (const inc of (sObj.log || [])) {
         if (!inc) continue;
         const local = inc.id ? oldById.get(inc.id) : null;
         if (local) {
             delete local._streaming; delete local._content; delete local._done;
             Object.assign(local, inc);
             mergedLog.push(local);
         } else mergedLog.push(inc);
     }
     Object.assign(prev, sObj);
     prev.log = mergedLog;
     prev._loaded = true; prev._backendOnly = false;
     if (prev.currNode && !mergedLog.some(e => e && e.id === prev.currNode)) {
         prev.currNode = mergedLog.length ? mergedLog[mergedLog.length - 1].id : prev.currNode;
     }
     return prev;
 }

 function handleSystemStreamEvent(env) {
     if (!env || typeof env.seq !== 'number') return;
     if (env.seq <= (window._lastStreamSeq || 0)) return; // 严格去重防重连重放
     window._lastStreamSeq = env.seq;
     const type = env.type, d = env.data || {};
     const _evSid = d.sessionId || (d.session && d.session.id) || (d.session && typeof d.session === 'string' ? d.session : '');
     if (_evSid) { window._bgLastStreamAt = window._bgLastStreamAt || {}; window._bgLastStreamAt[_evSid] = Date.now(); }
     if (type === 'live_snapshot') {
         if (Array.isArray(d.states)) {
             for (const st of d.states) {
                 if (!st || !st.sessionId) continue;
                 window._bgSessionBusy[st.sessionId] = !!st.running;
                 window._bgTasks = window._bgTasks || {};
                 window._bgTasks[st.sessionId] = { running: !!st.running, status: st.status, error: st.error || '' };
             }
         }
         if (Array.isArray(d.sessions)) d.sessions.forEach(upsertStreamSession);
         if (typeof _savedSessionRevisions !== 'undefined' && typeof _sessionRevisions !== 'undefined') {
             Object.keys(window._bgSessionBusy).forEach(id => { if (window._bgSessionBusy[id]) _savedSessionRevisions.set(id, _sessionRevisions.get(id) || 0); });
         }
         try { renderAll(); } catch (_) {}
         return;
     }
     const sid = d.sessionId || (typeof d.session === 'string' ? d.session : (d.session && d.session.id)) || '';
     const ss = sid ? S.sessions.find(x => x && x.id === sid) : null;
     if (type === 'task_start') {
         const s = upsertStreamSession(d.session);
         const key = (s && s.id) || (d.session && d.session.id) || sid;
         window._bgSessionBusy[key] = true;
         window._bgTasks = window._bgTasks || {};
         window._bgTasks[key] = { running: true, status: 'running' };
         try { renderAll(); } catch (_) {}
         return;
     }
     if (!ss) return; // 尚未在本地会话列表（可等下一个 live_snapshot）
     const log = ss.log || (ss.log = []);
     const findE = id => log.find(x => x && x.id === id);

     if (type === 'entry') {
         const e = upsertStreamEntry(ss, d.entry);
         if (e && !log.some(x => x.id === ss.currNode)) ss.currNode = e.id;
         if (ss.currNode !== e.id && e._streaming) ss.currNode = e.id;
         scheduleStreamStructuralRender();
     } else if (type === 'c' || type === 'r') {
         const e = findE(d.id);
         if (!e) return;
         if (type === 'c') {
             const cur = e._content || '';
             const pos = typeof d.pos === 'number' ? d.pos : (cur.length + String(d.t || '').length);
             const startOffset = pos - String(d.t || '').length;
             if (pos > cur.length) e._content = cur + String(d.t || '').slice(Math.max(0, cur.length - startOffset));
             e.text = e._content;
         } else {
             const cur = e._thinking || '';
             const pos = typeof d.pos === 'number' ? d.pos : (cur.length + String(d.t || '').length);
             const startOffset = pos - String(d.t || '').length;
             if (pos > cur.length) e._thinking = cur + String(d.t || '').slice(Math.max(0, cur.length - startOffset));
         }
         e._streaming = true; e._done = false;
         ss.currNode = e.id;
         if (S.cur === ss.id) scheduleStreamRender(e); // 原生逐 token 流式渲染
     } else if (type === 'entry_end') {
         const e = findE(d.id);
         if (!e) return;
         delete e._streaming; delete e._content; delete e._done;
         Object.assign(e, d.entry || {});
         e._streaming = false; e._done = true;
         scheduleStreamStructuralRender();
     } else if (type === 'tool') {
         const e = findE(d.id);
         if (!e) return;
         e._toolExec = d.tool;
         scheduleStreamStructuralRender();
     } else if (type === 'state') {
         upsertStreamSession(d.session);
         scheduleStreamStructuralRender();
     } else if (type === 'round_done') {
         const key = (d.session && d.session.id) || d.sessionId || sid;
         window._bgSessionBusy[key] = false;
         upsertStreamSession(d.session);
         window._bgTasks = window._bgTasks || {};
         window._bgTasks[key] = { running: false, status: d.status || 'done', error: d.error || '' };
         if (typeof _savedSessionRevisions !== 'undefined' && typeof _sessionRevisions !== 'undefined') {
             _savedSessionRevisions.set(key, _sessionRevisions.get(key) || 0);
         }
         if (S.cur === key || S.cur === sid) renderAll(); else { renderSessions(); renderBtns(); }
     }
 }

 async function startSystemTaskForSession(ss, force) {
     if (!ss) return;
     window._bgSessionBusy = window._bgSessionBusy || {};
     if (window._bgSessionBusy[ss.id] && S.running) return;
     if (window._bgSessionBusy[ss.id]) {
         /* 若标记为运行中但超过 15s 未收到该会话任何流事件且不在 runner 启动窗口，先向后端确认状态，防止过期 busy 锁死下一轮 */
         const lastAt = (window._bgLastStreamAt && window._bgLastStreamAt[ss.id]) || 0;
         if (Date.now() - lastAt > 15000) {
             try {
                 const rr = await fetch('/host/bg-agent/status', { cache: 'no-store' });
                 const dd = await rr.json();
                 const hasActive = dd && Array.isArray(dd.tasks) && dd.tasks.some(tk => tk.sessionId === ss.id && tk.running);
                 if (!hasActive) window._bgSessionBusy[ss.id] = false;
             } catch (_) {}
             if (window._bgSessionBusy[ss.id] && Date.now() - lastAt > 60000) window._bgSessionBusy[ss.id] = false;
             if (window._bgSessionBusy[ss.id]) return;
         } else return;
     }
     /* 先正常落盘用户刚发的消息，再把会话基线交给 System 运行器单写 */
     try { await flushSave(); } catch (_) {}
     let r, d = {};
     try {
         r = await fetch('/host/bg-agent/start', {
             method: 'POST', headers: { 'Content-Type': 'application/json' },
             body: JSON.stringify({
                 session: cleanSessionForSync(ss),
                 providers: S.providers, settings: S.settings, account: S.account, agentTools: S.agentTools || {},
                 force: !!force
             })
         });
         d = await r.json().catch(() => ({}));
     } catch (fe) {
         window._bgSessionBusy[ss.id] = false;
         sysMsg(ss, '启动任务网络请求失败：' + ((fe && fe.message) || fe));
         renderAll();
         return;
     }
     if (!r.ok || !d.success) {
         sysMsg(ss, window.t('bgTask.startFailed', '任务启动失败：') + (d.error || ('HTTP ' + r.status)));
         try { renderAll(); } catch (_) {}
         return;
     }
     /* 幂等命中已完成任务时不误标运行中，直接刷新为磁盘/流终态；运行中任务乐观标记运行中并保护落盘 */
     window._bgSessionBusy[ss.id] = d.running !== false;
     try { renderBtns(); renderHeader(); if (d.running === false) renderAll(); } catch (_) {}
 }

        async function runRound(force) {
            /* Agent / Agent-2 交由 System 账户内嵌浏览器权威执行（刷新/断网不中断），浏览器经单条 SSE 有序流实时观察 */
            const _cur0 = SESS();
            if (!window.BG_RUNNER && _cur0 && (_cur0.mode === 'agent' || _cur0.mode === 'agent2')) {
                await startSystemTaskForSession(_cur0, force);
                return;
            }
            if (S.running) return;
            const ss = SESS();
            S.running = true;
            /* AI 输出期间底部跟随：800ms 轮询，覆盖工具执行等无渲染空窗；
               尊重用户手动上翻（chatStick===false 时不抢滚动） */
            const _stickTimer = setInterval(() => {
                if (!S.running) return;
                const el = $('chat');
                if (el && chatStick !== false) el.scrollTop = el.scrollHeight;
            }, 800);
            try {
                if (ss.mode === 'agent') await runAgentRound(ss);
                else if (ss.mode === 'agent2') await runAgent2Round(ss);
                else await runGroupRound(ss);
            } finally {
                clearInterval(_stickTimer);
                S.running = false;
                S.pending = [];
                save();
                renderAll();
                if (S.settings.autoSummary || S.settings.trimMode || S.settings.tokenMode) await maybeAutoSummarize(false);
            }
            /* 📋 任务清单驱动自动推进（仅 Agent 模式）: 清单仍有未了结项（未勾选也未打叉）时，
               AI 回复完成后自动再进行一轮，直到全部 ✅/❌、手动停止或触发护栏（无 [END] 机制，清单是唯一驱动） */
            if (ss.mode === 'agent' && !ss.agentFinished && ss.taskMode !== 'off' && S.autoLeft === 0) {
                const hasPending = () => (ss.taskList || []).some(t => !t.done && !t.crossed);
                if (hasPending()) {
                    S.autoLeft = -1;
                    renderBtns();
                    let guard = 0;
                    const GUARD_MAX = 60;
                    while (S.autoLeft === -1 && !ss.agentFinished && hasPending() && guard < GUARD_MAX) {
                        await sleep(700);
                        if (S.autoLeft !== -1) break;   // 用户点了「停止」
                        S.running = true;
                        try {
                            await runAgentRound(ss);
                        } finally {
                            S.running = false;
                            S.pending = [];
                            save();
                            renderAll();
                            if (S.settings.autoSummary || S.settings.trimMode || S.settings.tokenMode) await maybeAutoSummarize(false);
                        }
                        guard++;
                    }
                    if (!ss.agentFinished && hasPending() && S.autoLeft === -1) {
                        sysMsg(ss, window.t('orch.auto.1487', ' 任务清单自动推进已连续运行 ') + GUARD_MAX +
                            window.t('orch.auto.1488', ' 轮仍未全部了结，已自动暂停防止空转。请检查任务清单（可手动勾选 ，或对确认无法完成的项打叉 ），再点「▶ 进行一轮」继续'));
                    }
                    if (!hasPending() && !ss.agentFinished) {
                        ss.agentFinished = true;
                        sysMsg(ss, window.t('orch.auto.1492', ' 任务清单已全部勾选/打叉，自动推进结束'));
                    }
                    S.autoLeft = 0;
                    save();
                    renderAll();
                }
            }
        }
