using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace CodeChat.Host;

internal sealed class PayloadPackage
{
    public const string HtmlName = "web/index.html";
    public const string MainScriptName = "web/js/main.js";

    private readonly Dictionary<string, byte[]> _files;
    private string? _pythonSource;

    private PayloadPackage(string version, Dictionary<string, byte[]> files, byte[] toolManualBytes)
    {
        Version = version;
        _files = files;
        ToolManualBytes = toolManualBytes;
    }

    public string Version { get; }
    public byte[] ToolManualBytes { get; }
    public byte[] HtmlBytes => GetFile(HtmlName);
    public byte[] MainScriptBytes => GetFile(MainScriptName);
    public string PythonSource => _pythonSource ??= BuildPythonSource();
    public IEnumerable<string> WebAssetNames => _files.Keys
        .Where(x => x.StartsWith("web/", StringComparison.Ordinal) &&
                    !x.Equals(HtmlName, StringComparison.Ordinal))
        .OrderBy(x => x, StringComparer.Ordinal);

    public byte[] GetFile(string name) => _files.TryGetValue(name, out var content)
        ? content
        : throw new InvalidDataException($"内嵌 ZIP 缺少 {name}。");

    public static PayloadPackage Load()
    {
        using var resource = Assembly.GetExecutingAssembly().GetManifestResourceStream("CodeChat.payload.zip")
            ?? throw new InvalidOperationException("EXE 中没有找到内嵌 payload.zip。");
        using var zip = new ZipArchive(resource, ZipArchiveMode.Read, false);
        var files = new Dictionary<string, byte[]>(StringComparer.Ordinal);
        foreach (var entry in zip.Entries.Where(x => !string.IsNullOrEmpty(x.Name)))
        {
            var name = entry.FullName.Replace('\\', '/');
            if (name.StartsWith("/", StringComparison.Ordinal) || name.Contains(':', StringComparison.Ordinal) ||
                name.Split('/').Any(x => x is ".." or ""))
                throw new InvalidDataException($"内嵌文件路径不安全：{entry.FullName}");
            if (entry.Length > 8 * 1024 * 1024)
                throw new InvalidDataException($"内嵌文件异常大：{name}");
            using var input = entry.Open();
            using var memory = new MemoryStream(entry.Length > int.MaxValue ? 0 : (int)entry.Length);
            input.CopyTo(memory);
            if (!files.TryAdd(name, memory.ToArray()))
                throw new InvalidDataException($"内嵌 ZIP 存在重复文件：{name}");
        }

        foreach (var required in new[]
                 {
                     "manifest.json", HtmlName, MainScriptName, "web/css/style.css",
                     "web/js/core-math.js", "core_server.py",
                 })
            if (!files.ContainsKey(required)) throw new InvalidDataException($"内嵌 ZIP 缺少 {required}。");

        using var manifest = JsonDocument.Parse(files["manifest.json"]);
        var root = manifest.RootElement;
        if (root.GetProperty("format").GetInt32() != 2)
            throw new InvalidDataException("不支持的模块化 payload 清单格式。");
        var version = root.GetProperty("version").GetString() ?? "unknown";
        var hashes = root.GetProperty("sha256");
        var listed = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in hashes.EnumerateObject())
        {
            if (!files.TryGetValue(item.Name, out var content))
                throw new InvalidDataException($"清单中的内嵌文件不存在：{item.Name}");
            var expected = item.Value.GetString() ?? string.Empty;
            var actual = Convert.ToHexString(SHA256.HashData(content)).ToLowerInvariant();
            if (!string.Equals(expected, actual, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException($"内嵌文件哈希校验失败：{item.Name}");
            listed.Add(item.Name);
        }
        foreach (var name in files.Keys.Where(x => x != "manifest.json"))
            if (!listed.Contains(name)) throw new InvalidDataException($"内嵌文件未纳入哈希清单：{name}");

        var modules = ModuleNames(files).ToArray();
        if (modules.Length == 0 || !modules[0].EndsWith("/00_core.py", StringComparison.Ordinal) ||
            !modules[^1].EndsWith("/14_aiork.py", StringComparison.Ordinal))
            throw new InvalidDataException("后端模块分片不完整或顺序无效。");

        // .t 手册独立于 payload.zip 内嵌在 EXE 中；原始字节只进内存，不释放到运行目录。
        using var manualResource = Assembly.GetExecutingAssembly().GetManifestResourceStream("CodeChat.tool-manual.t")
            ?? throw new InvalidDataException("EXE 中缺少内嵌 .t 手册资源。");
        using var manualMemory = new MemoryStream();
        manualResource.CopyTo(manualMemory);
        if (manualMemory.Length == 0 || manualMemory.Length > 4 * 1024 * 1024)
            throw new InvalidDataException("内嵌 .t 手册大小无效。");
        return new PayloadPackage(version, files, manualMemory.ToArray());
    }

    private string BuildPythonSource()
    {
        var modules = ModuleNames(_files).Select(name => new
        {
            name,
            source = DecodeUtf8(_files[name]),
        }).ToArray();
        var assets = _files.Keys.Where(x => x.StartsWith("static/", StringComparison.Ordinal) && x.IndexOf('/', 7) < 0)
            .OrderBy(x => x, StringComparer.Ordinal).ToDictionary(
                x => x[7..], x => Convert.ToBase64String(_files[x]), StringComparer.Ordinal);
        if (assets.Count == 0) throw new InvalidDataException("内嵌 ZIP 缺少 KaTeX 静态资源。");
        return JsonSerializer.Serialize(new
        {
            format = 1,
            modules,
            staticAssets = assets,
            toolManual = Convert.ToBase64String(ToolManualBytes),
        });
    }

    private static IOrderedEnumerable<string> ModuleNames(IReadOnlyDictionary<string, byte[]> files) =>
        files.Keys.Where(x => x.StartsWith("src/", StringComparison.Ordinal) && x.EndsWith(".py", StringComparison.Ordinal) &&
                              x.IndexOf('/', 4) < 0)
            .OrderBy(x => x, StringComparer.Ordinal);

    private static string DecodeUtf8(byte[] bytes)
    {
        var offset = bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF ? 3 : 0;
        return Encoding.UTF8.GetString(bytes, offset, bytes.Length - offset);
    }
}
