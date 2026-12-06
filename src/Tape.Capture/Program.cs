using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace Tape.Capture;

/// <summary>
/// tape-capture.exe — sidecar for the TAPE Electron UI. Protocol: docs/PROTOCOL.md (v0.4).
/// One JSON object per line; stdin = commands, stdout = events; logs go to file, never stdout.
/// Threading: a reader thread turns stdin lines into work items; every state change happens on the
/// main loop. Capture, monitor and transcode threads only post back to that loop (or Emit, which is locked).
/// Args: --session ID  --log-level debug|info|warning|error
/// </summary>
internal static class Program
{
    public const string Version = "1.0.0";

    private static readonly object OutGate = new();
    private static readonly Stream StdOut = Console.OpenStandardOutput();
    private static readonly JsonSerializerOptions Json = new() { PropertyNamingPolicy = null };
    private static readonly BlockingCollection<Action> Work = new();
    private static bool _quit;

    private sealed class Take
    {
        public int Pid;
        public string Format = "wav", Folder = "", Pattern = OutputNaming.DefaultPattern, Tmp = "";
        public int Rate = 48000, Bits = 16, Kbps = 320;
        public DateTime StartedAt;
        public bool Faulted, SourceExited;
        public RecordingStats? Stats;
        // what is waiting to be moved when a save fails (retry_save)
        public string PendingSrc = "", PendingExt = "wav";
        public bool Cancelled;
    }

    private sealed class Job
    {
        public string Kind = "";
        public readonly CancellationTokenSource Cts = new();
    }

    private static LoopbackRecorder? _rec, _mon;
    private static Take? _take, _pending;
    private static Job? _job;

    [MTAThread]
    public static int Main(string[] args)
    {
        for (int i = 0; i < args.Length - 1; i++)
        {
            if (args[i] == "--session") Log.Session = args[i + 1];
            if (args[i] == "--log-level") Log.Level = Log.ParseLevel(args[i + 1]);
        }
        Log.Info($"tape-capture {Version} start | runtime {RuntimeInformation.FrameworkDescription} | os {Environment.OSVersion} | cwd {Environment.CurrentDirectory} | tmp {Log.TmpDir} | log level {Log.Level}");
        CleanOldTemp();
        Emit(new { @event = "ready", version = Version, os = Environment.OSVersion.VersionString, mf = MediaFoundation.Startup() });

        var reader = new Thread(() =>
        {
            using var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            string? line;
            while ((line = stdin.ReadLine()) != null)
            {
                string l = line.Trim();
                if (l.Length > 0) Work.Add(() => Handle(l));
            }
            Log.Info("stdin closed");
            Work.Add(() => _quit = true);
        }) { IsBackground = true, Name = "stdin" };
        reader.Start();

        // Keep looping after quit until a running encode has finished: never lose a recording.
        while (!_quit || _job != null || _rec != null)
        {
            if (_quit && _rec != null) { StopRecording("app closing"); continue; }
            if (!Work.TryTake(out var act, 200)) continue;
            try { act(); }
            catch (Exception ex)
            {
                Log.Error("handler: " + ex);
                Error("internal", "Something went wrong inside the recorder.", ex.Message);
            }
        }
        StopMonitor();
        Log.Info("exit");
        return 0;
    }

