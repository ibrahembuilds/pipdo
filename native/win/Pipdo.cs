// Windowed shortcut target and one-shot, local Windows speech recognizer.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Speech.Recognition;
using System.Speech.Synthesis;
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

    static bool FocusWindow() {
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
            if (IsIconic(h)) ShowWindowAsync(h, 9);
            SetForegroundWindow(h);
            found = true;
            return false;
        }, IntPtr.Zero);
        return found;
    }

    [STAThread]
    static int Main(string[] args) {
        if (args.Length == 1 && (args[0] == "--dictate" || args[0] == "--test-voice"))
            return Dictate(args[0] == "--test-voice");
        try {
            if (FocusWindow()) return 0;
            bool first;
            using (var mutex = new Mutex(true, @"Local\PipdoDesktop", out first)) {
                if (!first) {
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
                var info = new ProcessStartInfo(node, @"services\app-server\src\launch.ts") {
                    WorkingDirectory = root, UseShellExecute = false, CreateNoWindow = true
                };
                using (var server = Process.Start(info)) {
                    server.WaitForExit();
                    if (server.ExitCode != 0) throw new Exception("Start failed. Run npm run app in the project folder for details.");
                }
            }
            return 0;
        } catch (Exception e) {
            MessageBox.Show(e.Message, "Pipdo", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    // The first line signals readiness. No audio or text is written to disk.
    static int Dictate(bool test) {
        using (var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false))) {
            output.AutoFlush = true;
            try {
                var installed = SpeechRecognitionEngine.InstalledRecognizers();
                if (installed.Count == 0) return 2;
                var selected = installed[0];
                foreach (var item in installed)
                    if (item.Culture.Equals(System.Globalization.CultureInfo.CurrentUICulture)) selected = item;
                using (var engine = new SpeechRecognitionEngine(selected))
                using (var sample = new MemoryStream()) {
                    engine.LoadGrammar(new DictationGrammar());
                    if (selected.Culture.TwoLetterISOLanguageName == "en") {
                        var phrases = new GrammarBuilder(new Choices("open notepad", "open calculator", "open file explorer", "scroll down", "scroll up", "new tab"));
                        phrases.Culture = selected.Culture;
                        engine.LoadGrammar(new Grammar(phrases));
                    }
                    engine.EndSilenceTimeout = TimeSpan.FromMilliseconds(900);
                    engine.EndSilenceTimeoutAmbiguous = TimeSpan.FromMilliseconds(1300);
                    if (test) {
                        using (var voice = new SpeechSynthesizer()) {
                            voice.SetOutputToWaveStream(sample);
                            voice.Speak("Open Notepad");
                            voice.SetOutputToNull();
                        }
                        sample.Position = 0;
                        engine.SetInputToWaveStream(sample);
                    } else {
                        engine.SetInputToDefaultAudioDevice();
                    }
                    output.WriteLine("ready " + selected.Culture.Name);
                    var words = engine.Recognize(TimeSpan.FromSeconds(10));
                    if (words == null || String.IsNullOrWhiteSpace(words.Text)) return 3;
                    output.WriteLine(words.Text);
                    return 0;
                }
            } catch (Exception e) {
                if (test) output.WriteLine(e.ToString());
                return 4;
            }
        }
    }
}
