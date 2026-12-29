using System.Text;

namespace CodeChat.Host;

internal sealed class IniConfig
{
    private readonly Dictionary<string, Dictionary<string, string>> _sections =
        new(StringComparer.OrdinalIgnoreCase);

    private IniConfig() { }

    public static IniConfig Load(string path)
    {
        var ini = new IniConfig();
        if (!File.Exists(path))
        {
            ini.SetDefaults();
            return ini;
        }

        var section = string.Empty;
        foreach (var raw in File.ReadLines(path))
        {
            var line = raw.Trim();
            if (line.Length == 0 || line.StartsWith(';') || line.StartsWith('#')) continue;
            if (line.StartsWith('[') && line.EndsWith(']'))
            {
                section = line[1..^1].Trim();
                ini.Section(section);
                continue;
            }
            var split = line.IndexOf('=');
            if (split <= 0) continue;
            ini.Set(section, line[..split].Trim(), line[(split + 1)..].Trim());
        }
        ini.SetDefaults();
        return ini;
    }

    private void SetDefaults()
    {
        if (Get("host", "auto_open", string.Empty).Length == 0) Set("host", "auto_open", "true");
        if (Get("host", "http_port", string.Empty).Length == 0) Set("host", "http_port", "0");
        if (Get("host", "format", string.Empty).Length == 0) Set("host", "format", "1");
    }

    private Dictionary<string, string> Section(string name)
    {
        if (!_sections.TryGetValue(name, out var values))
        {
            values = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            _sections[name] = values;
        }
        return values;
    }

    public string Get(string section, string key, string fallback = "") =>
        _sections.TryGetValue(section, out var values) && values.TryGetValue(key, out var value)
            ? value : fallback;

    public bool GetBool(string section, string key, bool fallback) =>
        bool.TryParse(Get(section, key, string.Empty), out var value) ? value : fallback;

    public int GetInt(string section, string key, int fallback) =>
        int.TryParse(Get(section, key, string.Empty), out var value) ? value : fallback;

    public void Set(string section, string key, string value) => Section(section)[key] = value;

    public void RemoveSection(string section) => _sections.Remove(section);

    public void ResetWizard()
    {
        foreach (var name in _sections.Keys.Where(x => x.StartsWith("wizard.", StringComparison.OrdinalIgnoreCase)).ToArray())
            _sections.Remove(name);
    }

    public void ResetGeneral()
    {
        foreach (var name in _sections.Keys.Where(x => !x.StartsWith("wizard.", StringComparison.OrdinalIgnoreCase)).ToArray())
            _sections.Remove(name);
        SetDefaults();
    }

    public void SaveAtomic(string path)
    {
        var directory = Path.GetDirectoryName(path) ?? throw new InvalidOperationException("配置路径无效");
        Directory.CreateDirectory(directory);
        var builder = new StringBuilder();
        builder.AppendLine("; CodeChat.exe 宿主配置。核心程序不在此文件中。");
        foreach (var section in _sections.OrderBy(x => x.Key, StringComparer.OrdinalIgnoreCase))
        {
            builder.Append('[').Append(section.Key).AppendLine("]");
            foreach (var item in section.Value.OrderBy(x => x.Key, StringComparer.OrdinalIgnoreCase))
                builder.Append(item.Key).Append('=').AppendLine(item.Value);
            builder.AppendLine();
        }

        var temp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
            {
                writer.Write(builder.ToString());
                writer.Flush();
                stream.Flush(true);
            }
            File.Move(temp, path, true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }
}
