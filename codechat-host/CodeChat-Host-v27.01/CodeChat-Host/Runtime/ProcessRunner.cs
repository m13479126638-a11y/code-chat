using System.Diagnostics;
using System.Text;

namespace CodeChat.Host;

internal sealed record ProcessResult(int ExitCode, string StandardOutput, string StandardError, bool TimedOut)
{
    public bool Success => !TimedOut && ExitCode == 0;
}

internal static class ProcessRunner
{
    public static async Task<ProcessResult> RunAsync(
        string fileName,
        IEnumerable<string> arguments,
        TimeSpan timeout,
        string? workingDirectory = null,
        IReadOnlyDictionary<string, string>? environment = null,
        Action<string>? outputLine = null,
        Action<string>? errorLine = null,
        CancellationToken cancellationToken = default)
    {
        var info = new ProcessStartInfo
        {
            FileName = fileName,
            WorkingDirectory = workingDirectory ?? Environment.CurrentDirectory,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8,
            StandardErrorEncoding = Encoding.UTF8,
        };
        foreach (var argument in arguments) info.ArgumentList.Add(argument);
        if (environment != null)
            foreach (var item in environment) info.Environment[item.Key] = item.Value;

        using var process = new Process { StartInfo = info, EnableRaisingEvents = true };
        process.Start();
        var stdout = new StringBuilder();
        var stderr = new StringBuilder();
        var sync = new object();

        async Task PumpAsync(StreamReader reader, StringBuilder target, Action<string>? callback)
        {
            while (true)
            {
                var line = await reader.ReadLineAsync(cancellationToken);
                if (line is null) break;
                lock (sync) target.AppendLine(line);
                callback?.Invoke(line);
            }
        }

        var outTask = PumpAsync(process.StandardOutput, stdout, outputLine);
        var errTask = PumpAsync(process.StandardError, stderr, errorLine);
        var waitTask = process.WaitForExitAsync(cancellationToken);
        var completed = await Task.WhenAny(waitTask, Task.Delay(timeout, cancellationToken));
        var timedOut = completed != waitTask;
        if (timedOut)
        {
            try { process.Kill(true); } catch { }
            await process.WaitForExitAsync(CancellationToken.None);
        }
        else
        {
            await waitTask;
        }
        await Task.WhenAll(outTask, errTask);
        return new ProcessResult(timedOut ? -1 : process.ExitCode,
            stdout.ToString().Trim(), stderr.ToString().Trim(), timedOut);
    }
}