    private static void Handle(string line)
    {
        JsonDocument doc;
        try { doc = JsonDocument.Parse(line); }
        catch (JsonException ex) { Error("bad_json", "The recorder got a garbled command.", ex.Message); return; }

        using (doc)
        {
            var root = doc.RootElement;
            string cmd = Str(root, "cmd") ?? "";
            if (cmd == "list_browsers") Log.Debug("cmd " + line); else Log.Info("cmd " + line);
            switch (cmd)
            {
                case "list_browsers": Emit(new { @event = "browsers", items = Browsers.List() }); break;
                case "list_sessions": Emit(new { @event = "sessions", items = Browsers.Sessions() }); break;
                case "monitor": StartMonitor(Int(root, "pid", 0)); break;
                case "monitor_stop": StopMonitor(); break;
                case "start": Start(root); break;
                case "stop":
                    if (_rec == null) Error("not_recording", "Nothing is recording.", null);
                    else StopRecording("user");
                    break;
                case "cancel_encode":
                    if (_job == null) Error("not_encoding", "Nothing is being converted.", null);
                    else { Log.Info($"cancel requested for {_job.Kind}"); _job.Cts.Cancel(); }
                    break;
                case "retry_save": RetrySave(Str(root, "path")); break;
                case "discard_pending": DiscardPending(); break;
                case "encode": Transcode("encode", Str(root, "src"), Str(root, "dst"), Int(root, "kbps", 320)); break;
                case "decode": Transcode("decode", Str(root, "src"), Str(root, "dst"), 0); break;
                case "set_log":
                    Log.Level = Log.ParseLevel(Str(root, "level"));
                    Log.Warn($"log level -> {Log.Level}"); // WARNING so the change is visible at every level
                    break;
                case "log_tail": Emit(new { @event = "log_tail", text = Log.Tail(Int(root, "lines", 40)) }); break;
                case "quit": _quit = true; break;
                default: Error("unknown_cmd", "The recorder didn't understand that command.", cmd); break;
            }
        }
    }

    // ---------------- monitor (live "listening" waveform) ----------------

    private static void StartMonitor(int pid)
    {
        if (_rec != null) return; // recording already streams levels
        if (_mon != null && _mon.Pid == pid) return;
        StopMonitor();
        if (pid <= 0) return;
        LoopbackRecorder? mon = null;
        mon = new LoopbackRecorder(pid, null, 48000, 16,
            onLevel: (l, r, t) => Emit(new { @event = "level", l = Math.Round(l, 3), r = Math.Round(r, 3), t = Math.Round(t, 2), mon = true }),
            onFault: ex => Work.Add(() => { if (_mon == mon) { StopMonitor(); Emit(new { @event = "monitor_lost", pid, why = "fault" }); } }),
            onSourceExit: () => Work.Add(() => { if (_mon == mon) { StopMonitor(); Emit(new { @event = "source_gone", pid }); } }));
        try
        {
            mon.StartAsync().GetAwaiter().GetResult();
            _mon = mon;
            Emit(new { @event = "monitor", pid, on = true });
        }
        catch (Exception ex)
        {
            Log.Warn($"monitor pid={pid} failed: {ex.Message}");
            try { mon.Dispose(); } catch { }
            Emit(new { @event = "monitor", pid, on = false });
        }
    }

    private static void StopMonitor()
    {
        if (_mon == null) return;
        var m = _mon;
        _mon = null;
        try { m.Dispose(); } catch (Exception ex) { Log.Warn("monitor dispose: " + ex.Message); }
    }

    // ---------------- recording ----------------

