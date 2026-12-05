using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("PriceTag Pro Silent Print Agent")]
[assembly: AssemblyProduct("PriceTag Pro Print Agent")]
[assembly: AssemblyCompany("PriceTag Pro")]
[assembly: AssemblyVersion("1.0.0.0")]
[assembly: AssemblyFileVersion("1.0.0.0")]

namespace PriceTagPrintAgent
{
    internal static class Program
    {
        public const string AgentVersion = "1.0.0";
        public const int ListenPort = 18421;
        public const string MutexName = "Local\\PriceTagPrintAgent_Singleton_v1";
        public const string RunRegistryKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
        public const string UninstallRegistryKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\PriceTagPrintAgent";
        public const string RegistryValueName = "PriceTagPrintAgent";

        private static readonly string InstallDir = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "PriceTagPrintAgent"
        );
        private static readonly string InstallExePath = Path.Combine(InstallDir, "PriceTagPrintAgent.exe");
        private static readonly string LogFilePath = Path.Combine(InstallDir, "agent.log");
        private static readonly string AllowedOriginsPath = Path.Combine(InstallDir, "allowed-origins.txt");

        private static readonly object LogLock = new object();
        private static readonly ManualResetEvent StopSignal = new ManualResetEvent(false);
        private static TcpListener _listener;
        private static volatile bool _shuttingDown = false;

        private static readonly Regex ZplPattern = new Regex(
            @"bpl-z|zpl|zebra|zd\d|zt\d|gk\d|gx\d|lp\s*28",
            RegexOptions.IgnoreCase | RegexOptions.Compiled
        );

        private static readonly Regex TsplPattern = new Regex(
            @"tspl|tsc|xprinter|xp-3\d|xp-4\d|gainscha|gprinter|rongta|hprt|godex|bpl-e|postek|argox|thermal|barcode|label",
            RegexOptions.IgnoreCase | RegexOptions.Compiled
        );

