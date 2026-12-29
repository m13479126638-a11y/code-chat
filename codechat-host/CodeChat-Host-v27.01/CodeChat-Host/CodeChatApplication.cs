namespace CodeChat.Host;

internal sealed class CodeChatApplication : IDisposable
{
    private readonly HostPaths _paths;
    private readonly bool _noBrowser;
    private readonly PythonCoreProcess _core;
    private AccessControlService? _access;
    private readonly SemaphoreSlim _operationLock = new(1, 1);
    private readonly SemaphoreSlim _finalLock = new(1, 1);
    private PayloadPackage? _payload;
    private WebHostService? _web;
    private IniConfig _config = IniConfig.Load(string.Empty);
    private volatile bool _exit;
    private bool _finalized;
    private int _emergencyStarted;

    public CodeChatApplication(HostPaths paths, bool noBrowser)
    {
        _paths = paths;
        _noBrowser = noBrowser;
        _core = new PythonCoreProcess(paths);
    }

    public async Task<int> RunAsync()
    {
        try
        {
            _payload = PayloadPackage.Load();
            _paths.EnsureWritable();
            _access = new AccessControlService(_paths);
            _config = IniConfig.Load(_paths.ConfigPath);
            _config.SaveAtomic(_paths.ConfigPath);
            _web = new WebHostService(_paths, _access, _payload, () => _core.Current);
        }
        catch (Exception ex)
        {
            ConsoleUi.Error("宿主初始化失败：" + ex.Message);
            ConsoleUi.Pause();
            return 1;
        }

        try
        {
            await StartCoreAsync();
            while (!_exit)
            {
                var line = ConsoleUi.Prompt();
                if (line is null) break;
                if (line.Trim().Length == 0) continue;
                if (_access?.TryGetPendingForDecision(out var requestId) == true)
                {
                    var answer = line.Trim();
                    if (answer.Equals("Y", StringComparison.OrdinalIgnoreCase))
                    {
                        if (_access.Approve(requestId, out var approved)) ConsoleUi.Ok(approved);
                        else ConsoleUi.Warn(approved);
                    }
                    else if (answer.Equals("N", StringComparison.OrdinalIgnoreCase))
                    {
                        if (_access.Deny(requestId, out var denied)) ConsoleUi.Ok(denied);
                        else ConsoleUi.Warn(denied);
                    }
                    else
                    {
                        if (_access.Deny(requestId, out var denied)) ConsoleUi.Warn(denied);
                        ConsoleUi.Info("已按规则默认选择 N；继续执行输入的其他指令。");
                        await ExecuteAsync(answer);
                    }
                    continue;
                }
                if (_web?.TryGetCredentialGenDecision(out var credGenId) == true)
                {
                    var answer = line.Trim();
                    if (answer.Equals("y", StringComparison.OrdinalIgnoreCase))
                    {
                        if (_web.DecideCredentialGen(credGenId, true, out var okMsg)) ConsoleUi.Ok(okMsg);
                        else ConsoleUi.Warn(okMsg);
                    }
                    else if (answer.Equals("n", StringComparison.OrdinalIgnoreCase))
                    {
                        _web.DecideCredentialGen(credGenId, false, out var noMsg);
                        ConsoleUi.Warn(noMsg);
                    }
                    else
                    {
                        _web.DecideCredentialGen(credGenId, false, out _);
                        ConsoleUi.Info("已按默认 N 拒绝本次凭证生成；继续执行输入的其他指令。");
                        await ExecuteAsync(answer);
                    }
                    continue;
                }
                await ExecuteAsync(line.Trim());
            }
            return 0;
        }
        catch (Exception ex)
        {
            ConsoleUi.Error("宿主运行异常：" + ex);
            ConsoleUi.Pause();
            return 1;
        }
        finally
        {
            await FinalizeAsync();
        }
    }

