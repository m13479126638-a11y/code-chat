namespace CodeChat.Host;

internal static class AccessPage
{
    public const string ClientStorageKey = "codechat-host-client-v1";
    public const string KeyStorageKey = "codechat-host-access-v1";

    public const string HeartbeatScript = """
(() => {
    const CLIENT_KEY = 'codechat-host-client-v1';
    const ACCESS_KEY = 'codechat-host-access-v1';
    let timer = null;
    function read(key) { try { return localStorage.getItem(key) || ''; } catch (_) { return ''; } }
    function clientId() {
        let value = read(CLIENT_KEY);
        if (!/^[A-Za-z0-9_-]{16,80}$/.test(value)) {
            value = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()).replace(/[^A-Za-z0-9_-]/g, '');
            try { localStorage.setItem(CLIENT_KEY, value); } catch (_) {}
        }
        return value;
    }
    async function beat() {
        if (document.hidden) return;
        try {
            const response = await fetch('/host/access/heartbeat', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ clientId: clientId(), key: read(ACCESS_KEY) })
            });
            if (response.status === 401 || response.status === 403) location.reload();
        } catch (_) { /* 壳端短暂重启时保留当前页，下一轮继续检测。 */ }
    }
    timer = setInterval(beat, 15000);
    setTimeout(beat, 800);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) beat(); });
})();
""";

