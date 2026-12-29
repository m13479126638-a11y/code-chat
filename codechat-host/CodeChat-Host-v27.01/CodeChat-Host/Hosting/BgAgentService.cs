using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Microsoft.Win32;

namespace CodeChat.Host;

/// <summary>
/// 后台常驻 Agent 运行器：由宿主拉起一个隐藏的 Edge/Chromium headless 页面，
/// 原样运行前端已有的 runRound/callLLM/ToolImpl 逻辑（不重写编排、提示词与工具协议）。
/// 该页面只属于宿主进程树，与用户打开的浏览器窗口无关：用户正常关闭浏览器、1 天不登录
/// 或点击退出注销都不会中断它；只有用户点击「停止」下发 stop 指令，或宿主停止/退出（Job Object）才终止。
/// 鉴权使用本次宿主启动随机生成的 HttpOnly Cookie（不开放给外部），但访问 Python 时注入用户 UID，
/// 因此读写的是发起任务的用户自己的会话与配置目录。
/// </summary>
internal sealed class BgAgentService : IDisposable
{
    private sealed class BgTask
    {
        public required string TaskRunId;
        public required string SessionId;
        public required string Uid;
        public string Status = "queued";
        public string Error = "";
        public long Rev;
        public DateTime StartedUtc = DateTime.UtcNow;
        public DateTime UpdatedUtc = DateTime.UtcNow;
        public int ResumeCount;
        public bool StopRequested;
        public string SnapshotJson = "{}";
        public string CommandJson = "";
        public string StartUserMsgId = "";
        public DateTime? FinishedUtc;
    }

    private readonly string _profileDir;
    private readonly object _sync = new();
    private readonly Dictionary<string, BgTask> _tasks = new();
    private readonly Queue<string> _commands = new();
    private readonly HashSet<string> _stopQueuedSessions = new();
    private Process? _browser;
    private NativeJobObject? _job;
    private string? _baseUrl;
    private string _lastRunnerId = "";
    private DateTime _lastRunnerPollUtc = DateTime.MinValue; // 主运行器最近心跳（轮询或推流）
    private DateTime _primaryLastSeenUtc = DateTime.MinValue;
    private bool _forceRunnerHandover;
    private readonly Dictionary<string, DateTime> _runnerLastSeen = new();
    private Timer? _watchdog;
    private bool _disposed;
    private string _currentUid = string.Empty;
    private string? _browserExe;

    private sealed class DeltaItem
    {
        public long Seq;
        public string Uid = "";
        public JsonElement Event; // 已 Clone 的 JsonElement，存取零重复序列化
    }
    private readonly List<DeltaItem> _deltas = new();
    private long _deltaSeq;
    private DateTime _lastClientPollUtc = DateTime.MinValue;

    private sealed class OrderedSseItem
    {
        public long Seq;
        public string Uid = "";
        public string Wire = ""; // 预组好的 SSE 帧字符串，写多客户端零重复序列化
    }
    private readonly List<OrderedSseItem> _ordered = new();
    private long _orderedSeq;
    private int _sseClients;
    private DateTime _lastSseEmptyUtc = DateTime.UtcNow;

    public string CookieName => "CodeChatBgRunner";
    // System 账户凭证：由 EXE 内嵌常量派生并固定编译进程序集（随 EXE 存储），不提供任何浏览器登录入口。
    public string Token { get; } = Sha256Hex("CodeChat.SystemAccount.v1|" + CodeChatCredential.Value);

    public BgAgentService(string cacheDirectory)
    {
        _profileDir = Path.Combine(cacheDirectory, "bg-browser");
        _currentUid = Sha256Hex("codechat-bg-default");
    }

