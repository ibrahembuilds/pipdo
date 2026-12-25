// What the Start menu opens: brings the Pipdo window forward, or starts the app server.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

static class Pipdo {
    delegate bool Visitor(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor callback, IntPtr value);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);

    /** The Pipdo window seen last. */
    public static IntPtr Last;

    public static bool FocusWindow(bool justLook = false) {
        bool found = false;
        EnumWindows((h, unused) => {
            if (!IsWindowVisible(h)) return true;
            var title = new StringBuilder(256);
            GetWindowText(h, title, title.Capacity);
            if (title.ToString() != "Pipdo" && !title.ToString().EndsWith(" \u00b7 Pipdo")) return true;
            int pid;
            GetWindowThreadProcessId(h, out pid);
            try { using (var p = Process.GetProcessById(pid)) if (p.ProcessName != "msedge") return true; }
            catch { return true; }
            found = true;
            Last = h;
            if (justLook) return false;
            if (IsIconic(h)) ShowWindowAsync(h, 9);
            SetForegroundWindow(h);
            return false;
        }, IntPtr.Zero);
        return found;
    }

    /**
     * Waits until the app server ends. The server can miss that its window closed (when an Edge that was still open
     * took the window over), and would then run on unseen. So look after the window here: open a new one when you
     * click Pipdo again, and stop when there has been none for a while.
     */
    static bool Watch(Process server, EventWaitHandle asked, bool seen) {
        int gone = 0;
        using (var ended = new ManualResetEvent(false)) {
            ended.SafeWaitHandle = new SafeWaitHandle(server.Handle, false);
            var either = new WaitHandle[] { ended, asked };
            for (;;) {
                int what = WaitHandle.WaitAny(either, 1000);
                if (what == 0) return gone < 10;
                // The page can have another title for a moment, so the window itself counts too.
                if (FocusWindow(what != 1) || (Last != IntPtr.Zero && IsWindow(Last) && IsWindowVisible(Last))) { seen = true; gone = 0; continue; }
                if (what == 1) { Tell(server, "open"); gone = -10; continue; }
                if (!seen) continue;
                gone++;
                if (gone == 10) Tell(server, null);
                if (gone == 20) try { server.Kill(); } catch { }
            }
        }
    }

    /** One line for the app server, or null to stop it. */
    static void Tell(Process server, string line) {
        try { if (line == null) server.StandardInput.Close(); else { server.StandardInput.WriteLine(line); server.StandardInput.Flush(); } } catch { }
    }

    [STAThread]
    static int Main(string[] args) {
        try {
            // --quiet: Windows started it when you signed in. The window waits on the taskbar.
            bool quiet = Array.IndexOf(args, "--quiet") >= 0;
            if (FocusWindow(quiet)) return 0;
            bool first;
            using (var asked = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\PipdoDesktopOpen"))
            using (var mutex = new Mutex(true, @"Local\PipdoDesktop", out first)) {
                if (!first && quiet) return 0;
                // Pipdo is starting, running without a window, or still closing. In that order: wait, ask for a window, take over.
                for (int i = 0; !first; i++) {
                    if (FocusWindow()) return 0;
                    if (i == 2) asked.Set();
                    if (i == 300) throw new Exception("Pipdo is already running, but its window doesn't open. Restart your PC, then open Pipdo again.");
                    try { first = mutex.WaitOne(100); } catch (AbandonedMutexException) { first = true; }
                }
                asked.Reset();
#if PORTABLE
                string root = AppDomain.CurrentDomain.BaseDirectory, entry = @"services\app-server\src\launch.js";
                string node = Path.Combine(root, "runtime", "node.exe");
                if (!File.Exists(node)) throw new Exception("Extract the complete Pipdo ZIP before opening Pipdo.exe.");
                if (!File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe")) &&
                    !File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe")) &&
                    !File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\Edge\Application\msedge.exe")))
                    throw new Exception("Install Microsoft Edge to open Pipdo.");
#else
                string node = "node.exe", entry = @"services\app-server\src\launch.ts";
                string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"..\.."));
#endif
                var info = new ProcessStartInfo(node, entry + " --launcher" + (quiet ? " --quiet" : "")) {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true
                };
                AppWindow.SetCurrentProcessExplicitAppUserModelID(AppWindow.Id);
                using (var server = Process.Start(info)) {
                    var window = new AppWindow(server);
                    if (quiet) for (int i = 0; i < 150 && !server.HasExited && !window.Named(); i++) Thread.Sleep(200);
                    else using (var starting = new Starting(server, window, Path.Combine(root, @"apps\desktop\public\pipdo.ico"))) Application.Run(starting);
                    if (Watch(server, asked, window.Exists) && server.ExitCode != 0) throw new Exception("Pipdo could not start. Try opening it again. If it keeps happening, restart your PC or install Pipdo again from pipdo.site.");
                }
            }
            return 0;
        } catch (Exception e) {
            MessageBox.Show(e.Message, "Pipdo", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}

/** The window the app server opened: found by its process, before it has a name. */
class AppWindow {
    public const string Id = "Pipdo.Desktop";
    [DllImport("shell32.dll", CharSet=CharSet.Unicode, PreserveSig=false)] public static extern void SetCurrentProcessExplicitAppUserModelID(string id);
    [DllImport("shell32.dll")] static extern int SHGetPropertyStoreForWindow(IntPtr window, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore store);
    delegate bool Visitor(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor callback, IntPtr value);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
    struct Entry {
        public uint Size, Usage, Pid; public IntPtr Heap; public uint Module, Threads, Parent; public int Priority; public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string Name;
    }
    [StructLayout(LayoutKind.Sequential)] struct Key { public Guid Format; public int Id; }
    [StructLayout(LayoutKind.Sequential)] struct Value { public ushort Type, A, B, C; public IntPtr Text, More; }
    [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IPropertyStore {
        void GetCount(out uint count);
        void GetAt(uint index, out Key key);
        void GetValue(ref Key key, out Value value);
        void SetValue(ref Key key, ref Value value);
        void Commit();
    }

    readonly int server;
    int browser;
    IntPtr window;
    bool hidden, adopted;

    public AppWindow(Process p) { server = p.Id; }

    int Browser() {
        if (browser != 0) return browser;
        IntPtr all = CreateToolhelp32Snapshot(2, 0);
        try {
            var e = new Entry(); e.Size = (uint)Marshal.SizeOf(typeof(Entry));
            for (bool more = Process32FirstW(all, ref e); more; more = Process32NextW(all, ref e))
                if (e.Parent == server && string.Equals(e.Name, "msedge.exe", StringComparison.OrdinalIgnoreCase)) return browser = (int)e.Pid;
        } finally { CloseHandle(all); }
        return 0;
    }

    static string Text(IntPtr h) { var s = new StringBuilder(256); GetWindowText(h, s, s.Capacity); return s.ToString(); }

    bool Find() {
        if (window != IntPtr.Zero) return true;
        int pid = Browser();
        if (pid != 0) EnumWindows((h, unused) => {
            int owner;
            GetWindowThreadProcessId(h, out owner);
            if (owner != pid || !IsWindowVisible(h)) return true;
            var name = new StringBuilder(64);
            GetClassName(h, name, name.Capacity);
            if (name.ToString() != "Chrome_WidgetWin_1" || Text(h).Length == 0) return true;
            window = h;
            return false;
        }, IntPtr.Zero);
        // An Edge that was still open can take the window over. There was no Pipdo window before, so this one is it.
        if (window == IntPtr.Zero && Pipdo.FocusWindow(true)) window = Pipdo.Last;
        return window != IntPtr.Zero;
    }

    /** Is it there with its real name? Then it also gets its own place on the taskbar. */
    public bool Named() {
        if (!Find()) return false;
        if (!adopted) { adopted = true; try { Adopt(); } catch { } }
        string title = Text(window);
        return title == "Pipdo" || title.EndsWith(" \u00b7 Pipdo");
    }

    /** Until the page is there, the window is called 127.0.0.1: keep it out of sight. */
    public void Hide() { if (!hidden && window != IntPtr.Zero) { hidden = true; ShowWindow(window, 0); } }

    public void Show() {
        if (window == IntPtr.Zero) return;
        if (hidden) { hidden = false; ShowWindow(window, 5); }
        SetForegroundWindow(window);
    }

    public bool Exists { get { return window != IntPtr.Zero; } }

    void Adopt() {
        var iid = typeof(IPropertyStore).GUID;
        IPropertyStore store;
        if (SHGetPropertyStoreForWindow(window, ref iid, out store) != 0) return;
        string exe = Application.ExecutablePath;
        // The taskbar reads the others when the ID arrives, so the ID comes last.
        Set(store, 2, "\"" + exe + "\"");
        Set(store, 3, exe + ",0");
        Set(store, 4, "Pipdo");
        Set(store, 5, Id);
        store.Commit();
        Marshal.ReleaseComObject(store);
    }

    static void Set(IPropertyStore store, int id, string text) {
        var key = new Key { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = id };
        var value = new Value { Type = 31, Text = Marshal.StringToCoTaskMemUni(text) };
        try { store.SetValue(ref key, ref value); } finally { Marshal.FreeCoTaskMem(value.Text); }
    }
}

/** What you see at once, until the real window is ready. */
class Starting : Form {
    [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
    readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 30 };
    readonly Stopwatch clock = Stopwatch.StartNew();
    readonly float scale;
    readonly Bitmap logo;
    long seen = -1;

    public Starting(Process server, AppWindow window, string icon) {
        SetProcessDPIAware();
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) scale = g.DpiX / 96f;
        Text = "Pipdo";
        FormBorderStyle = FormBorderStyle.None;
        StartPosition = FormStartPosition.CenterScreen;
        Size = new Size(S(340), S(200));
        BackColor = Color.FromArgb(248, 249, 255);
        DoubleBuffered = true;
        try { Icon = new Icon(icon, 32, 32); logo = new Icon(icon, 128, 128).ToBitmap(); } catch { }
        using (var p = Round(new RectangleF(0, 0, Width, Height), S(18))) Region = new Region(p);
        timer.Tick += (s, e) => {
            bool named = window.Named();
            if (!named && window.Exists) { window.Hide(); if (seen < 0) seen = clock.ElapsedMilliseconds; }
            // Never keep it hidden for long: a window with the wrong name is better than none.
            bool late = seen >= 0 && clock.ElapsedMilliseconds - seen > 6000;
            if (named || late || server.HasExited || clock.ElapsedMilliseconds > 40000) { timer.Stop(); window.Show(); Close(); return; }
            Invalidate();
        };
        timer.Start();
    }

    int S(float v) { return (int)Math.Round(v * scale); }

    static GraphicsPath Round(RectangleF r, float d) {
        var p = new GraphicsPath(); d *= 2;
        p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
        p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
        p.CloseFigure(); return p;
    }

    protected override void OnPaint(PaintEventArgs e) {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
        g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;
        if (logo != null) g.DrawImage(logo, new Rectangle((Width - S(68)) / 2, S(28), S(68), S(68)));
        using (var middle = new StringFormat { Alignment = StringAlignment.Center })
        using (var name = new Font("Segoe UI Semibold", 20 * scale, FontStyle.Regular, GraphicsUnit.Pixel))
        using (var ink = new SolidBrush(Color.FromArgb(24, 28, 58)))
            g.DrawString("Pipdo", name, ink, new RectangleF(0, S(104), Width, S(32)), middle);
        var track = new RectangleF(S(110), S(156), Width - S(220), S(4));
        using (var p = Round(track, S(2))) using (var b = new SolidBrush(Color.FromArgb(222, 226, 246))) g.FillPath(b, p);
        float part = track.Width * 0.35f, at = (float)(0.5 - 0.5 * Math.Cos(clock.ElapsedMilliseconds / 550.0)) * (track.Width - part);
        using (var p = Round(new RectangleF(track.X + at, track.Y, part, track.Height), S(2))) using (var b = new SolidBrush(Color.FromArgb(79, 70, 229))) g.FillPath(b, p);
    }
}