    private static void Start(JsonElement root)
    {
        if (_rec != null) { Error("already_recording", "Already recording.", null); return; }
        if (_job != null) { Error("busy", "TAPE is still finishing the last recording.", _job.Kind); return; }

        var t = new Take
        {
            Pid = Int(root, "pid", 0),
            Format = (Str(root, "format") ?? "wav").ToLowerInvariant(),
            Folder = string.IsNullOrWhiteSpace(Str(root, "path")) ? OutputNaming.DefaultFolder : Str(root, "path")!,
            Pattern = Str(root, "name") ?? OutputNaming.DefaultPattern,
            Rate = Int(root, "rate", 48000),
            Bits = Int(root, "bits", 16),
            Kbps = Int(root, "kbps", 320),
        };
        if (t.Format is not ("wav" or "mp3")) { Error("format_unsupported", "TAPE records WAV or MP3.", t.Format); return; }
        if (t.Rate is not (44100 or 48000)) t.Rate = 48000;
        if (t.Bits is not (16 or 24)) t.Bits = 16;
        if (t.Format == "mp3") t.Bits = 16; // the MP3 encoder takes 16-bit input
        if (t.Kbps is not (128 or 192 or 256 or 320)) t.Kbps = 320;
        Log.Info($"start decided: pid={t.Pid} format={t.Format} {t.Rate} Hz {t.Bits}-bit kbps={t.Kbps} folder={t.Folder} pattern={t.Pattern}");

        if (t.Pid <= 0 || !Browsers.IsAlive(t.Pid)) { Error("no_process", "That browser isn't running anymore. Pick it again from the list.", $"pid={t.Pid}"); return; }
        if (!OperatingSystem.IsWindowsVersionAtLeast(10, 0, 19041)) { Error("os_too_old", "Recording one app's audio needs Windows 10 (2004) or newer.", Environment.OSVersion.VersionString); return; }
        if (t.Format == "mp3" && !MediaFoundation.Startup()) { Error("mp3_unavailable", "Windows' MP3 encoder isn't available on this PC. Record as WAV instead.", "MFStartup failed"); return; }
        string? why = CheckWritable(t.Folder);
        if (why != null) { Error("folder_unwritable", $"{why} Choose another folder in Settings, then press Record again.", t.Folder); return; }

        StopMonitor();
        Emit(new { @event = "state", state = "starting" });
        t.StartedAt = DateTime.Now;
        t.Tmp = Path.Combine(Log.TmpDir, $"rec_{t.StartedAt:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}.wav");

        LoopbackRecorder? rec = null;
        rec = new LoopbackRecorder(t.Pid, t.Tmp, t.Rate, t.Bits,
            onLevel: (l, r, s) => Emit(new { @event = "level", l = Math.Round(l, 3), r = Math.Round(r, 3), t = Math.Round(s, 2) }),
            onFault: ex => Work.Add(() =>
            {
                if (_rec != rec) return;
                t.Faulted = true;
                Error("capture_fault", "Recording stopped unexpectedly. What was captured has been kept.", ex.Message);
                StopRecording("capture fault");
            }),
            onSourceExit: () => Work.Add(() =>
            {
                if (_rec != rec) return;
                t.SourceExited = true;
                StopRecording("source exited");
            }));
        try
        {
            rec.StartAsync().GetAwaiter().GetResult();
        }
        catch (Exception ex)
        {
            Log.Error("start failed: " + ex);
            int hr = ex is COMException ce ? ce.HResult : ex.HResult;
            Error("activate_failed", "Couldn't attach to the browser's audio.", $"0x{hr:X8} {ex.Message}");
            try { rec.Dispose(); } catch { }
            TryDelete(t.Tmp);
            Emit(new { @event = "state", state = "idle" });
            return;
        }
        _rec = rec;
        _take = t;
        Emit(new { @event = "state", state = "recording", pid = t.Pid, format = t.Format, rate = t.Rate, bits = t.Bits, kbps = t.Kbps });
    }

    private static void StopRecording(string reason)
    {
        var rec = _rec!;
        var t = _take!;
        _rec = null;
        _take = null;
        Emit(new { @event = "state", state = "stopping" });
        t.Stats = rec.Stop();
        rec.Dispose();
        Log.Info($"stop reason={reason} sourceExited={t.SourceExited} faulted={t.Faulted}");

        if (t.Format == "mp3") EncodeTake(t);
        else { t.PendingSrc = t.Tmp; t.PendingExt = "wav"; MoveAndReport(t); }
    }

