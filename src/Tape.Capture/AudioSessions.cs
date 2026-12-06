using System.Runtime.InteropServices;

namespace Tape.Capture;

/// <summary>
/// Which processes currently have an ACTIVE audio session on any active render device.
/// Used to pick the browser root that is actually playing (Chrome can have several roots).
/// </summary>
internal static class AudioSessions
{
    private const int eRender = 0;
    private const int DEVICE_STATE_ACTIVE = 1;
    private const int CLSCTX_ALL = 0x17;
    private const int AudioSessionStateActive = 1;

    private static readonly Guid CLSID_MMDeviceEnumerator = new("BCDE0395-E52F-467C-8E3D-C4579291692E");
    private static readonly Guid IID_IAudioSessionManager2 = new("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F");

    /// <summary>PIDs that currently own an active Windows audio session (used to mark which browser root is playing).</summary>
    public static HashSet<uint> ActivePids()
    {
        var pids = new HashSet<uint>();
        try
        {
            var type = Type.GetTypeFromCLSID(CLSID_MMDeviceEnumerator)!;
            var en = (IMMDeviceEnumerator)Activator.CreateInstance(type)!;
            if (en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE, out var coll) < 0) return pids;
            coll.GetCount(out uint n);
            for (uint i = 0; i < n; i++)
            {
                if (coll.Item(i, out var dev) < 0) continue;
                var iid = IID_IAudioSessionManager2;
                if (dev.Activate(ref iid, CLSCTX_ALL, IntPtr.Zero, out object o) < 0) continue;
                var mgr = (IAudioSessionManager2)o;
                if (mgr.GetSessionEnumerator(out var sessions) < 0) continue;
                sessions.GetCount(out int count);
                for (int s = 0; s < count; s++)
                {
                    if (sessions.GetSession(s, out var ctl) < 0) continue;
                    var ctl2 = (IAudioSessionControl2)ctl;
                    if (ctl2.GetState(out int state) >= 0 && state == AudioSessionStateActive
                        && ctl2.GetProcessId(out uint pid) >= 0 && pid != 0)
                        pids.Add(pid);
                }
            }
        }
        catch (Exception ex)
        {
            Log.Warn("session enum failed: " + ex.Message);
        }
        return pids;
    }

    [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceEnumerator
    {
        [PreserveSig] int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection devices);
        // remaining methods unused
    }

    [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDeviceCollection
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int Item(uint index, out IMMDevice device);
    }

    [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IMMDevice
    {
        [PreserveSig] int Activate(ref Guid iid, int clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    }

    [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionManager2
    {
        [PreserveSig] int GetAudioSessionControl(IntPtr a, uint b, IntPtr c);
        [PreserveSig] int GetSimpleAudioVolume(IntPtr a, uint b, IntPtr c);
        [PreserveSig] int GetSessionEnumerator(out IAudioSessionEnumerator sessionEnum);
    }

    [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionEnumerator
    {
        [PreserveSig] int GetCount(out int count);
        [PreserveSig] int GetSession(int index, [MarshalAs(UnmanagedType.IUnknown)] out object session);
    }

    [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IAudioSessionControl2
    {
        // IAudioSessionControl
        [PreserveSig] int GetState(out int state);
        [PreserveSig] int GetDisplayName(out IntPtr name);
        [PreserveSig] int SetDisplayName(IntPtr a, IntPtr b);
        [PreserveSig] int GetIconPath(out IntPtr path);
        [PreserveSig] int SetIconPath(IntPtr a, IntPtr b);
        [PreserveSig] int GetGroupingParam(out Guid g);
        [PreserveSig] int SetGroupingParam(IntPtr a, IntPtr b);
        [PreserveSig] int RegisterAudioSessionNotification(IntPtr a);
        [PreserveSig] int UnregisterAudioSessionNotification(IntPtr a);
        // IAudioSessionControl2
        [PreserveSig] int GetSessionIdentifier(out IntPtr id);
        [PreserveSig] int GetSessionInstanceIdentifier(out IntPtr id);
        [PreserveSig] int GetProcessId(out uint pid);
    }
}
