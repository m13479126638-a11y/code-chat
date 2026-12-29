using System.Text.Json;
using System.Runtime.Versioning;
using Microsoft.Win32;

namespace CodeChat.Host;

internal sealed record PythonInstallation(string Executable, string Version, int Major, int Minor);

internal sealed class PythonLocator(IniConfig config)
{
    // 与用户提供的环境检查脚本同源：由实际运行的解释器报告自身，而非猜测安装路径。
    private const string Probe = """
import sys,json,platform
current=sys.version_info
print(json.dumps({
    'executable':sys.executable,
    'version':sys.version.split()[0],
    'major':current.major,
    'minor':current.minor,
    'micro':current.micro,
    'system':platform.system(),
    'release':platform.release(),
    'architecture':platform.machine(),
    'compiler':platform.python_compiler(),
    'implementation':platform.python_implementation(),
    'is_64bit':sys.maxsize>2**32,
    'is_venv':sys.prefix!=sys.base_prefix,
},ensure_ascii=False))
""";

    private sealed record Candidate(string Command, string Source, string[] PrefixArguments);

    public async Task<PythonInstallation?> FindAsync()
    {
        // 当前 PATH 的解释器优先且只探测一次；它能运行时绝不改选其他 Python。
        // 只有 PATH 检测失败，才依次尝试系统通用发现机制，避免新目录没有 config.ini
        // 时把已经安装的 Python 误判为不存在，并重复进入安装向导。
        var candidates = new List<Candidate>
        {
            new("python", "python-command", Array.Empty<string>()),
        };
        if (OperatingSystem.IsWindows()) candidates.AddRange(WindowsCandidates());
        var saved = config.Get("python", "executable");
        if (!string.IsNullOrWhiteSpace(saved))
            candidates.Add(new Candidate(saved, "config-fallback", Array.Empty<string>()));

        foreach (var candidate in candidates)
        {
            JsonDocument? json = null;
            try
            {
                var arguments = candidate.PrefixArguments.Concat(new[] { "-X", "utf8", "-c", Probe });
                var result = await ProcessRunner.RunAsync(candidate.Command, arguments, TimeSpan.FromSeconds(10));
                if (!result.Success || result.StandardOutput.Length == 0) continue;
                var line = result.StandardOutput.Split('\n', StringSplitOptions.RemoveEmptyEntries).Last().Trim();
                json = JsonDocument.Parse(line);
                var root = json.RootElement;
                var executable = root.GetProperty("executable").GetString() ?? string.Empty;
                var major = root.GetProperty("major").GetInt32();
                var minor = root.GetProperty("minor").GetInt32();
                var version = root.GetProperty("version").GetString() ?? $"{major}.{minor}";
                if (executable.Length == 0) continue;

                if (major != 3 || minor is < 9 or > 13)
                {
                    // PATH 是用户明确选择的当前环境，其不兼容版本不能被后台搜索悄悄替换。
                    // 后备候选按受支持版本发现；若回答不一致则忽略该候选，继续验证下一个。
                    if (candidate.Source == "python-command")
                    {
                        ConsoleUi.Warn($"Python {version} is outside the supported range 3.9-3.13.");
                        return null;
                    }
                    continue;
                }

                var selected = new PythonInstallation(executable, version, major, minor);
                config.Set("python", "executable", selected.Executable);
                config.Set("python", "version", selected.Version);
                config.Set("python", "source", candidate.Source);
                config.Set("python", "implementation", root.GetProperty("implementation").GetString() ?? string.Empty);
                config.Set("python", "platform", root.GetProperty("system").GetString() + " " + root.GetProperty("release").GetString());
                config.Set("python", "architecture", root.GetProperty("architecture").GetString() ?? string.Empty);
                config.Set("python", "is_64bit", root.GetProperty("is_64bit").GetBoolean() ? "true" : "false");
                config.Set("python", "virtual_environment", root.GetProperty("is_venv").GetBoolean() ? "true" : "false");
                config.Set("python", "verified_utc", DateTime.UtcNow.ToString("O"));
                return selected;
            }
            catch
            {
                // 命令不存在、权限不足、超时或返回不可解析时，继续验证下一个通用候选。
            }
            finally
            {
                json?.Dispose();
            }
        }

        ConsoleUi.Info(OperatingSystem.IsWindows()
            ? "Python detection tried PATH, Python Launcher, registered installs, standard per-user folders and config.ini."
            : "Python detection tried the current PATH and config.ini.");
        return null;
    }

    [SupportedOSPlatform("windows")]
    private static IEnumerable<Candidate> WindowsCandidates()
    {
        // Python Launcher 按版本调用；不支持的小版本会快速返回失败，不读取或猜测安装路径。
        for (var minor = 13; minor >= 9; minor--)
            yield return new Candidate("py", $"py-launcher-3.{minor}", new[] { $"-3.{minor}" });

        foreach (var candidate in RegisteredCandidates()) yield return candidate;

        // python.org 当前用户安装的标准布局，也覆盖本宿主 Include_launcher=0、PrependPath=0
        // 的安装方式。这里只使用系统提供的 LocalAppData，不包含任何用户专属绝对路径。
        var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs", "Python");
        for (var minor = 13; minor >= 9; minor--)
        {
            foreach (var folder in new[] { $"Python3{minor}", $"Python3{minor}-32" })
            {
                var executable = Path.Combine(root, folder, "python.exe");
                if (File.Exists(executable))
                    yield return new Candidate(executable, $"standard-install-3.{minor}", Array.Empty<string>());
            }
        }
    }

    [SupportedOSPlatform("windows")]
    private static IEnumerable<Candidate> RegisteredCandidates()
    {
        var found = new List<(int Minor, int HivePriority, string Executable, string Source)>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            try
            {
                using var baseKey = RegistryKey.OpenBaseKey(hive, view);
                using var pythonCore = baseKey.OpenSubKey(@"Software\Python\PythonCore");
                if (pythonCore is null) continue;
                foreach (var versionName in pythonCore.GetSubKeyNames())
                {
                    var parts = versionName.Split('.');
                    if (parts.Length < 2 || parts[0] != "3" || !int.TryParse(parts[1], out var minor) ||
                        minor is < 9 or > 13) continue;
                    try
                    {
                        using var install = pythonCore.OpenSubKey(versionName + @"\InstallPath");
                        if (install is null) continue;
                        var executable = Convert.ToString(install.GetValue("ExecutablePath")) ?? string.Empty;
                        if (executable.Length == 0)
                        {
                            var directory = Convert.ToString(install.GetValue(null)) ?? string.Empty;
                            if (directory.Length > 0)
                                executable = directory.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)
                                    ? directory : Path.Combine(directory, "python.exe");
                        }
                        if (!File.Exists(executable) || !seen.Add(Path.GetFullPath(executable))) continue;
                        found.Add((minor, hive == RegistryHive.CurrentUser ? 0 : 1, executable,
                            $"registry-{hive}-3.{minor}"));
                    }
                    catch
                    {
                        // 单个卸载残留或无权读取的键不影响其他安装。
                    }
                }
            }
            catch
            {
                // 注册表视图在当前系统不可用或没有权限时，继续其他发现方式。
            }
        }
        return found.OrderByDescending(x => x.Minor).ThenBy(x => x.HivePriority)
            .Select(x => new Candidate(x.Executable, x.Source, Array.Empty<string>())).ToArray();
    }
}
