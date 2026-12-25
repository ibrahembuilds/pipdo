// cmj-helper: the Windows side of the Copy My Job screen agent.
//
// One long-running process. The app server writes one JSON command per line on stdin and
// reads one JSON reply per line on stdout ({"id":..,"ok":true,...}). Lines without an id are
// events: {"event":"stop"} when you press Esc twice or click Stop, {"event":"pause"} when you
// move your mouse while the agent is driving, {"event":"takeover"} when you click or type
// elsewhere, and {"event":"answer"} / {"event":"note"} when you answer it or tell it something
// in the answer box (typed, or spoken through Windows speech on this laptop).
//
// It sees the screen (capture, UI Automation elements, windows, app icons), acts (mouse and
// keyboard through SendInput, open apps), and shows a small status bar with a Stop button.
// Its own windows are hidden from screenshots. It never reads password fields and keeps
// nothing on disk.
//
// Built with the C# compiler that ships with Windows (.NET Framework 4, C# 5). No installs.

using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Speech.Recognition;
using System.Speech.Synthesis;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;
using System.Windows.Forms;

namespace CopyMyJob
{
    static class Program
    {
        // Marks input this helper injects, so the hooks can tell it from yours.
        public const long Magic = 0x434D4A;
        static readonly BlockingCollection<string> Out = new BlockingCollection<string>();
        static readonly object JsonLock = new object();
        static readonly JavaScriptSerializer Json = MakeJson();
        internal static Pill pill;
        internal static Ring ring;
        internal static Tag tag;
        internal static TalkBox talk;
        internal static VoiceBar bar;
        internal static LiveBar live;
        // Set only by the tests: a folder with say.wav to hear, where the bars are drawn to files instead of the screen.
        internal static readonly string TestDir = Environment.GetEnvironmentVariable("PIPDO_HELPER_TEST");
        // True while the answer box is open: your typing and clicks there are not a takeover.
        internal static volatile bool talking;

        static JavaScriptSerializer MakeJson()
        {
            var j = new JavaScriptSerializer();
            j.MaxJsonLength = int.MaxValue;
            j.RecursionLimit = 100;
            return j;
        }

        [STAThread]
        static int Main(string[] args)
        {
            // A small job that ends by itself: see once.cs.
            if (args.Length > 0) return Once.Run(args);
            try { Native.SetProcessDpiAwarenessContext(new IntPtr(-4)); }
            catch { try { Native.SetProcessDPIAware(); } catch { } }

            var stdout = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
            stdout.AutoFlush = true;
            var writer = new Thread(() =>
            {
                foreach (var line in Out.GetConsumingEnumerable())
                {
                    try { stdout.Write(line); stdout.Write('\n'); }
                    catch { Environment.Exit(0); }
                }
            });
            writer.IsBackground = true;
            writer.Start();

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            pill = new Pill();
            ring = new Ring();
            tag = new Tag();
            talk = new TalkBox();
            bar = new VoiceBar();
            live = new LiveBar();
            IntPtr h1 = pill.Handle, h2 = ring.Handle, h3 = tag.Handle, h4 = talk.Handle, h5 = bar.Handle, h6 = live.Handle; // create the windows on this (UI) thread
            Ear.Init();

            var reader = new Thread(ReadLoop);
            reader.IsBackground = true;
            reader.Start();
            Emit(D("event", "ready", "pid", Process.GetCurrentProcess().Id, "version", 1));
            Application.Run();
            return 0;
        }

        static void ReadLoop()
        {
            var stdin = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
            string line;
            while ((line = stdin.ReadLine()) != null)
            {
                line = line.Trim();
                if (line.Length == 0) continue;
                object id = null;
                try
                {
                    Dictionary<string, object> req;
                    lock (JsonLock) req = Json.DeserializeObject(line) as Dictionary<string, object>;
                    if (req == null) throw new ArgumentException("expected a JSON object");
                    req.TryGetValue("id", out id);
                    var res = Dispatch(Str(req, "cmd", ""), req) ?? new Dictionary<string, object>();
                    res["id"] = id;
                    res["ok"] = true;
                    Emit(res);
                }
                catch (Exception e)
                {
                    var inner = (e is TargetInvocationException && e.InnerException != null) ? e.InnerException : e;
                    Emit(D("id", id, "ok", false, "error", inner.Message, "kind", inner.GetType().Name));
                }
            }
            // stdin closed: the app is gone, so is the agent.
            try { OnUi(() => { Hooks.Arm(false, false); Application.ExitThread(); }); } catch { }
            Thread.Sleep(200);
            Environment.Exit(0);
        }

        static Dictionary<string, object> Dispatch(string cmd, Dictionary<string, object> a)
        {
            switch (cmd)
            {
                case "ping": return D("pid", Process.GetCurrentProcess().Id);
                case "session": return D("locked", Native.ScreenLocked(), "idleMs", Native.IdleMs());
                case "screens": return Screens();
                case "capture": return Capture(a);
                case "windows": return Windows();
                case "foreground": return D("window", WindowInfo(Native.GetForegroundWindow()));
                case "icon": return IconPng(a);
                case "elements": return Uia.Elements(a);
                case "element": return Uia.ElementNow(Int(a, "i"));
                case "focusElement": return Uia.FocusElement(Int(a, "i"));
                case "fromPoint": return Uia.FromPoint(Int(a, "x"), Int(a, "y"));
                case "focused": return Uia.Focused();
                case "move":
                    AvoidOverlay(Int(a, "x"), Int(a, "y"));
                    Label(a);
                    Input.Move(Int(a, "x"), Int(a, "y"), Int(a, "glideMs", 90));
                    return null;
                case "click":
                    AvoidOverlay(Int(a, "x"), Int(a, "y"));
                    Label(a);
                    if (Bool(a, "ring", true)) OnUi(() => ring.Flash(Int(a, "x"), Int(a, "y")));
                    Input.Click(Int(a, "x"), Int(a, "y"), Str(a, "button", "left"), Int(a, "count", 1), Int(a, "glideMs", 90));
                    return null;
                case "drag":
                    AvoidOverlay(Int(a, "x1"), Int(a, "y1"));
                    AvoidOverlay(Int(a, "x2"), Int(a, "y2"));
                    Input.Drag(Int(a, "x1"), Int(a, "y1"), Int(a, "x2"), Int(a, "y2"));
                    return null;
                case "scroll":
                    AvoidOverlay(Int(a, "x"), Int(a, "y"));
                    Input.Scroll(Int(a, "x"), Int(a, "y"), Int(a, "dy", 0), Int(a, "dx", 0));
                    return null;
                case "type": Input.Type(Str(a, "text", ""), Str(a, "via", "auto"), Int(a, "delayMs", 4)); return null;
                case "key": Input.Keys(StrList(a, "keys")); return null;
                case "open": return Opener.Open(Str(a, "target", ""));
                case "activate": return Activate(new IntPtr(Long(a, "hwnd")));
                case "minimize": Native.ShowWindow(new IntPtr(Long(a, "hwnd")), 6); return null;
                // Only from the taskbar: 9 would also shrink a maximised window.
                case "restore": { IntPtr rw = new IntPtr(Long(a, "hwnd")); if (Native.IsIconic(rw)) Native.ShowWindow(rw, 9); return null; }
                case "pill":
                    OnUi(() => pill.SetState(Str(a, "state", "working"), Str(a, "text", ""), Int(a, "screen", -1)));
                    return null;
                case "settle": return Settle(a);
                case "ring":
                    OnUi(() => ring.Flash(Int(a, "x"), Int(a, "y")));
                    return null;
                case "confirm": return Confirm(a);
                case "question":
                    OnUi(() => talk.Open("question", Str(a, "text", ""), Bool(a, "speak", false), Int(a, "timeoutMs", 180000)));
                    return null;
                case "closeTalk":
                    OnUi(() => talk.Finish(Str(a, "by", "app")));
                    return null;
                case "resume":
                    OnUi(() => Hooks.Resume(Str(a, "by", "app")));
                    return null;
                case "speak":
                    // Live: one reply after another, and never over you.
                    OnUi(() => { if (!Bool(a, "queue", false)) Voice.Say(Str(a, "text", "")); else if (!Ear.Talking) Voice.Say(Str(a, "text", ""), true); });
                    return null;
                case "live":
                    // The live bar, and the microphone that stays open between sentences until you mute or end it.
                    bool hears = false;
                    OnUi(() =>
                    {
                        if (!Bool(a, "on", true)) { if (Ear.Live) Ear.Drop("app", null); live.Off(); Voice.Hush(); return; }
                        bool mic = Bool(a, "mic", true);
                        if (!mic && Ear.Live) Ear.Drop("app", null);
                        hears = mic && (Ear.Live || Ear.Start("live", 0, null));
                        live.Open(hears);
                    });
                    return D("mic", hears);
                case "liveText":
                    OnUi(() => live.Say(Str(a, "text", ""), Str(a, "sub", "")));
                    return null;
                case "hush":
                    OnUi(() => Voice.Hush());
                    return null;
                case "cancelAsk":
                    OnUi(() => pill.CancelAsk(Str(a, "by", "app")));
                    return null;
                case "voice":
                    // How the shortcut listens, and the short phrases it should know. Opens no microphone.
                    string how = Str(a, "how", "type");
                    OnUi(() => talk.ShortcutHow = how);
                    if (Voice.CanListen && Bool(a, "prepare", false))
                    {
                        // Reading the Start menu can take seconds the first time; nothing waits for it.
                        var say = StrList(a, "phrases").ToArray();
                        var load = new Thread(() => { string[] names; try { names = Opener.SpokenNames(); } catch { names = new string[0]; } Ear.Prepare(say, names); });
                        load.IsBackground = true;
                        load.Start();
                        // Live opens the microphone next, and that has to come after the words are loaded.
                        if (Bool(a, "wait", false)) load.Join(6000);
                    }
                    return D("listen", Voice.CanListen, "language", Voice.Language);
                case "listen":
                    bool heard = false;
                    OnUi(() => { if (Bool(a, "on", true)) heard = Ear.Start("app", 0, null); else if (Bool(a, "keep", false)) Ear.Stop(); else Ear.Drop("app", null); });
                    return D("on", heard);
                case "voiceBar":
                    OnUi(() =>
                    {
                        string st = Str(a, "state", "off");
                        if (st == "count") bar.Count(Str(a, "text", ""), Str(a, "hint", ""), Int(a, "ms", 2000));
                        else if (st == "sorry") bar.Sorry(Str(a, "text", ""));
                        else bar.Off();
                    });
                    return null;
                case "shortcut":
                    bool registered = false;
                    OnUi(() => registered = talk.RegisterShortcut(Int(a, "modifiers", 6), Int(a, "key", 32)));
                    return D("registered", registered);
                case "press":
                    // Tests only: the shortcut, held for this long.
                    if (TestDir == null) throw new ArgumentException("unknown command: press");
                    OnUi(() => { Ear.TestHoldMs = Int(a, "ms", 1000); talk.Shortcut(); });
                    return null;
                case "touch":
                    // Tests only: as if you had moved the mouse. Real input is never marked as made by a program, so nothing else can play it.
                    if (TestDir == null) throw new ArgumentException("unknown command: touch");
                    OnUi(() => Hooks.Touched("mouse"));
                    return null;
                case "note":
                    OnUi(() => { if (!talk.IsOpen) talk.Open("note", "", false, 0); });
                    return null;
                case "quick":
                    OnUi(() => { if (!talk.IsOpen) talk.Open("quick", Str(a, "text", ""), false, 180000, Str(a, "fill", "")); });
                    return null;
                case "act": return Uia.Act(a);
                case "scrollWindow": return Uia.ScrollWindow(new IntPtr(Long(a, "hwnd")), Int(a, "dy", 0), Int(a, "dx", 0));
                case "focusedIn": return Uia.FocusedIn(new IntPtr(Long(a, "hwnd")));
                case "postClick": return Background.Click(new IntPtr(Long(a, "hwnd")), Int(a, "x"), Int(a, "y"), Str(a, "button", "left"), Int(a, "count", 1));
                case "postText": return Background.Text(new IntPtr(Long(a, "hwnd")), Str(a, "text", ""));
                case "postKeys": return Background.Keys(new IntPtr(Long(a, "hwnd")), StrList(a, "keys"));
                case "hold":
                    OnUi(() => Hooks.Hold(Str(a, "by", "app")));
                    return null;
                case "arm":
                    OnUi(() => Hooks.Arm(Bool(a, "on", true), Bool(a, "together", false)));
                    return null;
                default: throw new ArgumentException("unknown command: " + cmd);
            }
        }

        // ---------- output ----------

        internal static void Emit(Dictionary<string, object> obj)
        {
            string s;
            lock (JsonLock) s = Json.Serialize(obj);
            Out.Add(s);
        }

        internal static void OnUi(Action f)
        {
            pill.Invoke(f);
        }

        // ---------- screen ----------

        static Dictionary<string, object> Screens()
        {
            var list = new List<object>();
            var all = Screen.AllScreens;
            for (int i = 0; i < all.Length; i++)
            {
                var s = all[i];
                list.Add(D("index", i, "primary", s.Primary, "x", s.Bounds.X, "y", s.Bounds.Y, "w", s.Bounds.Width, "h", s.Bounds.Height,
                    "workX", s.WorkingArea.X, "workY", s.WorkingArea.Y, "workW", s.WorkingArea.Width, "workH", s.WorkingArea.Height));
            }
            return D("screens", list);
        }

        static Screen PickScreen(Dictionary<string, object> a)
        {
            object v;
            if (a.TryGetValue("screen", out v) && v != null)
            {
                int i = Convert.ToInt32(v, CultureInfo.InvariantCulture);
                var all = Screen.AllScreens;
                if (i >= 0 && i < all.Length) return all[i];
            }
            IntPtr fg = Native.GetForegroundWindow();
            return fg != IntPtr.Zero ? Screen.FromHandle(fg) : Screen.PrimaryScreen;
        }

        internal static int ScreenIndex(Screen s)
        {
            var all = Screen.AllScreens;
            for (int i = 0; i < all.Length; i++) if (all[i].DeviceName == s.DeviceName) return i;
            return 0;
        }

        // The largest size that fits Claude's image limits without being resized again
        // (long edge and visual-token budget; 28 px tiles; round half to even).
        internal static Size FitSize(int w, int h, int maxEdge, int maxTokens)
        {
            Func<int, int, bool> fits = (x, y) =>
                Math.Ceiling(x / 28.0) * 28 <= maxEdge && Math.Ceiling(y / 28.0) * 28 <= maxEdge &&
                Math.Ceiling(x / 28.0) * Math.Ceiling(y / 28.0) <= maxTokens;
            if (fits(w, h)) return new Size(w, h);
            if (h > w) { var t = FitSize(h, w, maxEdge, maxTokens); return new Size(t.Height, t.Width); }
            double aspect = (double)w / h;
            int lo = 1, hi = w;
            while (lo + 1 < hi)
            {
                int mid = (lo + hi) / 2;
                if (fits(mid, Math.Max((int)Math.Round(mid / aspect, MidpointRounding.ToEven), 1))) lo = mid; else hi = mid;
            }
            return new Size(lo, Math.Max((int)Math.Round(lo / aspect, MidpointRounding.ToEven), 1));
        }

        internal static ImageCodecInfo jpeg;
        static Dictionary<string, object> Capture(Dictionary<string, object> a)
        {
            object hv;
            if (a.TryGetValue("hwnd", out hv) && hv != null) return Background.Capture(new IntPtr(Convert.ToInt64(hv, CultureInfo.InvariantCulture)), a);
            var scr = PickScreen(a);
            var b = scr.Bounds;
            var target = FitSize(b.Width, b.Height, Int(a, "maxEdge", 1568), Int(a, "maxTokens", 1568));
            long quality = Int(a, "quality", 72);
            var sw = Stopwatch.StartNew();
            string b64;
            using (var full = new Bitmap(b.Width, b.Height, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(full))
                    g.CopyFromScreen(b.Left, b.Top, 0, 0, b.Size, CopyPixelOperation.SourceCopy);
                Bitmap img = full;
                if (target.Width != b.Width || target.Height != b.Height)
                {
                    img = new Bitmap(target.Width, target.Height, PixelFormat.Format24bppRgb);
                    using (var g2 = Graphics.FromImage(img))
                    {
                        g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        g2.DrawImage(full, 0, 0, target.Width, target.Height);
                    }
                }
                if (jpeg == null)
                    foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") jpeg = c;
                using (var ms = new MemoryStream())
                {
                    var ep = new EncoderParameters(1);
                    ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
                    img.Save(ms, jpeg, ep);
                    b64 = Convert.ToBase64String(ms.ToArray());
                }
                if (!ReferenceEquals(img, full)) img.Dispose();
            }
            Native.POINT cur;
            Native.GetCursorPos(out cur);
            return D("image", b64, "mime", "image/jpeg", "w", target.Width, "h", target.Height,
                "x", b.X, "y", b.Y, "screenW", b.Width, "screenH", b.Height, "screen", ScreenIndex(scr),
                "cursorX", cur.X, "cursorY", cur.Y, "ms", sw.ElapsedMilliseconds,
                "window", WindowInfo(Native.GetForegroundWindow()));
        }

        // Wait until the screen stops changing (around the last action when given), up to maxMs.
        // Faster than a fixed pause when nothing moves, safer when a page is still loading.
        static Dictionary<string, object> Settle(Dictionary<string, object> a)
        {
            int maxMs = Math.Max(50, Math.Min(5000, Int(a, "maxMs", 1000)));
            int quietMs = Math.Max(40, Math.Min(1000, Int(a, "quietMs", 120)));
            Rectangle region;
            object vx;
            if (a.TryGetValue("x", out vx) && vx != null)
            {
                int x = Int(a, "x"), y = Int(a, "y"), r = Int(a, "radius", 240);
                var b = Screen.FromPoint(new Point(x, y)).Bounds;
                region = Rectangle.Intersect(b, new Rectangle(x - r, y - r, 2 * r, 2 * r));
            }
            else region = PickScreen(a).Bounds;
            var sw = Stopwatch.StartNew();
            byte[] prev = Thumb(region);
            long lastChange = 0;
            while (true)
            {
                Thread.Sleep(45);
                byte[] cur = Thumb(region);
                double sum = 0;
                for (int i = 0; i < cur.Length; i++) sum += Math.Abs(cur[i] - prev[i]);
                prev = cur;
                long now = sw.ElapsedMilliseconds;
                if (sum / cur.Length > 1.2) lastChange = now;
                else if (now - lastChange >= quietMs) return D("settled", true, "ms", now);
                if (now >= maxMs) return D("settled", false, "ms", now);
            }
        }

