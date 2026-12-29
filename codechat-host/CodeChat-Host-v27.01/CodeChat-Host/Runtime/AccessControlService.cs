using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace CodeChat.Host;

internal sealed record AccessCheck(bool Success, string Error, int StatusCode);
internal sealed record AccessBegin(string RequestId, int ExpiresIn);
internal sealed record AccessPoll(string Status, string? Key, string Error, int StatusCode);
internal sealed record AccessPendingView(string RequestId, string ClientId, string Status, DateTime ExpiresUtc);
internal sealed record AccessGrantView(string KeyPrefix, DateTime CreatedUtc, string? ActiveClientId, int ActiveSeconds);
internal sealed record AccessLogView(DateTime TimeUtc, string Event, string Interface, string Subject, string ClientId, string Detail);

internal sealed class AccessControlService
{
    private const int PendingLifetimeSeconds = 120;
    private const int ActiveLeaseSeconds = 75;
    private readonly HostPaths _paths;
    private readonly object _sync = new();
    private readonly Dictionary<string, Grant> _grants = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, Pending> _pending = new(StringComparer.OrdinalIgnoreCase);
    private readonly List<AccessLogView> _logs = new();

    private sealed class Grant
    {
        public required string KeyHash { get; init; }
        public required DateTime CreatedUtc { get; init; }
        public string? Uid { get; set; }
        public string? ActiveClientId { get; set; }
        public DateTime ActiveUntilUtc { get; set; }
    }

    private sealed class Pending
    {
        public required string RequestId { get; init; }
        public required string ClientId { get; init; }
        public required DateTime ExpiresUtc { get; set; }
        public string Status { get; set; } = "pending";
        public string? Key { get; set; }
        public System.Threading.Timer? ExpirationTimer { get; set; }
    }

    private sealed class StoredGrant
    {
        public string KeyHash { get; set; } = string.Empty;
        public DateTime CreatedUtc { get; set; }
        public string? Uid { get; set; }
    }

    public AccessControlService(HostPaths paths)
    {
        _paths = paths;
        Directory.CreateDirectory(_paths.RuntimeDirectory);
        if (!File.Exists(_paths.AccessStorePath)) return;
        var stored = JsonSerializer.Deserialize<List<StoredGrant>>(File.ReadAllText(_paths.AccessStorePath))
            ?? new List<StoredGrant>();
        foreach (var item in stored)
        {
            if (!IsSha256(item.KeyHash)) throw new InvalidDataException("访问通行证存储包含无效哈希。");
            if (!_grants.TryAdd(item.KeyHash, new Grant { KeyHash = item.KeyHash, CreatedUtc = item.CreatedUtc, Uid = item.Uid }))
                throw new InvalidDataException("访问通行证存储包含重复哈希。");
        }
    }

    public bool LiveUpdates { get; private set; } = true;

    public AccessBegin Begin(string clientId)
    {
        lock (_sync)
        {
            PrunePendingLocked();
            var existing = _pending.Values.FirstOrDefault(x =>
                x.ClientId.Equals(clientId, StringComparison.Ordinal) && x.Status is "pending" or "approved");
            if (existing is not null) return new AccessBegin(existing.RequestId, RemainingSeconds(existing.ExpiresUtc));
            var now = DateTime.UtcNow;
            var requestId = NewRequestId();
            var pending = new Pending
            {
                RequestId = requestId,
                ClientId = clientId,
                ExpiresUtc = now.AddSeconds(PendingLifetimeSeconds),
            };
            _pending.Add(requestId, pending);
            pending.ExpirationTimer = new System.Threading.Timer(_ => ExpirePending(requestId), null,
                PendingLifetimeSeconds * 1000, Timeout.Infinite);
            LogLocked("pending", "approval", requestId, clientId, "等待壳端 Y/N（120 秒）", true);
            ConsoleUi.Warn($"[访问审批 {requestId}] 120 秒内输入 Y 批准、N 拒绝；输入其他指令将默认 N 并继续执行该指令。");
            return new AccessBegin(requestId, PendingLifetimeSeconds);
        }
    }

    public bool TryGetPendingForDecision(out string requestId)
    {
        lock (_sync)
        {
            PrunePendingLocked();
            var pending = _pending.Values.Where(x => x.Status == "pending")
                .OrderBy(x => x.ExpiresUtc).FirstOrDefault();
            requestId = pending?.RequestId ?? string.Empty;
            return pending is not null;
        }
    }

