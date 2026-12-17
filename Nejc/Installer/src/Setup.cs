// DesktopBuddySetup.exe: install, repair, modify or uninstall H.E.L.P.Y.
// Install/repair unpacks the embedded files, installs Node.js 24 and Ollama when missing,
// downloads the local model (setup-local.js), creates shortcuts and an Apps & features entry.
// Options: --target <dir> --install|--repair|--modify|--uninstall --online|--offline
//          --no-shortcuts --remove-model --force-node --yes (no dialog, no pauses)
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

class Choice
{
    public string Mode;          // install, repair, modify, update, uninstall
    public bool Online;
    public bool Shortcuts = true;
    public bool RemoveModel;
    public Release Latest;       // newest GitHub version, or null when it could not be checked
    public string LatestError;
    public string InstalledVersion;
}

class Release
{
    public string Sha, Date, Message;
}

// Updates come from the Nejc folder of the project's GitHub repository.
static class GitHub
{
    public const string Owner = "DukatKefir", Repo = "RPS-C-LazarVozeljLaporsek", Branch = "Nejc", Folder = "Nejc";

    static WebClient Client()
    {
        var web = new WebClient { Encoding = Encoding.UTF8 };
        web.Headers[HttpRequestHeader.UserAgent] = "HELPY-DesktopBuddy-Setup";
        // Optional, for when the repository is private: a token of someone who has access.
        var token = Environment.GetEnvironmentVariable("GITHUB_TOKEN") ?? Environment.GetEnvironmentVariable("GH_TOKEN");
        if (!string.IsNullOrEmpty(token)) web.Headers[HttpRequestHeader.Authorization] = "Bearer " + token;
        return web;
    }

    static string Explain(WebException error)
    {
        var response = error.Response as HttpWebResponse;
        if (response != null && (response.StatusCode == HttpStatusCode.NotFound || response.StatusCode == HttpStatusCode.Unauthorized || response.StatusCode == HttpStatusCode.Forbidden))
            return "Ni dostopa do repozitorija " + Owner + "/" + Repo + " (je zaseben ali omejen). Za dostop nastavi GITHUB_TOKEN osebe, ki ima pravice.";
        return "GitHub ni dosegljiv. Preveri internetno povezavo.";
    }

    // The newest commit that changed the Nejc folder on the Nejc branch.
    public static Release Latest(out string error)
    {
        error = null;
        try
        {
            using (var web = Client())
            {
                var json = web.DownloadString("https://api.github.com/repos/" + Owner + "/" + Repo + "/commits?sha=" + Branch + "&path=" + Folder + "&per_page=1");
                var list = new System.Web.Script.Serialization.JavaScriptSerializer().Deserialize<object[]>(json);
                var item = (System.Collections.Generic.Dictionary<string, object>)list[0];
                var commit = (System.Collections.Generic.Dictionary<string, object>)item["commit"];
                var author = (System.Collections.Generic.Dictionary<string, object>)commit["author"];
                var sha = Convert.ToString(item["sha"]);
                if (!Regex.IsMatch(sha, "^[0-9a-f]{40}$")) { error = "GitHub je vrnil neveljaven odgovor."; return null; }
                return new Release { Sha = sha, Date = Convert.ToString(author["date"]).Replace("T", " ").TrimEnd('Z'), Message = Convert.ToString(commit["message"]).Split('\n')[0] };
            }
        }
        catch (WebException web) { error = Explain(web); return null; }
        catch (Exception) { error = "GitHub je vrnil neveljaven odgovor."; return null; }
    }

