using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace CodeChat.Host;

/// <summary>CodeChat运行时句柄。CodeChat只回环监听，仅接受持有 EXE 内嵌固定通讯凭证的壳端代理请求。</summary>
internal sealed record CoreRuntime(int Port, string Instance)
{
    public string BaseAddress => $"http://127.0.0.1:{Port}";
}

internal sealed class PythonCoreProcess(HostPaths paths)
{
    private const string Bootstrap = """
import os,sys,json,base64
payload=json.loads(sys.stdin.buffer.read().decode('utf-8'))
root=os.path.join(os.environ['CODECHAT_HOST_DIR'],'CodeChat.exe','payload')
scope={'__name__':'__main__','__file__':os.path.join(root,'core_server.py'),
       '__package__':None,'__cached__':None,
       'HOST_STATIC_ASSETS':{k:base64.b64decode(v) for k,v in payload['staticAssets'].items()},
       'TOOL_MANUAL_BYTES':base64.b64decode(payload['toolManual'])}
for chunk in payload['modules']:
    logical=os.path.join(root,chunk['name'])
    scope['__file__']=logical
    exec(compile(chunk['source'],logical,'exec'),scope,scope)
""";

    private static readonly HttpClient ControlClient = new(new HttpClientHandler { UseProxy = false })
    {
        Timeout = TimeSpan.FromSeconds(5),
    };

    private readonly SemaphoreSlim _stopLock = new(1, 1);
    private Process? _process;
    private bool _started;
    private NativeJobObject? _job;
    private TaskCompletionSource<CoreRuntime>? _ready;
    private volatile bool _stopping;

    public CoreRuntime? Current { get; private set; }
    public bool IsRunning => !_stopping && _started && _process is { HasExited: false } && Current is not null;

    public async Task<CoreRuntime> StartAsync(PythonInstallation python, string source, CancellationToken cancellationToken = default)
    {
        if (_started && _process is { HasExited: false }) throw new InvalidOperationException("Python 核心进程已在运行。");
        if (_process is not null) await StopAsync(); // 回收上一次意外退出的 Process 与 Job Object。
        _stopping = false;
        Current = null;
        var instance = Guid.NewGuid().ToString("N");
        _ready = new TaskCompletionSource<CoreRuntime>(TaskCreationOptions.RunContinuationsAsynchronously);
        var info = new ProcessStartInfo
        {
            FileName = python.Executable,
            WorkingDirectory = paths.ExeDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = new UTF8Encoding(false),
            StandardErrorEncoding = new UTF8Encoding(false),
        };
        foreach (var arg in new[] { "-X", "utf8", "-u", "-c", Bootstrap, "--headless", "--no-browser" })
            info.ArgumentList.Add(arg);
        info.Environment["CODECHAT_HOME"] = paths.DataDirectory;
        info.Environment["CODECHAT_HOST_DIR"] = paths.ExeDirectory;
        info.Environment["CODECHAT_RUN_ID"] = instance;   // 仅作进程/llama 归属标识，不再用于鉴权
        info.Environment["CODECHAT_CREDENTIAL"] = CodeChatCredential.Value;
        info.Environment["PYTHONUTF8"] = "1";
        info.Environment["PYTHONUNBUFFERED"] = "1";
        info.Environment["PYTHONDONTWRITEBYTECODE"] = "1";
        info.Environment["PYTHONIOENCODING"] = "utf-8";

        var process = new Process { StartInfo = info, EnableRaisingEvents = true };
        _process = process;
        try
        {
            if (!process.Start()) throw new InvalidOperationException("Python 进程启动失败。");
            _started = true;
            try
            {
                _job = NativeJobObject.CreateAndAssign(process, "CodeChat-" + instance);
            }
            catch
            {
                try { process.Kill(true); } catch { }
                throw;
            }

            var outPump = PumpAsync(process.StandardOutput, false, instance, _ready);
            var errPump = PumpAsync(process.StandardError, true, instance, _ready);
            await process.StandardInput.WriteAsync(source.AsMemory(), cancellationToken);
            process.StandardInput.Close();

            var exited = process.WaitForExitAsync(cancellationToken);
            var completed = await Task.WhenAny(_ready.Task, exited, Task.Delay(TimeSpan.FromSeconds(60), cancellationToken));
            if (completed != _ready.Task)
            {
                if (exited.IsCompleted)
                    throw new InvalidOperationException($"Python 后端提前退出，代码 {process.ExitCode}。请查看 codechat/crash.log 和上方输出。");
                throw new TimeoutException("等待 Python 后端就绪超时（60 秒）。");
            }
            var candidate = await _ready.Task;
            Current = candidate;
            var runtime = await VerifyHealthAsync(candidate, cancellationToken);
            Current = runtime;
            _ = MonitorAsync(process, outPump, errPump, instance);
            ConsoleUi.Ok($"Python core ready: {runtime.BaseAddress}, PID {process.Id}.");
            return runtime;
        }
        catch
        {
            await StopAsync();
            throw;
        }
    }

