// Small jobs the helper does once and then ends: no window, no shortcut, nothing left running.
//   pipdo-helper.exe protect | unprotect                          base64 in, base64 out (Windows DPAPI, for this Windows account only)
//   pipdo-helper.exe check                                        prints uia-ok when UI Automation loads
//   pipdo-helper.exe notepad show | readback | close <file> <s>   prints one JSON object; never types or clicks by position
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Automation;

namespace CopyMyJob
{
    static class Once
    {
        static readonly byte[] Entropy = Encoding.UTF8.GetBytes("copy-my-job/secrets/v1");

        internal static int Run(string[] args)
        {
            var utf8 = new UTF8Encoding(false);
            try
            {
                string text;
                switch (args[0])
                {
                    case "protect":
                    case "unprotect":
                        byte[] bytes = Convert.FromBase64String(new StreamReader(Console.OpenStandardInput(), utf8).ReadToEnd().Trim());
                        text = Convert.ToBase64String(args[0] == "protect"
                            ? ProtectedData.Protect(bytes, Entropy, DataProtectionScope.CurrentUser)
                            : ProtectedData.Unprotect(bytes, Entropy, DataProtectionScope.CurrentUser));
                        break;
                    case "check": text = AutomationElement.RootElement != null ? "uia-ok" : ""; break;
                    case "notepad": text = new JavaScriptSerializer().Serialize(Notepad(args[1], args[2], int.Parse(args[3]))); break;
                    default: throw new ArgumentException("Unknown job: " + args[0]);
                }
                using (var stdout = new StreamWriter(Console.OpenStandardOutput(), utf8)) stdout.Write(text);
                return 0;
            }
            catch (Exception e)
            {
                using (var stderr = new StreamWriter(Console.OpenStandardError(), utf8)) stderr.Write(e.Message);
                return 1;
            }
        }

        static Dictionary<string, object> No(string reason) { return Program.D("ok", false, "reason", reason); }

        static Dictionary<string, object> Notepad(string action, string path, int seconds)
        {
            string name = Path.GetFileName(path);
            if (Native.ScreenLocked()) return Program.D("ok", false, "locked", true, "reason", "Windows is locked; the desktop is not available.");
            if (action == "close") return Close(Window(name), name);
            var clock = Stopwatch.StartNew();
            if (action == "show")
            {
                if (!File.Exists(path)) return No("File not found: " + path);
                Process.Start(new ProcessStartInfo("notepad.exe", "\"" + path + "\"") { UseShellExecute = false });
            }
            AutomationElement window = Window(name);
            while (window == null && clock.Elapsed.TotalSeconds < seconds) { Thread.Sleep(250); window = Window(name); }
            if (window == null) return No(action == "show" ? "No Notepad window showing " + name + " after " + seconds + " s." : "No Notepad window showing " + name + ".");
            if (action == "show") return Program.D("ok", true, "window", window.Current.Name, "pid", window.Current.ProcessId);
            // The document can take a moment to fill after the window appears.
            clock.Restart();
            AutomationElement document;
            string pattern = null, text = null;
            for (;;)
            {
                document = First(window, ControlType.Document) ?? First(window, ControlType.Edit);
                if (document != null) Read(document, out pattern, out text);
                if (!string.IsNullOrEmpty(text) || clock.Elapsed.TotalSeconds >= seconds) break;
                Thread.Sleep(250);
            }
            if (document == null) return No("Found the Notepad window but no document control.");
            if (pattern == null) return No("The document control supports neither TextPattern nor ValuePattern.");
            return Program.D("ok", true, "window", window.Current.Name, "pattern", pattern, "text", text);
        }

        static AutomationElement Window(string name)
        {
            foreach (AutomationElement w in AutomationElement.RootElement.FindAll(TreeScope.Children, new PropertyCondition(AutomationElement.ClassNameProperty, "Notepad")))
                try { if (w.Current.Name.IndexOf(name, StringComparison.OrdinalIgnoreCase) >= 0) return w; }
                catch (ElementNotAvailableException) { }
            return null;
        }

        static AutomationElement First(AutomationElement window, ControlType type)
        {
            return window.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, type));
        }

        static void Read(AutomationElement document, out string pattern, out string text)
        {
            object p;
            pattern = text = null;
            if (document.TryGetCurrentPattern(TextPattern.Pattern, out p)) { pattern = "TextPattern"; text = ((TextPattern)p).DocumentRange.GetText(-1); }
            else if (document.TryGetCurrentPattern(ValuePattern.Pattern, out p)) { pattern = "ValuePattern"; text = ((ValuePattern)p).Current.Value; }
        }

        /** Close only this file's tab, or the window when it is the only one. */
        static Dictionary<string, object> Close(AutomationElement window, string name)
        {
            object p;
            if (window == null) return Program.D("ok", true, "closed", "nothing to close");
            var tabs = window.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem));
            if (tabs.Count > 1)
            {
                foreach (AutomationElement tab in tabs)
                {
                    if (tab.Current.Name.IndexOf(name, StringComparison.OrdinalIgnoreCase) < 0) continue;
                    foreach (AutomationElement b in tab.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button)))
                        if (b.Current.Name.IndexOf("Close", StringComparison.OrdinalIgnoreCase) >= 0 && b.TryGetCurrentPattern(InvokePattern.Pattern, out p))
                        {
                            ((InvokePattern)p).Invoke();
                            return Program.D("ok", true, "closed", "tab");
                        }
                    return No("Found the tab but not its close button.");
                }
                return No("Notepad has several tabs and none matches this file.");
            }
            if (!window.TryGetCurrentPattern(WindowPattern.Pattern, out p)) return No("Window cannot be closed through UI Automation.");
            ((WindowPattern)p).Close();
            return Program.D("ok", true, "closed", "window");
        }
    }
}
