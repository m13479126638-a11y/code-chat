using System.Security.Cryptography;
using System.Text;
using CodeChat.Host;

Console.OutputEncoding = new UTF8Encoding(false);
Console.InputEncoding = Encoding.UTF8;

var paths = new HostPaths();
var noBrowser = args.Contains("--no-browser", StringComparer.OrdinalIgnoreCase) ||
                string.Equals(Environment.GetEnvironmentVariable("CODECHAT_NO_BROWSER"), "1");

using var app = new CodeChatApplication(paths, noBrowser);
Mutex? singleInstance = null;
if (OperatingSystem.IsWindows())
{
    var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(paths.ExeDirectory.ToUpperInvariant())))[..24];
    singleInstance = new Mutex(true, $@"Local\CodeChat_{key}", out var created);
    if (!created)
    {
        ConsoleUi.Error("此目录中的 CodeChat 已经在运行。请先关闭现有实例。");
        ConsoleUi.Pause();
        return 2;
    }
}

Console.CancelKeyPress += (_, e) =>
{
    e.Cancel = true;
    app.RequestEmergencyShutdown();
};
AppDomain.CurrentDomain.ProcessExit += (_, _) => app.EmergencyShutdownSync();

try
{
    return await app.RunAsync();
}
finally
{
    singleInstance?.ReleaseMutex();
    singleInstance?.Dispose();
}
