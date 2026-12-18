using System.Net;
using System.Net.Http.Json;
using System.Text.Json;

namespace Nexus.Dot;

internal static class Program
{
    [STAThread]
    static int Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        if (args.Length == 2 && args[0] == "--integration" && int.TryParse(args[1], out var fixturePort) && fixturePort is >= 1024 and <= 65535 and not 4242)
        {
            try { VerifyIntegration(fixturePort).GetAwaiter().GetResult(); return 0; }
            catch { return 3; }
        }
        if (args.Length > 0 && args[0] == "--self-test")
        {
            try
            {
                Verify().GetAwaiter().GetResult();
                using var stub = new Client(4242, new MockServer());
                using var form = new DotWindow(stub, true);
                if (args.Length == 2)
                {
                    using var frame = form.RenderForTest();
                    using var destination = new FileStream(args[1], FileMode.CreateNew);
                    frame.Save(destination, System.Drawing.Imaging.ImageFormat.Png);
                }
                return 0;
            }
            catch (Exception e) { Console.Error.WriteLine(e); return 1; }
        }
        int port = 4242;
        if (args.Length > 0 && !(args.Length == 2 && args[0] == "--port" && int.TryParse(args[1], out port) && port is >= 1024 and <= 65535)) return 2;
        using var single = new Mutex(true, @"Local\Nexus.Dot." + port, out var first);
        if (!first) return 0;
        using var client = new Client(port);
        Application.Run(new DotWindow(client));
        return 0;
    }
    // N'envoie rien si le serveur ne porte pas le nom aléatoire du banc d'essai.
    private static async Task VerifyIntegration(int port)
    {
        var fixture = Environment.GetEnvironmentVariable("DOT_QA_NAME");
        if (string.IsNullOrEmpty(fixture) || !fixture.StartsWith("Essai-") || fixture.Length < 16) throw new Exception();
        using var qa = new Client(port);
        using var deadline = new CancellationTokenSource(35000);
        var token = deadline.Token;
        var status = await qa.Status("", token);
        if (status.Version != 4 || status.Name != fixture || !status.Voice) throw new Exception();
        await qa.Warm(token);
        var voice = await qa.Speak("Bonjour, comment tu t’appelles ?", token);
        var text = await qa.Listen(SimulatedMicrophone(voice), token);
        if (!text.Contains("comment tu", StringComparison.OrdinalIgnoreCase)) throw new Exception("Transcription");
        var reply = await qa.Ask(Guid.NewGuid().ToString(), text, true, _ => { }, token);
        if (reply.Status != "done" || reply.Speech.Length == 0) throw new Exception();
        if ((await qa.Speak(reply.Speech.First(), token)).Length < 44) throw new Exception();
    }
    // Entrée entièrement synthétique de Piper vers le même détecteur que celui du micro.
    private static byte[] SimulatedMicrophone(byte[] wav)
    {
        int start = wav.AsSpan().IndexOf("data"u8) + 8;
        int rate = BitConverter.ToInt32(wav, 24);
        if (start < 44 || rate < 16000 || BitConverter.ToUInt16(wav, 22) != 1 || BitConverter.ToUInt16(wav, 34) != 16)
            throw new InvalidDataException("Métadonnées WAV");
        var gate = new Gate();
        byte[]? packet = null;
        gate.Captured = data => packet = data;
        var block = new byte[640];
        int phase = 0, sum = 0, size = 0, pos = 0;
        for (int i = start; i + 1 < wav.Length && packet == null; i += 2)
        {
            sum += BitConverter.ToInt16(wav, i); size++; phase += 16000;
            if (phase < rate) continue;
            BitConverter.TryWriteBytes(block.AsSpan(pos, 2), (short)(sum / size)); pos += 2;
            if (pos == block.Length) { gate.Feed(block, false); pos = 0; block = new byte[640]; }
            sum = size = 0; phase -= rate;
        }
        if (pos != 0 && packet == null) gate.Feed(block, false);
        for (int n = 0; n < 36 && packet == null; n++) gate.Feed(new byte[640], false);
        return packet ?? throw new Exception("Fin de parole absente");
    }
    private sealed class MockServer : HttpMessageHandler
    {
        public int Requests;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage req, CancellationToken token)
        {
            if (req.RequestUri!.Host != "127.0.0.1" || req.RequestUri.Port != 4242 || req.Method != HttpMethod.Post) throw new Exception("URL");
            var body = await req.Content!.ReadFromJsonAsync<JsonElement>(cancellationToken: token);
            var op = body.GetProperty("op").GetString();
            Requests++;
            object value = op switch
            {
                "status" => new { version = 4, name = "Dot", voice = true },
                "listen" => new { text = "Bonjour" },
                "ask" => new { id = "test" },
                "poll" when Requests == 4 => new { status = "running", lead = "Phrase de test." },
                "poll" => new { status = "done", reply = "Phrase de test. Suite.", speech = new[] { "Phrase de test.", "Suite." }, tail = new[] { "Suite." } },
                _ => new { ok = true }
            };
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = JsonContent.Create(value) };
        }
    }
    private static async Task Verify()
    {
        if (!DotWindow.Holding(_ => true)) throw new Exception("Raccourci inactif");
        foreach (var released in new[] { Keys.ControlKey, Keys.Menu, Keys.Space })
            if (DotWindow.Holding(key => key != released)) throw new Exception("Raccourci maintenu");
        int count = 0, size = 0;
        var gate = new Gate { Captured = b => { count++; size = b.Length; } };
        var blank = new byte[640]; var loud = Enumerable.Repeat((byte)64, 640).ToArray();
        for (int i = 0; i < 80; i++) gate.Feed(blank, false);
        gate.Feed(loud, false);
        for (int i = 0; i < 50; i++) gate.Feed(blank, false);
        if (count != 0) throw new Exception("Silence");
        for (int i = 0; i < 15; i++) gate.Feed(loud, false);
        for (int i = 0; i < 29; i++) gate.Feed(blank, false);
        if (count != 1 || size < 15 * 640) throw new Exception("Fin de phrase");
        gate.Reset();
        for (int i = 0; i < 12; i++) gate.Feed(loud, true);
        gate.Finish(); if (count != 2 || size != 12 * 640) throw new Exception("Raccourci");
        var handler = new MockServer();
        using var stub = new Client(4242, handler);
        if ((await stub.Status("", default)).Version != 4) throw new Exception("Version");
        var text = await stub.Listen(blank, default);
        var lead = "";
        var reply = await stub.Ask("test", text, true, r => lead = r.Lead, default);
        if (lead != "Phrase de test." || reply.Tail.Single() != "Suite." || handler.Requests != 5) throw new Exception("Flux");
    }
}