        [STAThread]
        private static int Main(string[] args)
        {
            bool background = false;
            bool install = false;
            bool uninstall = false;
            bool stop = false;
            bool silent = false;

            if (args != null)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    string a = (args[i] ?? "").Trim().ToLowerInvariant();
                    if (a == "--background" || a == "-b") background = true;
                    else if (a == "--install" || a == "-i") install = true;
                    else if (a == "--uninstall" || a == "-u") uninstall = true;
                    else if (a == "--stop" || a == "-s") stop = true;
                    else if (a == "--silent" || a == "-q") silent = true;
                }
            }

            try
            {
                if (uninstall)
                {
                    PerformUninstall(silent);
                    return 0;
                }

                if (stop)
                {
                    StopExistingAgent();
                    return 0;
                }

                if (background)
                {
                    RunBackgroundServer();
                    return 0;
                }

                // Double-clicking the installed exe directly runs it silently in background
                string currentExe = Path.GetFullPath(Application.ExecutablePath);
                string targetExe = Path.GetFullPath(InstallExePath);
                if (!install && string.Equals(currentExe, targetExe, StringComparison.OrdinalIgnoreCase))
                {
                    EnsureRunAtStartup(targetExe);
                    RunBackgroundServer();
                    return 0;
                }

                PerformInstall(silent);
                return 0;
            }
            catch (Exception ex)
            {
                WriteLog("Fatal error: " + ex.ToString());
                if (!background && !silent)
                {
                    ShowRtlMessage(
                        "تعذر إتمام العملية:\n" + ex.Message,
                        "برنامج الطباعة المساعد - PriceTag Pro",
                        MessageBoxIcon.Error
                    );
                }
                return 1;
            }
        }

        private static void PerformInstall(bool silent)
        {
            StopExistingAgent();
            Directory.CreateDirectory(InstallDir);

            string sourceExe = Path.GetFullPath(Application.ExecutablePath);
            string targetExe = Path.GetFullPath(InstallExePath);

            if (!string.Equals(sourceExe, targetExe, StringComparison.OrdinalIgnoreCase))
            {
                CopyFileWithRetry(sourceExe, targetExe, 10, 200);
            }

            // Write convenient uninstaller script inside install dir
            string uninstallBat = Path.Combine(InstallDir, "Uninstall.bat");
            File.WriteAllText(
                uninstallBat,
                "@echo off\r\n\"%~dp0PriceTagPrintAgent.exe\" --uninstall\r\n",
                Encoding.ASCII
            );

            EnsureRunAtStartup(targetExe);
            RegisterUninstallEntry(targetExe);

            // Launch silent background daemon
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = targetExe;
            psi.Arguments = "--background";
            psi.WorkingDirectory = InstallDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            Process.Start(psi);

            bool healthy = WaitForAgentHealth(3500);
            WriteLog("Installed to " + targetExe + " | healthy=" + healthy);

            if (!silent)
            {
                if (healthy)
                {
                    ShowRtlMessage(
                        "تم تثبيت وتشغيل برنامج الطباعة المساعد بنجاح!\n\n" +
                        "• يعمل البرنامج الآن في الخلفية بصمت على المنفذ " + ListenPort + ".\n" +
                        "• يبدأ تلقائياً مع تشغيل ويندوز بدون أي نوافذ.\n" +
                        "• يمكنك الآن العودة إلى المتصفح والضغط على (تحديث) ثم الطباعة مباشرة.",
                        "برنامج الطباعة المساعد - PriceTag Pro",
                        MessageBoxIcon.Information
                    );
                }
                else
                {
                    ShowRtlMessage(
                        "تم نسخ البرنامج وإضافته للتشغيل التلقائي، لكن تعذر التحقق من المنفذ " + ListenPort + ".\n" +
                        "تأكد من عدم حجب برنامج الحماية للاتصال المحلي على 127.0.0.1.",
                        "برنامج الطباعة المساعد - PriceTag Pro",
                        MessageBoxIcon.Warning
                    );
                }
            }
        }

        private static void PerformUninstall(bool silent)
        {
            StopExistingAgent();

            try
            {
                using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(RunRegistryKey, true))
                {
                    if (runKey != null)
                    {
                        runKey.DeleteValue(RegistryValueName, false);
                    }
                }
            }
            catch (Exception ex)
            {
                WriteLog("Failed deleting Run key: " + ex.Message);
            }

            try
            {
                Registry.CurrentUser.DeleteSubKeyTree(UninstallRegistryKey, false);
            }
            catch (Exception ex)
            {
                WriteLog("Failed deleting Uninstall key: " + ex.Message);
            }

            // Schedule self-deletion if running from inside InstallDir
            try
            {
                if (Directory.Exists(InstallDir))
                {
                    string cmd = "/c ping -n 2 127.0.0.1 >nul & rmdir /s /q \"" + InstallDir + "\"";
                    ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", cmd);
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.WindowStyle = ProcessWindowStyle.Hidden;
                    Process.Start(psi);
                }
            }
            catch (Exception ex)
            {
                WriteLog("Failed scheduling directory removal: " + ex.Message);
            }

            if (!silent)
            {
                ShowRtlMessage(
                    "تمت إزالة برنامج الطباعة المساعد وإيقاف تشغيله التلقائي بنجاح.",
                    "برنامج الطباعة المساعد - PriceTag Pro",
                    MessageBoxIcon.Information
                );
            }
        }

        private static void EnsureRunAtStartup(string targetExe)
        {
            using (RegistryKey runKey = Registry.CurrentUser.OpenSubKey(RunRegistryKey, true) ??
                                        Registry.CurrentUser.CreateSubKey(RunRegistryKey))
            {
                if (runKey != null)
                {
                    runKey.SetValue(RegistryValueName, "\"" + targetExe + "\" --background", RegistryValueKind.String);
                }
            }
        }

        private static void RegisterUninstallEntry(string targetExe)
        {
            using (RegistryKey key = Registry.CurrentUser.CreateSubKey(UninstallRegistryKey))
            {
                if (key != null)
                {
                    key.SetValue("DisplayName", "PriceTag Pro - Print Agent", RegistryValueKind.String);
                    key.SetValue("DisplayVersion", AgentVersion, RegistryValueKind.String);
                    key.SetValue("Publisher", "PriceTag Pro", RegistryValueKind.String);
                    key.SetValue("InstallLocation", InstallDir, RegistryValueKind.String);
                    key.SetValue("UninstallString", "\"" + targetExe + "\" --uninstall", RegistryValueKind.String);
                    key.SetValue("QuietUninstallString", "\"" + targetExe + "\" --uninstall --silent", RegistryValueKind.String);
                    key.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
        }

        private static void StopExistingAgent()
        {
            // Ask running daemon gracefully via HTTP /shutdown
            try
            {
                using (TcpClient client = new TcpClient())
                {
                    IAsyncResult ar = client.BeginConnect(IPAddress.Loopback, ListenPort, null, null);
                    if (ar.AsyncWaitHandle.WaitOne(400))
                    {
                        client.EndConnect(ar);
                        using (NetworkStream ns = client.GetStream())
                        {
                            byte[] req = Encoding.ASCII.GetBytes(
                                "POST /shutdown HTTP/1.1\r\nHost: 127.0.0.1:" + ListenPort + "\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                            );
                            ns.Write(req, 0, req.Length);
                            ns.Flush();
                        }
                    }
                }
                Thread.Sleep(350);
            }
            catch
            {
                // Ignore if not listening
            }

            // Fallback: terminate any remaining sibling PriceTagPrintAgent process
            int currentPid = Process.GetCurrentProcess().Id;
            Process[] procs = Process.GetProcessesByName("PriceTagPrintAgent");
            foreach (Process p in procs)
            {
                try
                {
                    if (p.Id != currentPid)
                    {
                        if (!p.WaitForExit(500))
                        {
                            p.Kill();
                            p.WaitForExit(1500);
                        }
                    }
                }
                catch
                {
                    // Ignore inaccessible processes
                }
                finally
                {
                    p.Dispose();
                }
            }
        }

        private static bool WaitForAgentHealth(int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                try
                {
                    using (TcpClient client = new TcpClient())
                    {
                        IAsyncResult ar = client.BeginConnect(IPAddress.Loopback, ListenPort, null, null);
                        if (ar.AsyncWaitHandle.WaitOne(300))
                        {
                            client.EndConnect(ar);
                            using (NetworkStream ns = client.GetStream())
                            {
                                ns.ReadTimeout = 500;
                                byte[] req = Encoding.ASCII.GetBytes(
                                    "GET /health HTTP/1.1\r\nHost: 127.0.0.1:" + ListenPort + "\r\nConnection: close\r\n\r\n"
                                );
                                ns.Write(req, 0, req.Length);
                                ns.Flush();

                                byte[] buf = new byte[512];
                                int read = ns.Read(buf, 0, buf.Length);
                                if (read > 0)
                                {
                                    string resp = Encoding.UTF8.GetString(buf, 0, read);
                                    if (resp.Contains("\"ok\":true"))
                                    {
                                        return true;
                                    }
                                }
                            }
                        }
                    }
                }
                catch
                {
                    // Retry until timeout
                }
                Thread.Sleep(150);
            }
            return false;
        }

        private static void CopyFileWithRetry(string source, string destination, int maxAttempts, int delayMs)
        {
            for (int attempt = 1; attempt <= maxAttempts; attempt++)
            {
                try
                {
                    File.Copy(source, destination, true);
                    return;
                }
                catch (IOException)
                {
                    if (attempt == maxAttempts) throw;
                    Thread.Sleep(delayMs);
                }
                catch (UnauthorizedAccessException)
                {
                    if (attempt == maxAttempts) throw;
                    Thread.Sleep(delayMs);
                }
            }
        }

        private static void RunBackgroundServer()
        {
            bool createdNew = false;
            using (Mutex singleton = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    return;
                }

                Directory.CreateDirectory(InstallDir);
                _listener = new TcpListener(IPAddress.Loopback, ListenPort);
                _listener.Start();
                WriteLog("Print Agent listening on http://127.0.0.1:" + ListenPort);

                Thread acceptThread = new Thread(AcceptLoop);
                acceptThread.IsBackground = true;
                acceptThread.Start();

                StopSignal.WaitOne();
                _shuttingDown = true;

                try
                {
                    _listener.Stop();
                }
                catch
                {
                }
            }
        }

        private static void AcceptLoop()
        {
            while (!_shuttingDown)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(HandleClient, client);
                }
                catch (SocketException)
                {
                    if (_shuttingDown) break;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    WriteLog("AcceptLoop error: " + ex.Message);
                    if (_shuttingDown) break;
                    Thread.Sleep(100);
                }
            }
        }

        private static void HandleClient(object state)
        {
            TcpClient client = (TcpClient)state;
            try
            {
                client.ReceiveTimeout = 30000;
                client.SendTimeout = 30000;
                using (client)
                using (NetworkStream stream = client.GetStream())
                {
                    HttpRequestData req = ReadHttpRequest(stream);
                    if (req == null)
                    {
                        return;
                    }

                    string origin = GetHeader(req.Headers, "origin");
                    if (!IsOriginAllowed(origin))
                    {
                        SendJsonResponse(stream, 403, "Forbidden", new Dictionary<string, object>
                        {
                            { "ok", false },
                            { "error", "Origin not allowed by local allowed-origins.txt" }
                        }, origin);
                        return;
                    }

                    if (req.Method == "OPTIONS")
                    {
                        SendEmptyResponse(stream, 204, "No Content", origin);
                        return;
                    }

                    string path = req.Path;

                    if (req.Method == "GET" && (path == "/" || path == "/health"))
                    {
                        SendJsonResponse(stream, 200, "OK", new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "agent", "PriceTagPrintAgent" },
                            { "version", AgentVersion },
                            { "port", ListenPort },
                            { "protocols", new string[] { "zpl", "tspl", "epl", "escpos", "raw" } }
                        }, origin);
                        return;
                    }

                    if (req.Method == "GET" && path == "/printers")
                    {
                        List<Dictionary<string, object>> printers = RawPrinterHelper.GetInstalledPrinters();
                        SendJsonResponse(stream, 200, "OK", new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "printers", printers }
                        }, origin);
                        return;
                    }

                    if (req.Method == "POST" && path == "/print-raw")
                    {
                        HandlePrintRaw(stream, req.BodyBytes, origin);
                        return;
                    }

                    if (req.Method == "POST" && path == "/shutdown")
                    {
                        SendJsonResponse(stream, 200, "OK", new Dictionary<string, object>
                        {
                            { "ok", true },
                            { "stopping", true }
                        }, origin);
                        StopSignal.Set();
                        return;
                    }

                    SendJsonResponse(stream, 404, "Not Found", new Dictionary<string, object>
                    {
                        { "ok", false },
                        { "error", "Endpoint not found" }
                    }, origin);
                }
            }
            catch (Exception ex)
            {
                WriteLog("HandleClient error: " + ex.Message);
            }
        }

        private static void HandlePrintRaw(NetworkStream stream, byte[] bodyBytes, string origin)
        {
            if (bodyBytes == null || bodyBytes.Length == 0)
            {
                SendJsonResponse(stream, 400, "Bad Request", new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "Empty request body" }
                }, origin);
                return;
            }

            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = int.MaxValue;

            Dictionary<string, object> payload;
            try
            {
                string json = Encoding.UTF8.GetString(bodyBytes);
                payload = serializer.Deserialize<Dictionary<string, object>>(json);
            }
            catch (Exception ex)
            {
                SendJsonResponse(stream, 400, "Bad Request", new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "Invalid JSON payload: " + ex.Message }
                }, origin);
                return;
            }

            string printerName = payload != null && payload.ContainsKey("printerName") && payload["printerName"] != null
                ? payload["printerName"].ToString().Trim()
                : "";
            string data = payload != null && payload.ContainsKey("data") && payload["data"] != null
                ? payload["data"].ToString()
                : "";
            string encoding = payload != null && payload.ContainsKey("encoding") && payload["encoding"] != null
                ? payload["encoding"].ToString().Trim().ToLowerInvariant()
                : "utf8";
            string jobName = payload != null && payload.ContainsKey("jobName") && payload["jobName"] != null
                ? payload["jobName"].ToString().Trim()
                : "PriceTag Pro Label";

            if (string.IsNullOrEmpty(printerName) || string.IsNullOrEmpty(data))
            {
                SendJsonResponse(stream, 400, "Bad Request", new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "printerName and data are required" }
                }, origin);
                return;
            }

            byte[] rawBytes;
            try
            {
                rawBytes = encoding == "base64"
                    ? Convert.FromBase64String(data)
                    : Encoding.UTF8.GetBytes(data);
            }
            catch (Exception ex)
            {
                SendJsonResponse(stream, 400, "Bad Request", new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", "Failed to decode print data: " + ex.Message }
                }, origin);
                return;
            }

            int lastError;
            int bytesWritten;
            bool ok = RawPrinterHelper.SendBytesToPrinter(printerName, rawBytes, jobName, out lastError, out bytesWritten);

            if (!ok)
            {
                WriteLog(string.Format("Print failed on '{0}' (Win32 {1})", printerName, lastError));
                SendJsonResponse(stream, 500, "Internal Server Error", new Dictionary<string, object>
                {
                    { "ok", false },
                    { "error", string.Format("Failed to send RAW print job to '{0}' (Win32 error {1}).", printerName, lastError) }
                }, origin);
                return;
            }

            SendJsonResponse(stream, 200, "OK", new Dictionary<string, object>
            {
                { "ok", true },
                { "printerName", printerName },
                { "bytesWritten", bytesWritten }
            }, origin);
        }

        private class HttpRequestData
        {
            public string Method;
            public string Path;
            public Dictionary<string, string> Headers;
            public byte[] BodyBytes;
        }

        private static HttpRequestData ReadHttpRequest(NetworkStream stream)
        {
            const int maxHeaderBytes = 64 * 1024;
            const int maxBodyBytes = 40 * 1024 * 1024;

            using (MemoryStream headerBuf = new MemoryStream())
            {
                byte[] chunk = new byte[4096];
                int headerEndIndex = -1;

                while (headerEndIndex < 0)
                {
                    int read = stream.Read(chunk, 0, chunk.Length);
                    if (read <= 0)
                    {
                        return null;
                    }
                    headerBuf.Write(chunk, 0, read);

                    byte[] current = headerBuf.GetBuffer();
                    int len = (int)headerBuf.Length;
                    headerEndIndex = FindHeaderTerminator(current, len);
                    if (headerEndIndex < 0 && len > maxHeaderBytes)
                    {
                        throw new InvalidOperationException("HTTP headers too large");
                    }
                }

                byte[] allInitial = headerBuf.ToArray();
                string headerText = Encoding.ASCII.GetString(allInitial, 0, headerEndIndex);
                string[] lines = headerText.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                if (lines.Length == 0) return null;

                string[] reqLineParts = lines[0].Split(' ');
                if (reqLineParts.Length < 2) return null;

                string method = reqLineParts[0].Trim().ToUpperInvariant();
                string rawTarget = reqLineParts[1].Trim();
                int qIndex = rawTarget.IndexOf('?');
                string path = qIndex >= 0 ? rawTarget.Substring(0, qIndex) : rawTarget;

                Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 1; i < lines.Length; i++)
                {
                    int colon = lines[i].IndexOf(':');
                    if (colon > 0)
                    {
                        string k = lines[i].Substring(0, colon).Trim().ToLowerInvariant();
                        string v = lines[i].Substring(colon + 1).Trim();
                        headers[k] = v;
                    }
                }

                // Support Expect: 100-continue
                string expectVal = GetHeader(headers, "expect");
                if (!string.IsNullOrEmpty(expectVal) && expectVal.IndexOf("100-continue", StringComparison.OrdinalIgnoreCase) >= 0)
                {
                    byte[] cont = Encoding.ASCII.GetBytes("HTTP/1.1 100 Continue\r\n\r\n");
                    stream.Write(cont, 0, cont.Length);
                    stream.Flush();
                }

                int contentLength = 0;
                string clHeader = GetHeader(headers, "content-length");
                if (!string.IsNullOrEmpty(clHeader))
                {
                    int.TryParse(clHeader, out contentLength);
                }

                if (contentLength < 0 || contentLength > maxBodyBytes)
                {
                    throw new InvalidOperationException("Request payload exceeds limit");
                }

                int bodyOffset = headerEndIndex + 4;
                int alreadyReadBody = Math.Max(0, allInitial.Length - bodyOffset);

                byte[] bodyBytes = new byte[contentLength];
                if (contentLength > 0)
                {
                    int toCopy = Math.Min(alreadyReadBody, contentLength);
                    if (toCopy > 0)
                    {
                        Buffer.BlockCopy(allInitial, bodyOffset, bodyBytes, 0, toCopy);
                    }

                    int remaining = contentLength - toCopy;
                    int pos = toCopy;
                    while (remaining > 0)
                    {
                        int n = stream.Read(bodyBytes, pos, remaining);
                        if (n <= 0)
                        {
                            throw new EndOfStreamException("Unexpected end of request body");
                        }
                        pos += n;
                        remaining -= n;
                    }
                }

                HttpRequestData req = new HttpRequestData();
                req.Method = method;
                req.Path = path;
                req.Headers = headers;
                req.BodyBytes = bodyBytes;
                return req;
            }
        }

        private static int FindHeaderTerminator(byte[] buffer, int length)
        {
            for (int i = 0; i <= length - 4; i++)
            {
                if (buffer[i] == 13 && buffer[i + 1] == 10 && buffer[i + 2] == 13 && buffer[i + 3] == 10)
                {
                    return i;
                }
            }
            return -1;
        }

        private static string GetHeader(Dictionary<string, string> headers, string key)
        {
            string val;
            if (headers != null && headers.TryGetValue(key.ToLowerInvariant(), out val))
            {
                return val;
            }
            return "";
        }

        private static bool IsOriginAllowed(string origin)
        {
            if (string.IsNullOrEmpty(origin) || !File.Exists(AllowedOriginsPath))
            {
                return true;
            }

            try
            {
                string[] lines = File.ReadAllLines(AllowedOriginsPath, Encoding.UTF8);
                List<string> rules = new List<string>();
                for (int i = 0; i < lines.Length; i++)
                {
                    string line = lines[i].Trim();
                    if (!string.IsNullOrEmpty(line) && !line.StartsWith("#"))
                    {
                        rules.Add(line);
                    }
                }
                if (rules.Count == 0) return true;

                foreach (string rule in rules)
                {
                    if (rule == "*") return true;
                    if (string.Equals(rule, origin, StringComparison.OrdinalIgnoreCase)) return true;
                    if (rule.Contains("*"))
                    {
                        string pattern = "^" + Regex.Escape(rule).Replace("\\*", ".*") + "$";
                        if (Regex.IsMatch(origin, pattern, RegexOptions.IgnoreCase)) return true;
                    }
                }
                return false;
            }
            catch
            {
                return true;
            }
        }

        private static void SendEmptyResponse(NetworkStream stream, int statusCode, string reason, string origin)
        {
            StringBuilder sb = new StringBuilder();
            sb.AppendFormat("HTTP/1.1 {0} {1}\r\n", statusCode, reason);
            AppendCorsHeaders(sb, origin);
            sb.Append("Content-Length: 0\r\n");
            sb.Append("Connection: close\r\n\r\n");
            byte[] bytes = Encoding.ASCII.GetBytes(sb.ToString());
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush();
        }

        private static void SendJsonResponse(NetworkStream stream, int statusCode, string reason, object payload, string origin)
        {
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = int.MaxValue;
            string json = serializer.Serialize(payload);
            byte[] body = Encoding.UTF8.GetBytes(json);

            StringBuilder sb = new StringBuilder();
            sb.AppendFormat("HTTP/1.1 {0} {1}\r\n", statusCode, reason);
            sb.Append("Content-Type: application/json; charset=utf-8\r\n");
            AppendCorsHeaders(sb, origin);
            sb.AppendFormat("Content-Length: {0}\r\n", body.Length);
            sb.Append("Connection: close\r\n\r\n");

            byte[] headerBytes = Encoding.ASCII.GetBytes(sb.ToString());
            stream.Write(headerBytes, 0, headerBytes.Length);
            stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static void AppendCorsHeaders(StringBuilder sb, string origin)
        {
            string allowOrigin = string.IsNullOrEmpty(origin) ? "*" : origin;
            sb.AppendFormat("Access-Control-Allow-Origin: {0}\r\n", allowOrigin);
            sb.Append("Vary: Origin\r\n");
            sb.Append("Access-Control-Allow-Private-Network: true\r\n");
            sb.Append("Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n");
            sb.Append("Access-Control-Allow-Headers: Content-Type, X-Requested-With, Authorization\r\n");
            sb.Append("Access-Control-Max-Age: 86400\r\n");
            sb.Append("Cache-Control: no-store\r\n");
        }

        public static string DetectProtocol(string name, string driverName)
        {
            string combined = (name ?? "") + " " + (driverName ?? "");
            if (ZplPattern.IsMatch(combined)) return "zpl";
            if (TsplPattern.IsMatch(combined)) return "tspl";
            return "standard";
        }

        private static void ShowRtlMessage(string text, string caption, MessageBoxIcon icon)
        {
            MessageBox.Show(
                text,
                caption,
                MessageBoxButtons.OK,
                icon,
                MessageBoxDefaultButton.Button1,
                MessageBoxOptions.RtlReading | MessageBoxOptions.RightAlign
            );
        }

        private static void WriteLog(string message)
        {
            try
            {
                lock (LogLock)
                {
                    Directory.CreateDirectory(InstallDir);
                    FileInfo fi = new FileInfo(LogFilePath);
                    if (fi.Exists && fi.Length > 256 * 1024)
                    {
                        File.Delete(LogFilePath);
                    }
                    File.AppendAllText(
                        LogFilePath,
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " | " + message + Environment.NewLine,
                        Encoding.UTF8
                    );
                }
            }
            catch
            {
            }
        }
    }

    internal static class RawPrinterHelper
    {
        private const int PRINTER_ENUM_LOCAL = 0x00000002;
        private const int PRINTER_ENUM_CONNECTIONS = 0x00000004;

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private class DOCINFOW
        {
            [MarshalAs(UnmanagedType.LPWStr)]
            public string pDocName;
            [MarshalAs(UnmanagedType.LPWStr)]
            public string pOutputFile;
            [MarshalAs(UnmanagedType.LPWStr)]
            public string pDataType;
        }

        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct PRINTER_INFO_2
        {
            public IntPtr pServerName;
            public IntPtr pPrinterName;
            public IntPtr pShareName;
            public IntPtr pPortName;
            public IntPtr pDriverName;
            public IntPtr pComment;
            public IntPtr pLocation;
            public IntPtr pDevMode;
            public IntPtr pSepFile;
            public IntPtr pPrintProcessor;
            public IntPtr pDatatype;
            public IntPtr pParameters;
            public IntPtr pSecurityDescriptor;
            public uint Attributes;
            public uint Priority;
            public uint DefaultPriority;
            public uint StartTime;
            public uint UntilTime;
            public uint Status;
            public uint cJobs;
            public uint AveragePPM;
        }

        [DllImport("winspool.Drv", EntryPoint = "EnumPrintersW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool EnumPrinters(
            uint Flags,
            string Name,
            uint Level,
            IntPtr pPrinterEnum,
            uint cbBuf,
            out uint pcbNeeded,
            out uint pcReturned
        );

        [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

        [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true, ExactSpelling = true)]
        private static extern bool ClosePrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode, ExactSpelling = true)]
        private static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In, MarshalAs(UnmanagedType.LPStruct)] DOCINFOW di);

        [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true, ExactSpelling = true)]
        private static extern bool EndDocPrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true, ExactSpelling = true)]
        private static extern bool StartPagePrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true, ExactSpelling = true)]
        private static extern bool EndPagePrinter(IntPtr hPrinter);

        [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true, ExactSpelling = true)]
        private static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);

        public static List<Dictionary<string, object>> GetInstalledPrinters()
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            uint flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
            uint cbNeeded = 0;
            uint cReturned = 0;

            EnumPrinters(flags, null, 2, IntPtr.Zero, 0, out cbNeeded, out cReturned);
            if (cbNeeded == 0)
            {
                return list;
            }

            IntPtr pAddr = Marshal.AllocHGlobal((int)cbNeeded);
            try
            {
                if (!EnumPrinters(flags, null, 2, pAddr, cbNeeded, out cbNeeded, out cReturned))
                {
                    return list;
                }

                int structSize = Marshal.SizeOf(typeof(PRINTER_INFO_2));
                long offset = pAddr.ToInt64();

                for (uint i = 0; i < cReturned; i++)
                {
                    IntPtr itemPtr = new IntPtr(offset);
                    PRINTER_INFO_2 info = (PRINTER_INFO_2)Marshal.PtrToStructure(itemPtr, typeof(PRINTER_INFO_2));
                    offset += structSize;

                    string name = info.pPrinterName != IntPtr.Zero ? (Marshal.PtrToStringUni(info.pPrinterName) ?? "") : "";
                    if (string.IsNullOrEmpty(name)) continue;

                    string driverName = info.pDriverName != IntPtr.Zero ? (Marshal.PtrToStringUni(info.pDriverName) ?? "") : "";
                    string portName = info.pPortName != IntPtr.Zero ? (Marshal.PtrToStringUni(info.pPortName) ?? "") : "";
                    string statusText = FormatPrinterStatus(info.Status);
                    string protocol = Program.DetectProtocol(name, driverName);
                    bool isZpl = protocol == "zpl";
                    bool isLabel = protocol == "zpl" || protocol == "tspl";

                    Dictionary<string, object> entry = new Dictionary<string, object>();
                    entry["name"] = name;
                    entry["driverName"] = driverName;
                    entry["portName"] = portName;
                    entry["status"] = statusText;
                    entry["protocol"] = protocol;
                    entry["isZpl"] = isZpl;
                    entry["isLabel"] = isLabel;
                    list.Add(entry);
                }
            }
            finally
            {
                Marshal.FreeHGlobal(pAddr);
            }

            return list;
        }

        private static string FormatPrinterStatus(uint status)
        {
            if (status == 0) return "Normal";
            if ((status & 0x00000002) != 0) return "Error";
            if ((status & 0x00000080) != 0) return "PaperOut";
            if ((status & 0x00001000) != 0) return "Offline";
            if ((status & 0x00000001) != 0) return "Paused";
            if ((status & 0x00000400) != 0) return "Busy";
            if ((status & 0x00004000) != 0) return "NotAvailable";
            return "Ready";
        }

        public static bool SendBytesToPrinter(string szPrinterName, byte[] bytes, string docName, out int lastError, out int bytesWritten)
        {
            lastError = 0;
            bytesWritten = 0;
            IntPtr hPrinter = IntPtr.Zero;
            IntPtr pUnmanagedBytes = IntPtr.Zero;
            DOCINFOW di = new DOCINFOW();
            di.pDocName = string.IsNullOrEmpty(docName) ? "PriceTagPro RAW Label" : docName;
            di.pDataType = "RAW";

            try
            {
                if (!OpenPrinter(szPrinterName, out hPrinter, IntPtr.Zero))
                {
                    lastError = Marshal.GetLastWin32Error();
                    return false;
                }
                if (!StartDocPrinter(hPrinter, 1, di))
                {
                    lastError = Marshal.GetLastWin32Error();
                    return false;
                }
                if (!StartPagePrinter(hPrinter))
                {
                    lastError = Marshal.GetLastWin32Error();
                    EndDocPrinter(hPrinter);
                    return false;
                }

                pUnmanagedBytes = Marshal.AllocCoTaskMem(bytes.Length);
                Marshal.Copy(bytes, 0, pUnmanagedBytes, bytes.Length);

                bool success = WritePrinter(hPrinter, pUnmanagedBytes, bytes.Length, out bytesWritten);
                if (!success)
                {
                    lastError = Marshal.GetLastWin32Error();
                }

                EndPagePrinter(hPrinter);
                EndDocPrinter(hPrinter);
                return success;
            }
            finally
            {
                if (pUnmanagedBytes != IntPtr.Zero)
                {
                    Marshal.FreeCoTaskMem(pUnmanagedBytes);
                }
                if (hPrinter != IntPtr.Zero)
                {
                    ClosePrinter(hPrinter);
                }
            }
        }
    }
}
