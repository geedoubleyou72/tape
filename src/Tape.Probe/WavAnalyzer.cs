namespace Tape.Probe;

/// <summary>Per-second level stats: RMS, peak, and energy at the probe tone frequency.</summary>
internal sealed record SecondStats(int Index, double RmsDb, double PeakDb, double ToneDb);

/// <summary>Header facts plus per-second stats for one WAV.</summary>
internal sealed record WavReport(int SampleRate, int Channels, int Bits, long Frames, double Seconds, List<SecondStats> PerSecond);

/// <summary>Reads a 16/24-bit PCM WAV (24-bit analyzed on its top 16 bits) and reports per-second RMS / peak / tone level (Goertzel).</summary>
internal static class WavAnalyzer
{
    public const double Floor = -120;

    /// <summary>Read a WAV and measure each second, including tone leakage at toneHz.</summary>
    public static WavReport Analyze(string path, int toneHz)
    {
        using var fs = File.OpenRead(path);
        using var br = new BinaryReader(fs);
        if (new string(br.ReadChars(4)) != "RIFF") throw new InvalidDataException("not RIFF");
        br.ReadUInt32();
        if (new string(br.ReadChars(4)) != "WAVE") throw new InvalidDataException("not WAVE");

        int rate = 0, ch = 0, bits = 0;
        long dataLen = 0;
        while (fs.Position < fs.Length)
        {
            string id = new(br.ReadChars(4));
            uint len = br.ReadUInt32();
            if (id == "fmt ")
            {
                long start = fs.Position;
                br.ReadUInt16(); ch = br.ReadUInt16(); rate = (int)br.ReadUInt32();
                br.ReadUInt32(); br.ReadUInt16(); bits = br.ReadUInt16();
                fs.Position = start + len;
            }
            else if (id == "data") { dataLen = len; break; }
            else fs.Position += len;
        }
        if (bits is not (16 or 24)) throw new InvalidDataException($"expected 16/24-bit, got {bits}");

        long frames = dataLen / (ch * bits / 8);
        var per = new List<SecondStats>();
        var buf = new short[rate * ch];
        var mono = new double[rate];
        long remaining = frames;
        int idx = 0;
        while (remaining > 0)
        {
            int n = (int)Math.Min(rate, remaining);
            for (int i = 0; i < n * ch; i++)
            {
                if (bits == 16) { buf[i] = br.ReadInt16(); continue; }
                br.ReadByte();                                   // drop the low byte of 24-bit
                int mid = br.ReadByte(), hi = br.ReadByte();
                buf[i] = (short)(mid | hi << 8);
            }
            double sumSq = 0; int peak = 0;
            for (int i = 0; i < n; i++)
            {
                double m = 0;
                for (int c = 0; c < ch; c++)
                {
                    int s = buf[i * ch + c];
                    sumSq += (double)s * s;
                    if (Math.Abs(s) > peak) peak = Math.Abs(s);
                    m += s;
                }
                mono[i] = m / ch / 32768.0;
            }
            double rms = Math.Sqrt(sumSq / (n * ch)) / 32768.0;
            per.Add(new SecondStats(idx++, ToDb(rms), ToDb(peak / 32768.0), ToDb(GoertzelAmplitude(mono, n, rate, toneHz))));
            remaining -= n;
        }
        return new WavReport(rate, ch, bits, frames, (double)frames / rate, per);
    }

    private static double GoertzelAmplitude(double[] x, int n, int rate, int hz)
    {
        double w = 2 * Math.PI * hz / rate;
        double coeff = 2 * Math.Cos(w);
        double s1 = 0, s2 = 0;
        for (int i = 0; i < n; i++)
        {
            double s0 = x[i] + coeff * s1 - s2;
            s2 = s1; s1 = s0;
        }
        double power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
        return 2 * Math.Sqrt(Math.Max(power, 0)) / n; // sine peak amplitude, 1.0 = full scale
    }

    private static double ToDb(double v) => v <= 0 ? Floor : Math.Max(Floor, 20 * Math.Log10(v));
}
