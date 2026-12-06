using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Tape.Capture;

/// <summary>Raised when a transcode job is cancelled by the UI.</summary>
internal sealed class JobCancelledException : Exception { }

/// <summary>Plain-language transcode failure (Human goes to the UI; Detail to the log).</summary>
internal sealed class TranscodeException(string human, string detail) : Exception(detail)
{
    public string Human { get; } = human;
}

/// <summary>Result of an encode/decode: duration and output format.</summary>
internal sealed record TranscodeResult(double Seconds, int Rate, int Channels, int Bits);

/// <summary>
/// MP3 encode (WAV -> MP3, Windows' built-in MP3 encoder MFT via the Sink Writer) and
/// decode (any MF-readable file -> 16-bit PCM WAV via the Source Reader).
/// Raw vtable calls instead of [ComImport] interfaces: the MF interfaces inherit IMFAttributes
/// (30 methods), and slot indices are simpler to audit than redeclared C# interfaces.
/// Slots: IUnknown 0-2; IMFAttributes 3-32 (GetUINT32 7, GetGUID 10, SetUINT32 21, SetGUID 24);
/// IMFSample 33+ (SetSampleTime 36, SetSampleDuration 38, ConvertToContiguousBuffer 41, AddBuffer 42);
/// IMFMediaBuffer Lock 3, Unlock 4, GetCurrentLength 5, SetCurrentLength 6;
/// IMFSinkWriter AddStream 3, SetInputMediaType 4, BeginWriting 5, WriteSample 6, Finalize 11;
/// IMFSourceReader SetStreamSelection 4, GetCurrentMediaType 6, SetCurrentMediaType 7, ReadSample 9, GetPresentationAttribute 12.
/// </summary>
internal static unsafe class MediaFoundation
{
    private const uint MF_VERSION = 0x00020070;
    private const uint FIRST_AUDIO_STREAM = 0xFFFFFFFD;
    private const uint ALL_STREAMS = 0xFFFFFFFE;
    private const uint MEDIASOURCE = 0xFFFFFFFF;
    private const uint READERF_ERROR = 0x1, READERF_ENDOFSTREAM = 0x2;

