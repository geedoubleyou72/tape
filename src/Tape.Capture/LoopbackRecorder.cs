using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Tape.Capture;

/// <summary>Totals for one recording: captured vs padded frames, wall time, gaps, format.</summary>
internal sealed record RecordingStats(long FramesCaptured, long FramesPadded, long FramesTotal, double WallSeconds, int Discontinuities, int SampleRate);

/// <summary>
/// WASAPI process-loopback capture of one process tree.
///  - Record mode (wavPath set): writes PCM WAV at the requested rate, 16-bit (captured as int16)
///    or 24-bit (captured as float32 and converted, so the extra bits are real, not zero-padded).
///  - Monitor mode (wavPath null): levels only, nothing written. Drives the "listening" waveform.
/// Silence padding: gaps are filled from the wall clock to keep file duration == real time.
/// Source exit: polled every 500 ms; onSourceExit fires once (capture keeps running until Stop).
/// </summary>
internal sealed class LoopbackRecorder : IDisposable
{
    public const int Channels = 2;

    private const int AUDCLNT_S_BUFFER_EMPTY = 0x08890001;
    private static readonly TimeSpan StallBeforePad = TimeSpan.FromMilliseconds(150);

    private readonly int _pid;
    private readonly string? _path;
    private readonly int _rate, _bits;
    private readonly bool _float;          // capture format is float32 (24-bit output)
    private readonly int _capAlign;        // bytes per frame as delivered by WASAPI
    private readonly long _padThreshold, _padSlack;
    private readonly Action<float, float, double> _onLevel;
    private readonly Action<Exception> _onFault;
    private readonly Action _onSourceExit;

    private IAudioClient? _client;
    private IAudioCaptureClient? _capture;
    private readonly AutoResetEvent _evt = new(false);
    private Thread? _thread;
    private volatile bool _stop;
    private WavWriter? _writer;
    private Process? _proc;
    private bool _exitSignalled;
    private TimeSpan _lastExitCheck = TimeSpan.Zero;
    private readonly Stopwatch _sw = new();
    private TimeSpan _lastPacket = TimeSpan.Zero;
    private long _captured, _padded;
    private int _discontinuities;
    private float _peakL, _peakR;
    private TimeSpan _lastLevelEmit = TimeSpan.Zero;
    private RecordingStats? _stats;
    private byte[] _conv = Array.Empty<byte>();

    public int Pid => _pid;
    public bool IsMonitor => _path == null;

    public LoopbackRecorder(int pid, string? wavPath, int rate, int bits,
                            Action<float, float, double> onLevel, Action<Exception> onFault, Action onSourceExit)
    {
        _pid = pid;
        _path = wavPath;
        _rate = rate;
        _bits = bits;
        _float = bits == 24;
        _capAlign = Channels * (_float ? 4 : 2);
        _padThreshold = rate / 5;  // 200 ms behind before padding mid-run
        _padSlack = rate / 20;     // stay 50 ms behind so late packets don't push us ahead
        _onLevel = onLevel;
        _onFault = onFault;
        _onSourceExit = onSourceExit;
    }

    /// <summary>Activate process loopback on the target browser tree and start the capture thread.</summary>
    public async Task StartAsync()
    {
        try { _proc = Process.GetProcessById(_pid); }
        catch (ArgumentException) { throw new InvalidOperationException($"pid {_pid} is not running"); }

        _client = await ActivateAsync(_pid);

        var fmt = new WAVEFORMATEX
        {
            wFormatTag = (ushort)(_float ? 3 : 1),   // WAVE_FORMAT_IEEE_FLOAT : WAVE_FORMAT_PCM
            nChannels = Channels,
            nSamplesPerSec = (uint)_rate,
            nAvgBytesPerSec = (uint)(_rate * _capAlign),
            nBlockAlign = (ushort)_capAlign,
            wBitsPerSample = (ushort)(_float ? 32 : 16),
            cbSize = 0,
        };
        IntPtr pFmt = Marshal.AllocHGlobal(Marshal.SizeOf<WAVEFORMATEX>());
        try
        {
            Marshal.StructureToPtr(fmt, pFmt, false);
            uint flags = Native.AUDCLNT_STREAMFLAGS_LOOPBACK | Native.AUDCLNT_STREAMFLAGS_EVENTCALLBACK
                       | Native.AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | Native.AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
            Check(_client.Initialize(Native.AUDCLNT_SHAREMODE_SHARED, flags, 1_000_000 /*100 ms*/, 0, pFmt, IntPtr.Zero), "IAudioClient.Initialize");
        }
        finally { Marshal.FreeHGlobal(pFmt); }

        Check(_client.GetService(Native.IID_IAudioCaptureClient, out object cap), "GetService(IAudioCaptureClient)");
        _capture = (IAudioCaptureClient)cap;
        Check(_client.SetEventHandle(_evt.SafeWaitHandle.DangerousGetHandle()), "SetEventHandle");

        if (_path != null) _writer = new WavWriter(_path, _rate, Channels, _bits);
        _thread = new Thread(Loop) { IsBackground = true, Name = IsMonitor ? "tape-monitor" : "tape-capture", Priority = ThreadPriority.AboveNormal };
        Check(_client.Start(), "IAudioClient.Start");
        _sw.Start();
        _thread.Start();
        Log.Info(IsMonitor ? $"monitor started pid={_pid}" : $"capture started pid={_pid} {_rate} Hz {_bits}-bit (capture {(_float ? "float32" : "int16")}) -> {_path}");
    }

