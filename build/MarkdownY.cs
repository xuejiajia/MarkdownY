using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;

namespace MarkdownY
{
    static class Program
    {
        private static readonly UTF8Encoding Utf8NoBom = new UTF8Encoding(false);
        private static readonly UTF8Encoding Utf8Strict = new UTF8Encoding(false, true);
        private static readonly HashSet<string> SkipFolders = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".git", "node_modules", ".vs", ".vscode", "bin", "obj", "__pycache__", "edge-profile"
        };
        private static readonly HashSet<string> AllowedExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".md", ".markdown", ".mdown", ".mkd", ".txt", ".json", ".yaml", ".yml"
        };
        private static readonly HashSet<string> NoteExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".md", ".markdown", ".mdown", ".mkd", ".txt"
        };
        private static readonly Regex FenceOpenRe = new Regex(@"^\s*(`{3,}|~{3,})", RegexOptions.Compiled);
        private static readonly Regex InlineCodeRe = new Regex(@"`+[^`]*`+", RegexOptions.Compiled);
        private static readonly Regex WikiLinkRe = new Regex(@"!?\[\[([^\]\r\n]+)\]\]", RegexOptions.Compiled);
        private static readonly Regex MdLinkRe = new Regex(@"\[[^\]]*\]\(([^)\s]+)", RegexOptions.Compiled);
        private static readonly Regex TagRe = new Regex(@"(?:^|[\s(\uff08\u3001\uff0c,;])#([A-Za-z\u4e00-\u9fa5][A-Za-z0-9_\u4e00-\u9fa5/-]*)", RegexOptions.Compiled);
        private static readonly Regex HexColorRe = new Regex(@"^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$", RegexOptions.Compiled);
        private static readonly Regex HeadingRe = new Regex(@"^#{1,6}\s+(.+?)\s*#*$", RegexOptions.Compiled);
        private static readonly Regex ImageExtRe = new Regex(@"\.(?:png|jpe?g|gif|webp|bmp|svg)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly Regex NoteExtRe = new Regex(@"\.(?:md|markdown|mdown|mkd|txt)$", RegexOptions.IgnoreCase | RegexOptions.Compiled);
        private static readonly HashSet<string> AllowedImageExts = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "png", "jpg", "jpeg", "gif", "webp", "bmp"
        };

        private static string AppRoot;
        private static string ConfigDir;
        private static string ConfigFile;
        private static string DataDir;
        private static string InstanceFile;
        private static string ProfileDir;
        private static string DocsDir;
        private static string InitialFile = "";
        private static string SessionToken = "";
        private static string ExpectedOrigin = "";
        private static bool NoBrowser = false;
        private static int RequestedPort = 0;

        private sealed class CachedIndexItem
        {
            public long MtimeTicks;
            public long Size;
            public Dictionary<string, object> BaseEntry;
        }

        private static readonly object StateLock = new object();
        private static readonly object ConfigLock = new object();
        private static readonly object IndexCacheLock = new object();
        private static readonly Dictionary<string, CachedIndexItem> IndexCache =
            new Dictionary<string, CachedIndexItem>(StringComparer.OrdinalIgnoreCase);
        private static readonly List<string> PendingExternalFiles = new List<string>();
        private static bool HasClient = false;
        private static DateTime StartTime;
        private static DateTime LastHeartbeat;
        private static DateTime? ShutdownRequestedAt = null;
        private static int ActiveDialogs = 0;
        private static volatile bool Running = true;
        private static HttpListener Listener;

        [STAThread]
        static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            ParseArguments(args);

            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            AppRoot = exeDir.TrimEnd('\\', '/');
            ConfigDir = Path.Combine(AppRoot, "config");
            ConfigFile = Path.Combine(ConfigDir, "settings.json");
            DataDir = Path.Combine(AppRoot, "data");
            InstanceFile = Path.Combine(DataDir, "instance.json");
            ProfileDir = Path.Combine(DataDir, "edge-profile");
            DocsDir = Path.Combine(AppRoot, "docs");

            EnsureDirectories();
            EnsureDefaultWelcomeDoc();

            if (!NoBrowser && TryForwardToExistingInstance(InitialFile))
            {
                BringExistingWindowToFront();
                return;
            }

            SessionToken = GenerateSessionToken();

            int port = RequestedPort > 0 ? RequestedPort : GetFreePort();
            ExpectedOrigin = "http" + "://" + "127.0.0.1:" + port;
            string baseUrl = ExpectedOrigin + "/";

            Listener = new HttpListener();
            Listener.Prefixes.Add(baseUrl);
            try
            {
                Listener.Start();
            }
            catch (Exception ex)
            {
                if (NoBrowser)
                {
                    Console.Error.WriteLine("MDY_ERROR " + ex.Message);
                    Console.Error.Flush();
                    Environment.ExitCode = 1;
                }
                else
                {
                    MessageBox.Show("无法启动本地服务：\n" + ex.Message, "MarkdownY", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return;
            }

            StartTime = DateTime.UtcNow;
            LastHeartbeat = DateTime.UtcNow;

            if (NoBrowser)
            {
                Console.Out.WriteLine("MDY_READY port=" + port + " token=" + SessionToken);
                Console.Out.Flush();
            }
            else
            {
                SaveInstanceInfo(port, SessionToken);
                LaunchAppWindow(baseUrl);
            }

            Thread watchdog = new Thread(WatchdogLoop);
            watchdog.IsBackground = true;
            watchdog.Start();

            while (Running && Listener.IsListening)
            {
                try
                {
                    HttpListenerContext ctx = Listener.GetContext();
                    ThreadPool.QueueUserWorkItem(delegate { HandleRequest(ctx); });
                }
                catch
                {
                    break;
                }
            }

            if (!NoBrowser)
            {
                CleanupInstanceInfo(port);
            }
            try { Listener.Stop(); } catch { }
            try { Listener.Close(); } catch { }
        }

        [DllImport("user32.dll")]
        private static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        private static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        private static extern bool IsIconic(IntPtr hWnd);

        private static void BringExistingWindowToFront()
        {
            try
            {
                string[] procNames = new string[] { "msedge", "chrome" };
                for (int n = 0; n < procNames.Length; n++)
                {
                    Process[] procs = Process.GetProcessesByName(procNames[n]);
                    for (int i = 0; i < procs.Length; i++)
                    {
                        try
                        {
                            string title = procs[i].MainWindowTitle;
                            IntPtr hwnd = procs[i].MainWindowHandle;
                            if (hwnd != IntPtr.Zero && !string.IsNullOrEmpty(title) &&
                                title.IndexOf("MarkdownY", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
                                SetForegroundWindow(hwnd);
                                return;
                            }
                        }
                        catch { }
                    }
                }
            }
            catch { }
        }

        private static bool TryForwardToExistingInstance(string fileToOpen)
        {
            try
            {
                if (string.IsNullOrEmpty(InstanceFile) || !File.Exists(InstanceFile)) return false;
                string raw = File.ReadAllText(InstanceFile, Encoding.UTF8);
                Dictionary<string, object> info = CreateSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                if (info == null) return false;
                int existingPort = 0;
                object portObj;
                if (info.TryGetValue("port", out portObj) && portObj != null)
                {
                    existingPort = Convert.ToInt32(portObj);
                }
                string existingToken = GetString(info, "token");
                if (existingPort <= 0 || string.IsNullOrEmpty(existingToken)) return false;

                string url = "http://127.0.0.1:" + existingPort + "/api/external/open";
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "POST";
                req.Timeout = 1200;
                req.ReadWriteTimeout = 1200;
                req.ContentType = "application/json; charset=utf-8";
                req.Headers["X-MDY-Token"] = existingToken;
                Dictionary<string, object> payload = new Dictionary<string, object>();
                payload["path"] = fileToOpen != null ? fileToOpen : "";
                byte[] bodyBytes = Encoding.UTF8.GetBytes(CreateSerializer().Serialize(payload));
                req.ContentLength = bodyBytes.Length;
                using (Stream rs = req.GetRequestStream())
                {
                    rs.Write(bodyBytes, 0, bodyBytes.Length);
                }
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    return resp.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void SaveInstanceInfo(int port, string token)
        {
            try
            {
                Dictionary<string, object> info = new Dictionary<string, object>();
                info["port"] = port;
                info["token"] = token;
                info["pid"] = Process.GetCurrentProcess().Id;
                WriteFileAtomic(InstanceFile, CreateSerializer().Serialize(info));
            }
            catch { }
        }

        private static void CleanupInstanceInfo(int port)
        {
            try
            {
                if (!File.Exists(InstanceFile)) return;
                string raw = File.ReadAllText(InstanceFile, Encoding.UTF8);
                Dictionary<string, object> info = CreateSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                object portObj;
                if (info != null && info.TryGetValue("port", out portObj) && Convert.ToInt32(portObj) == port)
                {
                    File.Delete(InstanceFile);
                }
            }
            catch { }
        }

        private static void ParseArguments(string[] args)
        {
            if (args == null) return;
            for (int i = 0; i < args.Length; i++)
            {
                string a = args[i];
                if (string.IsNullOrWhiteSpace(a)) continue;
                if (string.Equals(a, "--no-browser", StringComparison.OrdinalIgnoreCase))
                {
                    NoBrowser = true;
                }
                else if (string.Equals(a, "--port", StringComparison.OrdinalIgnoreCase) && i + 1 < args.Length)
                {
                    int parsed;
                    if (int.TryParse(args[i + 1], out parsed) && parsed >= 0 && parsed <= 65535)
                    {
                        RequestedPort = parsed;
                    }
                    i++;
                }
                else if (string.IsNullOrEmpty(InitialFile))
                {
                    try
                    {
                        if (File.Exists(a))
                        {
                            InitialFile = Path.GetFullPath(a);
                        }
                    }
                    catch { }
                }
            }
        }

        private static string GenerateSessionToken()
        {
            byte[] buf = new byte[32];
            using (RNGCryptoServiceProvider rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(buf);
            }
            StringBuilder sb = new StringBuilder(buf.Length * 2);
            for (int i = 0; i < buf.Length; i++)
            {
                sb.Append(buf[i].ToString("x2"));
            }
            return sb.ToString();
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++)
            {
                diff |= a[i] ^ b[i];
            }
            return diff == 0;
        }

        private static bool AuthorizeRequest(HttpListenerRequest req, HttpListenerResponse resp, string method)
        {
            if (!string.Equals(method, "GET", StringComparison.OrdinalIgnoreCase) &&
                !string.Equals(method, "HEAD", StringComparison.OrdinalIgnoreCase))
            {
                string origin = req.Headers["Origin"];
                if (!string.IsNullOrEmpty(origin) && !string.Equals(origin, ExpectedOrigin, StringComparison.OrdinalIgnoreCase))
                {
                    SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Forbidden origin" } }, 403);
                    return false;
                }
            }

            string token = req.Headers["X-MDY-Token"];
            if (string.IsNullOrEmpty(token))
            {
                token = GetQueryParam(req, "token");
            }
            if (!FixedTimeEquals(token, SessionToken))
            {
                SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Unauthorized" } }, 403);
                return false;
            }
            return true;
        }

        private static bool IsSafeSingleName(string name)
        {
            if (string.IsNullOrWhiteSpace(name)) return false;
            if (name == "." || name == "..") return false;
            if (name.IndexOf('/') >= 0 || name.IndexOf('\\') >= 0) return false;
            char[] invalid = Path.GetInvalidFileNameChars();
            for (int i = 0; i < invalid.Length; i++)
            {
                if (name.IndexOf(invalid[i]) >= 0) return false;
            }
            return true;
        }

        private static string ReadFileWithEncoding(string filePath, out string encodingName)
        {
            byte[] bytes = File.ReadAllBytes(filePath);
            if (bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF)
            {
                encodingName = "UTF-8 BOM";
                return Encoding.UTF8.GetString(bytes, 3, bytes.Length - 3);
            }
            if (bytes.Length >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE)
            {
                encodingName = "UTF-16 LE";
                return Encoding.Unicode.GetString(bytes, 2, bytes.Length - 2);
            }
            if (bytes.Length >= 2 && bytes[0] == 0xFE && bytes[1] == 0xFF)
            {
                encodingName = "UTF-16 BE";
                return Encoding.BigEndianUnicode.GetString(bytes, 2, bytes.Length - 2);
            }
            try
            {
                string utf8Text = Utf8Strict.GetString(bytes);
                encodingName = "UTF-8";
                return utf8Text;
            }
            catch
            {
                try
                {
                    Encoding gb = Encoding.GetEncoding(54936);
                    encodingName = "GB18030";
                    return gb.GetString(bytes);
                }
                catch
                {
                    encodingName = Encoding.Default.WebName.ToUpperInvariant();
                    return Encoding.Default.GetString(bytes);
                }
            }
        }

        private static void WriteFileAtomic(string filePath, string content)
        {
            string full = Path.GetFullPath(filePath);
            string parent = Path.GetDirectoryName(full);
            if (!string.IsNullOrEmpty(parent) && !Directory.Exists(parent))
            {
                Directory.CreateDirectory(parent);
            }
            string tmpPath = full + ".mdy_" + Guid.NewGuid().ToString("N") + ".tmp";
            File.WriteAllText(tmpPath, content, Utf8NoBom);
            try
            {
                if (File.Exists(full))
                {
                    try
                    {
                        File.Replace(tmpPath, full, null);
                        return;
                    }
                    catch
                    {
                        File.Copy(tmpPath, full, true);
                        try { File.Delete(tmpPath); } catch { }
                        return;
                    }
                }
                File.Move(tmpPath, full);
            }
            catch
            {
                try { File.Delete(tmpPath); } catch { }
                throw;
            }
        }

        private static void EnsureDirectories()
        {
            string[] dirs = new string[] { ConfigDir, DataDir, ProfileDir, DocsDir };
            foreach (string d in dirs)
            {
                try
                {
                    if (!Directory.Exists(d)) Directory.CreateDirectory(d);
                }
                catch { }
            }
        }

        private static void EnsureDefaultWelcomeDoc()
        {
            try
            {
                string[] existing = Directory.GetFiles(DocsDir, "*.md");
                if (existing.Length > 0) return;

                byte[] res = ReadEmbeddedResource("welcome.md");
                if (res != null && res.Length > 0)
                {
                    string target = Path.Combine(DocsDir, "Welcome_MarkdownY.md");
                    File.WriteAllBytes(target, res);
                }
            }
            catch { }
        }

        private static void WatchdogLoop()
        {
            while (Running)
            {
                Thread.Sleep(1000);
                DateTime now = DateTime.UtcNow;
                bool shouldStop = false;
                bool dialogBusy = (Thread.VolatileRead(ref ActiveDialogs) > 0);
                lock (StateLock)
                {
                    if (ShutdownRequestedAt.HasValue && (now - ShutdownRequestedAt.Value).TotalSeconds >= 2.0)
                    {
                        shouldStop = true;
                    }
                    else if (!dialogBusy && HasClient && (now - LastHeartbeat).TotalSeconds >= 60.0)
                    {
                        shouldStop = true;
                    }
                    else if (!dialogBusy && !HasClient && (now - StartTime).TotalSeconds >= 60.0)
                    {
                        shouldStop = true;
                    }
                }
                if (shouldStop)
                {
                    Running = false;
                    try { Listener.Stop(); } catch { }
                    break;
                }
            }
        }

        private static int GetFreePort()
        {
            TcpListener tcp = new TcpListener(IPAddress.Loopback, 0);
            tcp.Start();
            int port = ((IPEndPoint)tcp.LocalEndpoint).Port;
            tcp.Stop();
            return port;
        }

        private static string FindBrowserExe()
        {
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string localApp = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);

            string[] candidates = new string[]
            {
                Path.Combine(pf86, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(localApp, @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(pf, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(pf86, @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(localApp, @"Google\Chrome\Application\chrome.exe")
            };

            foreach (string c in candidates)
            {
                if (!string.IsNullOrEmpty(c) && File.Exists(c)) return c;
            }
            return null;
        }

        private static void LaunchAppWindow(string baseUrl)
        {
            string browser = FindBrowserExe();
            try
            {
                if (!string.IsNullOrEmpty(browser))
                {
                    string args = string.Format(
                        "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1420,900 --no-first-run --no-default-browser-check",
                        baseUrl,
                        ProfileDir
                    );
                    Process.Start(new ProcessStartInfo(browser, args) { UseShellExecute = false });
                }
                else
                {
                    Process.Start(new ProcessStartInfo(baseUrl) { UseShellExecute = true });
                }
            }
            catch { }
        }

        private static JavaScriptSerializer CreateSerializer()
        {
            JavaScriptSerializer js = new JavaScriptSerializer();
            js.MaxJsonLength = int.MaxValue;
            return js;
        }

        private static Dictionary<string, object> ReadJsonBody(HttpListenerRequest req)
        {
            using (StreamReader sr = new StreamReader(req.InputStream, Encoding.UTF8))
            {
                string raw = sr.ReadToEnd();
                if (string.IsNullOrWhiteSpace(raw)) return new Dictionary<string, object>();
                object parsed = CreateSerializer().DeserializeObject(raw);
                Dictionary<string, object> dict = parsed as Dictionary<string, object>;
                return dict != null ? dict : new Dictionary<string, object>();
            }
        }

        private static string GetQueryParam(HttpListenerRequest req, string name)
        {
            string rawQuery = req.Url.Query;
            if (!string.IsNullOrEmpty(rawQuery))
            {
                string q = rawQuery.TrimStart('?');
                string[] pairs = q.Split('&');
                for (int i = 0; i < pairs.Length; i++)
                {
                    if (string.IsNullOrEmpty(pairs[i])) continue;
                    int eq = pairs[i].IndexOf('=');
                    string k = eq >= 0 ? pairs[i].Substring(0, eq) : pairs[i];
                    string v = eq >= 0 ? pairs[i].Substring(eq + 1) : "";
                    if (string.Equals(Uri.UnescapeDataString(k.Replace('+', ' ')), name, StringComparison.OrdinalIgnoreCase))
                    {
                        return Uri.UnescapeDataString(v.Replace('+', ' '));
                    }
                }
            }
            return req.QueryString[name];
        }

        private static string GetString(Dictionary<string, object> dict, string key)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                return Convert.ToString(val);
            }
            return "";
        }

        private static bool GetBool(Dictionary<string, object> dict, string key)
        {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val != null)
            {
                try { return Convert.ToBoolean(val); } catch { }
            }
            return false;
        }

        private static void AddSecurityHeaders(HttpListenerResponse resp)
        {
            resp.Headers["Cache-Control"] = "no-store";
            resp.Headers["X-Content-Type-Options"] = "nosniff";
            resp.Headers["X-Frame-Options"] = "DENY";
        }

        private static void SendBytes(HttpListenerResponse resp, byte[] bytes, string contentType, int statusCode)
        {
            try
            {
                resp.StatusCode = statusCode;
                resp.ContentType = contentType;
                AddSecurityHeaders(resp);
                resp.ContentLength64 = bytes.Length;
                resp.OutputStream.Write(bytes, 0, bytes.Length);
            }
            catch { }
            finally
            {
                try { resp.OutputStream.Close(); } catch { }
            }
        }

        private static void SendJson(HttpListenerResponse resp, object obj, int statusCode)
        {
            string json = CreateSerializer().Serialize(obj);
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            SendBytes(resp, bytes, "application/json; charset=utf-8", statusCode);
        }

        private static string GetMimeType(string filePath)
        {
            string ext = Path.GetExtension(filePath).ToLowerInvariant();
            switch (ext)
            {
                case ".html":
                case ".htm": return "text/html; charset=utf-8";
                case ".css": return "text/css; charset=utf-8";
                case ".js": return "application/javascript; charset=utf-8";
                case ".json": return "application/json; charset=utf-8";
                case ".svg": return "image/svg+xml";
                case ".png": return "image/png";
                case ".jpg":
                case ".jpeg": return "image/jpeg";
                case ".gif": return "image/gif";
                case ".webp": return "image/webp";
                case ".ico": return "image/x-icon";
                case ".bmp": return "image/bmp";
                case ".woff2": return "font/woff2";
                default: return "application/octet-stream";
            }
        }

        private static byte[] ReadEmbeddedResource(string name)
        {
            Assembly asm = Assembly.GetExecutingAssembly();
            using (Stream s = asm.GetManifestResourceStream(name))
            {
                if (s == null) return null;
                using (MemoryStream ms = new MemoryStream())
                {
                    s.CopyTo(ms);
                    return ms.ToArray();
                }
            }
        }

        private static T RunDialogOnStaThread<T>(Func<T> func)
        {
            Interlocked.Increment(ref ActiveDialogs);
            try
            {
                T result = default(T);
                Exception captured = null;
                Thread t = new Thread(delegate ()
                {
                    try
                    {
                        result = func();
                    }
                    catch (Exception ex)
                    {
                        captured = ex;
                    }
                });
                t.SetApartmentState(ApartmentState.STA);
                t.Start();
                t.Join();
                if (captured != null) throw captured;
                return result;
            }
            finally
            {
                Interlocked.Decrement(ref ActiveDialogs);
                lock (StateLock)
                {
                    LastHeartbeat = DateTime.UtcNow;
                }
            }
        }

        private static Form CreateTopMostOwner()
        {
            Form f = new Form();
            f.TopMost = true;
            f.ShowInTaskbar = false;
            f.FormBorderStyle = FormBorderStyle.FixedToolWindow;
            f.StartPosition = FormStartPosition.Manual;
            f.Location = new Point(-32000, -32000);
            f.Size = new Size(1, 1);
            f.Show();
            f.Activate();
            return f;
        }

        private static string FindDefaultDoc()
        {
            try
            {
                if (Directory.Exists(DocsDir))
                {
                    string[] files = Directory.GetFiles(DocsDir, "*.md");
                    Array.Sort(files, StringComparer.OrdinalIgnoreCase);
                    if (files.Length > 0) return files[0];
                }
                string readme = Path.Combine(AppRoot, "README.md");
                if (File.Exists(readme)) return readme;
            }
            catch { }
            return "";
        }

        private static List<string> CollectNoteFiles(string rootPath, int maxFiles)
        {
            List<string> results = new List<string>();
            if (string.IsNullOrEmpty(rootPath) || !Directory.Exists(rootPath)) return results;
            Stack<KeyValuePair<string, int>> stack = new Stack<KeyValuePair<string, int>>();
            stack.Push(new KeyValuePair<string, int>(rootPath, 0));

            while (stack.Count > 0 && results.Count < maxFiles)
            {
                KeyValuePair<string, int> cur = stack.Pop();
                if (cur.Value > 8) continue;

                try
                {
                    string[] files = Directory.GetFiles(cur.Key);
                    Array.Sort(files, StringComparer.OrdinalIgnoreCase);
                    for (int i = 0; i < files.Length && results.Count < maxFiles; i++)
                    {
                        if (NoteExtRe.IsMatch(files[i]))
                        {
                            results.Add(files[i]);
                        }
                    }
                }
                catch { }

                try
                {
                    string[] dirs = Directory.GetDirectories(cur.Key);
                    Array.Sort(dirs, StringComparer.OrdinalIgnoreCase);
                    for (int i = dirs.Length - 1; i >= 0; i--)
                    {
                        string name = Path.GetFileName(dirs[i]);
                        if (SkipFolders.Contains(name)) continue;
                        stack.Push(new KeyValuePair<string, int>(dirs[i], cur.Value + 1));
                    }
                }
                catch { }
            }
            return results;
        }

        private static string GetRelativePathSafe(string baseDir, string fullPath)
        {
            string normBase = Path.GetFullPath(baseDir).TrimEnd('\\', '/') + Path.DirectorySeparatorChar;
            string normFull = Path.GetFullPath(fullPath);
            if (normFull.StartsWith(normBase, StringComparison.OrdinalIgnoreCase))
            {
                return normFull.Substring(normBase.Length).Replace('\\', '/');
            }
            return Path.GetFileName(normFull);
        }

        private static Dictionary<string, object> BuildFileIndexEntry(string rootDir, string filePath)
        {
            FileInfo fi = new FileInfo(filePath);
            long ticks = fi.LastWriteTimeUtc.Ticks;
            long len = fi.Length;

            lock (IndexCacheLock)
            {
                CachedIndexItem cached;
                if (IndexCache.TryGetValue(fi.FullName, out cached) &&
                    cached.MtimeTicks == ticks &&
                    cached.Size == len)
                {
                    Dictionary<string, object> copy = new Dictionary<string, object>(cached.BaseEntry);
                    copy["relPath"] = GetRelativePathSafe(rootDir, fi.FullName);
                    return copy;
                }
            }

            Dictionary<string, object> entry = new Dictionary<string, object>();
            entry["path"] = fi.FullName;
            entry["name"] = fi.Name;
            entry["stem"] = Path.GetFileNameWithoutExtension(fi.Name);
            entry["relPath"] = GetRelativePathSafe(rootDir, fi.FullName);
            entry["mtime"] = fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss");
            entry["size"] = len;

            List<object> wikiLinks = new List<object>();
            List<string> mdLinks = new List<string>();
            List<string> tags = new List<string>();
            HashSet<string> tagSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            List<string> headings = new List<string>();

            if (fi.Length <= 512 * 1024)
            {
                string enc;
                string raw = ReadFileWithEncoding(fi.FullName, out enc);
                string[] lines = raw.Replace("\r\n", "\n").Replace("\r", "\n").Split('\n');

                int startLineIdx = 0;
                if (lines.Length > 0 && lines[0].Trim() == "---")
                {
                    int endFm = -1;
                    bool inTagsList = false;
                    List<string> fmTags = new List<string>();
                    for (int i = 1; i < Math.Min(lines.Length, 60); i++)
                    {
                        string l = lines[i];
                        string lt = l.Trim();
                        if (lt == "---" || lt == "...")
                        {
                            endFm = i;
                            break;
                        }
                        if (inTagsList)
                        {
                            Match lm = Regex.Match(l, @"^\s*-\s+(.+)$");
                            if (lm.Success)
                            {
                                string tv = lm.Groups[1].Value.Trim().Trim('"', '\'', '#');
                                if (!string.IsNullOrEmpty(tv)) fmTags.Add(tv);
                                continue;
                            }
                            inTagsList = false;
                        }
                        Match kv = Regex.Match(l, @"^([A-Za-z0-9_\u4e00-\u9fa5-]+)\s*:\s*(.*)$");
                        if (kv.Success && Regex.IsMatch(kv.Groups[1].Value, @"^tags?$", RegexOptions.IgnoreCase))
                        {
                            string val = kv.Groups[2].Value.Trim();
                            if (string.IsNullOrEmpty(val))
                            {
                                inTagsList = true;
                            }
                            else
                            {
                                val = val.Trim('[', ']');
                                string[] parts = val.Split(new char[] { ',', ' ', '\t' }, StringSplitOptions.RemoveEmptyEntries);
                                for (int p = 0; p < parts.Length; p++)
                                {
                                    string tv = parts[p].Trim().Trim('"', '\'', '#');
                                    if (!string.IsNullOrEmpty(tv)) fmTags.Add(tv);
                                }
                            }
                        }
                    }
                    if (endFm > 0)
                    {
                        startLineIdx = endFm + 1;
                        for (int t = 0; t < fmTags.Count; t++)
                        {
                            if (tagSet.Add(fmTags[t])) tags.Add(fmTags[t]);
                        }
                    }
                }

                bool inFence = false;
                char fenceChar = '`';
                int fenceLen = 0;
                HashSet<string> mdLinkSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

                for (int i = startLineIdx; i < lines.Length; i++)
                {
                    string line = lines[i];
                    if (!inFence)
                    {
                        Match fm = FenceOpenRe.Match(line);
                        if (fm.Success)
                        {
                            inFence = true;
                            fenceChar = fm.Groups[1].Value[0];
                            fenceLen = fm.Groups[1].Value.Length;
                            continue;
                        }
                    }
                    else
                    {
                        string t = line.TrimStart();
                        int count = 0;
                        while (count < t.Length && t[count] == fenceChar) count++;
                        if (count >= fenceLen && t.Substring(count).Trim().Length == 0)
                        {
                            inFence = false;
                        }
                        continue;
                    }

                    Match hm = HeadingRe.Match(line);
                    if (hm.Success && headings.Count < 30)
                    {
                        headings.Add(hm.Groups[1].Value.Trim());
                    }

                    string cleaned = InlineCodeRe.Replace(line, " ");

                    MatchCollection wms = WikiLinkRe.Matches(cleaned);
                    foreach (Match wm in wms)
                    {
                        string inner = wm.Groups[1].Value;
                        int pipe = inner.IndexOf('|');
                        string tp = (pipe >= 0 ? inner.Substring(0, pipe) : inner).Trim();
                        int hash = tp.IndexOf('#');
                        string target = (hash >= 0 ? tp.Substring(0, hash) : tp).Trim();
                        if (string.IsNullOrEmpty(target)) continue;
                        if (wm.Value.StartsWith("!") && ImageExtRe.IsMatch(target)) continue;

                        string snippet = line.Trim();
                        if (snippet.Length > 140) snippet = snippet.Substring(0, 140);
                        Dictionary<string, object> linkObj = new Dictionary<string, object>();
                        linkObj["target"] = target;
                        linkObj["line"] = i + 1;
                        linkObj["snippet"] = snippet;
                        wikiLinks.Add(linkObj);
                    }

                    MatchCollection mms = MdLinkRe.Matches(cleaned);
                    foreach (Match mm in mms)
                    {
                        string href = mm.Groups[1].Value.Trim();
                        if (string.IsNullOrEmpty(href) || href.StartsWith("#") ||
                            href.StartsWith("http:", StringComparison.OrdinalIgnoreCase) ||
                            href.StartsWith("https:", StringComparison.OrdinalIgnoreCase) ||
                            href.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase))
                        {
                            continue;
                        }
                        int hash = href.IndexOf('#');
                        string bare = hash >= 0 ? href.Substring(0, hash) : href;
                        if (NoteExtRe.IsMatch(bare) && mdLinkSet.Add(bare))
                        {
                            mdLinks.Add(bare);
                        }
                    }

                    MatchCollection tms = TagRe.Matches(cleaned);
                    foreach (Match tm in tms)
                    {
                        string tag = tm.Groups[1].Value;
                        if (HexColorRe.IsMatch(tag)) continue;
                        if (tagSet.Add(tag)) tags.Add(tag);
                    }
                }
            }

            entry["wikiLinks"] = wikiLinks;
            entry["mdLinks"] = mdLinks;
            entry["tags"] = tags;
            entry["headings"] = headings;

            lock (IndexCacheLock)
            {
                if (IndexCache.Count > 2000) IndexCache.Clear();
                CachedIndexItem item = new CachedIndexItem();
                item.MtimeTicks = ticks;
                item.Size = len;
                item.BaseEntry = new Dictionary<string, object>(entry);
                IndexCache[fi.FullName] = item;
            }
            return entry;
        }

        private static List<object> GetDirectoryTree(string rootPath, int depth)
        {
            List<object> items = new List<object>();
            if (depth > 8 || string.IsNullOrEmpty(rootPath) || !Directory.Exists(rootPath))
            {
                return items;
            }

            string[] dirs = null;
            try
            {
                dirs = Directory.GetDirectories(rootPath);
                Array.Sort(dirs, StringComparer.OrdinalIgnoreCase);
            }
            catch { }

            if (dirs != null)
            {
                foreach (string d in dirs)
                {
                    try
                    {
                        string name = Path.GetFileName(d);
                        if (SkipFolders.Contains(name)) continue;
                        Dictionary<string, object> node = new Dictionary<string, object>();
                        node["name"] = name;
                        node["path"] = d;
                        node["type"] = "folder";
                        node["children"] = GetDirectoryTree(d, depth + 1);
                        items.Add(node);
                    }
                    catch { }
                }
            }

            string[] files = null;
            try
            {
                files = Directory.GetFiles(rootPath);
                Array.Sort(files, StringComparer.OrdinalIgnoreCase);
            }
            catch { }

            if (files != null)
            {
                foreach (string f in files)
                {
                    try
                    {
                        string ext = Path.GetExtension(f);
                        if (!AllowedExts.Contains(ext)) continue;
                        FileInfo fi = new FileInfo(f);
                        Dictionary<string, object> node = new Dictionary<string, object>();
                        node["name"] = fi.Name;
                        node["path"] = fi.FullName;
                        node["type"] = "file";
                        node["ext"] = ext.ToLowerInvariant();
                        node["size"] = fi.Length;
                        items.Add(node);
                    }
                    catch { }
                }
            }

            return items;
        }

        private static void HandleRequest(HttpListenerContext ctx)
        {
            HttpListenerRequest req = ctx.Request;
            HttpListenerResponse resp = ctx.Response;
            string path = req.Url.AbsolutePath;
            string method = req.HttpMethod.ToUpperInvariant();

            try
            {
                if (path.StartsWith("/api/", StringComparison.OrdinalIgnoreCase))
                {
                    if (!AuthorizeRequest(req, resp, method))
                    {
                        return;
                    }
                }

                if (path == "/api/heartbeat")
                {
                    string[] pending;
                    lock (StateLock)
                    {
                        HasClient = true;
                        LastHeartbeat = DateTime.UtcNow;
                        ShutdownRequestedAt = null;
                        pending = PendingExternalFiles.ToArray();
                        PendingExternalFiles.Clear();
                    }
                    Dictionary<string, object> hb = new Dictionary<string, object>();
                    hb["ok"] = true;
                    hb["pendingFiles"] = pending;
                    SendJson(resp, hb, 200);
                    return;
                }

                if (path == "/api/external/open" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string extPath = GetString(body, "path");
                    lock (StateLock)
                    {
                        if (!string.IsNullOrWhiteSpace(extPath) && File.Exists(extPath))
                        {
                            PendingExternalFiles.Add(Path.GetFullPath(extPath));
                        }
                        ShutdownRequestedAt = null;
                    }
                    SendJson(resp, new Dictionary<string, object> { { "ok", true } }, 200);
                    return;
                }

                if (path == "/api/shutdown")
                {
                    lock (StateLock)
                    {
                        ShutdownRequestedAt = DateTime.UtcNow;
                    }
                    SendJson(resp, new Dictionary<string, object> { { "ok", true } }, 200);
                    return;
                }

                if (path == "/api/init")
                {
                    lock (StateLock)
                    {
                        HasClient = true;
                        LastHeartbeat = DateTime.UtcNow;
                        ShutdownRequestedAt = null;
                    }
                    object settingsObj = null;
                    lock (ConfigLock)
                    {
                        if (File.Exists(ConfigFile))
                        {
                            try
                            {
                                string rawCfg = File.ReadAllText(ConfigFile, Encoding.UTF8);
                                settingsObj = CreateSerializer().DeserializeObject(rawCfg);
                            }
                            catch { }
                        }
                    }
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["appRoot"] = AppRoot;
                    data["docsDir"] = DocsDir;
                    data["defaultDoc"] = FindDefaultDoc();
                    data["initialFile"] = InitialFile;
                    data["settings"] = settingsObj;
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/settings")
                {
                    if (method == "GET")
                    {
                        lock (ConfigLock)
                        {
                            if (File.Exists(ConfigFile))
                            {
                                byte[] raw = File.ReadAllBytes(ConfigFile);
                                SendBytes(resp, raw, "application/json; charset=utf-8", 200);
                            }
                            else
                            {
                                SendJson(resp, new Dictionary<string, object>(), 200);
                            }
                        }
                    }
                    else if (method == "POST")
                    {
                        using (StreamReader sr = new StreamReader(req.InputStream, Encoding.UTF8))
                        {
                            string body = sr.ReadToEnd();
                            lock (ConfigLock)
                            {
                                EnsureDirectories();
                                WriteFileAtomic(ConfigFile, body);
                            }
                        }
                        SendJson(resp, new Dictionary<string, object> { { "ok", true } }, 200);
                    }
                    return;
                }

                if (path == "/api/file" && method == "GET")
                {
                    string filePath = GetQueryParam(req, "path");
                    if (string.IsNullOrWhiteSpace(filePath) || !File.Exists(filePath))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "File not found" } }, 404);
                        return;
                    }
                    FileInfo fi = new FileInfo(filePath);
                    string encodingName;
                    string content = ReadFileWithEncoding(fi.FullName, out encodingName);
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["path"] = fi.FullName;
                    data["name"] = fi.Name;
                    data["dir"] = fi.DirectoryName;
                    data["size"] = fi.Length;
                    data["encoding"] = encodingName;
                    data["mtime"] = fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss");
                    data["content"] = content;
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/file/save" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string filePath = GetString(body, "path");
                    string content = GetString(body, "content");
                    if (string.IsNullOrWhiteSpace(filePath))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Missing path" } }, 400);
                        return;
                    }
                    WriteFileAtomic(filePath, content);
                    FileInfo fi = new FileInfo(filePath);
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["path"] = fi.FullName;
                    data["name"] = fi.Name;
                    data["dir"] = fi.DirectoryName;
                    data["size"] = fi.Length;
                    data["encoding"] = "UTF-8";
                    data["mtime"] = fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss");
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/file/create" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string targetDir = GetString(body, "dir");
                    string name = GetString(body, "name");
                    bool isFolder = GetBool(body, "isFolder");
                    string content = GetString(body, "content");

                    if (string.IsNullOrWhiteSpace(targetDir) || !IsSafeSingleName(name))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Invalid directory or name" } }, 400);
                        return;
                    }
                    string newPath = Path.Combine(targetDir, name);
                    if (File.Exists(newPath) || Directory.Exists(newPath))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Target already exists" } }, 409);
                        return;
                    }
                    if (isFolder) Directory.CreateDirectory(newPath);
                    else WriteFileAtomic(newPath, content);

                    SendJson(resp, new Dictionary<string, object> { { "ok", true }, { "path", newPath }, { "name", name } }, 200);
                    return;
                }

                if (path == "/api/file/rename" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string oldPath = GetString(body, "oldPath");
                    string newName = GetString(body, "newName");
                    if (string.IsNullOrWhiteSpace(oldPath) || !IsSafeSingleName(newName))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Invalid parameters" } }, 400);
                        return;
                    }
                    string parent = Path.GetDirectoryName(oldPath);
                    if (string.IsNullOrEmpty(parent))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Invalid path" } }, 400);
                        return;
                    }
                    string newPath = Path.Combine(parent, newName);
                    if (File.Exists(newPath) || Directory.Exists(newPath))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Name already exists" } }, 409);
                        return;
                    }
                    if (Directory.Exists(oldPath)) Directory.Move(oldPath, newPath);
                    else if (File.Exists(oldPath)) File.Move(oldPath, newPath);
                    else
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Not found" } }, 404);
                        return;
                    }
                    SendJson(resp, new Dictionary<string, object> { { "ok", true }, { "path", newPath }, { "name", newName } }, 200);
                    return;
                }

                if (path == "/api/file/delete" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string targetPath = GetString(body, "path");
                    if (Directory.Exists(targetPath))
                    {
                        FileSystem.DeleteDirectory(targetPath, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                    }
                    else if (File.Exists(targetPath))
                    {
                        FileSystem.DeleteFile(targetPath, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                    }
                    else
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Path not found" } }, 404);
                        return;
                    }
                    SendJson(resp, new Dictionary<string, object> { { "ok", true } }, 200);
                    return;
                }

                if (path == "/api/file/reveal" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string targetPath = GetString(body, "path");
                    if (!string.IsNullOrEmpty(targetPath))
                    {
                        string normalized = Path.GetFullPath(targetPath);
                        if (normalized.IndexOf('"') < 0 && (File.Exists(normalized) || Directory.Exists(normalized)))
                        {
                            Process.Start("explorer.exe", "/select,\"" + normalized + "\"");
                            SendJson(resp, new Dictionary<string, object> { { "ok", true } }, 200);
                            return;
                        }
                    }
                    SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Path not found" } }, 404);
                    return;
                }

                if (path == "/api/file/stat" && method == "GET")
                {
                    string filePath = GetQueryParam(req, "path");
                    if (string.IsNullOrWhiteSpace(filePath))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Missing path" } }, 400);
                        return;
                    }
                    if (!File.Exists(filePath))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", true }, { "exists", false }, { "mtime", "" }, { "size", 0 } }, 200);
                        return;
                    }
                    FileInfo fi = new FileInfo(filePath);
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["exists"] = true;
                    data["mtime"] = fi.LastWriteTime.ToString("yyyy-MM-dd HH:mm:ss");
                    data["size"] = fi.Length;
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/workspace/index" && method == "GET")
                {
                    string dir = GetQueryParam(req, "dir");
                    if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Folder not found" } }, 404);
                        return;
                    }
                    List<string> noteFiles = CollectNoteFiles(dir, 1000);
                    List<object> entries = new List<object>();
                    for (int i = 0; i < noteFiles.Count; i++)
                    {
                        try
                        {
                            entries.Add(BuildFileIndexEntry(dir, noteFiles[i]));
                        }
                        catch { }
                    }
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["dir"] = dir;
                    data["count"] = entries.Count;
                    data["files"] = entries;
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/workspace/search" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string dir = GetString(body, "dir");
                    string query = GetString(body, "query");
                    bool caseSensitive = GetBool(body, "caseSensitive");
                    bool useRegex = GetBool(body, "regex");
                    int maxResults = 200;
                    object maxObj;
                    if (body.TryGetValue("maxResults", out maxObj) && maxObj != null)
                    {
                        try { maxResults = Math.Max(1, Math.Min(1000, Convert.ToInt32(maxObj))); } catch { }
                    }

                    if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Folder not found" } }, 404);
                        return;
                    }
                    if (string.IsNullOrEmpty(query))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Missing query" } }, 400);
                        return;
                    }

                    Regex rx = null;
                    if (useRegex)
                    {
                        try
                        {
                            rx = new Regex(query, caseSensitive ? RegexOptions.None : RegexOptions.IgnoreCase);
                        }
                        catch (Exception rex)
                        {
                            SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Invalid regex: " + rex.Message } }, 400);
                            return;
                        }
                    }

                    StringComparison cmp = caseSensitive ? StringComparison.Ordinal : StringComparison.OrdinalIgnoreCase;
                    List<string> noteFiles = CollectNoteFiles(dir, 1000);
                    List<object> fileResults = new List<object>();
                    int totalMatches = 0;

                    for (int i = 0; i < noteFiles.Count && totalMatches < maxResults; i++)
                    {
                        try
                        {
                            FileInfo fi = new FileInfo(noteFiles[i]);
                            if (fi.Length > 2 * 1024 * 1024) continue;
                            string enc;
                            string content = ReadFileWithEncoding(fi.FullName, out enc);
                            string[] lines = content.Replace("\r\n", "\n").Replace("\r", "\n").Split('\n');
                            List<object> lineMatches = new List<object>();
                            for (int ln = 0; ln < lines.Length && totalMatches < maxResults; ln++)
                            {
                                string cur = lines[ln];
                                bool hit = useRegex ? rx.IsMatch(cur) : (cur.IndexOf(query, cmp) >= 0);
                                if (hit)
                                {
                                    string excerpt = cur.Trim();
                                    if (excerpt.Length > 240) excerpt = excerpt.Substring(0, 240);
                                    Dictionary<string, object> mObj = new Dictionary<string, object>();
                                    mObj["line"] = ln + 1;
                                    mObj["text"] = excerpt;
                                    lineMatches.Add(mObj);
                                    totalMatches++;
                                }
                            }
                            if (lineMatches.Count > 0)
                            {
                                Dictionary<string, object> fObj = new Dictionary<string, object>();
                                fObj["path"] = fi.FullName;
                                fObj["name"] = fi.Name;
                                fObj["relPath"] = GetRelativePathSafe(dir, fi.FullName);
                                fObj["matches"] = lineMatches;
                                fileResults.Add(fObj);
                            }
                        }
                        catch { }
                    }

                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["totalMatches"] = totalMatches;
                    data["results"] = fileResults;
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/tree" && method == "GET")
                {
                    string dir = GetQueryParam(req, "dir");
                    if (string.IsNullOrWhiteSpace(dir) || !Directory.Exists(dir))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Folder not found" } }, 404);
                        return;
                    }
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["dir"] = dir;
                    data["name"] = Path.GetFileName(dir.TrimEnd('\\', '/'));
                    data["items"] = GetDirectoryTree(dir, 0);
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/dialog/open" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string initDir = GetString(body, "initialDir");
                    string[] selected = RunDialogOnStaThread<string[]>(delegate ()
                    {
                        using (Form owner = CreateTopMostOwner())
                        using (OpenFileDialog dlg = new OpenFileDialog())
                        {
                            dlg.Filter = "Markdown Files (*.md;*.markdown;*.txt)|*.md;*.markdown;*.mdown;*.mkd;*.txt|All Files (*.*)|*.*";
                            dlg.Multiselect = true;
                            if (!string.IsNullOrEmpty(initDir) && Directory.Exists(initDir)) dlg.InitialDirectory = initDir;
                            if (dlg.ShowDialog(owner) == DialogResult.OK) return dlg.FileNames;
                            return null;
                        }
                    });
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["canceled"] = (selected == null);
                    data["paths"] = selected != null ? selected : new string[0];
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/dialog/save" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string initDir = GetString(body, "initialDir");
                    string defName = GetString(body, "defaultName");
                    string filter = GetString(body, "filter");
                    string chosen = RunDialogOnStaThread<string>(delegate ()
                    {
                        using (Form owner = CreateTopMostOwner())
                        using (SaveFileDialog dlg = new SaveFileDialog())
                        {
                            dlg.Filter = !string.IsNullOrEmpty(filter)
                                ? filter
                                : "Markdown Files (*.md)|*.md|Text Files (*.txt)|*.txt|All Files (*.*)|*.*";
                            if (!string.IsNullOrEmpty(defName)) dlg.FileName = defName;
                            if (!string.IsNullOrEmpty(initDir) && Directory.Exists(initDir)) dlg.InitialDirectory = initDir;
                            if (dlg.ShowDialog(owner) == DialogResult.OK) return dlg.FileName;
                            return null;
                        }
                    });
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["canceled"] = (chosen == null);
                    data["path"] = chosen != null ? chosen : "";
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/dialog/folder" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string initDir = GetString(body, "initialDir");
                    string chosen = RunDialogOnStaThread<string>(delegate ()
                    {
                        using (Form owner = CreateTopMostOwner())
                        using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                        {
                            dlg.ShowNewFolderButton = true;
                            if (!string.IsNullOrEmpty(initDir) && Directory.Exists(initDir)) dlg.SelectedPath = initDir;
                            if (dlg.ShowDialog(owner) == DialogResult.OK) return dlg.SelectedPath;
                            return null;
                        }
                    });
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["canceled"] = (chosen == null);
                    data["path"] = chosen != null ? chosen : "";
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/dialog/image" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string initDir = GetString(body, "initialDir");
                    string chosen = RunDialogOnStaThread<string>(delegate ()
                    {
                        using (Form owner = CreateTopMostOwner())
                        using (OpenFileDialog dlg = new OpenFileDialog())
                        {
                            dlg.Filter = "Images (*.png;*.jpg;*.jpeg;*.gif;*.webp;*.svg;*.bmp)|*.png;*.jpg;*.jpeg;*.gif;*.webp;*.svg;*.bmp|All Files (*.*)|*.*";
                            if (!string.IsNullOrEmpty(initDir) && Directory.Exists(initDir)) dlg.InitialDirectory = initDir;
                            if (dlg.ShowDialog(owner) == DialogResult.OK) return dlg.FileName;
                            return null;
                        }
                    });
                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["canceled"] = (chosen == null);
                    data["path"] = chosen != null ? chosen : "";
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/image/save" && method == "POST")
                {
                    Dictionary<string, object> body = ReadJsonBody(req);
                    string docDir = GetString(body, "docDir");
                    string ext = GetString(body, "ext").Trim().TrimStart('.').ToLowerInvariant();
                    if (string.IsNullOrEmpty(ext)) ext = "png";
                    if (!AllowedImageExts.Contains(ext))
                    {
                        SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Unsupported image extension" } }, 400);
                        return;
                    }
                    string baseDir = (!string.IsNullOrEmpty(docDir) && Directory.Exists(docDir)) ? docDir : DocsDir;
                    string assetsDir = Path.Combine(baseDir, "assets");
                    if (!Directory.Exists(assetsDir)) Directory.CreateDirectory(assetsDir);

                    string fileName = "img_" + DateTime.Now.ToString("yyyyMMdd_HHmmss_fff") + "." + ext;
                    string outPath = Path.Combine(assetsDir, fileName);
                    string rawB64 = GetString(body, "base64");
                    int comma = rawB64.IndexOf(',');
                    if (comma >= 0) rawB64 = rawB64.Substring(comma + 1);
                    byte[] imgBytes = Convert.FromBase64String(rawB64);
                    File.WriteAllBytes(outPath, imgBytes);

                    Dictionary<string, object> data = new Dictionary<string, object>();
                    data["ok"] = true;
                    data["fullPath"] = outPath;
                    data["relativePath"] = "assets/" + fileName;
                    SendJson(resp, data, 200);
                    return;
                }

                if (path == "/api/asset" && method == "GET")
                {
                    string assetPath = GetQueryParam(req, "path");
                    string baseDir = GetQueryParam(req, "baseDir");
                    if (string.IsNullOrWhiteSpace(assetPath))
                    {
                        SendBytes(resp, new byte[0], "application/octet-stream", 404);
                        return;
                    }
                    string resolved = assetPath;
                    if (!Path.IsPathRooted(resolved) && !string.IsNullOrWhiteSpace(baseDir))
                    {
                        resolved = Path.Combine(baseDir, resolved);
                    }
                    if (File.Exists(resolved))
                    {
                        SendBytes(resp, File.ReadAllBytes(resolved), GetMimeType(resolved), 200);
                    }
                    else
                    {
                        SendBytes(resp, new byte[0], "application/octet-stream", 404);
                    }
                    return;
                }

                // 静态资源：优先读取内嵌资源，确保单文件 EXE 独立可用
                string rel = (path == "/") ? "index.html" : path.TrimStart('/');
                if (rel.Contains(".."))
                {
                    SendBytes(resp, new byte[0], "text/plain", 403);
                    return;
                }

                byte[] embedded = ReadEmbeddedResource(rel);
                if (embedded != null)
                {
                    if (string.Equals(rel, "index.html", StringComparison.OrdinalIgnoreCase))
                    {
                        string html = Encoding.UTF8.GetString(embedded).Replace("__MDY_TOKEN__", SessionToken);
                        SendBytes(resp, Encoding.UTF8.GetBytes(html), "text/html; charset=utf-8", 200);
                    }
                    else
                    {
                        SendBytes(resp, embedded, GetMimeType(rel), 200);
                    }
                    return;
                }

                // 兼容外部 app/ 目录（严格限定在 app/ 目录之内）
                string appDirFull = Path.GetFullPath(Path.Combine(AppRoot, "app"));
                string appDirPrefix = appDirFull.TrimEnd('\\', '/') + Path.DirectorySeparatorChar;
                string diskPath = Path.GetFullPath(Path.Combine(appDirFull, rel.Replace('/', '\\')));
                if (!diskPath.StartsWith(appDirPrefix, StringComparison.OrdinalIgnoreCase))
                {
                    SendBytes(resp, new byte[0], "text/plain", 403);
                    return;
                }
                if (File.Exists(diskPath))
                {
                    if (string.Equals(rel, "index.html", StringComparison.OrdinalIgnoreCase))
                    {
                        string html = File.ReadAllText(diskPath, Encoding.UTF8).Replace("__MDY_TOKEN__", SessionToken);
                        SendBytes(resp, Encoding.UTF8.GetBytes(html), "text/html; charset=utf-8", 200);
                    }
                    else
                    {
                        SendBytes(resp, File.ReadAllBytes(diskPath), GetMimeType(diskPath), 200);
                    }
                    return;
                }

                SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", "Not Found" } }, 404);
            }
            catch (Exception ex)
            {
                SendJson(resp, new Dictionary<string, object> { { "ok", false }, { "error", ex.Message } }, 500);
            }
        }
    }
}
