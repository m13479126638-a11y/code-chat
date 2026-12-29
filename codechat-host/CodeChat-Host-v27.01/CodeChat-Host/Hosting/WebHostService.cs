using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;

namespace CodeChat.Host;

internal sealed class WebHostService : IAsyncDisposable
{
    private static readonly HashSet<string> HopByHopHeaders = new(StringComparer.OrdinalIgnoreCase)
    {
        "Connection", "Keep-Alive", "Proxy-Authenticate", "Proxy-Authorization",
        "TE", "Trailer", "Transfer-Encoding", "Upgrade", "Host",
    };

    private const string AccessCookie = "CodeChatAccess";
    private const string ClientCookie = "CodeChatClient";
    private readonly HostPaths _paths;
    private readonly AccessControlService _access;
    private readonly Func<CoreRuntime?> _core;
    private readonly byte[] _html;
    private readonly byte[] _waitingHtml;
    private readonly byte[] _languageCatalog;
    private readonly Dictionary<string, (byte[] Content, string ContentType)> _webAssets;
    private readonly HttpClient _proxyClient;
    private readonly ManualVault _manualVault;
    private WebApplication? _app;
    private BgAgentService _bgAgent;
    private readonly LoginCredentialService _credLogin;
    private byte[]? _bgHtml;

