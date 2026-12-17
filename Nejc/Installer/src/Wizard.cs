// Setup wizard in the style of Windows installers: Welcome, Options, Progress, Finish.
// The install itself is the same code as the headless --yes mode; its console output is shown here.
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// Turns Console.WriteLine calls from the install code into lines for the wizard.
class LineWriter : TextWriter
{
    readonly Action<string> line;
    readonly StringBuilder buffer = new StringBuilder();
    public LineWriter(Action<string> line) { this.line = line; }
    public override Encoding Encoding { get { return Encoding.UTF8; } }
    public override void Write(char value)
    {
        if (value == '\n') { line(buffer.ToString().TrimEnd('\r')); buffer.Clear(); }
        else buffer.Append(value);
    }
}

class Wizard : Form
{
    static readonly Color Accent = Color.FromArgb(0, 95, 184);
    readonly Choice choice;
    readonly bool installed;
    readonly string target;
    readonly Action work;
    readonly Label title = new Label(), subtitle = new Label();
    readonly Panel body = new Panel();
    readonly Button back = new Button(), next = new Button(), cancel = new Button();
    readonly Bitmap character;
    int page;
    bool finished, failed;
    string failure;

    // Options page controls.
    RadioButton update, repair, modify, remove;
    CheckBox online, links, model;
    // Progress page controls.
    readonly ProgressBar bar = new ProgressBar { Style = ProgressBarStyle.Marquee, MarqueeAnimationSpeed = 25 };
    readonly Label status = new Label();
    readonly TextBox log = new TextBox { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, BackColor = Color.White };
    CheckBox launch;

    public static int Run(Choice choice, bool installed, string target, Action work)
    {
        var wizard = new Wizard(choice, installed, target, work);
        Application.Run(wizard);
        return wizard.finished && !wizard.failed ? 0 : 1;
    }

    Wizard(Choice choice, bool installed, string target, Action work)
    {
        this.choice = choice;
        this.installed = installed;
        this.target = target;
        this.work = work;
        Text = "H.E.L.P.Y - namestitev";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(640, 470);
        Font = new Font("Segoe UI", 9.75f);
        BackColor = SystemColors.Control;
        character = LoadCharacter(150);

        var header = new Panel { Dock = DockStyle.Top, Height = 72, BackColor = Color.White };
        title.SetBounds(20, 12, 520, 26);
        title.Font = new Font("Segoe UI Semibold", 13f);
        subtitle.SetBounds(22, 40, 520, 22);
        subtitle.ForeColor = Color.DimGray;
        var badge = new PictureBox { Image = character == null ? null : new Bitmap(character, 56, 56), SizeMode = PictureBoxSizeMode.Zoom, Bounds = new Rectangle(570, 8, 56, 56) };
        header.Controls.AddRange(new Control[] { title, subtitle, badge });
        var line = new Label { Dock = DockStyle.Top, Height = 1, BackColor = Color.FromArgb(220, 220, 220) };
        var footer = new Panel { Dock = DockStyle.Bottom, Height = 56 };
        var footerLine = new Label { Dock = DockStyle.Top, Height = 1, BackColor = Color.FromArgb(220, 220, 220) };
        back.SetBounds(340, 14, 90, 30);
        next.SetBounds(436, 14, 90, 30);
        cancel.SetBounds(536, 14, 90, 30);
        back.Text = "< Nazaj";
        cancel.Text = "Prekliči";
        footer.Controls.AddRange(new Control[] { footerLine, back, next, cancel });
        body.Dock = DockStyle.Fill;
        Controls.Add(body);
        Controls.Add(line);
        Controls.Add(header);
        Controls.Add(footer);
        back.Click += (s, e) => Show(page - 1);
        next.Click += (s, e) => Next();
        cancel.Click += (s, e) => Close();
        AcceptButton = next;
        Show(0);
    }