    private static async Task<IAudioClient> ActivateAsync(int pid)
    {
        var ap = new AUDIOCLIENT_ACTIVATION_PARAMS
        {
            ActivationType = Native.AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK,
            TargetProcessId = (uint)pid,
            ProcessLoopbackMode = Native.PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE,
        };
        int apSize = Marshal.SizeOf<AUDIOCLIENT_ACTIVATION_PARAMS>();
        IntPtr pAp = Marshal.AllocHGlobal(apSize);
        IntPtr pPv = Marshal.AllocHGlobal(Marshal.SizeOf<PROPVARIANT_BLOB>());
        try
        {
            Marshal.StructureToPtr(ap, pAp, false);
            var pv = new PROPVARIANT_BLOB { vt = Native.VT_BLOB, cbSize = (uint)apSize, pBlobData = pAp };
            Marshal.StructureToPtr(pv, pPv, false);

            var handler = new ActivationHandler();
            Native.ActivateAudioInterfaceAsync(Native.VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, Native.IID_IAudioClient, pPv, handler, out var op);
            var client = await handler.Task.WaitAsync(TimeSpan.FromSeconds(5));
            GC.KeepAlive(op);
            return client;
        }
        finally
        {
            Marshal.FreeHGlobal(pPv);
            Marshal.FreeHGlobal(pAp);
        }
    }

    private void Loop()
    {
        try
        {
            while (!_stop)
            {
                _evt.WaitOne(50);
                Drain();
                PadIfStalled();
                CheckSource();
            }
            Drain();
            if (_writer != null)
            {
                // Final pad: file length == wall-clock length.
                long expected = (long)(_sw.Elapsed.TotalSeconds * _rate);
                long behind = expected - _writer.FramesWritten;
                if (behind > 0) { _writer.WriteSilenceFrames(behind); _padded += behind; }
            }
        }
        catch (Exception ex)
        {
            Log.Error($"{(IsMonitor ? "monitor" : "capture")} loop fault pid={_pid}: {ex}");
            _onFault(ex);
        }
    }

    private void CheckSource()
    {
        if (_exitSignalled || _proc == null) return;
        var now = _sw.Elapsed;
        if (now - _lastExitCheck < TimeSpan.FromMilliseconds(500)) return;
        _lastExitCheck = now;
        bool exited;
        try { exited = _proc.HasExited; } catch { exited = false; }
        if (!exited) return;
        _exitSignalled = true;
        Log.Warn($"source pid={_pid} exited at t={now.TotalSeconds:0.000}s ({(IsMonitor ? "monitor" : "recording")})");
        _onSourceExit();
    }

    private unsafe void Drain()
    {
        var cap = _capture!;
        while (true)
        {
            int hr = cap.GetNextPacketSize(out uint next);
            Check(hr, "GetNextPacketSize");
            if (next == 0) break;

            hr = cap.GetBuffer(out IntPtr data, out uint frames, out uint flags, out _, out _);
            if (hr == AUDCLNT_S_BUFFER_EMPTY) break;
            Check(hr, "GetBuffer");
            try
            {
                if ((flags & Native.AUDCLNT_BUFFERFLAGS_DATA_DISCONTINUITY) != 0) _discontinuities++;
                if ((flags & Native.AUDCLNT_BUFFERFLAGS_SILENT) != 0 || data == IntPtr.Zero)
                {
                    _writer?.WriteSilenceFrames(frames);
                }
                else if (_float)
                {
                    float* f = (float*)data;
                    MeasurePeaksFloat(f, (int)frames);
                    if (_writer != null) _writer.Write(FloatTo24(f, (int)frames));
                }
                else
                {
                    MeasurePeaks16((short*)data, (int)frames);
                    _writer?.Write(new ReadOnlySpan<byte>((void*)data, (int)(frames * _capAlign)));
                }
                _captured += frames;
            }
            finally
            {
                cap.ReleaseBuffer(frames);
            }
            _lastPacket = _sw.Elapsed;
        }
        EmitLevelIfDue();
    }