    private void ExpirePending(string requestId)
    {
        lock (_sync)
        {
            if (!_pending.TryGetValue(requestId, out var pending) || pending.Status != "pending") return;
            pending.Status = "expired";
            pending.Key = null;
            pending.ExpiresUtc = DateTime.UtcNow.AddMinutes(1);
            LogLocked("expired", "approval", requestId, pending.ClientId, "120 秒未输入 Y/N，已自动拒绝", true);
        }
    }

    public AccessPoll Poll(string requestId, string clientId)
    {
        lock (_sync)
        {
            if (!_pending.TryGetValue(requestId, out var pending))
                return new AccessPoll("expired", null, "审批请求已过期，请重新申请。", 410);
            if (!pending.ClientId.Equals(clientId, StringComparison.Ordinal))
                return new AccessPoll("denied", null, "审批请求与客户端不匹配。", 403);
            if (pending.Status == "expired")
                return new AccessPoll("expired", null, "120 秒未输入 Y/N，已自动拒绝。", 410);
            if (pending.Status == "pending" && pending.ExpiresUtc <= DateTime.UtcNow)
            {
                ExpirePending(requestId);
                return new AccessPoll("expired", null, "120 秒未输入 Y/N，已自动拒绝。", 410);
            }
            return pending.Status switch
            {
                "approved" when pending.Key is not null => new AccessPoll("approved", pending.Key, string.Empty, 200),
                "denied" => new AccessPoll("denied", null, "壳端已拒绝本次访问。", 403),
                _ => new AccessPoll("pending", null, string.Empty, 200),
            };
        }
    }

    public AccessCheck Validate(string? key, string? clientId, string interfaceName, string remote)
    {
        var normalized = (key ?? string.Empty).Trim().ToLowerInvariant();
        if (!IsSha256(normalized) || !IsClientId(clientId))
        {
            lock (_sync)
                LogLocked("missing", interfaceName, "-", clientId ?? "-", "缺少有效通行证或客户端标识 " + remote, false);
            return new AccessCheck(false, "缺少有效的通行证或客户端标识。", 401);
        }
        var keyHash = HashToken(normalized);
        lock (_sync)
        {
            if (!_grants.TryGetValue(keyHash, out var grant))
            {
                LogLocked("invalid", interfaceName, normalized[..12], clientId!, "未知通行证 " + remote, true);
                return new AccessCheck(false, "通行证无效或已被清除。", 401);
            }
            var now = DateTime.UtcNow;
            if (grant.ActiveClientId is not null && grant.ActiveUntilUtc > now &&
                !grant.ActiveClientId.Equals(clientId, StringComparison.Ordinal))
            {
                LogLocked("in-use", interfaceName, normalized[..12], clientId!, "通行证正被另一客户端使用 " + remote, true);
                return new AccessCheck(false, "该通行证正在另一个客户端使用，请等待其退出或心跳过期。", 403);
            }
            var newBinding = grant.ActiveClientId is null ||
                !grant.ActiveClientId.Equals(clientId, StringComparison.Ordinal);
            grant.ActiveClientId = clientId;
            grant.ActiveUntilUtc = now.AddSeconds(ActiveLeaseSeconds);
            // 心跳、常规请求以及同一客户端从临时网络中断中恢复都静默续租；
            // 只有新客户端绑定才提示，避免每 15 秒重复刷访问日志。
            if (newBinding)
                LogLocked("bind", interfaceName, normalized[..12], clientId!, "新用户连接并绑定客户端 " + remote, true);
            return new AccessCheck(true, string.Empty, 200);
        }
    }


    /// <summary>为已验证用户 UID 新签发一张独立通行证（用于一次性凭证登录 / 密钥+UID 登录），不影响其他已登录客户端。</summary>
    public string IssuePassForUid(string? uid)
    {
        lock (_sync)
        {
            var key = Convert.ToHexString(SHA256.HashData(RandomNumberGenerator.GetBytes(64))).ToLowerInvariant();
            var keyHash = HashToken(key);
            _grants[keyHash] = new Grant { KeyHash = keyHash, CreatedUtc = DateTime.UtcNow, Uid = string.IsNullOrWhiteSpace(uid) ? null : uid };
            SaveGrantsLocked();
            LogLocked("issued", "credential", keyHash[..12], "-", "为指定 UID 签发登录通行证 " + (uid ?? key)[..12], true);
            return key;
        }
    }

    /// <summary>计算一张通行证访问 Python 核心时使用的数据归属 UID（优先取签发时绑定的目标 UID）。</summary>
    public string ResolveUid(string key)
    {
        lock (_sync)
        {
            var keyHash = HashToken((key ?? string.Empty).Trim().ToLowerInvariant());
            if (_grants.TryGetValue(keyHash, out var grant) && !string.IsNullOrEmpty(grant.Uid)) return grant.Uid!;
            return UidForKey(key ?? string.Empty);
        }
    }

