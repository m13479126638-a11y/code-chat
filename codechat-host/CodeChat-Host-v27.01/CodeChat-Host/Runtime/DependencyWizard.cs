using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace CodeChat.Host;

internal sealed record PackageSpec(string Id, string Distribution, string Minimum, string[] Modules)
{
    public string PipSpec => $"{Distribution}>={Minimum}";
    public string SpecHash => Convert.ToHexString(SHA256.HashData(
        Encoding.UTF8.GetBytes($"{Id}|{Distribution}|{Minimum}|{string.Join(',', Modules)}")))[..16].ToLowerInvariant();
}

internal sealed record DependencyGroup(int Number, string Id, string Name, string Description, PackageSpec[] Packages);
internal sealed record PackageStatus(bool Ok, string Version, string Error);

internal sealed class DependencyWizard(PythonInstallation python, IniConfig config)
{
    private static readonly PackageSpec Requests = new("webfetch.requests", "requests", "2.31.0", ["requests"]);
    private static readonly PackageSpec BeautifulSoup = new("webfetch.beautifulsoup4", "beautifulsoup4", "4.12.0", ["bs4"]);
    private static readonly PackageSpec Pillow = new("screenshot.pillow", "Pillow", "10.0.0", ["PIL"]);
    private static readonly PackageSpec PyWin32 = new("keymouse.pywin32", "pywin32", "306",
        ["win32gui", "win32api", "win32con", "win32process"]);
    private static readonly PackageSpec SharedPsutil = new("shared.psutil", "psutil", "5.9.0", ["psutil"]);
    private static readonly PackageSpec Numpy = new("fuzzy.numpy", "numpy", "1.26.0", ["numpy"]);

    private static readonly DependencyGroup[] Groups =
    [
        new(1, "webfetch", "网页抓取增强", "requests + BeautifulSoup；不装也有 urllib 基础抓取", [Requests, BeautifulSoup]),
        new(2, "screenshot", "截图", "Pillow；仅截图工具需要", [Pillow]),
        new(3, "keymouse", "后台键鼠", "pywin32 + psutil；Windows 后台键鼠需要", [PyWin32, SharedPsutil]),
        new(4, "fuzzy", "大文件模糊分析", "NumPy；大文件分析加速需要", [Numpy]),
        new(5, "llama", "llama.cpp 辅助", "psutil；资源检测与进程辅助使用（与第 3 组共享去重）", [SharedPsutil]),
    ];