    // Replaces Backend, Assets, Start and the installer copy with that commit's files; keeps .env, data and workspace.
    public static void Apply(string target, Release release)
    {
        var zipFile = Path.Combine(Path.GetTempPath(), "helpy-update-" + release.Sha.Substring(0, 8) + ".zip");
        try
        {
            using (var web = Client()) web.DownloadFile("https://api.github.com/repos/" + Owner + "/" + Repo + "/zipball/" + release.Sha, zipFile);
        }
        catch (WebException error) { Common.Fail(Explain(error)); }
        var root = target.TrimEnd('\\') + "\\";
        int count = 0;
        using (var zip = ZipFile.OpenRead(zipFile))
        {
            foreach (var entry in zip.Entries)
            {
                // Entries look like "<repo>-<sha>/Nejc/Backend/src/files.js".
                var parts = entry.FullName.Split(new[] { '/' }, 3);
                if (parts.Length < 3 || parts[1] != Folder || parts[2].Length == 0 || parts[2].EndsWith("/")) continue;
                var relative = parts[2].Replace('/', '\\');
                var lower = relative.ToLowerInvariant();
                string destination;
                if (lower == @"installer\desktopbuddysetup.exe") destination = Path.Combine(target, "DesktopBuddySetup.exe");
                else if (lower.StartsWith(@"backend\") || lower.StartsWith(@"assets\") || lower.StartsWith(@"start\")) destination = Path.Combine(target, relative);
                else continue;
                if (lower == @"backend\.env" || lower.StartsWith(@"backend\data\") || lower.StartsWith(@"backend\workspace\")) continue;
                destination = Path.GetFullPath(destination);
                if (!destination.StartsWith(root, StringComparison.OrdinalIgnoreCase)) Common.Fail("Neveljavna pot v posodobitvi: " + entry.FullName);
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                try { entry.ExtractToFile(destination, true); count++; }
                catch (IOException) { Common.Fail("Datoteke " + destination + " ni mogoče zamenjati. Zapri H.E.L.P.Y in poskusi znova."); }
            }
        }
        File.Delete(zipFile);
        if (count == 0) Common.Fail("V posodobitvi ni datotek za mapo " + Folder + ".");
        File.WriteAllText(Path.Combine(target, "version.txt"), release.Sha, new UTF8Encoding(false));
        Console.WriteLine("Posodobljenih datotek: " + count + ".");
    }
}

static class Setup
{
    const string Product = "H.E.L.P.Y (Desktop Buddy)";

    [System.Runtime.InteropServices.DllImport("kernel32.dll")]
    static extern bool AttachConsole(int processId);

    // True while the wizard shows the install; child-process progress lines then go to its status line.
    static bool gui;

    [STAThread]
    static int Main(string[] args)
    {
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;

        // Not under AppData: Buddy locks AppData, so its workspace could not live there.
        var target = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "DesktopBuddy");
        bool forceNode = false, ask = true;
        string mode = null, online = null;
        bool? shortcuts = null;
        bool removeModel = false;
        for (int i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            if (arg == "--target" && i + 1 < args.Length) target = args[++i];
            else if (arg == "--install" || arg == "--repair" || arg == "--modify" || arg == "--update" || arg == "--uninstall") mode = arg.Substring(2);
            else if (arg == "--online") online = "1";
            else if (arg == "--offline") online = "0";
            else if (arg == "--no-shortcuts") shortcuts = false;
            else if (arg == "--remove-model") removeModel = true;
            else if (arg == "--force-node") forceNode = true;
            else if (arg == "--yes") ask = false;
        }
        // Headless mode (--yes) prints to the console it was started from; the wizard needs none.
        if (!ask) { AttachConsole(-1); Common.UseUtf8Console(); }
        else
        {
            Application.EnableVisualStyles();
            Common.OnFail = message => MessageBox.Show(message, "H.E.L.P.Y", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
        foreach (var arg in args)
            if (arg.StartsWith("--") && !new[] { "--target", "--install", "--repair", "--modify", "--update", "--uninstall", "--online", "--offline", "--no-shortcuts", "--remove-model", "--force-node", "--yes" }.Contains(arg))
                Common.Fail("Neznana možnost: " + arg);
        // The copy inside an install (double-clicked there) manages that install by default.
        var ownFolder = Path.GetDirectoryName(Path.GetFullPath(Assembly.GetExecutingAssembly().Location));
        if (!args.Contains("--target") && File.Exists(Path.Combine(ownFolder, @"Backend\.env"))) target = ownFolder;
        target = Path.GetFullPath(target);
        RelaunchOutsideTarget(target, args);

        var envFile = Path.Combine(target, @"Backend\.env");
        bool installed = File.Exists(envFile);
        var current = Common.ReadEnv(envFile);
        string value;
        var choice = new Choice
        {
            Mode = mode ?? (installed ? "repair" : "install"),
            Online = online != null ? online == "1" : current.TryGetValue("BUDDY_ONLINE", out value) && value == "1",
            Shortcuts = shortcuts ?? (!installed || File.Exists(DesktopLink())),
            RemoveModel = removeModel
        };
        if (!installed && choice.Mode != "install")
        {
            if (ask) { MessageBox.Show("H.E.L.P.Y v " + target + " ni nameščen. Najprej ga namesti.", "H.E.L.P.Y", MessageBoxButtons.OK, MessageBoxIcon.Information); return 1; }
            Common.Fail("H.E.L.P.Y v " + target + " ni nameščen. Najprej ga namesti.");
        }
        if (installed)
        {
            var versionFile = Path.Combine(target, "version.txt");
            choice.InstalledVersion = File.Exists(versionFile) ? File.ReadAllText(versionFile).Trim() : "";
            // Only an installed copy asks GitHub, and only now that the user opened the installer.
            if (ask || choice.Mode == "update") choice.Latest = GitHub.Latest(out choice.LatestError);
        }
        if (ask)
        {
            gui = true;
            // Inside the wizard a failure ends the install thread and is shown on the last page.
            Common.OnFail = message => { throw new Exception(message); };
            return Wizard.Run(choice, installed, target, () => Execute(target, choice, forceNode));
        }
        Execute(target, choice, forceNode);
        return 0;
    }

    static void Execute(string target, Choice choice, bool forceNode)
    {
        Console.WriteLine(Product + " - " + target);
        if (choice.Mode != "install") StopBuddy(target);
        if (choice.Mode == "uninstall") Uninstall(target, choice);
        else if (choice.Mode == "modify") Modify(target, choice);
        else if (choice.Mode == "update")
        {
            if (choice.Latest == null) Common.Fail(choice.LatestError ?? "Posodobitve ni bilo mogoče preveriti.");
            if (string.Equals(choice.Latest.Sha, choice.InstalledVersion, StringComparison.OrdinalIgnoreCase)) Console.WriteLine("Imaš že najnovejšo različico (" + choice.Latest.Sha.Substring(0, 7) + ").");
            else
            {
                Console.WriteLine("Posodabljam na " + choice.Latest.Sha.Substring(0, 7) + " (" + choice.Latest.Date + "): " + choice.Latest.Message);
                GitHub.Apply(target, choice.Latest);
                TuneOllama(target);
                var env = Path.Combine(target, @"Backend\.env");
                string keep;
                // 2m was the old default; 30m keeps the model ready between messages.
                if (Common.ReadEnv(env).TryGetValue("BUDDY_OLLAMA_KEEP_ALIVE", out keep) && keep == "2m") SetEnvValue(env, "BUDDY_OLLAMA_KEEP_ALIVE", "30m");
                Register(target);
                Console.WriteLine("Končano. Nastavitve in datoteke v workspace so ostale. H.E.L.P.Y zaženi znova.");
            }
        }
        else Install(target, choice, forceNode);

    }

    static void Install(string target, Choice choice, bool forceNode)
    {
        Console.WriteLine(choice.Mode == "repair" ? "Popravljam namestitev ..." : "Nameščam ...");
        Console.WriteLine("[1/5] Razširjam datoteke ...");
        Extract(target);
        CopySelf(target);

        Console.WriteLine("[2/5] Preverjam Node.js 24 ...");
        var node = forceNode ? null : Common.FindNode(target);
        if (node == null) node = DownloadNode(target);
        Console.WriteLine("      " + node);

        Console.WriteLine("[3/5] Preverjam Ollama ...");
        if (Common.FindOllama() == null) InstallOllama();
        // setup-local starts Ollama itself, with the GPU settings it picks for this computer.

        Console.WriteLine("[4/5] Pripravljam model in nastavitve (prvi prenos modela traja nekaj minut) ...");
        if (RunLogged(node, "--env-file-if-exists=.env scripts/setup-local.js", Path.Combine(target, "Backend"), "BUDDY_ONLINE", choice.Online ? "1" : "0") != 0)
            Common.Fail("Priprava modela ni uspela. Preveri internet in ponovno zaženi namestitev.");

        TuneOllama(target);
        Console.WriteLine("[5/5] Bližnjice in vnos v Aplikacije ...");
        SetShortcuts(target, choice.Shortcuts);
        Register(target);
        Console.WriteLine();
        Console.WriteLine("Končano. Spletni dostop: " + (choice.Online ? "vklopljen" : "izklopljen") + ". H.E.L.P.Y zaženeš z bližnjico ali z " + Path.Combine(target, @"Start\Buddy.exe"));
    }

    static void Modify(string target, Choice choice)
    {
        Console.WriteLine("Spreminjam namestitev ...");
        SetEnvValue(Path.Combine(target, @"Backend\.env"), "BUDDY_ONLINE", choice.Online ? "1" : "0");
        SetShortcuts(target, choice.Shortcuts);
        Register(target);
        Console.WriteLine("Končano. Spletni dostop: " + (choice.Online ? "vklopljen" : "izklopljen") + ", bližnjice: " + (choice.Shortcuts ? "da" : "ne") + ". Sprememba velja ob naslednjem zagonu H.E.L.P.Y.");
    }

    static void Uninstall(string target, Choice choice)
    {
        Console.WriteLine("Odstranjujem H.E.L.P.Y ...");
        SetShortcuts(target, false);
        Registry.CurrentUser.DeleteSubKeyTree(UninstallKey(target), false);
        if (choice.RemoveModel)
        {
            var ollama = Common.FindOllama();
            string model;
            if (!Common.ReadEnv(Path.Combine(target, @"Backend\.env")).TryGetValue("BUDDY_OLLAMA_MODEL", out model)) model = "qwen3:8b";
            if (ollama != null && Regex.IsMatch(model, @"^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$"))
            {
                Console.WriteLine("Odstranjujem model " + model + " ...");
                RunLogged(ollama, "rm " + model, null, null, null);
            }
        }
        // User files in workspace stay; everything else of Buddy is removed. Ollama itself stays.
        var workspace = Path.Combine(target, @"Backend\workspace");
        bool keepWorkspace = Directory.Exists(workspace) && Directory.EnumerateFileSystemEntries(workspace).Any();
        foreach (var entry in Directory.EnumerateFileSystemEntries(target).ToList())
        {
            if (keepWorkspace && string.Equals(Path.GetFileName(entry), "Backend", StringComparison.OrdinalIgnoreCase))
            {
                foreach (var inner in Directory.EnumerateFileSystemEntries(entry).ToList())
                    if (!string.Equals(Path.GetFileName(inner), "workspace", StringComparison.OrdinalIgnoreCase)) Delete(inner);
                continue;
            }
            Delete(entry);
        }
        if (!keepWorkspace)
        {
            try { Directory.Delete(target, false); }
            catch (IOException) { Console.WriteLine("Mapa " + target + " ni prazna; preostanek izbriši ročno, ko zapreš programe, ki jo uporabljajo."); }
        }
        Console.WriteLine();
        Console.WriteLine(keepWorkspace
            ? "Odstranjeno. Tvoje datoteke so ostale v " + workspace + "."
            : "Odstranjeno.");
        Console.WriteLine("Ollama ostane nameščena" + (choice.RemoveModel ? "" : ", prav tako model") + "; odstraniš ju v Nastavitve > Aplikacije.");
    }

    static void Delete(string entry)
    {
        try
        {
            if (Directory.Exists(entry)) Directory.Delete(entry, true);
            else File.Delete(entry);
        }
        catch (Exception error) { Console.WriteLine("      Ni bilo mogoče izbrisati " + entry + ": " + error.Message); }
    }

    // Closes a running H.E.L.P.Y of this install (it then stops its backend), then any leftovers.
    static void StopBuddy(string target)
    {
        var id = Common.InstanceId(target);
        EventWaitHandle quit;
        if (EventWaitHandle.TryOpenExisting("HELPY-Quit-" + id, out quit))
        {
            Console.WriteLine("Zapiram H.E.L.P.Y ...");
            quit.Set();
            quit.Dispose();
            for (int i = 0; i < 20 && OwnProcesses(target, "Buddy").Any(); i++) Thread.Sleep(250);
        }
        foreach (var process in OwnProcesses(target, "Buddy").Concat(OwnProcesses(target, "node")))
        {
            try { process.Kill(); process.WaitForExit(5000); } catch (Exception) { }
        }
    }

    static Process[] OwnProcesses(string target, string name)
    {
        var root = target.TrimEnd('\\') + "\\";
        return Process.GetProcessesByName(name).Where(process =>
        {
            try { return process.MainModule.FileName.StartsWith(root, StringComparison.OrdinalIgnoreCase); }
            catch (Exception) { return false; }
        }).ToArray();
    }

    // Keeps the user's .env (token, folders), data and workspace on reinstall.
    static void Extract(string target)
    {
        var root = target.TrimEnd('\\') + "\\";
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
        using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
        {
            foreach (var entry in zip.Entries)
            {
                var name = entry.FullName.Replace('/', '\\');
                var lower = name.ToLowerInvariant();
                if (lower == @"backend\.env" || lower.StartsWith(@"backend\data\") || lower.StartsWith(@"backend\workspace\")) continue;
                var destination = Path.GetFullPath(Path.Combine(target, name));
                if (!destination.StartsWith(root, StringComparison.OrdinalIgnoreCase)) Common.Fail("Neveljavna pot v paketu: " + entry.FullName);
                if (name.EndsWith("\\")) { Directory.CreateDirectory(destination); continue; }
                Directory.CreateDirectory(Path.GetDirectoryName(destination));
                try { entry.ExtractToFile(destination, true); }
                catch (IOException) { Common.Fail("Datoteke " + destination + " ni mogoče zamenjati. Zapri H.E.L.P.Y in ponovno zaženi namestitev."); }
            }
        }
    }

    // A copy next to the install, used by Apps & features for Modify and Uninstall.
    static void CopySelf(string target)
    {
        var self = Assembly.GetExecutingAssembly().Location;
        var copy = Path.Combine(target, "DesktopBuddySetup.exe");
        if (!string.Equals(Path.GetFullPath(self), copy, StringComparison.OrdinalIgnoreCase)) File.Copy(self, copy, true);
    }

    // Windows cannot delete a running EXE, so uninstall from inside the folder runs from a temp copy.
    static void RelaunchOutsideTarget(string target, string[] args)
    {
        var self = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
        if (!self.StartsWith(target.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase)) return;
        var temp = Path.Combine(Path.GetTempPath(), "HELPY-Setup-" + Guid.NewGuid().ToString("N").Substring(0, 8) + ".exe");
        File.Copy(self, temp, true);
        var rest = string.Join(" ", args.Select(arg => arg.Contains(" ") ? Common.Quote(arg) : arg));
        if (!args.Contains("--target")) rest += " --target " + Common.Quote(target);
        Process.Start(new ProcessStartInfo(temp, rest) { UseShellExecute = true });
        Environment.Exit(0);
    }

    static string UninstallKey(string target)
    {
        return @"Software\Microsoft\Windows\CurrentVersion\Uninstall\HELPY-DesktopBuddy-" + Common.InstanceId(target);
    }

    static void Register(string target)
    {
        var setup = Common.Quote(Path.Combine(target, "DesktopBuddySetup.exe"));
        var where = " --target " + Common.Quote(target);
        using (var key = Registry.CurrentUser.CreateSubKey(UninstallKey(target)))
        {
            key.SetValue("DisplayName", Product);
            var versionFile = Path.Combine(target, "version.txt");
            var version = File.Exists(versionFile) ? File.ReadAllText(versionFile).Trim() : "";
            key.SetValue("DisplayVersion", version.Length >= 7 ? "0.1.0-" + version.Substring(0, 7) : "0.1.0");
            key.SetValue("Publisher", "RPS projekt");
            key.SetValue("InstallLocation", target);
            key.SetValue("DisplayIcon", Path.Combine(target, @"Start\Buddy.exe"));
            key.SetValue("UninstallString", setup + " --uninstall" + where);
            key.SetValue("ModifyPath", setup + " --modify" + where);
            key.SetValue("NoRepair", 1, RegistryValueKind.DWord);
        }
    }

    static string DesktopLink()
    {
        return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "H.E.L.P.Y.lnk");
    }

    static void SetShortcuts(string target, bool wanted)
    {
        var exe = Path.Combine(target, @"Start\Buddy.exe");
        foreach (var link in new[] { DesktopLink(), Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "H.E.L.P.Y.lnk") })
        {
            if (!wanted) { if (File.Exists(link)) File.Delete(link); continue; }
            var shellType = Type.GetTypeFromProgID("WScript.Shell");
            var shell = Activator.CreateInstance(shellType);
            var item = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { link });
            var itemType = item.GetType();
            itemType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, item, new object[] { exe });
            itemType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, item, new object[] { Path.GetDirectoryName(exe) });
            itemType.InvokeMember("Description", BindingFlags.SetProperty, null, item, new object[] { "H.E.L.P.Y - Henry Elias LaPapilon jr (younger)" });
            itemType.InvokeMember("Save", BindingFlags.InvokeMethod, null, item, null);
        }
    }

    // Replaces one KEY=value line and keeps every other line (comments, quoted BUDDY_FOLDERS) as is.
    static void SetEnvValue(string file, string name, string value)
    {
        var lines = File.ReadAllLines(file, Encoding.UTF8).ToList();
        int index = lines.FindIndex(line => line.StartsWith(name + "="));
        if (index >= 0) lines[index] = name + "=" + value; else lines.Add(name + "=" + value);
        File.WriteAllText(file, string.Join("\n", lines) + "\n", new UTF8Encoding(false));
    }

    // Portable Node.js 24 from nodejs.org, verified against the official SHA-256 list.
    static string DownloadNode(string target)
    {
        using (var web = new WebClient())
        {
            const string baseUrl = "https://nodejs.org/dist/latest-v24.x/";
            var sums = web.DownloadString(baseUrl + "SHASUMS256.txt");
            var match = Regex.Match(sums, @"^([0-9a-f]{64})\s+(node-v24\.\d+\.\d+-win-x64\.zip)\s*$", RegexOptions.Multiline);
            if (!match.Success || !Common.IsNode24Name(match.Groups[2].Value)) Common.Fail("Na nodejs.org ni najdena različica Node.js 24 za Windows.");
            var zipFile = Path.Combine(Path.GetTempPath(), match.Groups[2].Value);
            Console.WriteLine("      Prenašam " + match.Groups[2].Value + " ...");
            web.DownloadFile(baseUrl + match.Groups[2].Value, zipFile);
            string actual;
            using (var sha = SHA256.Create())
            using (var file = File.OpenRead(zipFile))
                actual = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "").ToLowerInvariant();
            if (actual != match.Groups[1].Value) { File.Delete(zipFile); Common.Fail("Kontrolna vsota Node.js se ne ujema. Prenos je bil zavrnjen."); }
            var unpacked = Path.Combine(Path.GetTempPath(), "buddy-node-" + Guid.NewGuid().ToString("N"));
            ZipFile.ExtractToDirectory(zipFile, unpacked);
            File.Delete(zipFile);
            var nodeDir = Path.Combine(target, "node");
            if (Directory.Exists(nodeDir)) Directory.Delete(nodeDir, true);
            Directory.Move(Path.Combine(unpacked, Path.GetFileNameWithoutExtension(match.Groups[2].Value)), nodeDir);
            Directory.Delete(unpacked, true);
            return Path.Combine(nodeDir, "node.exe");
        }
    }

    // Applies setup-local's GPU choice to the Ollama app the user starts too (user environment).
    // Existing user values are kept.
    static void TuneOllama(string target)
    {
        string choice;
        var settings = new System.Collections.Generic.List<string[]> { new[] { "OLLAMA_FLASH_ATTENTION", "1" }, new[] { "OLLAMA_KV_CACHE_TYPE", "q8_0" } };
        if (Common.ReadEnv(Path.Combine(target, @"Backend\.env")).TryGetValue("BUDDY_OLLAMA_VULKAN", out choice) && choice == "1")
        {
            settings.Add(new[] { "OLLAMA_VULKAN", "1" });
            settings.Add(new[] { "OLLAMA_IGPU_ENABLE", "1" });
        }
        foreach (var pair in settings)
            if (Environment.GetEnvironmentVariable(pair[0], EnvironmentVariableTarget.User) == null) Environment.SetEnvironmentVariable(pair[0], pair[1], EnvironmentVariableTarget.User);
    }

    // Runs a helper without a console window and passes its output on line by line ("\r" progress included).
    static int RunLogged(string exe, string args, string workingDirectory, string envName, string envValue)
    {
        var info = new ProcessStartInfo(exe, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        if (workingDirectory != null) info.WorkingDirectory = workingDirectory;
        if (envName != null) info.EnvironmentVariables[envName] = envValue;
        using (var process = Process.Start(info))
        {
            var errors = new Thread(() => Pump(process.StandardError)) { IsBackground = true };
            errors.Start();
            Pump(process.StandardOutput);
            errors.Join();
            process.WaitForExit();
            return process.ExitCode;
        }
    }

    static void Pump(StreamReader reader)
    {
        var line = new StringBuilder();
        int next;
        while ((next = reader.Read()) >= 0)
        {
            if (next != '\n' && next != '\r') { line.Append((char)next); continue; }
            var text = line.ToString();
            line.Clear();
            // In the console only finished lines matter; the wizard shows progress in its status line.
            if (text.Trim().Length == 0 || (!gui && text.Contains("%"))) continue;
            lock (typeof(Setup)) Console.WriteLine(text);
        }
        if (line.Length > 0) lock (typeof(Setup)) Console.WriteLine(line.ToString());
    }

    static void InstallOllama()
    {
        var winget = Common.FindOnPath("winget.exe");
        if (winget == null) Common.Fail("Ollama ni nameščena in winget ni na voljo. Namesti jo z https://ollama.com/download in ponovno zaženi namestitev.");
        Console.WriteLine("      Nameščam Ollama prek winget ...");
        RunLogged(winget, "install --id Ollama.Ollama --exact --scope user --silent --accept-package-agreements --accept-source-agreements", null, null, null);
        if (Common.FindOllama() == null) Common.Fail("Namestitev Ollama ni uspela. Namesti jo z https://ollama.com/download in ponovno zaženi namestitev.");
    }
}
