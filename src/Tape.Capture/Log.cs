using System.Runtime.CompilerServices;

namespace Tape.Capture;

/// <summary>
/// File log at %LOCALAPPDATA%\TAPE\logs\capture.log (5 MB x 5). stdout is reserved for the JSON protocol.
/// Line format matches the UI's app.log so one session reads as one story:
///   TIMESTAMP | LEVEL | capture.File.Method:LINE | session_id | message
/// </summary>
internal static class Log
{
    private const long MaxBytes = 5 * 1024 * 1024;
    private const int Keep = 5;
    private static readonly object Gate = new();
    private static readonly string LogPath;
    private static int _writesSinceCheck;

    public static string AppDataDir { get; }
    public static string TmpDir { get; }
    public static string LogDir { get; }
    public static string Session { get; set; } = "------";
    /// <summary>0 debug, 1 info, 2 warning, 3 error.</summary>
    public static int Level { get; set; } = 1;

    static Log()
    {
        AppDataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "TAPE");
        TmpDir = Path.Combine(AppDataDir, "tmp");
        LogDir = Path.Combine(AppDataDir, "logs");
        Directory.CreateDirectory(TmpDir);
        Directory.CreateDirectory(LogDir);
        LogPath = Path.Combine(LogDir, "capture.log");
        Rotate();
    }

    /// <summary>Map "debug"/"info"/"warning"/"error" to a numeric level (unknown -) info).</summary>
    public static int ParseLevel(string? s) => (s ?? "").ToLowerInvariant() switch
    {
        "debug" or "detailed" => 0,
        "warning" or "warn" => 2,
        "error" or "errors" => 3,
        _ => 1,
    };

    private static void Rotate()
    {
        try
        {
            if (!File.Exists(LogPath) || new FileInfo(LogPath).Length < MaxBytes) return;
            for (int i = Keep - 1; i >= 1; i--)
            {
                string src = i == 1 ? LogPath : $"{LogPath}.{i - 1}";
                if (File.Exists(src)) File.Move(src, $"{LogPath}.{i}", overwrite: true);
            }
        }
        catch { /* rotation is best-effort */ }
    }

    /// <summary>Write a DEBUG line (values and flow).</summary>
    public static void Debug(string msg, [CallerMemberName] string m = "", [CallerFilePath] string f = "", [CallerLineNumber] int l = 0) => Write(0, "DEBUG", msg, m, f, l);
    /// <summary>Write an INFO line (lifecycle, user actions).</summary>
    public static void Info(string msg, [CallerMemberName] string m = "", [CallerFilePath] string f = "", [CallerLineNumber] int l = 0) => Write(1, "INFO", msg, m, f, l);
    /// <summary>Write a WARNING line (recovered or degraded).</summary>
    public static void Warn(string msg, [CallerMemberName] string m = "", [CallerFilePath] string f = "", [CallerLineNumber] int l = 0) => Write(2, "WARNING", msg, m, f, l);
    /// <summary>Write an ERROR line (operation failed).</summary>
    public static void Error(string msg, [CallerMemberName] string m = "", [CallerFilePath] string f = "", [CallerLineNumber] int l = 0) => Write(3, "ERROR", msg, m, f, l);

    /// <summary>Last n lines of capture.log (for the UI's Show details).</summary>
    public static string Tail(int n)
    {
        lock (Gate)
        {
            try
            {
                using var fs = new FileStream(LogPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
                using var sr = new StreamReader(fs);
                var q = new Queue<string>();
                string? line;
                while ((line = sr.ReadLine()) != null) { q.Enqueue(line); if (q.Count > n) q.Dequeue(); }
                return string.Join("\n", q);
            }
            catch { return ""; }
        }
    }

    private static void Write(int lvl, string level, string msg, string member, string file, int line)
    {
        if (lvl < Level) return;
        string where = $"capture.{Path.GetFileNameWithoutExtension(file)}.{member}:{line}";
        lock (Gate)
        {
            try
            {
                File.AppendAllText(LogPath, $"{DateTime.Now:yyyy-MM-dd HH:mm:ss.fff} | {level} | {where} | {Session} | {msg}{Environment.NewLine}");
                if (++_writesSinceCheck >= 200) { _writesSinceCheck = 0; Rotate(); }
            }
            catch { /* never let logging kill capture */ }
        }
    }
}
