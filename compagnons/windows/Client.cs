using System.Net.Http.Json;
using System.Text.Json;

namespace Nexus.Dot;

internal sealed record Response
{
    public int Version { get; init; }
    public string Name { get; init; } = "Dot";
    public string Text { get; init; } = "";
    public string Problem { get; init; } = "";
    public string Error { get; init; } = "";
    public string Lead { get; init; } = "";
    public string Reply { get; init; } = "";
    public string Notice { get; init; } = "";
    public string Wav { get; init; } = "";
    public string Mode { get; init; } = "";
    public string Model { get; init; } = "";
    public string Status { get; init; } = "";
    public string Action { get; init; } = "";
    public string[] Speech { get; init; } = [];
    public string[] Tail { get; init; } = [];
    public bool Handled { get; init; }
    public bool Paused { get; init; }
    public bool Voice { get; init; }
    public bool Economy { get; init; }
    public bool Quiet { get; init; }
}

// Aucun proxy, cookie, hôte configurable ou suivi de redirection. Seul le port local varie.
internal sealed class Client(int port, HttpMessageHandler? test = null) : IDisposable
{
    private readonly HttpClient http = new(test ?? new SocketsHttpHandler
    {
        AllowAutoRedirect = false,
        UseProxy = false,
        UseCookies = false,
        ConnectTimeout = TimeSpan.FromSeconds(4)
    })
    {
        BaseAddress = new Uri($"http://127.0.0.1:{port}/api/dot/"),
        Timeout = TimeSpan.FromSeconds(68),
        MaxResponseContentBufferSize = 8_000_000
    };

    private async Task<Response> Send(string route, object parameters, CancellationToken token)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, route) { Content = JsonContent.Create(parameters) };
        using var response = await http.SendAsync(request, token);
        var body = await response.Content.ReadFromJsonAsync<Response>(cancellationToken: token);
        if (!response.IsSuccessStatusCode || body == null || body.Error.Length > 0)
            throw new InvalidDataException(body?.Error is { Length: > 0 } error ? error : "Service NEXUS indisponible.");
        return body;
    }
    public Task<Response> Status(string known, CancellationToken token) =>
        Send("companion", new { op = "status", known }, token);
    public Task<Response> Engine(string mode, CancellationToken token) =>
        Send("companion", new { op = "engine", mode }, token);
    public Task<Response> Warm(CancellationToken token) =>
        Send("voice", new { op = "warm", fast = true, voice = "siwis" }, token);
    public async Task<string> Listen(byte[] samples, CancellationToken token) =>
        (await Send("voice", new { op = "listen", pcm = samples, fast = true }, token)).Text.Trim();
    public async Task<byte[]> Speak(string text, CancellationToken token)
    {
        var b = await Send("voice", new { op = "speak", voice = "siwis", text }, token);
        var bytes = Convert.FromBase64String(b.Wav);
        if (bytes.Length < 44 || !bytes.AsSpan(0, 4).SequenceEqual("RIFF"u8) || !bytes.AsSpan(8, 4).SequenceEqual("WAVE"u8))
            throw new InvalidDataException("Son reçu illisible.");
        return bytes;
    }
    public async Task Stop(string id)
    {
        using var deadline = new CancellationTokenSource(4000);
        try { await Send("companion", new { op = "stop", id }, deadline.Token); }
        catch { /* La demande a pu se terminer pendant la coupure. */ }
    }
    public async Task<Response> Ask(string id, string text, bool voice,
        Action<Response> progress, CancellationToken token)
    {
        var start = await Send("companion", new { op = "ask", id, text, voice }, token);
        if (start.Handled) return start;
        while (true)
        {
            token.ThrowIfCancellationRequested();
            var step = await Send("companion", new { op = "poll", id }, token);
            if (step.Status == "done") return step;
            if (step.Status != "running")
                throw new InvalidDataException(step.Problem.Length > 0 ? step.Problem : "Demande interrompue.");
            progress(step);
            await Task.Delay(150, token);
        }
    }
    public void Dispose() => http.Dispose();
}
