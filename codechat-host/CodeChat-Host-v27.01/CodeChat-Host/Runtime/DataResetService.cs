using System.IO.Compression;
using System.Security.Cryptography;

namespace CodeChat.Host;

internal static class DataResetService
{
    public static async Task<string> BackupAndVerifyAsync(HostPaths paths)
    {
        if (!Directory.Exists(paths.DataDirectory)) throw new DirectoryNotFoundException("codechat 目录不存在，无需备份。");
        var files = Directory.EnumerateFiles(paths.DataDirectory, "*", SearchOption.AllDirectories)
            .OrderBy(x => x, StringComparer.OrdinalIgnoreCase).ToArray();
        foreach (var file in files)
            if ((File.GetAttributes(file) & FileAttributes.ReparsePoint) != 0)
                throw new IOException("备份不接受重解析点，请手动处理：" + file);

        var baseName = $"codechat{DateTime.Now:yyyyMMddHHmmss}";
        var backup = Path.Combine(paths.ExeDirectory, baseName + ".zip");
        for (var index = 1; File.Exists(backup); index++)
            backup = Path.Combine(paths.ExeDirectory, $"{baseName}-{index}.zip");
        var temp = backup + ".building";
        var originalHashes = new Dictionary<string, (long Length, string Hash)>(StringComparer.OrdinalIgnoreCase);
        try
        {
            await using (var output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                using var zip = new ZipArchive(output, ZipArchiveMode.Create, false);
                foreach (var file in files)
                {
                    var relative = Path.GetRelativePath(paths.DataDirectory, file).Replace('\\', '/');
                    var entry = zip.CreateEntry(relative, CompressionLevel.Optimal);
                    await using var source = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.Read);
                    await using var target = entry.Open();
                    await source.CopyToAsync(target);
                    source.Position = 0;
                    var hash = await SHA256.HashDataAsync(source);
                    originalHashes[relative] = (source.Length, Convert.ToHexString(hash));
                }
                await output.FlushAsync();
            }
            File.Move(temp, backup);

            await using var input = new FileStream(backup, FileMode.Open, FileAccess.Read, FileShare.Read);
            using var verify = new ZipArchive(input, ZipArchiveMode.Read, false);
            if (verify.Entries.Count != originalHashes.Count)
                throw new InvalidDataException("ZIP 条目数量与源目录不一致。");
            foreach (var entry in verify.Entries)
            {
                if (!originalHashes.TryGetValue(entry.FullName, out var expected))
                    throw new InvalidDataException("ZIP 出现未知条目：" + entry.FullName);
                await using var content = entry.Open();
                var hash = await SHA256.HashDataAsync(content);
                if (entry.Length != expected.Length || !string.Equals(Convert.ToHexString(hash), expected.Hash, StringComparison.Ordinal))
                    throw new InvalidDataException("ZIP 内容校验失败：" + entry.FullName);
            }
            ConsoleUi.Ok($"数据备份并逐文件 SHA-256 校验通过：{Path.GetFileName(backup)}");
            return backup;
        }
        catch
        {
            if (File.Exists(backup))
            {
                var failed = backup + ".failed";
                File.Move(backup, failed, true);
                ConsoleUi.Error("校验失败的备份已保留为：" + Path.GetFileName(failed));
            }
            throw;
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }

    public static void DeleteDataDirectory(HostPaths paths)
    {
        if (!Directory.Exists(paths.DataDirectory)) return;
        Exception? last = null;
        for (var attempt = 0; attempt < 5; attempt++)
        {
            try
            {
                Directory.Delete(paths.DataDirectory, true);
                if (!Directory.Exists(paths.DataDirectory)) return;
            }
            catch (Exception ex) { last = ex; }
            Thread.Sleep(300);
        }
        throw new IOException("codechat 目录删除失败，未报告重置成功。" + (last is null ? string.Empty : " " + last.Message), last);
    }
}
