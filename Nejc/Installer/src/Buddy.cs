// Buddy.exe: starts the model server and the backend if needed, then shows H.E.L.P.Y
// as a transparent character above the taskbar with a small chat window.
// Layout: <root>\Start\Buddy.exe, <root>\Backend, <root>\Assets\{idle,thinking,talking}.png,
// optional <root>\node\node.exe.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;

static class BuddyStart
{
    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Common.OnFail = message => MessageBox.Show(message, "H.E.L.P.Y", MessageBoxButtons.OK, MessageBoxIcon.Error);
        var root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
        var id = Common.InstanceId(root);
        bool first;
        using (var single = new Mutex(true, "HELPY-" + id, out first))
        using (var quit = new EventWaitHandle(false, EventResetMode.ManualReset, "HELPY-Quit-" + id))
        {
            if (!first) Common.Fail("H.E.L.P.Y že teče. Poišči ga ob opravilni vrstici.");
            var backend = Path.Combine(root, "Backend");
            var envFile = Path.Combine(backend, ".env");
            if (!File.Exists(envFile)) Common.Fail("H.E.L.P.Y še ni pripravljen (manjka Backend\\.env). Najprej zaženi DesktopBuddySetup.exe.");
            if (!File.Exists(Path.Combine(root, @"Assets\idle.png"))) Common.Fail("Manjka slika lika Assets\\idle.png. Ponovno zaženi DesktopBuddySetup.exe.");
            var node = Common.FindNode(root);
            if (node == null) Common.Fail("Node.js 24 ni najden. Ponovno zaženi DesktopBuddySetup.exe.");
            var env = Common.ReadEnv(envFile);
            string vulkan;
            if (!Common.EnsureOllama(env.TryGetValue("BUDDY_OLLAMA_VULKAN", out vulkan) && vulkan == "1")) Common.Fail("Ollama ni nameščena ali se ni zagnala. Ponovno zaženi DesktopBuddySetup.exe.");
            string token, port;
            if (!env.TryGetValue("BUDDY_TOKEN", out token) || token.Length < 32) Common.Fail("V Backend\\.env manjka BUDDY_TOKEN. Ponovno zaženi DesktopBuddySetup.exe.");
            if (!env.TryGetValue("BUDDY_PORT", out port) || port.Length == 0) port = "43123";
            var baseUrl = "http://127.0.0.1:" + port;
            var started = StartBackend(node, backend, baseUrl, token);

            var form = new CharacterForm(Path.Combine(root, "Assets"), baseUrl, token);
            // The installer sets this event to close H.E.L.P.Y before repair or uninstall.
            var watcher = new Thread(() =>
            {
                quit.WaitOne();
                try { form.BeginInvoke(new Action(form.Close)); } catch (InvalidOperationException) { }
            }) { IsBackground = true };
            watcher.Start();
            Application.Run(form);
            // Closing H.E.L.P.Y also stops the backend it started; the model unloads after keep_alive.
            if (started != null && !started.HasExited) started.Kill();
        }
    }

    static Process StartBackend(string node, string backend, string baseUrl, string token)
    {
        int status = Common.HttpStatus(baseUrl + "/health", token);
        if (status == 200) return null;
        if (status == 401 || status == 403) Common.Fail("Na " + baseUrl + " že teče drug Buddy z drugim žetonom. Zapri ga ali v Backend\\.env spremeni BUDDY_PORT.");
        var dataDir = Path.Combine(backend, "data");
        Directory.CreateDirectory(dataDir);
        var logFile = Path.Combine(dataDir, "backend.log");
        var log = new StreamWriter(logFile, false, new UTF8Encoding(false)) { AutoFlush = true };
        var info = new ProcessStartInfo(node, "--max-old-space-size=64 --max-semi-space-size=1 --env-file-if-exists=.env src/index.js")
        {
            WorkingDirectory = backend, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true
        };
        var process = Process.Start(info);
        DataReceivedEventHandler write = (sender, e) => { if (e.Data != null) lock (log) log.WriteLine(e.Data); };
        process.OutputDataReceived += write;
        process.ErrorDataReceived += write;
        process.BeginOutputReadLine();
        process.BeginErrorReadLine();
        for (int i = 0; i < 60; i++)
        {
            if (process.HasExited) Common.Fail("Backend se je ustavil. Podrobnosti: " + logFile);
            Thread.Sleep(500);
            if (Common.HttpStatus(baseUrl + "/health", token) == 200) return process;
        }
        Common.Fail("Backend se ni odzval. Podrobnosti: " + logFile);
        return null;
    }
}

