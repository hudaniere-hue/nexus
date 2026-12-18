using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using Timer = System.Windows.Forms.Timer;

namespace Nexus.Dot;

internal sealed class Orb : Control
{
    public bool Active { get; set; }
    public Orb() { DoubleBuffered = true; AccessibleName = "État de Dot"; }
    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        float unit = Math.Min(Width, Height) / 80f;
        g.ScaleTransform(unit, unit);
        using var halo = new SolidBrush(Active ? Color.FromArgb(207, 239, 231) : Color.FromArgb(227, 222, 252));
        using var core = new LinearGradientBrush(new Rectangle(12, 12, 56, 56),
            Active ? Color.FromArgb(40, 183, 162) : Color.FromArgb(147, 114, 252),
            Active ? Color.FromArgb(12, 108, 116) : Color.FromArgb(77, 47, 181), 66f);
        g.FillEllipse(halo, 2, 2, 76, 76);
        g.FillEllipse(core, 10, 10, 60, 60);
        using var pen = new Pen(Color.White, 4f) { StartCap = LineCap.Round, EndCap = LineCap.Round };
        var bars = Active ? new[] { 5, 10, 16, 10, 5 } : new[] { 2, 7, 12, 7, 2 };
        for (var i = 0; i < 5; i++) g.DrawLine(pen, 24 + i * 8, 40 - bars[i], 24 + i * 8, 40 + bars[i]);
    }
}

internal sealed class DotWindow : Form
{
    internal static readonly Color Ink = Color.FromArgb(35, 38, 58), Secondary = Color.FromArgb(84, 91, 117),
        Violet = Color.FromArgb(93, 61, 195), Base = Color.FromArgb(240, 242, 250), Pale = Color.FromArgb(228, 231, 244);
    private readonly Client client;
    private readonly Panel content = new() { Size = new Size(452, 618), BackColor = Base };
    private readonly bool test;
    private readonly Gate gate = new();
    private readonly Microphone mic = new();
    private readonly Speaker player = new();
    private readonly Orb orb = new();
    private readonly Label title, phase, role, keys;
    private readonly Button call, mute, cancel, send, economy;
    private readonly CheckBox above, alerts;
    private readonly TextBox input;
    private readonly TextBox dialogue;
    private readonly NotifyIcon tray = new();
    private readonly Timer keyTimer = new() { Interval = 35 }, statusTimer = new() { Interval = 9000 };
    private readonly CancellationTokenSource life = new();
    private CancellationTokenSource? job, warm;
    private string? pending;
    private bool connected, continuous, muted, push, busy, refreshing, hasStatus, ready, canSwitch, hotkeys;
    private string mode = "", known = "", provider = "Discussion générale";
    private long resumeAt;
    private const int ShowPanel = 1071, Toggle = 1072, Press = 1073, End = 1074;
    [DllImport("user32.dll", SetLastError = true)] private static extern bool RegisterHotKey(IntPtr hwnd, int id, uint modifiers, uint key);
    [DllImport("user32.dll")] private static extern bool UnregisterHotKey(IntPtr hwnd, int id);
    [DllImport("user32.dll")] private static extern short GetAsyncKeyState(int key);