    private async Task StartCoreAsync()
    {
        await _operationLock.WaitAsync();
        try
        {
            if (_core.IsRunning && _web?.Url is not null)
            {
                ConsoleUi.Warn("CodeChat 已经在运行。");
                return;
            }
            // 后端意外退出但页面仍在监听时，先清掉半启动状态，允许直接 start 恢复。
            if (_web?.Url is not null) await StopCoreAsync();
            Console.Clear();
            _paths.EnsureWritable();
            _config = IniConfig.Load(_paths.ConfigPath);
            var python = await new PythonLocator(_config).FindAsync();
            if (python is null)
            {
                var installer = new PythonInstaller(_paths);
                installer.PrintOffer();
                var answer = (ConsoleUi.Ask("现在安装 Python？Y/N [N]：") ?? "N").Trim();
                if (!answer.Equals("Y", StringComparison.OrdinalIgnoreCase))
                {
                    ConsoleUi.Warn("已拒绝安装 Python，CodeChat 不会启动。");
                    ConsoleUi.Pause();
                    _exit = true;
                    return;
                }
                try
                {
                    python = await installer.InstallAsync();
                    if (python is null) throw new InvalidOperationException("安装后仍未识别到 Python。");
                    _config.Set("python", "executable", python.Executable);
                    _config.Set("python", "version", python.Version);
                }
                catch (Exception ex)
                {
                    ConsoleUi.Error("Python 安装或识别失败：" + ex.Message);
                    ConsoleUi.Pause();
                    _exit = true;
                    return;
                }
            }

            ConsoleUi.Ok($"Using Python {python.Version}: {python.Executable}");
            _config.SaveAtomic(_paths.ConfigPath);
            await new DependencyWizard(python, _config).RunAsync();
            _config.SaveAtomic(_paths.ConfigPath);
            ConsoleUi.Banner(_payload!.Version);

            var runtime = await _core.StartAsync(python, _payload.PythonSource);
            try
            {
                await _web!.StartAsync(_config.GetInt("host", "http_port", 0));
            }
            catch
            {
                await _web!.StopAsync();
                await _core.StopAsync();
                throw;
            }
            if (!_noBrowser && _config.GetBool("host", "auto_open", true)) ConsoleUi.OpenBrowser(_web.Url!);
            ConsoleUi.Ok($"CodeChat started. Data dir: {_paths.DataDirectory}");
            ConsoleUi.Info("Type 'shutdown -p' to stop the tool and keep the console; type 'help' for all commands.");
        }
        catch (Exception ex)
        {
            ConsoleUi.Error("启动失败：" + ex.Message);
            if (ex is IOException or UnauthorizedAccessException)
                ConsoleUi.Info("请检查 EXE 同目录的写入权限、剩余空间和 codechat 目录占用情况。");
        }
        finally
        {
            _operationLock.Release();
        }
    }

    private async Task StopCoreAsync()
    {
        if (_web is not null) await _web.StopAsync();
        await _core.StopAsync();
        _access?.ReleaseAllActive();
    }

    private async Task ExecuteAsync(string command)
    {
        var restart = false;
        await _operationLock.WaitAsync();
        try
        {
            var parts = command.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            var verb = parts[0].ToLowerInvariant();
            switch (verb)
            {
                case "help":
                case "?":
                    PrintHelp();
                    return;
                case "clear":
                case "cls":
                    Console.Clear();
                    ConsoleUi.Info("输入 help 查看命令。");
                    return;
                case "status":
                    PrintStatus();
                    return;
                case "start":
                    if (parts.Length != 1) { PrintSyntax(); return; }
                    break;
                case "open":
                    if (parts.Length != 1 || _web?.Url is null) ConsoleUi.Warn("CodeChat 页面尚未运行。");
                    else ConsoleUi.OpenBrowser(_web.Url);
                    return;
                case "shutdown":
                    await ShutdownCommandAsync(parts);
                    restart = parts.Length == 2 && parts[1] == "-r";
                    break;
                case "reset":
                    await ResetCommandAsync(parts);
                    return;
                case "access":
                    AccessCommand(parts);
                    return;
                case "exit":
                case "quit":
                    await StopCoreAsync();
                    _exit = true;
                    return;
                default:
                    ConsoleUi.Warn("未知命令：" + command);
                    PrintSyntax();
                    return;
            }

            // start 单独放到锁外，避免启动向导与命令锁重入。
        }
        finally
        {
            _operationLock.Release();
        }

        if (command.Equals("start", StringComparison.OrdinalIgnoreCase) || restart) await StartCoreAsync();
    }

    private async Task ShutdownCommandAsync(string[] parts)
    {
        if (parts.Length != 2 || parts[1] is not ("-p" or "-s" or "-r"))
        {
            ConsoleUi.Warn("语法：shutdown -p | shutdown -s | shutdown -r");
            return;
        }
        switch (parts[1])
        {
            case "-p":
                await StopCoreAsync();
                ConsoleUi.Ok("CodeChat 工具已停止；命令框保持运行，输入 start 可再次启动。");
                break;
            case "-s":
                await StopCoreAsync();
                _exit = true;
                break;
            case "-r":
                await StopCoreAsync();
                ConsoleUi.Info("正在重新执行完整启动流程…");
                break;
        }
    }

