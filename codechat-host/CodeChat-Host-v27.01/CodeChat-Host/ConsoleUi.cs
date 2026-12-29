using System.Diagnostics;
using System.Globalization;

namespace CodeChat.Host;

internal static class ConsoleUi
{
    private static readonly object Sync = new();
    private static int _lastProgress = -1;

    public static void Banner(string version)
    {
        const int interiorWidth = 69;
        WriteLine("╔" + new string('═', interiorWidth) + "╗", ConsoleColor.DarkCyan);
        WriteLine("║  ██████╗ ██████╗ ██████╗ ███████╗ ██████╗██╗  ██╗ █████╗ ████████╗  ║", ConsoleColor.Cyan);
        WriteLine("║ ██╔════╝██╔═══██╗██╔══██╗██╔════╝██╔════╝██║  ██║██╔══██╗╚══██╔══╝  ║", ConsoleColor.Cyan);
        WriteLine("║ ██║     ██║   ██║██║  ██║█████╗  ██║     ███████║███████║   ██║     ║", ConsoleColor.Cyan);
        WriteLine("║ ██║     ██║   ██║██║  ██║██╔══╝  ██║     ██╔══██║██╔══██║   ██║     ║", ConsoleColor.Cyan);
        WriteLine("║ ╚██████╗╚██████╔╝██████╔╝███████╗╚██████╗██║  ██║██║  ██║   ██║     ║", ConsoleColor.Cyan);
        WriteLine("║  ╚═════╝ ╚═════╝ ╚═════╝ ╚══════╝ ╚═════╝╚═╝  ╚═╝╚═╝  ╚═╝   ╚═╝     ║", ConsoleColor.Cyan);
        WriteLine("╠" + new string('═', interiorWidth) + "╣", ConsoleColor.DarkCyan);
        var branding = $"v{version}&github.com/m13479126638-a11y/code-chat";
        var left = Math.Max(0, (interiorWidth - branding.Length) / 2);
        var right = Math.Max(0, interiorWidth - branding.Length - left);
        WriteLine("║" + new string(' ', left) + branding + new string(' ', right) + "║", ConsoleColor.Gray);
        WriteLine("╚" + new string('═', interiorWidth) + "╝", ConsoleColor.DarkCyan);
        Console.WriteLine();
        WriteLine("Enter help to view commands.", ConsoleColor.DarkGray);
        Console.WriteLine();
    }

    public static void Info(string text) => WriteLine("[INFO  ] " + text, ConsoleColor.Gray);
    public static void Ok(string text) => WriteLine("[DONE  ] " + text, ConsoleColor.Green);
    public static void Warn(string text) => WriteLine("[WARN  ] " + text, ConsoleColor.Yellow);
    public static void Error(string text) => WriteLine("[ERROR ] " + text, ConsoleColor.Red);
    public static void Core(string text) => WriteLine("[CORE] " + text, ConsoleColor.DarkGray);

    public static void WriteLine(string text, ConsoleColor color)
    {
        lock (Sync)
        {
            var old = Console.ForegroundColor;
            Console.ForegroundColor = color;
            Console.WriteLine(text);
            Console.ForegroundColor = old;
        }
    }

    public static string? Prompt(string text = "CodeChat> ")
    {
        lock (Sync)
        {
            Console.ForegroundColor = ConsoleColor.White;
            Console.Write(text);
            Console.ResetColor();
        }
        return Console.ReadLine();
    }

    public static string? Ask(string text)
    {
        lock (Sync)
        {
            Console.Write(text);
        }
        return Console.ReadLine();
    }

    public static void Pause()
    {
        Console.WriteLine("按 Enter 退出…");
        try { Console.ReadLine(); } catch { }
    }

    public static void Progress(string label, long current, long total)
    {
        var percent = total > 0 ? (int)Math.Min(100, current * 100L / total) : -1;
        if (percent == _lastProgress && current != total) return;
        _lastProgress = percent;
        lock (Sync)
        {
            if (percent >= 0)
                Console.Write($"\r{label} {percent,3}%  {Size(current)} / {Size(total)}    ");
            else
                Console.Write($"\r{label} {Size(current)}    ");
            if (current == total) Console.WriteLine();
        }
    }

    public static void ResetProgress() => _lastProgress = -1;

    public static string Size(long bytes)
    {
        string[] units = ["B", "KB", "MB", "GB"];
        double value = bytes;
        var unit = 0;
        while (value >= 1024 && unit < units.Length - 1) { value /= 1024; unit++; }
        return value.ToString(unit == 0 ? "0" : "0.0", CultureInfo.InvariantCulture) + " " + units[unit];
    }

    public static void OpenBrowser(string url)
    {
        try
        {
            if (OperatingSystem.IsWindows())
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            else if (OperatingSystem.IsMacOS())
            {
                Process.Start("open", url);
            }
            else
            {
                Process.Start("xdg-open", url);
            }
        }
        catch (Exception ex)
        {
            Warn("浏览器自动打开失败，请手动访问上方地址：" + ex.Message);
        }
    }
}