    private unsafe ReadOnlySpan<byte> FloatTo24(float* f, int frames)
    {
        int n = frames * Channels;
        if (_conv.Length < n * 3) _conv = new byte[n * 3];
        for (int i = 0; i < n; i++)
        {
            float v = f[i];
            if (v > 1f) v = 1f; else if (v < -1f) v = -1f;
            int s = (int)MathF.Round(v * 8388607f);
            _conv[3 * i] = (byte)s;
            _conv[3 * i + 1] = (byte)(s >> 8);
            _conv[3 * i + 2] = (byte)(s >> 16);
        }
        return new ReadOnlySpan<byte>(_conv, 0, n * 3);
    }

    private void PadIfStalled()
    {
        if (_writer == null) return;
        var now = _sw.Elapsed;
        if (now - _lastPacket < StallBeforePad) return;
        long expected = (long)(now.TotalSeconds * _rate);
        long behind = expected - _writer.FramesWritten;
        if (behind <= _padThreshold) return;
        long pad = behind - _padSlack;
        _writer.WriteSilenceFrames(pad);
        _padded += pad;
    }

    private unsafe void MeasurePeaks16(short* s, int frames)
    {
        int pl = 0, pr = 0;
        for (int i = 0; i < frames; i++)
        {
            int l = Math.Abs((int)s[2 * i]);
            int r = Math.Abs((int)s[2 * i + 1]);
            if (l > pl) pl = l;
            if (r > pr) pr = r;
        }
        _peakL = Math.Max(_peakL, pl / 32768f);
        _peakR = Math.Max(_peakR, pr / 32768f);
    }

    private unsafe void MeasurePeaksFloat(float* s, int frames)
    {
        float pl = 0, pr = 0;
        for (int i = 0; i < frames; i++)
        {
            float l = MathF.Abs(s[2 * i]);
            float r = MathF.Abs(s[2 * i + 1]);
            if (l > pl) pl = l;
            if (r > pr) pr = r;
        }
        _peakL = Math.Max(_peakL, Math.Min(pl, 1f));
        _peakR = Math.Max(_peakR, Math.Min(pr, 1f));
    }

    private void EmitLevelIfDue()
    {
        var now = _sw.Elapsed;
        if (now - _lastLevelEmit < TimeSpan.FromMilliseconds(50)) return;
        _lastLevelEmit = now;
        _onLevel(_peakL, _peakR, now.TotalSeconds);
        _peakL = _peakR = 0;
    }

    /// <summary>Stop capture, pad to wall-clock length, close the WAV and return the totals.</summary>
    public RecordingStats Stop()
    {
        if (_stats != null) return _stats;
        _stop = true;
        _evt.Set();
        _thread?.Join(5000);
        double wall = _sw.Elapsed.TotalSeconds;
        try { _client?.Stop(); } catch (Exception ex) { Log.Warn("IAudioClient.Stop: " + ex.Message); }
        long total = _writer?.FramesWritten ?? 0;
        _writer?.Dispose();
        _writer = null;
        _stats = new RecordingStats(_captured, _padded, total, wall, _discontinuities, _rate);
        Log.Info(IsMonitor ? $"monitor stopped pid={_pid} after {wall:0.0}s" : $"capture stopped: {_stats}");
        return _stats;
    }

    private static void Check(int hr, string what)
    {
        if (hr < 0) throw new COMException($"{what} failed (0x{hr:X8})", hr);
    }

    /// <summary>Release the audio client and the writer.</summary>
    public void Dispose()
    {
        Stop();
        if (_capture != null) { Marshal.ReleaseComObject(_capture); _capture = null; }
        if (_client != null) { Marshal.ReleaseComObject(_client); _client = null; }
        _proc?.Dispose();
        _evt.Dispose();
    }
}
