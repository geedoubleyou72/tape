using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace Tape.Probe;

/// <summary>
/// M3/M4 proof harness. Drives tape-capture.exe exactly like the UI will (JSON lines over stdio),
/// plays a tone from a non-browser process, records N seconds, then analyzes the WAV.
///
/// tape-probe [--seconds 30] [--browser Chrome] [--tone 997] [--no-tone] [--helper path] [--out folder] [--report file]
///            [--format wav|mp3] [--rate 48000] [--bits 16] [--kbps 320] [--cancel] [--label text] [--append]
/// </summary>
internal static class Program
{
    private static readonly StringBuilder Report = new();
    private static readonly BlockingCollection<JsonElement> Events = new();

    private static void Say(string s = "")
    {
        Console.WriteLine(s);
        Report.AppendLine(s);
    }

    /// <summary>Proof harness: plays a test tone, drives tape-capture.exe, analyzes the result, prints PASS/FAIL.</summary>
    public static int Main(string[] args)
    {
        int seconds = 30, toneHz = 997;
        bool tone = true;
        string browser = "Chrome";
        string exeDir = AppContext.BaseDirectory;
        string helper = Path.Combine(exeDir, "tape-capture.exe");
        string? outFolder = null, reportPath = null;
        int forcePid = 0;
        string format = "wav", label = "";
        int rate = 48000, bits = 16, kbps = 320;
        bool cancel = false, append = false;
        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--seconds": seconds = int.Parse(args[++i]); break;
                case "--browser": browser = args[++i]; break;
                case "--tone": toneHz = int.Parse(args[++i]); break;
                case "--no-tone": tone = false; break;
                case "--helper": helper = args[++i]; break;
                case "--out": outFolder = args[++i]; break;
                case "--report": reportPath = args[++i]; break;
                case "--pid": forcePid = int.Parse(args[++i]); break;
                case "--format": format = args[++i].ToLowerInvariant(); break;
                case "--rate": rate = int.Parse(args[++i]); break;
                case "--bits": bits = int.Parse(args[++i]); break;
                case "--kbps": kbps = int.Parse(args[++i]); break;
                case "--cancel": cancel = true; break;
                case "--label": label = args[++i]; break;
                case "--append": append = true; break;
            }
        }

        if (format == "mp3") bits = 16;
        Say();
        Say($"==== {label} ====");
        Say($"TAPE probe  format={format} rate={rate} bits={bits} kbps={kbps} cancel={cancel} seconds={seconds}");
        Say($"TAPE probe  {DateTime.Now:yyyy-MM-dd HH:mm:ss}  {Environment.OSVersion.VersionString}");
        Say($"helper: {helper}");
        int code = 1;
        Process? proc = null;
        TonePlayer? player = null;
        try
        {
            proc = Process.Start(new ProcessStartInfo(helper, "--session probe1 --log-level info")
            {
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                UseShellExecute = false,
                CreateNoWindow = true,
                StandardOutputEncoding = new UTF8Encoding(false),
            })!;
            var reader = new Thread(() =>
            {
                string? l;
                while ((l = proc.StandardOutput.ReadLine()) != null)
                {
                    try { Events.Add(JsonDocument.Parse(l).RootElement.Clone()); }
                    catch { Say("  !! non-JSON on helper stdout: " + l); }
                }
                Events.CompleteAdding();
            }) { IsBackground = true };
            reader.Start();

            var ready = Await(e => Ev(e) == "ready", 5000) ?? throw new Exception("helper never sent ready");
            Say("<- " + ready.GetRawText());

            Send(proc, new { cmd = "list_sessions" });
            var ss = Await(e => Ev(e) == "sessions", 5000);
            if (ss != null) Say("<- " + ss.Value.GetRawText());

            JsonElement? target = null;
            for (int attempt = 1; attempt <= 6; attempt++) // a paused tab can drop its session briefly; retry
            {
                Send(proc, new { cmd = "list_browsers" });
                var br = Await(e => Ev(e) == "browsers", 5000) ?? throw new Exception("no browsers event");
                Say("<- " + br.GetRawText());
                target = null;
                foreach (var item in br.GetProperty("items").EnumerateArray())
                {
                    if (!item.GetProperty("name").GetString()!.StartsWith(browser, StringComparison.OrdinalIgnoreCase)) continue;
                    if (item.GetProperty("audio").GetBoolean()) { target = item; break; } // the one actually playing
                    target ??= item;
                }
                if (target == null || target.Value.GetProperty("audio").GetBoolean()) break;
                Thread.Sleep(2000);
            }
            if (target == null) throw new Exception($"{browser} is not running");
            int pid = forcePid > 0 ? forcePid : target.Value.GetProperty("pid").GetInt32();
            Say($"target: {target.Value.GetProperty("name").GetString()} pid={pid} audio={target.Value.GetProperty("audio").GetBoolean()}");

            if (tone)
            {
                player = new TonePlayer(toneHz, 0.06); // -24 dBFS
                Say($"other-app tone: {toneHz} Hz @ -24 dBFS from tape-probe.exe (pid {Environment.ProcessId}) -> started={player.Start()}");
            }

            Send(proc, new { cmd = "start", pid, format, path = outFolder, rate, bits, kbps });
            var st = Await(e => (Ev(e) == "state" && S(e, "state") == "recording") || Ev(e) == "error", 10000)
                     ?? throw new Exception("no recording state");
            Say("<- " + st.GetRawText());
            if (Ev(st) == "error") throw new Exception("start failed");

            var wall = Stopwatch.StartNew();
            Say($"recording {seconds} s ... (per-second peak from live level events)");
            int lastSec = -1; double pkL = 0, pkR = 0;
            while (wall.Elapsed.TotalSeconds < seconds)
            {
                if (Events.TryTake(out var e, 100))
                {
                    if (Ev(e) == "level")
                    {
                        pkL = Math.Max(pkL, e.GetProperty("l").GetDouble());
                        pkR = Math.Max(pkR, e.GetProperty("r").GetDouble());
                    }
                    else Say("<- " + e.GetRawText());
                }
                int sec = (int)wall.Elapsed.TotalSeconds;
                if (sec != lastSec && sec > 0)
                {
                    Console.WriteLine($"  live t={sec,2}s  L {Db(pkL),6:0.0} dBFS  R {Db(pkR),6:0.0} dBFS");
                    pkL = pkR = 0; lastSec = sec;
                }
            }
            Send(proc, new { cmd = "stop" });
            double probeWall = wall.Elapsed.TotalSeconds;
            if (cancel) Send(proc, new { cmd = "cancel_encode" });
            var encSw = Stopwatch.StartNew();
            int progressEvents = 0; double lastPct = -1;
            JsonElement? savedN = null;
            while (encSw.ElapsedMilliseconds < 60000)
            {
                savedN = Await(e => Ev(e) is "saved" or "error" or "progress" or "save_failed", 60000);
                if (savedN == null) break;
                if (Ev(savedN.Value) == "progress") { progressEvents++; lastPct = savedN.Value.GetProperty("pct").GetDouble(); continue; }
                break;
            }
            var saved = savedN ?? throw new Exception("no saved event");
            Say("<- " + saved.GetRawText());
            player?.Stop();
            if (Ev(saved) != "saved") throw new Exception("save failed");
            string savedFormat = S(saved, "format");
            bool savedCancelled = saved.GetProperty("cancelled").GetBoolean();
            Say($"stop -> saved in {encSw.ElapsedMilliseconds} ms; progress events {progressEvents} (last {lastPct}%)");

            string path = saved.GetProperty("path").GetString()!;
            double helperWall = saved.GetProperty("wall").GetDouble();
            string analyzePath = path;
            if (savedFormat == "mp3")
            {
                string dec = Path.Combine(Path.GetTempPath(), $"tape-probe-decoded-{Guid.NewGuid():N}.wav");
                Send(proc, new { cmd = "decode", src = path, dst = dec });
                var d = Await(e => Ev(e) is "decoded" or "error", 60000) ?? throw new Exception("no decoded event");
                Say("<- " + d.GetRawText());
                if (Ev(d) != "decoded") throw new Exception("decode failed");
                analyzePath = dec;
                Say($"mp3 decoded by helper (Media Foundation) -> {dec}");
            }
            var rep = WavAnalyzer.Analyze(analyzePath, toneHz);

            Say();
            Say($"file: {path}  ({new FileInfo(path).Length:N0} bytes)");
            Say($"format: {rep.SampleRate} Hz / {rep.Bits}-bit / {rep.Channels} ch   frames={rep.Frames:N0}");
            Say($"duration: file {rep.Seconds:0.000} s | helper wall {helperWall:0.000} s | probe wall {probeWall:0.000} s");
            Say();
            Say(" sec   RMS dBFS   peak dBFS   tone@" + toneHz + " dBFS");
            foreach (var s in rep.PerSecond)
                Say($" {s.Index,3}   {Fmt(s.RmsDb),8}   {Fmt(s.PeakDb),9}   {Fmt(s.ToneDb),9}");

            // Verdicts
            string expFmt = cancel ? "wav" : format;
            bool fmtOk = rep.SampleRate == rate && rep.Bits == (savedFormat == "mp3" ? 16 : bits) && rep.Channels == 2;
            // MP3 adds encoder delay/padding (< 1 frame of 1152 samples each side) -> 0.15 s tolerance
            double tol = savedFormat == "mp3" ? 0.15 : 0.10;
            bool durOk = Math.Abs(rep.Seconds - helperWall) <= tol && Math.Abs(rep.Seconds - probeWall) <= 0.50;
            bool outOk = savedFormat == expFmt && savedCancelled == cancel && path.EndsWith("." + expFmt, StringComparison.OrdinalIgnoreCase);
            int audible = rep.PerSecond.Count(s => s.RmsDb > -50);
            int silent = rep.PerSecond.Count(s => s.PeakDb <= -90);
            int leak = tone ? rep.PerSecond.Count(s => s.ToneDb > -50 && s.ToneDb > s.RmsDb - 6) : 0;

            Say();
            Say($"[{(outOk ? "PASS" : "FAIL")}] output is .{expFmt}{(cancel ? " (cancel kept the WAV)" : "")}: {Path.GetFileName(path)} cancelled={savedCancelled}");
            Say($"[{(fmtOk ? "PASS" : "FAIL")}] format {rep.SampleRate} Hz / {rep.Bits}-bit / {rep.Channels} ch (expected {rate} / {(savedFormat == "mp3" ? 16 : bits)} / 2)");
            Say($"[{(durOk ? "PASS" : "FAIL")}] duration == wall clock (file vs helper <= {tol:0.00} s, vs probe <= 0.50 s)");
            Say($"[{(audible > 0 ? "PASS" : "FAIL")}] browser audio present ({audible} s above -50 dBFS RMS)");
            Say($"[{(silent > 0 ? "INFO" : "INFO")}] digitally silent seconds: {silent} (pause window -> padding at work)");
            if (tone) Say($"[{(leak == 0 ? "PASS" : "FAIL")}] other-app tone excluded ({leak} s where the {toneHz} Hz tone dominates)");
            code = outOk && fmtOk && durOk && audible > 0 && leak == 0 ? 0 : 1;
            Say(code == 0 ? "RESULT: PASS" : "RESULT: FAIL");

            Send(proc, new { cmd = "quit" });
            proc.WaitForExit(3000);
        }
        catch (Exception ex)
        {
            Say("PROBE ERROR: " + ex.Message);
            while (Events.TryTake(out var e, 200)) Say("<- " + e.GetRawText());
        }
        finally
        {
            player?.Dispose();
            try { if (proc is { HasExited: false }) proc.Kill(); } catch { }
            if (reportPath != null)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(reportPath))!);
                if (append) File.AppendAllText(reportPath, Report.ToString()); else File.WriteAllText(reportPath, Report.ToString());
                Console.WriteLine("report: " + reportPath);
            }
        }
        return code;
    }

    private static void Send(Process p, object cmd)
    {
        string json = JsonSerializer.Serialize(cmd);
        Say("-> " + json);
        p.StandardInput.WriteLine(json);
        p.StandardInput.Flush();
    }

    private static JsonElement? Await(Func<JsonElement, bool> match, int ms)
    {
        var sw = Stopwatch.StartNew();
        while (sw.ElapsedMilliseconds < ms)
        {
            if (Events.TryTake(out var e, 100))
            {
                if (match(e)) return e;
                if (Ev(e) != "level") Say("<- " + e.GetRawText());
            }
            if (Events.IsCompleted) break;
        }
        return null;
    }

    private static string Ev(JsonElement e) => S(e, "event");
    private static string S(JsonElement e, string p) => e.TryGetProperty(p, out var v) ? v.GetString() ?? "" : "";
    private static double Db(double lin) => lin <= 0 ? -120 : Math.Max(-120, 20 * Math.Log10(lin));
    private static string Fmt(double db) => db <= WavAnalyzer.Floor ? "  -inf" : db.ToString("0.0");
}
