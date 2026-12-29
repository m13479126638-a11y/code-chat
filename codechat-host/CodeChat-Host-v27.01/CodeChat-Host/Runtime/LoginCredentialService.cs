using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace CodeChat.Host;

/// <summary>
/// 一次性登录凭证与异地第二登录方式服务：
/// - 凭证采用 AES-256-GCM 认证加密（随机 96 位 nonce + 128 位 tag），主密钥由宿主本地随机主密钥与 EXE 内嵌凭证派生；
/// - 凭证文件为 JSON 信封（约 1KB，严格远小于 128KB），内含绑定的用户 UID 与一次性随机 jti；
/// - 服务端持久化签发/作废记录：凭证一旦用于登录验证即刻作废并原子落盘，重启后也不可二次使用；
/// - 支持控制台 y/n 审批生成、凭证登录直接短验证进入（不向在线用户弹窗、不中断现有会话或任务）、密钥+UID 账户直登。
/// </summary>
internal sealed class LoginCredentialService
{
    public const int MaxFileBytes = 128 * 1024;
    private static readonly byte[] Aad = Encoding.UTF8.GetBytes("CodeChat.LoginCredential.AES256GCM.v1");

    private sealed record IssuedItem
    {
        public string Hash { get; set; } = "";
        public string Uid { get; set; } = "";
        public string UserName { get; set; } = "User";
        public string Status { get; set; } = "active"; // active / used
        public DateTime CreatedUtc { get; set; }
    }

    private sealed class GenRequest
    {
        public string Id = "";
        public string Uid = "";
        public string UserName = "User";
        public string Status = "pending"; // pending / approved / denied / expired
        public DateTime CreatedUtc = DateTime.UtcNow;
        public string? DownloadToken;
        public string? Error;
    }

    private sealed class DownloadTicket
    {
        public byte[] Bytes = Array.Empty<byte>();
        public string FileName = "credential.json";
        public DateTime ExpiresUtc;
    }

    private sealed class LoginAttempt
    {
        public string Id = "";
        public string Uid = "";
        public string UserName = "User";
        public string Ip = "";
        public string ClientId = "";
        public bool HasActiveUser;
        public string Status = "verifying"; // verifying / approved / denied / expired
        public string Error = "";
        public string? Key;
        public DateTime CreatedUtc = DateTime.UtcNow;
        public DateTime ResolveAtUtc;
        public HashSet<string> RespondedClients = new();
    }

    private readonly string _dir;
    private readonly string _dataDir;
    private readonly AccessControlService _access;
    private readonly byte[] _aesKey;
    private readonly string _issuedPath;
    private readonly string _knownIpsPath;
    private readonly object _sync = new();

    private readonly Dictionary<string, IssuedItem> _issued = new();
    private readonly Dictionary<string, GenRequest> _gens = new();
    private readonly Dictionary<string, DownloadTicket> _downloads = new();
    private readonly Dictionary<string, LoginAttempt> _logins = new();
    private readonly HashSet<string> _knownIps = new();
    private readonly Dictionary<string, Queue<DateTime>> _rate = new(StringComparer.Ordinal);

    private DateTime _lastActiveUtc = DateTime.MinValue;
    private string _lastActiveClientId = "";

    public LoginCredentialService(string runtimeDir, string dataDir, AccessControlService access)
    {
        _dir = runtimeDir;
        _dataDir = dataDir;
        _access = access;
        Directory.CreateDirectory(_dir);
        _issuedPath = Path.Combine(_dir, "login_cred_issued.json");
        _knownIpsPath = Path.Combine(_dir, "login_cred_known_ips.json");
        _aesKey = DeriveKey(runtimeDir);

        if (File.Exists(_issuedPath))
        {
            try
            {
                foreach (var it in JsonSerializer.Deserialize<List<IssuedItem>>(File.ReadAllText(_issuedPath)) ?? new())
                    _issued[it.Hash] = it;
            }
            catch { }
        }
        if (File.Exists(_knownIpsPath))
        {
            try
            {
                foreach (var ip in JsonSerializer.Deserialize<string[]>(File.ReadAllText(_knownIpsPath)) ?? Array.Empty<string>())
                    if (!string.IsNullOrWhiteSpace(ip)) _knownIps.Add(ip);
            }
            catch { }
        }
    }