    private void AccessCommand(string[] parts)
    {
        if (_access is null) { ConsoleUi.Warn("访问控制尚未初始化。"); return; }
        var action = parts.Length >= 2 ? parts[1].ToLowerInvariant() : "list";
        switch (action)
        {
            case "list" when parts.Length <= 2:
                var pending = _access.PendingSnapshot();
                var grants = _access.GrantSnapshot();
                Console.WriteLine();
                ConsoleUi.Info($"待处理请求 {pending.Length}；持久通行证 {grants.Length}（活动占用只保存在内存）。");
                foreach (var item in pending)
                    Console.WriteLine($"  {item.Status,-8} {item.RequestId}  客户端 {item.ClientId}  过期 {item.ExpiresUtc.ToLocalTime():yyyy-MM-dd HH:mm:ss}");
                foreach (var item in grants)
                    Console.WriteLine($"  通行证 {item.KeyPrefix}…  创建 {item.CreatedUtc.ToLocalTime():yyyy-MM-dd HH:mm:ss}  " +
                        (item.ActiveClientId is null ? "空闲" : $"占用 {item.ActiveClientId}，租约 {item.ActiveSeconds}s"));
                Console.WriteLine();
                return;
            case "clear" when parts.Length == 2:
                var clearCount = _access.Clear();
                ConsoleUi.Ok($"已销毁 {clearCount} 个持久通行证及全部待审批请求；所有浏览器需重新批准。");
                return;
            case "log" when parts.Length <= 3 && (parts.Length == 2 || int.TryParse(parts[2], out _)):
                var logCount = parts.Length == 3 ? int.Parse(parts[2]) : 50;
                var logs = _access.RecentLogs(logCount);
                Console.WriteLine();
                foreach (var item in logs)
                    Console.WriteLine($"{item.TimeUtc.ToLocalTime():yyyy-MM-dd HH:mm:ss} {item.Event,-9} {item.Interface,-24} {item.Subject,-12} {item.ClientId,-8} {item.Detail}");
                ConsoleUi.Info($"显示最近 {logs.Length} 条访问日志；完整记录位于 {_paths.AccessLogPath}");
                Console.WriteLine();
                return;
            case "clear-log" when parts.Length == 2:
                _access.ClearLogs();
                ConsoleUi.Ok("端口验证与访问日志已清空；通行证未改变。");
                return;
            case "watch" when parts.Length == 3 && parts[2].ToLowerInvariant() is "on" or "off":
                var enabled = parts[2].Equals("on", StringComparison.OrdinalIgnoreCase);
                _access.SetLiveUpdates(enabled);
                ConsoleUi.Ok("访问事件实时输出已" + (enabled ? "开启" : "关闭") + "；日志文件仍持续记录。");
                return;
            default:
                ConsoleUi.Warn("语法：access [list] | access clear | access log [1-500] | access clear-log | access watch on|off；审批时在主提示符输入 Y 或 N");
                return;
        }
    }

    private async Task ResetCommandAsync(string[] parts)
    {
        var isAll = parts.Length >= 2 && parts[1] == "-a";
        var skipBackup = isAll && parts.Length == 3 && parts[2] == "-s";
        var valid = parts.Length == 2 && parts[1] is "-c" or "-w" or "-a" || skipBackup;
        if (!valid)
        {
            ConsoleUi.Warn("语法：reset -c | reset -w | reset -a | reset -a -s");
            return;
        }

        try
        {
            await StopCoreAsync(); // 所有 reset 都先执行 shutdown -p 的同一套逻辑。
            _access?.Clear();       // 任何 reset 都销毁通行证与待审批请求，新壳不再接受旧密钥。
            switch (parts[1])
            {
                case "-c":
                    _config.ResetGeneral();
                    _config.SaveAtomic(_paths.ConfigPath);
                    ConsoleUi.Ok("常规宿主配置已重置；聊天、插件和依赖向导决定已保留。");
                    return;
                case "-w":
                    _config.ResetWizard();
                    _config.SaveAtomic(_paths.ConfigPath);
                    ConsoleUi.Ok("依赖向导历史决定已清除；已安装库未卸载。");
                    return;
                case "-a":
                    if (!Directory.Exists(_paths.DataDirectory))
                    {
                        ConsoleUi.Warn("codechat 目录不存在，无需清除。");
                    }
                    else
                    {
                        if (!skipBackup) await DataResetService.BackupAndVerifyAsync(_paths);
                        DataResetService.DeleteDataDirectory(_paths);
                        ConsoleUi.Ok(skipBackup ? "已按要求不保存备份，所有 codechat 数据已永久删除。" :
                            "备份校验通过后，codechat 数据目录已删除；命令框保持运行。");
                    }
                    _config = IniConfig.Load(string.Empty);
                    if (skipBackup) _exit = true;
                    return;
            }
        }
        catch (Exception ex)
        {
            ConsoleUi.Error("重置失败：" + ex.Message);
            ConsoleUi.Info("未报告成功的数据不会被视为已删除；命令框保持运行，可检查占用或权限后重试。");
        }
    }

