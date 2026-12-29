namespace CodeChat.Host;

internal sealed class HostPaths
{
    public HostPaths()
    {
        // 单文件发布时 BaseDirectory 就是 EXE 所在目录；dotnet run 时则是当前构建输出目录。
        ExeDirectory = AppContext.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        DataDirectory = Path.Combine(ExeDirectory, "codechat");
        ConfigPath = Path.Combine(DataDirectory, "config.ini");
        CoreConfigPath = Path.Combine(DataDirectory, "core_config.json");
        RuntimeDirectory = Path.Combine(DataDirectory, "host");
        LlamaRegistryPath = Path.Combine(RuntimeDirectory, "llama-owned.json");
        AccessStorePath = Path.Combine(RuntimeDirectory, "access-grants.json");
        AccessLogPath = Path.Combine(RuntimeDirectory, "access-log.jsonl");
        CacheDirectory = Path.Combine(DataDirectory, "cache");
    }

    public string ExeDirectory { get; }
    public string DataDirectory { get; }
    public string ConfigPath { get; }
    public string CoreConfigPath { get; }
    public string RuntimeDirectory { get; }
    public string LlamaRegistryPath { get; }
    public string AccessStorePath { get; }
    public string AccessLogPath { get; }
    public string CacheDirectory { get; }

    public void EnsureWritable()
    {
        Directory.CreateDirectory(DataDirectory);
        Directory.CreateDirectory(RuntimeDirectory);
        Directory.CreateDirectory(CacheDirectory);
        var probe = Path.Combine(RuntimeDirectory, $".write-{Guid.NewGuid():N}.tmp");
        try
        {
            using (var stream = new FileStream(probe, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                stream.WriteByte(0x43);
        }
        finally
        {
            if (File.Exists(probe)) File.Delete(probe);
        }
    }
}