    public async Task RunAsync()
    {
        var statuses = await ProbeAsync();
        var pending = PendingPackages(statuses);
        if (pending.Count == 0)
        {
            ConsoleUi.Ok("Optional dependency check passed: nothing needs to be re-decided.");
            return;
        }

        if (!await EnsurePipAsync())
        {
            ConsoleUi.Warn("pip 不可用，本次跳过可选依赖，不写入接受／拒绝决定。核心程序继续启动。");
            return;
        }

        while (true)
        {
            PrintGroups(pending, statuses);
            ConsoleUi.Info("命令：pip all；pip 1+3+5（只安装所需组）；N（跳过本次全部待决定项）。");
            var input = (ConsoleUi.Ask("依赖选择> ") ?? "N").Trim();
            if (input.Equals("N", StringComparison.OrdinalIgnoreCase))
            {
                foreach (var package in pending) SaveDecision(package, "rejected");
                ConsoleUi.Warn("已记录本次跳过；依赖规格不变的拒绝项下次直接跳过。");
                return;
            }

            var match = Regex.Match(input, @"^pip\s+(all|[1-5](?:\s*\+\s*[1-5])*)\s*$",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
            if (!match.Success)
            {
                ConsoleUi.Warn("语法无效。示例：pip all 或 pip 1+3+5 或 N。");
                continue;
            }

            var selected = match.Groups[1].Value.Equals("all", StringComparison.OrdinalIgnoreCase)
                ? Groups.ToArray()
                : match.Groups[1].Value.Split('+').Select(x => Groups.First(g => g.Number == int.Parse(x))).ToArray();
            var packages = selected.SelectMany(g => g.Packages).Where(pending.Contains).GroupBy(x => x.Id).Select(x => x.First()).ToArray();
            if (packages.Length == 0)
            {
                ConsoleUi.Warn("所选组没有待决定依赖；可使用 reset -w 重新评估历史拒绝项。");
                continue;
            }

            foreach (var package in packages) SaveDecision(package, "accepted");
            var specs = packages.Select(x => x.PipSpec).ToArray();
            ConsoleUi.Info("开始安装（实际 pip 输出如下）：" + string.Join("、", specs));
            var args = new List<string> { "-X", "utf8", "-m", "pip", "install", "--disable-pip-version-check" };
            args.AddRange(specs);
            var result = await ProcessRunner.RunAsync(python.Executable, args, TimeSpan.FromMinutes(30),
                outputLine: line => Console.WriteLine(line), errorLine: line => Console.WriteLine(line));
            statuses = await ProbeAsync();
            var failed = packages.Where(x => !statuses[x.Id].Ok).ToArray();
            if (result.Success && failed.Length == 0)
            {
                ConsoleUi.Ok("所选依赖安装及导入验证全部通过。");
                return;
            }
            ConsoleUi.Warn("安装命令或部分导入验证未通过；已记录接受意图，下次启动会进入修复向导。");
            foreach (var package in failed)
                ConsoleUi.Warn($"  {package.Distribution}：{statuses[package.Id].Error}");
            if ((ConsoleUi.Ask("仍启动核心程序？Y/N [Y]：") ?? "Y").Trim().Equals("N", StringComparison.OrdinalIgnoreCase))
            {
                pending = PendingPackages(statuses);
                continue;
            }
            return;
        }
    }

    private void PrintGroups(IReadOnlyCollection<PackageSpec> pending, IReadOnlyDictionary<string, PackageStatus> statuses)
    {
        Console.WriteLine();
        ConsoleUi.Warn("发现缺失、版本不满足或导入失效的可选依赖（核心启动不强制安装）：");
        foreach (var group in Groups)
        {
            var items = group.Packages.Where(pending.Contains).ToArray();
            if (items.Length == 0) continue;
            Console.WriteLine($"  {group.Number}. {group.Name}：{group.Description}");
            foreach (var package in items)
                Console.WriteLine($"     - {package.PipSpec}；当前：{Describe(statuses[package.Id])}");
        }
        Console.WriteLine();
    }

    private static string Describe(PackageStatus status) => status.Ok ? "可用" :
        (status.Version.Length > 0 ? $"{status.Version}；{status.Error}" : status.Error);

    private HashSet<PackageSpec> PendingPackages(IReadOnlyDictionary<string, PackageStatus> statuses)
    {
        var pending = new HashSet<PackageSpec>();
        foreach (var package in Groups.SelectMany(x => x.Packages))
        {
            if (statuses[package.Id].Ok) continue;
            var section = "wizard." + package.Id;
            var decision = config.Get(section, "decision");
            var oldHash = config.Get(section, "spec_hash");
            if (decision == "rejected" && oldHash == package.SpecHash) continue;
            pending.Add(package);
        }
        return pending;
    }

    private void SaveDecision(PackageSpec package, string decision)
    {
        var section = "wizard." + package.Id;
        config.Set(section, "decision", decision);
        config.Set(section, "spec_hash", package.SpecHash);
        config.Set(section, "updated_utc", DateTime.UtcNow.ToString("O"));
    }

    private async Task<bool> EnsurePipAsync()
    {
        var check = await ProcessRunner.RunAsync(python.Executable,
            ["-X", "utf8", "-m", "pip", "--version"], TimeSpan.FromSeconds(20));
        if (check.Success) return true;
        var answer = (ConsoleUi.Ask("pip 不可用。是否尝试 ensurepip 修复？Y/N [N]：") ?? "N").Trim();
        if (!answer.Equals("Y", StringComparison.OrdinalIgnoreCase)) return false;
        var repair = await ProcessRunner.RunAsync(python.Executable,
            ["-X", "utf8", "-m", "ensurepip", "--upgrade"], TimeSpan.FromMinutes(5),
            outputLine: Console.WriteLine, errorLine: Console.WriteLine);
        if (!repair.Success) return false;
        check = await ProcessRunner.RunAsync(python.Executable,
            ["-X", "utf8", "-m", "pip", "--version"], TimeSpan.FromSeconds(20));
        return check.Success;
    }

    private async Task<Dictionary<string, PackageStatus>> ProbeAsync()
    {
        var unique = Groups.SelectMany(x => x.Packages).GroupBy(x => x.Id).Select(x => x.First()).ToArray();
        var request = unique.ToDictionary(x => x.Id, x => new
        {
            distribution = x.Distribution,
            minimum = x.Minimum,
            modules = x.Modules,
        });
        const string script = """
import sys,json,importlib,re
import importlib.metadata as md
items=json.loads(sys.argv[1])
out={}
def version_tuple(v):
    nums=re.findall(r'\d+',v or '')
    return tuple((int(x) for x in (nums+['0','0','0','0'])[:4]))
for key,item in items.items():
    version=''
    try:
        version=md.version(item['distribution'])
        if version_tuple(version)<version_tuple(item['minimum']):
            out[key]={'ok':False,'version':version,'error':'version below '+item['minimum']}
            continue
        for name in item['modules']:
            importlib.import_module(name)
        out[key]={'ok':True,'version':version,'error':''}
    except Exception as e:
        out[key]={'ok':False,'version':version,'error':str(e)}
print(json.dumps(out,ensure_ascii=False))
""";
        var result = await ProcessRunner.RunAsync(python.Executable,
            ["-X", "utf8", "-c", script, JsonSerializer.Serialize(request)], TimeSpan.FromSeconds(60));
        var statuses = new Dictionary<string, PackageStatus>(StringComparer.OrdinalIgnoreCase);
        if (result.Success)
        {
            try
            {
                using var json = JsonDocument.Parse(result.StandardOutput.Split('\n').Last().Trim());
                foreach (var package in unique)
                {
                    var item = json.RootElement.GetProperty(package.Id);
                    statuses[package.Id] = new PackageStatus(item.GetProperty("ok").GetBoolean(),
                        item.GetProperty("version").GetString() ?? string.Empty,
                        item.GetProperty("error").GetString() ?? string.Empty);
                }
                return statuses;
            }
            catch { }
        }
        foreach (var package in unique)
            statuses[package.Id] = new PackageStatus(false, string.Empty,
                "依赖探测失败：" + (result.StandardError.Split('\n').LastOrDefault() ?? "unknown"));
        return statuses;
    }
}
