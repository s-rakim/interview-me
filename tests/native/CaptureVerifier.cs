// Native Windows capture verifier used only by tests/verify-capture.js.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class CaptureVerifier
{
    private static int Main(string[] args)
    {
        if (args.Length == 0) return 2;
        try
        {
            if (args[0] == "fixture") return RunFixture(args);
            if (args[0] == "capture") return RunCapture(args);
            if (args[0] == "inspect") return RunInspect(args);
            if (args[0] == "close-dialogs") return CloseDialogs(args);
            Console.Error.WriteLine("Unknown mode: " + args[0]);
            return 2;
        }
        catch (Exception ex)
        {
            Report("capture-error", ex.Message);
            Console.Error.WriteLine(ex);
            return 1;
        }
    }

    private static string Option(string[] args, string name, string fallback)
    {
        for (var i = 1; i < args.Length - 1; i++) if (args[i] == name) return args[i + 1];
        return fallback;
    }

    private static int[] Numbers(string value)
    {
        var parts = value.Split(',');
        var result = new int[parts.Length];
        for (var i = 0; i < parts.Length; i++) result[i] = int.Parse(parts[i], CultureInfo.InvariantCulture);
        return result;
    }

    private static int RunFixture(string[] args)
    {
        var rect = Numbers(Option(args, "--rect", "40,120,360,240"));
        var rgb = Numbers(Option(args, "--color", "0,255,64"));
        var stealFocus = Option(args, "--steal-focus", "0") == "1";
        var form = new Form
        {
            Left = rect[0], Top = rect[1], Width = rect[2], Height = rect[3],
            BackColor = Color.FromArgb(rgb[0], rgb[1], rgb[2]),
            FormBorderStyle = FormBorderStyle.None,
            StartPosition = FormStartPosition.Manual,
            ShowInTaskbar = false,
            TopMost = true,
            Text = "InterviewMe unprotected capture control"
        };
        form.Shown += delegate
        {
            Report("fixture", string.Format(CultureInfo.InvariantCulture,
                "{{\"handle\":\"0x{0:X}\",\"x\":{1},\"y\":{2},\"width\":{3},\"height\":{4}}}",
                form.Handle.ToInt64(), form.Left, form.Top, form.Width, form.Height));
            if (stealFocus)
            {
                var thief = new System.Windows.Forms.Timer { Interval = 100 };
                thief.Tick += delegate
                {
                    Native.SetForegroundWindow(form.Handle);
                    Native.BringWindowToTop(form.Handle);
                };
                thief.Start();
            }
        };
        var input = new Thread(new ThreadStart(delegate
        {
            Console.In.ReadLine();
            try { form.Invoke(new Action(form.Close)); } catch { }
        })) { IsBackground = true };
        input.Start();
        Application.Run(form);
        return 0;
    }

    private static int RunInspect(string[] args)
    {
        var pid = uint.Parse(Option(args, "--pid", "0"), CultureInfo.InvariantCulture);
        var rows = new List<string>();
        Native.EnumWindows(delegate(IntPtr hwnd, IntPtr param)
        {
            uint owner;
            Native.GetWindowThreadProcessId(hwnd, out owner);
            if (owner != pid || Native.GetAncestor(hwnd, Native.GaRoot) != hwnd) return true;
            uint affinity = 0;
            var affinityRead = Native.GetWindowDisplayAffinity(hwnd, out affinity);
            var className = new StringBuilder(256);
            Native.GetClassName(hwnd, className, className.Capacity);
            Native.Rect bounds;
            Native.GetWindowRect(hwnd, out bounds);
            rows.Add(string.Format(CultureInfo.InvariantCulture,
                "{{\"handle\":\"0x{0:X}\",\"class\":\"{1}\",\"affinityRead\":{2},\"affinity\":{3},\"exStyle\":\"0x{4:X}\",\"visible\":{5},\"rect\":[{6},{7},{8},{9}]}}",
                hwnd.ToInt64(), Escape(className.ToString()), affinityRead ? "true" : "false", affinity,
                Native.GetWindowLongPtr(hwnd, Native.GwlpExStyle).ToInt64() & 0xffffffffL,
                Native.IsWindowVisible(hwnd) ? "true" : "false", bounds.Left, bounds.Top,
                bounds.Right - bounds.Left, bounds.Bottom - bounds.Top));
            return true;
        }, IntPtr.Zero);
        Console.WriteLine("{\"type\":\"windows\",\"windows\":[" + string.Join(",", rows.ToArray()) + "]}");
        return 0;
    }

    private static int CloseDialogs(string[] args)
    {
        var pid = uint.Parse(Option(args, "--pid", "0"), CultureInfo.InvariantCulture);
        Native.EnumWindows(delegate(IntPtr hwnd, IntPtr param)
        {
            uint owner;
            Native.GetWindowThreadProcessId(hwnd, out owner);
            if (owner != pid) return true;
            var name = new StringBuilder(256);
            Native.GetClassName(hwnd, name, name.Capacity);
            if (name.ToString() == "#32770") Native.PostMessage(hwnd, Native.WmClose, IntPtr.Zero, IntPtr.Zero);
            return true;
        }, IntPtr.Zero);
        return 0;
    }

    private static int RunCapture(string[] args)
    {
        var method = Option(args, "--method", "");
        var output = Option(args, "--output", "capture.png");
        var bounds = Screen.PrimaryScreen.Bounds;
        Bitmap bitmap;
        if (method == "gdi") bitmap = CaptureGdi(bounds);
        else if (method == "dxgi") bitmap = CaptureDxgi(bounds);
        else throw new ArgumentException("Unknown capture method: " + method);
        using (bitmap)
        {
            bitmap.Save(output, ImageFormat.Png);
            var probes = new List<string>();
            for (var i = 1; i < args.Length - 1; i++)
            {
                if (args[i] != "--probe") continue;
                var fields = args[i + 1].Split(',');
                if (fields.Length != 8) throw new ArgumentException("Probe must be name,x,y,w,h,r,g,b");
                var x = int.Parse(fields[1], CultureInfo.InvariantCulture) - bounds.Left;
                var y = int.Parse(fields[2], CultureInfo.InvariantCulture) - bounds.Top;
                var w = int.Parse(fields[3], CultureInfo.InvariantCulture);
                var h = int.Parse(fields[4], CultureInfo.InvariantCulture);
                var expected = Color.FromArgb(int.Parse(fields[5], CultureInfo.InvariantCulture),
                    int.Parse(fields[6], CultureInfo.InvariantCulture), int.Parse(fields[7], CultureInfo.InvariantCulture));
                probes.Add(Probe(bitmap, fields[0], x, y, w, h, expected));
            }
            Console.WriteLine("{\"type\":\"capture\",\"method\":\"" + method + "\",\"width\":" +
                bitmap.Width.ToString(CultureInfo.InvariantCulture) + ",\"height\":" +
                bitmap.Height.ToString(CultureInfo.InvariantCulture) + ",\"probes\":[" + string.Join(",", probes.ToArray()) + "]}");
        }
        return 0;
    }

    private static string Probe(Bitmap bitmap, string name, int x, int y, int width, int height, Color expected)
    {
        var matched = 0L;
        var sampled = 0L;
        var nonBlack = 0L;
        var left = Math.Max(0, x);
        var top = Math.Max(0, y);
        var right = Math.Min(bitmap.Width, x + width);
        var bottom = Math.Min(bitmap.Height, y + height);
        var data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
        try
        {
            for (var py = top; py < bottom; py++)
            {
                for (var px = left; px < right; px++)
                {
                    var color = Color.FromArgb(Marshal.ReadInt32(data.Scan0, py * data.Stride + px * 4));
                    sampled++;
                    if (color.R > 8 || color.G > 8 || color.B > 8) nonBlack++;
                    if (Math.Abs(color.R - expected.R) <= 16 && Math.Abs(color.G - expected.G) <= 16 && Math.Abs(color.B - expected.B) <= 16) matched++;
                }
            }
        }
        finally { bitmap.UnlockBits(data); }
        return string.Format(CultureInfo.InvariantCulture,
            "{{\"name\":\"{0}\",\"samples\":{1},\"matchFraction\":{2},\"nonBlackFraction\":{3}}}",
            Escape(name), sampled, sampled == 0 ? 0 : (double)matched / sampled, sampled == 0 ? 0 : (double)nonBlack / sampled);
    }

    private static Bitmap CaptureGdi(Rectangle bounds)
    {
        var screen = Native.GetDC(IntPtr.Zero);
        var dc = Native.CreateCompatibleDC(screen);
        var handle = Native.CreateCompatibleBitmap(screen, bounds.Width, bounds.Height);
        var old = Native.SelectObject(dc, handle);
        try
        {
            if (!Native.BitBlt(dc, 0, 0, bounds.Width, bounds.Height, screen, bounds.Left, bounds.Top, Native.SrcCopy | Native.CaptureBlt))
                throw new Win32Exception(Marshal.GetLastWin32Error(), "GDI BitBlt failed");
            return Image.FromHbitmap(handle);
        }
        finally
        {
            Native.SelectObject(dc, old);
            Native.DeleteObject(handle);
            Native.DeleteDC(dc);
            Native.ReleaseDC(IntPtr.Zero, screen);
        }
    }

    private static Bitmap CaptureDxgi(Rectangle bounds)
    {
        Native.IDxgiDevice dxgiDevice = null;
        Native.IDxgiAdapter dxgiAdapter = null;
        var adapter = IntPtr.Zero;
        var output = IntPtr.Zero;
        var output1 = IntPtr.Zero;
        var device = IntPtr.Zero;
        var context = IntPtr.Zero;
        var duplication = IntPtr.Zero;
        var frameResource = IntPtr.Zero;
        var acquired = false;
        var mapped = false;
        try
        {
            var createResult = Native.D3D11CreateDevice(IntPtr.Zero, Native.DriverTypeHardware, IntPtr.Zero, Native.DeviceCreateBgraSupport,
                IntPtr.Zero, 0, 7, out device, IntPtr.Zero, out context);
            if (createResult < 0)
            {
                Report("capture-fallback", "Hardware D3D11 device unavailable; trying WARP");
                createResult = Native.D3D11CreateDevice(IntPtr.Zero, Native.DriverTypeWarp, IntPtr.Zero, Native.DeviceCreateBgraSupport,
                    IntPtr.Zero, 0, 7, out device, IntPtr.Zero, out context);
            }
            Check(createResult, "D3D11CreateDevice");
            dxgiDevice = (Native.IDxgiDevice)Marshal.GetTypedObjectForIUnknown(device, typeof(Native.IDxgiDevice));
            Check(dxgiDevice.GetAdapter(out adapter), "IDXGIDevice.GetAdapter");
            dxgiAdapter = (Native.IDxgiAdapter)Marshal.GetTypedObjectForIUnknown(adapter, typeof(Native.IDxgiAdapter));
            Check(dxgiAdapter.EnumOutputs(0u, out output), "EnumOutputs");
            Marshal.FinalReleaseComObject(dxgiDevice);
            dxgiDevice = null;
            Release(context);
            Release(device);
            context = IntPtr.Zero;
            device = IntPtr.Zero;
            Check(Native.D3D11CreateDevice(adapter, Native.DriverTypeUnknown, IntPtr.Zero, Native.DeviceCreateBgraSupport,
                IntPtr.Zero, 0, 7, out device, IntPtr.Zero, out context), "D3D11CreateDevice on output adapter");
            var outputGuid = Native.IidDxgiOutput1;
            Check(Marshal.QueryInterface(output, ref outputGuid, out output1), "IDXGIOutput1");
            var duplicateOutput = (Native.DuplicateOutputDelegate)Slot(output1, 22, typeof(Native.DuplicateOutputDelegate));
            Check(duplicateOutput(device, out duplication), "DuplicateOutput");
            Native.FrameInfo info;
            var acquire = (Native.AcquireNextFrameDelegate)Slot(duplication, 8, typeof(Native.AcquireNextFrameDelegate));
            Check(acquire(1000u, out info, out frameResource), "AcquireNextFrame (desktop duplication unsupported or timed out)");
            acquired = true;
            Native.MappedRect rect;
            var map = (Native.MapDesktopSurfaceDelegate)Slot(duplication, 12, typeof(Native.MapDesktopSurfaceDelegate));
            Check(map(0u, Native.MapRead, out rect), "MapDesktopSurface");
            mapped = true;
            var bitmap = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format32bppArgb);
            var data = bitmap.LockBits(new Rectangle(0, 0, bounds.Width, bounds.Height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
            try
            {
                for (var y = 0; y < bounds.Height; y++)
                    Native.CopyMemory(data.Scan0 + y * data.Stride, rect.Bits + y * rect.Pitch, (uint)Math.Min(data.Stride, rect.Pitch));
            }
            finally { bitmap.UnlockBits(data); }
            return bitmap;
        }
        finally
        {
            if (mapped)
            {
                var unmap = (Native.UnmapDesktopSurfaceDelegate)Slot(duplication, 13, typeof(Native.UnmapDesktopSurfaceDelegate));
                unmap(0u);
            }
            if (acquired)
            {
                var releaseFrame = (Native.ReleaseFrameDelegate)Slot(duplication, 14, typeof(Native.ReleaseFrameDelegate));
                releaseFrame();
            }
            Release(frameResource); Release(duplication); Release(context); Release(device); Release(output1); Release(output); Release(adapter);
            if (dxgiDevice != null) Marshal.FinalReleaseComObject(dxgiDevice);
            if (dxgiAdapter != null) Marshal.FinalReleaseComObject(dxgiAdapter);
        }
    }

    private static Delegate Slot(IntPtr instance, int slot, Type delegateType)
    {
        var vtable = Marshal.ReadIntPtr(instance);
        var function = Marshal.ReadIntPtr(vtable, slot * IntPtr.Size);
        return Marshal.GetDelegateForFunctionPointer(function, delegateType);
    }

    private static void Check(int hr, string operation)
    {
        if (hr < 0) throw new InvalidOperationException(string.Format(CultureInfo.InvariantCulture, "{0}: HRESULT 0x{1:X8}", operation, hr));
    }

    private static void Release(IntPtr value) { if (value != IntPtr.Zero) Marshal.Release(value); }
    private static string Escape(string value) { return (value ?? "").Replace("\\", "\\\\").Replace("\"", "\\\""); }

    private static void Report(string type, string message)
    {
        if (message.TrimStart().StartsWith("{")) Console.WriteLine("{\"type\":\"" + type + "\",\"detail\":" + message + "}");
        else Console.WriteLine("{\"type\":\"" + type + "\",\"message\":\"" + Escape(message) + "\"}");
        Console.Out.Flush();
    }

    private static class Native
    {
        public const int GaRoot = 2;
        public const int GwlpExStyle = -20;
        public const uint WmClose = 0x10;
        public const uint SrcCopy = 0x00CC0020;
        public const uint CaptureBlt = 0x40000000;
        public const uint DriverTypeUnknown = 0;
        public const uint DriverTypeHardware = 1;
        public const uint DriverTypeWarp = 4;
        public const uint DeviceCreateBgraSupport = 0x20;
        public const uint MapRead = 1;
        public static readonly Guid IidDxgiDevice = new Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c");
        public static readonly Guid IidDxgiOutput1 = new Guid("00cddea8-939b-4b83-a340-a685226666cc");
        public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr param);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int GetAdapterDelegate(out IntPtr adapter);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int EnumOutputsDelegate(uint index, out IntPtr output);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int DuplicateOutputDelegate(IntPtr device, out IntPtr duplication);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int AcquireNextFrameDelegate(uint timeout, out FrameInfo info, out IntPtr resource);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int MapDesktopSurfaceDelegate(uint flags, uint access, out MappedRect rect);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int UnmapDesktopSurfaceDelegate(uint flags);
        [UnmanagedFunctionPointer(CallingConvention.StdCall)] public delegate int ReleaseFrameDelegate();

        [ComImport, Guid("54ec77fa-1377-44e6-8c32-88fd5f44c84c"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IDxgiDevice
        {
            [PreserveSig] int SetPrivateData(ref Guid name, uint dataSize, IntPtr data);
            [PreserveSig] int SetPrivateDataInterface(ref Guid name, IntPtr unknown);
            [PreserveSig] int GetPrivateData(ref Guid name, ref uint dataSize, IntPtr data);
            [PreserveSig] int GetParent(ref Guid iid, out IntPtr parent);
            [PreserveSig] int GetAdapter(out IntPtr adapter);
        }

        [ComImport, Guid("2411e7e1-12ac-4ccf-bd14-9798e8534dc0"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        public interface IDxgiAdapter
        {
            [PreserveSig] int SetPrivateData(ref Guid name, uint dataSize, IntPtr data);
            [PreserveSig] int SetPrivateDataInterface(ref Guid name, IntPtr unknown);
            [PreserveSig] int GetPrivateData(ref Guid name, ref uint dataSize, IntPtr data);
            [PreserveSig] int GetParent(ref Guid iid, out IntPtr parent);
            [PreserveSig] int EnumOutputs(uint index, out IntPtr output);
        }

        [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)] public struct Point { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] public struct PointerPosition { public Point Position; public int Visible; }
        [StructLayout(LayoutKind.Sequential)] public struct PointerShape { public uint Type, Width, Height, Pitch; public Point HotSpot; }
        [StructLayout(LayoutKind.Sequential)] public struct FrameInfo
        {
            public long LastPresentTime, LastMouseUpdateTime;
            public uint AccumulatedFrames;
            public int RectsCoalesced, ProtectedContentMaskedOut;
            public PointerPosition PointerPosition;
            public uint TotalMetadataBufferSize;
            public PointerShape PointerShape;
        }
        [StructLayout(LayoutKind.Sequential)] public struct MappedRect { public int Pitch; public IntPtr Bits; }

        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc callback, IntPtr param);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
        [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
        [DllImport("user32.dll")] public static extern bool GetWindowDisplayAffinity(IntPtr hwnd, out uint affinity);
        [DllImport("user32.dll")] public static extern int GetClassName(IntPtr hwnd, StringBuilder name, int count);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wparam, IntPtr lparam);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr hwnd);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr hwnd, IntPtr dc);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleBitmap(IntPtr dc, int width, int height);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
        [DllImport("gdi32.dll")] public static extern bool BitBlt(IntPtr dest, int x, int y, int width, int height, IntPtr source, int srcX, int srcY, uint rop);
        [DllImport("dxgi.dll", SetLastError = true)] public static extern int CreateDXGIFactory1(ref Guid iid, out IntPtr factory);
        [DllImport("d3d11.dll")] public static extern int D3D11CreateDevice(IntPtr adapter, uint driverType, IntPtr software,
            uint flags, IntPtr featureLevels, uint featureLevelCount, uint sdkVersion, out IntPtr device,
            IntPtr selectedFeatureLevel, out IntPtr immediateContext);
        [DllImport("kernel32.dll", EntryPoint = "RtlMoveMemory")] public static extern void CopyMemory(IntPtr destination, IntPtr source, uint length);
        public static IntPtr GetWindowLongPtr(IntPtr hwnd, int index)
        {
            return IntPtr.Size == 8 ? GetWindowLongPtr64(hwnd, index) : new IntPtr(GetWindowLong32(hwnd, index));
        }
        [DllImport("user32.dll", EntryPoint = "GetWindowLong")] private static extern int GetWindowLong32(IntPtr hwnd, int index);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")] private static extern IntPtr GetWindowLong64Unused(IntPtr hwnd, int index);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongPtr")] private static extern IntPtr GetWindowLongPtr64(IntPtr hwnd, int index);
    }
}