    /// <summary>MP3 mode: encode temp WAV -> temp MP3 off the main loop; cancel keeps the WAV (design D5).</summary>
    private static void EncodeTake(Take t)
    {
        var job = new Job { Kind = "record" };
        _job = job;
        string tmpMp3 = Path.ChangeExtension(t.Tmp, ".mp3");
        double total = (double)t.Stats!.FramesTotal / t.Stats.SampleRate;
        Emit(new { @event = "state", state = "encoding", seconds = Math.Round(total, 3) });
        RunJob(job, () =>
        {
            try
            {
                MediaFoundation.EncodeMp3(t.Tmp, tmpMp3, t.Kbps, (d, tot) => Progress(job, d, tot), job.Cts.Token);
                Work.Add(() => { _job = null; TryDelete(t.Tmp); t.PendingSrc = tmpMp3; t.PendingExt = "mp3"; MoveAndReport(t); });
            }
            catch (Exception ex) when (ex is JobCancelledException or OperationCanceledException)
            {
                Log.Info("encode cancelled by user -> keeping WAV");
                Work.Add(() => { _job = null; t.Cancelled = true; t.PendingSrc = t.Tmp; t.PendingExt = "wav"; MoveAndReport(t); });
            }
            catch (TranscodeException ex)
            {
                Work.Add(() =>
                {
                    _job = null;
                    Error("encode_failed", ex.Human + " TAPE kept the recording as WAV.", ex.Message);
                    t.PendingSrc = t.Tmp; t.PendingExt = "wav"; MoveAndReport(t);
                });
            }
        });
    }

    private static void MoveAndReport(Take t)
    {
        string final;
        try
        {
            string? why = CheckWritable(t.Folder);
            if (why != null) throw new NotWritableException(why);
            final = OutputNaming.NextPath(t.Folder, t.Pattern, t.PendingExt, t.StartedAt);
            File.Move(t.PendingSrc, final);
        }
        catch (Exception ex)
        {
            Log.Error($"save failed folder={t.Folder} src={t.PendingSrc}: {ex}");
            _pending = t;
            double secs = (double)t.Stats!.FramesTotal / t.Stats.SampleRate;
            Emit(new { @event = "save_failed", folder = t.Folder, human = $"TAPE recorded it but couldn't save it there. {Friendly(ex)} The recording is safe — try again or choose another folder.", seconds = Math.Round(secs, 3), detail = $"{t.Folder}: {ex.GetType().Name} {ex.Message}" });
            Emit(new { @event = "state", state = "idle" });
            return;
        }
        _pending = null;
        var s = t.Stats!;
        Log.Info($"saved {final}");
        Emit(new
        {
            @event = "saved",
            path = final,
            format = t.PendingExt,
            bytes = new FileInfo(final).Length,
            seconds = Math.Round((double)s.FramesTotal / s.SampleRate, 3),
            wall = Math.Round(s.WallSeconds, 3),
            captured = Math.Round((double)s.FramesCaptured / s.SampleRate, 3),
            padded = Math.Round((double)s.FramesPadded / s.SampleRate, 3),
            discontinuities = s.Discontinuities,
            faulted = t.Faulted,
            source_exited = t.SourceExited,
            cancelled = t.Cancelled,
        });
        Emit(new { @event = "state", state = "idle" });
    }

    private static void RetrySave(string? folder)
    {
        if (_pending == null) { Error("nothing_pending", "There's nothing waiting to be saved.", null); return; }
        if (!string.IsNullOrWhiteSpace(folder)) _pending.Folder = folder;
        Log.Info($"retry save -> {_pending.Folder}");
        MoveAndReport(_pending);
    }

    private static void DiscardPending()
    {
        if (_pending == null) return;
        Log.Warn($"pending recording discarded by user: {_pending.PendingSrc}");
        TryDelete(_pending.PendingSrc);
        _pending = null;
    }

    // ---------------- standalone transcode (M5: slice export to MP3, MP3 import) ----------------

    private static void Transcode(string kind, string? src, string? dst, int kbps)
    {
        if (_job != null || _rec != null) { Error("busy", "TAPE is busy — try again when it finishes.", _job?.Kind ?? "recording"); return; }
        if (string.IsNullOrWhiteSpace(src) || string.IsNullOrWhiteSpace(dst)) { Error("bad_args", "Missing a file to convert.", $"src={src} dst={dst}"); return; }
        var job = new Job { Kind = kind };
        _job = job;
        RunJob(job, () =>
        {
            try
            {
                var r = kind == "encode"
                    ? MediaFoundation.EncodeMp3(src, dst, kbps, (d, t) => Progress(job, d, t), job.Cts.Token)
                    : MediaFoundation.DecodeToWav(src, dst, (d, t) => Progress(job, d, t), job.Cts.Token);
                Work.Add(() => { _job = null; Emit(new { @event = kind == "encode" ? "encoded" : "decoded", src, dst, seconds = Math.Round(r.Seconds, 3), rate = r.Rate, channels = r.Channels, bits = r.Bits }); });
            }
            catch (Exception ex) when (ex is JobCancelledException or OperationCanceledException)
            {
                Work.Add(() => { _job = null; Emit(new { @event = "cancelled", job = kind, src }); });
            }
            catch (TranscodeException ex)
            {
                Work.Add(() => { _job = null; Error(kind + "_failed", ex.Human, ex.Message); });
            }
        });
    }

