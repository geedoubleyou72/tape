namespace Tape.Capture;

internal static class OutputNaming
{
    public const string DefaultPattern = "TAPE_{date}_{time}";

    public static string DefaultFolder =>
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "sounds");

    /// <summary>Pattern tokens: {date} = yyyy-MM-dd, {time} = HHmm. Characters Windows forbids become '_'.</summary>
    public static string Expand(string? pattern, DateTime when)
    {
        string p = string.IsNullOrWhiteSpace(pattern) ? DefaultPattern : pattern.Trim();
        string s = p.Replace("{date}", when.ToString("yyyy-MM-dd")).Replace("{time}", when.ToString("HHmm"));
        foreach (char c in Path.GetInvalidFileNameChars()) s = s.Replace(c, '_');
        s = s.Trim().TrimEnd('.');
        return s.Length == 0 ? Expand(DefaultPattern, when) : s;
    }

    /// <summary>{pattern}.ext, then -02, -03 ... on collision.</summary>
    public static string NextPath(string folder, string? pattern, string ext, DateTime when)
    {
        Directory.CreateDirectory(folder);
        string stem = Expand(pattern, when);
        string path = Path.Combine(folder, $"{stem}.{ext}");
        for (int n = 2; File.Exists(path); n++)
            path = Path.Combine(folder, $"{stem}-{n:00}.{ext}");
        return path;
    }
}
