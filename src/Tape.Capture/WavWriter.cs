namespace Tape.Capture;

/// <summary>Minimal PCM WAV writer (16- or 24-bit). Header sizes patched on Dispose.</summary>
internal sealed class WavWriter : IDisposable
{
    private readonly FileStream _fs;
    private readonly int _blockAlign;
    private long _dataBytes;
    private static readonly byte[] Zeros = new byte[64 * 1024];

    public int SampleRate { get; }
    public int Channels { get; }
    public int Bits { get; }
    public long FramesWritten => _dataBytes / _blockAlign;

    public WavWriter(string path, int sampleRate, int channels, int bits = 16)
    {
        SampleRate = sampleRate;
        Channels = channels;
        Bits = bits;
        _blockAlign = channels * bits / 8;
        _fs = new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.Read, 1 << 16);
        WriteHeader(0);
    }

    private void WriteHeader(uint dataLen)
    {
        using var bw = new BinaryWriter(_fs, System.Text.Encoding.ASCII, leaveOpen: true);
        bw.Write("RIFF"u8.ToArray());
        bw.Write(36u + dataLen);
        bw.Write("WAVE"u8.ToArray());
        bw.Write("fmt "u8.ToArray());
        bw.Write(16u);
        bw.Write((ushort)1);                       // PCM
        bw.Write((ushort)Channels);
        bw.Write((uint)SampleRate);
        bw.Write((uint)(SampleRate * _blockAlign)); // byte rate
        bw.Write((ushort)_blockAlign);
        bw.Write((ushort)Bits);
        bw.Write("data"u8.ToArray());
        bw.Write(dataLen);
    }

    /// <summary>Append PCM bytes.</summary>
    public void Write(ReadOnlySpan<byte> pcm)
    {
        _fs.Write(pcm);
        _dataBytes += pcm.Length;
    }

    /// <summary>Append frames of digital silence (gap padding).</summary>
    public void WriteSilenceFrames(long frames)
    {
        long bytes = frames * _blockAlign;
        while (bytes > 0)
        {
            int n = (int)Math.Min(bytes, Zeros.Length);
            _fs.Write(Zeros, 0, n);
            _dataBytes += n;
            bytes -= n;
        }
    }

    /// <summary>Patch the RIFF/data sizes and close the file.</summary>
    public void Dispose()
    {
        uint dataLen = (uint)Math.Min(_dataBytes, uint.MaxValue - 36);
        _fs.Flush();
        _fs.Position = 0;
        WriteHeader(dataLen);
        _fs.Flush(true);
        _fs.Dispose();
    }
}