        static byte[] Thumb(Rectangle r)
        {
            const int side = 40;
            var px = new byte[side * side];
            if (r.Width <= 0 || r.Height <= 0) return px;
            using (var bmp = new Bitmap(r.Width, r.Height, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(bmp)) g.CopyFromScreen(r.Left, r.Top, 0, 0, r.Size, CopyPixelOperation.SourceCopy);
                using (var small = new Bitmap(side, side, PixelFormat.Format24bppRgb))
                {
                    using (var g2 = Graphics.FromImage(small))
                    {
                        g2.InterpolationMode = InterpolationMode.Bilinear;
                        g2.DrawImage(bmp, 0, 0, side, side);
                    }
                    var data = small.LockBits(new Rectangle(0, 0, side, side), ImageLockMode.ReadOnly, PixelFormat.Format24bppRgb);
                    try
                    {
                        var row = new byte[data.Stride];
                        for (int y = 0; y < side; y++)
                        {
                            Marshal.Copy(data.Scan0 + y * data.Stride, row, 0, data.Stride);
                            for (int x = 0; x < side; x++)
                                px[y * side + x] = (byte)((row[x * 3] * 29 + row[x * 3 + 1] * 150 + row[x * 3 + 2] * 77) >> 8);
                        }
                    }
                    finally { small.UnlockBits(data); }
                }
            }
            return px;
        }

        // ---------- windows ----------

        internal static Dictionary<string, object> WindowInfo(IntPtr h)
        {
            if (h == IntPtr.Zero) return null;
            uint pid;
            Native.GetWindowThreadProcessId(h, out pid);
            Native.RECT r;
            Native.GetWindowRect(h, out r);
            string exe = ExePath(pid);
            return D("hwnd", h.ToInt64(), "title", Title(h), "pid", (long)pid,
                "process", exe != null ? Path.GetFileNameWithoutExtension(exe) : "", "exe", exe ?? "",
                "x", r.Left, "y", r.Top, "w", r.Right - r.Left, "h", r.Bottom - r.Top,
                "minimized", Native.IsIconic(h));
        }

        static string Title(IntPtr h)
        {
            int n = Native.GetWindowTextLength(h);
            if (n <= 0) return "";
            var sb = new StringBuilder(n + 1);
            Native.GetWindowText(h, sb, sb.Capacity);
            return sb.ToString();
        }

        internal static string ExePath(uint pid)
        {
            IntPtr hp = Native.OpenProcess(0x1000, false, pid);
            if (hp == IntPtr.Zero) return null;
            try
            {
                var sb = new StringBuilder(1024);
                int size = sb.Capacity;
                return Native.QueryFullProcessImageName(hp, 0, sb, ref size) ? sb.ToString() : null;
            }
            finally { Native.CloseHandle(hp); }
        }

        static Dictionary<string, object> Windows()
        {
            var list = new List<object>();
            IntPtr fg = Native.GetForegroundWindow();
            uint me = (uint)Process.GetCurrentProcess().Id;
            Native.EnumWindows((h, l) =>
            {
                if (!Native.IsWindowVisible(h)) return true;
                if (Native.GetWindow(h, 4) != IntPtr.Zero) return true; // owned popups
                int ex = Native.GetWindowLong(h, -20);
                if ((ex & 0x80) != 0) return true; // tool windows
                int cloaked;
                if (Native.DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) return true;
                string t = Title(h);
                if (t.Length == 0 || t == "Program Manager") return true;
                uint pid;
                Native.GetWindowThreadProcessId(h, out pid);
                if (pid == me) return true;
                var info = WindowInfo(h);
                info["foreground"] = h == fg;
                list.Add(info);
                return true;
            }, IntPtr.Zero);
            return D("windows", list);
        }

        static readonly Dictionary<string, string> iconCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        static Dictionary<string, object> IconPng(Dictionary<string, object> a)
        {
            string exe = Str(a, "exe", "");
            if (exe.Length == 0 || !File.Exists(exe)) throw new ArgumentException("no such program");
            string b64;
            if (!iconCache.TryGetValue(exe, out b64))
            {
                using (var ico = Icon.ExtractAssociatedIcon(exe))
                using (var bmp = ico.ToBitmap())
                using (var ms = new MemoryStream())
                {
                    bmp.Save(ms, ImageFormat.Png);
                    b64 = Convert.ToBase64String(ms.ToArray());
                }
                iconCache[exe] = b64;
            }
            return D("png", b64);
        }

        internal static Dictionary<string, object> Activate(IntPtr h)
        {
            if (Native.IsIconic(h)) Native.ShowWindow(h, 9);
            IntPtr fg = Native.GetForegroundWindow();
            uint pid;
            uint fgThread = Native.GetWindowThreadProcessId(fg, out pid);
            uint me = Native.GetCurrentThreadId();
            bool attached = fgThread != me && Native.AttachThreadInput(me, fgThread, true);
            Native.BringWindowToTop(h);
            Native.SetForegroundWindow(h);
            if (attached) Native.AttachThreadInput(me, fgThread, false);
            Thread.Sleep(60);
            return D("foreground", Native.GetForegroundWindow() == h);
        }

        // ---------- overlay ----------

        // Keep the status bar out from under the point the agent is about to use.
        static void AvoidOverlay(int x, int y)
        {
            OnUi(() => { pill.Avoid(x, y); live.Avoid(x, y); });
        }

        internal static bool OverOverlay(int x, int y)
        {
            return pill.ScreenRect.Contains(x, y) || talk.ScreenRect.Contains(x, y) || bar.ScreenRect.Contains(x, y) || live.ScreenRect.Contains(x, y);
        }

        // A label by the point the pointer is heading to, saying what it will do there.
        static void Label(Dictionary<string, object> a)
        {
            string text = Str(a, "label", "");
            if (text.Length == 0) return;
            int x = Int(a, "x"), y = Int(a, "y"), ms = Int(a, "labelMs", 1400);
            OnUi(() => tag.ShowAt(x, y, text, ms));
        }

        static Dictionary<string, object> Confirm(Dictionary<string, object> a)
        {
            var done = new ManualResetEvent(false);
            bool allow = false;
            string by = "timeout";
            int timeout = Math.Max(3000, Math.Min(120000, Int(a, "timeoutMs", 20000)));
            OnUi(() => pill.Ask(Str(a, "text", "Allow this step?"), timeout, (ok, how) =>
            {
                allow = ok;
                by = how;
                done.Set();
            }));
            done.WaitOne(timeout + 2000);
            return D("allow", allow, "by", by);
        }

        // ---------- arguments ----------

        internal static Dictionary<string, object> D(params object[] kv)
        {
            var d = new Dictionary<string, object>();
            for (int i = 0; i + 1 < kv.Length; i += 2) d[(string)kv[i]] = kv[i + 1];
            return d;
        }

        static object Need(Dictionary<string, object> a, string k)
        {
            object v;
            if (!a.TryGetValue(k, out v) || v == null) throw new ArgumentException("missing " + k);
            return v;
        }

        internal static int Int(Dictionary<string, object> a, string k) { return Convert.ToInt32(Need(a, k), CultureInfo.InvariantCulture); }
        internal static long Long(Dictionary<string, object> a, string k) { return Convert.ToInt64(Need(a, k), CultureInfo.InvariantCulture); }

        internal static int Int(Dictionary<string, object> a, string k, int def)
        {
            object v;
            return a.TryGetValue(k, out v) && v != null ? Convert.ToInt32(v, CultureInfo.InvariantCulture) : def;
        }

        internal static string Str(Dictionary<string, object> a, string k, string def)
        {
            object v;
            return a.TryGetValue(k, out v) && v != null ? Convert.ToString(v, CultureInfo.InvariantCulture) : def;
        }

        static bool Bool(Dictionary<string, object> a, string k, bool def)
        {
            object v;
            return a.TryGetValue(k, out v) && v is bool ? (bool)v : def;
        }

        static List<string> StrList(Dictionary<string, object> a, string k)
        {
            var arr = Need(a, k) as object[];
            if (arr == null) throw new ArgumentException(k + " must be a list");
            var list = new List<string>();
            foreach (var o in arr) list.Add(Convert.ToString(o, CultureInfo.InvariantCulture));
            return list;
        }
    }

    // ---------------------------------------------------------------- UI Automation

    static class Uia
    {
        static readonly List<AutomationElement> last = new List<AutomationElement>();

        static readonly HashSet<string> Interesting = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "button", "checkbox", "combobox", "edit", "hyperlink", "listitem", "menuitem", "radiobutton",
            "slider", "spinner", "splitbutton", "tabitem", "treeitem", "dataitem", "document"
        };

        static readonly AutomationProperty[] Props =
        {
            AutomationElement.NameProperty, AutomationElement.ControlTypeProperty,
            AutomationElement.BoundingRectangleProperty, AutomationElement.IsEnabledProperty,
            AutomationElement.IsPasswordProperty, AutomationElement.HasKeyboardFocusProperty,
            AutomationElement.IsOffscreenProperty, ValuePattern.ValueProperty
        };

        static string Role(ControlType ct)
        {
            if (ct == null) return "";
            string n = ct.ProgrammaticName;
            int dot = n.LastIndexOf('.');
            return (dot >= 0 ? n.Substring(dot + 1) : n).ToLowerInvariant();
        }

        static string Clean(string s, int max)
        {
            if (string.IsNullOrEmpty(s)) return "";
            s = Regex.Replace(s, @"\s+", " ").Trim();
            return s.Length > max ? s.Substring(0, max - 1) + "…" : s;
        }

        static T WithTimeout<T>(Func<T> f, int ms) where T : class
        {
            T result = null;
            Exception err = null;
            var t = new Thread(() => { try { result = f(); } catch (Exception e) { err = e; } });
            t.IsBackground = true;
            t.SetApartmentState(ApartmentState.MTA);
            t.Start();
            if (!t.Join(ms)) return null;
            if (err != null) throw err;
            return result;
        }

        public static Dictionary<string, object> Elements(Dictionary<string, object> a)
        {
            object hv;
            IntPtr h = a.TryGetValue("hwnd", out hv) && hv != null ? new IntPtr(Convert.ToInt64(hv, CultureInfo.InvariantCulture)) : Native.GetForegroundWindow();
            int max = Program.Int(a, "max", 200);
            int budget = Program.Int(a, "timeoutMs", 1200);
            var found = new List<object>();
            var els = new List<AutomationElement>();
            var sw = Stopwatch.StartNew();
            bool partial = false;
            string error = null;
            var worker = new Thread(() =>
            {
                try
                {
                    var cr = new CacheRequest();
                    foreach (var p in Props) cr.Add(p);
                    cr.TreeScope = TreeScope.Element;
                    using (cr.Activate())
                    {
                        var root = AutomationElement.FromHandle(h).GetUpdatedCache(cr);
                        if (Program.Str(a, "mode", "bulk") == "bulk")
                        {
                            // One request for every visible control: much faster than walking node by node.
                            var all = root.FindAll(TreeScope.Descendants, Wanted());
                            foreach (AutomationElement e in all)
                            {
                                if (found.Count >= max) { partial = true; break; }
                                Consider(e, found, els);
                            }
                        }
                        else
                        {
                            Walk(TreeWalker.ControlViewWalker, cr, root, 0, max, budget, sw, found, els, ref partial);
                        }
                    }
                }
                catch (Exception e) { error = e.Message; }
            });
            worker.IsBackground = true;
            worker.SetApartmentState(ApartmentState.MTA);
            worker.Start();
            if (!worker.Join(budget + 600)) partial = true;
            List<object> outList;
            lock (found) outList = new List<object>(found);
            lock (last)
            {
                last.Clear();
                lock (found) last.AddRange(els);
            }
            return Program.D("elements", outList, "partial", partial, "error", error, "ms", sw.ElapsedMilliseconds,
                "window", Program.WindowInfo(h));
        }