    /// <summary>密钥与 UID 直接登录校验：密钥必须是仍有效的通行证，且 UID 与该密钥对应的身份一致。</summary>
    public bool IssueCheckHasGrants() { lock (_sync) return _grants.Count > 0; }

    public bool ValidateKeyAndUid(string? key, string? uid, out string error)
    {
        error = string.Empty;
        var k = (key ?? string.Empty).Trim().ToLowerInvariant();
        var u = (uid ?? string.Empty).Trim().ToLowerInvariant();
        if (!IsSha256(k) || !IsSha256(u)) { error = "密钥或 UID 格式不正确（应为 64 位十六进制）。"; return false; }
        lock (_sync)
        {
            var keyHash = HashToken(k);
            if (!_grants.ContainsKey(keyHash)) { error = "密钥无效或已被注销。"; return false; }
            var grantUid = ResolveUid(k);
            if (u != k && u != grantUid && u != UidForKey(k)) { error = "密钥与 UID 不匹配。"; return false; }
            return true;
        }
    }

    public bool Logout(string? key, string? clientId)
    {
        var normalized = (key ?? string.Empty).Trim().ToLowerInvariant();
        if (!IsSha256(normalized) || !IsClientId(clientId)) return false;
        var keyHash = HashToken(normalized);
        lock (_sync)
        {
            if (!_grants.TryGetValue(keyHash, out var grant) ||
                !string.Equals(grant.ActiveClientId, clientId, StringComparison.Ordinal) ||
                grant.ActiveUntilUtc <= DateTime.UtcNow) return false;

            // 注销只吊销当前 UID，不关闭宿主，也不删除该用户的聊天和设置。
            _grants.Remove(keyHash);
            SaveGrantsLocked();
            LogLocked("logout", "logout", normalized[..12], clientId!, "用户主动退出并注销登录", true);
            return true;
        }
    }

    public bool Approve(string requestId, out string message)
    {
        lock (_sync)
        {
            if (!_pending.TryGetValue(requestId, out var pending) || pending.ExpiresUtc <= DateTime.UtcNow || pending.Status != "pending")
            {
                message = "审批请求不存在、已过期或已经处理：" + requestId;
                return false;
            }
            var key = Convert.ToHexString(SHA256.HashData(RandomNumberGenerator.GetBytes(64))).ToLowerInvariant();
            var keyHash = HashToken(key);
            var grant = new Grant { KeyHash = keyHash, CreatedUtc = DateTime.UtcNow };
            _grants.Add(keyHash, grant);
            try
            {
                SaveGrantsLocked();
            }
            catch (Exception ex)
            {
                _grants.Remove(keyHash);
                message = "通行证持久化失败，未批准访问：" + ex.Message;
                return false;
            }
            pending.ExpirationTimer?.Dispose();
            pending.Status = "approved";
            pending.Key = key;
            pending.ExpiresUtc = DateTime.UtcNow.AddMinutes(5);
            LogLocked("approved", "approval", requestId, pending.ClientId, "壳端输入 Y，已下发通行证 " + key[..12], true);
            message = $"已批准 {requestId}；通行证只通过等待页下发，指纹 {key[..12]}…。";
            return true;
        }
    }

    public bool Deny(string requestId, out string message)
    {
        lock (_sync)
        {
            if (!_pending.TryGetValue(requestId, out var pending) || pending.Status != "pending")
            {
                message = "待审批请求不存在或已经处理：" + requestId;
                return false;
            }
            pending.ExpirationTimer?.Dispose();
            pending.Status = "denied";
            pending.Key = null;
            pending.ExpiresUtc = DateTime.UtcNow.AddMinutes(1);
            LogLocked("denied", "approval", requestId, pending.ClientId, "壳端输入 N 或默认拒绝", true);
            message = "已拒绝 " + requestId + "。";
            return true;
        }
    }

    public int Clear()
    {
        lock (_sync)
        {
            var count = _grants.Count;
            _grants.Clear();
            foreach (var pending in _pending.Values) pending.ExpirationTimer?.Dispose();
            _pending.Clear();
            if (File.Exists(_paths.AccessStorePath)) File.Delete(_paths.AccessStorePath);
            LogLocked("clear", "reset", "-", "-", $"已销毁 {count} 个通行证及全部待审批请求", true);
            return count;
        }
    }