class CharacterForm : Form
{
    readonly Dictionary<string, Bitmap> sprites = new Dictionary<string, Bitmap>();
    readonly PictureBox picture = new PictureBox();
    readonly ChatForm chat;
    readonly string baseUrl, token;
    readonly string conversation = "okno-" + Guid.NewGuid().ToString("N").Substring(0, 8);
    readonly System.Windows.Forms.Timer talkTimer = new System.Windows.Forms.Timer();
    Point pressAt;
    bool dragging;

    public CharacterForm(string assets, string baseUrl, string token)
    {
        this.baseUrl = baseUrl;
        this.token = token;
        Text = "H.E.L.P.Y";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.None;
        TopMost = true;
        BackColor = TransparencyKey = Color.Magenta;
        StartPosition = FormStartPosition.Manual;

        // All states are cut with the idle frame's bounds so the character does not jump between them.
        var idleFile = Path.Combine(assets, "idle.png");
        var crop = OpaqueBounds(idleFile);
        foreach (var state in new[] { "idle", "thinking", "talking" })
        {
            var file = Path.Combine(assets, state + ".png");
            if (File.Exists(file)) sprites[state] = Render(file, crop, 260);
        }
        picture.SizeMode = PictureBoxSizeMode.AutoSize;
        picture.Image = sprites["idle"];
        Controls.Add(picture);
        ClientSize = picture.Size;
        var area = Screen.PrimaryScreen.WorkingArea;
        Location = new Point(area.Right - Width - 24, area.Bottom - Height);

        chat = new ChatForm(Send);
        var menu = new ContextMenuStrip();
        menu.Items.Add("Pogovor", null, (s, e) => ToggleChat());
        menu.Items.Add("Nov pogovor", null, (s, e) => ResetChat());
        menu.Items.Add("Preveri posodobitve", null, (s, e) => CheckUpdates(Path.GetDirectoryName(assets)));
        menu.Items.Add("Zapri H.E.L.P.Y", null, (s, e) => Close());
        picture.ContextMenuStrip = menu;
        picture.MouseDown += (s, e) => { if (e.Button == MouseButtons.Left) { pressAt = e.Location; dragging = false; } };
        picture.MouseMove += (s, e) =>
        {
            if (e.Button != MouseButtons.Left) return;
            if (Math.Abs(e.X - pressAt.X) + Math.Abs(e.Y - pressAt.Y) > 4) dragging = true;
            if (dragging) { Location = new Point(Left + e.X - pressAt.X, Top + e.Y - pressAt.Y); PlaceChat(); }
        };
        picture.MouseUp += (s, e) => { if (e.Button == MouseButtons.Left && !dragging) ToggleChat(); };
        talkTimer.Tick += (s, e) => { talkTimer.Stop(); SetState("idle"); };
    }

    // Opens the installer on its update page; it checks GitHub and closes H.E.L.P.Y before updating.
    static void CheckUpdates(string root)
    {
        foreach (var setup in new[] { Path.Combine(root, "DesktopBuddySetup.exe"), Path.Combine(root, @"Installer\DesktopBuddySetup.exe") })
        {
            if (!File.Exists(setup)) continue;
            Process.Start(new ProcessStartInfo(setup, "--update --target " + Common.Quote(root)) { UseShellExecute = true });
            return;
        }
        MessageBox.Show("Installer DesktopBuddySetup.exe ni najden. Prenesi ga znova.", "H.E.L.P.Y", MessageBoxButtons.OK, MessageBoxIcon.Information);
    }

    void SetState(string state)
    {
        picture.Image = sprites.ContainsKey(state) ? sprites[state] : sprites["idle"];
    }

    void ToggleChat()
    {
        if (chat.Visible) { chat.Hide(); return; }
        PlaceChat();
        chat.Show(this);
        chat.FocusInput();
    }

    void PlaceChat()
    {
        var area = Screen.FromControl(this).WorkingArea;
        int x = Math.Max(area.Left, Math.Min(Right - chat.Width, area.Right - chat.Width));
        int y = Top - chat.Height - 6;
        if (y < area.Top) y = Math.Min(Bottom + 6, area.Bottom - chat.Height);
        chat.Location = new Point(x, y);
    }

    async void Send(string message)
    {
        chat.Append("Ti", message);
        chat.SetBusy(true);
        SetState("thinking");
        talkTimer.Stop();
        var deletes = new List<string>();
        try
        {
            var body = new Dictionary<string, object> { { "message", message }, { "conversationId", conversation } };
            var data = await Task.Run(() => Post("/chat", body));
            object value;
            var reply = data.TryGetValue("reply", out value) ? Convert.ToString(value) : "";
            deletes = PlannedDeletes(data);
            chat.Append("H.E.L.P.Y", reply);
            SetState("talking");
            // Roughly reading time: 3 to 10 seconds.
            talkTimer.Interval = Math.Max(3000, Math.Min(10000, reply.Length * 60));
            talkTimer.Start();
        }
        catch (Exception error)
        {
            chat.Append("H.E.L.P.Y", error.Message);
            SetState("idle");
        }
        finally { chat.SetBusy(false); }
        if (deletes.Count > 0) await ConfirmDelete(deletes);
    }

