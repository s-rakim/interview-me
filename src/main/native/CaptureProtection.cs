// Process-wide capture exclusion for InterviewMe's Windows windows.
// Build with scripts/build-capture-protection.ps1. No third-party dependencies.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class CaptureProtection
{
    private const uint WdaExcludeFromCapture = 0x11;
    private const uint EventObjectCreate = 0x8000;
    private const uint EventObjectDestroy = 0x8001;
    private const uint EventObjectShow = 0x8003;
    private const int ObjIdWindow = 0;
    private const int GwlpExStyle = -20;
    private const int WsExToolWindow = 0x00000080;
    private const int WsExAppWindow = 0x00040000;
    private const uint SwpNoSize = 0x0001;
    private const uint SwpNoMove = 0x0002;
    private const uint SwpNoZOrder = 0x0004;
    private const uint SwpNoActivate = 0x0010;
    private const uint SwpFrameChanged = 0x0020;

    private static readonly object Sync = new object();
    private static readonly Dictionary<IntPtr, uint> OriginalAffinity = new Dictionary<IntPtr, uint>();
    private static readonly HashSet<IntPtr> ToolWindows = new HashSet<IntPtr>();
    private static readonly NativeMethods.WinEventDelegate WindowEventCallback = OnWindowEvent;
    private static uint targetPid;
    private static bool enabled;
    private static IntPtr createShowHook;
    private static IntPtr destroyHook;
    private static SynchronizationContext mainContext;

    private static int Main(string[] args)
    {
        if (args.Length != 2 || args[0] != "--pid" ||
            !uint.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out targetPid) || targetPid == 0)
        {
            Console.Error.WriteLine("Usage: CaptureProtection.exe --pid <electron-pid>");
            return 2;
        }

        Console.OutputEncoding = Encoding.UTF8;
        mainContext = new WindowsFormsSynchronizationContext();
        SynchronizationContext.SetSynchronizationContext(mainContext);

        createShowHook = NativeMethods.SetWinEventHook(EventObjectCreate, EventObjectShow, IntPtr.Zero,
            WindowEventCallback, 0, 0, NativeMethods.WineventOutOfContext);
        destroyHook = NativeMethods.SetWinEventHook(EventObjectDestroy, EventObjectDestroy, IntPtr.Zero,
            WindowEventCallback, 0, 0, NativeMethods.WineventOutOfContext);
        if (createShowHook == IntPtr.Zero || destroyHook == IntPtr.Zero)
        {
            Report("hook-error", new Win32Exception(Marshal.GetLastWin32Error()).Message);
            Cleanup();
            return 1;
        }

        var parent = Process.GetProcessById((int)targetPid);
        var parentWatcher = new Thread(() =>
        {
            try { parent.WaitForExit(); } catch { }
            try { mainContext.Post(_ => Application.ExitThread(), null); } catch { }
        }) { IsBackground = true, Name = "Electron process watcher" };
        parentWatcher.Start();

        var input = new Thread(ReadCommands) { IsBackground = true, Name = "Protection command reader" };
        input.Start();

        // Hook first, then enumerate: windows created in between are delivered to the hook.
        NativeMethods.EnumWindows((hwnd, _) =>
        {
            Protect(hwnd);
            return true;
        }, IntPtr.Zero);
        Report("ready", string.Format(CultureInfo.InvariantCulture,
            "Watching PID {0}; existing windows enumerated", targetPid));
        Application.Run();
        Cleanup();
        return 0;
    }

    private static void ReadCommands()
    {
        try
        {
            string line;
            while ((line = Console.In.ReadLine()) != null)
            {
                var captured = line;
                mainContext.Post(_ => Execute(captured), null);
            }
        }
        catch (Exception ex)
        {
            Report("input-error", ex.Message);
        }
        try { mainContext.Post(_ => Application.ExitThread(), null); } catch { }
    }

    private static void Execute(string line)
    {
        // Small, allocation-light line protocol. Values are restricted to decimal/hex window handles.
        var parts = (line ?? string.Empty).Trim().Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) return;
        IntPtr toolWindow;
        IntPtr focusWindow;
        try
        {
            switch (parts[0])
            {
                case "enable":
                    SetEnabled(parts.Length == 2 && parts[1] == "1");
                    break;
                case "tool-window":
                    if (parts.Length == 2 && TryParseWindow(parts[1], out toolWindow) && Owns(toolWindow))
                    {
                        lock (Sync) ToolWindows.Add(toolWindow);
                        ApplyToolWindowStyle(toolWindow);
                        Protect(toolWindow);
                    }
                    break;
                case "focus":
                    if (parts.Length == 2 && TryParseWindow(parts[1], out focusWindow)) FocusWindow(focusWindow);
                    break;
                case "stop":
                    Application.ExitThread();
                    break;
            }
        }
        catch (Exception ex)
        {
            Report("command-error", ex.Message);
        }
    }

    private static bool TryParseWindow(string text, out IntPtr hwnd)
    {
        hwnd = IntPtr.Zero;
        ulong value;
        if (text.StartsWith("0x", StringComparison.OrdinalIgnoreCase))
            value = Convert.ToUInt64(text.Substring(2), 16);
        else
            value = Convert.ToUInt64(text, CultureInfo.InvariantCulture);
        if (IntPtr.Size == 4 && value > uint.MaxValue) return false;
        hwnd = new IntPtr(unchecked((long)value));
        return hwnd != IntPtr.Zero;
    }

    private static void SetEnabled(bool value)
    {
        lock (Sync)
        {
            if (enabled == value) return;
            enabled = value;
            if (!enabled)
            {
                foreach (var pair in OriginalAffinity)
                {
                    if (Owns(pair.Key)) NativeMethods.SetWindowDisplayAffinity(pair.Key, pair.Value);
                }
                OriginalAffinity.Clear();
            }
        }
        if (enabled)
        {
            NativeMethods.EnumWindows((hwnd, _) => { Protect(hwnd); return true; }, IntPtr.Zero);
        }
        Report(enabled ? "enabled" : "disabled", enabled ? "Capture exclusion enabled" : "Previous affinities restored");
    }

    private static void OnWindowEvent(IntPtr hook, uint eventType, IntPtr hwnd, int idObject,
        int idChild, uint eventThread, uint eventTime)
    {
        if (idObject != ObjIdWindow || idChild != 0 || hwnd == IntPtr.Zero) return;
        if (eventType == EventObjectDestroy)
        {
            lock (Sync)
            {
                OriginalAffinity.Remove(hwnd);
                ToolWindows.Remove(hwnd);
            }
            return;
        }
        if (eventType == EventObjectCreate || eventType == EventObjectShow) Protect(hwnd);
    }

    private static bool Owns(IntPtr hwnd)
    {
        if (hwnd == IntPtr.Zero || !NativeMethods.IsWindow(hwnd)) return false;
        uint pid;
        NativeMethods.GetWindowThreadProcessId(hwnd, out pid);
        return pid == targetPid && NativeMethods.GetAncestor(hwnd, NativeMethods.GaRoot) == hwnd;
    }

    private static void Protect(IntPtr hwnd)
    {
        bool shouldProtect;
        lock (Sync) shouldProtect = enabled && Owns(hwnd) && NativeMethods.IsWindowVisible(hwnd);
        if (!shouldProtect) return;

        uint original;
        uint actual;
        ApplyToolWindowStyle(hwnd);
        lock (Sync)
        {
            if (!OriginalAffinity.ContainsKey(hwnd) && NativeMethods.GetWindowDisplayAffinity(hwnd, out original))
                OriginalAffinity.Add(hwnd, original);
        }
        if (!NativeMethods.SetWindowDisplayAffinity(hwnd, WdaExcludeFromCapture))
        {
            var error = Marshal.GetLastWin32Error();
            if (NativeMethods.IsWindow(hwnd))
                Report("affinity-error", string.Format(CultureInfo.InvariantCulture,
                    "0x{0:X}: {1} ({2})", hwnd.ToInt64(), new Win32Exception(error).Message, error));
            return;
        }
        if (NativeMethods.GetWindowDisplayAffinity(hwnd, out actual) && actual == WdaExcludeFromCapture)
            Report("protected", "0x" + hwnd.ToInt64().ToString("X", CultureInfo.InvariantCulture));
    }

    private static void ApplyToolWindowStyle(IntPtr hwnd)
    {
        bool toolWindow;
        lock (Sync) toolWindow = ToolWindows.Contains(hwnd) && Owns(hwnd) && NativeMethods.IsWindowVisible(hwnd);
        if (!toolWindow) return;
        var style = NativeMethods.GetWindowLongPtr(hwnd, GwlpExStyle).ToInt64();
        var desired = (style | WsExToolWindow) & ~WsExAppWindow;
        if (desired == style) return;
        NativeMethods.SetWindowLongPtr(hwnd, GwlpExStyle, new IntPtr(desired));
        NativeMethods.SetWindowPos(hwnd, IntPtr.Zero, 0, 0, 0, 0,
            SwpNoSize | SwpNoMove | SwpNoZOrder | SwpNoActivate | SwpFrameChanged);
        Report("tool-window", "0x" + hwnd.ToInt64().ToString("X", CultureInfo.InvariantCulture));
    }

    private static void FocusWindow(IntPtr hwnd)
    {
        if (!Owns(hwnd)) return;
        var foreground = NativeMethods.GetForegroundWindow();
        var currentThread = NativeMethods.GetCurrentThreadId();
        uint ignoredPid;
        var targetThread = NativeMethods.GetWindowThreadProcessId(hwnd, out ignoredPid);
        var foregroundThread = foreground == IntPtr.Zero ? 0 : NativeMethods.GetWindowThreadProcessId(foreground, out ignoredPid);
        var attachedTarget = false;
        var attachedForeground = false;
        try
        {
            if (targetThread != currentThread) attachedTarget = NativeMethods.AttachThreadInput(currentThread, targetThread, true);
            if (foregroundThread != 0 && foregroundThread != currentThread && foregroundThread != targetThread)
                attachedForeground = NativeMethods.AttachThreadInput(currentThread, foregroundThread, true);
            NativeMethods.BringWindowToTop(hwnd);
            var ok = NativeMethods.SetForegroundWindow(hwnd);
            if (!ok) Report("focus-error", new Win32Exception(Marshal.GetLastWin32Error()).Message);
            else Report("focused", "0x" + hwnd.ToInt64().ToString("X", CultureInfo.InvariantCulture));
        }
        finally
        {
            if (attachedForeground) NativeMethods.AttachThreadInput(currentThread, foregroundThread, false);
            if (attachedTarget) NativeMethods.AttachThreadInput(currentThread, targetThread, false);
        }
    }

    private static void Cleanup()
    {
        if (createShowHook != IntPtr.Zero) NativeMethods.UnhookWinEvent(createShowHook);
        if (destroyHook != IntPtr.Zero) NativeMethods.UnhookWinEvent(destroyHook);
        createShowHook = destroyHook = IntPtr.Zero;
        lock (Sync)
        {
            foreach (var pair in OriginalAffinity)
            {
                if (Owns(pair.Key)) NativeMethods.SetWindowDisplayAffinity(pair.Key, pair.Value);
            }
            OriginalAffinity.Clear();
            ToolWindows.Clear();
        }
    }

    private static void Report(string kind, string message)
    {
        var text = (message ?? string.Empty).Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
        Console.WriteLine("{\"type\":\"" + kind + "\",\"message\":\"" + text + "\"}");
        Console.Out.Flush();
    }

    private static class NativeMethods
    {
        public const uint WineventOutOfContext = 0x0000;
        public const uint GaRoot = 2;
        public delegate void WinEventDelegate(IntPtr hook, uint eventType, IntPtr hwnd, int idObject,
            int idChild, uint eventThread, uint eventTime);
        public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern IntPtr SetWinEventHook(uint eventMin, uint eventMax, IntPtr module,
            WinEventDelegate callback, uint processId, uint threadId, uint flags);
        [DllImport("user32.dll")]
        public static extern bool UnhookWinEvent(IntPtr hook);
        [DllImport("user32.dll")]
        public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
        [DllImport("user32.dll")]
        public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")]
        public static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")]
        public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetWindowDisplayAffinity(IntPtr hwnd, uint affinity);
        [DllImport("user32.dll")]
        public static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]
        public static extern uint GetCurrentThreadId();
        [DllImport("user32.dll")]
        public static extern bool AttachThreadInput(uint attach, uint attachTo, bool attachInput);
        [DllImport("user32.dll")]
        public static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetForegroundWindow(IntPtr hwnd);

        public static IntPtr GetWindowLongPtr(IntPtr hwnd, int index)
        {
            return IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, index) : new IntPtr(GetWindowLong32(hwnd, index));
        }
        public static IntPtr SetWindowLongPtr(IntPtr hwnd, int index, IntPtr value)
        {
            return IntPtr.Size == 8 ? SetWindowLongPtr64(hwnd, index, value) : new IntPtr(SetWindowLong32(hwnd, index, value.ToInt32()));
        }
        [DllImport("user32.dll", EntryPoint = "GetWindowLong", SetLastError = true)]
        private static extern int GetWindowLong32(IntPtr hwnd, int index);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr", SetLastError = true)]
        private static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);
        [DllImport("user32.dll", EntryPoint = "SetWindowLong", SetLastError = true)]
        private static extern int SetWindowLong32(IntPtr hwnd, int index, int value);
        [DllImport("user32.dll", EntryPoint = "SetWindowLongPtr", SetLastError = true)]
        private static extern IntPtr SetWindowLongPtr64(IntPtr hwnd, int index, IntPtr value);
    }
}