    private static byte[] DeriveKey(string dir)
    {
        var masterPath = Path.Combine(dir, "login_cred_master.bin");
        byte[] master;
        if (File.Exists(masterPath)) master = File.ReadAllBytes(masterPath);
        else
        {
            master = RandomNumberGenerator.GetBytes(32);
            var tmp = masterPath + ".tmp";
            File.WriteAllBytes(tmp, master);
            File.Move(tmp, masterPath, true);
        }
        var embedHash = SHA256.HashData(Encoding.ASCII.GetBytes(CodeChatCredential.Value));
        return SHA256.HashData(master.Concat(embedHash).Concat(Encoding.ASCII.GetBytes("LoginCredKeyV1")).ToArray());
    }

    private void SaveIssuedLocked()
    {
        // 只保留最近 10000 条，防止长期使用后文件无限膨胀
        var items = _issued.Values.OrderByDescending(x => x.CreatedUtc).Take(10000).ToList();
        _issued.Clear();
        foreach (var it in items) _issued[it.Hash] = it;
        var tmp = _issuedPath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(items, new JsonSerializerOptions { WriteIndented = true }), Encoding.UTF8);
        File.Move(tmp, _issuedPath, true);
    }

    private void SaveKnownIpsLocked()
    {
        var tmp = _knownIpsPath + ".tmp";
        File.WriteAllText(tmp, JsonSerializer.Serialize(_knownIps.Take(500).ToArray()), Encoding.UTF8);
        File.Move(tmp, _knownIpsPath, true);
    }

    // ================= IP 地址识别 =================

    public static IPAddress? ParseIp(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw)) return null;
        var s = raw.Trim();
        if (s.StartsWith('['))
        {
            var end = s.IndexOf(']');
            if (end > 1) s = s[1..end];
        }
        else if (s.Count(c => c == ':') == 1)
        {
            var idx = s.IndexOf(':');
            if (int.TryParse(s[(idx + 1)..], out _)) s = s[..idx];
        }
        return IPAddress.TryParse(s, out var ip) ? (ip.IsIPv4MappedToIPv6 ? ip.MapToIPv4() : ip) : null;
    }

    public static string ResolveClientIp(IPAddress? remote, string? forwardedFor, string? realIp)
    {
        var r = remote != null && (remote.IsIPv4MappedToIPv6 ? remote.MapToIPv4() : remote) is var rip && IPAddress.IsLoopback(rip) ? rip : remote;
        if (r != null && IPAddress.IsLoopback(r))
        {
            var fromXff = (forwardedFor ?? string.Empty).Split(',')[0].Trim();
            var ip = ParseIp(fromXff) ?? ParseIp(realIp);
            if (ip != null) return ip.ToString();
        }
        return r?.ToString() ?? "127.0.0.1";
    }

    public static bool IsLocalAddress(string ipText)
    {
        var ip = ParseIp(ipText);
        if (ip == null) return false;
        if (IPAddress.IsLoopback(ip)) return true;
        var b = ip.GetAddressBytes();
        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
        {
            if (b[0] == 10) return true;                          // 10.0.0.0/8
            if (b[0] == 192 && b[1] == 168) return true;          // 192.168.0.0/16（含 192.168.137.*）
            if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true; // 172.16.0.0/12
            if (b[0] == 169 && b[1] == 254) return true;          // 链路本地
            return false;
        }
        if (b.Length == 16)
        {
            if ((b[0] & 0xfc) == 0xfc) return true;               // IPv6 ULA fd00::/8 与 fc00::/7（含 fc00/fd）
            if (b[0] == 0xfe && (b[1] & 0xc0) == 0x80) return true; // fe80::/10 链路本地
        }
        return false;
    }

    public bool IsLocalOrKnownIp(string ipText)
    {
        if (IsLocalAddress(ipText)) return true;
        var ip = ParseIp(ipText);
        if (ip == null) return false;
        lock (_sync) return _knownIps.Contains(ip.ToString());
    }

    public void RecordVerifiedActivity(string clientId, string ipText)
    {
        var ip = ParseIp(ipText);
        var ipStr = ip?.ToString() ?? ipText;
        lock (_sync)
        {
            _lastActiveUtc = DateTime.UtcNow;
            if (!string.IsNullOrEmpty(clientId)) _lastActiveClientId = clientId;
            if (!string.IsNullOrEmpty(ipStr) && _knownIps.Add(ipStr) && _knownIps.Count <= 500)
            {
                try { SaveKnownIpsLocked(); } catch { }
            }
        }
    }

    public bool HasActiveVerifiedUser(string? excludeClientId)
    {
        lock (_sync)
        {
            if ((DateTime.UtcNow - _lastActiveUtc).TotalSeconds >= 20) return false;
            if (!string.IsNullOrEmpty(excludeClientId) && _lastActiveClientId == excludeClientId) return false;
            return true;
        }
    }

    public List<string> GetVerifiedUids()
    {
        var list = new List<string>();
        try
        {
            var usersRoot = Path.Combine(_dataDir, "users");
            if (Directory.Exists(usersRoot))
            {
                foreach (var d in Directory.EnumerateDirectories(usersRoot))
                {
                    var name = Path.GetFileName(d);
                    if (name.Length == 64 && name.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f')) list.Add(name);
                }
            }
        }
        catch { }
        return list;
    }

    public bool AllowUnauthAttempt(string ip)
    {
        lock (_sync)
        {
            var now = DateTime.UtcNow;
            if (!_rate.TryGetValue(ip, out var q)) { q = new Queue<DateTime>(); _rate[ip] = q; }
            while (q.Count > 0 && (now - q.Peek()).TotalSeconds > 60) q.Dequeue();
            if (q.Count >= 15) return false;
            q.Enqueue(now);
            return true;
        }
    }

    // ================= 凭证生成（控制台 y/n） =================

    public string CreateGenRequest(string uid, string userName)
    {
        lock (_sync)
        {
            PruneGenLocked();
            var id = Convert.ToHexString(RandomNumberGenerator.GetBytes(8)).ToLowerInvariant();
            _gens[id] = new GenRequest { Id = id, Uid = uid, UserName = string.IsNullOrWhiteSpace(userName) ? "User" : userName };
            return id;
        }
    }

    public bool TryGetPendingGen(out string id)
    {
        lock (_sync)
        {
            PruneGenLocked();
            var oldest = _gens.Values.Where(g => g.Status == "pending").OrderBy(g => g.CreatedUtc).FirstOrDefault();
            id = oldest?.Id ?? "";
            return oldest != null;
        }
    }

    public bool DecideGen(string id, bool approve, out string message)
    {
        lock (_sync)
        {
            if (!_gens.TryGetValue(id, out var req) || req.Status != "pending")
            { message = "登录凭证申请不存在或已处理。"; return false; }
            if (!approve)
            {
                req.Status = "denied";
                req.Error = "控制台选择了 n，已拒绝生成登录凭证。";
                message = "已拒绝生成登录凭证。";
                return true;
            }
            try
            {
                var jti = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
                var payload = new
                {
                    v = 1,
                    jti,
                    uid = req.Uid,
                    name = req.UserName,
                    iat = DateTimeOffset.UtcNow.ToUnixTimeSeconds(),
                };
                var plain = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(payload));
                var nonce = RandomNumberGenerator.GetBytes(12);
                var cipher = new byte[plain.Length];
                var tag = new byte[16];
                using (var aes = new AesGcm(_aesKey, 16))
                    aes.Encrypt(nonce, plain, cipher, tag, Aad);
                var packed = nonce.Concat(cipher).Concat(tag).ToArray();
                var envelope = JsonSerializer.Serialize(new
                {
                    format = "codechat-login-credential",
                    version = 1,
                    hint = "CodeChat 一次性登录凭证（AES-256-GCM 加密，验证一次后立即失效）",
                    data = Convert.ToBase64String(packed),
                }, new JsonSerializerOptions { WriteIndented = true });
                var bytes = Encoding.UTF8.GetBytes(envelope);
                if (bytes.Length > MaxFileBytes) throw new InvalidOperationException("凭证文件超过大小上限");

                var jtiHash = Sha256Hex(jti);
                _issued[jtiHash] = new IssuedItem { Hash = jtiHash, Uid = req.Uid, UserName = req.UserName, Status = "active", CreatedUtc = DateTime.UtcNow };
                SaveIssuedLocked();

                var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(24)).ToLowerInvariant();
                var fileName = "CodeChatLoginCred-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".json";
                _downloads[token] = new DownloadTicket { Bytes = bytes, FileName = fileName, ExpiresUtc = DateTime.UtcNow.AddMinutes(10) };
                req.Status = "approved";
                req.DownloadToken = token;
                message = $"已同意生成登录凭证（{bytes.Length} 字节）；已向申请浏览器下发 HTTP 下载地址。";
                return true;
            }
            catch (Exception ex)
            {
                req.Status = "denied"; req.Error = "生成凭证失败：" + ex.Message;
                message = req.Error;
                return false;
            }
        }
    }

    public (string Status, string? DownloadToken, string Error) PollGen(string id)
    {
        lock (_sync)
        {
            PruneGenLocked();
            if (!_gens.TryGetValue(id, out var r)) return ("expired", null, "申请已过期，请重新申请。");
            return (r.Status, r.DownloadToken, r.Error ?? "");
        }
    }

    public bool TryGetDownload(string token, out byte[] bytes, out string fileName)
    {
        lock (_sync)
        {
            var now = DateTime.UtcNow;
            foreach (var k in _downloads.Where(kv => kv.Value.ExpiresUtc < now).Select(kv => kv.Key).ToArray()) _downloads.Remove(k);
            if (!string.IsNullOrEmpty(token) && _downloads.TryGetValue(token, out var t))
            {
                bytes = t.Bytes; fileName = t.FileName; return true;
            }
            bytes = Array.Empty<byte>(); fileName = ""; return false;
        }
    }

    private void PruneGenLocked()
    {
        var now = DateTime.UtcNow;
        foreach (var kv in _gens.ToArray())
            if (kv.Value.Status == "pending" && (now - kv.Value.CreatedUtc).TotalMinutes > 5) { kv.Value.Status = "expired"; kv.Value.Error = "超过 5 分钟未在控制台确认，申请已过期。"; }
            else if (kv.Value.Status != "pending" && (now - kv.Value.CreatedUtc).TotalMinutes > 15) _gens.Remove(kv.Key);
    }

    // ================= 凭证登录（一次性 + 15s 确认状态机） =================

    public bool BeginLogin(string credentialText, string clientId, string clientIp, out string reqId, out string error)
    {
        reqId = ""; error = "";
        var byteCount = Encoding.UTF8.GetByteCount(credentialText ?? string.Empty);
        if (byteCount == 0) { error = "凭证文件内容为空。"; return false; }
        if (byteCount > MaxFileBytes) { error = "凭证文件超过 128KB 上限，不是有效的 CodeChat 登录凭证。"; return false; }

        byte[] packed;
        try
        {
            var trimmed = (credentialText ?? string.Empty).Trim();
            if (trimmed.StartsWith('{'))
            {
                using var env = JsonDocument.Parse(trimmed);
                if (!env.RootElement.TryGetProperty("format", out var fmt) || fmt.GetString() != "codechat-login-credential")
                { error = "不是 CodeChat 登录凭证文件（format 不匹配）。"; return false; }
                packed = Convert.FromBase64String(env.RootElement.GetProperty("data").GetString() ?? "");
            }
            else packed = Convert.FromBase64String(trimmed);
        }
        catch { error = "凭证文件格式损坏或无法解析。"; return false; }

        string uid, userName, jti;
        try
        {
            if (packed.Length < 12 + 16 + 16) { error = "凭证加密载荷不完整。"; return false; }
            var nonce = packed[..12];
            var tag = packed[^16..];
            var cipher = packed[12..^16];
            var plain = new byte[cipher.Length];
            using (var aes = new AesGcm(_aesKey, 16))
                aes.Decrypt(nonce, cipher, tag, plain, Aad);
            using var doc = JsonDocument.Parse(Encoding.UTF8.GetString(plain));
            var root = doc.RootElement;
            uid = root.GetProperty("uid").GetString() ?? "";
            jti = root.GetProperty("jti").GetString() ?? "";
            userName = root.TryGetProperty("name", out var nm) ? nm.GetString() ?? "User" : "User";
        }
        catch
        {
            error = "凭证解密失败：文件被篡改或不属于本台 CodeChat。";
            return false;
        }
        if (uid.Length != 64 || string.IsNullOrWhiteSpace(jti)) { error = "凭证内部字段无效。"; return false; }

        lock (_sync)
        {
            PruneLoginsLocked();
            if (_logins.Count(l => l.Value.Status == "verifying") >= 16) { error = "当前待验证登录请求过多，请稍后再试。"; return false; }
            var jtiHash = Sha256Hex(jti);
            if (!_issued.TryGetValue(jtiHash, out var issued) || issued.Status != "active")
            { error = "该凭证已被使用或已失效（一次性凭证，验证一次后立即失效）。"; return false; }

            /* 一次性作废：文件一经用于登录验证即标记 used 并立即原子落盘，哪怕后续被拒绝或断网也绝不复用。 */
            issued.Status = "used";
            SaveIssuedLocked();

            // 凭证本身即强身份凭据：直接短验证（约 2s）后签发独立通行证进入，不向正在使用的用户弹窗，也不顶掉或终止其会话/任务。
            reqId = Convert.ToHexString(RandomNumberGenerator.GetBytes(8)).ToLowerInvariant();
            _logins[reqId] = new LoginAttempt
            {
                Id = reqId,
                Uid = issued.Uid,
                UserName = string.IsNullOrEmpty(issued.UserName) ? userName : issued.UserName,
                Ip = clientIp,
                ClientId = clientId,
                HasActiveUser = false,
                Status = "verifying",
                CreatedUtc = DateTime.UtcNow,
                ResolveAtUtc = DateTime.UtcNow.AddSeconds(2),
            };
            return true;
        }
    }

    public (string Status, string? Key, string Error) PollLogin(string reqId)
    {
        lock (_sync)
        {
            PruneLoginsLocked();
            if (!_logins.TryGetValue(reqId, out var a)) return ("expired", null, "验证请求不存在或已超时。");
            ResolveDueLocked();
            return (a.Status, a.Key, a.Error);
        }
    }

    public (bool Pending, string Id, string Ip, string Uid, int Remaining) GetActivePrompt(string clientId)
    {
        // 已禁用在线用户登录确认弹窗：任何情况下均返回无待裁决请求
        lock (_sync)
        {
            ResolveDueLocked();
            return (false, "", "", "", 0);
        }
    }

    public bool DecideActivePrompt(string clientId, string id, string decision)
    {
        lock (_sync)
        {
            if (!_logins.TryGetValue(id, out var a) || a.Status != "verifying") return false;
            a.RespondedClients.Add(clientId);
            if (decision.Equals("no", StringComparison.OrdinalIgnoreCase))
            {
                a.Status = "denied";
                a.Error = "当前在线用户选择了 No，拒绝了本次凭证登录。";
            }
            else ApproveLocked(a);
            return true;
        }
    }

    private void ResolveDueLocked()
    {
        var now = DateTime.UtcNow;
        foreach (var a in _logins.Values)
            if (a.Status == "verifying" && now >= a.ResolveAtUtc)
                ApproveLocked(a); // 15s 到点无人手动选择时自动 Yes；无活跃用户到点也自动进入正常流程
    }

    private void ApproveLocked(LoginAttempt a)
    {
        if (a.Status != "verifying") return;
        var key = _access.IssuePassForUid(a.Uid);
        a.Key = key;
        a.Status = "approved";
    }

    private void PruneLoginsLocked()
    {
        var now = DateTime.UtcNow;
        foreach (var kv in _logins.ToArray())
        {
            if (kv.Value.Status == "verifying" && now >= kv.Value.ResolveAtUtc.AddSeconds(5))
            { kv.Value.Status = "expired"; kv.Value.Error = "凭证验证超时。"; }
            if ((now - kv.Value.CreatedUtc).TotalMinutes > 15) _logins.Remove(kv.Key);
        }
    }

    private static string Sha256Hex(string s) =>
        Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(s))).ToLowerInvariant();
}