    public DotWindow(Client client, bool test = false)
    {
        this.client = client;
        this.test = test;
        SuspendLayout();
        AutoScaleDimensions = new SizeF(96, 96);
        AutoScaleMode = AutoScaleMode.Dpi;
        FormBorderStyle = FormBorderStyle.FixedSingle;
        AutoScroll = true;
        ClientSize = new Size(452, 618);
        Controls.Add(content);
        MaximizeBox = false;
        BackColor = Base;
        Text = "Dot  ·  NEXUS";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application;
        Font = new Font("Segoe UI", 10f);
        ForeColor = Ink;
        StartPosition = FormStartPosition.CenterScreen;
        content.Controls.Add(orb);
        orb.SetBounds(18, 18, 74, 74);
        title = Caption("Dot", 106, 18, 210, 39, 20f, true);
        phase = Caption("Connexion à NEXUS…", 108, 59, 311, 26, 10f, false, Secondary);
        above = Option("Épingler", 337, 23, 100);
        above.CheckedChanged += (_, _) => TopMost = above.Checked;
        var card = new Panel { BackColor = Color.White };
        card.SetBounds(22, 108, 408, 236); content.Controls.Add(card);
        role = Caption(provider, 38, 121, 372, 24, 9f, true, Violet);
        role.BackColor = Color.White; card.Controls.Add(role); role.Location = new Point(16, 13);
        dialogue = new TextBox
        {
            BorderStyle = BorderStyle.None,
            ReadOnly = true,
            Multiline = true,
            BackColor = Color.White,
            ForeColor = Ink,
            Font = new Font("Segoe UI", 11.5f),
            ScrollBars = ScrollBars.Vertical,
            AccessibleName = "Dernier échange",
            Text = "Pose ta question à l’écrit ou lance un appel.\n\nPour parler en jeu, maintiens Ctrl + Alt + Espace. Le micro se ferme quand tu relâches le raccourci.".ReplaceLineEndings()
        };
        dialogue.SetBounds(17, 47, 374, 171); card.Controls.Add(dialogue);
        input = new TextBox
        {
            PlaceholderText = "Écrire à Dot…",
            BorderStyle = BorderStyle.FixedSingle,
            MaxLength = 3500,
            Font = new Font("Segoe UI", 12f),
            AccessibleName = "Message à Dot"
        };
        input.SetBounds(22, 371, 292, 34); content.Controls.Add(input);
        input.KeyDown += (_, e) => { if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; SendTyped(); } };
        send = Action("Envoyer", 324, 365, 106, 42, Violet, Color.White, SendTyped);
        call = Action("Appeler", 22, 421, 152, 46, Violet, Color.White, ToggleCall);
        mute = Action("Micro", 184, 421, 116, 46, Pale, Ink, ToggleMute);
        cancel = Action("Couper", 310, 421, 120, 46, Pale, Ink, Interrupt);
        economy = Action("Économie", 22, 484, 152, 37, Pale, Violet, ToggleEngine);
        alerts = Option("Alertes discrètes", 196, 489, 200);
        keys = Caption("Ctrl + Alt + D    Fenêtre                 Ctrl + Alt + M    Micro\nCtrl + Alt + Espace    Parler         Ctrl + Alt + Fin    Couper".ReplaceLineEndings(), 23, 540, 410, 58, 9f, false, Secondary);
        gate.Started = () => SetPhase("Parle maintenant");
        gate.Captured = bytes => _ = Converse(null, bytes, true);
        statusTimer.Tick += (_, _) => _ = RefreshStatus();
        // Lecture limitée aux trois touches du raccourci pendant son maintien.
        keyTimer.Tick += (_, _) =>
        {
            if (!Holding(key => (GetAsyncKeyState((int)key) & 0x8000) != 0)) ReleasePush();
        };
        if (!test)
        {
            var menu = new ContextMenuStrip();
            menu.Items.Add("Ouvrir Dot", null, (_, _) => Reveal());
            menu.Items.Add("Raccrocher", null, (_, _) => HangUp());
            menu.Items.Add("Quitter", null, (_, _) => Close());
            tray.Text = Text; tray.Icon = Icon; tray.ContextMenuStrip = menu;
            tray.DoubleClick += (_, _) => Reveal();
            Shown += (_, _) => { tray.Visible = true; Register(); statusTimer.Start(); _ = RefreshStatus(); };
            Resize += (_, _) => { if (WindowState == FormWindowState.Minimized) Hide(); };
        }
        ResumeLayout(true);
        if (!test && content.Height > ClientSize.Height) Width += SystemInformation.VerticalScrollBarWidth;
        UpdateButtons();
    }
    internal Bitmap RenderForTest()
    {
        if (!test) throw new InvalidOperationException();
        connected = ready = canSwitch = true;
        UpdateButtons();
        // WinForms ignore les enfants des fenêtres invisibles pendant DrawToBitmap.
        // Rendre le panneau détaché, sans ouvrir de fenêtre ni enregistrer les raccourcis.
        Controls.Remove(content);
        try
        {
            content.CreateControl();
            var image = new Bitmap(content.Width, content.Height);
            content.DrawToBitmap(image, content.ClientRectangle);
            return image;
        }
        finally { Controls.Add(content); }
    }
    private Label Caption(string text, int x, int y, int w, int h, float points, bool bold = false, Color? color = null)
    {
        var c = new Label { Text = text, AutoEllipsis = true, ForeColor = color ?? Ink, Font = new Font("Segoe UI", points, bold ? FontStyle.Bold : FontStyle.Regular), TextAlign = ContentAlignment.MiddleLeft };
        c.SetBounds(x, y, w, h); content.Controls.Add(c); return c;
    }
    private CheckBox Option(string text, int x, int y, int w)
    {
        var c = new CheckBox { Text = text, Font = new Font("Segoe UI", 9.5f), ForeColor = Secondary };
        c.SetBounds(x, y, w, 26); content.Controls.Add(c); return c;
    }
    private Button Action(string label, int x, int y, int w, int h, Color bg, Color fg, Action apply)
    {
        var b = new Button
        {
            Text = label,
            BackColor = bg,
            ForeColor = fg,
            FlatStyle = FlatStyle.Flat,
            Font = new Font("Segoe UI", 10f, FontStyle.Bold),
            Cursor = Cursors.Hand
        };
        b.FlatAppearance.BorderSize = 0; b.SetBounds(x, y, w, h); b.Click += (_, _) => apply(); content.Controls.Add(b); return b;
    }
    internal static bool Holding(Func<Keys, bool> down) =>
        down(Keys.ControlKey) && down(Keys.Menu) && down(Keys.Space);
    private void Register()
    {
        var set = new[] { (ShowPanel, Keys.D), (Toggle, Keys.M), (Press, Keys.Space), (End, Keys.End) };
        var missing = new List<string>();
        foreach (var (id, key) in set) if (!RegisterHotKey(Handle, id, 0x4003, (uint)key)) missing.Add(key.ToString());
        if (missing.Count > 0) keys.Text = "Raccourcis déjà pris · Ctrl + Alt + " + string.Join(", ", missing) + ". Les boutons restent disponibles.";
        hotkeys = true;
    }
    private void Reveal() { Show(); WindowState = FormWindowState.Normal; Activate(); input.Focus(); }
    private void SetPhase(string value)
    {
        if (IsDisposed) return;
        phase.Text = value;
        orb.Active = mic.Active; orb.Invalidate();
        tray.Text = ("Dot · " + value)[..Math.Min(6 + value.Length, 62)];
    }
    private string IdleLabel() => !connected ? "NEXUS indisponible" : push ? "Maintiens pour parler" : continuous ? (muted ? "Micro coupé" : "Je t’écoute") : "Disponible · micro fermé";
    private void UpdateButtons()
    {
        if (IsDisposed) return;
        call.Text = continuous ? "Raccrocher" : "Appeler";
        call.BackColor = continuous ? Color.FromArgb(183, 54, 76) : Violet;
        call.Enabled = continuous || connected && ready && !busy;
        mute.Text = muted ? "Réactiver" : "Muet"; mute.Enabled = continuous;
        cancel.Enabled = busy || push; send.Enabled = connected && !busy && !push;
        economy.Text = mode == "eco" ? "Retour GPT" : "Économie";
        economy.Enabled = canSwitch && connected && !busy && !push;
        if (!busy && warm == null) SetPhase(IdleLabel());
    }
    private static string Failure(Exception e) => e is InvalidDataException or InvalidOperationException ? e.Message : "NEXUS ne répond pas. Vérifie le serveur et son port.";
    private async Task RefreshStatus()
    {
        if (refreshing || life.IsCancellationRequested) return;
        refreshing = true;
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(life.Token);
            timeout.CancelAfter(TimeSpan.FromSeconds(8));
            var s = await client.Status(known, timeout.Token);
            if (life.IsCancellationRequested) return;
            connected = !s.Paused && s.Version == 4; ready = s.Voice; canSwitch = s.Economy; mode = s.Mode;
            title.Text = s.Name;
            if (!connected) HangUp();
            if (s.Notice.Length > 0 && s.Notice != known)
            {
                if (hasStatus && alerts.Checked && !s.Quiet && !continuous && !push) tray.ShowBalloonTip(3500, "Dot", "Une mise à jour est disponible dans NEXUS.", ToolTipIcon.Info);
                known = s.Notice;
            }
            hasStatus = true; UpdateButtons();
            if (s.Paused) SetPhase("En pause dans NEXUS");
        }
        catch
        {
            if (!life.IsCancellationRequested) { connected = false; HangUp(); UpdateButtons(); }
        }
        finally { refreshing = false; }
    }
    private async void ToggleEngine()
    {
        if (!connected || busy || !canSwitch) return;
        economy.Enabled = false;
        try
        {
            var response = await client.Engine(mode == "eco" ? "hybrid" : "eco", life.Token);
            if (life.IsCancellationRequested) return;
            mode = response.Mode; UpdateButtons(); SetPhase(response.Reply);
        }
        catch (Exception e) { if (!life.IsCancellationRequested) { UpdateButtons(); SetPhase(Failure(e)); } }
    }
    private void SendTyped()
    {
        string text = input.Text.Trim();
        if (text.Length == 0 || busy || push || !connected) return;
        input.Clear(); _ = Converse(text, null, continuous);
    }
    private void OpenMicrophone()
    {
        if (test || mic.Active || !connected || busy || warm != null || (!push && (!continuous || muted))) return;
        gate.Reset();
        try { mic.Open(Handle); }
        catch (Exception e) { HangUp(); SetPhase(Failure(e)); }
    }
    private async void ToggleCall()
    {
        if (continuous) { HangUp(); return; }
        if (!ready || busy || !connected) return;
        using var preparation = CancellationTokenSource.CreateLinkedTokenSource(life.Token);
        warm = preparation;
        continuous = true; muted = false; UpdateButtons(); SetPhase("Préparation de la voix…");
        try
        {
            await client.Warm(preparation.Token);
            if (warm != preparation || preparation.IsCancellationRequested) return;
            warm = null;
            if (continuous) { OpenMicrophone(); UpdateButtons(); }
        }
        catch (Exception e)
        {
            if (warm == preparation && !life.IsCancellationRequested) { HangUp(); SetPhase(Failure(e)); }
        }
    }
    private void ToggleMute()
    {
        if (!continuous) return;
        muted = !muted;
        if (muted) { gate.Reset(); mic.Dispose(); if (push) ReleasePush(); }
        else OpenMicrophone();
        UpdateButtons();
    }
    private void StartPush()
    {
        if (!connected || !ready || push || muted || test || warm != null) return;
        if (busy) Interrupt();
        gate.Reset(); push = true; keyTimer.Start(); OpenMicrophone(); UpdateButtons();
    }
    private void ReleasePush()
    {
        if (!push) return;
        keyTimer.Stop(); push = false;
        if (!continuous || muted) mic.Dispose();
        gate.Finish(); UpdateButtons();
    }
    private void Interrupt()
    {
        if (push) { keyTimer.Stop(); push = false; if (!continuous) mic.Dispose(); }
        gate.Reset();
        var id = pending; pending = null;
        job?.Cancel(); player.Stop(); job = null; busy = false;
        if (id != null) _ = client.Stop(id);
        resumeAt = Environment.TickCount64 + 180;
        OpenMicrophone(); UpdateButtons();
    }
    private void HangUp()
    {
        warm?.Cancel();
        warm = null;
        continuous = push = muted = false;
        keyTimer.Stop(); mic.Dispose(); Interrupt();
    }
    private async Task Play(string text, CancellationToken token)
    {
        var wav = await client.Speak(text, token);
        token.ThrowIfCancellationRequested(); SetPhase(title.Text + " parle");
        await player.Play(wav, token);
    }
    private async Task Converse(string? text, byte[]? audio, bool voice)
    {
        if (busy || life.IsCancellationRequested) return;
        busy = true; mic.Dispose(); gate.Reset(); UpdateButtons();
        using var work = CancellationTokenSource.CreateLinkedTokenSource(life.Token);
        job = work; work.CancelAfter(TimeSpan.FromMinutes(6));
        var token = work.Token;
        string? failure = null;
        Task? leadTask = null;
        try
        {
            if (audio != null)
            {
                SetPhase("Transcription locale…");
                try { text = await client.Listen(audio, token); } finally { Array.Clear(audio); }
            }
            token.ThrowIfCancellationRequested();
            if (string.IsNullOrWhiteSpace(text)) return;
            var id = pending = Guid.NewGuid().ToString();
            role.Text = "Discussion générale"; dialogue.Text = text;
            SetPhase("Réflexion…");
            string lead = "";
            var response = await client.Ask(id, text, voice, step =>
            {
                if (token.IsCancellationRequested) return;
                role.Text = step.Model;
                dialogue.Text = (text + "\n\n" + step.Reply).ReplaceLineEndings();
                if (voice && leadTask == null && step.Lead.Length > 0)
                {
                    lead = step.Lead; leadTask = Play(lead, token);
                }
            }, token);
            token.ThrowIfCancellationRequested();
            if (pending == id) pending = null;
            if (response.Action == "end") { HangUp(); return; }
            if (response.Action == "mute" && !muted) ToggleMute();
            if (response.Mode.Length > 0) mode = response.Mode;
            role.Text = response.Model.Length == 0 ? "NEXUS" : response.Model;
            dialogue.Text = (text + "\n\n" + response.Reply).ReplaceLineEndings();
            if (!voice) return;
            if (leadTask != null) await leadTask;
            var parts = response.Handled ? new[] { response.Reply }
                : lead.Length > 0 && response.Lead == lead ? response.Tail : response.Speech;
            foreach (var part in parts) if (part.Length > 0) await Play(part, token);
        }
        catch (OperationCanceledException) { if (job == work) failure = "Délai dépassé, vérifie la discussion."; }
        catch (Exception e) { failure = Failure(e); }
        finally
        {
            if (job == work)
            {
                if (pending != null) _ = client.Stop(pending);
                pending = null;
                if (failure != null) { work.Cancel(); player.Stop(); }
                job = null; busy = false; resumeAt = Environment.TickCount64 + 240;
                if (!life.IsCancellationRequested)
                {
                    OpenMicrophone(); UpdateButtons();
                    if (failure != null) SetPhase(failure);
                }
            }
            if (leadTask?.IsFaulted == true) _ = leadTask.Exception;
        }
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == Microphone.DataMessage && mic != null)
        {
            try
            {
                var frame = mic.Take(m.WParam, m.LParam);
                if (frame != null && !busy && (push || Environment.TickCount64 >= resumeAt)) gate.Feed(frame, push);
            }
            catch { HangUp(); SetPhase("Micro déconnecté"); }
            return;
        }
        if (m.Msg == 0x0312 && hotkeys)
        {
            switch ((int)m.WParam)
            {
                case ShowPanel: if (Visible && ContainsFocus) Hide(); else Reveal(); break;
                case Toggle: ToggleMute(); break;
                case Press: StartPush(); break;
                case End: HangUp(); break;
            }
            return;
        }
        base.WndProc(ref m);
    }
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        if (continuous && e.CloseReason == CloseReason.UserClosing) HangUp();
        base.OnFormClosing(e);
    }
    protected override void Dispose(bool disposing)
    {
        if (disposing && !life.IsCancellationRequested)
        {
            life.Cancel();
            if (hotkeys && IsHandleCreated) foreach (int id in new[] { ShowPanel, Toggle, Press, End }) UnregisterHotKey(Handle, id);
            HangUp(); keyTimer.Dispose(); statusTimer.Dispose();
            tray.Visible = false; tray.ContextMenuStrip?.Dispose(); tray.Dispose();
        }
        base.Dispose(disposing);
    }
}