    public void ReleaseAllActive()
    {
        lock (_sync)
            foreach (var grant in _grants.Values)
            {
                grant.ActiveClientId = null;
                grant.ActiveUntilUtc = default;
            }
    }

    public AccessPendingView[] PendingSnapshot()
    {
        lock (_sync)
        {
            PrunePendingLocked();
            return _pending.Values.OrderBy(x => x.ExpiresUtc)
                .Select(x => new AccessPendingView(x.RequestId, ShortClient(x.ClientId), x.Status, x.ExpiresUtc)).ToArray();
        }
    }

    public AccessGrantView[] GrantSnapshot()
    {
        lock (_sync)
        {
            var now = DateTime.UtcNow;
            return _grants.Values.OrderBy(x => x.CreatedUtc).Select(x => new AccessGrantView(
                x.KeyHash[..12], x.CreatedUtc, x.ActiveUntilUtc > now ? ShortClient(x.ActiveClientId) : null,
                x.ActiveUntilUtc > now ? Math.Max(0, (int)(x.ActiveUntilUtc - now).TotalSeconds) : 0)).ToArray();
        }
    }

    public AccessLogView[] RecentLogs(int count)
    {
        lock (_sync) return _logs.TakeLast(Math.Clamp(count, 1, 500)).ToArray();
    }

    public void ClearLogs()
    {
        lock (_sync)
        {
            _logs.Clear();
            if (File.Exists(_paths.AccessLogPath)) File.Delete(_paths.AccessLogPath);
        }
    }

    public void SetLiveUpdates(bool enabled) => LiveUpdates = enabled;

    private string NewRequestId()
    {
        while (true)
        {
            var id = Convert.ToHexString(RandomNumberGenerator.GetBytes(4));
            if (!_pending.ContainsKey(id)) return id;
        }
    }

    private void PrunePendingLocked()
    {
        var now = DateTime.UtcNow;
        foreach (var id in _pending.Where(x => x.Value.ExpiresUtc <= now).Select(x => x.Key).ToArray())
        {
            if (_pending.TryGetValue(id, out var pending))
            {
                pending.ExpirationTimer?.Dispose();
                if (pending.Status == "pending")
                    LogLocked("expired", "approval", id, pending.ClientId, "120 秒未输入 Y/N，已自动拒绝", true);
            }
            _pending.Remove(id);
        }
    }

    private void SaveGrantsLocked()
    {
        Directory.CreateDirectory(_paths.RuntimeDirectory);
        var stored = _grants.Values.OrderBy(x => x.CreatedUtc)
            .Select(x => new StoredGrant { KeyHash = x.KeyHash, CreatedUtc = x.CreatedUtc, Uid = x.Uid }).ToArray();
        var temp = _paths.AccessStorePath + ".tmp";
        File.WriteAllText(temp, JsonSerializer.Serialize(stored, new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
        File.Move(temp, _paths.AccessStorePath, true);
    }

    private void LogLocked(string eventName, string interfaceName, string subject, string clientId, string detail, bool live)
    {
        var item = new AccessLogView(DateTime.UtcNow, eventName, interfaceName, subject, ShortClient(clientId), detail);
        _logs.Add(item);
        if (_logs.Count > 500) _logs.RemoveAt(0);
        try
        {
            Directory.CreateDirectory(_paths.RuntimeDirectory);
            File.AppendAllText(_paths.AccessLogPath, JsonSerializer.Serialize(item) + Environment.NewLine, Encoding.UTF8);
        }
        catch (Exception ex)
        {
            if (live) ConsoleUi.Warn("访问日志写入失败：" + ex.Message);
        }
        if (LiveUpdates && live)
            ConsoleUi.Info($"[访问 {item.TimeUtc:HH:mm:ss}] {eventName} {interfaceName} {subject} {item.ClientId} {detail}");
    }

    private static int RemainingSeconds(DateTime until) => Math.Max(1, (int)(until - DateTime.UtcNow).TotalSeconds);
    private static string HashToken(string key) => Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(key))).ToLowerInvariant();
    internal static string UidForKey(string key) => HashToken(key.Trim().ToLowerInvariant());
    private static string ShortClient(string? clientId) => string.IsNullOrEmpty(clientId) ? "-" : clientId[..Math.Min(8, clientId.Length)];
    internal static bool IsClientId(string? value) => value is not null && value.Length is >= 16 and <= 80 &&
        value.All(x => char.IsAsciiLetterOrDigit(x) || x is '-' or '_');
    internal static bool IsSha256(string value) => value.Length == 64 && value.All(x => x is >= '0' and <= '9' or >= 'a' and <= 'f');
}