    public bool IsRunnerCookie(string? value) =>
        !string.IsNullOrEmpty(value) && value.Length == Token.Length &&
        System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(value), Encoding.ASCII.GetBytes(Token));

    public string CurrentUid
    {
        get { lock (_sync) return _currentUid; }
    }

    private static string Sha256Hex(string s)
    {
        var bytes = System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(s));
        return Convert.ToHexString(bytes).ToLowerInvariant();
    }

    public (string TaskRunId, string Status, bool Created) EnqueueStart(string baseUrl, string sessionId, string uid, JsonElement body)
    {
        var taskRunId = Guid.NewGuid().ToString("N");
        string statusOut = "queued";
        // 同一 session 已有运行中的任务时不重复启动，返回已有 taskRunId
        lock (_sync)
        {
            string newUserMsgId = "";
            bool answeredInBody = false;
            try
            {
                if (body.TryGetProperty("session", out var se0) && se0.TryGetProperty("log", out var lg0) && lg0.ValueKind == JsonValueKind.Array)
                {
                    var arr = lg0.EnumerateArray().ToArray();
                    for (int i = 0; i < arr.Length; i++)
                    {
                        var e = arr[i];
                        if (e.TryGetProperty("speaker", out var sp) && sp.GetString() == "user")
                        {
                            if (e.TryGetProperty("id", out var idEl2)) newUserMsgId = idEl2.GetString() ?? "";
                            answeredInBody = false;
                            for (int j = i + 1; j < arr.Length; j++)
                            {
                                var spk = arr[j].TryGetProperty("speaker", out var s2) ? s2.GetString() : "";
                                if (spk != "user" && spk != "__sys" && !string.IsNullOrEmpty(spk)) { answeredInBody = true; break; }
                            }
                        }
                    }
                }
            }
            catch { }
            var force = body.TryGetProperty("force", out var fEl) && fEl.ValueKind == JsonValueKind.True;
            var nowStart = DateTime.UtcNow;
            foreach (var t in _tasks.Values)
            {
                if (t.SessionId == sessionId && t.Status is "running" or "queued" or "stopping")
                {
                    statusOut = t.Status;
                    return (t.TaskRunId, statusOut, false);
                }
            }
            foreach (var t in _tasks.Values)
            {
                if (t.SessionId != sessionId) continue;
                if (force || newUserMsgId.Length == 0 || t.StartUserMsgId != newUserMsgId) continue;
                // 同一条用户消息已完成：
                // 1) 请求方带来的旧快照里该用户消息后还没有任何 AI 答复（重试/旧快照重放/过期合并触发）→ 永久幂等忽略，永不重答；
                // 2) 请求方已包含上一轮完整答复（用户在完成后主动再点「进行一轮」继续）→ 放行；仅保留 8 秒内防双击连点保护。
                var finishedAgo = t.FinishedUtc.HasValue ? (nowStart - t.FinishedUtc.Value).TotalSeconds : 999999;
                if (t.Status == "done" && (!answeredInBody || finishedAgo < 8))
                {
                    statusOut = t.Status;
                    Console.WriteLine($"[BgStart] 忽略重复启动（该用户消息已完成） session={sessionId} userMsg={newUserMsgId}");
                    return (t.TaskRunId, statusOut, false);
                }
                if (t.Status != "done" && t.FinishedUtc.HasValue && finishedAgo < 8)
                {
                    statusOut = t.Status;
                    return (t.TaskRunId, statusOut, false);
                }
            }
            _baseUrl = baseUrl;
            if (uid.Length == 64) _currentUid = uid;
            static JsonNode AsNode(JsonElement el) => el.ValueKind == JsonValueKind.Object || el.ValueKind == JsonValueKind.Array || el.ValueKind == JsonValueKind.String || el.ValueKind == JsonValueKind.Number || el.ValueKind == JsonValueKind.True || el.ValueKind == JsonValueKind.False ? JsonNode.Parse(el.GetRawText())! : new JsonObject();
            var sessionNode = body.TryGetProperty("session", out var sEl) ? AsNode(sEl) : new JsonObject();
            var cmdObj = new JsonObject
            {
                ["type"] = "start",
                ["taskRunId"] = taskRunId,
                ["force"] = force,
                ["session"] = sessionNode.DeepClone(),
                ["providers"] = body.TryGetProperty("providers", out var pEl) ? AsNode(pEl) : new JsonObject(),
                ["settings"] = body.TryGetProperty("settings", out var stEl) ? AsNode(stEl) : new JsonObject(),
                ["agentTools"] = body.TryGetProperty("agentTools", out var atEl) ? AsNode(atEl) : new JsonObject(),
                ["account"] = body.TryGetProperty("account", out var aEl) ? AsNode(aEl) : new JsonObject(),
            };
            var task = new BgTask
            {
                TaskRunId = taskRunId,
                SessionId = sessionId,
                Uid = uid,
                Status = "queued",
                StartUserMsgId = newUserMsgId,
                SnapshotJson = sessionNode.ToJsonString(),
                CommandJson = cmdObj.ToJsonString(),
            };
            _tasks[taskRunId] = task;
            _commands.Enqueue(cmdObj.ToJsonString());
            statusOut = "queued";
            Console.WriteLine($"[BgStart] 新建后台任务 session={sessionId} run={taskRunId[..8]} userMsg={newUserMsgId}");
        }
        EnsureBrowserRunning();
        StartWatchdog();
        return (taskRunId, statusOut, true);
    }

    public void EnqueueStop(string? sessionId, string? uid)
    {
        lock (_sync)
        {
            var seen = new HashSet<string>();
            foreach (var t in _tasks.Values)
            {
                if (t.Status is not ("running" or "queued" or "stopping")) continue;
                if (!string.IsNullOrEmpty(sessionId) && t.SessionId != sessionId) continue;
                if (!string.IsNullOrEmpty(uid) && t.Uid != uid) continue;
                t.StopRequested = true;
                t.Status = "stopping";
                t.UpdatedUtc = DateTime.UtcNow;
                if (seen.Add(t.SessionId) && _stopQueuedSessions.Add(t.SessionId))
                {
                    var cmd = new JsonObject { ["type"] = "stop", ["sessionId"] = t.SessionId }.ToJsonString();
                    _commands.Enqueue(cmd);
                }
            }
        }
        EnsureBrowserRunning();
    }

    public string RunnerPoll(string bodyJson)
    {
        lock (_sync)
        {
            using var doc = JsonDocument.Parse(bodyJson);
            var root = doc.RootElement;
            var runnerId = root.TryGetProperty("runnerId", out var rid) ? rid.GetString() ?? "" : "";
            var nowUtc = DateTime.UtcNow;
            if (runnerId.Length > 0) _runnerLastSeen[runnerId] = nowUtc;
            if (_runnerLastSeen.Count > 16)
            {
                foreach (var kv in _runnerLastSeen.Where(kv => (nowUtc - kv.Value).TotalMinutes > 5).Select(kv => kv.Key).ToArray())
                    _runnerLastSeen.Remove(kv);
            }

            // 单主运行器租约：同一时刻只允许一个 runnerId 拉取命令与上报任务状态。
            // 原主运行器 15s 内仍有轮询/推流时，任何第二运行器页面都视为冗余副本，不接管任务也不下发命令，杜绝双跑重答。
            bool isPrimary = false, didFailover = false;
            if (runnerId.Length > 0)
            {
                if (_lastRunnerId.Length == 0)
                {
                    _lastRunnerId = runnerId;
                    isPrimary = true;
                }
                else if (runnerId == _lastRunnerId)
                {
                    isPrimary = true;
                }
                else if (_forceRunnerHandover || _primaryLastSeenUtc == DateTime.MinValue || (nowUtc - _primaryLastSeenUtc).TotalSeconds > 15)
                {
                    didFailover = true;
                    _forceRunnerHandover = false;
                    _lastRunnerId = runnerId;
                    isPrimary = true;
                    Console.WriteLine($"[BgRunner] 主运行器失联，租约移交给新实例 ({runnerId[..Math.Min(8, runnerId.Length)]})");
                }
            }
            if (isPrimary)
            {
                _primaryLastSeenUtc = nowUtc;
                _lastRunnerPollUtc = nowUtc;
            }
            else
            {
                // 非主运行器：不消费队列、不合并状态，并通知其本地停止派发新任务
                return new JsonObject { ["success"] = true, ["activeRunner"] = false, ["viewersActive"] = ViewersActiveLocked(), ["commands"] = new JsonArray() }.ToJsonString();
            }

            if (didFailover)
            {
                // 原主运行器已确认失联：用最后一次快照恢复未手动停止的任务；只入队一次
                foreach (var t in _tasks.Values.ToArray())
                {
                    if (t.StopRequested || t.Status is not ("running" or "stopping")) continue;
                    if (t.ResumeCount >= 5) { t.Status = "error"; t.Error = "Runner restarted too many times."; continue; }
                    t.ResumeCount++;
                    t.Status = "queued";
                    t.CommandJson = RebuildStartCommand(t.CommandJson, t.SnapshotJson, t.TaskRunId);
                    _commands.Enqueue(t.CommandJson);
                    _stopQueuedSessions.Remove(t.SessionId);
                }
            }

            var runningUid = string.Empty;
            if (root.TryGetProperty("states", out var states) && states.ValueKind == JsonValueKind.Array)
            {
                foreach (var st in states.EnumerateArray())
                {
                    var id = st.TryGetProperty("taskRunId", out var idEl) ? idEl.GetString() : null;
                    if (id is null || !_tasks.TryGetValue(id, out var t)) continue;
                    var status = st.TryGetProperty("status", out var stEl) ? stEl.GetString() ?? t.Status : t.Status;
                    // 手动停止后不被运行器迟到的 running 状态覆盖
                    if (!(t.StopRequested && status == "running")) t.Status = status;
                    t.Error = st.TryGetProperty("error", out var er) ? er.GetString() ?? "" : "";
                    t.Rev = st.TryGetProperty("rev", out var rv) && rv.ValueKind == JsonValueKind.Number ? rv.GetInt64() : t.Rev;
                    t.UpdatedUtc = DateTime.UtcNow;
                    if (t.Status == "running" && !t.StopRequested && runningUid.Length == 0) runningUid = t.Uid;
                    if (root.TryGetProperty("snapshots", out var snaps) && snaps.ValueKind == JsonValueKind.Object &&
                        snaps.TryGetProperty(id, out var snapEl))
                        t.SnapshotJson = snapEl.GetRawText();
                }
            }
            if (runningUid.Length > 0) _currentUid = runningUid;
            else
            {
                var anyActive = _tasks.Values.LastOrDefault(t => t.Status is "running" or "queued" or "stopping");
                if (anyActive is not null) _currentUid = anyActive.Uid;
            }

            var arr = new JsonArray();
            while (_commands.Count > 0)
            {
                var cmd = _commands.Dequeue();
                var node = JsonNode.Parse(cmd);
                if (node is JsonObject obj) obj.Remove("__internal");
                arr.Add(node);
            }
            _stopQueuedSessions.Clear();
            return new JsonObject { ["success"] = true, ["activeRunner"] = true, ["viewersActive"] = ViewersActiveLocked(), ["commands"] = arr }.ToJsonString();
        }
    }

    // 客户端（真实用户浏览器）是否有响应：连续 30s 无客户端轮询响应则视为无客户端在线，自动降为正常频率。
    public bool HasActiveClientLocked() => (DateTime.UtcNow - _lastClientPollUtc).TotalSeconds < 30;

    public string PushRunnerDeltas(string bodyJson)
    {
        lock (_sync)
        {
            using var doc = JsonDocument.Parse(bodyJson);
            if (!doc.RootElement.TryGetProperty("events", out var evs) || evs.ValueKind != JsonValueKind.Array)
                return new JsonObject { ["success"] = false, ["clientActive"] = HasActiveClientLocked() }.ToJsonString();
            int count = 0;
            foreach (var ev in evs.EnumerateArray())
            {
                if (ev.ValueKind != JsonValueKind.Object) continue;
                var sid = ev.TryGetProperty("sessionId", out var se) && se.ValueKind == JsonValueKind.String ? se.GetString() ?? "" : "";
                if (sid.Length == 0) continue;
                var t = _tasks.Values.LastOrDefault(x => x.SessionId == sid);
                if (t is null) continue;
                var seq = ++_deltaSeq;
                _deltas.Add(new DeltaItem { Seq = seq, Uid = t.Uid, Event = ev.Clone() });
                count++;
            }
            if (_deltas.Count > 8000) _deltas.RemoveRange(0, _deltas.Count - 5000);
            return new JsonObject { ["success"] = true, ["accepted"] = count, ["latestSeq"] = _deltaSeq, ["clientActive"] = HasActiveClientLocked() }.ToJsonString();
        }
    }

    // 50ms 高频状态轮询：立即返回（不做长轮询等待），锁内从尾部倒查新条目，空响应几乎零分配。
    public string PollDeltasJson(string uid, long after)
    {
        lock (_sync)
        {
            _lastClientPollUtc = DateTime.UtcNow; // 客户端有响应 -> 刷新活跃时间
            var latest = _deltaSeq;
            var nextSeq = latest;
            bool reset = false;
            var list = new List<JsonElement>();
            if (after <= 0)
            {
                return JsonSerializer.Serialize(new { success = true, bootstrap = true, reset = false, nextSeq = latest, events = Array.Empty<JsonElement>() });
            }
            long minSeq = _deltas.Count > 0 ? _deltas[0].Seq : latest + 1;
            if (after < minSeq - 1)
            {
                reset = true;
                nextSeq = latest;
            }
            else
            {
                // 倒序收集后反转：只访问 after 之后的元素，空轮询 O(1)
                for (int i = _deltas.Count - 1; i >= 0; i--)
                {
                    var d = _deltas[i];
                    if (d.Seq <= after) break;
                    if (!d.Uid.Equals(uid, StringComparison.Ordinal)) continue;
                    list.Add(d.Event);
                    if (list.Count >= 600) break;
                }
                list.Reverse();
            }
            return JsonSerializer.Serialize(new { success = true, bootstrap = false, reset, nextSeq, events = list });
        }
    }

    // ===== 单一有序事件流总线（单写者运行器 -> 宿主有序缓冲 -> 多浏览器 SSE 视图） =====
    private bool ViewersActiveLocked() => _sseClients > 0 || (DateTime.UtcNow - _lastSseEmptyUtc).TotalSeconds < 30;

    private long AppendOrderedLocked(string uid, string type, JsonNode payloadNode)
    {
        var seq = ++_orderedSeq;
        var env = new JsonObject { ["seq"] = seq, ["type"] = type, ["data"] = payloadNode };
        _ordered.Add(new OrderedSseItem { Seq = seq, Uid = uid, Wire = "id: " + seq + "\ndata: " + env.ToJsonString() + "\n\n" });
        return seq;
    }

    public string PushRunnerStream(string bodyJson)
    {
        lock (_sync)
        {
            using var doc = JsonDocument.Parse(bodyJson);
            var root = doc.RootElement;
            var runnerId = root.TryGetProperty("runnerId", out var rid) && rid.ValueKind == JsonValueKind.String ? rid.GetString() ?? "" : "";
            var nowUtc = DateTime.UtcNow;
            if (runnerId.Length > 0) _runnerLastSeen[runnerId] = nowUtc;
            // 携带 runnerId 的非主运行器：拒绝写入事件流与更新任务状态，杜绝冗余实例重放/覆盖会话
            if (runnerId.Length > 0 && _lastRunnerId.Length > 0 && runnerId != _lastRunnerId)
                return new JsonObject { ["success"] = false, ["activeRunner"] = false, ["viewersActive"] = ViewersActiveLocked(), ["latestSeq"] = _orderedSeq }.ToJsonString();
            _lastRunnerPollUtc = nowUtc; // 流式事件推送本身即证明运行器存活，避免误判超时重启重跑
            if (_primaryLastSeenUtc == DateTime.MinValue || runnerId == _lastRunnerId || _lastRunnerId.Length == 0) _primaryLastSeenUtc = nowUtc;
            if (doc.RootElement.TryGetProperty("items", out var items) && items.ValueKind == JsonValueKind.Array)
            {
                foreach (var it in items.EnumerateArray())
                {
                  try
                  {
                    if (it.ValueKind != JsonValueKind.Object) continue;
                    var sid = it.TryGetProperty("sessionId", out var se) && se.ValueKind == JsonValueKind.String ? se.GetString() ?? "" : "";
                    var type = it.TryGetProperty("type", out var te) && te.ValueKind == JsonValueKind.String ? te.GetString() ?? "" : "";
                    if (sid.Length == 0 || type.Length == 0) continue;
                    var t = _tasks.Values.LastOrDefault(x => x.SessionId == sid);
                    string uid = (t != null && t.Uid.Length == 64) ? t.Uid : (_currentUid.Length == 64 ? _currentUid : "");
                    if (uid.Length != 64) continue;
                    JsonNode payload = it.TryGetProperty("payload", out var pe) && pe.ValueKind == JsonValueKind.Object
                        ? JsonNode.Parse(pe.GetRawText())! : new JsonObject();
                    if (payload is JsonObject payloadObj) payloadObj["sessionId"] = sid;

                    if (type is "task_start" or "state" or "round_done" && payload["session"] is JsonObject sessNode)
                    {
                        var sj = sessNode.ToJsonString();
                        if (t != null)
                        {
                            t.SnapshotJson = sj;
                            t.Rev = DateTime.UtcNow.Ticks;
                            t.UpdatedUtc = DateTime.UtcNow;
                            if (type == "task_start") { if (!t.StopRequested) t.Status = "running"; }
                            else if (type == "round_done")
                            {
                                var stStr = payload["status"]?.GetValue<string>() ?? "done";
                                t.Status = t.StopRequested && stStr == "running" ? "stopping" : stStr;
                                t.FinishedUtc = DateTime.UtcNow;
                            }
                        }
                    }
                    AppendOrderedLocked(uid, type, payload);
                  }
                  catch (Exception ex)
                  {
                      try { Console.WriteLine("[BgStream] item error: " + ex.Message); } catch { }
                  }
                }
            }
            if (_ordered.Count > 8000) _ordered.RemoveRange(0, _ordered.Count - 5000);
            return new JsonObject { ["success"] = true, ["viewersActive"] = ViewersActiveLocked(), ["latestSeq"] = _orderedSeq }.ToJsonString();
        }
    }

    private long MinSeqLocked() => _ordered.Count > 0 ? _ordered[0].Seq : _orderedSeq + 1;

    // 返回在锁内生成并放入有序流中的实时会话快照事件序号（首次打开或游标过旧时作为基线）
    private long AppendLiveSnapshotEventLocked(string uid)
    {
        var sessionsArr = new JsonArray();
        var statesArr = new JsonArray();
        foreach (var g in _tasks.Values.Where(x => x.Uid == uid).GroupBy(x => x.SessionId))
        {
            var t = g.OrderByDescending(x => x.StartedUtc).First();
            bool active = g.Any(x => x.Status is "running" or "queued" or "stopping");
            var activeT = g.Where(x => x.Status is "running" or "queued" or "stopping").OrderByDescending(x => x.StartedUtc).FirstOrDefault() ?? t;
            try
            {
                var node = JsonNode.Parse(activeT.SnapshotJson);
                if (node is JsonObject) sessionsArr.Add(node);
            }
            catch { }
            statesArr.Add(new JsonObject { ["sessionId"] = g.Key, ["running"] = active, ["status"] = activeT.Status, ["error"] = activeT.Error });
        }
        return AppendOrderedLocked(uid, "live_snapshot", new JsonObject { ["sessions"] = sessionsArr, ["states"] = statesArr });
    }

    public void SseConnected()
    {
        lock (_sync) _sseClients++;
    }

    public void SseDisconnected()
    {
        lock (_sync)
        {
            if (_sseClients > 0) _sseClients--;
            if (_sseClients == 0) _lastSseEmptyUtc = DateTime.UtcNow;
        }
    }

    public long InitSseCursor(string uid, long lastEventId)
    {
        lock (_sync)
        {
            if (lastEventId <= 0 || lastEventId < MinSeqLocked() - 1)
                return AppendLiveSnapshotEventLocked(uid) - 1;
            return lastEventId;
        }
    }

    public List<string> TakeSseBatch(string uid, ref long cursor)
    {
        lock (_sync)
        {
            if (cursor < MinSeqLocked() - 1)
            {
                // 客户端掉队超出缓冲区：插入新实时快照作为新基线
                cursor = AppendLiveSnapshotEventLocked(uid) - 1;
            }
            var wires = new List<string>();
            long last = cursor;
            foreach (var item in _ordered)
            {
                if (item.Seq <= cursor) continue;
                if (item.Uid != uid) continue;
                wires.Add(item.Wire);
                last = item.Seq;
                if (wires.Count >= 300) break;
            }
            cursor = last;
            return wires;
        }
    }

    public bool EnqueueUserMessage(string sessionId, string text)
    {
        lock (_sync)
        {
            var t = _tasks.Values.LastOrDefault(x => x.SessionId == sessionId && x.Status is "running" or "queued" or "stopping");
            if (t is null) return false;
            _commands.Enqueue(new JsonObject { ["type"] = "user_msg", ["sessionId"] = sessionId, ["text"] = text }.ToJsonString());
            return true;
        }
    }

    private static string RebuildStartCommand(string oldCmd, string snapshotJson, string taskRunId)
    {
        var node = JsonNode.Parse(oldCmd) as JsonObject ?? new JsonObject();
        node["type"] = "start";
        node["taskRunId"] = taskRunId;
        node["session"] = JsonNode.Parse(snapshotJson);
        node["force"] = false; // 崩溃恢复允许清理当前轮半截草稿后重跑
        return node.ToJsonString();
    }

    public string StatusJson(string? filterUid)
    {
        object[] list;
        lock (_sync)
        {
            var now = DateTime.UtcNow;
            list = _tasks.Values
                .Where(t => string.IsNullOrEmpty(filterUid) || t.Uid == filterUid)
                .OrderByDescending(t => t.StartedUtc)
                .Take(20)
                .Select(t =>
                {
                    JsonElement? sess = null;
                    try { sess = JsonDocument.Parse(t.SnapshotJson).RootElement.Clone(); } catch { }
                    var running = t.Status is "running" or "queued" or "stopping";
                    return new
                    {
                        taskRunId = t.TaskRunId,
                        sessionId = t.SessionId,
                        status = t.Status,
                        running,
                        error = t.Error,
                        rev = t.Rev,
                        ageSeconds = (int)(now - t.UpdatedUtc).TotalSeconds,
                        session = sess,
                    };
                }).ToArray();
        }
        return JsonSerializer.Serialize(new { success = true, tasks = list });
    }

    private void StartWatchdog()
    {
        if (_watchdog is not null) return;
        _watchdog = new Timer(_ =>
        {
            var needRestart = false;
            try
            {
                if (_disposed) return;
                lock (_sync)
                {
                    var now = DateTime.UtcNow;
                    var hasActive = _tasks.Values.Any(t => t.Status is "running" or "queued");
                    if (!hasActive || string.IsNullOrEmpty(_baseUrl)) return;
                    var browserDead = _browser is null || _browser.HasExited;
                    // Windows 上启动器句柄可能提前退出，但真实 Chromium 仍在正常心跳/推流：只要 20s 内有主运行器活动就不重启，避免拉第二个运行器
                    var primaryAlive = _primaryLastSeenUtc != DateTime.MinValue && (now - _primaryLastSeenUtc).TotalSeconds < 20;
                    if (browserDead && primaryAlive) return;
                    var pollStale = _lastRunnerPollUtc != DateTime.MinValue && (now - _lastRunnerPollUtc).TotalSeconds > 60;
                    if (!browserDead && !pollStale) return;
                    if (pollStale && _primaryLastSeenUtc != DateTime.MinValue && (now - _primaryLastSeenUtc).TotalSeconds < 20) return;
                    try { if (_browser is { HasExited: false }) _browser.Kill(true); } catch { }
                    _browser = null;
                    _job?.Dispose(); _job = null;
                    _forceRunnerHandover = true; // 已主动终止旧浏览器，下一实例轮询立即接管租约并恢复中断任务
                    needRestart = true;
                }
            }
            catch { }
            if (needRestart)
            {
                try { EnsureBrowserRunning(); } catch { }
            }
        }, null, TimeSpan.FromSeconds(10), TimeSpan.FromSeconds(10));
    }

    private void EnsureBrowserRunning()
    {
        lock (_sync)
        {
            if (_disposed) return;
            if (_browser is { HasExited: false }) return;
            if (_primaryLastSeenUtc != DateTime.MinValue && (DateTime.UtcNow - _primaryLastSeenUtc).TotalSeconds < 20 &&
                _tasks.Values.Any(t => t.Status is "running" or "queued" or "stopping"))
            {
                // 启动器句柄退出但真实运行器仍在活跃工作：直接复用，绝不再拉第二个运行器实例
                return;
            }
            var baseUrl = _baseUrl;
            if (string.IsNullOrEmpty(baseUrl)) return;
            var exe = ResolveBrowserExecutable();
            if (exe is null)
            {
                ConsoleUi.Warn("未找到可用于后台 Agent 运行器的 Edge/Chrome 浏览器，后台托管不可用。");
                foreach (var t in _tasks.Values.Where(x => x.Status == "queued")) { t.Status = "error"; t.Error = "Edge/Chrome executable not found for background runner."; }
                return;
            }
            Directory.CreateDirectory(_profileDir);
            /* 每次启动独立 profile 子目录：防止上次异常退出后 Chromium 未退净时新实例被单实例锁并入旧进程产生双运行器标签 */
            var launchProfileDir = Path.Combine(_profileDir, "run-" + Guid.NewGuid().ToString("N")[..10]);
            try
            {
                foreach (var oldDir in Directory.GetDirectories(_profileDir, "run-*"))
                {
                    try { if (Directory.GetCreationTimeUtc(oldDir) < DateTime.UtcNow.AddMinutes(-1)) Directory.Delete(oldDir, true); } catch { }
                }
            }
            catch { }
            Directory.CreateDirectory(launchProfileDir);
            var target = baseUrl.TrimEnd('/') + "/host/bg-runner?k=" + Token;
            var psi = new ProcessStartInfo
            {
                FileName = exe,
                Arguments = BuildBrowserArgs(launchProfileDir, target),
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = false,
                RedirectStandardError = false,
            };
            try
            {
                _job?.Dispose(); _job = null;
                _browser = new Process { StartInfo = psi, EnableRaisingEvents = false };
                _browser.Start();
                _job = NativeJobObject.CreateAndAssign(_browser, "CodeChat-bg-" + Token[..8]);
                _lastRunnerPollUtc = DateTime.UtcNow;
                ConsoleUi.Ok("后台 Agent 运行器已启动（隐藏窗口，随宿主生命周期运行；关闭其他浏览器窗口不影响它）。");
            }
            catch (Exception ex)
            {
                ConsoleUi.Error("后台 Agent 运行器启动失败：" + ex.Message);
                _browser = null;
            }
        }
    }

    private static string BuildBrowserArgs(string profileDir, string url)
    {
        var sb = new StringBuilder();
        sb.Append("--headless=new --disable-gpu --no-first-run --no-default-browser-check ");
        sb.Append("--disable-background-timer-throttling --disable-backgrounding-occluded-windows --disable-renderer-backgrounding ");
        sb.Append("--disable-features=CalculateNativeWinOcclusion,BackForwardCache --disable-extensions --disable-sync --disable-background-networking --disable-component-update --disable-default-apps --no-pings ");
        sb.Append("--window-size=1280,900 --user-data-dir=\"").Append(profileDir).Append("\" ");
        if (!OperatingSystem.IsWindows()) sb.Append("--no-sandbox --disable-dev-shm-usage ");
        sb.Append("\"").Append(url).Append("\"");
        return sb.ToString();
    }

    private string? ResolveBrowserExecutable()
    {
        if (_browserExe is not null && File.Exists(_browserExe)) return _browserExe;
        var envExe = Environment.GetEnvironmentVariable("CODECHAT_BG_BROWSER");
        if (!string.IsNullOrEmpty(envExe) && File.Exists(envExe)) { _browserExe = envExe; return envExe; }

        var candidates = new List<string>();
        if (OperatingSystem.IsWindows())
        {
            foreach (var root in new[]
            {
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86),
                Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            }.Where(x => !string.IsNullOrEmpty(x)).Distinct())
            {
                candidates.Add(Path.Combine(root, "Microsoft", "Edge", "Application", "msedge.exe"));
                candidates.Add(Path.Combine(root, "Google", "Chrome", "Application", "chrome.exe"));
            }
            foreach (var keyPath in new[] { @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\msedge.exe", @"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe" })
            {
                try
                {
                    using var key = Registry.LocalMachine.OpenSubKey(keyPath);
                    var v = key?.GetValue(null) as string;
                    if (!string.IsNullOrEmpty(v)) candidates.Insert(0, v);
                }
                catch { }
            }
        }
        else
        {
            candidates.AddRange(new[] { "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome", "/opt/ms-playwright/chromium-1234/chrome-linux64/chrome" });
        }
        foreach (var c in candidates)
            if (!string.IsNullOrEmpty(c) && File.Exists(c)) { _browserExe = c; return c; }
        return null;
    }

    public async Task StopAsync()
    {
        Process? proc;
        lock (_sync)
        {
            _disposed = true;
            _watchdog?.Dispose(); _watchdog = null;
            proc = _browser; _browser = null;
            _tasks.Clear(); _commands.Clear();
        }
        try { if (proc is { HasExited: false }) proc.Kill(true); } catch { }
        lock (_sync) { try { _job?.Dispose(); } catch { } _job = null; }
        if (proc is not null)
        {
            try { await proc.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5)); } catch { }
            proc.Dispose();
        }
    }

    public void Dispose()
    {
        try { StopAsync().GetAwaiter().GetResult(); } catch { }
    }

    public static string RunnerScript =>
        """
        (function () {
            if (!window.BG_RUNNER) return;
            window.alert = function () {};
            window.confirm = function () { return true; };
            coverActive = false;
            var cov = document.getElementById('coverStage');
            if (cov) cov.style.display = 'none';
            document.body.classList.remove('mousefx');

            var RUNNER_ID = 'r' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
            var isPrimaryRunner = false;
            var tasks = {};       // taskRunId -> state
            var queue = [];       // taskRunId FIFO
            var pumping = false, polling = false, runningTaskId = '';

            function sigOf(ss) {
                if (!ss) return '';
                var last = (ss.log && ss.log.length) ? ss.log[ss.log.length - 1] : {};
                return (ss.log ? ss.log.length : 0) + ':' + (last.text || '').length + ':' + (last._content || '').length +
                    ':' + (last._thinking || '').length + ':' + (ss.scratch || '').length + ':' + (ss.currentRound || 0);
            }

            function snapshotOf(ss) {
                try { return cleanSessionForSync(ss); }
                catch (e) { try { return JSON.parse(JSON.stringify(ss)); } catch (e2) { return {}; } }
            }
            // 给前端 UI 的实时快照：保留 _streaming/_done/_content，并把流式正文同步到 text，
            // 避免前端拿到 text 为空且剥离了流式字段的快照导致正在回答的气泡消失。
            // 落盘到 Python 仍用 snapshotOf（cleanSessionForSync），磁盘格式保持干净。
            function uiSnapshotOf(ss) {
                try {
                    var clean = cleanSessionForSync(ss);
                    if (clean.log && ss.log) {
                        for (var i = 0; i < clean.log.length && i < ss.log.length; i++) {
                            var src = ss.log[i], dst = clean.log[i];
                            if (!src || !dst) continue;
                            if (src._streaming) {
                                dst._streaming = true;
                                dst._done = false;
                                dst._content = String(src._content || '');
                                dst.text = String(src._content || src.text || '');
                            }
                        }
                    }
                    return clean;
                } catch (e) { return snapshotOf(ss); }
            }

            function uiEntryClean(src) {
                var dst = JSON.parse(JSON.stringify(src, function (k, v) { return AD_TRANSIENT.indexOf(k) >= 0 ? undefined : v; }));
                if (src._streaming) {
                    dst._streaming = true; dst._done = false;
                    dst._content = String(src._content || '');
                    dst.text = String(src._content || src.text || '');
                }
                return dst;
            }

            // ===== 实时流式增量通道：LLM 每出一个 chunk 立即进入队列，每 35ms 批量推送给宿主（不依赖 1.5s 快照） =====
            var evQueue = [], evSending = false, viewersActive = true, lastEvFlushTs = 0, evFlushTimer = null;
            function scheduleEvFlush() {
                if (evSending || !evQueue.length) return;
                var now = Date.now();
                if (!viewersActive && now - lastEvFlushTs < 500) {
                    if (!evFlushTimer) evFlushTimer = setTimeout(function () { evFlushTimer = null; flushStreamEvents(false); }, 500 - (now - lastEvFlushTs));
                    return;
                }
                if (!evFlushTimer) {
                    var delay = viewersActive ? 20 : 500; // 有观看客户端最多每 20ms 一批（最快 50 批/秒），无客户端降为 500ms
                    evFlushTimer = setTimeout(function () { evFlushTimer = null; flushStreamEvents(false); }, delay);
                }
            }
            function flushStreamEvents(force) {
                if (evSending || !evQueue.length) return;
                if (!force && !viewersActive && Date.now() - lastEvFlushTs < 500) return;
                lastEvFlushTs = Date.now();
                evSending = true;
                var batch = evQueue.splice(0, 600);
                fetch('/host/bg-agent/push-stream', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ runnerId: RUNNER_ID, items: batch })
                }).then(function (r) { return r.ok ? r.json() : null; })
                  .then(function (d) {
                      if (d && d.activeRunner === false) { isPrimaryRunner = false; queue = []; }
                      if (d && typeof d.viewersActive === 'boolean') {
                          var was = viewersActive; viewersActive = d.viewersActive;
                          if (!was && viewersActive && evQueue.length) scheduleEvFlush();
                      }
                  }).catch(function () {}).finally(function () { evSending = false; if (evQueue.length) scheduleEvFlush(); });
            }
            setInterval(function () { flushStreamEvents(false); }, 120);

            function emitEv(type, sid, payloadObj) {
                var last = evQueue.length ? evQueue[evQueue.length - 1] : null;
                if ((type === 'c' || type === 'r') && last && last.type === type && last.sessionId === sid && last.payload.id === payloadObj.id) {
                    last.payload.t += payloadObj.t; last.payload.pos = payloadObj.pos;
                } else evQueue.push({ sessionId: sid, type: type, payload: payloadObj });
                if (evQueue.length > 8000) evQueue.splice(0, evQueue.length - 4000);
                scheduleEvFlush();
            }

            if (typeof window.callLLM === 'function' && !window._bgStreamHooked) {
                window._bgStreamHooked = true;
                var _origCallLLM = window.callLLM;
                window.callLLM = function (provider, model, messages, maxTokens, temperature, thinking, stream, onChunk, onReasoning, onUsage, nativeOptions) {
                    var st = (runningTaskId && tasks[runningTaskId]) ? tasks[runningTaskId] : null;
                    if (!st || !st.ss || !st.ss.log) return _origCallLLM.apply(this, arguments);
                    var activeEntry = null;
                    for (var i = st.ss.log.length - 1; i >= 0; i--) {
                        if (st.ss.log[i] && st.ss.log[i]._streaming) { activeEntry = st.ss.log[i]; break; }
                    }
                    if (!activeEntry) return _origCallLLM.apply(this, arguments);
                    var sid = st.sessionId, eid = activeEntry.id;
                    emitEv('entry', sid, { entry: uiEntryClean(activeEntry) });
                    var wc = function (c) {
                        if (typeof onChunk === 'function') onChunk(c);
                        if (c !== undefined && c !== null && String(c).length) {
                            emitEv('c', sid, { id: eid, t: String(c), pos: String(activeEntry._content || '').length });
                        }
                    };
                    var wr = function (r) {
                        if (typeof onReasoning === 'function') onReasoning(r);
                        if (r !== undefined && r !== null && String(r).length) {
                            emitEv('r', sid, { id: eid, t: String(r), pos: String(activeEntry._thinking || '').length });
                        }
                    };
                    var done = function () {
                        var target = null;
                        for (var j = 0; j < st.ss.log.length; j++) if (st.ss.log[j] && st.ss.log[j].id === eid) { target = st.ss.log[j]; break; }
                        if (target) emitEv('entry_end', sid, { id: eid, entry: uiEntryClean(target) });
                        flushStreamEvents(true);
                    };
                    return _origCallLLM.call(this, provider, model, messages, maxTokens, temperature, thinking, stream, wc, wr, onUsage, nativeOptions)
                        .then(function (res) { done(); return res; }, function (err) { done(); throw err; });
                };
            }

            // 工具状态变化 + 低频实时快照基线（2s 一次，既保证新视图随时拿全量，也同步 C# 恢复缓存）
            var lastStateBeacon = 0;
            setInterval(function () {
                if (!runningTaskId || !tasks[runningTaskId]) return;
                var st = tasks[runningTaskId];
                var ss = (typeof SESS === 'function' && SESS() && SESS().id === st.sessionId) ? SESS() : st.ss;
                if (!ss || !ss.log) return;
                st._toolSigs = st._toolSigs || {};
                for (var i = 0; i < ss.log.length; i++) {
                    var e = ss.log[i];
                    if (!e || !e._toolExec) continue;
                    var sig = (e._toolExec.state || '') + ':' + String(e._toolExec.result || '').length;
                    if (st._toolSigs[e.id] !== sig) {
                        st._toolSigs[e.id] = sig;
                        emitEv('tool', st.sessionId, { id: e.id, tool: e._toolExec, mid: !!e._a2mid });
                    }
                }
                if (Date.now() - lastStateBeacon > 2000) {
                    lastStateBeacon = Date.now();
                    emitEv('state', st.sessionId, { session: uiSnapshotOf(ss), running: true });
                }
            }, 300);

            function handleCommand(cmd) {
                if (!cmd || !cmd.type) return;
                if (cmd.type === 'start') {
                    var id = cmd.taskRunId;
                    if (!id || tasks[id]) return;
                    var sess = cmd.session || {};
                    // 运行器内二次保险：同一会话已有排队或正在执行的任务时，直接丢弃重复 start 指令
                    for (var ek in tasks) {
                        var es = tasks[ek];
                        if (es && es.sessionId === sess.id && (es.status === 'queued' || es.status === 'running')) return;
                    }
                    sess._loaded = true; sess._backendOnly = false;
                    tasks[id] = {
                        taskRunId: id, sessionId: sess.id || '',
                        status: 'queued', error: '', rev: 0, lastSig: '', dirty: true,
                        ss: sess, force: !!cmd.force,
                        payload: { providers: cmd.providers || null, settings: cmd.settings || null, account: cmd.account || null, agentTools: cmd.agentTools || null }
                    };
                    queue.push(id);
                } else if (cmd.type === 'user_msg') {
                    var msid = cmd.sessionId || '';
                    var mss = (typeof SESS === 'function' && SESS() && SESS().id === msid) ? SESS() : null;
                    if (mss && cmd.text) {
                        var me = { speaker: 'user', text: String(cmd.text), round: mss.currentRound || 1 };
                        logPush(mss, me);
                        try { save(); } catch (_) {}
                        emitEv('entry', msid, { entry: uiEntryClean(me) });
                        flushStreamEvents(true);
                    }
                } else if (cmd.type === 'stop') {
                    var sid = cmd.sessionId || '';
                    for (var k in tasks) {
                        var st = tasks[k];
                        if (st.sessionId === sid && (st.status === 'running' || st.status === 'queued')) {
                            st.status = 'stopping'; st.dirty = true;
                        }
                    }
                    queue = queue.filter(function (qid) {
                        if (tasks[qid] && tasks[qid].sessionId === sid) {
                            tasks[qid].status = 'stopped'; tasks[qid].dirty = true;
                            return false;
                        }
                        return true;
                    });
                    var runningSid = (runningTaskId && tasks[runningTaskId]) ? tasks[runningTaskId].sessionId : '';
                    if ((runningSid && runningSid === sid) || (!runningTaskId && S.cur === sid)) {
                        try { stopRunning(); } catch (e) {}
                    }
                }
            }

            async function runOne(st) {
                if (!isPrimaryRunner) return;
                // 关键顺序保证：先等运行器页面自身的 initializeBackendState 完成（它会替换 S.sessions 与 S.cur），
                // 再把任务会话放进 S.sessions 开始执行；否则初始化晚到会冲掉正在流式的 entry 与消息树。
                var bw = 0;
                while ((typeof backendStateReady === 'undefined' || !backendStateReady) && bw < 150) {
                    await sleep(200); bw++;
                }
                var sess = st.ss;
                // 重启/恢复清理：当前未完成轮(currentRound)中位于最后一条 user 之后的半截 AI 尝试直接剔除，
                // 避免模型在上下文里看到自己说到一半的旧稿而重讲一遍或叠出多个同轮气泡；显式重生成(force)保留分支原稿。
                if (!st.force && sess.log && sess.log.length) {
                    var lastUIdx = -1;
                    for (var ui = sess.log.length - 1; ui >= 0; ui--) {
                        if (sess.log[ui] && sess.log[ui].speaker === 'user') { lastUIdx = ui; break; }
                    }
                    var curR = sess.currentRound || 1;
                    var filteredLog = [];
                    for (var li = 0; li < sess.log.length; li++) {
                        var le = sess.log[li];
                        if (lastUIdx >= 0 && li > lastUIdx && le && le.round === curR && le.speaker !== 'user' && le.speaker !== '__sys') continue;
                        if (le && le._streaming) { le._streaming = false; le._done = true; }
                        filteredLog.push(le);
                    }
                    sess.log = filteredLog;
                    sess.currNode = filteredLog.length ? filteredLog[filteredLog.length - 1].id : sess.currNode;
                }
                st.status = 'running'; st.dirty = true;
                runningTaskId = st.taskRunId;
                // 等上一份 runRound 完全收尾
                var w = 0;
                while (S.running && w < 50) { await sleep(100); w++; }
                if (st.status === 'stopping') { st.status = 'stopped'; st.dirty = true; return; }

                if (st.payload.providers) S.providers = st.payload.providers;
                if (st.payload.settings) S.settings = Object.assign(S.settings || {}, st.payload.settings);
                if (st.payload.account) S.account = Object.assign(S.account || {}, st.payload.account);
                if (st.payload.agentTools) S.agentTools = st.payload.agentTools;

                var idx = S.sessions.findIndex(function (x) { return x.id === sess.id; });
                sess._loaded = true; sess._backendOnly = false;
                if (idx >= 0) S.sessions[idx] = sess; else S.sessions.push(sess);
                S.cur = sess.id;
                S.running = false; S.autoLeft = 0; S.pending = [];

                // 持久化节流器：即使中途逻辑不触发 save，也定期把快照落到 Python 磁盘
                var liveSsOf = function () {
                    try { var l = (typeof SESS === 'function') ? SESS() : null; if (l && l.id === st.sessionId) { st.ss = l; } } catch (e) {}
                    return st.ss;
                };
                var saveTick = setInterval(function () {
                    try { if (typeof coreApi === 'function') coreApi('/api/codechat/save', { session: snapshotOf(liveSsOf()) }).catch(function () {}); } catch (e) {}
                }, 4000);
                emitEv('task_start', st.sessionId, { session: uiSnapshotOf(liveSsOf()), running: true });
                flushStreamEvents(true);
                try {
                    await runRound();
                    st.status = (st.status === 'stopping') ? 'stopped' : 'done';
                } catch (e) {
                    st.status = (st.status === 'stopping') ? 'stopped' : 'error';
                    st.error = (e && e.message) || String(e);
                } finally {
                    clearInterval(saveTick);
                    S.running = false; S.autoLeft = 0; S.pending = [];
                    runningTaskId = ''; st.dirty = true; st.rev = Date.now();
                    try { await coreApi('/api/codechat/save', { session: snapshotOf(liveSsOf()) }); } catch (e) {}
                    try { renderAll(); } catch (e) {}
                    // 落盘完成后再广播终态事件：所有客户端拿到的终态与 Python 磁盘严格一致
                    var _endSs = liveSsOf();
                    emitEv('round_done', st.sessionId, { session: uiSnapshotOf(_endSs), running: false, status: st.status, error: st.error || '', currentRound: _endSs.currentRound });
                    flushStreamEvents(true);
                }
            }

            async function pump() {
                if (pumping || !isPrimaryRunner) return;
                pumping = true;
                try {
                    while (queue.length && isPrimaryRunner) {
                        var id = queue.shift();
                        var st = tasks[id];
                        if (!st) continue;
                        if (st.status === 'stopped') {
                            emitEv('round_done', st.sessionId, { session: uiSnapshotOf(st.ss), running: false, status: 'stopped', error: '' });
                            flushStreamEvents(true);
                            continue;
                        }
                        await runOne(st);
                        await pollOnce();
                    }
                } finally { pumping = false; }
            }

            async function pollOnce() {
                if (polling) return;
                polling = true;
                try {
                    var states = [], snaps = {};
                    Object.keys(tasks).forEach(function (id) {
                        var st = tasks[id];
                        var sig = sigOf(st.ss);
                        var send = st.dirty || sig !== st.lastSig;
                        if (send) {
                            st.rev = Date.now() + Math.floor(Math.random() * 1000);
                            st.lastSig = sig; st.dirty = false;
                        }
                        states.push({ taskRunId: id, status: st.status, error: st.error || '', rev: st.rev });
                        if (send && st.ss) snaps[id] = uiSnapshotOf(st.ss);
                    });
                    var res = await fetch('/host/bg-agent/runner-poll', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ runnerId: RUNNER_ID, states: states, snapshots: snaps })
                    });
                    var d = await res.json();

                    if (d && typeof d.viewersActive === 'boolean') viewersActive = d.viewersActive;
                    if (d && d.activeRunner === false) {
                        isPrimaryRunner = false;
                        queue = [];
                        return;
                    }
                    isPrimaryRunner = true;
                    if (d && d.commands && d.commands.length) {
                        d.commands.forEach(handleCommand);
                        if (!pumping) pump();
                    }
                } catch (e) { /* 网络暂断时保留内存状态，下一轮自动重连 */ }
                finally { polling = false; }
            }

            // 立即拉取一次，随后固定轮询（隐藏页面已禁用后台计时器节流）
            pollOnce();
            setInterval(pollOnce, 1500);
        })();
        """;

    public static string RunnerEarlyScript =>
        "<base href=\"/\">" +
        "<script>window.BG_RUNNER=true;window.alert=function(){};window.confirm=function(){return true;};</script>" +
        "<style>#coverStage{display:none!important;visibility:hidden!important}</style>";
}