    public WebHostService(HostPaths paths, AccessControlService access, PayloadPackage payload, Func<CoreRuntime?> core)
    {
        _paths = paths;
        _bgAgent = new BgAgentService(paths.CacheDirectory);
        _access = access;
        _credLogin = new LoginCredentialService(paths.RuntimeDirectory, paths.DataDirectory, access);
        _core = core;
        var html = Encoding.UTF8.GetString(payload.HtmlBytes);
        if (!html.Contains("<head>", StringComparison.Ordinal))
            throw new InvalidDataException("前端 HTML 缺少 <head>，无法接入访问通行证心跳。");
        _html = Encoding.UTF8.GetBytes(html.Replace("<head>",
            "<head>\n<script src=\"/host/access.js\"></script>", StringComparison.Ordinal));
        _waitingHtml = Encoding.UTF8.GetBytes(AccessPage.WaitingHtml);
        _webAssets = new Dictionary<string, (byte[] Content, string ContentType)>(StringComparer.Ordinal);
        foreach (var name in payload.WebAssetNames)
        {
            var relativeName = name[4..];
            // 前端源码原生使用同源 /core 与 /llama 代理，不再在宿主启动时改写业务脚本。
            _webAssets.Add(relativeName, (payload.GetFile(name), WebContentType(relativeName)));
        }
        _languageCatalog = BuildLanguageCatalog(payload);
        _manualVault = new ManualVault(payload.ToolManualBytes);
        _proxyClient = new HttpClient(new HttpClientHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
        }) { Timeout = Timeout.InfiniteTimeSpan };
    }

    public string? Url { get; private set; }

    public async Task StartAsync(int preferredPort, CancellationToken cancellationToken = default)
    {
        if (_app is not null) throw new InvalidOperationException("HTTP 服务已经启动。");
        if (_bgAgent is not null) await _bgAgent.StopAsync();
        _bgAgent = new BgAgentService(_paths.CacheDirectory);
        _bgHtml = null;
        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            EnvironmentName = Environments.Production,
            ApplicationName = "CodeChat.Host",
        });
        builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(options =>
        {
            options.Limits.MaxRequestBodySize = 1024L * 1024 * 1024;
            options.Limits.KeepAliveTimeout = TimeSpan.FromMinutes(10);
            // 仅回环地址：不向局域网或公网开放，不引入证书安装与信任步骤。
            options.Listen(IPAddress.Loopback, preferredPort);
        });
        var app = builder.Build();
        _app = app;

        app.Use(async (context, next) =>
        {
            context.Response.Headers["X-Content-Type-Options"] = "nosniff";
            context.Response.Headers["Referrer-Policy"] = "no-referrer";
            context.Response.Headers["X-Frame-Options"] = "SAMEORIGIN";
            await next();
        });
        app.MapMethods("/", ["GET", "HEAD"], ServeHtmlAsync);
        app.MapMethods("/index.html", ["GET", "HEAD"], ServeHtmlAsync);
        app.MapMethods("/css/{**rest}", ["GET", "HEAD"], ServeWebAssetAsync);
        app.MapMethods("/js/{**rest}", ["GET", "HEAD"], ServeWebAssetAsync);
        app.MapMethods("/ui/{**rest}", ["GET", "HEAD"], ServeWebAssetAsync);
        app.MapMethods("/img/{**rest}", ["GET", "HEAD"], ServeWebAssetAsync);
        app.MapGet("/favicon.ico", () => Results.StatusCode(204));
        app.MapGet("/host/access.js", ServeAccessScript);
        app.MapPost("/host/access/begin", BeginAccess);
        app.MapPost("/host/access/poll", PollAccess);
        app.MapPost("/host/access/login", LoginAccess);
        app.MapPost("/host/access/heartbeat", HeartbeatAccess);
        app.MapPost("/host/access/logout", LogoutAccess);
        app.MapMethods("/host/status", ["GET", "HEAD"], ServeHostStatus);
        app.MapMethods("/host/session", ["GET", "HEAD"], ServeSessionIdentity);
        app.MapMethods("/host/i18n/languages", ["GET", "HEAD"], ServeLanguageCatalog);
        app.MapPost("/host/tool-query", ServeToolQuery);
        app.MapMethods("/host/bg-runner", ["GET", "HEAD"], ServeBgRunnerHtml);
        app.MapMethods("/host/bg-runner.js", ["GET", "HEAD"], ServeBgRunnerJs);
        app.MapPost("/host/bg-agent/start", StartBgAgentTask);
        app.MapMethods("/host/bg-agent/status", ["GET", "HEAD"], GetBgAgentStatus);
        app.MapPost("/host/bg-agent/stop", StopBgAgentTask);
        app.MapPost("/host/bg-agent/runner-poll", BgRunnerPoll);
        app.MapPost("/host/bg-agent/runner-delta", BgRunnerDelta);
        app.MapPost("/host/bg-agent/delta-stream", BgDeltaStream);
        app.MapPost("/host/bg-agent/push-stream", BgPushStream);
        app.MapGet("/host/stream/events", StreamEventsSse);
        app.MapPost("/host/bg-agent/user-msg", BgUserMsg);
        app.MapPost("/host/credential/gen-request", CredGenRequestAsync);
        app.MapMethods("/host/current-key", ["GET", "HEAD"], ServeCurrentKeyAsync);
        app.MapPost("/host/credential/gen-status", CredGenStatusAsync);
        app.MapMethods("/host/credential/download", ["GET", "HEAD"], CredDownloadAsync);
        app.MapPost("/host/credential/login", CredLoginBeginAsync);
        app.MapPost("/host/credential/status", CredLoginStatusAsync);
        app.MapPost("/host/keyuid-login", KeyUidLoginAsync);
        app.MapPost("/host/credential/active-check", CredActiveCheckAsync);
        app.MapPost("/host/credential/active-decide", CredActiveDecideAsync);
        var methods = new[] { "GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD" };
        app.MapMethods("/core/{**rest}", methods, ProxyCoreAsync);
        app.MapMethods("/llama/{port:int}/{**rest}", methods, ProxyLlamaAsync);

        await app.StartAsync(cancellationToken);
        var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()?.Addresses.FirstOrDefault();
        if (address is null) throw new InvalidOperationException("HTTP 服务没有返回监听地址。");
        Url = address.Replace("localhost", "127.0.0.1");
        ConsoleUi.Ok("CodeChat UI: " + Url + " (loopback HTTP only)");
    }

    private sealed record AccessRequest(string? Key, string? ClientId, string? RequestId);

    private async Task<AccessRequest?> ReadAccessRequest(HttpContext context)
    {
        if (context.Request.ContentLength > 16 * 1024)
        {
            await AccessJson(context, 413, "访问请求过大。");
            return null;
        }
        try
        {
            if (context.Request.ContentLength is null or 0) return new AccessRequest(null, null, null);
            return await context.Request.ReadFromJsonAsync<AccessRequest>() ?? new AccessRequest(null, null, null);
        }
        catch (JsonException)
        {
            await AccessJson(context, 400, "访问请求不是有效 JSON。");
            return null;
        }
    }

    private Task ServeAccessScript(HttpContext context)
    {
        var bytes = Encoding.UTF8.GetBytes(AccessPage.HeartbeatScript);
        context.Response.Headers.CacheControl = "no-store";
        context.Response.ContentType = "application/javascript; charset=utf-8";
        context.Response.ContentLength = bytes.Length;
        return context.Response.Body.WriteAsync(bytes).AsTask();
    }

    private async Task BeginAccess(HttpContext context)
    {
        var request = await ReadAccessRequest(context);
        if (request is null) return;
        var clientId = ClientId(context, request, true);
        SetClientCookie(context, clientId);
        var ip = ClientIp(context);
        var foreign = !_credLogin.IsLocalOrKnownIp(ip);
        var hasVerified = _credLogin.GetVerifiedUids().Count > 0 || _access.IssueCheckHasGrants();
        /* 新地址账户 + 当前已有已认证用户在线：不为其登记新的 Y/N 认证申请（服务端拒绝发起新认证请求），
           也不踢走该登录方、不向在线用户弹窗；前端展示原因并引导「账户登录（密钥与UID）」或「凭证登录」。
           本机/已知地址、以及当前无活跃在线用户时的原有审批规则完全不变。 */
        if (foreign && _credLogin.HasActiveVerifiedUser(clientId))
        {
            LogBlockedAuth(ip);
            await AccessJson(context, 200, null, new
            {
                success = true,
                blockedByActiveUser = true,
                requestId = "",
                expiresIn = 0,
                foreign,
                hasVerifiedUsers = hasVerified,
                clientIp = ip,
                message = "已有用户登录，你无法发起新认证请求"
            });
            return;
        }
        var begin = _access.Begin(clientId);
        await AccessJson(context, 200, null, new { success = true, blockedByActiveUser = false, begin.RequestId, expiresIn = begin.ExpiresIn, foreign, hasVerifiedUsers = hasVerified, clientIp = ip });
    }

    private void LogBlockedAuth(string ip)
    {
        try { ConsoleUi.Info($"[登录提示] 新地址 {ip} 发起常规认证；因当前已有已认证用户在线，已按规则不予发起新认证请求，已引导其改用账户登录或凭证登录（未向在线用户弹窗）。"); } catch { }
    }

    private async Task PollAccess(HttpContext context)
    {
        var request = await ReadAccessRequest(context);
        if (request is null) return;
        var clientId = ClientId(context, request, false);
        var requestId = request.RequestId?.Trim() ?? string.Empty;
        if (!AccessControlService.IsClientId(clientId) || requestId.Length != 8)
        {
            await AccessJson(context, 400, "审批请求或客户端标识无效。");
            return;
        }
        var result = _access.Poll(requestId, clientId);
        if (result.Status == "approved" && result.Key is not null)
        {
            SetClientCookie(context, clientId);
            SetAccessCookie(context, result.Key);
        }
        await AccessJson(context, result.StatusCode, result.Error, new
        {
            success = result.StatusCode == 200,
            status = result.Status,
            key = result.Key,
            error = result.Error,
        });
    }

    private async Task LoginAccess(HttpContext context)
    {
        var request = await ReadAccessRequest(context);
        if (request is null) return;
        await ValidateAccessEndpoint(context, request, "/host/access/login");
    }

    private async Task HeartbeatAccess(HttpContext context)
    {
        var request = await ReadAccessRequest(context);
        if (request is null) return;
        await ValidateAccessEndpoint(context, request, "/host/access/heartbeat");
    }

    private async Task ValidateAccessEndpoint(HttpContext context, AccessRequest request, string interfaceName)
    {
        var clientId = ClientId(context, request, false);
        var key = AccessKey(context, request);
        var result = _access.Validate(key, clientId, interfaceName, Remote(context));
        if (result.Success)
        {
            _credLogin.RecordVerifiedActivity(clientId, ClientIp(context));
            SetClientCookie(context, clientId);
            SetAccessCookie(context, key!);
            await AccessJson(context, 200, null, new { success = true });
            return;
        }
        context.Response.Cookies.Delete(AccessCookie, new CookieOptions { Path = "/" });
        await AccessJson(context, result.StatusCode, result.Error);
    }

    private async Task LogoutAccess(HttpContext context)
    {
        var request = await ReadAccessRequest(context);
        if (request is null) return;
        var loggedOut = _access.Logout(AccessKey(context, request), ClientId(context, request, false));
        context.Response.Cookies.Delete(AccessCookie, new CookieOptions { Path = "/" });
        await AccessJson(context, loggedOut ? 200 : 403, loggedOut ? null : "当前客户端没有可注销的有效登录。",
            loggedOut ? new { success = true } : null);
    }

    private async Task ServeHostStatus(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        await context.Response.WriteAsJsonAsync(new
        {
            success = true,
            service = "CodeChat.Host",
            coreOnline = _core() is not null,
        });
    }

    private async Task ServeSessionIdentity(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        if (context.Items.TryGetValue("IsBgRunner", out var isBg) && isBg is true)
        {
            var buid = context.Items.TryGetValue("CodeChatUid", out var buv) ? buv as string ?? string.Empty : string.Empty;
            await context.Response.WriteAsJsonAsync(new { success = true, uid = buid, uidHash = buid, clientId = "bg-runner-host" });
            return;
        }
        var uid = context.Request.Cookies[AccessCookie] ?? string.Empty;
        await context.Response.WriteAsJsonAsync(new
        {
            success = true,
            uid,
            uidHash = AccessControlService.UidForKey(uid),
            clientId = context.Request.Cookies[ClientCookie] ?? string.Empty,
        });
    }

    private async Task ServeLanguageCatalog(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        context.Response.Headers.CacheControl = "no-store";
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.ContentLength = _languageCatalog.Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(_languageCatalog);
    }

    private async Task<bool> RequireAccess(HttpContext context)
    {
        /* 宿主内部后台运行器：只认本次启动随机下发的 HttpOnly Cookie，不占用/触碰用户通行证租约；
           注入用户 UID，使 Python 端读写用户本人的会话与配置目录。 */
        if (_bgAgent.IsRunnerCookie(context.Request.Cookies[_bgAgent.CookieName]))
        {
            context.Items["CodeChatUid"] = _bgAgent.CurrentUid;
            context.Items["IsBgRunner"] = true;
            return true;
        }
        var key = context.Request.Cookies[AccessCookie];
        var clientId = context.Request.Cookies[ClientCookie];
        var path = context.Request.Path.Value ?? "/";
        var interfaceName = path.StartsWith("/core", StringComparison.Ordinal) ? "/core" : path;
        var result = _access.Validate(key, clientId, interfaceName, Remote(context));
        if (result.Success)
        {
            context.Items["CodeChatUid"] = _access.ResolveUid(key!);
            _credLogin.RecordVerifiedActivity(context.Request.Cookies[ClientCookie] ?? string.Empty, ClientIp(context));
            return true;
        }
        if (IsWaitingPageRequest(context))
        {
            await ServeWaitingPage(context);
            return false;
        }
        await AccessJson(context, result.StatusCode, result.Error);
        return false;
    }

    private static bool IsWaitingPageRequest(HttpContext context)
    {
        if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method)) return false;
        var path = context.Request.Path.Value?.TrimEnd('/') ?? "/";
        return path.Length == 0 || path == "/" || path.Equals("/index.html", StringComparison.OrdinalIgnoreCase) ||
               path.Equals("/core", StringComparison.OrdinalIgnoreCase) ||
               path.Equals("/core/index.html", StringComparison.OrdinalIgnoreCase);
    }

    private async Task ServeToolQuery(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        string query = string.Empty;
        try
        {
            using var json = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
            if (json.RootElement.TryGetProperty("query", out var q) && q.ValueKind == JsonValueKind.String)
                query = q.GetString() ?? string.Empty;
        }
        catch (JsonException)
        {
            await AccessJson(context, 400, "查询请求不是有效 JSON。");
            return;
        }
        try
        {
            var text = await _manualVault.QueryAsync(query, context.RequestAborted);
            context.Response.Headers.CacheControl = "no-store";
            await context.Response.WriteAsJsonAsync(new { success = true, text });
        }
        catch (Exception ex)
        {
            await AccessJson(context, 503, ex.Message);
        }
    }

    private Task ServeWaitingPage(HttpContext context)
    {
        context.Response.StatusCode = 200;
        context.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate";
        context.Response.ContentType = "text/html; charset=utf-8";
        context.Response.ContentLength = _waitingHtml.Length;
        return HttpMethods.IsHead(context.Request.Method) ? Task.CompletedTask : context.Response.Body.WriteAsync(_waitingHtml).AsTask();
    }

    private string AccessKey(HttpContext context, AccessRequest request) =>
        !string.IsNullOrWhiteSpace(request.Key) ? request.Key.Trim() : context.Request.Cookies[AccessCookie] ?? string.Empty;

    private string ClientId(HttpContext context, AccessRequest request, bool create)
    {
        var cookie = context.Request.Cookies[ClientCookie];
        if (AccessControlService.IsClientId(cookie)) return cookie!;
        if (AccessControlService.IsClientId(request.ClientId)) return request.ClientId!;
        return create ? Guid.NewGuid().ToString("N") : string.Empty;
    }

    private static string Remote(HttpContext context) => context.Connection.RemoteIpAddress?.ToString() ?? "loopback";

    private static void SetAccessCookie(HttpContext context, string key) =>
        context.Response.Cookies.Append(AccessCookie, key, AccessCookieOptions(true));

    private static void SetClientCookie(HttpContext context, string clientId) =>
        context.Response.Cookies.Append(ClientCookie, clientId, AccessCookieOptions(true));

    private static CookieOptions AccessCookieOptions(bool httpOnly) => new()
    {
        HttpOnly = httpOnly,
        IsEssential = true,
        Path = "/",
        SameSite = SameSiteMode.Strict,
        MaxAge = TimeSpan.FromDays(90),
        Secure = false,
    };

    private static Task AccessJson(HttpContext context, int status, string? error, object? payload = null)
    {
        context.Response.StatusCode = status;
        context.Response.Headers.CacheControl = "no-store";
        return context.Response.WriteAsJsonAsync(payload ?? new { success = false, error });
    }

    private static byte[] BuildLanguageCatalog(PayloadPackage payload)
    {
        var languages = new List<Dictionary<string, string>>();
        var codes = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var name in payload.WebAssetNames.Where(x =>
                     x.StartsWith("web/ui/i18n/", StringComparison.Ordinal) &&
                     x.EndsWith(".json", StringComparison.OrdinalIgnoreCase)))
        {
            using var document = JsonDocument.Parse(payload.GetFile(name));
            var root = document.RootElement;
            var hasMeta = root.TryGetProperty("_language", out var meta) && meta.ValueKind == JsonValueKind.Object;
            var code = hasMeta && meta.TryGetProperty("code", out var codeElement)
                ? codeElement.GetString() ?? string.Empty
                : Path.GetFileNameWithoutExtension(name);
            if (code.Length is < 1 or > 24 || !code.All(x => char.IsAsciiLetterOrDigit(x) || x is '-' or '_'))
                throw new InvalidDataException("语言文件代码无效：" + name);
            if (!codes.Add(code)) throw new InvalidDataException("语言文件代码重复：" + code);
            string Text(string property, string fallback) => hasMeta && meta.TryGetProperty(property, out var value) &&
                value.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(value.GetString())
                ? value.GetString()! : fallback;
            languages.Add(new Dictionary<string, string>
            {
                ["code"] = code,
                ["nativeName"] = Text("nativeName", code),
                ["promptName"] = Text("promptName", Text("nativeName", code)),
                ["url"] = name[4..],
            });
        }
        if (languages.Count == 0) throw new InvalidDataException("内嵌 ZIP 没有任何 UI 语言文件。");
        return JsonSerializer.SerializeToUtf8Bytes(new { success = true, languages });
    }

    private static string WebContentType(string name)
    {
        if (name.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) return "application/javascript; charset=utf-8";
        if (name.EndsWith(".css", StringComparison.OrdinalIgnoreCase)) return "text/css; charset=utf-8";
        if (name.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) return "application/json; charset=utf-8";
        if (name.EndsWith(".svg", StringComparison.OrdinalIgnoreCase)) return "image/svg+xml";
        if (name.EndsWith(".png", StringComparison.OrdinalIgnoreCase)) return "image/png";
        if (name.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase)) return "image/jpeg";
        if (name.EndsWith(".woff2", StringComparison.OrdinalIgnoreCase)) return "font/woff2";
        return "application/octet-stream";
    }

    private async Task ServeHtmlAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        context.Response.Headers.CacheControl = "no-store, no-cache, must-revalidate";
        context.Response.Headers.Pragma = "no-cache";
        context.Response.ContentType = "text/html; charset=utf-8";
        context.Response.ContentLength = _html.Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(_html);
    }

    private async Task ServeWebAssetAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        var name = context.Request.Path.Value?.TrimStart('/') ?? string.Empty;
        if (!_webAssets.TryGetValue(name, out var asset))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            context.Response.ContentLength = 0;
            return;
        }
        context.Response.Headers.CacheControl = "no-store";
        context.Response.ContentType = asset.ContentType;
        context.Response.ContentLength = asset.Content.Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(asset.Content);
    }

    private async Task ProxyCoreAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        var runtime = _core();
        if (runtime is null)
        {
            await ProxyUnavailable(context, "Python CodeChat未运行。");
            return;
        }
        var rest = context.Request.RouteValues["rest"]?.ToString() ?? string.Empty;
        // 内部接口只允许 C# 直接访问，浏览器即使已登录也不能借 /core 代理绕过。
        if (rest.StartsWith("api/internal/", StringComparison.OrdinalIgnoreCase))
        {
            context.Response.StatusCode = 404;
            context.Response.ContentLength = 0;
            return;
        }
        await ProxyAsync(context, runtime.BaseAddress, rest, CodeChatCredential.Value);
    }

    private async Task ProxyLlamaAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        if (!int.TryParse(context.Request.RouteValues["port"]?.ToString(), out var port) || port is < 1 or > 65535)
        {
            await ProxyUnavailable(context, "llama.cpp 端口无效。", 400);
            return;
        }
        var rest = context.Request.RouteValues["rest"]?.ToString() ?? string.Empty;
        await ProxyAsync(context, $"http://127.0.0.1:{port}", rest, null);
    }

    private async Task ProxyAsync(HttpContext context, string baseAddress, string rest, string? hostCredential)
    {
        try
        {
            var target = $"{baseAddress}/{rest}{context.Request.QueryString}";
            using var request = new HttpRequestMessage(new HttpMethod(context.Request.Method), target);
            if (!HttpMethods.IsGet(context.Request.Method) && !HttpMethods.IsHead(context.Request.Method))
                request.Content = new StreamContent(context.Request.Body);
            foreach (var header in context.Request.Headers)
            {
                if (HopByHopHeaders.Contains(header.Key) ||
                    header.Key.Equals("X-CodeChat-Host-Instance", StringComparison.OrdinalIgnoreCase) ||
                    header.Key.Equals("X-CodeChat-Credential", StringComparison.OrdinalIgnoreCase) ||
                    header.Key.Equals("X-CodeChat-UID", StringComparison.OrdinalIgnoreCase)) continue;
                if (!request.Headers.TryAddWithoutValidation(header.Key, header.Value.ToArray()) && request.Content is not null)
                    request.Content.Headers.TryAddWithoutValidation(header.Key, header.Value.ToArray());
            }
            if (hostCredential is not null) request.Headers.TryAddWithoutValidation("X-CodeChat-Credential", hostCredential);
            if (context.Items.TryGetValue("CodeChatUid", out var uid) && uid is string uidHash)
                request.Headers.TryAddWithoutValidation("X-CodeChat-UID", uidHash);

            using var response = await _proxyClient.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, context.RequestAborted);
            context.Response.StatusCode = (int)response.StatusCode;
            foreach (var header in response.Headers)
                if (!HopByHopHeaders.Contains(header.Key)) context.Response.Headers[header.Key] = header.Value.ToArray();
            foreach (var header in response.Content.Headers)
                if (!HopByHopHeaders.Contains(header.Key)) context.Response.Headers[header.Key] = header.Value.ToArray();
            if (response.Content.Headers.ContentType?.MediaType == "text/event-stream")
            {
                context.Response.Headers.CacheControl = "no-store";
                context.Features.Get<IHttpResponseBodyFeature>()?.DisableBuffering();
            }
            await response.Content.CopyToAsync(context.Response.Body, context.RequestAborted);
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested) { }
        catch (Exception ex)
        {
            if (context.Response.HasStarted)
            {
                context.Abort();
                return;
            }
            await ProxyUnavailable(context, "上游连接失败：" + ex.Message, 502);
        }
    }

    private static Task ProxyUnavailable(HttpContext context, string message, int status = 503)
    {
        context.Response.StatusCode = status;
        context.Response.ContentType = "application/json; charset=utf-8";
        return context.Response.WriteAsync(System.Text.Json.JsonSerializer.Serialize(new { success = false, error = message }));
    }

    private Task<bool> RequireBgCookie(HttpContext context)
    {
        var ok = _bgAgent.IsRunnerCookie(context.Request.Cookies[_bgAgent.CookieName]);
        if (!ok) context.Response.StatusCode = StatusCodes.Status404NotFound;
        return Task.FromResult(ok);
    }

    private bool HasRunnerToken(HttpContext context)
    {
        if (_bgAgent.IsRunnerCookie(context.Request.Cookies[_bgAgent.CookieName])) return true;
        var k = context.Request.Query["k"].ToString();
        if (string.IsNullOrEmpty(k) || k.Length != _bgAgent.Token.Length) return false;
        return System.Security.Cryptography.CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(k), Encoding.ASCII.GetBytes(_bgAgent.Token));
    }

    private async Task ServeBgRunnerHtml(HttpContext context)
    {
        if (!HasRunnerToken(context)) { context.Response.StatusCode = 404; context.Response.ContentLength = 0; return; }
        context.Response.Cookies.Append(_bgAgent.CookieName, _bgAgent.Token, new CookieOptions
        {
            HttpOnly = true,
            IsEssential = true,
            SameSite = SameSiteMode.Strict,
            Path = "/",
            MaxAge = TimeSpan.FromDays(3650),
        });
        if (_bgHtml is null)
        {
            var html = Encoding.UTF8.GetString(_html);
            html = html.Replace("<script src=\"/host/access.js\"></script>", string.Empty, StringComparison.Ordinal);
            html = html.Replace("<head>", "<head>\n" + BgAgentService.RunnerEarlyScript, StringComparison.Ordinal);
            html = html.Replace("</body>", "<script src=\"/host/bg-runner.js\"></script>\n</body>", StringComparison.Ordinal);
            _bgHtml = Encoding.UTF8.GetBytes(html);
        }
        context.Response.Headers.CacheControl = "no-store";
        context.Response.ContentType = "text/html; charset=utf-8";
        context.Response.ContentLength = _bgHtml.Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(_bgHtml);
    }

    private async Task ServeBgRunnerJs(HttpContext context)
    {
        if (!await RequireBgCookie(context)) return;
        var bytes = Encoding.UTF8.GetBytes(BgAgentService.RunnerScript);
        context.Response.Headers.CacheControl = "no-store";
        context.Response.ContentType = "application/javascript; charset=utf-8";
        context.Response.ContentLength = bytes.Length;
        await context.Response.Body.WriteAsync(bytes);
    }

    private async Task StartBgAgentTask(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        if (context.Items.TryGetValue("IsBgRunner", out var ibr) && ibr is true) { await AccessJson(context, 403, "System 运行账户不能嵌套启动任务。"); return; }
        try
        {
            using var doc = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
            var root = doc.RootElement;
            var sid = root.TryGetProperty("session", out var sEl) && sEl.TryGetProperty("id", out var idEl) ? idEl.GetString() ?? "" : "";
            var uid = context.Items.TryGetValue("CodeChatUid", out var uv) ? uv as string ?? "" : "";
            if (string.IsNullOrEmpty(sid) || uid.Length != 64) { await AccessJson(context, 400, "会话 ID 或 UID 无效。"); return; }
            if (string.IsNullOrEmpty(Url)) { await AccessJson(context, 503, "HTTP 服务尚未就绪。"); return; }
            var (runId, taskStatus, created) = _bgAgent.EnqueueStart(Url!, sid, uid, root);
            await AccessJson(context, 200, null, new { success = true, taskRunId = runId, status = taskStatus, deduped = !created, running = taskStatus is "running" or "queued" or "stopping" });
        }
        catch (Exception ex)
        {
            await AccessJson(context, 400, "启动后台任务参数无效：" + ex.Message);
        }
    }

    private async Task GetBgAgentStatus(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        var isBg = context.Items.TryGetValue("IsBgRunner", out var b) && b is true;
        var uid = isBg ? null : (context.Items.TryGetValue("CodeChatUid", out var uv) ? uv as string : null);
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-store";
        await context.Response.WriteAsync(_bgAgent.StatusJson(uid));
    }

    private async Task StopBgAgentTask(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        string? sid = null;
        try
        {
            using var doc = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
            if (doc.RootElement.ValueKind == JsonValueKind.Object && doc.RootElement.TryGetProperty("sessionId", out var se))
                sid = se.ValueKind == JsonValueKind.String ? se.GetString() : null;
        }
        catch (JsonException) { }
        var uid = context.Items.TryGetValue("CodeChatUid", out var uv) ? uv as string : null;
        _bgAgent.EnqueueStop(sid, uid);
        await AccessJson(context, 200, null, new { success = true });
    }

    private async Task BgRunnerDelta(HttpContext context)
    {
        if (!await RequireBgCookie(context)) return;
        using var reader = new StreamReader(context.Request.Body, Encoding.UTF8);
        var body = await reader.ReadToEndAsync(context.RequestAborted);
        if (body.Length > 2 * 1024 * 1024) { context.Response.StatusCode = 413; return; }
        string reply;
        try { reply = _bgAgent.PushRunnerDeltas(body); }
        catch (JsonException) { reply = "{\"success\":false}"; }
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-store";
        await context.Response.WriteAsync(reply);
    }

    private async Task BgPushStream(HttpContext context)
    {
        if (!await RequireBgCookie(context)) return;
        using var reader = new StreamReader(context.Request.Body, Encoding.UTF8);
        var body = await reader.ReadToEndAsync(context.RequestAborted);
        if (body.Length > 4 * 1024 * 1024) { context.Response.StatusCode = 413; return; }
        string reply;
        try { reply = _bgAgent.PushRunnerStream(body); }
        catch (JsonException) { reply = "{\"success\":false}"; }
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-store";
        await context.Response.WriteAsync(reply);
    }

    // 用户浏览器只读 SSE 视图流：普通通行证鉴权；运行器不可订阅；断线由浏览器 EventSource 自带 Last-Event-ID 自动续传
    private async Task StreamEventsSse(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        if (context.Items.TryGetValue("IsBgRunner", out var b) && b is true) { context.Response.StatusCode = 403; return; }
        var uid = context.Items.TryGetValue("CodeChatUid", out var uv) ? uv as string ?? "" : "";
        if (uid.Length != 64) { context.Response.StatusCode = 403; return; }

        long lastId = 0;
        if (long.TryParse(context.Request.Headers["Last-Event-ID"].ToString(), out var lid)) lastId = lid;
        else if (long.TryParse(context.Request.Query["after"].ToString(), out var qid)) lastId = qid;

        var ct = context.RequestAborted;
        context.Response.StatusCode = 200;
        context.Response.ContentType = "text/event-stream; charset=utf-8";
        context.Response.Headers["Cache-Control"] = "no-cache, no-transform";
        context.Response.Headers["Connection"] = "keep-alive";
        context.Response.Headers["X-Accel-Buffering"] = "no";
        _bgAgent.SseConnected();
        try
        {
            await context.Response.WriteAsync("retry: 1500\n\n", ct);
            long cursor = _bgAgent.InitSseCursor(uid, lastId);
            var first = _bgAgent.TakeSseBatch(uid, ref cursor);
            foreach (var w in first) await context.Response.WriteAsync(w, ct);
            await context.Response.Body.FlushAsync(ct);
            var lastWrite = DateTime.UtcNow;
            while (!ct.IsCancellationRequested)
            {
                var batch = _bgAgent.TakeSseBatch(uid, ref cursor);
                if (batch.Count > 0)
                {
                    foreach (var w in batch) await context.Response.WriteAsync(w, ct);
                    await context.Response.Body.FlushAsync(ct);
                    lastWrite = DateTime.UtcNow;
                }
                else
                {
                    if ((DateTime.UtcNow - lastWrite).TotalSeconds >= 10)
                    {
                        await context.Response.WriteAsync(": ping\n\n", ct);
                        await context.Response.Body.FlushAsync(ct);
                        lastWrite = DateTime.UtcNow;
                    }
                    await Task.Delay(40, ct);
                }
            }
        }
        catch (OperationCanceledException) { }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        finally { _bgAgent.SseDisconnected(); }
    }

    private async Task BgUserMsg(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        using var doc = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
        var sid = doc.RootElement.TryGetProperty("sessionId", out var se) ? se.GetString() ?? "" : "";
        var text = doc.RootElement.TryGetProperty("text", out var te) ? te.GetString() ?? "" : "";
        if (sid.Length == 0 || text.Length == 0 || text.Length > 100000) { await AccessJson(context, 400, "消息参数无效。"); return; }
        var ok = _bgAgent.EnqueueUserMessage(sid, text);
        await AccessJson(context, ok ? 200 : 409, ok ? null : "当前会话没有正在运行的 System 任务。", new { success = ok });
    }

    private async Task BgDeltaStream(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        long after = 0;
        try
        {
            using var doc = await JsonDocument.ParseAsync(context.Request.Body, cancellationToken: context.RequestAborted);
            if (doc.RootElement.TryGetProperty("after", out var a) && a.ValueKind == JsonValueKind.Number) after = a.GetInt64();
        }
        catch (JsonException) { after = 0; }
        catch (OperationCanceledException) { return; }
        var isBg = context.Items.TryGetValue("IsBgRunner", out var b) && b is true;
        if (isBg) { await AccessJson(context, 403, "后台运行器不订阅增量流。"); return; }
        var uid = context.Items.TryGetValue("CodeChatUid", out var uv) ? uv as string ?? "" : "";
        if (uid.Length != 64) { await AccessJson(context, 403, "UID 无效。"); return; }
        var json = _bgAgent.PollDeltasJson(uid, after);
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-store";
        context.Response.ContentLength = Encoding.UTF8.GetByteCount(json);
        await context.Response.WriteAsync(json);
    }

    private async Task BgRunnerPoll(HttpContext context)
    {
        if (!await RequireBgCookie(context)) return;
        using var reader = new StreamReader(context.Request.Body, Encoding.UTF8);
        var body = await reader.ReadToEndAsync(context.RequestAborted);
        var reply = _bgAgent.RunnerPoll(body);
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-store";
        await context.Response.WriteAsync(reply);
    }

    public bool TryGetCredentialGenDecision(out string id) => _credLogin.TryGetPendingGen(out id);
    public bool DecideCredentialGen(string id, bool approve, out string message) => _credLogin.DecideGen(id, approve, out message);

    private static string ClientIp(HttpContext context) => LoginCredentialService.ResolveClientIp(
        context.Connection.RemoteIpAddress,
        context.Request.Headers["X-Forwarded-For"].ToString(),
        context.Request.Headers["X-Real-IP"].ToString());

    private async Task<string?> ReadBodyStringAsync(HttpContext context, int maxBytes = 256 * 1024)
    {
        if (context.Request.ContentLength is long len && len > maxBytes) return null;
        using var reader = new StreamReader(context.Request.Body, Encoding.UTF8);
        var buf = new char[maxBytes + 1];
        var total = 0;
        while (total < buf.Length)
        {
            var n = await reader.ReadAsync(buf.AsMemory(total, buf.Length - total));
            if (n == 0) break;
            total += n;
        }
        return total > maxBytes ? null : new string(buf, 0, total);
    }

    private async Task<JsonDocument?> ReadSmallJsonAsync(HttpContext context, int maxBytes = 256 * 1024)
    {
        var txt = await ReadBodyStringAsync(context, maxBytes);
        if (txt is null) return null;
        try { return JsonDocument.Parse(txt); } catch (JsonException) { return null; }
    }

    private static string ReqClientId(JsonElement root, HttpContext context)
    {
        var cid = root.TryGetProperty("clientId", out var c) && c.ValueKind == JsonValueKind.String ? c.GetString() : null;
        if (AccessControlService.IsClientId(cid)) return cid!;
        var cookieCid = context.Request.Cookies["CodeChatClient"];
        if (AccessControlService.IsClientId(cookieCid)) return cookieCid!;
        return Guid.NewGuid().ToString("N");
    }

    private async Task ServeCurrentKeyAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        var key = context.Request.Cookies[AccessCookie] ?? string.Empty;
        await AccessJson(context, 200, null, new { success = true, key });
    }

    private async Task CredGenRequestAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        if (context.Items.TryGetValue("IsBgRunner", out var b) && b is true) { await AccessJson(context, 403, "后台运行器不能申请凭证。"); return; }
        var uid = context.Items.TryGetValue("CodeChatUid", out var uv) ? uv as string ?? "" : "";
        if (uid.Length != 64) { await AccessJson(context, 400, "UID 无效。"); return; }
        var userName = context.Request.Cookies["CodeChatUserName"] ?? "User";
        using var body = await ReadSmallJsonAsync(context);
        if (body != null && body.RootElement.TryGetProperty("userName", out var un) && !string.IsNullOrWhiteSpace(un.GetString()))
            userName = un.GetString()!;
        var id = _credLogin.CreateGenRequest(uid, userName);
        ConsoleUi.Warn($"[登录凭证申请 {id[..8]}] UID {uid[..12]}… 申请生成一次性登录凭证：请在命令框输入 y 同意生成，n 拒绝（5 分钟内有效）。");
        await AccessJson(context, 200, null, new { success = true, requestId = id, expiresIn = 300 });
    }

    private async Task CredGenStatusAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        using var body = await ReadSmallJsonAsync(context);
        var id = body != null && body.RootElement.TryGetProperty("requestId", out var r) ? r.GetString() ?? "" : "";
        var (status, token, error) = _credLogin.PollGen(id);
        var url = status == "approved" && token != null ? "/host/credential/download?t=" + token : null;
        await AccessJson(context, 200, null, new { success = true, status, downloadUrl = url, error });
    }

    private async Task CredDownloadAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        var token = context.Request.Query["t"].ToString();
        if (!_credLogin.TryGetDownload(token, out var bytes, out var fileName)) { context.Response.StatusCode = 404; context.Response.ContentLength = 0; return; }
        context.Response.StatusCode = 200;
        context.Response.ContentType = "application/octet-stream";
        context.Response.Headers["Content-Disposition"] = $"attachment; filename=\"{fileName}\"";
        context.Response.Headers.CacheControl = "no-store";
        context.Response.ContentLength = bytes.Length;
        if (!HttpMethods.IsHead(context.Request.Method)) await context.Response.Body.WriteAsync(bytes);
    }

    private async Task CredLoginBeginAsync(HttpContext context)
    {
        var ip = ClientIp(context);
        if (!_credLogin.AllowUnauthAttempt(ip)) { await AccessJson(context, 429, "尝试过于频繁，请稍后再试。"); return; }
        using var body = await ReadSmallJsonAsync(context);
        if (body is null) { await AccessJson(context, 413, "凭证内容过大（上限 128KB）或 JSON 无效。"); return; }
        var cred = body.RootElement.TryGetProperty("credential", out var ce) && ce.ValueKind == JsonValueKind.String ? ce.GetString() ?? "" : "";
        var cid = ReqClientId(body.RootElement, context);
        if (!_credLogin.BeginLogin(cred, cid, ip, out var reqId, out var err)) { await AccessJson(context, 400, err); return; }
        await AccessJson(context, 200, null, new { success = true, requestId = reqId, expiresIn = 15 });
    }

    private async Task CredLoginStatusAsync(HttpContext context)
    {
        using var body = await ReadSmallJsonAsync(context, 32 * 1024);
        var rid = body != null && body.RootElement.TryGetProperty("requestId", out var r) ? r.GetString() ?? "" : "";
        var cid = body != null ? ReqClientId(body.RootElement, context) : (context.Request.Cookies["CodeChatClient"] ?? Guid.NewGuid().ToString("N"));
        var (status, key, error) = _credLogin.PollLogin(rid);
        if (status == "approved" && key != null)
        {
            SetClientCookie(context, cid);
            SetAccessCookie(context, key);
        }
        await AccessJson(context, 200, null, new { success = true, status, key, error });
    }

    private async Task KeyUidLoginAsync(HttpContext context)
    {
        var ip = ClientIp(context);
        if (!_credLogin.AllowUnauthAttempt(ip)) { await AccessJson(context, 429, "尝试过于频繁，请稍后再试。"); return; }
        using var body = await ReadSmallJsonAsync(context, 32 * 1024);
        if (body is null) { await AccessJson(context, 400, "请求无效。"); return; }
        var key = body.RootElement.TryGetProperty("key", out var ke) ? ke.GetString() ?? "" : "";
        var uid = body.RootElement.TryGetProperty("uid", out var ue) ? ue.GetString() ?? "" : "";
        var cid = ReqClientId(body.RootElement, context);
        if (!_access.ValidateKeyAndUid(key, uid, out var err)) { await AccessJson(context, 403, err); return; }
        var actualUid = _access.ResolveUid(key);
        var newKey = _access.IssuePassForUid(actualUid);
        SetClientCookie(context, cid);
        SetAccessCookie(context, newKey);
        await AccessJson(context, 200, null, new { success = true, key = newKey, uid = actualUid });
    }

    private async Task CredActiveCheckAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        if (context.Items.TryGetValue("IsBgRunner", out var b) && b is true) { await AccessJson(context, 200, null, new { pending = false }); return; }
        var cid = context.Request.Cookies["CodeChatClient"] ?? "";
        var (pending, id, ip, uid, remain) = _credLogin.GetActivePrompt(cid);
        await AccessJson(context, 200, null, new { pending, id, ip, uidPrefix = uid.Length >= 12 ? uid[..12] + "…" : uid, expiresIn = remain });
    }

    private async Task CredActiveDecideAsync(HttpContext context)
    {
        if (!await RequireAccess(context)) return;
        if (context.Items.TryGetValue("IsBgRunner", out var b) && b is true) { await AccessJson(context, 403, "后台运行器不能裁决登录。"); return; }
        using var body = await ReadSmallJsonAsync(context, 32 * 1024);
        var id = body != null && body.RootElement.TryGetProperty("id", out var ie) ? ie.GetString() ?? "" : "";
        var decision = body != null && body.RootElement.TryGetProperty("decision", out var de) ? de.GetString() ?? "" : "";
        var cid = context.Request.Cookies["CodeChatClient"] ?? "";
        _credLogin.DecideActivePrompt(cid, id, decision);
        await AccessJson(context, 200, null, new { success = true });
    }

    public async Task StopAsync()
    {
        await _bgAgent.StopAsync();
        if (_app is null) return;
        var app = _app;
        _app = null;
        Url = null;
        try
        {
            using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
            await app.StopAsync(timeout.Token);
            ConsoleUi.Ok("同源 HTTP 服务已停止。");
        }
        finally
        {
            await app.DisposeAsync();
        }
    }

    public async ValueTask DisposeAsync()
    {
        await StopAsync();
        _proxyClient.Dispose();
    }
}
