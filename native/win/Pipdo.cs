// What the Start menu opens: brings the Pipdo window forward, or starts the app server.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

static class Pipdo {
    delegate bool Visitor(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visitor callback, IntPtr value);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder title, int size);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);

    static bool FocusWindow(bool justLook = false) {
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
            if (justLook) return false;
            if (IsIconic(h)) ShowWindowAsync(h, 9);
            SetForegroundWindow(h);
            return false;
        }, IntPtr.Zero);
        return found;
    }

    [STAThread]
    static int Main(string[] args) {
        try {
            // --quiet: Windows started it when you signed in. The window waits on the taskbar.
            bool quiet = Array.IndexOf(args, "--quiet") >= 0;
            if (FocusWindow(quiet)) return 0;
            bool first;
            using (var mutex = new Mutex(true, @"Local\PipdoDesktop", out first)) {
                if (!first) {
                    if (quiet) return 0;
                    for (int i = 0; i < 50 && !FocusWindow(); i++) Thread.Sleep(100);
                    return 0;
                }
#if PORTABLE
                string root = AppDomain.CurrentDomain.BaseDirectory;
                string node = Path.Combine(root, "runtime", "node.exe");
                if (!File.Exists(node)) throw new Exception("Extract the complete Pipdo ZIP before opening Pipdo.exe.");
                if (!File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe")) &&
                    !File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe")) &&
                    !File.Exists(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Microsoft\Edge\Application\msedge.exe")))
                    throw new Exception("Install Microsoft Edge to open Pipdo.");
#else
                string node = "node.exe";
                string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, @"..\.."));
#endif
                var info = new ProcessStartInfo(node, @"services\app-server\src\launch.ts" + (quiet ? " --quiet" : "")) {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true
                };
                using (var server = Process.Start(info)) {
                    server.WaitForExit();
                    if (server.ExitCode != 0) throw new Exception("Pipdo could not start. Try opening it again. If it keeps happening, restart your PC or install Pipdo again from pipdo.site.");
                }
            }
            return 0;
        } catch (Exception e) {
            MessageBox.Show(e.Message, "Pipdo", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