    // The character from the embedded payload, scaled with sharp pixels and cropped to the figure.
    static Bitmap LoadCharacter(int size)
    {
        try
        {
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            using (var zip = new ZipArchive(stream, ZipArchiveMode.Read))
            {
                var entry = zip.GetEntry("Assets/idle.png");
                if (entry == null) return null;
                using (var image = Image.FromStream(entry.Open()))
                {
                    var result = new Bitmap(size, size);
                    using (var graphics = Graphics.FromImage(result))
                    {
                        graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        graphics.DrawImage(image, new Rectangle(0, 0, size, size), new Rectangle(422, 252, 1264, 1264), GraphicsUnit.Pixel);
                    }
                    return result;
                }
            }
        }
        catch (Exception) { return null; }
    }

    Label Text_(string text, int left, int top, int width, int height)
    {
        var label = new Label { Text = text, Left = left, Top = top, Width = width, Height = height };
        body.Controls.Add(label);
        return label;
    }

    void Show(int index)
    {
        page = index;
        body.Controls.Clear();
        back.Enabled = index == 1;
        next.Enabled = true;
        cancel.Enabled = index < 2;
        if (index == 0) Welcome();
        else if (index == 1) Options();
        else if (index == 2) Progress();
        else Finish();
    }

    void Welcome()
    {
        title.Text = installed ? "H.E.L.P.Y je že nameščen" : "Dobrodošli v namestitvi H.E.L.P.Y";
        subtitle.Text = "Henry Elias LaPapilon jr (younger), tvoj lokalni namizni pomočnik";
        var side = new Panel { Bounds = new Rectangle(0, 0, 200, 340), BackColor = Color.FromArgb(238, 243, 250) };
        if (character != null) side.Controls.Add(new PictureBox { Image = character, SizeMode = PictureBoxSizeMode.CenterImage, Bounds = new Rectangle(0, 80, 200, 170) });
        body.Controls.Add(side);
        Text_(installed
            ? "Ta čarovnik posodobi, popravi, spremeni ali odstrani H.E.L.P.Y v mapi:\n\n" + target
            : "H.E.L.P.Y je prijazen pomočnik ob opravilni vrstici. Z njim se pogovarjaš v slovenščini, pomaga pri mapah in datotekah, odpira programe in pospravlja.\n\n"
              + "Jezikovni model teče na tvojem računalniku, brez plačljivih storitev in računa.\n\n"
              + "Namestitev po potrebi prenese Node.js 24 in Ollamo ter model, ki ga izbere glede na RAM in grafično kartico (do približno 5 GB). Potrebuješ internet in okoli 8 GB prostora.\n\n"
              + "Mapa namestitve:\n" + target, 220, 24, 400, 290);
        next.Text = "Naprej >";
    }