    private static readonly Guid MF_MT_MAJOR_TYPE = new("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
    private static readonly Guid MF_MT_SUBTYPE = new("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
    private static readonly Guid MFMediaType_Audio = new("73647561-0000-0010-8000-00AA00389B71");
    private static readonly Guid MFAudioFormat_PCM = new("00000001-0000-0010-8000-00AA00389B71");
    private static readonly Guid MFAudioFormat_MP3 = new("00000055-0000-0010-8000-00AA00389B71");
    private static readonly Guid MF_MT_AUDIO_NUM_CHANNELS = new("37e48bf5-645e-4c5b-89de-ada9e29b696a");
    private static readonly Guid MF_MT_AUDIO_SAMPLES_PER_SECOND = new("5faeeae7-0290-4c31-9e8a-c534f68d9dba");
    private static readonly Guid MF_MT_AUDIO_BLOCK_ALIGNMENT = new("322de230-9eeb-43bd-ab7a-ff412251541d");
    private static readonly Guid MF_MT_AUDIO_AVG_BYTES_PER_SECOND = new("1aab75c8-cfef-451c-ab95-ac034b8e1731");
    private static readonly Guid MF_MT_AUDIO_BITS_PER_SAMPLE = new("f2deb57f-40fa-4764-aa33-ed4f2d1ff669");
    private static readonly Guid MF_MT_ALL_SAMPLES_INDEPENDENT = new("c9173739-5e56-461c-b713-46fb995cb95f");
    private static readonly Guid MF_TRANSCODE_CONTAINERTYPE = new("150ff23f-4abc-478b-ac4f-e1916fba1cca");
    private static readonly Guid MFTranscodeContainerType_MP3 = new("e438b912-83f1-4de6-9e3a-9ffbc6dd24d1");
    private static readonly Guid MF_PD_DURATION = new("6c990d33-bb8e-477a-8598-0d5d96fcd88a");

    [DllImport("mfplat.dll", ExactSpelling = true)] private static extern int MFStartup(uint version, uint flags);
    [DllImport("mfplat.dll", ExactSpelling = true)] private static extern int MFCreateMediaType(out IntPtr type);
    [DllImport("mfplat.dll", ExactSpelling = true)] private static extern int MFCreateAttributes(out IntPtr attrs, uint initial);
    [DllImport("mfplat.dll", ExactSpelling = true)] private static extern int MFCreateMemoryBuffer(uint maxLen, out IntPtr buffer);
    [DllImport("mfplat.dll", ExactSpelling = true)] private static extern int MFCreateSample(out IntPtr sample);
    [DllImport("mfreadwrite.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern int MFCreateSinkWriterFromURL(string url, IntPtr byteStream, IntPtr attrs, out IntPtr writer);
    [DllImport("mfreadwrite.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
    private static extern int MFCreateSourceReaderFromURL(string url, IntPtr attrs, out IntPtr reader);
    [DllImport("ole32.dll", ExactSpelling = true)] private static extern int CoInitializeEx(IntPtr reserved, uint coinit);
    [DllImport("ole32.dll", ExactSpelling = true)] private static extern void CoUninitialize();
    [DllImport("ole32.dll", ExactSpelling = true)] private static extern int PropVariantClear(void* pv);

    private static int _started;

    /// <summary>MFStartup once per process. Returns false (and logs) if Media Foundation is missing, e.g. Windows N without the Media Feature Pack.</summary>
    public static bool Startup()
    {
        if (_started != 0) return _started > 0;
        int hr = MFStartup(MF_VERSION, 0);
        _started = hr >= 0 ? 1 : -1;
        if (hr < 0) Log.Error($"MFStartup failed 0x{hr:X8}");
        else Log.Info("Media Foundation started");
        return hr >= 0;
    }

    // ---- vtable plumbing ----
    private static void** V(IntPtr p) => *(void***)p;
    private static void Release(IntPtr p) { if (p != IntPtr.Zero) ((delegate* unmanaged[Stdcall]<IntPtr, uint>)V(p)[2])(p); }
    private static void Ck(int hr, string what) { if (hr < 0) throw new COMException($"{what} failed (0x{hr:X8})", hr); }

    private static int SetGuid(IntPtr a, Guid k, Guid v) => ((delegate* unmanaged[Stdcall]<IntPtr, Guid*, Guid*, int>)V(a)[24])(a, &k, &v);
    private static int SetU32(IntPtr a, Guid k, uint v) => ((delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint, int>)V(a)[21])(a, &k, v);
    private static uint GetU32(IntPtr a, Guid k, uint fallback)
    {
        uint v;
        int hr = ((delegate* unmanaged[Stdcall]<IntPtr, Guid*, uint*, int>)V(a)[7])(a, &k, &v);
        return hr >= 0 ? v : fallback;
    }

    // ================= ENCODE =================

    /// <summary>
    /// Encode a PCM WAV (16/24-bit int or 32-bit float, 1-2 ch, 32/44.1/48 kHz) to CBR MP3.
    /// progress(doneSeconds, totalSeconds) is called about every 250 ms. Throws JobCancelledException on cancel
    /// (the partial MP3 is deleted), TranscodeException for anything the user can act on.
    /// </summary>
    public static TranscodeResult EncodeMp3(string wavPath, string mp3Path, int kbps, Action<double, double> progress, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        using var src = PcmWavReader.Open(wavPath);
        if (src.Channels is < 1 or > 2)
            throw new TranscodeException("MP3 can only hold mono or stereo audio.", $"channels={src.Channels}");
        if (src.Rate is not (32000 or 44100 or 48000))
            throw new TranscodeException("MP3 needs 32, 44.1 or 48 kHz audio. Save this one as WAV instead.", $"rate={src.Rate}");
        if (kbps is not (128 or 192 or 256 or 320)) kbps = 320;
        if (!Startup()) throw new TranscodeException("Windows' MP3 encoder isn't available on this PC (Media Feature Pack missing).", "MFStartup failed");
        Log.Info($"encode start {wavPath} ({src.Rate} Hz, {src.Channels} ch, {src.Bits}-bit{(src.IsFloat ? " float" : "")}, {src.TotalFrames} frames) -> {mp3Path} @ {kbps} kbps");

        int coHr = CoInitializeEx(IntPtr.Zero, 0 /*COINIT_MULTITHREADED*/);
        IntPtr attrs = 0, writer = 0, outType = 0, inType = 0;
        bool finalized = false;
        try
        {
            Ck(MFCreateAttributes(out attrs, 1), "MFCreateAttributes");
            Ck(SetGuid(attrs, MF_TRANSCODE_CONTAINERTYPE, MFTranscodeContainerType_MP3), "SetGUID(container)");
            Ck(MFCreateSinkWriterFromURL(mp3Path, 0, attrs, out writer), "MFCreateSinkWriterFromURL");

            Ck(MFCreateMediaType(out outType), "MFCreateMediaType(out)");
            Ck(SetGuid(outType, MF_MT_MAJOR_TYPE, MFMediaType_Audio), "out major");
            Ck(SetGuid(outType, MF_MT_SUBTYPE, MFAudioFormat_MP3), "out subtype");
            Ck(SetU32(outType, MF_MT_AUDIO_NUM_CHANNELS, (uint)src.Channels), "out channels");
            Ck(SetU32(outType, MF_MT_AUDIO_SAMPLES_PER_SECOND, (uint)src.Rate), "out rate");
            Ck(SetU32(outType, MF_MT_AUDIO_AVG_BYTES_PER_SECOND, (uint)(kbps * 1000 / 8)), "out bitrate");
            uint stream;
            Ck(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, uint*, int>)V(writer)[3])(writer, outType, &stream), "SinkWriter.AddStream");

            int align = src.Channels * 2;
            Ck(MFCreateMediaType(out inType), "MFCreateMediaType(in)");
            Ck(SetGuid(inType, MF_MT_MAJOR_TYPE, MFMediaType_Audio), "in major");
            Ck(SetGuid(inType, MF_MT_SUBTYPE, MFAudioFormat_PCM), "in subtype");
            Ck(SetU32(inType, MF_MT_AUDIO_NUM_CHANNELS, (uint)src.Channels), "in channels");
            Ck(SetU32(inType, MF_MT_AUDIO_SAMPLES_PER_SECOND, (uint)src.Rate), "in rate");
            Ck(SetU32(inType, MF_MT_AUDIO_BITS_PER_SAMPLE, 16), "in bits");
            Ck(SetU32(inType, MF_MT_AUDIO_BLOCK_ALIGNMENT, (uint)align), "in align");
            Ck(SetU32(inType, MF_MT_AUDIO_AVG_BYTES_PER_SECOND, (uint)(src.Rate * align)), "in bytes/s");
            Ck(SetU32(inType, MF_MT_ALL_SAMPLES_INDEPENDENT, 1), "in independent");
            Ck(((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, IntPtr, int>)V(writer)[4])(writer, stream, inType, 0), "SinkWriter.SetInputMediaType");
            Ck(((delegate* unmanaged[Stdcall]<IntPtr, int>)V(writer)[5])(writer), "SinkWriter.BeginWriting");

            int chunkFrames = src.Rate / 10; // 100 ms
            var pcm = new short[chunkFrames * src.Channels];
            long done = 0;
            double total = (double)src.TotalFrames / src.Rate;
            var lastProgress = Stopwatch.StartNew();
            progress(0, total);
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                int got = src.ReadAs16(pcm, chunkFrames);
                if (got == 0) break;
                int bytes = got * align;

                Ck(MFCreateMemoryBuffer((uint)bytes, out IntPtr buf), "MFCreateMemoryBuffer");
                IntPtr sample = 0;
                try
                {
                    byte* p; uint max, cur;
                    Ck(((delegate* unmanaged[Stdcall]<IntPtr, byte**, uint*, uint*, int>)V(buf)[3])(buf, &p, &max, &cur), "Buffer.Lock");
                    fixed (short* s = pcm) Buffer.MemoryCopy(s, p, max, bytes);
                    ((delegate* unmanaged[Stdcall]<IntPtr, int>)V(buf)[4])(buf);
                    Ck(((delegate* unmanaged[Stdcall]<IntPtr, uint, int>)V(buf)[6])(buf, (uint)bytes), "Buffer.SetCurrentLength");

                    Ck(MFCreateSample(out sample), "MFCreateSample");
                    Ck(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr, int>)V(sample)[42])(sample, buf), "Sample.AddBuffer");
                    Ck(((delegate* unmanaged[Stdcall]<IntPtr, long, int>)V(sample)[36])(sample, done * 10_000_000L / src.Rate), "Sample.SetSampleTime");
                    Ck(((delegate* unmanaged[Stdcall]<IntPtr, long, int>)V(sample)[38])(sample, (long)got * 10_000_000L / src.Rate), "Sample.SetSampleDuration");
                    Ck(((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr, int>)V(writer)[6])(writer, stream, sample), "SinkWriter.WriteSample");
                }
                finally { Release(sample); Release(buf); }

                done += got;
                if (lastProgress.ElapsedMilliseconds >= 250) { progress((double)done / src.Rate, total); lastProgress.Restart(); }
            }
            ct.ThrowIfCancellationRequested();
            Ck(((delegate* unmanaged[Stdcall]<IntPtr, int>)V(writer)[11])(writer), "SinkWriter.Finalize");
            finalized = true;
            progress(total, total);
            Log.Info($"encode done {mp3Path} {new FileInfo(mp3Path).Length:N0} bytes, {total:0.000}s audio in {sw.ElapsedMilliseconds} ms");
            return new TranscodeResult(total, src.Rate, src.Channels, 16);
        }
        catch (COMException ex)
        {
            Log.Error($"encode failed: {ex}");
            throw new TranscodeException("Windows' MP3 encoder refused this audio.", ex.Message);
        }
        finally
        {
            Release(inType); Release(outType); Release(writer); Release(attrs);
            if (coHr >= 0) CoUninitialize();
            if (!finalized) TryDelete(mp3Path);
        }
    }

    // ================= DECODE =================

    /// <summary>
    /// Decode any audio file Media Foundation can read (MP3, AAC/M4A, WMA, WAV...) to a 16-bit PCM WAV
    /// at the file's own rate and channel count (M5 import: cuts land on these decoded samples).
    /// </summary>
    public static TranscodeResult DecodeToWav(string srcPath, string wavPath, Action<double, double> progress, CancellationToken ct)
    {
        var sw = Stopwatch.StartNew();
        if (!File.Exists(srcPath)) throw new TranscodeException("That file isn't there anymore.", srcPath);
        if (!Startup()) throw new TranscodeException("Windows' audio decoders aren't available on this PC (Media Feature Pack missing).", "MFStartup failed");
        Log.Info($"decode start {srcPath} -> {wavPath}");

        int coHr = CoInitializeEx(IntPtr.Zero, 0);
        IntPtr reader = 0, partial = 0, cur = 0;
        WavWriter? wav = null;
        bool ok = false;
        try
        {
            int hr = MFCreateSourceReaderFromURL(srcPath, 0, out reader);
            if (hr < 0) throw new TranscodeException("Windows can't read that file as audio.", $"MFCreateSourceReaderFromURL 0x{hr:X8}");
            Ck(((delegate* unmanaged[Stdcall]<IntPtr, uint, int, int>)V(reader)[4])(reader, ALL_STREAMS, 0), "SetStreamSelection(all,off)");
            hr = ((delegate* unmanaged[Stdcall]<IntPtr, uint, int, int>)V(reader)[4])(reader, FIRST_AUDIO_STREAM, 1);
            if (hr < 0) throw new TranscodeException("That file has no audio in it.", $"SetStreamSelection(audio) 0x{hr:X8}");

            Ck(MFCreateMediaType(out partial), "MFCreateMediaType");
            Ck(SetGuid(partial, MF_MT_MAJOR_TYPE, MFMediaType_Audio), "major");
            Ck(SetGuid(partial, MF_MT_SUBTYPE, MFAudioFormat_PCM), "subtype");
            Ck(SetU32(partial, MF_MT_AUDIO_BITS_PER_SAMPLE, 16), "bits");
            hr = ((delegate* unmanaged[Stdcall]<IntPtr, uint, uint*, IntPtr, int>)V(reader)[7])(reader, FIRST_AUDIO_STREAM, null, partial);
            if (hr < 0) throw new TranscodeException("Windows has no decoder for this kind of audio.", $"SetCurrentMediaType(PCM16) 0x{hr:X8}");
            Ck(((delegate* unmanaged[Stdcall]<IntPtr, uint, IntPtr*, int>)V(reader)[6])(reader, FIRST_AUDIO_STREAM, &cur), "GetCurrentMediaType");
            int rate = (int)GetU32(cur, MF_MT_AUDIO_SAMPLES_PER_SECOND, 0);
            int ch = (int)GetU32(cur, MF_MT_AUDIO_NUM_CHANNELS, 0);
            int bits = (int)GetU32(cur, MF_MT_AUDIO_BITS_PER_SAMPLE, 16);
            if (rate <= 0 || ch <= 0 || bits != 16) throw new TranscodeException("Windows decoded this file to a format TAPE can't use.", $"rate={rate} ch={ch} bits={bits}");

            double total = 0;
            byte* pv = stackalloc byte[24];
            new Span<byte>(pv, 24).Clear();
            var key = MF_PD_DURATION;
            if (((delegate* unmanaged[Stdcall]<IntPtr, uint, Guid*, void*, int>)V(reader)[12])(reader, MEDIASOURCE, &key, pv) >= 0)
            {
                if (*(ushort*)pv == 21 /*VT_UI8*/) total = *(ulong*)(pv + 8) / 10_000_000.0;
                PropVariantClear(pv);
            }
            Log.Info($"decode format {rate} Hz {ch} ch 16-bit, duration {total:0.000}s");

            wav = new WavWriter(wavPath, rate, ch, 16);
            var lastProgress = Stopwatch.StartNew();
            progress(0, total);
            while (true)
            {
                ct.ThrowIfCancellationRequested();
                uint actual, flags; long ts; IntPtr sample = 0;
                Ck(((delegate* unmanaged[Stdcall]<IntPtr, uint, uint, uint*, uint*, long*, IntPtr*, int>)V(reader)[9])(reader, FIRST_AUDIO_STREAM, 0, &actual, &flags, &ts, &sample), "ReadSample");
                if ((flags & READERF_ERROR) != 0) { Release(sample); throw new TranscodeException("The file is damaged partway through.", $"ReadSample flags=0x{flags:X}"); }
                if (sample != 0)
                {
                    IntPtr buf = 0;
                    try
                    {
                        Ck(((delegate* unmanaged[Stdcall]<IntPtr, IntPtr*, int>)V(sample)[41])(sample, &buf), "ConvertToContiguousBuffer");
                        byte* p; uint max, len;
                        Ck(((delegate* unmanaged[Stdcall]<IntPtr, byte**, uint*, uint*, int>)V(buf)[3])(buf, &p, &max, &len), "Buffer.Lock");
                        wav.Write(new ReadOnlySpan<byte>(p, (int)len));
                        ((delegate* unmanaged[Stdcall]<IntPtr, int>)V(buf)[4])(buf);
                    }
                    finally { Release(buf); Release(sample); }
                }
                if ((flags & READERF_ENDOFSTREAM) != 0) break;
                if (lastProgress.ElapsedMilliseconds >= 250) { progress((double)wav.FramesWritten / rate, total); lastProgress.Restart(); }
            }
            double secs = (double)wav.FramesWritten / rate;
            wav.Dispose(); wav = null;
            ok = true;
            progress(secs, secs);
            Log.Info($"decode done {wavPath} {secs:0.000}s in {sw.ElapsedMilliseconds} ms");
            return new TranscodeResult(secs, rate, ch, 16);
        }
        catch (COMException ex)
        {
            Log.Error($"decode failed: {ex}");
            throw new TranscodeException("Windows couldn't decode that file.", ex.Message);
        }
        finally
        {
            wav?.Dispose();
            Release(cur); Release(partial); Release(reader);
            if (coHr >= 0) CoUninitialize();
            if (!ok) TryDelete(wavPath);
        }
    }

    private static void TryDelete(string path) { try { if (File.Exists(path)) File.Delete(path); } catch { } }
}

/// <summary>Reads PCM WAV data chunks (int16/int24/int32/float32, WAVE_FORMAT_EXTENSIBLE included) and hands out 16-bit frames.</summary>
internal sealed class PcmWavReader : IDisposable
{
    private readonly FileStream _fs;
    private long _remainingBytes;
    private byte[] _raw = Array.Empty<byte>();
    public int Rate { get; private init; }
    public int Channels { get; private init; }
    public int Bits { get; private init; }
    public bool IsFloat { get; private init; }
    public long TotalFrames { get; private init; }
    private int Align => Channels * Bits / 8;

