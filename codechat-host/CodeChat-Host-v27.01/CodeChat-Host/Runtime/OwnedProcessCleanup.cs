using System.Diagnostics;
using System.Text.Json;

namespace CodeChat.Host;

internal static class OwnedProcessCleanup
{
    public static async Task CleanupLlamaAsync(string registryPath, string instance)
    {
        if (!File.Exists(registryPath)) return;
        try
        {
            using var json = JsonDocument.Parse(await File.ReadAllTextAsync(registryPath));
            if (!string.Equals(json.RootElement.GetProperty("instance").GetString(), instance, StringComparison.Ordinal))
                return;
            foreach (var row in json.RootElement.GetProperty("processes").EnumerateArray())
            {
                var pid = row.GetProperty("pid").GetInt32();
                var expectedStart = row.TryGetProperty("process_start", out var start) ? start.GetDouble() : 0;
                if (pid <= 0 || expectedStart <= 0) continue; // 无启动时间宁可留给 Job Object，也不冒险误杀复用 PID。
                try
                {
                    using var process = Process.GetProcessById(pid);
                    if (!process.ProcessName.Contains("llama-server", StringComparison.OrdinalIgnoreCase)) continue;
                    var actualStart = new DateTimeOffset(process.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds() / 1000.0;
                    if (Math.Abs(actualStart - expectedStart) > 2.0) continue;
                    process.Kill(true);
                    await process.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(8));
                }
                catch { }
            }
        }
        catch { }
    }
}