    private void PrintStatus()
    {
        Console.WriteLine();
        ConsoleUi.Info($"状态：{(_web?.Url is not null && _core.IsRunning ? "运行中" : "已停止")}");
        ConsoleUi.Info($"载荷版本：{_payload?.Version ?? "未加载"}");
        if (_web?.Url is not null) ConsoleUi.Info("页面：" + _web.Url);
        if (_core.Current is { } runtime) ConsoleUi.Info($"后端：{runtime.BaseAddress}；实例：{runtime.Instance[..8]}");
        ConsoleUi.Info($"Python：{_config.Get("python", "version", "未识别")} {_config.Get("python", "executable")}");
        ConsoleUi.Info("数据目录：" + _paths.DataDirectory);
        ConsoleUi.Info("宿主配置：" + _paths.ConfigPath);
        Console.WriteLine();
    }

    private static void PrintSyntax() => ConsoleUi.Info("输入 help 查看完整语法。");

    private static void PrintHelp()
    {
        Console.WriteLine();
        Console.WriteLine("命令                                  功能");
        Console.WriteLine("  start                               启动已停止的 CodeChat，重新执行环境与依赖检查");
        Console.WriteLine("  open                                在默认浏览器打开本机页面");
        Console.WriteLine("  status                              显示页面、后端、Python 和数据目录状态");
        Console.WriteLine("  shutdown -p                         停止页面、Python、子进程和自有 llama；保留命令框");
        Console.WriteLine("  shutdown -s                         完整关闭并结束 CodeChat.exe，不删除数据");
        Console.WriteLine("  shutdown -r                         不结束命令框，先停止再重新执行完整启动流程");
        Console.WriteLine("  reset -c                            先停止；重置常规宿主配置，保留向导决定和业务数据");
        Console.WriteLine("  reset -w                            先停止；清除 pip 向导历史决定，不卸载已安装库");
        Console.WriteLine("  reset -a                            先停止；备份并逐文件校验 ZIP，再删除 codechat，壳保留");
        Console.WriteLine("  reset -a -s                         先停止；不备份，永久删除全部数据，然后结束 EXE");
        Console.WriteLine("  Y / N                               120 秒内批准或拒绝当前访问请求");
        Console.WriteLine("  其他指令                            有待审批请求时默认 N，然后正常执行该指令");
        Console.WriteLine("  access [list]                       查看审批请求、持久通行证及活动客户端占用");
        Console.WriteLine("  access clear                        销毁全部通行证和待审批请求，浏览器需重新批准");
        Console.WriteLine("  access log [1-500]                  查看端口验证与接口访问日志");
        Console.WriteLine("  access clear-log                    清空访问日志，不改变通行证");
        Console.WriteLine("  access watch on|off                 开关访问事件实时输出，文件日志始终记录");
        Console.WriteLine("  clear / cls                         清空命令框");
        Console.WriteLine("  exit / quit                         等同于 shutdown -s");
        Console.WriteLine("  help / ?                            显示本帮助");
        Console.WriteLine();
        Console.WriteLine("启动期间依赖命令：pip all | pip 1+3+5 | N");
        Console.WriteLine("启动参数：--no-browser（不自动打开浏览器）");
        Console.WriteLine();
    }

    public void RequestEmergencyShutdown()
    {
        if (Interlocked.Exchange(ref _emergencyStarted, 1) != 0) return;
        _exit = true;
        _ = Task.Run(() =>
        {
            try { FinalizeAsync().GetAwaiter().GetResult(); }
            finally { Environment.Exit(0); }
        });
    }

    public void EmergencyShutdownSync()
    {
        try { FinalizeAsync().GetAwaiter().GetResult(); } catch { }
    }

    private async Task FinalizeAsync()
    {
        await _finalLock.WaitAsync();
        try
        {
            if (_finalized) return;
            _finalized = true;
            try { await StopCoreAsync(); }
            catch (Exception ex) { ConsoleUi.Warn("关闭清理出现异常：" + ex.Message); }
            if (_web is not null) await _web.DisposeAsync();
        }
        finally
        {
            _finalLock.Release();
        }
    }

    public void Dispose() => EmergencyShutdownSync();
}
