using System.Runtime.InteropServices;

namespace Tape.Capture;

/// <summary>One running browser root process: display name, exe, pid, and whether it is playing audio.</summary>
internal sealed record BrowserInfo(string name, string exe, int pid, bool audio);

/// <summary>Finds root browser processes: exe whose parent is not the same exe.</summary>
internal static class Browsers
{
    // Order = dropdown order. Chrome first (default target).
    private static readonly (string exe, string name)[] Known =
    {
        ("chrome.exe", "Chrome"),
        ("msedge.exe", "Edge"),
        ("firefox.exe", "Firefox"),
        ("brave.exe", "Brave"),
        ("opera.exe", "Opera"),
        ("vivaldi.exe", "Vivaldi"),
    };

    private sealed record Proc(uint Pid, uint ParentPid, string Exe);

    private static List<Proc> Snapshot()
    {
        var list = new List<Proc>();
        IntPtr snap = Native.CreateToolhelp32Snapshot(Native.TH32CS_SNAPPROCESS, 0);
        if (snap == IntPtr.Zero || snap == new IntPtr(-1)) return list;
        try
        {
            var e = new Native.PROCESSENTRY32W { dwSize = (uint)Marshal.SizeOf<Native.PROCESSENTRY32W>() };
            if (!Native.Process32FirstW(snap, ref e)) return list;
            do { list.Add(new Proc(e.th32ProcessID, e.th32ParentProcessID, e.szExeFile)); }
            while (Native.Process32NextW(snap, ref e));
        }
        finally { Native.CloseHandle(snap); }
        return list;
    }

    /// <summary>Root processes of every known browser (parent is not the same browser), playing roots first.</summary>
    public static List<BrowserInfo> List()
    {
        var procs = Snapshot();
        var byPid = procs.ToDictionary(p => p.Pid, p => p);
        var active = AudioSessions.ActivePids();

        // Every ancestor (any exe) of a process with an active session counts as "audible".
        var audibleRoots = new HashSet<uint>();
        foreach (var pid in active)
            foreach (var anc in Chain(pid, byPid)) audibleRoots.Add(anc.Pid);

        var result = new List<BrowserInfo>();
        foreach (var (exe, name) in Known)
        {
            var roots = procs
                .Where(p => p.Exe.Equals(exe, StringComparison.OrdinalIgnoreCase))
                .Where(p => !(byPid.TryGetValue(p.ParentPid, out var parent)
                              && parent.Exe.Equals(exe, StringComparison.OrdinalIgnoreCase)))
                .OrderByDescending(p => audibleRoots.Contains(p.Pid)) // playing root first = default
                .ThenBy(p => p.Pid)
                .ToList();
            for (int i = 0; i < roots.Count; i++)
                result.Add(new BrowserInfo(roots.Count > 1 ? $"{name} ({i + 1})" : name, exe, (int)roots[i].Pid,
                                           audibleRoots.Contains(roots[i].Pid)));
        }
        Log.Debug($"browsers: active session pids=[{string.Join(",", active)}] audible roots=[{string.Join(",", audibleRoots)}]");
        return result;
    }

    private static IEnumerable<Proc> Chain(uint pid, Dictionary<uint, Proc> byPid)
    {
        var seen = new HashSet<uint>();
        while (byPid.TryGetValue(pid, out var p) && seen.Add(pid) && seen.Count < 64)
        {
            yield return p;
            pid = p.ParentPid;
        }
    }

    /// <summary>Diagnostics: every process with an active audio session and its ancestor chain.</summary>
    public static List<object> Sessions()
    {
        var procs = Snapshot();
        var byPid = procs.ToDictionary(p => p.Pid, p => p);
        var list = new List<object>();
        foreach (var pid in AudioSessions.ActivePids())
        {
            var chain = Chain(pid, byPid).Select(p => $"{p.Exe}:{p.Pid}").ToList();
            if (chain.Count == 0) chain.Add($"<exited>:{pid}");
            list.Add(new { pid, chain });
            Log.Info($"session pid={pid} chain={string.Join(" <- ", chain)}");
        }
        return list;
    }

    /// <summary>True if pid is still running.</summary>
    public static bool IsAlive(int pid) => Snapshot().Any(p => p.Pid == (uint)pid);
}
