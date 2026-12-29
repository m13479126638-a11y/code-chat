# ============================================================
# 网页控制台
# ============================================================
CONSOLE_HTML = r'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>CodeChat 控制台</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family:"PingFang SC","Microsoft YaHei",sans-serif; background:#f2f2f7; color:#1c1c1e; padding:18px; }
  .wrap { max-width:1080px; margin:0 auto; }
  h1 { font-size:20px; margin-bottom:4px; }
  .sub { color:#8e8e93; font-size:12px; margin-bottom:14px; line-height:1.5; }
  .card { background:#fff; border-radius:14px; padding:14px 16px; margin-bottom:14px; box-shadow:0 1px 3px rgba(0,0,0,.06); }
  .card h2 { font-size:15px; margin-bottom:10px; }
  .row { display:flex; gap:10px; flex-wrap:wrap; align-items:center; }
  label { font-size:12px; color:#8e8e93; display:block; margin-bottom:8px; flex:1; min-width:200px; }
  input[type=text], input[type=password], input[type=number], textarea {
    width:100%; margin-top:4px; padding:8px 10px; border:1px solid #e5e5ea; border-radius:8px; font-size:13px; font-family:inherit; }
  textarea { resize:vertical; font-family:Consolas,Menlo,monospace; }
  button { background:#0a84ff; color:#fff; border:none; border-radius:8px; padding:8px 14px; font-size:13px; cursor:pointer; }
  button.gray { background:#e5e5ea; color:#1c1c1e; }
  button:hover { opacity:.88; }
  #alertbar { display:none; background:#ff453a; color:#fff; border-radius:10px; padding:10px 14px; font-size:13px; margin-bottom:14px; }
  #logbox { background:#1c1c1e; color:#e5e5ea; border-radius:10px; padding:10px 12px; height:340px; overflow-y:auto;
            font-family:Consolas,Menlo,monospace; font-size:12px; line-height:1.6; white-space:pre-wrap; word-break:break-all; }
  .lv-INFO { color:#c7c7cc; } .lv-OK { color:#30d158; } .lv-CMD { color:#64d2ff; }
  .lv-WARN { color:#ff453a; font-weight:600; } .lv-ERROR { color:#ff453a; font-weight:700; text-decoration:underline; }
  #cmdout { background:#f2f2f7; border-radius:8px; padding:8px 10px; font-family:Consolas,Menlo,monospace;
            font-size:12px; white-space:pre-wrap; word-break:break-all; max-height:260px; overflow:auto; margin-top:8px; display:none; }
  .ok { color:#30d158; } .bad { color:#ff453a; }
  .grid2 { display:grid; grid-template-columns:1fr 1fr; gap:10px 16px; }
  @media (max-width:760px){ .grid2{ grid-template-columns:1fr; } }
  .sw { display:flex; align-items:center; gap:6px; font-size:13px; }
</style>
</head>
<body>
<div class="wrap">
 <h1>CodeChat 控制台</h1>
 <div class="sub">CodeChat Core Service —— 本页面由CodeChat自动映射, 用于监控与控制该程序</div>

 <div id="alertbar"></div>

 <div class="card">
 <h2>安全档位配置</h2>
 <label>允许的工作目录
 <textarea id="cfgDirs" rows="2"></textarea>
 </label>

 <div class="row" style="border-top:1px solid #e5e5ea;padding-top:10px;margin-top:4px">
 <label style="min-width:260px;flex:0">终端安全档位
 <select id="cfgTier" onchange="tierHint()">
 <option value="T0">T0 沙箱（放开操作，仅拦危险删除/自毁）</option>
 <option value="T1">T1 本地Agent工作档（推荐）</option>
 <option value="T2">T2 标准（+重命名/直连网络拦截）</option>
 <option value="T3">T3 严格（收紧写范围）</option>
 <option value="T4">T4 极严（只读白名单）</option>
 <option value="T5">T5 全面（T4+AI审查强制）</option>
 </select>
 </label>
 <span class="sw" id="swReviewWrap" style="display:none">
 <input type="checkbox" id="cfgReview" checked onchange="reviewWarn()"> AI 危险指令审查
 </span>
 <span class="sw" id="swNoBlockWrap" style="display:none">
 <input type="checkbox" id="cfgNoBlock" onchange="noBlockWarn()"> 完全解放模式
 </span>
 <span id="tierHint" style="font-size:12px"></span>
 </div>
 <div class="row" style="margin-top:8px">
 <button onclick="saveConfig()">保存配置</button>
 <span id="cfgMsg" style="font-size:12px"></span>
 </div>
 </div>

 <div class="card">
 <h2>CMD 调试</h2>
 <div class="row">
 <label style="flex:3">命令<input id="cmdIn" type="text" placeholder="dir"></label>
 <label style="flex:1">工作目录<input id="cwdIn" type="text" placeholder="."></label>
 <button onclick="runCmd()">执行</button>
 </div>
 <div id="cmdout"></div>
 </div>

 <div class="card">
 <h2>实时日志</h2>
 <div class="row" style="margin-bottom:8px">
 <button class="gray" onclick="loadLogs()">重新加载</button>
 <button class="gray" onclick="clearLogView()">清空显示</button>
 <button class="gray" onclick="downloadLog()">下载日志文件</button>
 <button class="gray" onclick="truncateLog()">清空日志文件</button>
 </div>
 <div id="logbox"></div>
 </div>
</div>

<script>
const $ = id => document.getElementById(id);

function authHeaders(){ return { 'Content-Type': 'application/json' }; }

/* ---------- 配置 ---------- */
async function loadConfig(){
  const r = await fetch('/api/config', { headers: authHeaders() });
  if (!r.ok) return;
  const c = await r.json();
  $('cfgDirs').value = (c.allowed_dirs||[]).join('\n');
  $('cfgTier').value = (c.security_tier || 'T1').toUpperCase();
  /* 检测错位兜底: 若赋值后选中值仍不在选项表(旧缓存/脏数据), 强制归 T1 */
  if (!Array.from($('cfgTier').options).some(o => o.value === $('cfgTier').value)) {
    $('cfgTier').value = 'T1';
  }
  $('cfgReview').checked = c.ai_review_enabled !== false;
  $('cfgNoBlock').checked = c.no_block_mode === true;
  tierHint();
}
const TIER_HINTS = {
  T0:'沙箱模式：放开 AI 操作；关闭AI审查后仅拦危险删除与自毁命令，其余全部放行+日志告警；开AI审查则极端命令送审',
  T1:'本地Agent工作档(推荐日常使用)：Agent 完全自由——程序执行/改名移动/python联网均放行(仅告警)；拦截危险删除、格式化、保护区写入、Temp程序、混淆脚本、持久化、凭据窃取、CodeChat自毁',
  T2:'标准档：T1 基础上 + 重命名/移动、python直连网络 也拦截（更保守）',
  T3:'严格档：T2 基础上收紧写范围（写仅限工作区与allowed_dirs）',
  T4:'极严档：只读白名单(ls/cat/dir/echo/Get-ChildItem 等)，其余一律拒绝',
  T5:'全面档：T4 + AI 危险指令审查强制开启(全部非clean命令送审，宁可错杀)'
};
function tierHint(){
  const t = $('cfgTier').value;
  $('tierHint').textContent = TIER_HINTS[t] || '';
  $('swReviewWrap').style.display = (t === 'T0') ? '' : 'none';
  /* 完全解放模式选项：仅 T0 且 AI 审查关闭时出现；开启审查或换档即隐藏并复位 */
  const showNoBlock = (t === 'T0' && !$('cfgReview').checked);
  $('swNoBlockWrap').style.display = showNoBlock ? '' : 'none';
  if (!showNoBlock) $('cfgNoBlock').checked = false;
  if (t === 'T5') $('cfgReview').checked = true;
}
function noBlockWarn(){
  if (!$('cfgNoBlock').checked) return;
  if (!confirm('完全解放模式：\n· security_gate/tier_decision 全部跳过（连核爆保险丝也不再拦截）\n· 本地路径不做范围限制\n· 任何指令直接执行；执行与返回全量记录（exec_history + 日志 WARN）\n\n仅建议在隔离/测试环境使用。确定开启？')) {
    $('cfgNoBlock').checked = false;
  }
}
function reviewWarn(){
  if ($('cfgReview').checked) return;
  if (!confirm('关闭后将完全失去 AI 审查网：\n危险删除、危险路径程序执行、可疑脚本不再经过任何智能判定（仅保留核爆保险丝与日志告警）。\n\n确定关闭？')) {
    $('cfgReview').checked = true;
  }
  tierHint();
}
async function saveConfig(){
  const body = {
    /* security_enabled 总开关已移除: 由 SecurityGate 档位体系统一管理 */
    allowed_dirs: $('cfgDirs').value.split('\n').map(s=>s.trim()).filter(Boolean),
    security_tier: $('cfgTier').value,
    ai_review_enabled: $('cfgReview').checked,
    no_block_mode: $('cfgNoBlock').checked
  };
  const r = await fetch('/api/config', { method:'POST', headers:authHeaders(), body: JSON.stringify(body) });
  const d = await r.json().catch(()=>({}));
  $('cfgMsg').textContent = r.ok ? '✅ 已保存并即时生效' : ('❌ ' + (d.error || r.status));
  $('cfgMsg').className = r.ok ? 'ok' : 'bad';
}

/* ---------- CMD 调试 ---------- */
async function runCmd(){
  const out = $('cmdout');
  out.style.display = 'block';
  out.textContent = '执行中…';
  try {
    const r = await fetch('/api/tool/cmd', { method:'POST', headers:authHeaders(),
      body: JSON.stringify({ command: $('cmdIn').value, cwd: $('cwdIn').value || '.' }) });
    const d = await r.json();
    if (d.success) {
      const o = d.output;
      out.textContent = '[退出码 ' + o.exit_code + ' · ' + o.duration_ms + 'ms · cwd=' + o.cwd + ']\n' +
        (o.stdout || '') + (o.stderr ? '\n[stderr]\n' + o.stderr : '') + (o.truncated ? '\n…(输出已截断)' : '');
    } else {
      out.textContent = '❌ ' + (d.error || '未知错误');
    }
  } catch(e){ out.textContent = '❌ 请求失败: ' + e.message; }
}

/* ---------- 日志: SSE 实时推送 + 警报 ---------- */
function logLine(text, level){
  const box = $('logbox');
  const div = document.createElement('div');
  div.className = 'lv-' + (level || 'INFO');
  div.textContent = text;
  box.appendChild(div);
  box.scrollTop = box.scrollHeight;
  while (box.childNodes.length > 800) box.removeChild(box.firstChild);
}
async function loadLogs(){
  const r = await fetch('/api/logs?limit=200');
  if (!r.ok) { logLine('(log read failed: HTTP ' + r.status + ')', 'ERROR'); return; }
  const d = await r.json();
  $('logbox').innerHTML = '';
  (d.lines || []).forEach(ln => {
    const m = ln.match(/\[(INFO|OK|CMD|WARN|ERROR)\s?\]/);
    logLine(ln, m ? m[1] : 'INFO');
  });
}
function clearLogView(){ $('logbox').innerHTML=''; }
function downloadLog(){ location.href = '/api/logs/file'; }
async function truncateLog(){
  if (!confirm('确定清空服务端日志文件 core_log.txt ?')) return;
  await fetch('/api/logs/clear', { method:'POST', headers:authHeaders() });
  clearLogView(); loadLogs();
}

let alertTimer = null;
function showAlert(entry){
  const bar = $('alertbar');
  bar.style.display = 'block';
  bar.textContent = '⚠️ 异常操作警报 [' + entry.time + '] ' + entry.msg;
  document.title = '⚠️ 异常警报 - CodeChat控制台';
  clearTimeout(alertTimer);
  alertTimer = setTimeout(()=>{ bar.style.display='none'; document.title='CodeChat控制台'; }, 12000);
  try { // 提示音
    const ctx = new (window.AudioContext||window.webkitAudioContext)();
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.connect(g); g.connect(ctx.destination);
    o.frequency.value = 880; g.gain.value = 0.06;
    o.start(); setTimeout(()=>{o.stop();ctx.close();}, 180);
  } catch(e){}
}

let es = null;
function connectSSE(){
  if (es) es.close();
  es = new EventSource('/api/events');
  es.onmessage = ev => {
    try { const d = JSON.parse(ev.data); if (d.line) logLine(d.line, d.level); } catch(e){}
  };
  es.addEventListener('alert', ev => {
    try { const d = JSON.parse(ev.data); showAlert(d); } catch(e){}
  });
  es.onerror = () => { /* 自动重连由浏览器负责 */ };
}

function loadAll(){ loadConfig(); loadLogs(); }
loadAll();
connectSSE();
</script>
</body>
</html>'''

# 控制台英文语言包：服务 /?lang=en 时按表替换（键必须与 CONSOLE_HTML 源串完全一致）
CONSOLE_EN_PAIRS = [
    ('完全解放模式：\n· security_gate/tier_decision 全部跳过（连核爆保险丝也不再拦截）\n· 本地路径不做范围限制\n· 任何指令直接执行；执行与返回全量记录（exec_history + 日志 WARN）\n\n仅建议在隔离/测试环境使用。确定开启？',
 'Full-unlock mode:\n'
 '· security_gate/tier_decision all skipped (even the dead-man switch no longer intercepts)\n'
 '· no local path scope limits\n'
 '· any command executes directly; execution and output fully logged (exec_history + WARN logs)\n'
 '\n'
 'Only use in isolated/test environments. Enable?'),
    ('本地Agent工作档(推荐日常使用)：Agent 完全自由——程序执行/改名移动/python联网均放行(仅告警)；拦截危险删除、格式化、保护区写入、Temp程序、混淆脚本、持久化、凭据窃取、CodeChat自毁',
 'Local Agent work tier (recommended for daily use): Agent is fully free — program execution / rename-move / python networking allowed (warning only); blocks dangerous deletion, formatting, protected-zone writes, Temp programs, obfuscated '
 'scripts, persistence, credential theft, core-service self-destruct'),
    ('关闭后将完全失去 AI 审查网：\n危险删除、危险路径程序执行、可疑脚本不再经过任何智能判定（仅保留核爆保险丝与日志告警）。\n\n确定关闭？',
 'You will completely lose the AI review net:\ndangerous deletion, dangerous path program execution and suspicious scripts no longer go through intelligent judgment (only the dead-man switch and log warnings remain).\n\nConfirm disabling?'),
    ('沙箱模式：放开 AI 操作；关闭AI审查后仅拦危险删除与自毁命令，其余全部放行+日志告警；开AI审查则极端命令送审',
 'Sandbox mode: AI operations unrestricted; with AI review off only dangerous deletion and self-destruct commands are blocked, everything else allowed + log warnings; with AI review on, extreme commands are reviewed'),
    ('CodeChat Core Service —— 本页面由CodeChat自动映射, 用于监控与控制该程序', 'CodeChat —— this page is auto-mapped by CodeChat for monitoring and controlling the program'),
    ('极严档：只读白名单(ls/cat/dir/echo/Get-ChildItem 等)，其余一律拒绝', 'Very strict tier: read-only whitelist (ls/cat/dir/echo/Get-ChildItem etc.), everything else denied'),
    ('全面档：T4 + AI 危险指令审查强制开启(全部非clean命令送审，宁可错杀)', 'Full tier: T4 + mandatory AI dangerous-command review (all non-clean commands reviewed, erring on safe side)'),
    ('标准档：T1 基础上 + 重命名/移动、python直连网络 也拦截（更保守）', 'Standard tier: on top of T1, also blocks rename/move and direct python networking (more conservative)'),
    ('严格档：T2 基础上收紧写范围（写仅限工作区与allowed_dirs）', 'Strict tier: tightens write scope on top of T2 (writes only in workspace and allowed_dirs)'),
    ('确定清空服务端日志文件 core_log.txt ?', 'Truncate server log file core_log.txt?'),
    ('⚠️ 异常警报 - CodeChat控制台', '⚠️ Alert - CodeChat Console'),
    ('T0 沙箱（放开操作，仅拦危险删除/自毁）', 'T0 Sandbox (open operations; only dangerous deletion/self-destruct blocked)'),
    ('T2 标准（+重命名/直连网络拦截）', 'T2 Standard (+ rename / direct network block)'),
    ('T1 本地Agent工作档（推荐）', 'T1 Local Agent tier (recommended)'),
    ('T5 全面（T4+AI审查强制）', 'T5 Full (T4 + mandatory AI review)'),
    ('CodeChat 控制台', 'CodeChat Console'),
    ('T3 严格（收紧写范围）', 'T3 Strict (tightened write scope)'),
    ('T4 极严（只读白名单）', 'T4 Very strict (read-only whitelist)'),
    ('CodeChat控制台', 'CodeChat Console'),
    ('⚠️ 异常操作警报 [', '⚠️ Operation alert ['),
    ('AI 危险指令审查', 'AI dangerous-command review'),
    ('已保存并即时生效', 'Saved and effective immediately'),
    ('…(输出已截断)', '…(output truncated)'),
    ('允许的工作目录', 'Allowed working directories'),
    ('安全档位配置', 'Security Tier Configuration'),
    ('终端安全档位', 'Security Tier'),
    ('完全解放模式', 'Full-unlock mode'),
    ('CMD 调试', 'CMD Debug'),
    ('下载日志文件', 'Download log file'),
    ('清空日志文件', 'Truncate log file'),
    ('请求失败: ', 'Request failed: '),
    ('[退出码 ', '[Exit code '),
    ('保存配置', 'Save configuration'),
    ('工作目录', 'Working directory'),
    ('实时日志', 'Real-time logs'),
    ('重新加载', 'Reload'),
    ('清空显示', 'Clear view'),
    ('执行中…', 'Running…'),
    ('未知错误', 'Unknown error'),
    ('保存', 'Save'),
    ('命令', 'Command'),
    ('执行', 'Run'),
]

CONSOLE_I18N_RUNTIME = r"""
(function () {
  if (window.__ccI18nReady) return;
  window.__ccI18nReady = true;
  var PAIRS = __PAIRS__;
  var curLang = __INIT_LANG__;
  var origText = new WeakMap(), lastText = new WeakMap();
  var origAttr = new WeakMap(), lastAttr = new WeakMap();
  var origTitle = document.title, lastTitle = origTitle;

  function tr(s) {
    var out = s;
    for (var i = 0; i < PAIRS.length; i++) {
      var z = PAIRS[i][0], e = PAIRS[i][1];
      if (out.indexOf(z) !== -1) out = out.split(z).join(e);
    }
    return out;
  }
  function renderText(s) { return curLang === 'en' ? tr(s) : s; }

  var _alert = window.alert ? window.alert.bind(window) : function () {};
  var _confirm = window.confirm ? window.confirm.bind(window) : function () { return false; };
  window.alert = function (m) { return _alert(renderText(String(m))); };
  window.confirm = function (m) { return _confirm(renderText(String(m))); };

  function skipTag(el) {
    if (!el) return false;
    var t = el.tagName;
    return t === 'SCRIPT' || t === 'STYLE' || t === 'NOSCRIPT';
  }

  function processText(node) {
    var orig;
    if (!origText.has(node) || node.nodeValue !== lastText.get(node)) {
      orig = node.nodeValue;               // 首次或外部刚改写过：记录最新原文
      origText.set(node, orig);
    } else {
      orig = origText.get(node);
    }
    var next = renderText(orig);
    if (node.nodeValue !== next) { node.nodeValue = next; lastText.set(node, next); }
    else lastText.set(node, next);
  }

  function processEl(node) {
    var store = origAttr.get(node), lstore = lastAttr.get(node);
    if (!store) { store = {}; origAttr.set(node, store); lstore = {}; lastAttr.set(node, lstore); }
    var attrs = ['placeholder', 'title'];
    for (var a = 0; a < 2; a++) {
      var at = attrs[a];
      if (node.hasAttribute(at)) {
        var cur = node.getAttribute(at);
        if (!(at in store) || cur !== lstore[at]) store[at] = cur;
        var nv = renderText(store[at]);
        if (cur !== nv) { node.setAttribute(at, nv); lstore[at] = nv; }
        else lstore[at] = cur;
      }
    }
  }

  function walkAll() {
    document.documentElement.lang = curLang === 'en' ? 'en' : 'zh-CN';
    if (document.title !== lastTitle) origTitle = document.title;
    var ntitle = renderText(origTitle);
    if (document.title !== ntitle) { document.title = ntitle; lastTitle = ntitle; }

    var nodes = [];
    var walker = document.createTreeWalker(document.documentElement, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (n.nodeType === 1) return skipTag(n) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        return skipTag(n.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
      }
    });
    while (walker.nextNode()) nodes.push(walker.currentNode);
    for (var i = 0; i < nodes.length; i++) {
      if (nodes[i].nodeType === 3) processText(nodes[i]);
      else processEl(nodes[i]);
    }
  }

  function setLang(l) {
    curLang = (l === 'en') ? 'en' : 'zh';
    walkAll();
  }

  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'cc-console-lang') setLang(e.data.lang);
  });

  var scheduled = false;
  function scheduleWalk() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(function () { scheduled = false; walkAll(); }, 25);
  }

  window.__ccSetLang = setLang;
  function boot() {
    walkAll();
    if (window.MutationObserver) {
      new MutationObserver(scheduleWalk).observe(document.documentElement, {
        childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['placeholder', 'title']
      });
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
"""

def _console_i18n_script(lang):
    pairs_json = json.dumps(CONSOLE_EN_PAIRS, ensure_ascii=False).replace("</", "<\\/")
    lang_json = json.dumps("en" if lang == "en" else "zh")
    return "<script>" + CONSOLE_I18N_RUNTIME.replace("__PAIRS__", pairs_json).replace("__INIT_LANG__", lang_json) + "</script>"


# ============================================================
# HTTP 服务
# ============================================================
START_TIME = time.time()
ACTIVE_PORT = CONFIG.get('port', 8765)


def parse_query(path):
    from urllib.parse import urlparse, parse_qs
    u = urlparse(path)
    return u.path, parse_qs(u.query)


class CoreHTTPServer(_QuietThreadingHTTPServer):
    def handle_error(self, request, client_address):
        # 浏览器关闭页面、取消 SSE、代理取消或 Windows 10053/10054 断连均不打印堆栈。
        exc = sys.exc_info()[1]
        if _is_disconnect_error(exc):
            return
        super().handle_error(request, client_address)


class CoreHandler(BaseHTTPRequestHandler):
    server_version = 'CodeChatCore/' + VERSION
    protocol_version = 'HTTP/1.1'

    def handle(self):
        try:
            super().handle()
        except Exception as _exc:
            if _is_disconnect_error(_exc):
                self.close_connection = True
                return
            raise

    # 关闭默认请求日志(走自己的日志系统, 且静态请求不记录)
    def log_message(self, *a):
        pass

    def send_error(self, code, message=None, explain=None):
        """托管模式不返回 BaseHTTPRequestHandler 的 HTML 错误页或方法信息。"""
        if HOST_MANAGED:
            self.send_empty(404)
            return
        super().send_error(code, message, explain)

    def send_empty(self, status=404):
        """托管模式下对直访者统一返回无内容 404，不暴露页面或 API 是否存在。"""
        self.send_response(status)
        self.send_header('Content-Length', '0')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()

    def managed_gate(self, query=None):
        """内部通讯门禁：核对 EXE 内嵌的固定通讯凭证（不再使用随机轮换令牌）。"""
        if not HOST_MANAGED:
            return True
        supplied = str(self.headers.get('X-CodeChat-Credential') or '')
        if supplied and HOST_CREDENTIAL and secrets.compare_digest(supplied, HOST_CREDENTIAL):
            return True
        self.send_empty(404)
        return False

    # ---------- 通用响应 ----------
    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Expose-Headers', 'Content-Disposition')

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self._cors()
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_html(self, html, status=200):
        body = html.encode('utf-8')
        self.send_response(status)
        self._cors()
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _send_export_download(self, stored):
        """流式发送 temp/download 中的导出 txt（HTTP 附件下载，支持 Range 断点续传）。
        文件保留至 24 小时自动清扫，支持用户重复下载、刷新或失败重试（不再首次下载即删导致二次 404）。"""
        from urllib.parse import quote
        path = codechat_download_path(stored)
        if not path:
            return self.send_empty(404)
        try:
            size = os.path.getsize(path)
        except OSError:
            return self.send_empty(404)

        # Range 解析（bytes=start-end / bytes=-tail）
        rng = self.headers.get('Range')
        start, end, status = 0, max(size - 1, 0), 200
        if rng:
            m = re.match(r'^bytes=(\d*)-(\d*)$', rng.strip())
            if m and (m.group(1) or m.group(2)):
                if m.group(1):
                    start = int(m.group(1))
                    end = int(m.group(2)) if m.group(2) else size - 1
                    if end >= size:
                        end = size - 1
                else:
                    tail = int(m.group(2))
                    start = max(0, size - tail)
                    end = size - 1
                if start > end or start >= size:
                    self.send_response(416)
                    self._cors()
                    self.send_header('Content-Range', 'bytes */%d' % size)
                    self.send_header('Content-Length', '0')
                    self.end_headers()
                    return
                status = 206
        length = end - start + 1 if size else 0

        ascii_name = re.sub(r'[^A-Za-z0-9._-]', '', stored) or 'export.txt'
        self.send_response(status)
        self._cors()
        self.send_header('Content-Type', 'text/plain; charset=utf-8')
        self.send_header('Content-Length', str(length))
        self.send_header('Content-Disposition',
                         'attachment; filename="%s"; filename*=UTF-8\'\'%s' %
                         (ascii_name, quote(stored, safe='')))
        self.send_header('Accept-Ranges', 'bytes')
        if status == 206:
            self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, size))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()

        if self.command == 'HEAD':
            return
        sent = 0
        complete = False
        try:
            with open(path, 'rb') as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(1024 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    sent += len(chunk)
                    remaining -= len(chunk)
            # 仅完整下载（非 Range）送达后才清理；Range 分段可能续传，保留文件
            complete = sent == length and status == 200
        except (BrokenPipeError, ConnectionResetError):
            log('INFO', 'codechat 导出下载中断: %s (%d/%d bytes)' % (stored, sent, length))
        except Exception as e:
            log('WARN', 'codechat 导出下载出错: %s: %s' % (stored, e))
        if complete:
            log('INFO', 'codechat 导出文件已送达: %s (%d bytes)' % (stored, sent))

    def read_body(self):
        try:
            n = int(self.headers.get('Content-Length') or 0)
        except (TypeError, ValueError):
            return {'__bad_json__': True}
        if n <= 0:
            return {}
        # codechat 会话存储体积较大, 走单独的上限；上传按 20MB 原始文件的 base64 体积放行。
        if (self.path or '').startswith('/api/codechat/'):
            limit = AGENT_DATA_MAX_BYTES
        elif (self.path or '').startswith('/api/uploads/'):
            limit = ((UPLOAD_MAX_BYTES + 2) // 3) * 4 + 1024 * 1024
        else:
            limit = 5 * 1024 * 1024
        if n > limit:
            return {'__too_big__': True}
        raw = self.rfile.read(n)
        try:
            return json.loads(raw.decode('utf-8'))
        except Exception:
            return {'__bad_json__': True}

    def do_OPTIONS(self):
        _, query = parse_query(self.path)
        if not self.managed_gate(query):
            return
        if not _bind_request_scope(self):
            return self.send_empty(404)
        self.send_response(204)
        self._cors()
        self.send_header('Content-Length', '0')
        self.end_headers()

    def _unsupported_method(self):
        """直访统一空 404；壳端代理的无效方法只返回无正文 405。"""
        _, query = parse_query(self.path)
        if not self.managed_gate(query):
            return
        if not _bind_request_scope(self):
            return self.send_empty(404)
        self.send_empty(405)

    def do_HEAD(self):
        """HEAD 仅服务于导出下载（浏览器/代理预检）；其余维持 405。"""
        path, query = parse_query(self.path)
        if path == '/api/codechat/download' and self.managed_gate(query) and _bind_request_scope(self):
            return self._send_export_download(query.get('file', [''])[0])
        return self._unsupported_method()

    do_PUT = _unsupported_method
    do_PATCH = _unsupported_method
    do_DELETE = _unsupported_method

    # ---------- GET ----------
    def do_GET(self):
        path, query = parse_query(self.path)
        if not self.managed_gate(query):
            return
        # 宿主启动时的健康检查只持有 Token＋实例凭证，没有浏览器 UID。
        # 其他 GET 仍必须经壳端登录代理并注入可信 UID。
        if path != '/api/health' and not _bind_request_scope(self):
            return self.send_empty(404)

        # ---- KaTeX 静态资产（本地公式渲染，无需外网）----
        if path.startswith('/static/'):
            name = path[len('/static/'):]
            data = static_asset(name)
            if data is None:
                self.send_response(404); self._cors()
                self.send_header('Content-Length', '0'); self.end_headers()
                return
            ctype = 'text/css; charset=utf-8' if name.endswith('.css') else 'application/javascript; charset=utf-8'
            self.send_response(200)
            self._cors()
            self.send_header('Content-Type', ctype)
            self.send_header('Cache-Control', 'max-age=86400')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        # ---- 导出聊天记录下载：流式传输 temp/download 中的 txt，支持断点续传 ----
        if path == '/api/codechat/download':
            return self._send_export_download(query.get('file', [''])[0])

        if path == '/' or path == '/index.html':
            # 语言只作用于 DOM 渲染层：服务端始终返回同一份 HTML/JS，绝不改动前端代码与状态。
            _cl = (query.get('lang', [''])[0] or '').lower()
            html = CONSOLE_HTML
            if HOST_MANAGED:
                html = html.replace("fetch('/", "fetch('/core/")
                html = html.replace("location.href = '/", "location.href = '/core/")
                html = html.replace("new EventSource('/", "new EventSource('/core/")
                html = html.replace('</head>', '<script src="/host/access.js"></script></head>')
            html = html.replace('</body>', _console_i18n_script(_cl) + '</body>')
            return self.send_html(html)
        if path == '/favicon.ico':
            self.send_response(204); self._cors()
            self.send_header('Content-Length', '0'); self.end_headers()
            return
        if path == '/api/health':
            return self.send_json({
                'success': True, 'service': SERVICE_NAME, 'version': VERSION,
                'port': ACTIVE_PORT, 'tools_count': len(TOOLS),
                'uptime_sec': int(time.time() - START_TIME),
                'security_tier': str(CONFIG.get('security_tier') or 'T1').upper(),
                'agent_data_dir': AGENT_DATA_DIR,
                'host_instance': HOST_INSTANCE_ID,
                'host_managed': HOST_MANAGED,
                'time': datetime.now().strftime('%Y-%m-%d %H:%M:%S')
            })
        if path == '/api/logs':
            n = int((query.get('limit', ['200'])[0] or 200))
            return self.send_json({'success': True, 'lines': LOGGER.recent(min(n, 1000))})
        if path == '/api/logs/file':
            try:
                with open(LOGGER.path, 'rb') as f:
                    data = f.read()
            except OSError:
                data = b''
            self.send_response(200)
            self._cors()
            self.send_header('Content-Type', 'text/plain; charset=utf-8')
            self.send_header('Content-Disposition', 'attachment; filename="core_log.txt"')
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == '/api/config':
            pub = {k: v for k, v in CONFIG.items()
                   if not k.startswith('_') and k not in ('llm', 'token_usage')}
            pub['icons'] = CONFIG.get('icons') or {}
            try:
                _api_data = _api_store_read_all()
            except Exception as e:
                return self.send_json({'success': False, 'error': str(e)}, 500)
            pub['llm'] = _api_store_public_summary(_api_data)
            return self.send_json(pub)
        if path == '/api/events':
            return self.handle_sse(query)
        # --- 当前 UID 的全局账户状态；聊天与上传由用户名档案另行隔离 ---
        if path == '/api/account/state':
            account = getattr(_REQUEST_SCOPE, 'account', None) or _account_state_load()
            return self.send_json({'success': True, 'account': account})
        # --- 前端设置：独立非敏感配置，不与 LLM 密文混存 ---
        if path == '/api/frontend/config':
            err, cfg, exists = frontend_config_load()
            if err:
                return self.send_json({'success': False, 'error': err}, 500)
            return self.send_json({'success': True, 'exists': exists, 'config': cfg})
        # --- codechat: 当前会话索引列表 ---
        if path == '/api/codechat/list':
            return self.send_json({
                'success': True,
                'dir': _request_data_root(),
                'chats': _load_chat_index()
            })
        if path == '/api/config/token-usage':
            usage = CONFIG.get('token_usage') or {}
            tot = {'hit': 0, 'miss': 0, 'output': 0, 'input': 0}
            for _it in usage.values():
                if not isinstance(_it, dict):
                    continue
                _in = int(_it.get('input') or 0)
                _h = int(_it.get('hit') or 0)
                _m = int(_it['miss']) if _it.get('miss') is not None else max(0, _in - _h)
                tot['hit'] += _h
                tot['miss'] += _m
                tot['input'] += _in
                tot['output'] += int(_it.get('output') or 0)
            return self.send_json({'success': True, 'usage': usage, 'total': tot})
        # --- EPIP 插件：目录扫描 / 主 AI 提示词 ---
        if path == '/api/plugins/list':
            return self.send_json(dict({'success': True}, **plugin_scan(False)))
        if path == '/api/plugins/prompts':
            return self.send_json({'success': True, 'prompts': plugin_prompts()})

        # --- DeepSeek Harness 工具插件：静态清单 / 已加载工具目录 ---
        if path == '/api/plugins/dsh/list':
            return self.send_json(dict({'success': True}, **dsh_scan(False)))
        if path == '/api/plugins/dsh/catalog':
            return self.send_json(dict({'success': True}, **dsh_load_catalog(False)))
        if path == '/api/tools/catalog':
            return self.send_json(dict({'success': True}, **unified_plugin_catalog()))

        # --- uploads: 清单(配置文件) / 按需拉取 ---
        if path == '/api/uploads/list':
            err, m = uploads_manifest_load(query.get('session_id', [''])[0])
            if err:
                return self.send_json({'success': False, 'error': err}, 400)
            return self.send_json({'success': True, 'manifest': m})
        if path == '/api/uploads/get':
            err, fdata = uploads_get(query.get('session_id', [''])[0], query.get('name', [''])[0])
            if err:
                return self.send_json({'success': False, 'error': err}, 404)
            return self.send_json({'success': True, 'file': fdata})

        # MCP 服务器配置与已发现工具目录（登录用户经宿主代理访问）
        if path == '/api/config/mcp':
            try:
                snap = mcp_config_snapshot()
                return self.send_json({'success': True, 'servers': snap['servers'], 'native': snap.get('native'), 'status': snap['status'] if snap['status'] is not None else mcp_servers_status()})
            except Exception as e:
                return self.send_json({'success': False, 'error': str(e)}, 500)
        if path == '/api/mcp/tools':
            try:
                force = str(query.get('refresh', [''])[0]).lower() in ('1', 'true', 'yes')
                tools = mcp_get_catalog(force)
                return self.send_json({'success': True, 'tools': tools, 'status': mcp_servers_status()})
            except Exception as e:
                return self.send_json({'success': False, 'error': str(e)}, 500)

        # 前端启动连接后回读 API 密钥。只通过已登录的宿主同源代理返回，绝不写明文磁盘文件。
        if path == '/api/config/llm':
            try:
                data = _api_store_read_all()
            except Exception as e:
                return self.send_json({'success': False, 'error': str(e)}, 500)
            items = data['items']
            last = data.get('lastProvider') if data.get('lastProvider') in items else (next(iter(items), 'bailian'))
            _llm = items.get(last) or {}
            return self.send_json({'success': True, 'llm': {
                'provider': _llm.get('provider') or last,
                'key': _llm.get('key') or '',
                'base': _llm.get('base') or '',
                'model': _llm.get('model') or '',
                'key_set': bool(_llm.get('key')),
            }, 'items': items})
        return self.send_json({'success': False, 'error': 'not found'}, 404)

    # ---------- SSE: 实时日志 + 警报推送 ----------
    def handle_sse(self, query):
        self.send_response(200)
        self._cors()
        self.send_header('Content-Type', 'text/event-stream; charset=utf-8')
        self.send_header('Cache-Control', 'no-cache')
        self.send_header('Connection', 'keep-alive')
        self.end_headers()
        self.wfile.write(b': connected\n\n')
        self.wfile.flush()

        q = LOGGER.subscribe()
        log('INFO', '网页控制台已接入实时推送')
        try:
            while True:
                try:
                    entry = q.get(timeout=15)
                    payload = json.dumps(entry, ensure_ascii=False).encode('utf-8')
                    self.wfile.write(b'data: ' + payload + b'\n\n')
                    # 警告/异常 => 额外的 alert 事件, 网页端弹出红色警报条
                    if entry.get('level') in ('WARN', 'ERROR'):
                        self.wfile.write(b'event: alert\ndata: ' + payload + b'\n\n')
                except queue.Empty:
                    self.wfile.write(b': hb\n\n')   # 心跳保活
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            LOGGER.unsubscribe(q)

    # ---------- POST ----------
    def do_POST(self):
        path, query = parse_query(self.path)
        if not self.managed_gate(query):
            return
        # 宿主自身关闭请求不经过浏览器登录；其余托管请求必须带有壳端注入的可信 UID。
        if path != '/api/host/shutdown' and not _bind_request_scope(self):
            return self.send_empty(404)
        body = self.read_body()
        if body.get('__too_big__'):
            return self.send_json({'success': False, 'error': 'request body too large'}, 413)
        if body.get('__bad_json__'):
            return self.send_json({'success': False, 'error': 'JSON parse failed'}, 400)

        # --- 握手: 供前端"自动发现"与"确认连接"（托管模式下已由实例凭证门禁把关，无令牌环节） ---
        if path == '/api/handshake':
            client = body.get('client', '?')
            ver = body.get('version', '?')
            log('OK', 'Handshake OK: client=%s version=%s' % (client, ver))
            return self.send_json({
                'success': True,
                'service': SERVICE_NAME,
                'version': VERSION,
                'message': 'CodeChat core service ready',
                'host_instance': HOST_INSTANCE_ID,
                'host_managed': HOST_MANAGED,
                'tools_count': len(TOOLS),
                'tools': tools_public_list()
            })

        # --- 托管宿主统一关闭：先建立禁止新模型/恢复模型的屏障，再让主循环收尾 ---
        if path == '/api/host/shutdown':
            supplied = str(self.headers.get('X-CodeChat-Credential') or '')
            if not HOST_MANAGED:
                return self.send_json({'success': False, 'error': 'not managed'}, 404)
            if not supplied or not HOST_CREDENTIAL or not secrets.compare_digest(supplied, HOST_CREDENTIAL):
                return self.send_json({'success': False, 'error': 'invalid host credentials'}, 403)
            self.send_json({'success': True, 'stopping': True})
            timer = threading.Timer(0.05, _host_request_shutdown)
            timer.daemon = True
            timer.start()
            return

        # --- 服务插件函数面：/api/plugin/<pid>/<func>（自带 ork_token 鉴权，不走统一认证；
        #     插件未安装/未启用/非 service/函数未知 一律 404，死代码原则） ---
        if path.startswith('/api/plugin/'):
            return _plugin_service_http(self, path, body)

        # --- AI 编排端口（ai_ork 服务插件）：自带 ork_token 鉴权，不走统一认证；
        #     未安装/未启用插件时 _aiork_http 一律 404（死代码原则） ---
        if path in ('/api/aiork/register', '/api/aiork/exec'):
            return _aiork_http(self, path, body)

        # --- UID 全局账户状态：语言与 AI 头像不随用户名档案切换 ---
        if path == '/api/account/state':
            changes = body.get('account') if isinstance(body.get('account'), dict) else body
            try:
                account = _account_state_save(changes)
                return self.send_json({'success': True, 'account': account})
            except (ValueError, TypeError) as e:
                return self.send_json({'success': False, 'error': str(e)}, 400)
            except OSError as e:
                return self.send_json({'success': False, 'error': 'account save failed: %s' % e}, 500)

        # --- 前端设置与数据重置 ---
        if path == '/api/frontend/config':
            err, saved = frontend_config_save(body.get('config'))
            if err:
                return self.send_json({'success': False, 'error': err}, 400)
            return self.send_json({'success': True, 'config': saved})

        if path == '/api/codechat/reset':
            if body.get('confirm') is not True:
                return self.send_json({'success': False, 'error': 'confirm:true is required'}, 400)
            err = codechat_reset_all()
            if err:
                log('ERROR', 'codechat 重置失败: %s' % err)
                return self.send_json({'success': False, 'error': err}, 500)
            log('WARN', 'codechat 前端会话、设置及凭据分区已恢复初始状态')
            return self.send_json({'success': True})

        # --- codechat: 会话记录存取 ---
        if path == '/api/codechat/save':
            session = body.get('session')
            err, meta = agent_data_save(session)
            if err:
                log('WARN', 'codechat 保存失败: %s' % err)
                return self.send_json({'success': False, 'error': err}, 400)
            log('INFO', 'codechat 已同步会话: %s [%s] (%s 条消息)'
                % (meta['name'], meta['mode'], meta['entries']))
            return self.send_json({'success': True, 'meta': meta, 'dir': _request_data_root()})

        if path == '/api/codechat/load':
            err, session = agent_data_load(body.get('id'))
            if err:
                return self.send_json({'success': False, 'error': err}, 404)
            return self.send_json({'success': True, 'session': session})

        if path == '/api/codechat/export':
            # 后端拼接完整会话并落盘到 temp/download，返回文件名；
            # 浏览器随后经 GET /api/codechat/download 发起原生下载任务。
            err, stored, size = codechat_export_to_file(body.get('id'))
            if err:
                return self.send_json({'success': False, 'error': err}, 404)
            log('INFO', 'codechat 已生成导出文件: %s (%d bytes)' % (stored, size))
            return self.send_json({'success': True, 'file': stored})

        if path == '/api/codechat/delete':
            err = agent_data_delete(body.get('id'))
            if err:
                return self.send_json({'success': False, 'error': err}, 404)
            log('INFO', 'codechat 已删除会话记录: %s' % body.get('id'))
            return self.send_json({'success': True})

        # API Key 由内部 C63 密码流水线加密后写进 core_config.json；B36 与工具目录均不可调用。
        if path == '/api/config/llm':
            llm = body.get('llm')
            if not isinstance(llm, dict):
                return self.send_json({'success': False, 'error': 'llm must be an object'}, 400)
            try:
                _api_store_upsert(llm)
            except (ValueError, OSError, RuntimeError) as e:
                return self.send_json({'success': False, 'error': 'API credential save failed: %s' % e}, 500)
            # 配置摘要通过安全内存读取，避免把 key 再混回 CONFIG 后触发后续 save_config。
            log('INFO', 'API credential saved with internal C63 pipeline: provider=%s store=%s' %
                (str(llm.get('provider') or 'bailian'), 'core_config.json'))
            return self.send_json({'success': True, 'stored_in': 'core_config.json', 'cipher': 'C63'})

        # --- EPIP 插件：刷新目录 / 启停（启停状态只由CodeChat配置裁决） ---
        if path == '/api/plugins/refresh':
            return self.send_json(dict({'success': True}, **plugin_scan(True)))
        if path == '/api/plugins/enabled':
            pid = str(body.get('id') or '')
            enabled = body.get('enabled')
            if not isinstance(enabled, bool):
                return self.send_json({'success': False, 'error': 'enabled must be a boolean'}, 400)
            err, data = plugin_set_enabled(pid, enabled)
            if err:
                return self.send_json({'success': False, 'error': err}, 400)
            return self.send_json(dict({'success': True}, **data))

        # --- DeepSeek Harness 工具插件：刷新 / 启停 / 原生 Function Calling 执行 ---
        if path == '/api/plugins/dsh/refresh':
            return self.send_json(dict({'success': True}, **dsh_load_catalog(True)))
        if path == '/api/plugins/dsh/enabled':
            pid = str(body.get('id') or '')
            enabled = body.get('enabled')
            if not isinstance(enabled, bool):
                return self.send_json({'success': False, 'error': 'enabled must be a boolean'}, 400)
            err, data = dsh_set_enabled(pid, enabled)
            if err:
                return self.send_json({'success': False, 'error': err}, 400)
            return self.send_json(dict({'success': True}, **data))
        if path == '/api/plugins/dsh/run':
            output, err = dsh_run(body)
            if err:
                return self.send_json({'success': False, 'error': err}, 400)
            return self.send_json({'success': True, 'output': output})

        # --- 任务取消：停止按钮终止CodeChat端正在执行的 terminal 命令 / 插件进程 ---
        if path == '/api/task/cancel':
            tid = str(body.get('task_id') or '').strip()
            if not tid:
                return self.send_json({'success': False, 'error': 'missing task_id'}, 400)
            existed = task_cancel(tid)
            if existed:
                log('INFO', 'task manually stopped from the frontend: %s' % tid[:16])
            return self.send_json({'success': True, 'cancelled': existed})

        # --- uploads 独立存储: 双写推送 / 清单 / 按需拉取 ---
        if path == '/api/uploads/save':
            err = uploads_save(body.get('session_id'), body.get('name'), body.get('data_b64'))
            if err:
                return self.send_json({'success': False, 'error': err}, 400)
            return self.send_json({'success': True})

        # 自定义头像配置分区：浏览器推上来持久化，换机/清缓存后回读
        if path == '/api/config/icons':
            icons = body.get('icons')
            if not isinstance(icons, dict):
                return self.send_json({'success': False, 'error': 'icons must be an object'}, 400)
            if len(json.dumps(icons)) > 2 * 1024 * 1024:
                return self.send_json({'success': False, 'error': 'avatar config exceeds the 2MB limit'}, 400)
            CONFIG['icons'] = icons
            try:
                save_config(CONFIG)
            except OSError as e:
                return self.send_json({'success': False, 'error': '保存失败: %s' % e}, 500)
            return self.send_json({'success': True})

        if path == '/api/config/token-usage':
            sid = _sanitize_session_id(body.get('id'))
            try:
                din = int(body.get('input') or 0)
                dout = int(body.get('output') or 0)
                dhit = int(body.get('hit') or 0)
                dmiss = int(body['miss']) if body.get('miss') is not None else max(0, din - dhit)
            except (TypeError, ValueError):
                return self.send_json({'success': False, 'error': 'input/output/hit/miss must be integers'}, 400)
            if sid and (din or dout or dhit or dmiss):
                usage = CONFIG.get('token_usage') or {}
                item = dict(usage.get(sid) or {})
                _old_in = int(item.get('input') or 0)
                _old_h = int(item.get('hit') or 0)
                _old_m = int(item['miss']) if item.get('miss') is not None else max(0, _old_in - _old_h)
                item['input'] = _old_in + din
                item['output'] = int(item.get('output') or 0) + dout
                item['hit'] = _old_h + dhit
                item['miss'] = _old_m + dmiss
                usage[sid] = item
                CONFIG['token_usage'] = usage
                try:
                    save_config(CONFIG)
                except OSError as e:
                    return self.send_json({'success': False, 'error': '保存失败: %s' % e}, 500)
            return self.send_json({'success': True})

        # --- 工具调用 ---
        if path.startswith('/api/tool/'):
            tid = path[len('/api/tool/'):].strip('/')
            tool = TOOLS.get(tid)
            if not tool:
                log('WARN', 'call to unknown tool: %s' % tid)
                return self.send_json({'success': False, 'error': 'unknown tool: %s' % tid}, 404)
            try:
                out, err = tool['fn'](body)
            except Exception as e:
                log('ERROR', '工具 %s execution error: %s' % (tid, e))
                traceback.print_exc()
                return self.send_json({'success': False, 'error': 'tool internal error: %s' % e})
            if err:
                return self.send_json({'success': False, 'error': err})
            return self.send_json({'success': True, 'output': out})

        # --- MCP 配置保存 / 重连发现 / 工具调用 ---
        if path == '/api/config/mcp':
            try:
                raw = body.get('raw', body.get('servers', []))
                servers = mcp_save_servers(raw)
                log('OK', 'MCP 服务器配置已保存: %d 个服务器' % len(servers))
                return self.send_json({'success': True, 'servers': servers})
            except Exception as e:
                log('WARN', 'MCP 配置保存失败: %s' % e)
                return self.send_json({'success': False, 'error': str(e)}, 400)
        if path == '/api/mcp/reload':
            try:
                tools = mcp_reload_all()
                return self.send_json({'success': True, 'tools': tools, 'status': mcp_servers_status()})
            except Exception as e:
                log('WARN', 'MCP 重连失败: %s' % e)
                return self.send_json({'success': False, 'error': str(e)}, 500)
        if path == '/api/mcp/call':
            try:
                srv = str(body.get('server') or '').strip()
                tname = str(body.get('tool') or '').strip()
                args = body.get('arguments')
                if not srv or not tname:
                    return self.send_json({'success': False, 'error': 'server and tool are required'}, 400)
                out, err = mcp_call_tool(srv, tname, args)
                if err:
                    return self.send_json({'success': False, 'error': err}, 200)
                return self.send_json({'success': True, 'output': out})
            except Exception as e:
                log('WARN', 'MCP 调用异常: %s' % e)
                return self.send_json({'success': False, 'error': str(e)}, 200)

        # --- llama.cpp 调度（本地模型资源调度） ---
        if path.startswith('/api/llama/'):
            return _llama_sched_http(self, path, body)

        # --- 配置更新 ---
        if path == '/api/config':
            allow_keys = {'allowed_dirs', 'max_output_kb', 'open_console_on_start',
                          'terminal_enabled', 'terminal_timeout', 'terminal_max_output',
                          'security_tier', 'ai_review_enabled', 'no_block_mode', 'fuse_enabled', 'llama_sched',
                          'review_llm_timeout', 'review_cache_ttl',
                          'review_max_context', 'review_max_tokens',
                          'review_pending_ttl'}
            changed = []
            for k, v in body.items():
                if k in allow_keys:
                    CONFIG[k] = v
                    changed.append(k)
            # 档位归一化: 大小写折叠+合法性校验, 非法值回退 T1(防下拉框回退首项的检测错位)
            _t = str(CONFIG.get('security_tier') or 'T1').upper().strip()
            CONFIG['security_tier'] = _t if _t in SECURITY_TIERS else 'T1'
            # 重新解析允许目录
            CONFIG['_roots'] = [os.path.normcase(os.path.realpath(p)) for p in CONFIG.get('allowed_dirs') or []]
            for p in CONFIG.get('allowed_dirs') or []:
                try:
                    os.makedirs(p, exist_ok=True)
                except OSError:
                    pass
            try:
                save_config(CONFIG)
                log('OK', '配置已更新并即时生效: %s' % ('、'.join(changed) or '(无变更)'))
                return self.send_json({'success': True, 'changed': changed})
            except OSError as e:
                log('ERROR', '配置保存失败: %s' % e)
                return self.send_json({'success': False, 'error': str(e)})

        # --- 清空日志文件 ---
        if path == '/api/logs/clear':
            try:
                with open(LOGGER.path, 'w', encoding='utf-8') as f:
                    f.write('')
                    f.flush()
                    os.fsync(f.fileno())
                log('INFO', '日志文件已由网页控制台清空')
                return self.send_json({'success': True})
            except OSError as e:
                return self.send_json({'success': False, 'error': str(e)})

        return self.send_json({'success': False, 'error': 'not found'}, 404)