    // Every delete is confirmed here; "No" is the default button.
    async Task ConfirmDelete(List<string> deletes)
    {
        var text = "H.E.L.P.Y želi spremeniti tvoje datoteke:\n\n" + string.Join("\n", deletes.Take(10)) + (deletes.Count > 10 ? "\n…" : "")
            + "\n\nIzbrisane datoteke lahko obnoviš iz Koša, spremenjene iz mape data\\backups."
            + "\n\nZ izbiro »Da« potrjuješ, da spremembe izvajaš na lastno odgovornost. Razvijalci H.E.L.P.Y ne odgovarjajo za izgubljene ali poškodovane podatke.";
        var answer = MessageBox.Show(chat.Visible ? (IWin32Window)chat : this, text, "Potrdi spremembo", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
        if (answer == DialogResult.Yes) { Send("da"); return; }
        try
        {
            await Task.Run(() => Post("/chat/cancel", new Dictionary<string, object> { { "conversationId", conversation } }));
            chat.Append("H.E.L.P.Y", "Preklicano. Ničesar nisem spremenil.");
        }
        catch (Exception error) { chat.Append("H.E.L.P.Y", error.Message); }
    }

    static List<string> PlannedDeletes(Dictionary<string, object> data)
    {
        var found = new List<string>();
        object actions;
        if (!data.TryGetValue("actions", out actions) || !(actions is System.Collections.IList)) return found;
        foreach (var item in (System.Collections.IList)actions)
        {
            var action = item as Dictionary<string, object>;
            object type, status, location;
            if (action == null || !action.TryGetValue("type", out type) || !action.TryGetValue("status", out status) || Convert.ToString(status) != "planned" || !action.TryGetValue("location", out location)) continue;
            if (Convert.ToString(type) == "delete") found.Add("V Koš: " + Convert.ToString(location));
            else if (Convert.ToString(type) == "edit_file") found.Add("Sprememba (prejšnja različica se shrani): " + Convert.ToString(location));
        }
        return found;
    }

    async void ResetChat()
    {
        try
        {
            await Task.Run(() => Post("/chat/reset", new Dictionary<string, object> { { "conversationId", conversation } }));
            chat.Clear();
        }
        catch (Exception error) { chat.Append("H.E.L.P.Y", error.Message); }
    }

    // Returns the backend's JSON answer; throws with the backend's error message.
    Dictionary<string, object> Post(string route, Dictionary<string, object> body)
    {
        var json = new JavaScriptSerializer();
        var request = (HttpWebRequest)WebRequest.Create(baseUrl + route);
        request.Method = "POST";
        request.ContentType = "application/json";
        request.Headers["Authorization"] = "Bearer " + token;
        request.Proxy = null;
        request.Timeout = 180000;
        var bytes = Encoding.UTF8.GetBytes(json.Serialize(body));
        using (var stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
        try
        {
            using (var response = request.GetResponse())
            using (var reader = new StreamReader(response.GetResponseStream(), Encoding.UTF8))
            {
                return json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd()) ?? new Dictionary<string, object>();
            }
        }
        catch (WebException error)
        {
            if (error.Response == null) throw new Exception("Backend ni dosegljiv. Zapri in ponovno zaženi H.E.L.P.Y.");
            using (var reader = new StreamReader(error.Response.GetResponseStream(), Encoding.UTF8))
            {
                object message;
                var data = json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                throw new Exception(data != null && data.TryGetValue("error", out message) ? Convert.ToString(message) : "Zahteva ni uspela.");
            }
        }
    }

    protected override void OnFormClosed(FormClosedEventArgs e)
    {
        chat.Dispose();
        base.OnFormClosed(e);
    }

    static Rectangle OpaqueBounds(string file)
    {
        using (var bitmap = new Bitmap(file))
        {
            var data = bitmap.LockBits(new Rectangle(0, 0, bitmap.Width, bitmap.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            var bytes = new byte[data.Stride * bitmap.Height];
            Marshal.Copy(data.Scan0, bytes, 0, bytes.Length);
            int stride = data.Stride;
            bitmap.UnlockBits(data);
            int minX = bitmap.Width, minY = bitmap.Height, maxX = -1, maxY = -1;
            for (int y = 0; y < bitmap.Height; y++)
                for (int x = 0; x < bitmap.Width; x++)
                    if (bytes[y * stride + x * 4 + 3] > 0)
                    {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                    }
            return maxX < 0 ? new Rectangle(0, 0, bitmap.Width, bitmap.Height) : Rectangle.FromLTRB(minX, minY, maxX + 1, maxY + 1);
        }
    }

    // Block pooling instead of plain nearest-neighbour: thin outlines (whiskers) survive the
    // downscale, the pixel-art stays sharp, and transparent pixels become the magenta key colour.
    static Bitmap Render(string file, Rectangle crop, int height)
    {
        int[] pixels;
        int sourceWidth;
        using (var source = new Bitmap(file))
        {
            sourceWidth = source.Width;
            var data = source.LockBits(new Rectangle(0, 0, source.Width, source.Height), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            pixels = new int[source.Width * source.Height];
            for (int y = 0; y < source.Height; y++) Marshal.Copy(data.Scan0 + y * data.Stride, pixels, y * source.Width, source.Width);
            source.UnlockBits(data);
        }
        int width = crop.Width * height / crop.Height;
        var result = new Bitmap(width, height, PixelFormat.Format32bppArgb);
        var output = new int[width * height];
        int key = Color.Magenta.ToArgb();
        var counts = new Dictionary<int, int>();
        for (int ty = 0; ty < height; ty++)
            for (int tx = 0; tx < width; tx++)
            {
                int x0 = crop.Left + tx * crop.Width / width, x1 = crop.Left + (tx + 1) * crop.Width / width;
                int y0 = crop.Top + ty * crop.Height / height, y1 = crop.Top + (ty + 1) * crop.Height / height;
                int area = Math.Max(1, (x1 - x0) * (y1 - y0)), opaque = 0, dark = 0;
                counts.Clear();
                for (int y = y0; y < y1; y++)
                    for (int x = x0; x < x1; x++)
                    {
                        int argb = pixels[y * sourceWidth + x];
                        if ((argb >> 24 & 0xFF) < 128) continue;
                        opaque++;
                        int rgb = argb | unchecked((int)0xFF000000);
                        if (((rgb >> 16 & 0xFF) + (rgb >> 8 & 0xFF) + (rgb & 0xFF)) < 150) dark++;
                        int seen;
                        counts.TryGetValue(rgb, out seen);
                        counts[rgb] = seen + 1;
                    }
                int colour = key;
                if (dark * 6 >= area) colour = Color.Black.ToArgb();
                else if (opaque * 2 >= area)
                {
                    int best = 0;
                    foreach (var pair in counts) if (pair.Value > best) { best = pair.Value; colour = pair.Key; }
                }
                output[ty * width + tx] = colour;
            }
        var target = result.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        for (int y = 0; y < height; y++) Marshal.Copy(output, y * width, target.Scan0 + y * target.Stride, width);
        result.UnlockBits(target);
        return result;
    }
}

class ChatForm : Form
{
    readonly TextBox log = new TextBox();
    readonly TextBox input = new TextBox();
    readonly Label hint = new Label();

    public ChatForm(Action<string> send)
    {
        Text = "H.E.L.P.Y";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedToolWindow;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        ClientSize = new Size(380, 440);
        Font = new Font("Segoe UI", 10f);

        log.Multiline = true;
        log.ReadOnly = true;
        log.ScrollBars = ScrollBars.Vertical;
        log.BackColor = Color.White;
        log.SetBounds(8, 8, 364, 360);

        hint.Text = "Napiši sporočilo in pritisni Enter.";
        hint.ForeColor = Color.DimGray;
        hint.SetBounds(8, 374, 364, 20);

        input.SetBounds(8, 400, 364, 28);
        input.KeyDown += (s, e) =>
        {
            if (e.KeyCode != Keys.Enter) return;
            e.SuppressKeyPress = true;
            var text = input.Text.Trim();
            if (text.Length == 0 || !input.Enabled) return;
            input.Clear();
            send(text);
        };
        Controls.AddRange(new Control[] { log, hint, input });
        Clear();
    }

    public void Append(string who, string text)
    {
        log.AppendText(who + ": " + text.Replace("\r\n", "\n").Replace("\n", Environment.NewLine) + Environment.NewLine + Environment.NewLine);
    }

    public void Clear()
    {
        log.Clear();
        Append("H.E.L.P.Y", "Živjo! Sem H.E.L.P.Y. Pomagam s pogovorom, mapami, iskanjem in pospravljanjem datotek.");
    }

    public void SetBusy(bool busy)
    {
        input.Enabled = !busy;
        hint.Text = busy ? "H.E.L.P.Y razmišlja ..." : "Napiši sporočilo in pritisni Enter.";
        if (!busy) input.Focus();
    }

    public void FocusInput()
    {
        input.Focus();
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        // The X button only hides the chat; H.E.L.P.Y keeps running.
        if (e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); }
        base.OnFormClosing(e);
    }
}
