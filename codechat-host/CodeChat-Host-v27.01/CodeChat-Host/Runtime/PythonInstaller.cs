using System.Diagnostics;
using System.Security.Cryptography;
using System.Text.Json;

namespace CodeChat.Host;

internal sealed class PythonInstaller(HostPaths paths)
{
    private const string Version = "3.12.10";
    private const string FileName = "python-3.12.10-amd64.exe";
    private const string Url = "https://www.python.org/ftp/python/3.12.10/python-3.12.10-amd64.exe";
    private const long ExpectedBytes = 26964224;
    private const string ExpectedSha256 = "67b5635e80ea51072b87941312d00ec8927c4db9ba18938f7ad2d27b328b95fb";

    public void PrintOffer()
    {
        Console.WriteLine();
        ConsoleUi.Warn("未检测到兼容的 Python 3.9～3.13。核心后端无法启动。");
        ConsoleUi.Info($"可安装 Python {Version} x64（当前用户，无需管理员权限）。");
        ConsoleUi.Info($"预计下载：{ConsoleUi.Size(ExpectedBytes)}；预计安装占用：约 120 MB（组件不同会有变化）。");
        ConsoleUi.Info("安装包来自 python.org，下载后校验 SHA-256 与 Authenticode 数字签名。");
    }

    public async Task<PythonInstallation?> InstallAsync()
    {
        if (!OperatingSystem.IsWindows())
            throw new PlatformNotSupportedException("自动安装仅支持 Windows x64；请手动安装 Python 后重试。");
        if (!Environment.Is64BitOperatingSystem)
            throw new PlatformNotSupportedException("当前自动安装包为 x64；请在 32 位系统上手动安装 Python。");

        Directory.CreateDirectory(paths.CacheDirectory);
        var installer = Path.Combine(paths.CacheDirectory, FileName);
        if (!File.Exists(installer) || !await VerifyHashAsync(installer, false))
        {
            await DownloadAsync(installer);
        }
        else
        {
            ConsoleUi.Ok("已使用缓存中校验通过的 Python 安装包。");
        }

        if (!await VerifyHashAsync(installer, true))
            throw new InvalidDataException("Python 安装包 SHA-256 校验失败，已停止安装。");
        await VerifyAuthenticodeAsync(installer);
        ConsoleUi.Ok("安装包哈希与数字签名验证通过。");

        var target = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "Programs", "Python", "Python312");
        ConsoleUi.Info("正在运行 Python 官方安装器；安装器窗口显示实际安装进度。");
        var info = new ProcessStartInfo
        {
            FileName = installer,
            UseShellExecute = false,
            CreateNoWindow = false,
            WorkingDirectory = paths.CacheDirectory,
        };
        foreach (var arg in new[]
                 {
                     "/passive", "/norestart", "InstallAllUsers=0", "PrependPath=0",
                     "Include_test=0", "Include_doc=0", "Include_launcher=0",
                     "Include_tcltk=0", "Include_pip=1", "Include_debug=0", "Include_symbols=0",
                     "SimpleInstall=1", $"TargetDir={target}"
                 }) info.ArgumentList.Add(arg);

        using var process = Process.Start(info) ?? throw new InvalidOperationException("无法启动 Python 安装器。");
        await process.WaitForExitAsync();
        if (process.ExitCode != 0 && process.ExitCode != 3010)
            throw new InvalidOperationException($"Python 安装器返回代码 {process.ExitCode}；可能已取消或安装失败。");
        if (process.ExitCode == 3010) ConsoleUi.Warn("安装器要求稍后重启 Windows。");

        var executable = Path.Combine(target, "python.exe");
        if (!File.Exists(executable))
            throw new FileNotFoundException("安装完成，但没有找到 python.exe。", executable);
        var check = await ProcessRunner.RunAsync(executable,
            ["-X", "utf8", "-c", "import sys;print(sys.version.split()[0])"], TimeSpan.FromSeconds(15));
        if (!check.Success) throw new InvalidOperationException("Python 安装后的启动验证失败：" + check.StandardError);
        return new PythonInstallation(executable, check.StandardOutput.Split('\n').Last().Trim(), 3, 12);
    }

    private static async Task DownloadAsync(string destination)
    {
        var temp = destination + ".download";
        try
        {
            using var client = new HttpClient { Timeout = TimeSpan.FromMinutes(30) };
            using var response = await client.GetAsync(Url, HttpCompletionOption.ResponseHeadersRead);
            response.EnsureSuccessStatusCode();
            var total = response.Content.Headers.ContentLength ?? ExpectedBytes;
            if (total != ExpectedBytes)
                throw new InvalidDataException($"服务器返回大小 {total}，与固定安装包大小 {ExpectedBytes} 不一致。");
            ConsoleUi.ResetProgress();
            await using var input = await response.Content.ReadAsStreamAsync();
            await using var output = new FileStream(temp, FileMode.Create, FileAccess.Write, FileShare.None);
            var buffer = new byte[128 * 1024];
            long current = 0;
            int read;
            while ((read = await input.ReadAsync(buffer)) > 0)
            {
                await output.WriteAsync(buffer.AsMemory(0, read));
                current += read;
                ConsoleUi.Progress("下载 Python", current, total);
            }
            await output.FlushAsync();
            output.Close();
            if (current != ExpectedBytes)
                throw new InvalidDataException($"下载不完整：{current}/{ExpectedBytes} 字节。");
            File.Move(temp, destination, true);
            ConsoleUi.Ok("Python 安装包下载完成。");
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }

    private static async Task<bool> VerifyHashAsync(string path, bool report)
    {
        try
        {
            await using var stream = File.OpenRead(path);
            var hash = await SHA256.HashDataAsync(stream);
            var valid = string.Equals(Convert.ToHexString(hash), ExpectedSha256, StringComparison.OrdinalIgnoreCase);
            if (!valid && report) ConsoleUi.Error("安装包 SHA-256 不匹配。");
            return valid;
        }
        catch { return false; }
    }

    private static async Task VerifyAuthenticodeAsync(string path)
    {
        const string script = "$s=Get-AuthenticodeSignature -LiteralPath $args[0];" +
                              "[pscustomobject]@{Status=[string]$s.Status;Subject=[string]$s.SignerCertificate.Subject}|ConvertTo-Json -Compress";
        ProcessResult result;
        try
        {
            result = await ProcessRunner.RunAsync("powershell.exe",
                ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script, "-args", path],
                TimeSpan.FromSeconds(30));
        }
        catch (Exception ex)
        {
            throw new InvalidOperationException("无法调用 Windows Authenticode 验证：" + ex.Message, ex);
        }
        if (!result.Success)
            throw new InvalidOperationException("Authenticode 验证执行失败：" + result.StandardError);
        using var json = JsonDocument.Parse(result.StandardOutput.Split('\n').Last().Trim());
        var status = json.RootElement.GetProperty("Status").GetString() ?? string.Empty;
        var subject = json.RootElement.GetProperty("Subject").GetString() ?? string.Empty;
        if (!string.Equals(status, "Valid", StringComparison.OrdinalIgnoreCase) ||
            !subject.Contains("Python Software Foundation", StringComparison.OrdinalIgnoreCase))
            throw new InvalidDataException($"Python 安装包数字签名无效：{status}；签名者：{subject}");
    }
}
