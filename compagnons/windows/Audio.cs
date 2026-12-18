using System.Runtime.InteropServices;
using System.Media;

namespace Nexus.Dot;

// Blocs de vingt millisecondes en PCM mono 16 kHz. Aucune écriture de son.
internal sealed class Gate
{
    private readonly Queue<byte[]> frames = new();
    private int voiced, silence, consecutive;
    private double floor = .004;
    private bool open;
    public Action<byte[]>? Captured { get; set; }
    public Action? Started { get; set; }
    public void Reset()
    {
        frames.Clear();
        consecutive = silence = voiced = 0;
        open = false;
    }
    public void Finish()
    {
        var bytes = open && voiced > 6 ? frames.SelectMany(x => x).ToArray() : null;
        Reset();
        if (bytes != null) Captured?.Invoke(bytes);
    }
    public void Feed(byte[] frame, bool push)
    {
        if (frame.Length != 640) return;
        var samples = MemoryMarshal.Cast<byte, short>(frame);
        double energy = 0;
        foreach (var sample in samples) energy += sample * sample;
        var rms = Math.Sqrt(energy / samples.Length) / 32768;
        bool audible = rms > Math.Max(.014, Math.Min(.08, floor * 2.7));
        if (!open && !audible) floor = floor * .96 + rms * .04;
        frames.Enqueue(frame);
        if (!open && frames.Count > 16) frames.Dequeue();
        consecutive = audible ? consecutive + 1 : 0;
        if (!open && (push || consecutive >= 4))
        {
            open = true;
            voiced = consecutive;
            Started?.Invoke();
        }
        if (!open) return;
        if (audible) { silence = 0; voiced++; }
        else silence++;
        if ((!push && silence >= 28) || frames.Count >= 1500) Finish();
    }
}

internal sealed class Microphone : IDisposable
{
    public const int DataMessage = 0x3C0;
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    private struct Format
    {
        public ushort Tag, Channels;
        public uint SampleRate, ByteRate;
        public ushort Align, Bits, Extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Header
    {
        public IntPtr Buffer;
        public uint Size, Used;
        public UIntPtr User;
        public uint Flags, Loops;
        public IntPtr Next;
        public UIntPtr Reserved;
    }
    [DllImport("winmm.dll")] private static extern uint waveInOpen(out IntPtr h, uint id, ref Format format, IntPtr callback, UIntPtr instance, uint flags);
    [DllImport("winmm.dll")] private static extern uint waveInPrepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] private static extern uint waveInUnprepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] private static extern uint waveInAddBuffer(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] private static extern uint waveInStart(IntPtr h);
    [DllImport("winmm.dll")] private static extern uint waveInReset(IntPtr h);
    [DllImport("winmm.dll")] private static extern uint waveInClose(IntPtr h);
    private IntPtr handle;
    private readonly Dictionary<IntPtr, IntPtr> memory = [];
    private static readonly int Size = Marshal.SizeOf<Header>();
    public bool Active => handle != IntPtr.Zero;
    private static void Check(uint code)
    {
        if (code != 0) throw new InvalidOperationException("Vérifie ton micro et les permissions audio de Windows.");
    }
    public void Open(IntPtr window)
    {
        if (Active) return;
        Format format = new() { Tag = 1, Channels = 1, SampleRate = 16000, ByteRate = 32000, Bits = 16, Align = 2 };
        Check(waveInOpen(out var h, uint.MaxValue, ref format, window, UIntPtr.Zero, 0x10000));
        handle = h;
        try
        {
            for (var n = 0; n < 12; n++)
            {
                var address = Marshal.AllocHGlobal(Size);
                var buffer = Marshal.AllocHGlobal(640);
                memory[address] = buffer;
                Marshal.StructureToPtr(new Header { Size = 640, Buffer = buffer }, address, false);
                Check(waveInPrepareHeader(h, address, Size));
                Check(waveInAddBuffer(h, address, Size));
            }
            Check(waveInStart(h));
        }
        catch { Dispose(); throw; }
    }
    public byte[]? Take(IntPtr device, IntPtr address)
    {
        if (!Active || device != handle || !memory.TryGetValue(address, out var buffer)) return null;
        var header = Marshal.PtrToStructure<Header>(address);
        if ((header.Flags & 1) == 0) return null;
        var frame = header.Used == 640 ? new byte[640] : null;
        if (frame != null) Marshal.Copy(buffer, frame, 0, frame.Length);
        Check(waveInAddBuffer(handle, address, Size));
        return frame;
    }
    public void Dispose()
    {
        if (!Active) return;
        var h = handle;
        handle = IntPtr.Zero;
        waveInReset(h);
        foreach (var pair in memory)
        {
            if (waveInUnprepareHeader(h, pair.Key, Size) != 0) continue;
            Marshal.FreeHGlobal(pair.Value);
            Marshal.FreeHGlobal(pair.Key);
        }
        memory.Clear();
        waveInClose(h);
    }
}
internal sealed class Speaker
{
    private SoundPlayer? active;
    public void Stop() => active?.Stop();
    public async Task Play(byte[] audio, CancellationToken token)
    {
        token.ThrowIfCancellationRequested();
        using var source = new MemoryStream(audio);
        using var player = new SoundPlayer(source);
        active = player;
        using var registration = token.Register(player.Stop);
        try { await Task.Run(() => { token.ThrowIfCancellationRequested(); player.PlaySync(); }, token); }
        finally { if (active == player) active = null; }
    }
}