    private PcmWavReader(FileStream fs) { _fs = fs; }

    /// <summary>Open a PCM WAV for streaming reads (validates the header).</summary>
    public static PcmWavReader Open(string path)
    {
        FileStream fs;
        try { fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1 << 16); }
        catch (Exception ex) { throw new TranscodeException("TAPE can't open that WAV file.", ex.Message); }
        try
        {
            var br = new BinaryReader(fs);
            if (fs.Length < 12 || new string(br.ReadChars(4)) != "RIFF") throw Bad("not RIFF");
            br.ReadUInt32();
            if (new string(br.ReadChars(4)) != "WAVE") throw Bad("not WAVE");
            int tag = 0, ch = 0, rate = 0, bits = 0;
            while (fs.Position + 8 <= fs.Length)
            {
                string id = new(br.ReadChars(4));
                uint size = br.ReadUInt32();
                long next = fs.Position + size + (size & 1);
                if (id == "fmt ")
                {
                    tag = br.ReadUInt16(); ch = br.ReadUInt16(); rate = (int)br.ReadUInt32();
                    br.ReadUInt32(); br.ReadUInt16(); bits = br.ReadUInt16();
                    if (tag == 0xFFFE && size >= 40) { br.ReadUInt16(); br.ReadUInt16(); br.ReadUInt32(); tag = br.ReadUInt16(); }
                }
                else if (id == "data")
                {
                    if (tag == 0) throw Bad("data before fmt");
                    bool isFloat = tag == 3;
                    if (!(tag == 1 && bits is 16 or 24 or 32) && !(isFloat && bits == 32))
                        throw new TranscodeException("This WAV uses a sample format TAPE can't convert.", $"tag={tag} bits={bits}");
                    if (ch <= 0 || bits <= 0) throw Bad($"ch={ch} bits={bits}");
                    long avail = Math.Min(size, fs.Length - fs.Position);
                    int align = ch * bits / 8;
                    long usable = avail - avail % align;
                    return new PcmWavReader(fs)
                    {
                        Rate = rate, Channels = ch, Bits = bits, IsFloat = isFloat,
                        TotalFrames = usable / align, _remainingBytes = usable,
                    };
                }
                fs.Position = next;
            }
            throw Bad("no data chunk");
        }
        catch { fs.Dispose(); throw; }

