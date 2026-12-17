// Shared by Buddy.exe and DesktopBuddySetup.exe. C# 5 / .NET Framework 4.5 (built-in csc.exe).
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

static class Common
{
    public const string OllamaUrl = "http://127.0.0.1:11434";

    public static void UseUtf8Console()
    {
        try { Console.OutputEncoding = Encoding.UTF8; Console.InputEncoding = Encoding.UTF8; } catch (IOException) { }
    }

    // Set by the windowed Buddy.exe to show errors in a message box instead of the console.
    public static Action<string> OnFail;

    public static void Fail(string message)
    {
        if (OnFail != null) { OnFail(message); Environment.Exit(1); }
        Console.WriteLine();
        Console.WriteLine("NAPAKA: " + message);
        Console.WriteLine("Pritisni Enter za izhod.");
        Console.ReadLine();
        Environment.Exit(1);
    }

    // Minimal .env reader: KEY=value, optional single or double quotes, # comments.
    public static Dictionary<string, string> ReadEnv(string file)
    {
        var values = new Dictionary<string, string>();
        if (!File.Exists(file)) return values;
        foreach (var raw in File.ReadAllLines(file, Encoding.UTF8))
        {
            var line = raw.Trim();
            if (line.Length == 0 || line[0] == '#') continue;
            int i = line.IndexOf('=');
            if (i < 1) continue;
            var value = line.Substring(i + 1).Trim();
            if (value.Length >= 2 && (value[0] == '\'' || value[0] == '"') && value[value.Length - 1] == value[0]) value = value.Substring(1, value.Length - 2);
            values[line.Substring(0, i).Trim()] = value;
        }
        return values;
    }

    // HTTP status of a local GET, or 0 when nothing answers.
    public static int HttpStatus(string url, string bearer)
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(url);
            request.Timeout = 2000;
            request.AllowAutoRedirect = false;
            request.Proxy = null;
            if (bearer != null) request.Headers["Authorization"] = "Bearer " + bearer;
            using (var response = (HttpWebResponse)request.GetResponse()) return (int)response.StatusCode;
        }
        catch (WebException error)
        {
            var response = error.Response as HttpWebResponse;
            return response != null ? (int)response.StatusCode : 0;
        }
    }

    public static string FindOnPath(string exe)
    {
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';'))
        {
            try
            {
                var candidate = Path.Combine(dir.Trim().Trim('"'), exe);
                if (dir.Trim().Length > 0 && File.Exists(candidate)) return candidate;
            }
            catch (ArgumentException) { }
        }
        return null;
    }

    public static string FindOllama()
    {
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        foreach (var candidate in new[] { Path.Combine(local, @"Programs\Ollama\ollama.exe"), Path.Combine(local, @"Ollama\ollama.exe") })
            if (File.Exists(candidate)) return candidate;
        return FindOnPath("ollama.exe");
    }

    // Bundled portable Node first, otherwise a Node 24 from PATH.
    public static string FindNode(string root)
    {
        var bundled = Path.Combine(root, @"node\node.exe");
        if (File.Exists(bundled)) return bundled;
        var fromPath = FindOnPath("node.exe");
        if (fromPath == null) return null;
        var version = Capture(fromPath, "--version");
        return version != null && version.Trim().StartsWith("v24.") ? fromPath : null;
    }

    public static string Capture(string exe, string args)
    {
        try
        {
            var info = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true };
            using (var process = Process.Start(info))
            {
                var output = process.StandardOutput.ReadToEnd();
                process.WaitForExit(10000);
                return output;
            }
        }
        catch (Exception) { return null; }
    }

    // Runs in this console window and waits; returns the exit code.
    public static int Run(string exe, string args, string workingDirectory)
    {
        var info = new ProcessStartInfo(exe, args) { UseShellExecute = false };
        if (workingDirectory != null) info.WorkingDirectory = workingDirectory;
        using (var process = Process.Start(info))
        {
            process.WaitForExit();
            return process.ExitCode;
        }
    }

    // Starts the local model server without cloud features when it is not already running.
    public static bool EnsureOllama(bool vulkan)
    {
        if (HttpStatus(OllamaUrl + "/api/version", null) == 200) return true;
        var exe = FindOllama();
        if (exe == null) return false;
        // Its own folder as working directory, so the long-running server never locks a H.E.L.P.Y folder.
        var info = new ProcessStartInfo(exe, "serve") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetDirectoryName(Path.GetFullPath(exe)) };
        info.EnvironmentVariables["OLLAMA_NO_CLOUD"] = "1";
        info.EnvironmentVariables["OLLAMA_FLASH_ATTENTION"] = "1";
        info.EnvironmentVariables["OLLAMA_KV_CACHE_TYPE"] = "q8_0";
        // Vulkan (AMD, Intel Arc/Iris) only where setup-local chose it for this computer's GPU.
        info.EnvironmentVariables["OLLAMA_VULKAN"] = vulkan ? "1" : "0";
        info.EnvironmentVariables["OLLAMA_IGPU_ENABLE"] = vulkan ? "1" : "0";
        Process.Start(info);
        for (int i = 0; i < 30; i++)
        {
            Thread.Sleep(1000);
            if (HttpStatus(OllamaUrl + "/api/version", null) == 200) return true;
        }
        return false;
    }

    public static string Quote(string value)
    {
        return "\"" + value + "\"";
    }

    // Per-install name for the single-instance mutex, the quit event and the uninstall key,
    // so a second copy (e.g. a test install) never closes or replaces another one.
    public static string InstanceId(string root)
    {
        var normal = Path.GetFullPath(root).TrimEnd('\\').ToLowerInvariant();
        using (var sha = System.Security.Cryptography.SHA256.Create())
            return BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(normal))).Replace("-", "").Substring(0, 12);
    }

    public static bool IsNode24Name(string name)
    {
        return Regex.IsMatch(name, @"^node-v24\.\d+\.\d+-win-x64\.zip$");
    }
}
