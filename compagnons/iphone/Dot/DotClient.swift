import Foundation

struct Due: Decodable {
    let id: String
    let at: Double

    // Une mauvaise réponse ne doit jamais effacer les échéances déjà copiées.
    static func checked(_ items: [Due]?, now: Date = Date()) throws -> [Due] {
        guard let items, items.count <= 32, Set(items.map(\.id)).count == items.count,
              items.allSatisfy({ !$0.id.isEmpty && $0.id.utf8.count <= 128 &&
                  $0.at.isFinite && $0.at / 1000 <= now.timeIntervalSince1970 + 7 * 86400 })
        else { throw DotProblem("Liste de rappels invalide. Vérifie aussi l’heure du PC.") }
        return items.filter { $0.at / 1000 > now.timeIntervalSince1970 }
    }
}

struct DotReply: Decodable {
    let id: String?
    let version: Int?
    let name: String?
    let mode: String?
    let paused: Bool?
    let voice: Bool?
    let text: String?
    let wav: String?
    let handled: Bool?
    let action: String?
    let status: String?
    let model: String?
    let reply: String?
    let lead: String?
    let speech: [String]?
    let tail: [String]?
    let problem: String?
    let error: String?
    let reminders: [Due]?
}

struct DotProblem: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

final class BlockRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask,
                    willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

protocol DotService: AnyObject {
    @MainActor func request(_ route: String, _ body: [String: Any]) async throws -> DotReply
}

@MainActor
extension DotService {
    func status() async throws -> DotReply {
        let result = try await request("companion", ["op": "status"])
        guard result.version == 4, result.paused == false else {
            throw DotProblem("Vérifie que Dot V4 est disponible et que la pause est levée sur le PC.")
        }
        return result
    }

    func speak(_ text: String, voice: String) async throws -> Data {
        let result = try await request("voice", ["op": "speak", "text": text, "voice": voice])
        guard let audio = result.wav.flatMap({ Data(base64Encoded: $0) }), audio.count > 44,
              audio.prefix(4) == Data("RIFF".utf8), audio[8..<12] == Data("WAVE".utf8) else {
            throw DotProblem("Réponse audio non reconnue.")
        }
        return audio
    }
}

final class DotClient: DotService {
    private let root: URL
    private let session: URLSession

    static func origin(_ address: String) throws -> URL {
        let cleaned = address.trimmingCharacters(in: .whitespacesAndNewlines)
        // Contrôler l'entrée brute avant toute normalisation implicite de Foundation.
        let label = #"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?"#
        let pattern = #"^https://\#(label)\.\#(label)\.ts\.net(?::443)?/?$"#
        guard cleaned.utf8.count <= 160, cleaned.utf8.allSatisfy({ $0 < 128 }),
              cleaned.lowercased().range(of: pattern, options: .regularExpression) != nil,
              let domain = URLComponents(string: cleaned)?.host?.lowercased(),
              let url = URL(string: "https://" + domain) else {
            throw DotProblem("Indique uniquement l’adresse HTTPS de ton PC Tailscale, sans chemin.")
        }
        return url
    }

    init(_ address: String) throws {
        root = try Self.origin(address).appendingPathComponent("api/dot", isDirectory: true)
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.waitsForConnectivity = false
        config.timeoutIntervalForRequest = 65
        config.timeoutIntervalForResource = 70
        session = URLSession(configuration: config, delegate: BlockRedirect(), delegateQueue: nil)
    }

    deinit { session.invalidateAndCancel() }

    func makeRequest(_ route: String, _ body: [String: Any]) throws -> URLRequest {
        let allowed = ["companion": ["status", "ask", "poll", "stop", "reminders"],
                       "voice": ["warm", "listen", "speak"]]
        guard let op = body["op"] as? String, allowed[route]?.contains(op) == true else {
            throw DotProblem("Opération non admise.")
        }
        var query = URLRequest(url: root.appendingPathComponent(route))
        query.httpMethod = "POST"
        // Ne pas garder le micro en attente d'une connexion perdue pendant un appel.
        if op == "status" || op == "stop" { query.timeoutInterval = 8 }
        query.setValue("application/json", forHTTPHeaderField: "Content-Type")
        // Les "/" en base64 ne doivent pas doubler de taille avant la limite du serveur.
        query.httpBody = try JSONSerialization.data(withJSONObject: body, options: .withoutEscapingSlashes)
        return query
    }

    nonisolated func request(_ route: String, _ body: [String: Any]) async throws -> DotReply {
        try Task.checkCancellation()
        let query = try makeRequest(route, body)
        let (bytes, response) = try await session.data(for: query)
        try Task.checkCancellation()
        guard let http = response as? HTTPURLResponse, http.url == query.url, bytes.count < 8_000_000,
              let value = try? JSONDecoder().decode(DotReply.self, from: bytes) else {
            throw DotProblem("Vérifie NEXUS, Tailscale et l’adresse du PC.")
        }
        guard http.statusCode == 200, value.error == nil else {
            throw DotProblem(value.error ?? "Accès refusé par NEXUS.")
        }
        return value
    }

}