    void Options()
    {
        int y = 16;
        if (installed)
        {
            title.Text = "Kaj želiš narediti?";
            subtitle.Text = "Nastavitve, žeton in datoteke v mapi workspace ostanejo.";
            bool newer = choice.Latest != null && !string.Equals(choice.Latest.Sha, choice.InstalledVersion, StringComparison.OrdinalIgnoreCase);
            if (newer && choice.Mode == "repair") choice.Mode = "update";
            update = new RadioButton { Text = "Posodobi z GitHuba", Left = 24, Top = y, Width = 580, Checked = choice.Mode == "update", Enabled = newer };
            body.Controls.Add(update);
            var state = Text_(choice.Latest == null ? (choice.LatestError ?? "Posodobitev ni bilo mogoče preveriti.")
                : newer ? "Na voljo je nova različica " + choice.Latest.Sha.Substring(0, 7) + " (" + choice.Latest.Date + "): " + choice.Latest.Message
                : "Imaš najnovejšo različico (" + choice.Latest.Sha.Substring(0, 7) + ").", 44, y + 24, 560, 34);
            state.ForeColor = newer ? Color.DarkGreen : Color.DimGray;
            y += 64;
            repair = new RadioButton { Text = "Popravi namestitev (datoteke, Node.js, Ollama, model)", Left = 24, Top = y, Width = 580, Checked = choice.Mode == "repair" };
            modify = new RadioButton { Text = "Spremeni nastavitve (spletni dostop, bližnjici)", Left = 24, Top = y + 28, Width = 580, Checked = choice.Mode == "modify" };
            remove = new RadioButton { Text = "Odstrani H.E.L.P.Y", Left = 24, Top = y + 56, Width = 580, Checked = choice.Mode == "uninstall" };
            body.Controls.AddRange(new Control[] { repair, modify, remove });
            y += 96;
        }
        else
        {
            title.Text = "Možnosti namestitve";
            subtitle.Text = "Kasneje jih spremeniš z istim namestitvenim programom.";
        }
        online = new CheckBox { Text = "Spletna različica: vreme in povzetki z Wikipedije", Left = 24, Top = y, Width = 580, Checked = choice.Online };
        body.Controls.Add(online);
        Text_("Ime kraja ali iskani pojem se pošlje storitvama Open-Meteo in sl.wikipedia.org. Pogovor in tvoje datoteke ostanejo na računalniku. Brez kljukice H.E.L.P.Y deluje povsem brez interneta.", 44, y + 26, 560, 52).ForeColor = Color.DimGray;
        y += 84;
        links = new CheckBox { Text = "Bližnjici na namizju in v meniju Start", Left = 24, Top = y, Width = 580, Checked = choice.Shortcuts };
        body.Controls.Add(links);
        y += 32;
        if (installed)
        {
            model = new CheckBox { Text = "Pri odstranitvi izbriši tudi jezikovni model (sprosti do ~5 GB)", Left = 24, Top = y, Width = 580, Checked = choice.RemoveModel };
            body.Controls.Add(model);
            EventHandler sync = (s, e) =>
            {
                online.Enabled = links.Enabled = modify.Checked || repair.Checked;
                model.Enabled = remove.Checked;
                next.Text = remove.Checked ? "Odstrani" : update.Checked ? "Posodobi" : modify.Checked ? "Shrani" : "Popravi";
            };
            foreach (var radio in new[] { update, repair, modify, remove }) radio.CheckedChanged += sync;
            sync(null, EventArgs.Empty);
        }
        else next.Text = "Namesti";
    }

    void Next()
    {
        if (page == 0) { Show(1); return; }
        if (page == 1)
        {
            if (installed) choice.Mode = remove.Checked ? "uninstall" : modify.Checked ? "modify" : update.Checked ? "update" : "repair";
            choice.Online = online.Checked;
            choice.Shortcuts = links.Checked;
            choice.RemoveModel = model != null && model.Checked;
            if (choice.Mode == "uninstall" && MessageBox.Show(this, "Odstranim H.E.L.P.Y iz " + target + "?\n\nDatoteke v mapi workspace ostanejo.", "H.E.L.P.Y", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes) return;
            Show(2);
            return;
        }
        if (page == 3)
        {
            if (launch != null && launch.Checked)
            {
                var buddy = Path.Combine(target, @"Start\Buddy.exe");
                if (File.Exists(buddy)) System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo(buddy) { UseShellExecute = true, WorkingDirectory = Path.GetDirectoryName(buddy) });
            }
            Close();
        }
    }

    void Progress()
    {
        var names = new System.Collections.Generic.Dictionary<string, string> { { "install", "Nameščam" }, { "repair", "Popravljam" }, { "update", "Posodabljam" }, { "modify", "Shranjujem nastavitve" }, { "uninstall", "Odstranjujem" } };
        title.Text = names[choice.Mode] + " H.E.L.P.Y ...";
        subtitle.Text = choice.Mode == "install" || choice.Mode == "repair" ? "Prvi prenos modela lahko traja nekaj minut. Okna ne zapiraj." : "Samo trenutek.";
        next.Enabled = false;
        status.SetBounds(24, 18, 590, 22);
        status.Text = "Pripravljam ...";
        bar.SetBounds(24, 44, 590, 18);
        log.SetBounds(24, 74, 590, 250);
        log.Font = new Font("Consolas", 9f);
        body.Controls.AddRange(new Control[] { status, bar, log });
        var thread = new Thread(() =>
        {
            Console.SetOut(new LineWriter(AddLine));
            try { work(); }
            catch (Exception error) { failed = true; failure = error.Message; }
            BeginInvoke(new Action(() => Show(3)));
        }) { IsBackground = true };
        thread.Start();
    }