        static TranscodeException Bad(string why) => new("That file isn't a WAV TAPE can read.", why);
    }

    /// <summary>Reads up to maxFrames frames, converted to interleaved int16. Returns frames read (0 at end).</summary>
    public int ReadAs16(short[] dst, int maxFrames)
    {
        int want = (int)Math.Min(maxFrames, _remainingBytes / Align);
        if (want <= 0) return 0;
        int bytes = want * Align;
        if (_raw.Length < bytes) _raw = new byte[bytes];
        int got = 0;
        while (got < bytes)
        {
            int n = _fs.Read(_raw, got, bytes - got);
            if (n == 0) break;
            got += n;
        }
        int frames = got / Align;
        _remainingBytes -= (long)frames * Align;
        int samples = frames * Channels;
        var raw = _raw.AsSpan();
        switch (Bits, IsFloat)
        {
            case (16, false):
                for (int i = 0; i < samples; i++) dst[i] = BitConverter.ToInt16(raw.Slice(2 * i, 2));
                break;
            case (24, false):
                for (int i = 0; i < samples; i++) dst[i] = (short)((raw[3 * i + 1]) | (raw[3 * i + 2] << 8)); // keep top 16 bits
                break;
            case (32, false):
                for (int i = 0; i < samples; i++) dst[i] = (short)(BitConverter.ToInt32(raw.Slice(4 * i, 4)) >> 16);
                break;
            default: // float32
                for (int i = 0; i < samples; i++)
                {
                    float v = Math.Clamp(BitConverter.ToSingle(raw.Slice(4 * i, 4)), -1f, 1f);
                    dst[i] = (short)MathF.Round(v * 32767f);
                }
                break;
        }
        return frames;
    }

    /// <summary>Close the underlying file.</summary>
    public void Dispose() => _fs.Dispose();
}