        static Condition wanted;
        static Condition Wanted()
        {
            if (wanted != null) return wanted;
            var types = new[]
            {
                ControlType.Button, ControlType.CheckBox, ControlType.ComboBox, ControlType.Edit, ControlType.Hyperlink,
                ControlType.ListItem, ControlType.MenuItem, ControlType.RadioButton, ControlType.Slider, ControlType.Spinner,
                ControlType.SplitButton, ControlType.TabItem, ControlType.TreeItem, ControlType.DataItem, ControlType.Document
            };
            var ors = new List<Condition>();
            foreach (var t in types) ors.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, t));
            wanted = new AndCondition(new PropertyCondition(AutomationElement.IsOffscreenProperty, false), new OrCondition(ors.ToArray()));
            return wanted;
        }

        static void Walk(TreeWalker walker, CacheRequest cr, AutomationElement el, int depth, int max, int budget, Stopwatch sw,
            List<object> found, List<AutomationElement> els, ref bool partial)
        {
            AutomationElement child = walker.GetFirstChild(el, cr);
            while (child != null)
            {
                if (sw.ElapsedMilliseconds > budget || found.Count >= max) { partial = true; return; }
                bool offscreen = false;
                try { offscreen = child.Cached.IsOffscreen; } catch { }
                if (!offscreen)
                {
                    Consider(child, found, els);
                    if (depth < 32) Walk(walker, cr, child, depth + 1, max, budget, sw, found, els, ref partial);
                    if (partial) return;
                }
                child = walker.GetNextSibling(child, cr);
            }
        }

        static void Consider(AutomationElement e, List<object> found, List<AutomationElement> els)
        {
            string role;
            System.Windows.Rect r;
            try
            {
                role = Role(e.Cached.ControlType);
                r = e.Cached.BoundingRectangle;
            }
            catch { return; }
            if (!Interesting.Contains(role) || r.IsEmpty || r.Width < 2 || r.Height < 2) return;
            bool password = false, enabled = true, focus = false;
            string name = "", value = null;
            try { password = e.Cached.IsPassword; } catch { }
            try { enabled = e.Cached.IsEnabled; } catch { }
            try { focus = e.Cached.HasKeyboardFocus; } catch { }
            try { name = Clean(e.Cached.Name, 80); } catch { }
            if (!password && (role == "edit" || role == "combobox"))
            {
                try
                {
                    var v = e.GetCachedPropertyValue(ValuePattern.ValueProperty, true);
                    if (v is string) value = Clean((string)v, 60);
                }
                catch { }
            }
            lock (found)
            {
                els.Add(e);
                var d = Program.D("i", els.Count, "role", role, "name", name,
                    "x", (int)Math.Round(r.X), "y", (int)Math.Round(r.Y), "w", (int)Math.Round(r.Width), "h", (int)Math.Round(r.Height));
                if (!enabled) d["disabled"] = true;
                if (password) d["password"] = true;
                if (focus) d["focus"] = true;
                if (value != null && value.Length > 0) d["value"] = value;
                found.Add(d);
            }
        }

        static AutomationElement Get(int i)
        {
            lock (last)
            {
                if (i < 1 || i > last.Count) throw new ArgumentException("no element #" + i + " in the last list");
                return last[i - 1];
            }
        }

        // Where the element is now, so a step is re-checked just before it happens.
        public static Dictionary<string, object> ElementNow(int i)
        {
            var el = Get(i);
            var res = WithTimeout(() =>
            {
                try
                {
                    var c = el.Current;
                    var r = c.BoundingRectangle;
                    if (r.IsEmpty) return Program.D("exists", false);
                    return Program.D("exists", true, "role", Role(c.ControlType), "name", Clean(c.Name, 80),
                        "x", (int)Math.Round(r.X), "y", (int)Math.Round(r.Y), "w", (int)Math.Round(r.Width), "h", (int)Math.Round(r.Height),
                        "password", c.IsPassword, "disabled", !c.IsEnabled);
                }
                catch (ElementNotAvailableException) { return Program.D("exists", false); }
            }, 900);
            return res ?? Program.D("exists", false, "slow", true);
        }

        public static Dictionary<string, object> FocusElement(int i)
        {
            var el = Get(i);
            var res = WithTimeout(() => { el.SetFocus(); return Program.D("focused", true); }, 1500);
            return res ?? Program.D("focused", false);
        }

        // Whether a field has text in it: true, false, or null when the app does not say.
        static bool? Filled(AutomationElement el)
        {
            try
            {
                var t = el.Current.ControlType;
                object p;
                if (el.Current.IsPassword || (t != ControlType.Edit && t != ControlType.ComboBox && t != ControlType.Document)) return null;
                string s = null;
                if (t != ControlType.Document && el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) s = ((ValuePattern)p).Current.Value;
                else if (el.TryGetCurrentPattern(TextPattern.Pattern, out p)) s = ((TextPattern)p).DocumentRange.GetText(40);
                if (s == null) return null;
                foreach (char ch in s) if (!char.IsWhiteSpace(ch) && ch != '\u200b' && ch != '\ufeff' && ch != '\ufffc') return true;
                return false;
            }
            catch { return null; }
        }

        static Dictionary<string, object> WithFilled(AutomationElement el)
        {
            var d = Describe(el);
            bool? f = Filled(el);
            if (f.HasValue) d["filled"] = f.Value;
            return d;
        }

        static Dictionary<string, object> Describe(AutomationElement el)
        {
            var c = el.Current;
            var d = Program.D("role", Role(c.ControlType), "name", Clean(c.Name, 80), "password", c.IsPassword,
                "disabled", !c.IsEnabled, "pid", c.ProcessId);
            // An icon inside a button has no name of its own: take the nearest named ancestor.
            if (((string)d["name"]).Length == 0)
            {
                var walker = TreeWalker.ControlViewWalker;
                var p = el;
                for (int k = 0; k < 3; k++)
                {
                    try { p = walker.GetParent(p); } catch { break; }
                    if (p == null) break;
                    string n = Clean(p.Current.Name, 80);
                    if (n.Length > 0) { d["context"] = n; d["contextRole"] = Role(p.Current.ControlType); break; }
                }
            }
            return d;
        }

        // Background work: use the control's own actions, so the pointer and the front window stay yours.
        public static Dictionary<string, object> Act(Dictionary<string, object> a)
        {
            var el = Get(Program.Int(a, "i"));
            string action = Program.Str(a, "action", "click"), text = Program.Str(a, "text", "");
            int dy = Program.Int(a, "dy", 0), dx = Program.Int(a, "dx", 0);
            IntPtr into = new IntPtr(Program.Long(a, "hwnd"));
            if (action != "scroll") ForgetField();
            IntPtr front = Native.GetForegroundWindow();
            var res = WithTimeout(() =>
            {
                try { return ActOn(el, action, text, dy, dx, into); }
                catch (ElementNotAvailableException) { return Program.D("did", false, "why", "the control is gone"); }
                catch (InvalidOperationException e) { return Program.D("did", false, "why", Clean(e.Message, 120)); }
            }, 4000);
            Background.KeepFront(front);
            return res ?? Program.D("did", false, "why", "the app did not answer in time");
        }

        static Dictionary<string, object> ActOn(AutomationElement el, string action, string text, int dy, int dx, IntPtr into)
        {
            object p;
            if (!el.Current.IsEnabled) return Program.D("did", false, "why", "the control is disabled");
            if (action == "click" || action == "double")
            {
                if (el.TryGetCurrentPattern(InvokePattern.Pattern, out p)) { ((InvokePattern)p).Invoke(); return Program.D("did", true, "how", "invoke"); }
                if (el.TryGetCurrentPattern(TogglePattern.Pattern, out p)) { ((TogglePattern)p).Toggle(); return Program.D("did", true, "how", "toggle"); }
                if (el.TryGetCurrentPattern(SelectionItemPattern.Pattern, out p)) { ((SelectionItemPattern)p).Select(); return Program.D("did", true, "how", "select"); }
                if (el.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out p))
                {
                    var ec = (ExpandCollapsePattern)p;
                    if (ec.Current.ExpandCollapseState == ExpandCollapseState.Collapsed) ec.Expand(); else ec.Collapse();
                    return Program.D("did", true, "how", "expand");
                }
                return Program.D("did", false, "why", "this control only answers to the mouse");
            }
            if (action == "field")
            {
                // A click into a field of an app that ignores messages: remember it, so the words that follow go there.
                if (el.TryGetCurrentPattern(ValuePattern.Pattern, out p) && !((ValuePattern)p).Current.IsReadOnly && Role(el.Current.ControlType) == "edit")
                {
                    field = el; fieldIn = into; fieldAll = false;
                    return Program.D("did", true, "how", "field");
                }
                return Program.D("did", false, "why", "this control only answers to the mouse");
            }
            if (action == "set") return SetText(el, text);
            if (action == "scroll") return Scroll(el, dy, dx);
            return Program.D("did", false, "why", action + " needs the mouse");
        }

        // The field the last background click went into, for apps that ignore typed messages (browsers).
        static AutomationElement field;
        static IntPtr fieldIn;
        static bool fieldAll;

        internal static bool HasField(IntPtr h) { return field != null && fieldIn == h; }
        internal static void ForgetField() { field = null; fieldAll = false; }
        internal static void SelectField() { fieldAll = true; }

        internal static Dictionary<string, object> TypeInField(string text)
        {
            var el = field;
            bool all = fieldAll;
            IntPtr front = Native.GetForegroundWindow();
            var res = WithTimeout(() =>
            {
                try
                {
                    object p;
                    string had = !all && el.TryGetCurrentPattern(ValuePattern.Pattern, out p) ? ((ValuePattern)p).Current.Value : "";
                    return SetText(el, had + text);
                }
                catch (ElementNotAvailableException) { return Program.D("did", false, "why", "the field is gone"); }
                catch (InvalidOperationException e) { return Program.D("did", false, "why", Clean(e.Message, 120)); }
            }, 4000);
            fieldAll = false;
            Background.KeepFront(front);
            return res ?? Program.D("did", false, "why", "the app did not answer in time");
        }

        // Put text in a field, then look whether it is really there: some fields accept the call and ignore it.
        static Dictionary<string, object> SetText(AutomationElement el, string text)
        {
            object p;
            if (!el.TryGetCurrentPattern(ValuePattern.Pattern, out p)) return Program.D("did", false, "why", "this field only takes typing while it is in front");
            var vp = (ValuePattern)p;
            if (vp.Current.IsReadOnly) return Program.D("did", false, "why", "the field is read-only");
            string before = vp.Current.Value ?? "";
            bool secret = el.Current.IsPassword;
            vp.SetValue(text);
            if (secret || before == text) return Program.D("did", true, "how", "value");
            for (int k = 0; k < 16; k++)
            {
                if ((vp.Current.Value ?? "") != before) return Program.D("did", true, "how", "value");
                Thread.Sleep(50);
            }
            return Program.D("did", false, "why", "this field only takes typing while it is in front");
        }

        // Scroll the control or the nearest parent that scrolls. One step of yours is three lines.
        static Dictionary<string, object> Scroll(AutomationElement el, int dy, int dx)
        {
            var walker = TreeWalker.ControlViewWalker;
            var cur = el;
            for (int k = 0; k < 10 && cur != null; k++)
            {
                object p;
                if (cur.TryGetCurrentPattern(ScrollPattern.Pattern, out p))
                {
                    var sp = (ScrollPattern)p;
                    int n = Math.Min(60, Math.Abs(dy) * 3), m = Math.Min(60, Math.Abs(dx) * 3);
                    if (n > 0 && sp.Current.VerticallyScrollable)
                        for (int j = 0; j < n; j++) sp.ScrollVertical(dy > 0 ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement);
                    if (m > 0 && sp.Current.HorizontallyScrollable)
                        for (int j = 0; j < m; j++) sp.ScrollHorizontal(dx > 0 ? ScrollAmount.SmallIncrement : ScrollAmount.SmallDecrement);
                    if ((n > 0 && sp.Current.VerticallyScrollable) || (m > 0 && sp.Current.HorizontallyScrollable)) return Program.D("did", true, "how", "scroll");
                }
                try { cur = walker.GetParent(cur); } catch { break; }
            }
            return Program.D("did", false, "why", "nothing here scrolls without the mouse");
        }

        public static Dictionary<string, object> ScrollWindow(IntPtr h, int dy, int dx)
        {
            IntPtr front = Native.GetForegroundWindow();
            try { return ScrollWindowNow(h, dy, dx); }
            finally { Background.KeepFront(front); }
        }

        static Dictionary<string, object> ScrollWindowNow(IntPtr h, int dy, int dx)
        {
            var res = WithTimeout(() =>
            {
                var root = AutomationElement.FromHandle(h);
                var found = root.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsScrollPatternAvailableProperty, true));
                return found == null ? Program.D("did", false, "why", "nothing in this window scrolls without the mouse") : Scroll(found, dy, dx);
            }, 4000);
            return res ?? Program.D("did", false, "why", "the app did not answer in time");
        }

        // The control that has the keyboard inside one window, even when that window is behind others.
        public static Dictionary<string, object> FocusedIn(IntPtr h)
        {
            IntPtr f = Background.FocusOf(h);
            var into = HasField(h) ? field : null;
            var res = WithTimeout(() => WithFilled(into ?? AutomationElement.FromHandle(f)), 800);
            return res ?? Program.D("unknown", true);
        }

        public static Dictionary<string, object> FromPoint(int x, int y)
        {
            var res = WithTimeout(() => Describe(AutomationElement.FromPoint(new System.Windows.Point(x, y))), 800);
            return res ?? Program.D("unknown", true);
        }

        public static Dictionary<string, object> Focused()
        {
            var res = WithTimeout(() =>
            {
                var el = AutomationElement.FocusedElement;
                return el == null ? Program.D("unknown", true) : WithFilled(el);
            }, 800);
            return res ?? Program.D("unknown", true);
        }
    }

    // ---------------------------------------------------------------- background work

    // Works inside one window without the pointer or the front window: a picture of just that window,
    // and clicks and keys sent to it as messages. Apps that draw their own controls (browsers, new
    // Windows apps) ignore such messages, so those are refused here and the agent asks for the mouse.
    static class Background
    {
        static readonly string[] OwnDrawn = { "Chrome_RenderWidgetHostHWND", "Chrome_WidgetWin_1", "Windows.UI.Core.CoreWindow",
            "ApplicationFrameWindow", "MozillaWindowClass", "HwndWrapper" };

        // Some apps bring themselves to the front when a control is pressed through accessibility.
        // Give the front back to the window you were using, so your typing never lands in the task's app.
        internal static void KeepFront(IntPtr before)
        {
            if (before == IntPtr.Zero || !Native.IsWindow(before)) return;
            for (int k = 0; k < 3; k++)
            {
                Thread.Sleep(k == 0 ? 60 : 120);
                if (Native.GetForegroundWindow() == before) continue;
                Program.Activate(before);
            }
        }

        static string ClassOf(IntPtr h)
        {
            var sb = new StringBuilder(256);
            Native.GetClassName(h, sb, sb.Capacity);
            return sb.ToString();
        }

        static bool IgnoresMessages(IntPtr h)
        {
            string c = ClassOf(h);
            foreach (var o in OwnDrawn) if (c.StartsWith(o, StringComparison.Ordinal)) return true;
            return false;
        }

        static void Check(IntPtr h)
        {
            if (h == IntPtr.Zero || !Native.IsWindow(h)) throw new ArgumentException("that window is closed");
        }

        static Rectangle Bounds(IntPtr h)
        {
            Native.RECT r;
            // The frame without its shadow, as you see it.
            if (Native.DwmGetWindowAttribute(h, 9, out r, Marshal.SizeOf(typeof(Native.RECT))) != 0) Native.GetWindowRect(h, out r);
            return Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom);
        }

        public static Dictionary<string, object> Capture(IntPtr h, Dictionary<string, object> a)
        {
            Check(h);
            if (Native.IsIconic(h)) throw new ArgumentException("the window is minimized");
            Native.RECT wr;
            Native.GetWindowRect(h, out wr);
            var b = Bounds(h);
            if (b.Width < 2 || b.Height < 2) throw new ArgumentException("the window has no size");
            var sw = Stopwatch.StartNew();
            var target = Program.FitSize(b.Width, b.Height, Program.Int(a, "maxEdge", 1568), Program.Int(a, "maxTokens", 1568));
            string b64;
            using (var whole = new Bitmap(wr.Right - wr.Left, wr.Bottom - wr.Top, PixelFormat.Format32bppArgb))
            {
                using (var g = Graphics.FromImage(whole))
                {
                    IntPtr dc = g.GetHdc();
                    bool ok = Native.PrintWindow(h, dc, 2);
                    g.ReleaseHdc(dc);
                    if (!ok) throw new InvalidOperationException("Windows could not draw that window");
                }
                using (var img = new Bitmap(target.Width, target.Height, PixelFormat.Format24bppRgb))
                {
                    using (var g2 = Graphics.FromImage(img))
                    {
                        g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        g2.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        var src = new Rectangle(b.Left - wr.Left, b.Top - wr.Top, b.Width, b.Height);
                        g2.DrawImage(whole, new Rectangle(0, 0, target.Width, target.Height), src, GraphicsUnit.Pixel);
                    }
                    if (Program.jpeg == null)
                        foreach (var c in ImageCodecInfo.GetImageEncoders()) if (c.MimeType == "image/jpeg") Program.jpeg = c;
                    using (var ms = new MemoryStream())
                    {
                        var ep = new EncoderParameters(1);
                        ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)Program.Int(a, "quality", 72));
                        img.Save(ms, Program.jpeg, ep);
                        b64 = Convert.ToBase64String(ms.ToArray());
                    }
                }
            }
            Native.POINT cur;
            Native.GetCursorPos(out cur);
            var scr = Screen.FromHandle(h);
            return Program.D("image", b64, "mime", "image/jpeg", "w", target.Width, "h", target.Height,
                "x", b.X, "y", b.Y, "screenW", b.Width, "screenH", b.Height, "screen", Program.ScreenIndex(scr),
                "cursorX", cur.X, "cursorY", cur.Y, "ms", sw.ElapsedMilliseconds, "window", Program.WindowInfo(h), "background", true);
        }

        static IntPtr MakeLParam(int lo, int hi) { return new IntPtr((hi << 16) | (lo & 0xFFFF)); }

        // A click at a screen point inside the window, sent to the deepest child window there.
        public static Dictionary<string, object> Click(IntPtr h, int x, int y, string button, int count)
        {
            Check(h);
            IntPtr target = h;
            var pt = new Native.POINT { X = x, Y = y };
            for (int k = 0; k < 12; k++)
            {
                var cp = pt;
                Native.ScreenToClient(target, ref cp);
                IntPtr child = Native.ChildWindowFromPointEx(target, cp, 1 | 4);
                if (child == IntPtr.Zero || child == target) break;
                target = child;
            }
            if (IgnoresMessages(target)) return Program.D("did", false, "why", "this app only takes clicks from the mouse");
            var c = pt;
            Native.ScreenToClient(target, ref c);
            IntPtr lp = MakeLParam(c.X, c.Y);
            bool right = button == "right";
            uint down = right ? 0x204u : 0x201u, up = right ? 0x205u : 0x202u, dbl = right ? 0x206u : 0x203u;
            var mk = new IntPtr(right ? 2 : 1);
            Native.PostMessage(target, 0x200, IntPtr.Zero, lp);
            Native.PostMessage(target, down, mk, lp);
            Native.PostMessage(target, up, IntPtr.Zero, lp);
            if (count >= 2)
            {
                Native.PostMessage(target, dbl, mk, lp);
                Native.PostMessage(target, up, IntPtr.Zero, lp);
            }
            return Program.D("did", true, "how", "message");
        }

        internal static IntPtr FocusOf(IntPtr h)
        {
            uint pid;
            uint thread = Native.GetWindowThreadProcessId(h, out pid);
            var info = new Native.GUITHREADINFO();
            info.cbSize = Marshal.SizeOf(typeof(Native.GUITHREADINFO));
            if (Native.GetGUIThreadInfo(thread, ref info) && info.hwndFocus != IntPtr.Zero) return info.hwndFocus;
            return h;
        }

        public static Dictionary<string, object> Text(IntPtr h, string text)
        {
            Check(h);
            IntPtr f = FocusOf(h);
            if (IgnoresMessages(f)) return Uia.HasField(h) ? Uia.TypeInField(text.Replace("\r\n", "\n")) : Program.D("did", false, "why", "this app only takes typing while it is in front");
            foreach (char ch in text.Replace("\r\n", "\n"))
            {
                if (ch == '\n') { PostKey(f, 0x0D); continue; }
                Native.PostMessage(f, 0x102, new IntPtr(ch), new IntPtr(1));
            }
            return Program.D("did", true, "how", "message");
        }

        static void PostKey(IntPtr f, ushort vk)
        {
            uint scan = Native.MapVirtualKey(vk, 0);
            Native.PostMessage(f, 0x100, new IntPtr(vk), new IntPtr(1 | (int)(scan << 16)));
            if (vk == 0x0D) Native.PostMessage(f, 0x102, new IntPtr(13), new IntPtr(1 | (int)(scan << 16)));
            Native.PostMessage(f, 0x101, new IntPtr(vk), new IntPtr(unchecked((int)(1 | (scan << 16) | (1u << 30) | (1u << 31)))));
        }

        // Single keys only: Ctrl and Alt shortcuts read the real keyboard, so they need the window in front.
        public static Dictionary<string, object> Keys(IntPtr h, List<string> names)
        {
            Check(h);
            IntPtr f = FocusOf(h);
            if (IgnoresMessages(f))
            {
                // Select all, then the next words replace what is there.
                if (Uia.HasField(h) && string.Join("+", names.ToArray()).Replace(" ", "").ToLowerInvariant() == "ctrl+a")
                {
                    Uia.SelectField();
                    return Program.D("did", true, "how", "field");
                }
                return Program.D("did", false, "why", "this app only takes keys while it is in front");
            }
            var vks = new List<ushort>();
            foreach (var raw in names)
            {
                string n = raw.Trim();
                ushort vk;
                if (Input.Names.TryGetValue(n, out vk))
                {
                    if (Input.IsModifier(vk)) return Program.D("did", false, "why", "shortcuts need the window in front");
                    vks.Add(vk);
                }
                else if (n.Length == 1) { Native.PostMessage(f, 0x102, new IntPtr(n[0]), new IntPtr(1)); }
                else throw new ArgumentException("unknown key: " + n);
            }
            foreach (var vk in vks) PostKey(f, vk);
            return Program.D("did", true, "how", "message");
        }
    }

    // ---------------------------------------------------------------- input

    static class Input
    {
        static readonly int Size = Marshal.SizeOf(typeof(Native.INPUT));

        static void Send(Native.INPUT[] arr)
        {
            uint n = Native.SendInput((uint)arr.Length, arr, Size);
            if (n != arr.Length)
                throw new Win32Exception(Marshal.GetLastWin32Error(),
                    "Windows blocked the input. A window running as administrator may be in front.");
        }

        static Native.INPUT MouseAbs(int x, int y, uint flags)
        {
            int vx = Native.GetSystemMetrics(76), vy = Native.GetSystemMetrics(77);
            int vw = Native.GetSystemMetrics(78), vh = Native.GetSystemMetrics(79);
            var i = new Native.INPUT();
            i.type = 0;
            i.U.mi.dx = (int)Math.Round((x - vx) * 65535.0 / Math.Max(1, vw - 1));
            i.U.mi.dy = (int)Math.Round((y - vy) * 65535.0 / Math.Max(1, vh - 1));
            i.U.mi.dwFlags = 0x0001 | 0x8000 | 0x4000 | flags;
            i.U.mi.dwExtraInfo = new IntPtr(Program.Magic);
            return i;
        }

        static Native.INPUT Mouse(uint flags, int data)
        {
            var i = new Native.INPUT();
            i.type = 0;
            i.U.mi.dwFlags = flags;
            i.U.mi.mouseData = unchecked((uint)data);
            i.U.mi.dwExtraInfo = new IntPtr(Program.Magic);
            return i;
        }

        public static void Move(int x, int y, int glideMs)
        {
            Native.POINT p;
            Native.GetCursorPos(out p);
            int steps = glideMs <= 0 ? 1 : Math.Max(2, Math.Min(24, glideMs / 8));
            for (int k = 1; k <= steps; k++)
            {
                double t = (double)k / steps;
                t = 1 - Math.Pow(1 - t, 3);
                int cx = (int)Math.Round(p.X + (x - p.X) * t), cy = (int)Math.Round(p.Y + (y - p.Y) * t);
                Send(new[] { MouseAbs(cx, cy, 0) });
                if (k < steps) Thread.Sleep(Math.Max(1, glideMs / steps));
            }
        }

        public static void Click(int x, int y, string button, int count, int glideMs)
        {
            uint down = 0x0002, up = 0x0004;
            if (button == "right") { down = 0x0008; up = 0x0010; }
            else if (button == "middle") { down = 0x0020; up = 0x0040; }
            Move(x, y, glideMs);
            Thread.Sleep(12);
            for (int c = 0; c < Math.Max(1, Math.Min(3, count)); c++)
            {
                Send(new[] { Mouse(down, 0), Mouse(up, 0) });
                if (c + 1 < count) Thread.Sleep(55);
            }
        }

        public static void Drag(int x1, int y1, int x2, int y2)
        {
            Move(x1, y1, 80);
            Thread.Sleep(30);
            Send(new[] { Mouse(0x0002, 0) });
            Thread.Sleep(40);
            Native.POINT p;
            Native.GetCursorPos(out p);
            for (int k = 1; k <= 16; k++)
            {
                double t = k / 16.0;
                Send(new[] { MouseAbs((int)Math.Round(x1 + (x2 - x1) * t), (int)Math.Round(y1 + (y2 - y1) * t), 0) });
                Thread.Sleep(12);
            }
            Thread.Sleep(40);
            Send(new[] { Mouse(0x0004, 0) });
        }

        public static void Scroll(int x, int y, int dy, int dx)
        {
            Move(x, y, 60);
            if (dy != 0) Send(new[] { Mouse(0x0800, -120 * Math.Max(-30, Math.Min(30, dy))) });
            if (dx != 0) Send(new[] { Mouse(0x01000, 120 * Math.Max(-30, Math.Min(30, dx))) });
        }

        static Native.INPUT Key(ushort vk, bool up)
        {
            var i = new Native.INPUT();
            i.type = 1;
            i.U.ki.wVk = vk;
            i.U.ki.wScan = (ushort)Native.MapVirtualKey(vk, 0);
            i.U.ki.dwFlags = (up ? 0x0002u : 0u) | (Extended(vk) ? 0x0001u : 0u);
            i.U.ki.dwExtraInfo = new IntPtr(Program.Magic);
            return i;
        }

        static Native.INPUT Uni(char ch, bool up)
        {
            var i = new Native.INPUT();
            i.type = 1;
            i.U.ki.wScan = ch;
            i.U.ki.dwFlags = 0x0004u | (up ? 0x0002u : 0u);
            i.U.ki.dwExtraInfo = new IntPtr(Program.Magic);
            return i;
        }

        static bool Extended(ushort vk)
        {
            return (vk >= 0x21 && vk <= 0x28) || vk == 0x2D || vk == 0x2E || vk == 0x5B || vk == 0x5C || vk == 0x5D ||
                   vk == 0xA3 || vk == 0xA5 || vk == 0x6F || vk == 0x90;
        }

        // How text goes in. "paste" (the default for more than one character): put the text on the
        // clipboard, press Ctrl+V, then put back what was there. It is exact in every app, including
        // Windows 11 Notepad, which drops and repeats characters typed by injected key presses. The
        // text is marked so Windows leaves it out of clipboard history and cloud sync.
        // "keys": real key presses with Shift where the layout needs it. "unicode": key packets.
        public static void Type(string text, string via, int delayMs)
        {
            if (text.Length == 0) return;
            bool single = text.Length == 1 || (text.Length == 2 && char.IsHighSurrogate(text[0]));
            if (via == "paste" || (via == "auto" && !single)) { Paste(text); return; }
            uint pid;
            IntPtr layout = Native.GetKeyboardLayout(Native.GetWindowThreadProcessId(Native.GetForegroundWindow(), out pid));
            int gap = Math.Max(0, Math.Min(200, delayMs));
            for (int i = 0; i < text.Length; i++)
            {
                char ch = text[i];
                if (ch == '\r') continue;
                if (ch == '\n') Send(new[] { Key(0x0D, false), Key(0x0D, true) });
                else if (ch == '\t') Send(new[] { Key(0x09, false), Key(0x09, true) });
                else if (char.IsHighSurrogate(ch) && i + 1 < text.Length)
                {
                    char lo = text[++i];
                    Send(new[] { Uni(ch, false), Uni(lo, false), Uni(ch, true), Uni(lo, true) });
                }
                else
                {
                    short code = via == "unicode" ? (short)-1 : Native.VkKeyScanEx(ch, layout);
                    int mods = code == -1 ? -1 : (code >> 8) & 0xFF;
                    if (code == -1 || (mods & 6) != 0) Send(new[] { Uni(ch, false), Uni(ch, true) });
                    else
                    {
                        ushort vk = (ushort)(code & 0xFF);
                        bool shift = (mods & 1) != 0;
                        var seq = new List<Native.INPUT>();
                        if (shift) seq.Add(Key(0x10, false));
                        seq.Add(Key(vk, false));
                        seq.Add(Key(vk, true));
                        if (shift) seq.Add(Key(0x10, true));
                        Send(seq.ToArray());
                    }
                }
                if (gap > 0) Thread.Sleep(ch == '\n' ? gap * 3 : gap);
            }
        }

        static readonly string[] Keep = { DataFormats.UnicodeText, DataFormats.Text, DataFormats.Rtf, DataFormats.Html, DataFormats.FileDrop, DataFormats.Bitmap };

        static void Paste(string text)
        {
            DataObject saved = null;
            Program.OnUi(() =>
            {
                try
                {
                    var cur = Clipboard.GetDataObject();
                    if (cur != null)
                    {
                        saved = new DataObject();
                        foreach (var f in Keep)
                            if (cur.GetDataPresent(f)) { try { saved.SetData(f, cur.GetData(f)); } catch { } }
                    }
                }
                catch { saved = null; }
                var d = new DataObject();
                d.SetData(DataFormats.UnicodeText, text.Replace("\r\n", "\n").Replace("\n", "\r\n"));
                // Ask Windows clipboard history, cloud clipboard and clipboard monitors to skip this.
                d.SetData("ExcludeClipboardContentFromMonitorProcessing", new MemoryStream(new byte[] { 0, 0, 0, 0 }));
                d.SetData("CanIncludeInClipboardHistory", new MemoryStream(new byte[] { 0, 0, 0, 0 }));
                d.SetData("CanUploadToCloudClipboard", new MemoryStream(new byte[] { 0, 0, 0, 0 }));
                Clipboard.SetDataObject(d, true, 10, 30);
            });
            Thread.Sleep(30);
            Send(new[] { Key(0x11, false), Key(0x56, false), Key(0x56, true), Key(0x11, true) });
            // The app reads the clipboard after it handles Ctrl+V; give it time before putting things back.
            Thread.Sleep(Math.Min(900, 220 + text.Length / 8));
            Program.OnUi(() =>
            {
                try
                {
                    if (saved != null && saved.GetFormats().Length > 0) Clipboard.SetDataObject(saved, true, 10, 30);
                    else Clipboard.Clear();
                }
                catch { }
            });
        }

        internal static readonly Dictionary<string, ushort> Names = BuildNames();
        static Dictionary<string, ushort> BuildNames()
        {
            var d = new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase)
            {
                {"ctrl",0x11},{"control",0x11},{"shift",0x10},{"alt",0x12},{"win",0x5B},{"windows",0x5B},{"cmd",0x5B},
                {"enter",0x0D},{"return",0x0D},{"tab",0x09},{"esc",0x1B},{"escape",0x1B},{"backspace",0x08},
                {"delete",0x2E},{"del",0x2E},{"insert",0x2D},{"home",0x24},{"end",0x23},{"pageup",0x21},{"pagedown",0x22},
                {"up",0x26},{"down",0x28},{"left",0x25},{"right",0x27},{"space",0x20},{"menu",0x5D},{"apps",0x5D},
                {"printscreen",0x2C},{"capslock",0x14},{"plus",0xBB},{"minus",0xBD},{"comma",0xBC},{"period",0xBE}
            };
            for (int f = 1; f <= 24; f++) d["f" + f] = (ushort)(0x70 + f - 1);
            return d;
        }

        internal static bool IsModifier(ushort vk) { return vk == 0x11 || vk == 0x10 || vk == 0x12 || vk == 0x5B; }

        public static void Keys(List<string> names)
        {
            var mods = new List<ushort>();
            var keys = new List<ushort>();
            foreach (var raw in names)
            {
                string n = raw.Trim();
                ushort vk;
                if (Names.TryGetValue(n, out vk)) { (IsModifier(vk) ? mods : keys).Add(vk); continue; }
                if (n.Length == 1)
                {
                    short scan = Native.VkKeyScan(n[0]);
                    if (scan == -1) throw new ArgumentException("no key for '" + n + "'");
                    int shiftState = (scan >> 8) & 0xFF;
                    if ((shiftState & 1) != 0 && !mods.Contains(0x10)) mods.Add(0x10);
                    keys.Add((ushort)(scan & 0xFF));
                    continue;
                }
                throw new ArgumentException("unknown key: " + n);
            }
            if (keys.Count == 0 && mods.Count > 0) { keys.Add(mods[mods.Count - 1]); mods.RemoveAt(mods.Count - 1); }
            var seq = new List<Native.INPUT>();
            foreach (var m in mods) seq.Add(Key(m, false));
            foreach (var k in keys) seq.Add(Key(k, false));
            for (int i = keys.Count - 1; i >= 0; i--) seq.Add(Key(keys[i], true));
            for (int i = mods.Count - 1; i >= 0; i--) seq.Add(Key(mods[i], true));
            Send(seq.ToArray());
        }
    }

    // ---------------------------------------------------------------- open apps

    static class Opener
    {
        static List<KeyValuePair<string, string>> apps;

        public static Dictionary<string, object> Open(string target)
        {
            target = (target ?? "").Trim();
            if (Regex.IsMatch(target, @"^(https?://|mailto:)\S+$", RegexOptions.IgnoreCase))
            {
                Process.Start(new ProcessStartInfo(target) { UseShellExecute = true });
                return Program.D("how", "address", "name", target);
            }
            if (!Regex.IsMatch(target, @"^[\w .&+()'-]{1,80}$"))
                throw new ArgumentException("That is not an app name or a web address.");

            // Plain program names on the system path or in App Paths: notepad, mspaint, chrome, msedge.
            if (Regex.IsMatch(target, @"^[\w.-]+$"))
            {
                string exe = target.EndsWith(".exe", StringComparison.OrdinalIgnoreCase) ? target : target + ".exe";
                if (InAppPaths(exe) || OnPath(exe))
                {
                    Process.Start(new ProcessStartInfo(exe) { UseShellExecute = true });
                    return Program.D("how", "program", "name", target);
                }
            }
            // Everything in the Start menu, Store apps included.
            var match = FindApp(target);
            if (match == null) { apps = null; match = FindApp(target); }
            if (match == null) throw new ArgumentException("No app called \"" + target + "\" in the Start menu.");
            Process.Start(new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + match.Value.Value + "\"") { UseShellExecute = false });
            return Program.D("how", "start-menu", "name", match.Value.Key);
        }

        static bool InAppPaths(string exe)
        {
            foreach (var root in new[] { Microsoft.Win32.Registry.CurrentUser, Microsoft.Win32.Registry.LocalMachine })
                using (var k = root.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\App Paths\" + exe))
                    if (k != null) return true;
            return false;
        }

        static bool OnPath(string exe)
        {
            foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
            {
                try { if (dir.Length > 0 && File.Exists(Path.Combine(dir.Trim(), exe))) return true; } catch { }
            }
            return false;
        }

        // App names short enough to say after "open": "Google Chrome" is also just "chrome".
        public static string[] SpokenNames()
        {
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "calculator", "notepad", "file explorer", "settings", "paint" };
            foreach (var app in Apps())
            {
                string n = Regex.Replace(app.Key, @"^(Microsoft|Google|Mozilla|Adobe) ", "", RegexOptions.IgnoreCase);
                if (names.Count < 160 && Regex.IsMatch(n, @"^[A-Za-z]{2,}( [A-Za-z0-9]+){0,2}$")) names.Add(n);
            }
            var all = new string[names.Count];
            names.CopyTo(all);
            return all;
        }

        static KeyValuePair<string, string>? FindApp(string name)
        {
            KeyValuePair<string, string>? starts = null, contains = null;
            foreach (var app in Apps())
            {
                if (app.Key.Equals(name, StringComparison.OrdinalIgnoreCase)) return app;
                if (starts == null && app.Key.StartsWith(name, StringComparison.OrdinalIgnoreCase)) starts = app;
                if (contains == null && app.Key.IndexOf(name, StringComparison.OrdinalIgnoreCase) >= 0) contains = app;
            }
            return starts ?? contains;
        }

        static readonly object listing = new object();
        static List<KeyValuePair<string, string>> Apps()
        {
            lock (listing)
            {
                var known = apps;
                if (known != null) return known;
                Exception problem = null;
                var t = new Thread(() => { try { known = ListApps(); } catch (Exception e) { problem = e; } });
                t.SetApartmentState(ApartmentState.STA);
                t.IsBackground = true;
                t.Start();
                t.Join();
                if (known == null) throw problem ?? new InvalidOperationException("Could not read the Start menu.");
                return apps = known;
            }
        }

        // shell:AppsFolder through the Shell COM object; needs an STA thread.
        static List<KeyValuePair<string, string>> ListApps()
        {
            var list = new List<KeyValuePair<string, string>>();
            var st = Type.GetTypeFromProgID("Shell.Application");
            object shell = Activator.CreateInstance(st);
            object folder = st.InvokeMember("NameSpace", BindingFlags.InvokeMethod, null, shell, new object[] { "shell:AppsFolder" });
            object items = folder.GetType().InvokeMember("Items", BindingFlags.InvokeMethod, null, folder, null);
            int count = Convert.ToInt32(items.GetType().InvokeMember("Count", BindingFlags.GetProperty, null, items, null));
            for (int i = 0; i < count; i++)
            {
                object it = items.GetType().InvokeMember("Item", BindingFlags.InvokeMethod, null, items, new object[] { i });
                string n = Convert.ToString(it.GetType().InvokeMember("Name", BindingFlags.GetProperty, null, it, null));
                string p = Convert.ToString(it.GetType().InvokeMember("Path", BindingFlags.GetProperty, null, it, null));
                if (n.Length == 0 || p.Length == 0) continue;
                if (n.IndexOf("uninstall", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                list.Add(new KeyValuePair<string, string>(n, p));
            }
            return list;
        }
    }

    // ---------------------------------------------------------------- hooks: Esc Esc and you taking over

    static class Hooks
    {
        static IntPtr kb = IntPtr.Zero, ms = IntPtr.Zero;
        static readonly Native.HookProc kbProc = KbHook, msProc = MouseHook;
        static long lastEsc, lastTakeover;
        static int anchorX, anchorY;
        static bool paused;
        // Live: you and Pipdo share the PC. While you use the mouse or keyboard it waits, and goes on when you stop.
        const int StillMs = 1600;
        static bool together, byInput;
        static int lastInput;
        static System.Windows.Forms.Timer still;

        public static bool Paused { get { return paused; } }

        public static void Reanchor()
        {
            Native.POINT p;
            Native.GetCursorPos(out p);
            anchorX = p.X;
            anchorY = p.Y;
        }

        // Moving your mouse pauses the agent; the bar then offers Talk, Resume and Stop.
        static void Pause(string by)
        {
            if (paused) return;
            paused = true;
            Program.pill.PausedText = byInput ? "Your turn. I go on when you stop" : by == "mouse" ? "Paused. You moved the mouse" : "Paused";
            Program.pill.SetHold("paused");
            Program.Emit(Program.D("event", "pause", "by", by));
        }

        // Pause from the app or the MCP caller: the same bar, but it never counts as you taking over.
        public static void Hold(string by)
        {
            byInput = false;
            if (paused) { Program.pill.PausedText = "Paused"; Program.pill.SetHold("paused"); }
            Pause(by);
        }

        internal static void Touched(string by)
        {
            lastInput = Environment.TickCount;
            if (paused) return;
            byInput = true;
            Pause(by);
            if (still == null)
            {
                still = new System.Windows.Forms.Timer();
                still.Interval = 150;
                still.Tick += delegate
                {
                    if (!paused || !byInput) { still.Stop(); return; }
                    bool pressed = (Native.GetAsyncKeyState(1) & 0x8000) != 0 || (Native.GetAsyncKeyState(2) & 0x8000) != 0;
                    if (pressed || Program.talking) lastInput = Environment.TickCount;
                    else if (Environment.TickCount - lastInput > StillMs) Resume("still");
                };
            }
            still.Start();
        }

        public static void Resume(string by)
        {
            if (!paused) return;
            paused = byInput = false;
            Reanchor();
            if (!Program.talking) Program.pill.SetHold("");
            Program.Emit(Program.D("event", "resume", "by", by));
        }

        public static void Arm(bool on, bool with)
        {
            together = on && with;
            if (on && kb == IntPtr.Zero)
            {
                IntPtr mod = Native.GetModuleHandle(null);
                kb = Native.SetWindowsHookEx(13, kbProc, mod, 0);
                ms = Native.SetWindowsHookEx(14, msProc, mod, 0);
                Native.POINT p;
                Native.GetCursorPos(out p);
                anchorX = p.X;
                anchorY = p.Y;
            }
            else if (!on)
            {
                if (kb != IntPtr.Zero) Native.UnhookWindowsHookEx(kb);
                if (ms != IntPtr.Zero) Native.UnhookWindowsHookEx(ms);
                kb = ms = IntPtr.Zero;
                paused = byInput = false;
                Program.pill.SetHold("");
            }
        }

        static void Takeover(string by)
        {
            long now = Environment.TickCount;
            if (now - lastTakeover < 1500) return;
            lastTakeover = now;
            Program.Emit(Program.D("event", "takeover", "by", by));
        }

        static IntPtr KbHook(int code, IntPtr w, IntPtr l)
        {
            if (code >= 0 && !Program.talking && !Ear.Active)
            {
                var k = (Native.KBDLLHOOKSTRUCT)Marshal.PtrToStructure(l, typeof(Native.KBDLLHOOKSTRUCT));
                int msg = w.ToInt32();
                bool injected = (k.flags & 0x10) != 0;
                bool down = msg == 0x100 || msg == 0x104;
                if (!injected && down)
                {
                    if (k.vkCode == 0x1B)
                    {
                        long now = Environment.TickCount;
                        Program.pill.CancelAsk("esc");
                        if (now - lastEsc < 1000) { lastEsc = 0; Program.Emit(Program.D("event", "stop", "by", "esc")); }
                        else lastEsc = now;
                    }
                    else if (k.vkCode != 0x10 && k.vkCode != 0x11 && k.vkCode != 0x12 && k.vkCode != 0xA0 && k.vkCode != 0xA1 &&
                             k.vkCode != 0xA2 && k.vkCode != 0xA3 && k.vkCode != 0xA4 && k.vkCode != 0xA5 &&
                             !Program.talk.IsShortcut((int)k.vkCode)) // talking to Pipdo is not taking over
                    {
                        if (together) Touched("keyboard"); else Takeover("keyboard");
                    }
                }
            }
            return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
        }

        static IntPtr MouseHook(int code, IntPtr w, IntPtr l)
        {
            if (code >= 0 && !Program.talking && !Ear.Active)
            {
                var m = (Native.MSLLHOOKSTRUCT)Marshal.PtrToStructure(l, typeof(Native.MSLLHOOKSTRUCT));
                int msg = w.ToInt32();
                bool injected = (m.flags & 0x01) != 0;
                if (injected) { anchorX = m.pt.X; anchorY = m.pt.Y; }
                else if (!Program.OverOverlay(m.pt.X, m.pt.Y))
                {
                    if (msg == 0x200)
                    {
                        int dx = m.pt.X - anchorX, dy = m.pt.Y - anchorY;
                        if (paused) { if (byInput) lastInput = Environment.TickCount; }
                        else if (dx * dx + dy * dy > 40 * 40) { if (together) Touched("mouse"); else Pause("mouse"); }
                    }
                    else if (msg == 0x201 || msg == 0x204 || msg == 0x207 || msg == 0x20A || msg == 0x20E) { if (together) Touched("mouse"); else Takeover("mouse"); }
                }
            }
            return Native.CallNextHookEx(IntPtr.Zero, code, w, l);
        }
    }

    // ---------------------------------------------------------------- overlay windows

    // A per-pixel-alpha window that never takes focus and is left out of screenshots.
    class LayeredForm : Form
    {
        readonly bool clickThrough;
        bool shown;
        public Rectangle ScreenRect { get; private set; }

        public LayeredForm(bool clickThrough)
        {
            this.clickThrough = clickThrough;
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x00080000 | 0x08000000 | 0x00000080 | 0x00000008;
                if (clickThrough) cp.ExStyle |= 0x00000020;
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try { Native.SetWindowDisplayAffinity(Handle, 0x11); } catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x21) { m.Result = new IntPtr(3); return; } // WM_MOUSEACTIVATE: MA_NOACTIVATE
            base.WndProc(ref m);
        }

        protected float Scale()
        {
            try { return Math.Max(1f, Native.GetDpiForWindow(Handle) / 96f); } catch { return 1f; }
        }

        protected void Present(Bitmap bmp, int x, int y)
        {
            if (Program.TestDir != null)
            {
                using (var ms = new MemoryStream())
                {
                    bmp.Save(ms, ImageFormat.Png);
                    try { File.WriteAllBytes(Path.Combine(Program.TestDir, GetType().Name + ".png"), ms.ToArray()); } catch { }
                }
                return;
            }
            IntPtr screenDc = Native.GetDC(IntPtr.Zero);
            IntPtr memDc = Native.CreateCompatibleDC(screenDc);
            IntPtr hBmp = bmp.GetHbitmap(Color.FromArgb(0));
            IntPtr old = Native.SelectObject(memDc, hBmp);
            var size = new Native.SIZE { cx = bmp.Width, cy = bmp.Height };
            var src = new Native.POINT { X = 0, Y = 0 };
            var top = new Native.POINT { X = x, Y = y };
            var blend = new Native.BLENDFUNCTION { BlendOp = 0, BlendFlags = 0, SourceConstantAlpha = 255, AlphaFormat = 1 };
            Native.UpdateLayeredWindow(Handle, screenDc, ref top, ref size, memDc, ref src, 0, ref blend, 2);
            Native.SelectObject(memDc, old);
            Native.DeleteObject(hBmp);
            Native.DeleteDC(memDc);
            Native.ReleaseDC(IntPtr.Zero, screenDc);
            ScreenRect = new Rectangle(x, y, bmp.Width, bmp.Height);
            if (!shown) { Native.ShowWindow(Handle, 4); shown = true; }
            Native.SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
        }

        protected void Conceal()
        {
            if (shown) { Native.ShowWindow(Handle, 0); shown = false; }
            ScreenRect = Rectangle.Empty;
        }

        internal static GraphicsPath Rounded(RectangleF r, float radius)
        {
            var p = new GraphicsPath();
            float d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
            p.AddArc(r.X, r.Y, d, d, 180, 90);
            p.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            p.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            p.CloseFigure();
            return p;
        }

        internal static FontFamily UiFont()
        {
            foreach (var n in new[] { "Segoe UI Variable Text", "Segoe UI" })
            {
                try { return new FontFamily(n); } catch { }
            }
            return FontFamily.GenericSansSerif;
        }
    }

    // The status bar at the top of the screen: what the agent is doing, Stop, and Allow / Cancel.
    class Pill : LayeredForm
    {
        static readonly Color Body = Color.FromArgb(244, 23, 26, 53);
        static readonly Color Mint = Color.FromArgb(255, 101, 231, 191);
        static readonly Color Amber = Color.FromArgb(255, 224, 160, 53);
        static readonly Color Rose = Color.FromArgb(255, 240, 138, 128);
        static readonly FontFamily Family = UiFont();

        string state = "hidden", text = "";
        // Shown over the agent's own state: "paused" (you moved the mouse), "talk" (you are typing to it), "ask" (it asked you).
        string hold = "";
        public string PausedText = "Paused";
        int screen = -1;
        bool bottom;
        int askMs;
        DateTime since = DateTime.UtcNow;
        Action<bool, string> answer;
        readonly List<KeyValuePair<RectangleF, Action>> hits = new List<KeyValuePair<RectangleF, Action>>();
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();

        public Pill() : base(false)
        {
            timer.Interval = 80;
            timer.Tick += delegate
            {
                if (state == "confirm" && (DateTime.UtcNow - since).TotalMilliseconds >= askMs) Answer(false, "timeout");
                if ((state == "done" || state == "error") && (DateTime.UtcNow - since).TotalMilliseconds > 3500) { state = "hidden"; }
                Render();
            };
        }

        public void SetState(string s, string t, int scr)
        {
            if (state == "confirm" && s != "confirm") Answer(false, "replaced");
            state = s;
            text = t ?? "";
            if (scr >= 0) screen = scr;
            since = DateTime.UtcNow;
            if (s == "hidden") { bottom = false; hold = ""; }
            Render();
        }

        public void SetHold(string h)
        {
            hold = h ?? "";
            Render();
        }

        public void Ask(string t, int ms, Action<bool, string> cb)
        {
            answer = cb;
            askMs = ms;
            state = "confirm";
            text = t ?? "";
            since = DateTime.UtcNow;
            Render();
        }

        public void CancelAsk(string by) { if (state == "confirm") Answer(false, by); }

        void Answer(bool ok, string by)
        {
            var cb = answer;
            answer = null;
            if (state == "confirm") { state = "working"; text = ok ? "Allowed" : "Cancelled"; since = DateTime.UtcNow; }
            if (cb != null) cb(ok, by);
            Render();
        }

        public void Avoid(int x, int y)
        {
            if (state == "hidden" || ScreenRect.IsEmpty) return;
            var r = ScreenRect;
            r.Inflate(24, 24);
            if (r.Contains(x, y)) { bottom = !bottom; Render(); }
        }

        Screen Target()
        {
            var all = Screen.AllScreens;
            return screen >= 0 && screen < all.Length ? all[screen] : Screen.PrimaryScreen;
        }

        void Render()
        {
            if (state == "hidden") { timer.Stop(); Conceal(); return; }
            if (!timer.Enabled) timer.Start();
            float s = Scale();
            float H = 52 * s, pad = 17 * s, dot = 10 * s, gap = 10 * s, m = 12 * s;
            using (var fText = new Font(Family, 17f * s, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var fBtn = new Font(Family, 15f * s, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var fHint = new Font(Family, 14f * s, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var probe = new Bitmap(1, 1))
            using (var pg = Graphics.FromImage(probe))
            {
                var fmt = new StringFormat(StringFormat.GenericTypographic) { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap, LineAlignment = StringAlignment.Center };
                string look = hold.Length > 0 && (state == "working") ? hold : state;
                string shown = look == "paused" ? PausedText : look == "talk" ? "Waiting while you type" : look == "hear" ? "Listening to you" : look == "ask" ? "It asked you something" : text;
                if (state == "confirm")
                {
                    int left = Math.Max(0, (int)Math.Ceiling((askMs - (DateTime.UtcNow - since).TotalMilliseconds) / 1000.0));
                    shown = text + "  ·  " + left + "s";
                }
                float textW = Math.Min(pg.MeasureString(shown, fText, 2000, fmt).Width + 2, 460 * s);
                string hint = "Esc Esc";
                float hintW = pg.MeasureString(hint, fHint, 400, fmt).Width + 2;
                float bh = 34 * s;
                Color ghost = Color.FromArgb(40, 255, 255, 255), dark = Color.FromArgb(255, 23, 26, 53);
                var buttons = new List<Tuple<string, float, Color, Color, Action>>();
                Action stop = () => Program.Emit(Program.D("event", "stop", "by", "button"));
                Action talkNow = () => Program.talk.Open("note", "", false, 0);
                if (look == "working")
                {
                    // In Live you talk without a button, and typing has its own on the live bar.
                    if (!Program.live.On) buttons.Add(Tuple.Create("Talk", 56 * s, ghost, Color.White, talkNow));
                    buttons.Add(Tuple.Create("Stop", 56 * s, ghost, Color.White, stop));
                }
                else if (look == "paused")
                {
                    if (!Program.live.On) buttons.Add(Tuple.Create("Talk", 56 * s, ghost, Color.White, talkNow));
                    buttons.Add(Tuple.Create("Resume", 74 * s, Mint, dark, (Action)(() => Hooks.Resume("button"))));
                    buttons.Add(Tuple.Create("Stop", 56 * s, ghost, Color.White, stop));
                }
                else if (look == "talk" || look == "ask" || look == "hear")
                {
                    buttons.Add(Tuple.Create("Stop", 56 * s, ghost, Color.White, stop));
                }
                else if (look == "confirm")
                {
                    buttons.Add(Tuple.Create("Cancel", 70 * s, ghost, Color.White, (Action)(() => Answer(false, "button"))));
                    buttons.Add(Tuple.Create("Allow", 70 * s, Amber, dark, (Action)(() => Answer(true, "button"))));
                }
                bool showHint = look == "working";
                float rightW = showHint ? hintW + gap : 0;
                for (int i = 0; i < buttons.Count; i++) rightW += buttons[i].Item2 + (i > 0 ? 8 * s : 0);
                textW = Math.Min(textW, Math.Max(60 * s, Target().WorkingArea.Width - rightW - pad * 2 - dot - gap * 3 - m * 2));
                float W = pad + dot + gap + textW + (rightW > 0 ? gap * 1.6f + rightW : 0) + pad;
                int bw = (int)Math.Ceiling(W + 2 * m), bhh = (int)Math.Ceiling(H + 2 * m);
                using (var bmp = new Bitmap(bw, bhh, PixelFormat.Format32bppArgb))
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    g.Clear(Color.Transparent);
                    var body = new RectangleF(m, m, W, H);
                    for (int k = 6; k >= 1; k--)
                    {
                        var sh = body;
                        sh.Inflate(k * s, k * s);
                        sh.Offset(0, 2 * s);
                        using (var p = Rounded(sh, sh.Height / 2))
                        using (var b = new SolidBrush(Color.FromArgb(9, 0, 0, 0))) g.FillPath(b, p);
                    }
                    using (var p = Rounded(body, H / 2))
                    {
                        using (var b = new SolidBrush(Body)) g.FillPath(b, p);
                        using (var pen = new Pen(Color.FromArgb(46, 255, 255, 255), 1f)) g.DrawPath(pen, p);
                    }
                    float cx = m + pad, cy = m + H / 2;
                    Color dc = look == "confirm" || look == "paused" || look == "talk" || look == "ask" || look == "hear" ? Amber : look == "error" ? Rose : Mint;
                    if (look == "working")
                    {
                        double ph = (DateTime.UtcNow - since).TotalMilliseconds / 900.0 * Math.PI * 2;
                        int ga = (int)(70 + 60 * Math.Sin(ph));
                        using (var b = new SolidBrush(Color.FromArgb(Math.Max(0, ga), dc))) g.FillEllipse(b, cx - dot * 0.5f, cy - dot, dot * 2, dot * 2);
                    }
                    if (look == "done")
                    {
                        using (var pen = new Pen(dc, 2f * s) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                            g.DrawLines(pen, new[] { new PointF(cx, cy), new PointF(cx + dot * 0.4f, cy + dot * 0.45f), new PointF(cx + dot, cy - dot * 0.5f) });
                    }
                    else
                    {
                        using (var b = new SolidBrush(dc)) g.FillEllipse(b, cx, cy - dot / 2, dot, dot);
                    }
                    var tr = new RectangleF(cx + dot + gap, m, textW, H);
                    using (var b = new SolidBrush(Color.FromArgb(246, 255, 255, 255))) g.DrawString(shown, fText, b, tr, fmt);
                    float x = tr.Right + gap * 1.6f;
                    var center = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center };
                    hits.Clear();
                    if (showHint)
                    {
                        using (var b = new SolidBrush(Color.FromArgb(225, 255, 255, 255))) g.DrawString(hint, fHint, b, new RectangleF(x, m, hintW, H), fmt);
                        x += hintW + gap;
                    }
                    foreach (var bt in buttons)
                    {
                        var r = new RectangleF(x, cy - bh / 2, bt.Item2, bh);
                        Button(g, r, bt.Item1, bt.Item3, bt.Item4, fBtn, center);
                        hits.Add(new KeyValuePair<RectangleF, Action>(r, bt.Item5));
                        x += bt.Item2 + 8 * s;
                    }
                    var wa = Target().WorkingArea;
                    int px = wa.Left + (wa.Width - bw) / 2;
                    int py = bottom ? wa.Bottom - bhh - (int)(6 * s) : wa.Top + (int)(4 * s);
                    Present(bmp, px, py);
                }
            }
        }

        static void Button(Graphics g, RectangleF r, string label, Color fill, Color ink, Font f, StringFormat fmt)
        {
            using (var p = Rounded(r, r.Height / 2))
            using (var b = new SolidBrush(fill)) g.FillPath(b, p);
            using (var b = new SolidBrush(ink)) g.DrawString(label, f, b, r, fmt);
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            var pt = new PointF(e.X, e.Y);
            bool over = false;
            foreach (var h in hits) if (h.Key.Contains(pt)) over = true;
            Cursor = over ? Cursors.Hand : Cursors.Default;
            base.OnMouseMove(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            var pt = new PointF(e.X, e.Y);
            foreach (var h in hits.ToArray())
            {
                if (h.Key.Contains(pt)) { h.Value(); break; }
            }
            base.OnMouseDown(e);
        }
    }

    // A brief ring where the agent is about to click. Click-through.
    class Ring : LayeredForm
    {
        int cx, cy;
        DateTime start;
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();

        public Ring() : base(true)
        {
            timer.Interval = 16;
            timer.Tick += delegate { Draw(); };
        }

        public void Flash(int x, int y)
        {
            cx = x;
            cy = y;
            start = DateTime.UtcNow;
            timer.Start();
            Draw();
        }

        void Draw()
        {
            double t = (DateTime.UtcNow - start).TotalMilliseconds / 520.0;
            if (t >= 1) { timer.Stop(); Conceal(); return; }
            float s = Scale();
            int size = (int)(76 * s);
            double e = 1 - Math.Pow(1 - t, 3);
            float r = (float)(30 - 18 * e) * s;
            int alpha = (int)(255 * (t < 0.7 ? 1 : (1 - t) / 0.3));
            using (var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                float c = size / 2f;
                using (var halo = new Pen(Color.FromArgb(alpha / 3, 23, 26, 53), 6f * s)) g.DrawEllipse(halo, c - r, c - r, 2 * r, 2 * r);
                using (var pen = new Pen(Color.FromArgb(alpha, 224, 160, 53), 2.5f * s)) g.DrawEllipse(pen, c - r, c - r, 2 * r, 2 * r);
                using (var b = new SolidBrush(Color.FromArgb(alpha, 224, 160, 53))) g.FillEllipse(b, c - 3 * s, c - 3 * s, 6 * s, 6 * s);
                Present(bmp, cx - size / 2, cy - size / 2);
            }
        }
    }

    // A label beside the point the pointer is heading to, saying what it will do there. Click-through.
    class Tag : LayeredForm
    {
        static readonly FontFamily Family = UiFont();
        static readonly Color Body = Color.FromArgb(236, 23, 26, 53);
        static readonly Color Mint = Color.FromArgb(255, 101, 231, 191);
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();

        public Tag() : base(true)
        {
            timer.Tick += delegate { timer.Stop(); Conceal(); };
        }

        public void ShowAt(int x, int y, string text, int ms)
        {
            float s = Scale();
            using (var f = new Font(Family, 15f * s, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var probe = new Bitmap(1, 1))
            using (var pg = Graphics.FromImage(probe))
            {
                var fmt = new StringFormat(StringFormat.GenericTypographic) { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap, LineAlignment = StringAlignment.Center };
                float tw = Math.Min(pg.MeasureString(text, f, 2000, fmt).Width + 2, 320 * s);
                float pad = 12 * s, H = 36 * s, dot = 7 * s, gap = 7 * s, m = 6 * s;
                float W = pad + dot + gap + tw + pad;
                int bw = (int)Math.Ceiling(W + 2 * m), bh = (int)Math.Ceiling(H + 2 * m);
                using (var bmp = new Bitmap(bw, bh, PixelFormat.Format32bppArgb))
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    g.Clear(Color.Transparent);
                    var body = new RectangleF(m, m, W, H);
                    for (int k = 4; k >= 1; k--)
                    {
                        var sh = body;
                        sh.Inflate(k * s, k * s);
                        sh.Offset(0, 2 * s);
                        using (var p = Rounded(sh, sh.Height / 2))
                        using (var b = new SolidBrush(Color.FromArgb(10, 0, 0, 0))) g.FillPath(b, p);
                    }
                    using (var p = Rounded(body, H / 2))
                    {
                        using (var b = new SolidBrush(Body)) g.FillPath(b, p);
                        using (var pen = new Pen(Color.FromArgb(90, 101, 231, 191), 1f)) g.DrawPath(pen, p);
                    }
                    using (var b = new SolidBrush(Mint)) g.FillEllipse(b, m + pad, m + H / 2 - dot / 2, dot, dot);
                    using (var b = new SolidBrush(Color.White)) g.DrawString(text, f, b, new RectangleF(m + pad + dot + gap, m, tw, H), fmt);
                    // Below and to the right of the point, flipped near the screen's edges.
                    var wa = Screen.FromPoint(new Point(x, y)).Bounds;
                    int px = x + (int)(18 * s), py = y + (int)(16 * s);
                    if (px + bw > wa.Right) px = x - bw - (int)(8 * s);
                    if (py + bh > wa.Bottom) py = y - bh - (int)(8 * s);
                    Present(bmp, px, py);
                }
            }
            timer.Stop();
            timer.Interval = Math.Max(300, ms);
            timer.Start();
        }
    }

    // Speaking and listening, with the speech built into Windows. Nothing leaves the laptop.
    static class Voice
    {
        static SpeechSynthesizer synth;
        static readonly bool canListen = Probe();

        public static bool CanListen { get { return canListen; } }
        public static string Language { get; private set; }

        static bool Probe()
        {
            Language = "";
            try
            {
                var all = SpeechRecognitionEngine.InstalledRecognizers();
                if (all.Count == 0) return false;
                Language = all[0].Culture.EnglishName;
                foreach (var r in all) if (r.Culture.Equals(CultureInfo.CurrentUICulture)) Language = r.Culture.EnglishName;
                return true;
            }
            catch { return false; }
        }

        // What it is saying, or said last, and when it stopped: in Live the open microphone hears it too.
        public static string Said { get; private set; }
        public static DateTime EndedAt { get; private set; }
        static DateTime askedAt;
        public static bool Busy
        {
            get
            {
                try { return synth != null && (synth.State == SynthesizerState.Speaking || (DateTime.UtcNow - askedAt).TotalMilliseconds < 300); }
                catch { return false; }
            }
        }

        public static void Say(string text, bool queue = false)
        {
            if (string.IsNullOrEmpty(text)) return;
            // The tests look at what it would say; they make no sound.
            if (Program.TestDir != null) { Said = text; return; }
            try
            {
                if (synth == null)
                {
                    synth = new SpeechSynthesizer();
                    synth.SetOutputToDefaultAudioDevice();
                    synth.SpeakCompleted += delegate { EndedAt = DateTime.UtcNow; };
                }
                if (!queue) synth.SpeakAsyncCancelAll();
                Said = queue && Busy ? Said + " " + text : text;
                askedAt = DateTime.UtcNow;
                synth.SpeakAsync(text);
            }
            catch { }
        }

        public static void Hush()
        {
            try { if (synth != null) synth.SpeakAsyncCancelAll(); }
            catch { }
        }
    }

    // Listens through Windows speech on this PC, for the shortcut, the answer box and the app alike.
    // The microphone is open only from Start until your sentence ends, and nothing is recorded.
    static class Ear
    {
        const int TapMs = 260, PauseMs = 1700, NothingMs = 8000, LongestMs = 60000, WindUpMs = 1500;
        // Live: the pause that ends a sentence, and the longest one before it is passed on anyway.
        const int LivePauseMs = 800, LiveLongestMs = 25000;
        static readonly BlockingCollection<Action> work = new BlockingCollection<Action>();
        static readonly ManualResetEvent idle = new ManualResetEvent(true);
        static readonly List<string> heard = new List<string>();
        static readonly List<List<string>> others = new List<List<string>>();
        static System.Windows.Forms.Timer tick;
        // Only the worker thread touches the engine, so opening a microphone never freezes the bar.
        static SpeechRecognitionEngine engine;
        static string[] phrases = new string[0], apps = new string[0];
        static volatile bool active;
        static int session, key;
        static bool shown, ending;
        static string source = "", guess = "", early;
        static double sure;
        static int counted, level;
        static DateTime started, lastWord, endedAt, lastSent;
        static IntPtr target;
        static Action<string, bool, double> sink;
        // Tests: how long the shortcut counts as held.
        internal static int TestHoldMs;

        // Open for one sentence. Live stays open while you work, so it does not count: your mouse and keys still mean something then.
        public static bool Active { get { return active && source != "live"; } }
        public static bool Live { get { return active && source == "live"; } }
        // Live: you are in the middle of a sentence.
        public static bool Talking { get { return Live && (heard.Count > 0 || guess.Length > 0); } }
        static DateTime sentenceAt;
        static bool inSentence;
        static string sentWords = "";

        public static void Init()
        {
            tick = new System.Windows.Forms.Timer();
            tick.Interval = 30;
            tick.Tick += delegate { Tick(); };
            var ui = SynchronizationContext.Current;
            var t = new Thread(() =>
            {
                // The engine raises its events, in order, on the thread that draws.
                SynchronizationContext.SetSynchronizationContext(ui);
                foreach (var job in work.GetConsumingEnumerable())
                {
                    try { job(); } catch { }
                }
            });
            t.IsBackground = true;
            t.Start();
        }

        // Load the words ahead of time, so the first press answers at once. This opens no microphone.
        public static void Prepare(string[] say, string[] appNames)
        {
            work.Add(() =>
            {
                // Live is using the engine: it keeps the words it has.
                if (Live || (engine != null && Same(say, phrases) && Same(appNames, apps))) return;
                phrases = say;
                apps = appNames;
                if (engine != null) { idle.WaitOne(2000); engine.Dispose(); engine = null; }
                Build();
            });
        }

        static bool Same(string[] a, string[] b) { return string.Join("|", a) == string.Join("|", b); }

        static void Build()
        {
            if (engine != null) return;
            var e = new SpeechRecognitionEngine();
            e.LoadGrammar(new DictationGrammar());
            // Short commands are matched as whole phrases; on their own, dictation often mishears them.
            if (e.RecognizerInfo.Culture.TwoLetterISOLanguageName == "en")
            {
                if (phrases.Length > 0) Load(e, new GrammarBuilder(new Choices(phrases)));
                if (apps.Length > 0)
                {
                    var g = new GrammarBuilder(new Choices("open", "start", "launch"));
                    g.Append(new Choices(apps));
                    Load(e, g);
                }
                var q = new GrammarBuilder(new Choices("search youtube for", "search google for", "search the web for"));
                q.AppendDictation();
                Load(e, q);
                // By default it throws away short phrases it is only fairly sure of, such as "pause".
                try { e.UpdateRecognizerSetting("CFGConfidenceRejectionThreshold", 10); } catch { }
            }
            e.MaxAlternates = 10;
            e.EndSilenceTimeout = TimeSpan.FromMilliseconds(350);
            e.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(600);
            e.AudioLevelUpdated += (o, a) => { level = a.AudioLevel; };
            e.SpeechHypothesized += (o, a) =>
            {
                if (!active || a.Result == null || Echo(a.Result, null)) return;
                guess = a.Result.Text;
                lastWord = DateTime.UtcNow;
            };
            e.SpeechRecognized += (o, a) =>
            {
                if (!active || a.Result == null) return;
                RecognizedPhrase best = a.Result;
                // One or two words on their own are nearly always a command: "costs" was "pause".
                if (!Command(best) && best.Words.Count <= 2 && heard.Count == 0)
                    foreach (var other in a.Result.Alternates)
                        if (Command(other)) { best = other; break; }
                if (Echo(a.Result, best)) { guess = ""; return; }
                Add(best.Text, Command(best) ? Math.Max(0.6, best.Confidence) : best.Confidence);
                // What else it could have been; your AI knows the screen, so it can often tell which one you meant.
                var also = new List<string> { best.Text };
                if (!Command(best))
                    foreach (var other in a.Result.Alternates)
                        if (also.Count < 4 && !also.Contains(other.Text)) also.Add(other.Text);
                others.Add(also);
            };
            e.SpeechRecognitionRejected += (o, a) => { if (active && guess.Length > 0) Add(guess, 0.1); };
            e.RecognizeCompleted += (o, a) =>
            {
                idle.Set();
                work.Add(() => { if (idle.WaitOne(0) && engine != null) engine.SetInputToNull(); });
                Done();
            };
            engine = e;
        }

        // Live: Pipdo's own voice comes back through the microphone. Anything that started while it was speaking is dropped,
        // except a whole command it did not say itself, such as "stop".
        static bool Echo(RecognitionResult r, RecognizedPhrase best)
        {
            if (source != "live") return false;
            double length = r.Audio == null ? 0 : r.Audio.Duration.TotalMilliseconds;
            bool over = Voice.Busy || DateTime.UtcNow.AddMilliseconds(-length - 450) < Voice.EndedAt;
            if (!over) return false;
            if (best == null) return true;
            if (!Command(best) || (Voice.Said ?? "").IndexOf(best.Text, StringComparison.OrdinalIgnoreCase) >= 0) return true;
            Voice.Hush();
            return false;
        }

        static bool Command(RecognizedPhrase p) { return p.Grammar != null && p.Grammar.Name == "command"; }

        static void Load(SpeechRecognitionEngine e, GrammarBuilder g)
        {
            g.Culture = e.RecognizerInfo.Culture;
            e.LoadGrammar(new Grammar(g) { Name = "command" });
        }

        static void Add(string text, double confidence)
        {
            guess = "";
            lastWord = DateTime.UtcNow;
            if (string.IsNullOrEmpty(text)) return;
            heard.Add(text);
            sure += confidence;
            counted++;
        }

        static string Words()
        {
            var all = string.Join(" ", heard.ToArray());
            return (all + " " + guess).Trim();
        }

        // from: "hold" (until you let go of holdKey), "press", "app" (the Pipdo window), "box" (the answer box) or "live" (sentence after sentence).
        public static bool Start(string from, int holdKey, Action<string, bool, double> to)
        {
            if (active || !Voice.CanListen) return false;
            Voice.Hush();
            int s = ++session;
            active = true;
            shown = ending = false;
            source = from;
            key = holdKey;
            sink = to;
            heard.Clear();
            others.Clear();
            guess = sentWords = "";
            inSentence = false;
            early = null;
            sure = counted = level = 0;
            started = lastWord = DateTime.UtcNow;
            lastSent = DateTime.MinValue;
            target = Native.GetForegroundWindow();
            // A quick tap opens the typing panel instead, so a held key shows the bar a moment later.
            if (from != "hold") Reveal();
            tick.Start();
            work.Add(() => Begin(s));
            return true;
        }

        // Tests only: a recording heard at the speed it was spoken, so the pauses between sentences are real.
        sealed class Spoken : FileStream
        {
            readonly DateTime from = DateTime.UtcNow;
            public Spoken(string file) : base(file, FileMode.Open, FileAccess.Read) { Position = 44; }
            public override int Read(byte[] buffer, int offset, int count)
            {
                int n = base.Read(buffer, offset, Math.Min(count, 3200));
                double ahead = Position / 32.0 - (DateTime.UtcNow - from).TotalMilliseconds;
                if (ahead > 0) Thread.Sleep((int)ahead);
                return n;
            }
        }

        static void Begin(int s)
        {
            if (s != session || !active) return;
            string problem = null;
            try
            {
                Build();
                idle.WaitOne(2000);
                if (Program.TestDir != null && source == "live")
                    engine.SetInputToAudioStream(new Spoken(Path.Combine(Program.TestDir, "say.wav")), new System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, System.Speech.AudioFormat.AudioBitsPerSample.Sixteen, System.Speech.AudioFormat.AudioChannel.Mono));
                else if (Program.TestDir != null) engine.SetInputToWaveFile(Path.Combine(Program.TestDir, "say.wav"));
                else engine.SetInputToDefaultAudioDevice();
                idle.Reset();
                engine.RecognizeAsync(RecognizeMode.Multiple);
            }
            catch (Exception)
            {
                idle.Set();
                problem = "Windows can’t open a microphone. Check it under Settings, Privacy, Microphone.";
            }
            Program.pill.BeginInvoke(new Action(() =>
            {
                if (s != session || !active) return;
                if (problem != null) { Fail("error", problem); return; }
                lastWord = DateTime.UtcNow;
                // You let go before the microphone was even open.
                if (ending) work.Add(() => engine.RecognizeAsyncStop());
            }));
        }

        static bool Speaks { get { return source == "hold" || source == "press"; } }

        static void Reveal()
        {
            shown = true;
            if (!Speaks) return;
            Program.bar.Listen(source == "hold" ? "Let go when you’re done" : "Pause, or press the shortcut again, to send   ·   Esc cancels", source == "press", target);
            Program.pill.SetHold("hear");
            // A task that is running waits while you speak.
            Program.Emit(Program.D("event", "talk", "open", true));
        }

        static bool Held(double ms)
        {
            if (TestHoldMs > 0) return ms < TestHoldMs;
            return (Native.GetAsyncKeyState(key) & 0x8000) != 0;
        }

        static void Tick()
        {
            if (!active) { tick.Stop(); return; }
            var now = DateTime.UtcNow;
            double ms = (now - started).TotalMilliseconds;
            string words = Words();
            if (source == "live") { LiveTick(now, words); return; }
            if (!ending)
            {
                if (key != 0)
                {
                    if (!Held(ms))
                    {
                        if (!shown && words.Length == 0) { Drop("tap", null); return; }
                        Stop();
                    }
                    else if (!shown && ms >= TapMs)
                    {
                        if (early != null) { Drop("error", early); return; }
                        Reveal();
                    }
                }
                else
                {
                    double quiet = (now - lastWord).TotalMilliseconds;
                    if (words.Length > 0 && quiet > PauseMs) Stop();
                    else if (words.Length == 0 && quiet > NothingMs) { Drop("nothing", "I didn’t hear anything. Try again a little closer to the microphone."); return; }
                }
                if (ms > LongestMs) Stop();
            }
            else if ((now - endedAt).TotalMilliseconds > WindUpMs)
            {
                // Someone else is still talking: go with the words so far.
                endedAt = now;
                work.Add(() => { if (engine != null) engine.RecognizeAsyncCancel(); });
            }
            if (!shown) return;
            if (Speaks) Program.bar.Hear(words, level);
            if (sink != null) sink(words, false, 0);
            if (source != "box" && (now - lastSent).TotalMilliseconds >= 90)
            {
                lastSent = now;
                Program.Emit(Program.D("event", "voice", "state", "listening", "from", source, "text", words, "level", level));
            }
        }

        static void LiveTick(DateTime now, string words)
        {
            if (words.Length > 0)
            {
                if (!inSentence) { inSentence = true; sentenceAt = now; target = Native.GetForegroundWindow(); }
                double quiet = (now - lastWord).TotalMilliseconds;
                // Words Windows is still deciding on get a little longer.
                if (quiet > (guess.Length == 0 ? LivePauseMs : LivePauseMs + 1400) || (now - sentenceAt).TotalMilliseconds > LiveLongestMs)
                {
                    Sentence();
                    words = "";
                }
            }
            Program.live.Hear(words, level);
            double since = (now - lastSent).TotalMilliseconds;
            if (since < 90 || (words == sentWords && level < 4 && since < 1000)) return;
            lastSent = now;
            sentWords = words;
            Program.Emit(Program.D("event", "voice", "state", "listening", "from", "live", "text", words, "level", level));
        }

        // Live: hand this sentence on and keep listening.
        static void Sentence()
        {
            string words = Words();
            double confidence = counted == 0 ? 0 : sure / counted;
            var also = Others(words);
            heard.Clear();
            others.Clear();
            guess = "";
            sure = counted = 0;
            inSentence = false;
            if (words.Length > 0) Program.Emit(Program.D("event", "spoken", "text", words, "sure", Math.Round(confidence, 2), "hwnd", target.ToInt64(), "live", true, "also", also));
        }

        static string[] Others(string words)
        {
            var list = new List<string>();
            for (int k = 1; k < 4; k++)
            {
                string t = string.Join(" ", others.ConvertAll(o => o.Count > k ? o[k] : o[0]).ToArray());
                if (t.Length > 0 && !t.Equals(words, StringComparison.OrdinalIgnoreCase) && !list.Exists(x => x.Equals(t, StringComparison.OrdinalIgnoreCase))) list.Add(t);
            }
            return list.ToArray();
        }

        // The sentence is over: finish hearing it, then hand it on.
        public static void Stop()
        {
            if (!active || ending) return;
            ending = true;
            endedAt = DateTime.UtcNow;
            if (Speaks) Program.bar.Finish();
            work.Add(() => { if (engine != null && !idle.WaitOne(0)) engine.RecognizeAsyncStop(); });
        }

        // It can't listen. While a press may still be a tap, wait: a tap opens the typing panel, with or without a microphone.
        static void Fail(string by, string problem)
        {
            if (active && source == "hold" && !shown && !ending) early = problem;
            else Drop(by, problem);
        }

        // Forget it: nothing you said is used.
        public static void Drop(string by, string problem)
        {
            if (!active) return;
            bool speaks = Speaks, seen = shown;
            string from = source;
            var to = sink;
            Close();
            work.Add(() => { if (engine != null && !idle.WaitOne(0)) engine.RecognizeAsyncCancel(); });
            if (to != null) to(null, true, 0);
            if (speaks)
            {
                if (problem != null) Program.bar.Sorry(problem); else Program.bar.Off();
                if (seen) Program.Emit(Program.D("event", "talk", "open", false));
            }
            if (from != "box" && seen) Program.Emit(Program.D("event", "voice", "state", "off", "from", from, "text", "", "level", 0, "problem", problem ?? ""));
            if (by == "tap") Program.Emit(Program.D("event", "shortcut"));
        }

        static void Close()
        {
            active = false;
            session++;
            sink = null;
            tick.Stop();
            Hooks.Reanchor();
            if (Speaks) Program.pill.SetHold(Hooks.Paused ? "paused" : "");
        }

        static void Done()
        {
            if (!active) return;
            if (source == "live")
            {
                Sentence();
                Drop("ended", Program.TestDir != null ? null : "The microphone stopped. Press Unmute to try again.");
                return;
            }
            string words = Words();
            double confidence = counted == 0 ? 0 : sure / counted;
            if (words.Length == 0) { Fail("nothing", "I didn’t catch that. Try again a little closer to the microphone."); return; }
            string from = source;
            bool speaks = Speaks, seen = shown;
            var to = sink;
            var hwnd = target;
            Close();
            if (to != null) { to(words, true, confidence); return; }
            Program.Emit(Program.D("event", "voice", "state", speaks ? "off" : "done", "from", from, "text", words, "level", 0, "problem", ""));
            if (!speaks) return;
            Program.bar.Think(words);
            Program.Emit(Program.D("event", "spoken", "text", words, "sure", Math.Round(confidence, 2), "hwnd", hwnd.ToInt64(), "also", Others(words)));
            if (seen) Program.Emit(Program.D("event", "talk", "open", false));
        }
    }

    // What you see while Pipdo listens: your voice as moving bars, your words as they are heard,
    // then a short countdown you can cancel. Never takes focus; left out of screenshots.
    class VoiceBar : LayeredForm
    {
        const int Waves = 22, EscId = 81;
        static readonly Color Body = Color.FromArgb(246, 23, 26, 53);
        static readonly Color Mint = Color.FromArgb(255, 101, 231, 191);
        static readonly Color Amber = Color.FromArgb(255, 224, 160, 53);
        static readonly Color Soft = Color.FromArgb(255, 190, 200, 232);
        static readonly FontFamily Family = UiFont();
        readonly float[] wave = new float[Waves];
        readonly List<KeyValuePair<RectangleF, Action>> hits = new List<KeyValuePair<RectangleF, Action>>();
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        string phase = "off", text = "", hint = "";
        string fitFor, fitted;
        float smooth;
        int level, countMs;
        bool escOn;
        DateTime since;
        IntPtr near;

        [DllImport("user32.dll")]
        static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
        [DllImport("user32.dll")]
        static extern bool UnregisterHotKey(IntPtr window, int id);

        public VoiceBar() : base(false)
        {
            timer.Interval = 33;
            timer.Tick += delegate { Step(); };
        }

        // Esc belongs to the bar only while it is waiting for you.
        void Esc(bool on)
        {
            if (on == escOn) return;
            if (on) escOn = RegisterHotKey(Handle, EscId, 0x4000, 0x1B);
            else { UnregisterHotKey(Handle, EscId); escOn = false; }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x312 && m.WParam.ToInt32() == EscId)
            {
                if (phase == "count") Answer(false, "esc"); else Ear.Drop("esc", null);
                return;
            }
            base.WndProc(ref m);
        }

        void Show(string p, string t, string h, bool esc)
        {
            phase = p;
            text = t ?? "";
            hint = h;
            since = DateTime.UtcNow;
            Esc(esc);
            timer.Start();
            Render();
        }

        public void Listen(string h, bool esc, IntPtr nearWindow)
        {
            if (phase == "count") Answer(false, "again");
            near = nearWindow;
            Array.Clear(wave, 0, Waves);
            smooth = level = 0;
            Show("listen", "", h, esc);
        }

        public void Hear(string t, int volume)
        {
            text = t ?? "";
            level = volume;
        }

        public void Finish() { if (phase == "listen") { phase = "finish"; hint = "One moment…"; level = 0; } }
        public void Think(string t) { Show("think", t, "One moment…", false); }
        public void Sorry(string t) { Show("sorry", t, "", false); }
        public void Count(string t, string h, int ms) { countMs = Math.Max(600, ms); Show("count", t, h, true); }

        public void Off()
        {
            if (phase == "count") { Answer(false, "app"); return; }
            Hide2();
        }

        // You pressed the shortcut again during the countdown: you want to say it differently.
        public void Again() { if (phase == "count") Answer(false, "again"); }

        void Hide2()
        {
            phase = "off";
            Esc(false);
            timer.Stop();
            Conceal();
        }

        void Answer(bool go, string by)
        {
            if (phase != "count") return;
            Hide2();
            Program.Emit(Program.D("event", "countdown", "go", go, "by", by));
        }

        void Step()
        {
            double ms = (DateTime.UtcNow - since).TotalMilliseconds;
            if (phase == "count" && ms >= countMs) { Answer(true, "time"); return; }
            if ((phase == "sorry" && ms > 3200) || (phase == "think" && ms > 6000)) { Hide2(); return; }
            // Quick to rise, slower to fall, the way a voice looks on a meter.
            float want = phase == "listen" ? Math.Min(1f, level / 55f) : 0;
            smooth += (want - smooth) * (want > smooth ? 0.6f : 0.25f);
            Array.Copy(wave, 1, wave, 0, Waves - 1);
            wave[Waves - 1] = smooth;
            Render();
        }

        static float TextHeight(Graphics g, string t, Font f, float w, StringFormat fmt) { return g.MeasureString(t, f, new SizeF(w, 4000), fmt).Height; }

        // Two lines at most; a long sentence keeps its end, which is the part you just said.
        string Fit(Graphics g, string t, Font f, float w, float max, StringFormat fmt)
        {
            string id = w + "|" + t;
            if (id == fitFor) return fitted;
            string s = t;
            while (s.Length > 0 && TextHeight(g, s.Length < t.Length ? "… " + s : s, f, w, fmt) > max)
            {
                int i = s.IndexOf(' ');
                if (i < 0) break;
                s = s.Substring(i + 1);
            }
            fitFor = id;
            return fitted = s.Length < t.Length ? "… " + s : s;
        }

        void Render()
        {
            if (phase == "off") return;
            float s = Scale(), m = 14 * s, pad = 20 * s;
            var wa = near == IntPtr.Zero ? Screen.PrimaryScreen.WorkingArea : Screen.FromHandle(near).WorkingArea;
            float W = Math.Min(620 * s, wa.Width - 2 * m - 8);
            bool count = phase == "count", sorry = phase == "sorry";
            using (var fText = new Font(Family, 19f * s, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var fHint = new Font(Family, 14.5f * s, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var fBtn = new Font(Family, 15f * s, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var probe = new Bitmap(1, 1))
            using (var pg = Graphics.FromImage(probe))
            using (var fmt = new StringFormat(StringFormat.GenericTypographic) { Trimming = StringTrimming.EllipsisWord })
            using (var center = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            {
                float left = count || sorry ? 40 * s : 112 * s, btnW = count ? 78 * s + 8 * s + 102 * s : 0;
                float textW = W - pad * 2 - left - 16 * s - (count ? btnW + 14 * s : 0);
                float line = TextHeight(pg, "Ag", fText, textW, fmt);
                string shown = text.Length > 0 ? Fit(pg, text, fText, textW, line * 2.2f, fmt) : phase == "listen" ? "I’m listening…" : "";
                float th = Math.Max(line, Math.Min(line * 2.1f, TextHeight(pg, shown, fText, textW, fmt)));
                float hh = hint.Length > 0 ? 24 * s : 0;
                float H = Math.Max(64 * s, th + hh + 28 * s);
                int bw = (int)Math.Ceiling(W + 2 * m), bh = (int)Math.Ceiling(H + 2 * m);
                using (var bmp = new Bitmap(bw, bh, PixelFormat.Format32bppArgb))
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    g.Clear(Color.Transparent);
                    var body = new RectangleF(m, m, W, H);
                    float radius = 24 * s;
                    for (int k = 7; k >= 1; k--)
                    {
                        var sh = body;
                        sh.Inflate(k * s, k * s);
                        sh.Offset(0, 2 * s);
                        using (var p = Rounded(sh, radius + k * s))
                        using (var b = new SolidBrush(Color.FromArgb(8, 0, 0, 0))) g.FillPath(b, p);
                    }
                    using (var p = Rounded(body, radius))
                    {
                        using (var b = new SolidBrush(Body)) g.FillPath(b, p);
                        using (var pen = new Pen(phase == "listen" ? Color.FromArgb(120, Mint) : Color.FromArgb(46, 255, 255, 255), 1.2f * s)) g.DrawPath(pen, p);
                    }
                    float cy = m + H / 2, x0 = m + pad;
                    if (count) Ring(g, x0 + left / 2, cy, 17 * s, s, fBtn, center);
                    else if (sorry) { using (var b = new SolidBrush(Amber)) g.FillEllipse(b, x0 + left / 2 - 6 * s, cy - 6 * s, 12 * s, 12 * s); }
                    else Wave(g, x0, cy, left, s);
                    float tx = x0 + left + 16 * s, ty = m + (H - th - hh) / 2;
                    using (var b = new SolidBrush(text.Length == 0 ? Soft : Color.FromArgb(250, 255, 255, 255))) g.DrawString(shown, fText, b, new RectangleF(tx, ty, textW, th + 2 * s), fmt);
                    if (hh > 0)
                        using (var b = new SolidBrush(Soft)) g.DrawString(hint, fHint, b, new RectangleF(tx, ty + th + 5 * s, textW, 22 * s), fmt);
                    hits.Clear();
                    if (count)
                    {
                        float h = 36 * s, bx = m + W - pad - btnW + 4 * s;
                        Btn(g, new RectangleF(bx, cy - h / 2, 78 * s, h), "Cancel", Color.FromArgb(40, 255, 255, 255), Color.White, fBtn, center, () => Answer(false, "button"));
                        Btn(g, new RectangleF(bx + 86 * s, cy - h / 2, 102 * s, h), "Start now", Mint, Color.FromArgb(255, 23, 26, 53), fBtn, center, () => Answer(true, "button"));
                    }
                    var pr = Program.pill.ScreenRect;
                    int px = wa.Left + (wa.Width - bw) / 2;
                    int py = pr.IsEmpty || !wa.IntersectsWith(pr) || pr.Top > wa.Top + wa.Height / 2 ? wa.Top + (int)(4 * s) : pr.Bottom - (int)(12 * s);
                    Present(bmp, px, py);
                }
            }
        }

        void Wave(Graphics g, float x, float cy, float w, float s)
        {
            float gap = w / Waves, bw = gap * 0.55f;
            bool live = phase == "listen";
            double beat = (DateTime.UtcNow - since).TotalMilliseconds / 260.0;
            for (int i = 0; i < Waves; i++)
            {
                // At rest it breathes a little, so you can tell it is on before you speak.
                float idleLift = (float)(0.06 + 0.05 * Math.Sin(beat + i * 0.55));
                float h = (4 + 34 * Math.Max(wave[i], idleLift)) * s;
                using (var p = Rounded(new RectangleF(x + i * gap, cy - h / 2, bw, h), bw / 2))
                using (var b = new SolidBrush(Color.FromArgb(live ? 110 + 145 * (i + 1) / Waves : 90, Mint))) g.FillPath(b, p);
            }
        }

        void Ring(Graphics g, float cx, float cy, float r, float s, Font f, StringFormat center)
        {
            double leftMs = Math.Max(0, countMs - (DateTime.UtcNow - since).TotalMilliseconds);
            using (var back = new Pen(Color.FromArgb(50, 255, 255, 255), 3.5f * s)) g.DrawEllipse(back, cx - r, cy - r, r * 2, r * 2);
            using (var pen = new Pen(Mint, 3.5f * s) { StartCap = LineCap.Round, EndCap = LineCap.Round })
                g.DrawArc(pen, cx - r, cy - r, r * 2, r * 2, -90, (float)(360 * leftMs / countMs));
            using (var b = new SolidBrush(Color.White)) g.DrawString(((int)Math.Ceiling(leftMs / 1000)).ToString(CultureInfo.InvariantCulture), f, b, new RectangleF(cx - r, cy - r, r * 2, r * 2), center);
        }

        void Btn(Graphics g, RectangleF r, string label, Color fill, Color ink, Font f, StringFormat center, Action act)
        {
            using (var p = Rounded(r, r.Height / 2))
            using (var b = new SolidBrush(fill)) g.FillPath(b, p);
            using (var b = new SolidBrush(ink)) g.DrawString(label, f, b, r, center);
            hits.Add(new KeyValuePair<RectangleF, Action>(r, act));
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            bool over = false;
            foreach (var h in hits) if (h.Key.Contains(new PointF(e.X, e.Y))) over = true;
            Cursor = over ? Cursors.Hand : Cursors.Default;
            base.OnMouseMove(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            foreach (var h in hits.ToArray())
                if (h.Key.Contains(new PointF(e.X, e.Y))) { h.Value(); break; }
            base.OnMouseDown(e);
        }
    }

    // Live: a small bar at the bottom of the screen while you work together. It shows that the microphone is open,
    // your words as they are heard and what Pipdo said last. Never takes focus; left out of screenshots.
    class LiveBar : LayeredForm
    {
        const int Waves = 12;
        static readonly Color Body = Color.FromArgb(248, 23, 26, 53);
        static readonly Color Mint = Color.FromArgb(255, 101, 231, 191);
        static readonly Color Rose = Color.FromArgb(255, 240, 138, 128);
        static readonly Color Soft = Color.FromArgb(255, 190, 200, 232);
        static readonly FontFamily Family = UiFont();
        readonly float[] wave = new float[Waves];
        readonly List<KeyValuePair<RectangleF, Action>> hits = new List<KeyValuePair<RectangleF, Action>>();
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        string words = "", main = "", sub = "";
        bool mic, dirty;
        int level, place; // place: 0 centre, 1 right, 2 left
        float smooth;
        Rectangle area;

        public bool On { get; private set; }

        public LiveBar() : base(false)
        {
            timer.Interval = 50;
            timer.Tick += delegate { Step(); };
        }

        public void Open(bool micOn)
        {
            if (!On)
            {
                On = true;
                place = 0;
                main = sub = "";
                area = Screen.FromPoint(Cursor.Position).WorkingArea;
            }
            mic = micOn;
            words = "";
            level = 0;
            dirty = true;
            timer.Start();
            Step();
        }

        public void Off()
        {
            if (!On) return;
            On = false;
            timer.Stop();
            Conceal();
        }

        public void Hear(string w, int volume)
        {
            if (words != w) { words = w ?? ""; dirty = true; }
            level = volume;
        }

        public void Say(string t, string s) { main = t ?? ""; sub = s ?? ""; dirty = true; }

        // About to click under the bar: step aside, to a corner the click is not in.
        public void Avoid(int x, int y)
        {
            if (!On || ScreenRect.IsEmpty) return;
            var r = ScreenRect;
            r.Inflate(20, 20);
            if (!r.Contains(x, y)) return;
            place = x < area.Left + area.Width / 2 ? 1 : 2;
            dirty = true;
            Step();
        }

        void Step()
        {
            if (!On) return;
            float want = mic ? Math.Min(1f, level / 55f) : 0;
            smooth += (want - smooth) * (want > smooth ? 0.7f : 0.3f);
            bool moving = smooth > 0.02f;
            for (int i = 0; i < Waves && !moving; i++) moving = wave[i] > 0.02f;
            // Nothing to hear and nothing new to show: leave the screen alone.
            if (!moving && !dirty) return;
            Array.Copy(wave, 1, wave, 0, Waves - 1);
            wave[Waves - 1] = moving ? smooth : 0;
            dirty = false;
            Render();
        }

        void Render()
        {
            float s = Scale(), m = 14 * s, pad = 18 * s, gap = 14 * s;
            float W = Math.Min(720 * s, area.Width - 2 * m - 8);
            using (var fMain = new Font(Family, 17.5f * s, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var fSub = new Font(Family, 14f * s, FontStyle.Regular, GraphicsUnit.Pixel))
            using (var fBtn = new Font(Family, 14.5f * s, FontStyle.Bold, GraphicsUnit.Pixel))
            using (var probe = new Bitmap(1, 1))
            using (var pg = Graphics.FromImage(probe))
            using (var fmt = new StringFormat(StringFormat.GenericTypographic) { Trimming = StringTrimming.EllipsisWord })
            using (var one = new StringFormat(StringFormat.GenericTypographic) { Trimming = StringTrimming.EllipsisCharacter, FormatFlags = StringFormatFlags.NoWrap })
            using (var center = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            {
                float left = 62 * s, bt = 58 * s, bm = 82 * s, be = 54 * s, bg = 7 * s, btns = bt + bm + be + 2 * bg;
                float textW = W - 2 * pad - left - 2 * gap - btns;
                bool hearing = words.Length > 0;
                string shown = hearing ? words : main.Length > 0 ? main : mic ? "I’m listening. What should we do?" : "What should we do?";
                string under = hearing ? "Listening…" : sub.Length > 0 ? sub : mic ? "Just talk. Say stop to stop me." : "Press Type to write it.";
                float line = pg.MeasureString("Ag", fMain, 1000, fmt).Height;
                // A long sentence keeps its end, which is the part you just said.
                if (hearing)
                    while (pg.MeasureString(shown, fMain, new SizeF(textW, 4000), fmt).Height > line * 2.2f)
                    {
                        int i = shown.IndexOf(' ', shown.StartsWith("… ") ? 2 : 0);
                        if (i < 0) break;
                        shown = "… " + shown.Substring(i + 1);
                    }
                float th = Math.Max(line, Math.Min(line * 2.05f, pg.MeasureString(shown, fMain, new SizeF(textW, 4000), fmt).Height));
                float H = Math.Max(66 * s, th + 22 * s + 24 * s);
                int bw = (int)Math.Ceiling(W + 2 * m), bh = (int)Math.Ceiling(H + 2 * m);
                using (var bmp = new Bitmap(bw, bh, PixelFormat.Format32bppArgb))
                using (var g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    g.Clear(Color.Transparent);
                    var body = new RectangleF(m, m, W, H);
                    float radius = 24 * s;
                    for (int k = 7; k >= 1; k--)
                    {
                        var sh = body;
                        sh.Inflate(k * s, k * s);
                        sh.Offset(0, 2 * s);
                        using (var p = Rounded(sh, radius + k * s))
                        using (var b = new SolidBrush(Color.FromArgb(8, 0, 0, 0))) g.FillPath(b, p);
                    }
                    using (var p = Rounded(body, radius))
                    {
                        using (var b = new SolidBrush(Body)) g.FillPath(b, p);
                        using (var pen = new Pen(mic ? Color.FromArgb(120, Mint) : Color.FromArgb(46, 255, 255, 255), 1.2f * s)) g.DrawPath(pen, p);
                    }
                    float cy = m + H / 2, x0 = m + pad;
                    if (mic)
                    {
                        float step = left / Waves, w = step * 0.55f;
                        for (int i = 0; i < Waves; i++)
                        {
                            float h = (5 + 30 * Math.Max(wave[i], 0.05f + 0.05f * (float)Math.Sin(i * 0.9))) * s;
                            using (var p = Rounded(new RectangleF(x0 + i * step, cy - h / 2, w, h), w / 2))
                            using (var b = new SolidBrush(Color.FromArgb(120 + 135 * (i + 1) / Waves, Mint))) g.FillPath(b, p);
                        }
                    }
                    else
                    {
                        using (var p = Rounded(new RectangleF(x0, cy - 13 * s, left, 26 * s), 13 * s))
                        using (var b = new SolidBrush(Color.FromArgb(46, Rose))) g.FillPath(b, p);
                        using (var b = new SolidBrush(Rose)) g.DrawString("Mic off", fSub, b, new RectangleF(x0 - 4 * s, cy - 13 * s, left + 8 * s, 26 * s), center);
                    }
                    float tx = x0 + left + gap, ty = m + (H - th - 22 * s) / 2;
                    using (var b = new SolidBrush(Color.FromArgb(250, 255, 255, 255))) g.DrawString(shown, fMain, b, new RectangleF(tx, ty, textW, th + 2 * s), fmt);
                    using (var b = new SolidBrush(Soft)) g.DrawString(under, fSub, b, new RectangleF(tx, ty + th + 4 * s, textW, 20 * s), one);
                    hits.Clear();
                    float bxh = 34 * s, bx = m + W - pad - btns;
                    Color ghost = Color.FromArgb(40, 255, 255, 255);
                    Btn(g, new RectangleF(bx, cy - bxh / 2, bt, bxh), "Type", ghost, Color.White, fBtn, center, () => { if (!Program.talk.IsOpen) Program.talk.Open("note", "", false, 0); });
                    Btn(g, new RectangleF(bx + bt + bg, cy - bxh / 2, bm, bxh), mic ? "Mute" : "Unmute", mic ? ghost : Mint, mic ? Color.White : Color.FromArgb(255, 23, 26, 53), fBtn, center, () => Act(mic ? "mute" : "unmute"));
                    Btn(g, new RectangleF(bx + bt + bm + 2 * bg, cy - bxh / 2, be, bxh), "End", ghost, Color.White, fBtn, center, () => Act("end"));
                    int px = place == 1 ? area.Right - bw : place == 2 ? area.Left : area.Left + (area.Width - bw) / 2;
                    int py = area.Bottom - bh;
                    // The status bar can be down here too.
                    var pr = Program.pill.ScreenRect;
                    if (!pr.IsEmpty && pr.IntersectsWith(new Rectangle(px, py, bw, bh))) py = pr.Top - bh + (int)(12 * s);
                    Present(bmp, px, py);
                }
            }
        }

        static void Act(string what) { Program.Emit(Program.D("event", "live", "action", what)); }

        void Btn(Graphics g, RectangleF r, string label, Color fill, Color ink, Font f, StringFormat center, Action act)
        {
            using (var p = Rounded(r, r.Height / 2))
            using (var b = new SolidBrush(fill)) g.FillPath(b, p);
            using (var b = new SolidBrush(ink)) g.DrawString(label, f, b, r, center);
            hits.Add(new KeyValuePair<RectangleF, Action>(r, act));
        }

        protected override void OnMouseMove(MouseEventArgs e)
        {
            bool over = false;
            foreach (var h in hits) if (h.Key.Contains(new PointF(e.X, e.Y))) over = true;
            Cursor = over ? Cursors.Hand : Cursors.Default;
            base.OnMouseMove(e);
        }

        protected override void OnMouseDown(MouseEventArgs e)
        {
            foreach (var h in hits.ToArray())
                if (h.Key.Contains(new PointF(e.X, e.Y))) { h.Value(); break; }
            base.OnMouseDown(e);
        }
    }

    // The answer box under the status bar: the agent's question, or "tell it something", with a text
    // field, Speak (Windows speech, on this laptop), Later and Send. A normal window so you can type
    // in it; hidden from screenshots like the rest. The agent does not act while it is open.
    class TalkBox : Form
    {
        static readonly Color Body = Color.FromArgb(255, 23, 26, 53);
        static readonly Color FieldC = Color.FromArgb(255, 43, 48, 81);
        static readonly Color Ghost = Color.FromArgb(255, 61, 67, 102);
        static readonly Color Mint = Color.FromArgb(255, 101, 231, 191);
        static readonly Color Amber = Color.FromArgb(255, 224, 160, 53);
        static readonly Color Soft = Color.FromArgb(255, 209, 218, 245);
        readonly Label kicker = new Label(), question = new Label(), status = new Label();
        readonly Panel box = new Panel();
        readonly TextBox input = new TextBox();
        readonly Button ask = new Button(), guide = new Button();
        readonly Button send = new Button(), later = new Button(), mic = new Button();
        readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
        string mode = "";
        DateTime deadline;
        IntPtr returnTo = IntPtr.Zero;
        bool listening;
        float fontScale;
        // What the shortcut does: "hold" to talk (a tap types), "press" to talk, or "type".
        public string ShortcutHow = "type";

        public bool IsOpen { get { return mode.Length > 0; } }
        public Rectangle ScreenRect { get { return IsOpen ? Bounds : Rectangle.Empty; } }

        [DllImport("user32.dll")]
        static extern bool RegisterHotKey(IntPtr window, int id, uint modifiers, uint key);
        [DllImport("user32.dll")]
        static extern bool UnregisterHotKey(IntPtr window, int id);
        int shortcutId, shortcutMod, shortcutKey;
        public bool RegisterShortcut(int modifiers, int key)
        {
            if (shortcutId != 0 && modifiers == shortcutMod && key == shortcutKey) return true;
            // Reserve the new combination first. A conflict keeps the old one active.
            int next = shortcutId == 71 ? 72 : 71;
            if (key != 0 && !RegisterHotKey(Handle, next, (uint)(0x4000 | modifiers), (uint)key)) return false;
            if (shortcutId != 0) UnregisterHotKey(Handle, shortcutId);
            shortcutId = key == 0 ? 0 : next;
            shortcutMod = modifiers;
            shortcutKey = key;
            return true;
        }
        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x312 && shortcutId != 0 && m.WParam.ToInt32() == shortcutId)
            {
                Shortcut();
                return;
            }
            base.WndProc(ref m);
        }

        public void Shortcut()
        {
            bool talks = ShortcutHow != "type" && Voice.CanListen;
            int hold = ShortcutHow == "hold" ? shortcutKey == 0 ? 32 : shortcutKey : 0;
            Program.bar.Again();
            if (IsOpen)
            {
                Program.Activate(Handle);
                input.Focus();
                if (listening) StopMic();
                else if (talks && !Program.live.On) StartMic(hold);
            }
            else if (!talks || Program.live.On) Program.Emit(Program.D("event", "shortcut"));
            else if (Ear.Active) Ear.Stop();
            else Ear.Start(ShortcutHow, hold, null);
        }

        // The shortcut's own key, pressed with its modifiers.
        public bool IsShortcut(int vk)
        {
            Func<int, bool> down = k => (Native.GetAsyncKeyState(k) & 0x8000) != 0;
            return shortcutId != 0 && vk == shortcutKey && ((shortcutMod & 2) == 0 || down(0x11)) && ((shortcutMod & 4) == 0 || down(0x10)) && ((shortcutMod & 1) == 0 || down(0x12));
        }

        public TalkBox()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            AutoScaleMode = AutoScaleMode.None;
            BackColor = Body;
            KeyPreview = true;
            kicker.ForeColor = Mint;
            question.ForeColor = Color.White;
            status.ForeColor = Soft;
            box.BackColor = FieldC;
            input.BorderStyle = BorderStyle.None;
            input.BackColor = FieldC;
            input.ForeColor = Color.White;
            input.MaxLength = 1000;
            input.AccessibleName = "Pipdo message";
            question.UseMnemonic = false;
            KeyDown += (o, e) => {
                if (e.Control && e.KeyCode == Keys.M && Voice.CanListen && !Program.live.On) { e.SuppressKeyPress = true; ToggleMic(); }
            };
            Deactivate += delegate { if (listening) StopMic(); };
            Style(ask, "Ask", Ghost, Color.White);
            Style(guide, "Show me", Ghost, Color.White);
            ask.Click += delegate { Send("ask"); };
            guide.Click += delegate { Send("watch"); };
            box.Controls.Add(input);
            Style(send, "Send", Mint, Body);
            Style(later, "Later", Ghost, Color.White);
            Style(mic, "Speak", Ghost, Color.White);
            mic.Visible = Voice.CanListen;
            send.Click += delegate { Send(); };
            later.Click += delegate { Finish("later"); };
            mic.Click += delegate { ToggleMic(); };
            AcceptButton = send;
            CancelButton = later;
            Controls.AddRange(new Control[] { kicker, question, box, status, mic, ask, guide, later, send });
            timer.Interval = 250;
            timer.Tick += delegate { Tick(); };
        }

        static void Style(Button b, string text, Color fill, Color ink)
        {
            b.Text = text;
            b.FlatStyle = FlatStyle.Flat;
            b.FlatAppearance.BorderSize = 0;
            b.FlatAppearance.MouseOverBackColor = ControlPaint.Light(fill, 0.15f);
            b.BackColor = fill;
            b.ForeColor = ink;
            b.Cursor = Cursors.Hand;
            b.UseVisualStyleBackColor = false;
        }

        protected override bool ShowWithoutActivation { get { return true; } }

        protected override CreateParams CreateParams
        {
            get
            {
                var cp = base.CreateParams;
                cp.ExStyle |= 0x00000080 | 0x00000008; // tool window, topmost
                return cp;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            try { Native.SetWindowDisplayAffinity(Handle, 0x11); } catch { }
        }

        float Scale()
        {
            try { return Math.Max(1f, Native.GetDpiForWindow(Handle) / 96f); } catch { return 1f; }
        }

        public void Open(string m, string text, bool speak, int timeoutMs, string fill = "")
        {
            if (IsOpen) Finish("replaced");
            mode = m;
            IntPtr fg = Native.GetForegroundWindow();
            returnTo = fg == Handle ? IntPtr.Zero : fg;
            Program.talking = true;
            Text = m == "quick" ? "Pipdo quick task" : "Pipdo conversation";
            ask.Visible = guide.Visible = m == "quick";
            // The live microphone is already open.
            mic.Visible = Voice.CanListen && !Program.live.On;
            later.Text = m == "quick" ? "Cancel" : "Later";
            send.Text = m == "quick" ? "Do it" : "Send";
            kicker.Text = m == "quick" ? "PIPDO     /     QUICK TASK" : m == "question" ? "PIPDO NEEDS A DETAIL" : "TALK TO PIPDO";
            question.Text = m == "quick" ? "What can I do for you?" : m == "question" ? text : Program.live.On ? "What should we do?" : "What should I change?";
            input.Text = fill;
            input.SelectionStart = fill.Length;
            status.Text = m == "quick" ? text : "Enter to send     ·     Esc to go back" + (Program.live.On ? "" : "     ·     Ctrl+M to speak");
            status.Tag = status.Text;
            deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs <= 0 ? 180000 : Math.Max(10000, timeoutMs));
            if (m != "quick") Program.pill.SetHold(m == "question" ? "ask" : "talk");
            Lay();
            Show();
            Program.Activate(Handle);
            input.Focus();
            timer.Start();
            if (speak) Voice.Say(text);
            if (m == "note") Program.Emit(Program.D("event", "talk", "open", true));
        }

        void Lay()
        {
            float s = Scale();
            if (fontScale != s)
            {
                fontScale = s;
                var fam = LayeredForm.UiFont();
                kicker.Font = new Font(fam, 14f * s, FontStyle.Bold, GraphicsUnit.Pixel);
                question.Font = new Font(fam, 21f * s, FontStyle.Regular, GraphicsUnit.Pixel);
                input.Font = new Font(fam, 19f * s, FontStyle.Regular, GraphicsUnit.Pixel);
                status.Font = new Font(fam, 15f * s, FontStyle.Regular, GraphicsUnit.Pixel);
                var fb = new Font(fam, 16f * s, FontStyle.Bold, GraphicsUnit.Pixel);
                ask.Font = guide.Font = send.Font = later.Font = mic.Font = fb;
            }
            var wa = Screen.FromHandle(returnTo).WorkingArea;
            int W = Math.Min(wa.Width - 16, (int)(610 * s)), pad = (int)(22 * s), y = (int)(20 * s);
            kicker.SetBounds(pad, y, W - 2 * pad, (int)(22 * s));
            y += (int)(30 * s);
            var q = TextRenderer.MeasureText(question.Text, question.Font, new Size(W - 2 * pad, 2000), TextFormatFlags.WordBreak);
            int qh = Math.Min(q.Height + 3, Math.Max((int)(38 * s), wa.Height - (int)(320 * s)));
            question.AutoEllipsis = true;
            question.SetBounds(pad, y, W - 2 * pad, qh);
            y += qh + (int)(12 * s);
            int bh = (int)(48 * s);
            box.SetBounds(pad, y, W - 2 * pad, bh);
            input.SetBounds((int)(10 * s), (bh - input.PreferredHeight) / 2, box.Width - (int)(20 * s), input.PreferredHeight);
            y += bh + (int)(10 * s);
            status.SetBounds(pad, y, W - 2 * pad, (int)(28 * s));
            status.AutoEllipsis = true;
            status.TextAlign = ContentAlignment.MiddleLeft;
            y += (int)(40 * s);
            int btnH = (int)(40 * s), gap = (int)(8 * s);
            int unit = Math.Min((int)(98 * s), (W - 2 * pad - 4 * gap) / 5);
            send.SetBounds(W - pad - unit, y, unit, btnH);
            guide.SetBounds(send.Left - gap - unit, y, unit, btnH);
            ask.SetBounds(guide.Left - gap - unit, y, unit, btnH);
            later.SetBounds((mode == "quick" ? ask.Left : send.Left) - gap - unit, y, unit, btnH);
            mic.SetBounds(pad, y, unit, btnH);
            y += btnH + (int)(20 * s);
            ClientSize = new Size(W, y);
            Region = new Region(LayeredForm.Rounded(new RectangleF(0, 0, W, y), 14 * s));
            box.Region = new Region(LayeredForm.Rounded(new RectangleF(0, 0, box.Width, box.Height), 8 * s));
            foreach (var b in new[] { send, later, mic, ask, guide }) b.Region = new Region(LayeredForm.Rounded(new RectangleF(0, 0, b.Width, b.Height), b.Height / 2f));
            // Just under the status bar (or just above it when the bar sits at the bottom).
            var pr = Program.pill.ScreenRect;
            if (!pr.IsEmpty && mode != "quick") wa = Screen.FromRectangle(pr).WorkingArea;
            int px = wa.Left + (wa.Width - W) / 2;
            int py = pr.IsEmpty ? wa.Top + (int)(60 * s) : (pr.Top < wa.Top + wa.Height / 2 ? pr.Bottom : pr.Top - y);
            var lr = Program.live.ScreenRect;
            if (mode == "note" && !lr.IsEmpty)
            {
                // Right above the live bar, where you pressed Type.
                var la = Screen.FromRectangle(lr).WorkingArea;
                Location = new Point(la.Left + (la.Width - W) / 2, Math.Max(la.Top, lr.Top - y));
                return;
            }
            Location = new Point(px, mode == "quick" ? wa.Top + (wa.Height - y) / 3 : Math.Max(wa.Top, Math.Min(py, wa.Bottom - y)));
        }

        void Send(string intent = "send")
        {
            if (input.Text.Trim().Length == 0)
            {
                status.Text = listening ? "Still listening. Your words appear above." : "Type an answer first, or press Esc";
                return;
            }
            Finish(intent);
        }

        void Tick()
        {
            if (!IsOpen) { timer.Stop(); return; }
            if (DateTime.UtcNow > deadline) Finish("timeout");
        }

        public void Finish(string by)
        {
            if (!IsOpen) return;
            string m = mode, t = input.Text.Trim();
            mode = "";
            timer.Stop();
            if (listening) { MicOff(); Ear.Drop("closed", null); }
            Voice.Hush();
            Hide();
            Program.talking = false;
            Hooks.Reanchor();
            if (by == "send" && Hooks.Paused) Hooks.Resume("talk");
            Program.pill.SetHold(Hooks.Paused ? "paused" : "");
            var target = returnTo;
            if (returnTo != IntPtr.Zero) Program.Activate(returnTo);
            returnTo = IntPtr.Zero;
            Hooks.Reanchor();
            if (m == "quick")
            {
                if (by == "send" || by == "ask" || by == "watch")
                    Program.Emit(Program.D("event", "quick", "text", t, "mode", by == "send" ? "drive" : by, "hwnd", target.ToInt64()));
                return;
            }
            if (m == "question") Program.Emit(Program.D("event", "answer", "text", by == "send" ? t : "", "by", by));
            else
            {
                if (by == "send") Program.Emit(Program.D("event", "note", "text", t));
                Program.Emit(Program.D("event", "talk", "open", false));
            }
        }

        // hold: the shortcut's key while you hold it, 0 for the Speak button.
        void StartMic(int hold)
        {
            string before = input.Text.Trim();
            bool send = hold != 0 && mode != "quick" && before.Length == 0;
            bool on = Ear.Start("box", hold, (words, final, sure) =>
            {
                if (!IsOpen || !listening) return;
                if (!string.IsNullOrEmpty(words))
                {
                    input.Text = (before + " " + words).Trim();
                    input.SelectionStart = input.Text.Length;
                }
                if (!final) return;
                MicOff();
                if (words == null) status.Text = "I didn’t catch that. Try again, or type it.";
                // Held the shortcut, said the answer, let go: that is an answer.
                else if (send && sure >= 0.4) Finish("send");
            });
            if (!on) { status.Text = "The microphone is busy. Try again in a moment."; return; }
            listening = true;
            mic.Text = "Done";
            mic.BackColor = Amber;
            mic.ForeColor = Body;
            status.Text = "Listening… Check your words before continuing.";
            input.Focus();
        }

        void ToggleMic() { if (listening) StopMic(); else StartMic(0); }

        void StopMic() { if (listening) Ear.Stop(); }

        void MicOff()
        {
            listening = false;
            status.Text = status.Tag as string;
            mic.Text = "Speak";
            mic.BackColor = Ghost;
            mic.ForeColor = Color.White;
        }
    }

    // ---------------------------------------------------------------- Win32

    static class Native
    {
        public delegate bool EnumWindowsProc(IntPtr h, IntPtr l);
        public delegate IntPtr HookProc(int code, IntPtr w, IntPtr l);

        [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx, cy; }
        [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential, Pack = 1)] public struct BLENDFUNCTION { public byte BlendOp, BlendFlags, SourceConstantAlpha, AlphaFormat; }

        [StructLayout(LayoutKind.Sequential)]
        public struct KBDLLHOOKSTRUCT { public uint vkCode, scanCode, flags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MSLLHOOKSTRUCT { public POINT pt; public uint mouseData, flags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }

        [StructLayout(LayoutKind.Explicit)]
        public struct InputUnion { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }

        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT { public uint type; public InputUnion U; }

        [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr value);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();

        // Routines wait while the PC is locked (nothing can be clicked) or while you are using it.
        [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize, dwTime; }
        [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
        [DllImport("user32.dll", SetLastError = true)] static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll")] static extern bool CloseDesktop(IntPtr h);
        [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode)] static extern bool WTSQuerySessionInformation(IntPtr server, int session, int what, out IntPtr data, out int size);
        [DllImport("wtsapi32.dll")] static extern void WTSFreeMemory(IntPtr p);
        public static long IdleMs()
        {
            LASTINPUTINFO i = new LASTINPUTINFO();
            i.cbSize = (uint)Marshal.SizeOf(typeof(LASTINPUTINFO));
            return GetLastInputInfo(ref i) ? (long)unchecked((uint)Environment.TickCount - i.dwTime) : 0;
        }
        public static bool ScreenLocked()
        {
            IntPtr d = OpenInputDesktop(0, false, 1);
            if (d == IntPtr.Zero) return true;
            CloseDesktop(d);
            IntPtr p; int size;
            // WTSSessionInfoEx: the connection state (0 is active) is at 12, the lock flag (0 is locked) at 16.
            if (!WTSQuerySessionInformation(IntPtr.Zero, -1, 25, out p, out size)) return false;
            try { return size >= 20 && Marshal.ReadInt32(p) == 1 && (Marshal.ReadInt32(p, 12) != 0 || Marshal.ReadInt32(p, 16) == 0); }
            finally { WTSFreeMemory(p); }
        }
        [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
        [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
        [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
        [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr h, uint cmd);
        [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] public static extern int GetWindowLong(IntPtr h, int index);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
        [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
        [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
        [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
        [DllImport("user32.dll")] public static extern bool EnumWindows(EnumWindowsProc f, IntPtr l);
        [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint n, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int i);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScan(char ch);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern short VkKeyScanEx(char ch, IntPtr layout);
        [DllImport("user32.dll")] public static extern IntPtr GetKeyboardLayout(uint thread);
        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr SetWindowsHookEx(int id, HookProc f, IntPtr mod, uint thread);
        [DllImport("user32.dll")] public static extern bool UnhookWindowsHookEx(IntPtr h);
        [DllImport("user32.dll")] public static extern IntPtr CallNextHookEx(IntPtr h, int code, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] public static extern bool SetWindowDisplayAffinity(IntPtr h, uint affinity);
        [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("user32.dll")] public static extern IntPtr GetDC(IntPtr h);
        [DllImport("user32.dll")] public static extern int ReleaseDC(IntPtr h, IntPtr dc);
        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool UpdateLayeredWindow(IntPtr h, IntPtr dst, ref POINT pos, ref SIZE size, IntPtr src, ref POINT srcPos, int key, ref BLENDFUNCTION blend, int flags);
        [DllImport("gdi32.dll")] public static extern IntPtr CreateCompatibleDC(IntPtr dc);
        [DllImport("gdi32.dll")] public static extern IntPtr SelectObject(IntPtr dc, IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr obj);
        [DllImport("gdi32.dll")] public static extern bool DeleteDC(IntPtr dc);
        [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern IntPtr GetModuleHandle(string name);
        [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] public static extern bool QueryFullProcessImageName(IntPtr h, int flags, StringBuilder sb, ref int size);
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
        [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT value, int size);
        [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
        [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
        [DllImport("user32.dll")] public static extern bool ScreenToClient(IntPtr h, ref POINT p);
        [DllImport("user32.dll")] public static extern IntPtr ChildWindowFromPointEx(IntPtr h, POINT p, uint flags);
        [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
        [StructLayout(LayoutKind.Sequential)]
        public struct GUITHREADINFO { public int cbSize; public uint flags; public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret; public RECT rcCaret; }
        [DllImport("user32.dll")] public static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
    }
}