    private async Task PumpAsync(StreamReader reader, bool error, string instance, TaskCompletionSource<CoreRuntime> ready)
    {
        try
        {
            while (true)
            {
                var line = await reader.ReadLineAsync();
                if (line is null) break;
                if (!error && line.StartsWith("CODECHAT_READY ", StringComparison.Ordinal))
                {
                    try
                    {
                        using var json = JsonDocument.Parse(line["CODECHAT_READY ".Length..]);
                        var root = json.RootElement;
                        var readyInstance = root.GetProperty("instance").GetString() ?? string.Empty;
                        if (readyInstance == instance)
                        {
                            ready.TrySetResult(new CoreRuntime(root.GetProperty("port").GetInt32(), instance));
                            continue;
                        }
                    }
                    catch (Exception ex)
                    {
                        ready.TrySetException(new InvalidOperationException("后端就绪信息无效：" + ex.Message));
                    }
                }
                if (error) ConsoleUi.Error("[Python] " + line);
                else ConsoleUi.Core(line);
            }
        }
        catch (Exception ex)
        {
            ready.TrySetException(ex);
        }
    }

    private static async Task<CoreRuntime> VerifyHealthAsync(CoreRuntime candidate, CancellationToken cancellationToken)
    {
        for (var attempt = 0; attempt < 30; attempt++)
        {
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, candidate.BaseAddress + "/api/health");
                request.Headers.Add("X-CodeChat-Credential", CodeChatCredential.Value);
                using var response = await ControlClient.SendAsync(request, cancellationToken);
                if (response.IsSuccessStatusCode)
                {
                    using var json = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);
                    var root = json.RootElement;
                    if (root.GetProperty("success").GetBoolean())
                        return candidate;
                }
            }
            catch { }
            await Task.Delay(200, cancellationToken);
        }
        throw new InvalidOperationException("后端健康检查失败。");
    }

    private async Task MonitorAsync(Process process, Task outPump, Task errPump, string instance)
    {
        try { await process.WaitForExitAsync(); } catch { return; }
        try { await Task.WhenAll(outPump, errPump).WaitAsync(TimeSpan.FromSeconds(2)); } catch { }
        if (!_stopping && Current?.Instance == instance)
        {
            Current = null;
            ConsoleUi.Error($"Python 后端意外退出（代码 {process.ExitCode}）。输入 start 可重新启动。");
        }
    }

    public async Task StopAsync()
    {
        await _stopLock.WaitAsync();
        try
        {
            var process = _process;
            var runtime = Current;
            if (process is null)
            {
                _job?.Dispose();
                _job = null;
                return;
            }
            _stopping = true;
            Current = null;
            if (!_started)
            {
                process.Dispose();
                _process = null;
                return;
            }
            if (!process.HasExited && runtime is not null)
            {
                try
                {
                    using var request = new HttpRequestMessage(HttpMethod.Post, runtime.BaseAddress + "/api/host/shutdown");
                    request.Headers.Add("X-CodeChat-Credential", CodeChatCredential.Value);
                    request.Content = new StringContent("{}", Encoding.UTF8, "application/json");
                    using var response = await ControlClient.SendAsync(request);
                    response.EnsureSuccessStatusCode();
                }
                catch (Exception ex)
                {
                    ConsoleUi.Warn("后端优雅关闭请求未成功，将使用进程树清理：" + ex.Message);
                }
            }

            if (!process.HasExited)
            {
                try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(14)); }
                catch (TimeoutException)
                {
                    if (runtime is not null)
                        await OwnedProcessCleanup.CleanupLlamaAsync(paths.LlamaRegistryPath, runtime.Instance);
                    ConsoleUi.Warn("后端关闭超时，正在强制结束所属进程树。");
                    try { process.Kill(true); } catch { }
                    try { await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(5)); } catch { }
                }
            }
            if (runtime is not null)
                await OwnedProcessCleanup.CleanupLlamaAsync(paths.LlamaRegistryPath, runtime.Instance);
            _job?.Dispose(); // KILL_ON_JOB_CLOSE：清理 cmd start 产生的剩余后代进程。
            _job = null;
            process.Dispose();
            _process = null;
            _started = false;
            ConsoleUi.Ok("Python、插件／终端子进程及本次启动的 llama.cpp 已执行关闭清理。");
        }
        finally
        {
            _stopping = false;
            _stopLock.Release();
        }
    }
}
