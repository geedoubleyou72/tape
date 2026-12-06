using System.Runtime.InteropServices;

namespace Tape.Probe;

/// <summary>
/// Plays a looping sine from THIS process (not the browser tree) via winmm PlaySound.
/// It's the "other app" in the proof: if it shows up in the recording, isolation failed.
/// </summary>
internal sealed class TonePlayer : IDisposable
{
    private const uint SND_ASYNC = 0x1, SND_NODEFAULT = 0x2, SND_MEMORY = 0x4, SND_LOOP = 0x8;

    [DllImport("winmm.dll", SetLastError = true)]
    private static extern bool PlaySound(IntPtr pszSound, IntPtr hmod, uint fdwSound);

    private IntPtr _buf;
    public int Hz { get; }
    public double Amplitude { get; }

    public TonePlayer(int hz, double amplitude)
    {
        Hz = hz;
        Amplitude = amplitude;
        const int rate = 48000, ch = 2;
        int frames = rate; // 1 s; integer Hz => integer cycles => seamless loop
        int dataLen = frames * ch * 2;
        using var ms = new MemoryStream(44 + dataLen);
        using (var bw = new BinaryWriter(ms, System.Text.Encoding.ASCII, leaveOpen: true))
        {
            bw.Write("RIFF"u8.ToArray()); bw.Write(36 + dataLen); bw.Write("WAVE"u8.ToArray());
            bw.Write("fmt "u8.ToArray()); bw.Write(16); bw.Write((short)1); bw.Write((short)ch);
            bw.Write(rate); bw.Write(rate * ch * 2); bw.Write((short)(ch * 2)); bw.Write((short)16);
            bw.Write("data"u8.ToArray()); bw.Write(dataLen);
            for (int i = 0; i < frames; i++)
            {
                short s = (short)Math.Round(Math.Sin(2 * Math.PI * hz * i / rate) * amplitude * 32767);
                bw.Write(s); bw.Write(s);
            }
        }
        byte[] wav = ms.ToArray();
        _buf = Marshal.AllocHGlobal(wav.Length);
        Marshal.Copy(wav, 0, _buf, wav.Length);
    }

    /// <summary>Loop the tone asynchronously.</summary>
    public bool Start() => PlaySound(_buf, IntPtr.Zero, SND_MEMORY | SND_ASYNC | SND_LOOP | SND_NODEFAULT);

    /// <summary>Stop the tone.</summary>
    public void Stop() => PlaySound(IntPtr.Zero, IntPtr.Zero, 0);

    /// <summary>Stop and free the buffer.</summary>
    public void Dispose()
    {
        Stop();
        if (_buf != IntPtr.Zero) { Marshal.FreeHGlobal(_buf); _buf = IntPtr.Zero; }
    }
}