    public const string WaitingHtml = """
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="light" />
  <title>CodeChat · 等待壳端审核</title>
  <style>
    :root {
      --accent: #3b82f6;
      --accent-2: #6366f1;
      --text: #1c2536;
      --text-dim: #6b7a94;
      --track: #e3e9f3;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body { height: 100%; }

    body {
      min-height: 100vh;
      display: flex;
      align-items: flex-start;
      justify-content: flex-start;
      gap: 40px;
      padding: 40px 44px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC",
                   "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
      color: var(--text);
      background: linear-gradient(180deg, #f9fbfe 0%, #eef2f9 100%);
      -webkit-font-smoothing: antialiased;
    }

    /* ---------- 左侧面板（原样保留） ---------- */
    .panel {
      flex: 0 1 auto;
      width: min(460px, 100%);
      text-align: left;
      animation: panelIn .45s cubic-bezier(.22, .9, .3, 1) both;
    }

    @keyframes panelIn {
      from { opacity: 0; transform: translateY(10px); }
      to   { opacity: 1; transform: translateY(0); }
    }

    .head {
      display: flex;
      align-items: center;
      gap: 20px;
    }

    .spinner-wrap {
      position: relative;
      width: 76px;
      height: 76px;
      flex: 0 0 auto;
    }

    .ring {
      position: absolute;
      inset: 0;
      border-radius: 50%;
      background: conic-gradient(
        from -90deg,
        var(--accent) 0 calc(var(--p, 100) * 1%),
        var(--track) 0 100%
      );
      -webkit-mask: radial-gradient(farthest-side, transparent calc(100% - 6px), #000 calc(100% - 5px));
              mask: radial-gradient(farthest-side, transparent calc(100% - 6px), #000 calc(100% - 5px));
      filter: drop-shadow(0 0 5px rgba(59, 130, 246, .22));
    }

    .spinner {
      position: absolute;
      inset: 15px;
      border-radius: 50%;
      border: 3px solid var(--track);
      border-top-color: var(--accent);
      border-right-color: rgba(59, 130, 246, .45);
      animation: spin 1s linear infinite;
    }

    @keyframes spin { to { transform: rotate(360deg); } }

    .head-text { min-width: 0; }

    .title {
      font-size: 20px;
      font-weight: 600;
      letter-spacing: .4px;
    }

    .subtitle {
      margin-top: 8px;
      font-size: 13.5px;
      line-height: 1.7;
      color: var(--text-dim);
    }

    .countdown {
      display: flex;
      align-items: baseline;
      gap: 4px;
      margin-top: 28px;
      font-variant-numeric: tabular-nums;
      -webkit-font-feature-settings: "tnum";
              font-feature-settings: "tnum";
    }

    .countdown .num {
      font-size: 46px;
      font-weight: 700;
      line-height: 1;
      letter-spacing: 1px;
      background: linear-gradient(180deg, #2b3c5e, #4f7bd6);
      -webkit-background-clip: text;
              background-clip: text;
      color: transparent;
    }

    .countdown .unit {
      font-size: 16px;
      color: var(--text-dim);
    }

    .countdown.is-urgent .num {
      background: linear-gradient(180deg, #e8663d, #f0913c);
      -webkit-background-clip: text;
              background-clip: text;
    }

    .btn {
      display: inline-block;
      margin-top: 26px;
      padding: 13px 28px;
      border: 0;
      border-radius: 12px;
      font-size: 15px;
      font-weight: 600;
      color: #fff;
      cursor: pointer;
      background: linear-gradient(135deg, var(--accent), var(--accent-2));
      box-shadow: 0 8px 18px rgba(59, 130, 246, .28);
      transition: transform .16s ease, box-shadow .22s ease, filter .22s ease;
    }

    .btn:hover {
      transform: translateY(-2px);
      box-shadow: 0 12px 24px rgba(59, 130, 246, .38);
      filter: brightness(1.04);
    }

    .btn:active { transform: translateY(0) scale(.99); }

    .btn:focus-visible {
      outline: 2px solid #93b8f8;
      outline-offset: 3px;
    }

    .tip {
      margin-top: 14px;
      font-size: 12px;
      color: #94a3b8;
    }

    .done {
      display: none;
      align-items: center;
      gap: 14px;
    }

    .panel.is-done .live { display: none; }
    .panel.is-done .done { display: flex; }

    .done-icon {
      width: 44px;
      height: 44px;
      flex: 0 0 auto;
      border-radius: 50%;
      display: grid;
      place-items: center;
      font-size: 22px;
      color: #fff;
      background: linear-gradient(135deg, #34c98a, #3b82f6);
      box-shadow: 0 6px 16px rgba(52, 201, 138, .3);
    }

    .done-text {
      font-size: 15px;
      color: var(--text-dim);
    }

    /* ---------- 右侧：ASCII Logo 动效舞台 ---------- */
    .visual {
      position: relative;
      flex: 1 1 auto;
      align-self: stretch;
      min-width: 0;
      min-height: 340px;
      overflow: hidden;
      pointer-events: none;
      transition: opacity .8s ease;
    }

    /* 点阵底纹，衬托终端氛围 */
    .visual::before {
      content: "";
      position: absolute;
      inset: 0;
      background-image: radial-gradient(circle, rgba(99, 130, 246, .14) 1px, transparent 1px);
      background-size: 26px 26px;
      -webkit-mask-image: radial-gradient(ellipse 70% 62% at 50% 50%, #000 40%, transparent 100%);
              mask-image: radial-gradient(ellipse 70% 62% at 50% 50%, #000 40%, transparent 100%);
    }

    .visual canvas {
      position: absolute;
      inset: 0;
      display: block;
      width: 100%;
      height: 100%;
    }

    body.waiting-done .visual { opacity: .45; }

    @media (max-width: 900px) {
      .visual { display: none; }
    }

    @media (max-width: 480px) {
      body { padding: 26px 20px; }
      .countdown .num { font-size: 38px; }
      .head { gap: 16px; }
      .spinner-wrap { width: 64px; height: 64px; }
      .spinner { inset: 12px; }
    }

    @media (prefers-reduced-motion: reduce) {
      .spinner { animation-duration: 2.4s; }
      .panel { animation: none; }
    }
  
    .request { margin-top:18px;font-size:12px;color:var(--text-dim);letter-spacing:.06em; }
    .request code { margin-left:8px;color:var(--text);font-family:ui-monospace,Menlo,Consolas,monospace;letter-spacing:.14em; }
    .status { min-height:24px;margin-top:16px;font-size:13px;line-height:1.7;color:var(--text-dim); }
    .status.error { color:#c8573f; }
    .done { flex-wrap:wrap; }
    .done .btn { flex-basis:100%;margin-top:20px; }
    [hidden] { display:none!important; }
  </style>
</head>
<body>
  <main class="panel" id="panel">
    <div class="live">
      <div class="head">
        <div class="spinner-wrap" aria-hidden="true">
          <div class="ring" id="ring" style="--p:100"></div>
          <div class="spinner"></div>
        </div>
        <div class="head-text">
          <h1 class="title" id="pageTitle">等待壳端审核</h1>
          <p class="subtitle" id="pageSub">在 CodeChat.exe 命令框输入 Y 批准，N 或其他指令拒绝<br />请保持页面打开，批准后自动进入…</p>
        </div>
      </div>
      <div class="countdown" id="countdown"><span class="num" id="countdownNum">120</span><span class="unit">s</span></div>
      <div class="request" id="requestRow">审批码 <code id="requestId">--------</code></div>
      <div class="status" id="status" role="status" aria-live="polite">正在检查本机通行状态…</div>
      <div id="blockedNotice" style="display:none;margin-top:16px;padding:16px 16px 14px;border-radius:14px;border:1px solid #fde68a;background:#fffbeb;text-align:left;box-sizing:border-box;">
        <div style="font-size:14px;font-weight:700;color:#92400e;line-height:1.5;">已有用户登录，你无法发起新认证请求</div>
        <p style="margin:8px 0 12px;font-size:12.5px;color:#78350f;line-height:1.65;">服务端检测到你来自新地址（<span id="blockedIp" style="font-family:ui-monospace,Menlo,monospace;"></span>），而当前已有认证用户在线登录，因此不再受理常规认证申请。当前在线用户不会被弹窗打扰，其任务也不会受影响。请使用以下方式登录你的账户：</p>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
          <button type="button" id="blockedKeyBtn" class="btn" style="margin:0;padding:10px 8px;font-size:13px;line-height:1.35;box-sizing:border-box;">账户登录<br/><span style="font-size:11px;font-weight:400;opacity:.88;">使用密钥与 UID</span></button>
          <button type="button" id="blockedCredBtn" class="btn" style="margin:0;padding:10px 8px;font-size:13px;line-height:1.35;box-sizing:border-box;">凭证登录<br/><span style="font-size:11px;font-weight:400;opacity:.88;">选择凭证文件</span></button>
        </div>
        <button type="button" id="blockedRecheckBtn" style="display:block;margin:12px auto 0;border:0;background:none;color:#64748b;font-size:12px;text-decoration:underline;cursor:pointer;">重新检查是否可发起常规认证</button>
      </div>
      <button class="btn" id="exitBtn" type="button">结束等待</button>
      <button type="button" id="otherLoginBtn" style="display:block;margin:12px auto 0;padding:9px 20px;border-radius:10px;border:1px solid rgba(59,130,246,.35);background:rgba(59,130,246,.08);color:var(--accent);font-size:14px;font-weight:600;cursor:pointer;">其他登录选项</button>
      <p class="tip" id="pageTip">120 秒未批准将自动拒绝本次访问</p>
    </div>
    <div class="done" id="done">
      <div class="done-icon" aria-hidden="true">✓</div>
      <p class="done-text" id="doneText">已结束等待</p>
      <button class="btn" id="retryBtn" type="button" hidden>重新申请审核</button>
      <button class="btn" id="otherLoginBtnDone" type="button" style="background:#f1f5f9;color:#2563eb;border:1px solid rgba(59,130,246,.3);margin-top:10px;">使用账户或凭证登录</button>
    </div>
  </main>
  <aside class="visual" id="visual" aria-hidden="true"><canvas id="fx"></canvas></aside>
  <div id="altLoginMask" style="display:none;position:fixed;inset:0;z-index:1000;background:rgba(15,23,42,.52);backdrop-filter:blur(3px);align-items:center;justify-content:center;padding:20px;">
    <div style="background:#fff;border-radius:18px;max-width:460px;width:100%;padding:24px 26px;box-shadow:0 24px 60px rgba(15,23,42,.28);box-sizing:border-box;">
      <div style="display:flex;align-items:center;justify-content:space-between;">
        <h2 style="margin:0;font-size:19px;color:#172033;">其他登录方式</h2>
        <button type="button" id="altCloseBtn" style="border:0;background:none;font-size:22px;color:#64748b;cursor:pointer;">×</button>
      </div>
      <p style="font-size:12.5px;color:#64748b;margin:8px 0 16px;" id="altSubHint">请选择一种备用登录方式；凭证登录无需在控制台等待 Y 审批。</p>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px;">
        <button type="button" id="altTabCred" class="alt-tab">使用凭证登录</button>
        <button type="button" id="altTabKey" class="alt-tab">账户登录（密钥与UID）</button>
      </div>
      <div id="altPaneCred">
        <input type="file" id="altCredFile" accept=".json,.txt,application/json,text/plain" style="display:none;" />
        <button type="button" id="altPickFileBtn" style="width:100%;padding:11px;border-radius:10px;border:1px dashed #60a5fa;background:#eff6ff;color:#2563eb;font-size:14px;font-weight:600;cursor:pointer;">选择登录凭证文件（自动打开文件管理器）</button>
        <div id="altFileName" style="font-size:12.5px;color:#475569;margin:10px 2px;word-break:break-all;">尚未选择凭证文件（文件需小于 128KB）</div>
        <button type="button" id="altCredSubmit" class="btn" style="width:100%;margin-top:8px;box-sizing:border-box;">登录</button>
      </div>
      <div id="altPaneKey" style="display:none;">
        <label style="display:block;font-size:13px;color:#334155;margin-bottom:8px;">密钥<input type="text" id="altKeyInput" autocomplete="off" spellcheck="false" placeholder="64 位通行证密钥" style="box-sizing:border-box;width:100%;margin-top:5px;padding:9px 11px;border-radius:9px;border:1px solid #cbd5e1;font-size:13px;" /></label>
        <label style="display:block;font-size:13px;color:#334155;margin-bottom:10px;">UID<input type="text" id="altUidInput" autocomplete="off" spellcheck="false" placeholder="64 位 UID" style="box-sizing:border-box;width:100%;margin-top:5px;padding:9px 11px;border-radius:9px;border:1px solid #cbd5e1;font-size:13px;" /></label>
        <button type="button" id="altKeySubmit" class="btn" style="width:100%;margin-top:8px;box-sizing:border-box;">登录</button>
      </div>
      <p id="altMsg" style="min-height:18px;font-size:12.5px;color:#dc2626;margin:12px 0 0;line-height:1.5;"></p>
    </div>
  </div>
  <style>
    .alt-tab { padding:10px 8px;border-radius:10px;border:1px solid #cbd5e1;background:#f8fafc;color:#334155;font-size:13px;font-weight:600;cursor:pointer; }
    .alt-tab.active { border-color:#3b82f6;background:#eff6ff;color:#2563eb;box-shadow:0 0 0 1px #3b82f6; }
  </style>
  <script>
    (() => {
      'use strict';
      const CLIENT_KEY = 'codechat-host-client-v1', ACCESS_KEY = 'codechat-host-access-v1';
      const $ = id => document.getElementById(id);
      let client = '', requestId = '', endAt = 0, finished = false, polling = false;
      let countdownTimer = null, pollTimer = null;
      let credMode = false, credReqId = '', credPollTimer = null, credGraceTimer = null, selectedCredFile = null, foreignAutoOpened = false, blockedMode = false;
      function read(key) { try { return localStorage.getItem(key) || ''; } catch (_) { return ''; } }
      function write(key, value) { try { localStorage.setItem(key, value); } catch (_) {} }
      function remove(key) { try { localStorage.removeItem(key); } catch (_) {} }
      function makeClient() {
        let value = read(CLIENT_KEY);
        if (!/^[A-Za-z0-9_-]{16,80}$/.test(value)) {
          value = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random()).replace(/[^A-Za-z0-9_-]/g, '');
          write(CLIENT_KEY, value);
        }
        return value;
      }
      function message(text, error) {
        $('status').textContent = text;
        $('status').className = error ? 'status error' : 'status';
      }
      async function api(path, body) {
        const response = await fetch(path, {
          method:'POST', credentials:'same-origin', cache:'no-store',
          headers:{'Content-Type':'application/json'}, body:JSON.stringify(body)
        });
        let data = {}; try { data = await response.json(); } catch (_) {}
        return { status:response.status, data };
      }
      function render() {
        if (blockedMode) return;
        const base = credMode ? 15000 : 120000;
        const remainMs = Math.max(0, endAt - Date.now());
        const remainSec = Math.max(0, Math.ceil(remainMs / 1000));
        $('countdownNum').textContent = remainSec;
        $('ring').style.setProperty('--p', (Math.min(1, remainMs / base) * 100).toFixed(2));
        $('countdown').classList.toggle('is-urgent', credMode || (remainSec <= 10 && remainSec > 0));
        if (!credMode && remainMs <= 0 && !finished) finish('等待超时，本次访问已自动拒绝。', true);
      }
      function finish(text, retry) {
        if (finished) return;
        blockedMode = false;
        credMode = false;
        clearTimeout(credPollTimer);
        clearTimeout(credGraceTimer);
        finished = true;
        clearInterval(countdownTimer);
        clearTimeout(pollTimer);
        $('doneText').textContent = text;
        $('retryBtn').hidden = !retry;
        $('panel').classList.add('is-done');
        window.dispatchEvent(new CustomEvent('waiting:exit'));
      }
      function setBlockedUi(on, ip) {
        blockedMode = !!on;
        if (on) {
          finished = false;
          clearInterval(countdownTimer);
          clearTimeout(pollTimer);
          $('countdown').style.display = 'none';
          $('requestRow').style.display = 'none';
          $('otherLoginBtn').style.display = 'none';
          $('blockedIp').textContent = ip || '';
          $('blockedNotice').style.display = 'block';
          $('pageTitle').textContent = '已有用户登录';
          $('pageSub').innerHTML = '当前服务端已有认证用户登录，你暂时无法发起新的认证请求。<br />请使用账户登录或凭证登录，不会打扰当前在线用户。';
          $('pageTip').textContent = '此页面可一直保留：你可以随时使用上方任一方式登录。';
          message('已有用户登录，你无法发起新认证请求');
        } else {
          $('countdown').style.display = '';
          $('requestRow').style.display = '';
          $('otherLoginBtn').style.display = 'block';
          $('blockedNotice').style.display = 'none';
          $('pageTitle').textContent = '等待壳端审核';
          $('pageSub').innerHTML = '在 CodeChat.exe 命令框输入 Y 批准，N 或其他指令拒绝<br />请保持页面打开，批准后自动进入…';
          $('pageTip').textContent = '120 秒未批准将自动拒绝本次访问';
        }
      }
      async function begin() {
        finished = false; requestId = '';
        credMode = false;
        setBlockedUi(false);
        message('正在向壳端登记访问请求…');
        const result = await api('/host/access/begin', { clientId:client });
        if (result.status === 200 && result.data.blockedByActiveUser) {
          setBlockedUi(true, result.data.clientIp || '');
          return;
        }
        if (result.status !== 200 || !result.data.requestId) {
          message(result.data.error || '审批请求登记失败，请检查壳端。', true); return;
        }
        requestId = result.data.requestId;
        $('requestId').textContent = requestId;
        endAt = Date.now() + Math.max(1, Number(result.data.expiresIn) || 120) * 1000;
        message('等待壳端输入 Y；输入其他指令将默认拒绝并执行该指令。');
        render();
        clearInterval(countdownTimer);
        countdownTimer = setInterval(render, 100);
        clearTimeout(pollTimer);
        pollTimer = setTimeout(poll, 400);
        if (result.data.foreign && result.data.hasVerifiedUsers && !foreignAutoOpened) {
          foreignAutoOpened = true;
          setTimeout(() => openAltModal(true), 350);
        }
      }
      async function poll() {
        if (credMode || blockedMode || !requestId || polling || finished) return;
        polling = true;
        try {
          const result = await api('/host/access/poll', { clientId:client, requestId });
          if (result.data.status === 'approved' && result.data.key) {
            write(ACCESS_KEY, result.data.key);
            finish('审核通过，正在进入…', false);
            setTimeout(() => location.reload(), 650);
            return;
          }
          if (result.data.status === 'denied' || result.data.status === 'expired') {
            finish(result.data.error || '本次访问未获批准。', true); return;
          }
          if (!finished) pollTimer = setTimeout(poll, 1000);
        } catch (_) {
          if (!finished) pollTimer = setTimeout(poll, 2500);
        } finally { polling = false; }
      }
      async function restore() {
        const saved = read(ACCESS_KEY);
        if (!saved && !document.cookie.length) return false;
        const result = await api('/host/access/login', { clientId:client, key:saved });
        if (result.status === 200 && result.data.success) {
          if (saved) write(ACCESS_KEY, saved);
          location.reload(); return true;
        }
        if (result.status === 403) {
          finish(result.data.error || '当前通行证正在另一客户端使用。', false); return true;
        }
        if (saved) remove(ACCESS_KEY);
        return false;
      }
      function msgAlt(text, ok) {
        $('altMsg').textContent = text || '';
        $('altMsg').style.color = ok ? '#16a34a' : '#dc2626';
      }
      function selectAltTab(which) {
        const isCred = which === 'cred';
        $('altPaneCred').style.display = isCred ? '' : 'none';
        $('altPaneKey').style.display = isCred ? 'none' : '';
        $('altTabCred').classList.toggle('active', isCred);
        $('altTabKey').classList.toggle('active', !isCred);
        msgAlt('', true);
      }
      function openAltModal(fromForeign, defaultTab) {
        $('altLoginMask').style.display = 'flex';
        selectAltTab(defaultTab || 'cred');
        $('altSubHint').textContent = (fromForeign || blockedMode)
          ? '请使用账户登录（密钥与 UID）或一次性凭证登录；验证通过后直接进入，不会向在线用户弹窗或终止任务。'
          : '请选择凭证登录或密钥与 UID 登录。';
      }
      function closeAltModal() { $('altLoginMask').style.display = 'none'; }
      $('otherLoginBtn').addEventListener('click', () => {
        openAltModal(false, 'cred');
        // 在用户点击手势内立即打开系统文件管理器选择凭证
        try { $('altCredFile').click(); } catch (_) {}
      });
      $('otherLoginBtnDone').addEventListener('click', () => { openAltModal(false, 'key'); });
      $('blockedKeyBtn').addEventListener('click', () => { openAltModal(false, 'key'); });
      $('blockedCredBtn').addEventListener('click', () => {
        openAltModal(false, 'cred');
        try { $('altCredFile').click(); } catch (_) {}
      });
      $('blockedRecheckBtn').addEventListener('click', () => { begin().catch(() => {}); });
      $('altCloseBtn').addEventListener('click', closeAltModal);
      $('altLoginMask').addEventListener('click', e => { if (e.target === $('altLoginMask')) closeAltModal(); });
      $('altTabCred').addEventListener('click', () => {
        selectAltTab('cred');
        try { $('altCredFile').click(); } catch (_) {}
      });
      $('altTabKey').addEventListener('click', () => selectAltTab('key'));
      $('altPickFileBtn').addEventListener('click', () => { try { $('altCredFile').click(); } catch (_) {} });
      $('altCredFile').addEventListener('change', e => {
        const f = e.target.files && e.target.files[0];
        selectedCredFile = f || null;
        if (!f) { $('altFileName').textContent = '未选择文件'; return; }
        if (f.size > 131072) {
          $('altFileName').textContent = '文件过大（' + (f.size / 1024).toFixed(1) + ' KB），超过 128KB 限制';
          msgAlt('请选择小于 128KB 的 CodeChat 凭证文件。');
        } else {
          $('altFileName').textContent = '已选择：' + f.name + '（' + f.size + ' 字节）';
          msgAlt('', true);
        }
      });
      async function pollCredential() {
        if (!credMode || finished) return;
        const r = await api('/host/credential/status', { requestId:credReqId, clientId:client });
        if (!credMode || finished) return;
        if (r.data && r.data.status === 'approved' && r.data.key) {
          write(ACCESS_KEY, r.data.key);
          finish('验证通过，正在进入…', false);
          setTimeout(() => location.reload(), 650);
          return;
        }
        if (r.data && (r.data.status === 'denied' || r.data.status === 'expired')) {
          finish(r.data.error || '凭证验证未通过。', true);
          return;
        }
        if (!finished) credPollTimer = setTimeout(pollCredential, 450);
      }
      $('altCredSubmit').addEventListener('click', async () => {
        if (!selectedCredFile) { msgAlt('请先选择凭证文件。'); return; }
        if (selectedCredFile.size > 131072) { msgAlt('凭证文件超过 128KB 限制。'); return; }
        msgAlt('正在提交凭证…', true);
        let text = '';
        try { text = await selectedCredFile.text(); } catch (_) { msgAlt('无法读取凭证文件。'); return; }
        const r = await api('/host/credential/login', { credential:text, clientId:client });
        if (r.status !== 200 || !r.data.success) { msgAlt(r.data.error || '凭证提交失败。'); return; }
        // 关闭弹窗回到验证界面，显示倒计时与「正在验证」（不弹窗打扰在线用户）
        closeAltModal();
        setBlockedUi(false);
        $('panel').classList.remove('is-done');
        $('pageTitle').textContent = '正在验证凭证';
        $('pageSub').innerHTML = '正在验证一次性登录凭证，验证通过后自动进入…';
        $('pageTip').textContent = '验证期间请保持本页面打开';
        clearInterval(countdownTimer);
        clearTimeout(pollTimer);
        clearTimeout(credPollTimer);
        finished = false;
        credMode = true;
        credReqId = r.data.requestId;
        $('panel').classList.remove('is-done');
        endAt = Date.now() + 15000;
        message('正在验证', false);
        $('status').textContent = '正在验证';
        render();
        countdownTimer = setInterval(render, 100);
        pollCredential();
      });
      $('altKeySubmit').addEventListener('click', async () => {
        const key = $('altKeyInput').value.trim(), uid = $('altUidInput').value.trim();
        if (!key || !uid) { msgAlt('请同时填写密钥和 UID。'); return; }
        msgAlt('正在验证密钥与 UID…', true);
        const r = await api('/host/keyuid-login', { key, uid, clientId:client });
        if (r.status === 200 && r.data.success && r.data.key) {
          write(ACCESS_KEY, r.data.key);
          closeAltModal();
          finish('验证通过，正在进入…', false);
          setTimeout(() => location.reload(), 450);
        } else msgAlt(r.data.error || '密钥与 UID 登录失败。');
      });
      $('exitBtn').addEventListener('click', () => {
        try { window.close(); } catch (_) {}
        finish('已结束等待。', true);
      });
      $('retryBtn').addEventListener('click', () => location.reload());
      client = makeClient();
      (async () => { if (!(await restore())) begin(); })().catch(() => begin());
    })();
    /* ================= ASCII Art Logo 动效 ================= */
    (function () {
      'use strict';

      var canvas = document.getElementById('fx');
      var host   = document.getElementById('visual');
      if (!canvas || !host) return;

      var ctx = canvas.getContext('2d');
      if (!ctx) return;

      /* ---------- ASCII 矩阵 ---------- */
      var ASCII = [
        '╔═════════════════════════════════════════════════════════════════════╗',
        '║  ██████╗ ██████╗ ██████╗ ███████╗ ██████╗██╗  ██╗ █████╗ ████████╗  ║',
        '║ ██╔════╝██╔═══██╗██╔══██╗██╔════╝██╔════╝██║  ██║██╔══██╗╚══██╔══╝  ║',
        '║ ██║     ██║   ██║██║  ██║█████╗  ██║     ███████║███████║   ██║     ║',
        '║ ██║     ██║   ██║██║  ██║██╔══╝  ██║     ██╔══██║██╔══██║   ██║     ║',
        '║ ╚██████╗╚██████╔╝██████╔╝███████╗╚██████╗██║  ██║██║  ██║   ██║     ║',
        '║  ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝ ╚═════╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝     ║',
        '╠═════════════════════════════════════════════════════════════════════╣',
        '║            v27.01&github.com/m13479126638-a11y/code-chat             ║',
        '╚═════════════════════════════════════════════════════════════════════╝'
      ];

      /* 统一行宽，避免右侧边框错位 */
      var maxLen = 0;
      for (var i = 0; i < ASCII.length; i++) {
        if (ASCII[i].length > maxLen) maxLen = ASCII[i].length;
      }
      var rows = [];
      for (i = 0; i < ASCII.length; i++) {
        var s = ASCII[i];
        while (s.length < maxLen) s += ' ';
        rows.push(s);
      }
      var ROW_COUNT = rows.length;
      var COL_COUNT = maxLen;

      var BORDER_SET = '╔═╗║╚╝╠╣';
      var BLOCK_SET  = '█';

      /* ---------- 预计算字符 ---------- */
      var chars = [];
      for (var r = 0; r < ROW_COUNT; r++) {
        for (var c = 0; c < COL_COUNT; c++) {
          var ch = rows[r].charAt(c);
          if (ch === ' ') continue;
          chars.push({
            ch: ch,
            r: r,
            c: c,
            isBorder: BORDER_SET.indexOf(ch) >= 0,
            isBlock:  BLOCK_SET.indexOf(ch) >= 0,
            isVersion: r === 8,
            enterDelay: (r * 60 + c * 12) / 1000,
            flashStart: -99,
            flashUntil: -99
          });
        }
      }

      /* ---------- 尺寸 ---------- */
      var W = 0, H = 0, charW = 0, charH = 0, fontSize = 0;
      var originX = 0, originY = 0;
      var totalW = 0, totalH = 0;

      function measure() {
        var rect = host.getBoundingClientRect();
        var w = Math.round(rect.width);
        var h = Math.round(rect.height);
        if (w < 80 || h < 80) return false;

        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        var pw = Math.round(w * dpr);
        var ph = Math.round(h * dpr);
        if (w === W && h === H && canvas.width === pw && canvas.height === ph) return false;

        W = w; H = h;
        canvas.width = pw;
        canvas.height = ph;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

        var pad = 20;
        var availW = W - pad * 2;
        var availH = H - pad * 2;

        // 等宽字体字符宽高比约 0.6；行高约 fontSize * 1.15
        var aspect = 0.6;

        var cwByW = availW / COL_COUNT;
        var maxByHeight = (availH / ROW_COUNT) * aspect / 1.15;

        charW = Math.min(cwByW, maxByHeight);
        fontSize = charW / aspect;
        charH = fontSize * 1.15;

        totalW = charW * COL_COUNT;
        totalH = charH * ROW_COUNT;
        originX = (W - totalW) / 2;
        originY = (H - totalH) / 2;

        return true;
      }

      /* ---------- 动画状态 ---------- */
      var animT = 0;
      var lastFrame = 0;
      var rafId = 0;
      var paused = false;
      var visible = true;
      var done = false;
      var reduceMotion = false;
      try {
        reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      } catch (e) {}

      var SWEEP_INTERVAL = 4.2;
      var SWEEP_DURATION = 1.6;
      var SWEEP_WIDTH_RATIO = 0.12;

      var sweepActive = false;
      var sweepStart = -99;
      var nextSweep = 0.6;

      /* ---------- 主循环 ---------- */
      function frame(now) {
        rafId = requestAnimationFrame(frame);

        if (!lastFrame) lastFrame = now;
        var dt = (now - lastFrame) / 1000;
        lastFrame = now;
        if (dt > 0.1) dt = 0.1;

        animT += dt;

        // 扫光调度
        if (!sweepActive && animT >= nextSweep) {
          sweepActive = true;
          sweepStart = animT;
          nextSweep = animT + SWEEP_INTERVAL;
        }
        if (sweepActive && (animT - sweepStart) > SWEEP_DURATION) {
          sweepActive = false;
        }

        // 随机闪烁
        if (Math.random() < 0.14) {
          var n = 2 + Math.floor(Math.random() * 3);
          for (var k = 0; k < n; k++) {
            var pick = chars[Math.floor(Math.random() * chars.length)];
            pick.flashStart = animT;
            pick.flashUntil = animT + 0.36;
          }
        }

        draw(animT);
      }

      function draw(t) {
        ctx.clearRect(0, 0, W, H);

        ctx.font = fontSize + 'px ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, "Courier New", monospace';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';

        // 扫光位置
        var sweepPx = SWEEP_WIDTH_RATIO * totalW;
        var sweepX = -1e9;
        if (sweepActive) {
          var p = (t - sweepStart) / SWEEP_DURATION;
          if (p >= 0 && p <= 1) {
            sweepX = originX - sweepPx + p * (totalW + sweepPx * 2);
          }
        }

        // 边框呼吸
        var borderPulse = 0.5 + 0.5 * Math.sin(t * 1.3);

        var baseBlockR = 80, baseBlockG = 100, baseBlockB = 140;
        var baseLineR  = 100, baseLineG  = 116, baseLineB  = 139;
        var hotR = 200, hotG = 220, hotB = 255;

        for (var i = 0; i < chars.length; i++) {
          var c = chars[i];

          var enterP = (t - c.enterDelay) / 0.45;
          if (enterP <= 0) continue;
          if (enterP > 1) enterP = 1;
          var enterEase = 1 - Math.pow(1 - enterP, 3);

          var x = originX + c.c * charW;
          var y = originY + c.r * charH + charH / 2;

          var glow = 0;

          if (c.isBorder) glow += borderPulse * 0.22;

          if (sweepX > -1e8) {
            var dist = Math.abs(x - sweepX);
            if (dist < sweepPx * 2) {
              var sw = 1 - dist / (sweepPx * 2);
              if (sw < 0) sw = 0;
              glow += sw * 0.9;
            }
          }

          if (t < c.flashUntil) {
            var fp = (t - c.flashStart) / (c.flashUntil - c.flashStart);
            var fl = Math.sin(fp * Math.PI);
            glow += fl * 0.75;
          }

          if (glow > 1) glow = 1;

          var baseR = c.isBlock ? baseBlockR : baseLineR;
          var baseG = c.isBlock ? baseBlockG : baseLineG;
          var baseB = c.isBlock ? baseBlockB : baseLineB;

          var R = baseR + (hotR - baseR) * glow;
          var G = baseG + (hotG - baseG) * glow;
          var B = baseB + (hotB - baseB) * glow;

          var alpha = enterEase * (0.55 + glow * 0.45);
          if (c.isVersion) alpha *= 0.85;

          ctx.fillStyle = 'rgba(' + (R | 0) + ',' + (G | 0) + ',' + (B | 0) + ',' + alpha.toFixed(3) + ')';
          ctx.fillText(c.ch, x, y);
        }
      }

      function drawStatic() {
        ctx.clearRect(0, 0, W, H);

        ctx.font = fontSize + 'px ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, "Courier New", monospace';
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';

        for (var i = 0; i < chars.length; i++) {
          var c = chars[i];
          var x = originX + c.c * charW;
          var y = originY + c.r * charH + charH / 2;

          var R = c.isBlock ? 80 : 100;
          var G = c.isBlock ? 100 : 116;
          var B = c.isBlock ? 140 : 139;

          ctx.fillStyle = 'rgba(' + R + ',' + G + ',' + B + ',0.35)';
          ctx.fillText(c.ch, x, y);
        }
      }

      /* ---------- 调度 ---------- */
      function start() {
        if (rafId) return;
        lastFrame = 0;
        rafId = requestAnimationFrame(frame);
      }

      function stop() {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = 0;
        lastFrame = 0;
      }

      function updatePaused() {
        paused = document.hidden || !visible;
        if (paused) stop();
        else start();
      }

      function boot() {
        if (!measure()) return;
        if (reduceMotion || done) {
          drawStatic();
          return;
        }
        updatePaused();
      }

      var resizeTimer = 0;
      function onResize() {
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(function () {
          if (!measure()) return;
          if (reduceMotion || done) {
            drawStatic();
            return;
          }
          if (!rafId) updatePaused();
        }, 100);
      }

      /* ---------- 事件 ---------- */
      document.addEventListener('visibilitychange', updatePaused);

      // 结束等待时：动效熄灭
      window.addEventListener('waiting:exit', function () {
        done = true;
        document.body.classList.add('waiting-done');
        stop();
        drawStatic();
      });

      if ('ResizeObserver' in window) {
        new ResizeObserver(onResize).observe(host);
      } else {
        window.addEventListener('resize', onResize);
      }

      if ('IntersectionObserver' in window) {
        new IntersectionObserver(function (entries) {
          visible = entries[0].isIntersecting;
          updatePaused();
        }, { threshold: 0.01 }).observe(host);
      }

      boot();
    })();
    </script>
</body>
</html>
""";
}