    private static void RunJob(Job job, Action body)
    {
        var th = new Thread(() =>
        {
            try { body(); }
            catch (Exception ex)
            {
                Log.Error($"{job.Kind} job crashed: {ex}");
                Work.Add(() => { _job = null; Error("internal", "Something went wrong while converting.", ex.Message); Emit(new { @event = "state", state = "idle" }); });
            }
        }) { IsBackground = false, Name = "tape-" + job.Kind };
        th.Start();
    }

    private static void Progress(Job job, double done, double total)
    {
        double pct = total > 0 ? Math.Min(100, done / total * 100) : 0;
        Emit(new { @event = "progress", job = job.Kind, pct = Math.Round(pct, 1), done = Math.Round(done, 2), total = Math.Round(total, 2) });
    }

    // ---------------- helpers ----------------

    private static string? CheckWritable(string folder)
    {
        try
        {
            Directory.CreateDirectory(folder);
            string probe = Path.Combine(folder, $".tape-write-test-{Environment.ProcessId}");
            File.WriteAllBytes(probe, Array.Empty<byte>());
            File.Delete(probe);
            return null;
        }
        catch (Exception ex)
        {
            Log.Warn($"folder not writable {folder}: {ex.GetType().Name} {ex.Message}");
            return Friendly(ex);
        }
    }

    private static string Friendly(Exception ex) => ex switch
    {
        // Human text only: no paths, no exception text (those go to the log and the event's detail).
        NotWritableException nw => nw.Message,
        UnauthorizedAccessException => "Windows won't let TAPE write there.",
        DirectoryNotFoundException => "That folder or drive isn't there anymore.",
        PathTooLongException => "The folder path is too long for Windows.",
        IOException io when (io.HResult & 0xFFFF) is 0x70 or 0x27 => "The drive is full.",
        _ => "Windows refused the save.",
    };

    /// <summary>Temp WAVs older than 7 days are leftovers from crashes or discarded saves.</summary>
    private static void CleanOldTemp()
    {
        try
        {
            foreach (var f in Directory.EnumerateFiles(Log.TmpDir))
                if (File.GetLastWriteTime(f) < DateTime.Now.AddDays(-7)) { File.Delete(f); Log.Info($"temp cleanup: {f}"); }
        }
        catch (Exception ex) { Log.Warn("temp cleanup: " + ex.Message); }
    }

    private static string? Str(JsonElement e, string name) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static int Int(JsonElement e, string name, int fallback) =>
        e.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.Number && v.TryGetInt32(out var i) ? i : fallback;

    private static void TryDelete(string? path)
    {
        try { if (path != null && File.Exists(path)) File.Delete(path); } catch { }
    }

    private static void Error(string code, string human, string? detail)
    {
        Log.Warn($"error {code}: {human} | {detail}");
        Emit(new { @event = "error", code, human, detail });
    }

    /// <summary>Write one JSON event line to stdout for the Electron side.</summary>
    internal static void Emit(object evt)
    {
        byte[] bytes = JsonSerializer.SerializeToUtf8Bytes(evt, Json);
        lock (OutGate)
        {
            StdOut.Write(bytes);
            StdOut.WriteByte((byte)'\n');
            StdOut.Flush();
        }
    }
}

/// <summary>Folder failed the write probe; Message is already human text from Friendly().</summary>
internal sealed class NotWritableException(string message) : Exception(message);