    // Progress lines (ollama pull with \r and ANSI codes) update the status; other lines go to the log.
    void AddLine(string raw)
    {
        var text = Regex.Replace(raw, @"\x1B\[[0-9;?]*[A-Za-z]", "");
        var parts = text.Split('\r');
        text = parts[parts.Length - 1].Trim();
        if (text.Length == 0) return;
        BeginInvoke(new Action(() =>
        {
            status.Text = text.Length > 90 ? text.Substring(0, 90) + " …" : text;
            if (text.Contains("%") && !text.StartsWith("NAPAKA")) return;
            log.AppendText(text + Environment.NewLine);
        }));
    }

    void Finish()
    {
        finished = true;
        back.Enabled = cancel.Enabled = false;
        next.Text = "Dokončaj";
        if (failed)
        {
            var failed_ = new System.Collections.Generic.Dictionary<string, string> { { "install", "Namestitev ni uspela" }, { "repair", "Popravilo ni uspelo" }, { "update", "Posodobitev ni uspela" }, { "modify", "Shranjevanje ni uspelo" }, { "uninstall", "Odstranitev ni uspela" } };
            title.Text = failed_[choice.Mode];
            subtitle.Text = "Nič od tvojih datotek ni izgubljeno. Popravi težavo in zaženi namestitev znova.";
            var error = Text_(failure, 24, 18, 590, 80);
            error.ForeColor = Color.Firebrick;
            log.SetBounds(24, 104, 590, 220);
            body.Controls.Add(log);
            return;
        }
        var messages = new System.Collections.Generic.Dictionary<string, string>
        {
            { "install", choice.Shortcuts ? "H.E.L.P.Y je nameščen. Zaženeš ga z bližnjico H.E.L.P.Y na namizju ali v meniju Start." : "H.E.L.P.Y je nameščen. Zaženeš ga z " + Path.Combine(target, @"Start\Buddy.exe") + "." },
            { "repair", "Namestitev je popravljena." }, { "update", "H.E.L.P.Y je posodobljen." },
            { "modify", "Nastavitve so shranjene. Veljajo ob naslednjem zagonu H.E.L.P.Y." },
            { "uninstall", "H.E.L.P.Y je odstranjen. Ollama ostane nameščena, ker jo lahko uporabljajo drugi programi." }
        };
        title.Text = "Končano";
        subtitle.Text = messages[choice.Mode];
        var side = new Panel { Bounds = new Rectangle(0, 0, 200, 340), BackColor = Color.FromArgb(238, 243, 250) };
        if (character != null) side.Controls.Add(new PictureBox { Image = character, SizeMode = PictureBoxSizeMode.CenterImage, Bounds = new Rectangle(0, 80, 200, 170) });
        body.Controls.Add(side);
        Text_(messages[choice.Mode] + (choice.Mode == "uninstall" ? "" : "\n\nH.E.L.P.Y najdeš ob opravilni vrstici. Klikni nanj za pogovor, desni klik ponudi nov pogovor, posodobitve in izhod."), 220, 24, 400, 140);
        if (choice.Mode != "uninstall" && choice.Mode != "modify")
        {
            launch = new CheckBox { Text = "Zaženi H.E.L.P.Y zdaj", Left = 220, Top = 180, Width = 300, Checked = true };
            body.Controls.Add(launch);
        }
    }

    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        // The install cannot be stopped halfway; closing waits for the finish page.
        if (page == 2 && !finished) { e.Cancel = true; return; }
        base.OnFormClosing(e);
    }
}
