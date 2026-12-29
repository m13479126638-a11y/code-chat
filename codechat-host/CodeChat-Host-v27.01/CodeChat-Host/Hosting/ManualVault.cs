using System.Text;
using System.Text.RegularExpressions;

namespace CodeChat.Host;

/// <summary>
/// .t 以 UTF-8 明文直接内嵌在 EXE 资源中；C# 从内存读取并执行文本检索，绝不释放到磁盘。
/// </summary>
internal sealed class ManualVault
{
    private readonly string _manual;

    public ManualVault(byte[] toolManualBytes)
    {
        _manual = Encoding.UTF8.GetString(toolManualBytes);
        if (string.IsNullOrWhiteSpace(_manual)) throw new InvalidDataException("内嵌 .t 手册为空。");
    }

    public Task<string> QueryAsync(string? query, CancellationToken cancellationToken)
    {
        var q = (query ?? string.Empty).Trim();
        if (q.Length > 512) throw new ArgumentException("查询内容过长，请控制在 512 字以内。");

        var manual = _manual;
        if (q.Length == 0 || q is "目录" or "手册" or "index") return Task.FromResult(BuildOverview(manual));

        var sections = SplitSections(manual);
        var terms = BuildTerms(q);
        var scored = new List<(int Score, string Title, string Content)>();
        foreach (var (title, content) in sections)
        {
            var hayTitle = title.ToLowerInvariant();
            var hayBody = content.ToLowerInvariant();
            var score = 0;
            if (q.Length >= 2 && hayBody.Contains(q.ToLowerInvariant(), StringComparison.Ordinal)) score += 35;
            if (q.Length >= 2 && hayTitle.Contains(q.ToLowerInvariant(), StringComparison.Ordinal)) score += 50;
            foreach (var term in terms)
            {
                if (hayTitle.Contains(term, StringComparison.Ordinal)) score += 10;
                score += CountOccurrences(hayBody, term, 6) * 2;
            }
            if (score > 0) scored.Add((score, title, content));
        }

        if (scored.Count == 0)
            return Task.FromResult("未在 CodeChat 手册中直接命中该词。下面是手册目录，可换用工具名或功能关键词再次查询：\n" + BuildIndex(manual));

        var builder = new StringBuilder("以下结果来自 CodeChat 内嵌手册：\n");
        foreach (var item in scored.OrderByDescending(x => x.Score).Take(4))
        {
            builder.Append("\n## ").Append(item.Title).Append('\n');
            var body = item.Content.Trim();
            builder.Append(body.Length > 4200 ? body[..4200] + "\n…（本节已截断）" : body).Append('\n');
            if (builder.Length >= 14000) break;
        }
        return Task.FromResult(builder.ToString());
    }

    private static List<(string Title, string Content)> SplitSections(string manual)
    {
        var parts = Regex.Split(manual, @"(?m)(?=^## )", RegexOptions.Multiline);
        var result = new List<(string, string)>();
        foreach (var part in parts)
        {
            var trimmed = part.Trim();
            if (!trimmed.StartsWith("## ", StringComparison.Ordinal)) continue;
            var nl = trimmed.IndexOf('\n');
            var title = nl > 0 ? trimmed[3..nl].Trim() : trimmed[3..].Trim();
            result.Add((title, trimmed));
        }
        return result;
    }

    private static HashSet<string> BuildTerms(string query)
    {
        var terms = new HashSet<string>(StringComparer.Ordinal) { query.ToLowerInvariant() };
        foreach (Match m in Regex.Matches(query, @"[A-Za-z0-9_./+\-]{2,}"))
            terms.Add(m.Value.ToLowerInvariant());
        foreach (Match m in Regex.Matches(query, @"[\u4e00-\u9fff]{2,}"))
        {
            var run = m.Value;
            if (run.Length <= 4) terms.Add(run);
            for (var i = 0; i + 2 <= run.Length; i++) terms.Add(run.Substring(i, 2));
        }
        return terms;
    }

    private static int CountOccurrences(string text, string needle, int cap)
    {
        if (needle.Length == 0) return 0;
        var count = 0;
        var index = 0;
        while (count < cap && (index = text.IndexOf(needle, index, StringComparison.Ordinal)) >= 0)
        {
            count++;
            index += Math.Max(1, needle.Length);
        }
        return count;
    }

    private static string BuildIndex(string manual)
    {
        var titles = Regex.Matches(manual, @"(?m)^## (.+)$")
            .Select(m => "- " + m.Groups[1].Value.Trim()).ToArray();
        return string.Join("\n", titles);
    }

    private static string BuildOverview(string manual)
    {
        var sections = SplitSections(manual);
        var first = sections.Count > 0 ? sections[0].Content : manual[..Math.Min(1200, manual.Length)];
        return first + "\n\n## 手册目录\n" + BuildIndex(manual);
    }
}
