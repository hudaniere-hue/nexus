import Foundation
import XCTest
import SwiftUI
import UIKit
import UserNotifications
@testable import Dot

private let host = "https://pc.exemple.ts.net"
private let chunk = Data(repeating: 3, count: 640)

final class FormatTests: XCTestCase {
    func testAdresseHTTPSSeulement() throws {
        XCTAssertEqual(try DotClient.origin(" \nHTTPS://PC.ExemPle.ts.net:443/ ").absoluteString, host)
        XCTAssertEqual(try DotClient.origin("https://pc-1.mon-reseau.ts.net").host, "pc-1.mon-reseau.ts.net")
        for value in ["", "http://pc.exemple.ts.net", "https://exemple.ts.net",
                      "https://pc.exemple.ts.net.exemple.org", "https://localhost",
                      "https://a" + "@pc.exemple.ts.net", "https://-pc.exemple.ts.net",
                      "https://pc-.exemple.ts.net", "https://a.b.c.ts.net",
                      "https://рc.exemple.ts.net", "https://%70c.exemple.ts.net",
                      "https://pc..ts.net", host + "#/dot", host + "?", host + ":4242",
                      host + "/api", host + "/../", host + "/#secret", host + "\\",
                      host + "\n\(host)"] {
            XCTAssertThrowsError(try DotClient.origin(value), "Adresse à refuser \(value)")
        }
    }

    func testRedirectionRefuseeSansEnvoyerLaRequete() throws {
        let session = URLSession(configuration: .ephemeral)
        defer { session.invalidateAndCancel() }
        let source = try XCTUnwrap(URL(string: host))
        let task = session.dataTask(with: source)
        let redirect = try XCTUnwrap(HTTPURLResponse(url: source, statusCode: 307,
            httpVersion: nil, headerFields: nil))
        let target = try XCTUnwrap(URL(string: "https://exemple.invalid/"))
        var called = false
        BlockRedirect().urlSession(session, task: task, willPerformHTTPRedirection: redirect,
                                   newRequest: URLRequest(url: target)) { result in
            called = true
            XCTAssertNil(result)
        }
        XCTAssertTrue(called)
        XCTAssertEqual(task.state, .suspended)
    }

    func testContratRestreintEtTrenteSecondesSousLaLimiteHTTP() throws {
        let client = try DotClient(host)
        let status = try client.makeRequest("companion", ["op": "status"])
        XCTAssertEqual(status.url?.absoluteString, host + "/api/dot/companion")
        XCTAssertEqual(status.httpMethod, "POST")
        XCTAssertEqual(status.timeoutInterval, 8)
        XCTAssertEqual(status.value(forHTTPHeaderField: "Content-Type"), "application/json")
        for (route, op) in [("../settings", "status"), ("voice", "ask"), ("companion", "engine"),
                            ("companion", "speak"), ("voice", "poll"), ("push", "subscribe")] {
            XCTAssertThrowsError(try client.makeRequest(route, ["op": op]))
        }
        let pcm = Data(repeating: 0xff, count: 960_000).base64EncodedString()
        let audio = try client.makeRequest("voice", ["op": "listen", "pcm": pcm, "fast": true])
        let raw = try XCTUnwrap(audio.httpBody)
        XCTAssertEqual(audio.url?.absoluteString, host + "/api/dot/voice")
        XCTAssertLessThan(raw.count, 1_500_000)
        let dict = try XCTUnwrap(try JSONSerialization.jsonObject(with: raw) as? [String: Any])
        XCTAssertEqual(dict["pcm"] as? String, pcm)
        XCTAssertEqual(dict["fast"] as? Bool, true)
    }

    func testHorairesRappels() throws {
        let date = Date(timeIntervalSince1970: 1_700_000_000)
        let ms = date.timeIntervalSince1970 * 1000
        let upcoming = Due(id: "rdv", at: ms + 604_800_000)
        let past = Due(id: "hier", at: ms - 1)
        XCTAssertEqual(try Due.checked([past, upcoming], now: date).map(\.id), ["rdv"])
        XCTAssertTrue(try Due.checked([], now: date).isEmpty)
        XCTAssertThrowsError(try Due.checked(nil, now: date))
        XCTAssertThrowsError(try Due.checked([upcoming, upcoming], now: date))
        XCTAssertThrowsError(try Due.checked([Due(id: "", at: ms + 1)], now: date))
        XCTAssertThrowsError(try Due.checked([Due(id: "x", at: .nan)], now: date))
        XCTAssertThrowsError(try Due.checked([Due(id: "x", at: ms + 604_800_001)], now: date))
        let many = (1...33).map { Due(id: String($0), at: ms + 10_000) }
        XCTAssertThrowsError(try Due.checked(many, now: date))
        XCTAssertEqual(try Due.checked(Array(many.prefix(32)), now: date).count, 32)
    }

    func testSilenceBruitCourtEtEntreesInvalides() {
        var gate = VoiceSegmenter()
        for rate in [0.0, .nan, .infinity, 7000] {
            XCTAssertNil(gate.consume([1, 0], rate: rate))
        }
        XCTAssertNil(gate.consume(Array(repeating: .nan, count: 16_000), rate: 16_000))
        XCTAssertNil(gate.consume(Array(repeating: 0.6, count: 4 * 320), rate: 16_000))
        XCTAssertNil(gate.consume(Array(repeating: 0, count: 100 * 320), rate: 16_000))
    }

    func testReechantillonnageEtDelaiDeFinDeParole() throws {
        for rate in [8000, 16000, 44100, 48000] {
            var gate = VoiceSegmenter()
            let frame = rate / 50
            XCTAssertNil(gate.consume(Array(repeating: 0.5, count: frame * 10), rate: Double(rate)))
            XCTAssertNil(gate.consume(Array(repeating: 0, count: frame * 27), rate: Double(rate)))
            let pcm = try XCTUnwrap(gate.consume(Array(repeating: 0, count: frame), rate: Double(rate)))
            XCTAssertEqual(pcm.count, 38 * 640)
            XCTAssertEqual(Array(pcm.prefix(2)), [0xff, 0x3f])
            XCTAssertTrue(pcm.suffix(28 * 640).allSatisfy { $0 == 0 })
        }
    }

    func testLimiteDeTrenteSecondesPuisRearmement() throws {
        var gate = VoiceSegmenter()
        let second = Array(repeating: Float(0.7), count: 16_000)
        for _ in 1...29 { XCTAssertNil(gate.consume(second, rate: 16_000)) }
        XCTAssertEqual(gate.consume(second, rate: 16_000)?.count, 960_000)
        XCTAssertNil(gate.consume(second, rate: 16_000))
        XCTAssertEqual(gate.consume(Array(repeating: 0, count: 16_000), rate: 16_000)?.count, 78 * 640)
    }
}

// Doubles liés uniquement à DotTests. Aucune permission, requête ou lecture audio réelle.
@MainActor private final class Microphone: CallMicrophone {
    var allowed = true
    var started = 0
    var permissions = 0
    var isRunning = false
    var callback: Sentence?
    func permission() async -> Bool { permissions += 1; return allowed }
    func start() throws { started += 1; isRunning = true }
    func listen(_ callback: Sentence?) { self.callback = callback }
    func mute(_ muted: Bool) throws { callback = nil; isRunning = !muted }
    func stop() { callback = nil; isRunning = false }
}

@MainActor private final class Speaker: CallOutput {
    var played = 0
    var stops = 0
    func play(_ data: Data) async throws { played += 1 }
    func stop() { stops += 1 }
}

@MainActor private final class Service: DotService {
    var log: [String] = []
    var spoken: [String] = []
    var voices: [String] = []
    var ids: [String] = []
    var stopped: [String] = []
    var pause = false
    var voice = true
    var version = 4
    var delay = ""
    var action = ""
    var lastText = ""
    var heard = "Une phrase fictive."
    var invalidWav = false
    var wrongID = false
    var polling = 0
    var offline = false
    var losses = 0
    var reminders: [[String: Any]] = []

    func request(_ route: String, _ body: [String: Any]) async throws -> DotReply {
        let op = try XCTUnwrap(body["op"] as? String)
        XCTAssertEqual(route, ["speak", "warm", "listen"].contains(op) ? "voice" : "companion")
        log.append(op)
        if delay == op {
            // Le double retourne volontairement sa réponse même si la tâche a été annulée.
            try? await Task.sleep(nanoseconds: 5_000_000_000)
        }
        let id = body["id"] as? String ?? ""
        var result: [String: Any] = [:]
        switch op {
        case "status":
            if offline { losses += 1; throw URLError(.notConnectedToInternet) }
            result = ["version": version, "mode": "eco", "name": "Dot", "paused": pause, "voice": voice]
        case "warm":
            XCTAssertEqual(body["fast"] as? Bool, true)
        case "reminders":
            result = ["reminders": reminders]
        case "listen":
            XCTAssertEqual(body["fast"] as? Bool, true)
            XCTAssertEqual(body["pcm"] as? String, chunk.base64EncodedString())
            result = ["text": heard]
        case "ask":
            XCTAssertNotNil(UUID(uuidString: id))
            ids.append(id)
            lastText = body["text"] as? String ?? ""
            polling = 0
            if !action.isEmpty { result = ["handled": true, "action": action, "reply": ""] }
            else { result = ["id": id] }
        case "poll":
            XCTAssertEqual(ids.last, id)
            polling += 1
            result = ["id": wrongID ? "inattendu" : id, "model": "Essai", "lead": "Bonjour.",
                      "status": polling == 1 ? "running" : "done", "reply": "Bonjour. Deux.",
                      "speech": ["Bonjour.", "Deux."], "tail": ["Deux."]]
        case "speak":
            spoken.append(try XCTUnwrap(body["text"] as? String))
            voices.append(try XCTUnwrap(body["voice"] as? String))
            let data = Data("RIFF0000WAVE".utf8) + Data(repeating: 0, count: 40)
            result = ["wav": invalidWav ? "incorrect" : data.base64EncodedString()]
        case "stop":
            stopped.append(id)
        default:
            XCTFail("Opération inattendue \(op)")
        }
        return try JSONDecoder().decode(DotReply.self, from: JSONSerialization.data(withJSONObject: result))
    }
}

@MainActor private func until(_ condition: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
    let end = ContinuousClock.now.advanced(by: .seconds(4))
    while !condition() {
        if ContinuousClock.now > end {
            XCTFail("État attendu non atteint", file: file, line: line)
            throw DotProblem("Délai du test dépassé.")
        }
        try await Task.sleep(nanoseconds: 5_000_000)
    }
}

@MainActor private final class Alerts: ReminderCenter {
    var permission = true
    var authorizationCalls = 0
    var addCalls = 0
    var failAt = 0
    var pending: Set<String> = ["ailleurs"]
    var shown: Set<String> = ["ailleurs", "nexus.dot.ancienne"]
    var received: [UNNotificationRequest] = []
    func allow() async throws -> Bool { authorizationCalls += 1; return permission }
    func pendingIDs() async -> Set<String> { pending }
    func shownIDs() async -> Set<String> { shown }
    func add(_ request: UNNotificationRequest) async throws {
        addCalls += 1
        if addCalls == failAt { throw DotProblem("Alerte refusée") }
        received.append(request)
        pending.insert(request.identifier)
    }
    func cancel(_ ids: Set<String>) { pending.subtract(ids) }
    func clear(_ ids: Set<String>) { shown.subtract(ids) }
}

@MainActor private final class Lab {
    let service = Service()
    let mic = Microphone()
    let speaker = Speaker()
    let alerts = Alerts()
    let defaults = UserDefaults(suiteName: "tests.dot." + UUID().uuidString)!
    let call: PhoneCall

    init(interval: UInt64 = 8_000_000_000) {
        let service = self.service
        call = PhoneCall(input: mic, output: speaker, makeClient: { _ in service },
                         defaults: defaults, heartbeat: interval, alerts: alerts)
    }

    func connect() async throws {
        call.connect(host)
        try await until { !self.call.working }
        XCTAssertTrue(call.connected)
        XCTAssertEqual(mic.permissions, 0)
        XCTAssertEqual(mic.started, 0)
    }

    func start() async throws {
        try await connect()
        call.call()
        try await until { self.call.running && !self.call.working }
        XCTAssertNotNil(mic.callback)
        XCTAssertTrue(mic.isRunning)
    }
}

final class CallTests: XCTestCase {
    #if targetEnvironment(simulator)
    @MainActor func testEcransDuSimulateurSurDonneesFictives() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        defer { window.isHidden = true; window.rootViewController = nil }
        let content = DotView(call: lab.call, address: "")
            .environment(\.locale, Locale(identifier: "fr_FR"))
            .environment(\.scenePhase, .active)
        window.rootViewController = UIHostingController(rootView: content)
        window.isHidden = false
        let capture: @MainActor (String, UIUserInterfaceStyle) async throws -> Void = { name, style in
            window.overrideUserInterfaceStyle = style
            try await Task.sleep(nanoseconds: 450_000_000)
            window.layoutIfNeeded()
            XCTAssertGreaterThan(window.bounds.height, 400)
            let renderer = UIGraphicsImageRenderer(bounds: window.bounds)
            let picture = renderer.pngData { _ in
                XCTAssertTrue(window.drawHierarchy(in: window.bounds, afterScreenUpdates: true))
            }
            XCTAssertGreaterThan(picture.count, 10_000)
            let item = XCTAttachment(data: picture, uniformTypeIdentifier: "public.png")
            item.name = name + ".png"
            item.lifetime = .keepAlways
            self.add(item)
        }
        try await capture("accueil", .light)
        try await capture("nuit", .dark)
        try await lab.start()
        lab.mic.callback?(chunk)
        try await until { !lab.call.working }
        try await capture("appel", .dark)
        lab.call.toggleMute()
        try await capture("muet", .light)
    }
    #endif

    @MainActor func testCopieVolontaireAnonymeEtRetraitHorsConnexion() async throws {
        let lab = Lab()
        try await lab.connect()
        XCTAssertEqual(lab.alerts.authorizationCalls, 0)
        let at = (Date().timeIntervalSince1970 + 7200) * 1000
        lab.service.reminders = [["id": "libelle-cache", "at": at, "text": "contenu à ignorer"]]
        await lab.call.syncReminders(remove: false)
        XCTAssertEqual(lab.alerts.received.count, 1)
        let request = try XCTUnwrap(lab.alerts.received.first)
        XCTAssertFalse(request.identifier.contains("libelle-cache"))
        XCTAssertEqual(request.content.title, "Dot")
        XCTAssertEqual(request.content.body, "Un rappel est prévu dans NEXUS.")
        XCTAssertTrue(request.content.userInfo.isEmpty)
        let trigger = try XCTUnwrap(request.trigger as? UNTimeIntervalNotificationTrigger)
        XCTAssertFalse(trigger.repeats)
        XCTAssertEqual(trigger.timeInterval, 7200, accuracy: 10)
        await lab.call.syncReminders(remove: false)
        XCTAssertEqual(lab.alerts.received.count, 1, "Pas de doublon après une deuxième copie")
        lab.service.reminders = [["id": "libelle-cache", "at": at + 3600000]]
        await lab.call.syncReminders(remove: false)
        XCTAssertEqual(lab.alerts.pending.count, 2)
        XCTAssertFalse(lab.alerts.pending.contains(request.identifier))
        lab.call.disconnect()
        let before = lab.service.log
        await lab.call.syncReminders(remove: true)
        XCTAssertEqual(lab.alerts.pending, ["ailleurs"])
        XCTAssertEqual(lab.alerts.shown, ["ailleurs"])
        XCTAssertEqual(lab.service.log, before)
    }

    @MainActor func testEchecDeCopieConserveLesAnciensRappels() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.connect()
        lab.alerts.pending.insert("nexus.dot.avant")
        let before = lab.alerts.pending
        let at = (Date().timeIntervalSince1970 + 7200) * 1000
        lab.service.reminders = [["id": "a", "at": at], ["id": "b", "at": at]]
        lab.alerts.permission = false
        await lab.call.syncReminders(remove: false)
        XCTAssertEqual(lab.alerts.pending, before)
        XCTAssertEqual(lab.alerts.addCalls, 0)
        lab.alerts.permission = true
        lab.alerts.failAt = 2
        await lab.call.syncReminders(remove: false)
        XCTAssertEqual(lab.alerts.pending, before)
        XCTAssertEqual(lab.call.notice, "Alerte refusée")
        lab.service.reminders = []
        await lab.call.syncReminders(remove: false)
        XCTAssertEqual(lab.alerts.pending, ["ailleurs"])
        XCTAssertEqual(lab.alerts.authorizationCalls, 2)
    }

    @MainActor func testConnexionEtTexteSansMicroPuisOubli() async throws {
        let lab = Lab()
        try await lab.connect()
        XCTAssertEqual(lab.defaults.string(forKey: "nexus.home"), host)
        XCTAssertEqual(lab.call.mode, "eco")
        lab.call.ask("  ")
        lab.call.ask(String(repeating: "🙂", count: 1751))
        lab.call.ask("", pcm: chunk)
        XCTAssertFalse(lab.call.working)
        lab.call.ask(" Question fictive. ")
        try await until { !lab.call.working }
        XCTAssertEqual(lab.service.lastText, "Question fictive.")
        XCTAssertEqual(lab.call.answer, "Bonjour. Deux.")
        XCTAssertEqual(lab.call.model, "Essai")
        XCTAssertEqual(lab.mic.permissions, 0)
        XCTAssertEqual(lab.speaker.played, 0)
        lab.call.disconnect()
        XCTAssertNil(lab.defaults.string(forKey: "nexus.home"))
        XCTAssertTrue(lab.call.question.isEmpty && lab.call.answer.isEmpty && lab.call.model.isEmpty)
    }

    @MainActor func testConnexionRefuseeEtPasDeMemorisation() async throws {
        let lab = Lab()
        lab.service.version = 3
        lab.call.connect(host)
        try await until { !lab.call.working }
        XCTAssertFalse(lab.call.connected)
        XCTAssertNil(lab.defaults.string(forKey: "nexus.home"))
        lab.service.version = 4
        lab.service.pause = true
        lab.call.connect(host)
        try await until { !lab.call.working }
        XCTAssertFalse(lab.call.connected)
        XCTAssertEqual(lab.mic.permissions, 0)
    }

    @MainActor func testRefusDuMicroEtVoixAbsentes() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.connect()
        lab.mic.allowed = false
        lab.call.call()
        try await until { !lab.call.working }
        XCTAssertFalse(lab.call.running)
        XCTAssertFalse(lab.call.warning.isEmpty)
        lab.mic.allowed = true
        lab.service.voice = false
        lab.call.call()
        try await until { !lab.call.working }
        XCTAssertFalse(lab.call.running)
        XCTAssertEqual(lab.mic.started, 0)
        XCTAssertFalse(lab.service.log.contains("warm"))
    }

    @MainActor func testArrierePlanPendantPreparationAnnuleSansOuverture() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.connect()
        lab.service.delay = "warm"
        lab.call.call()
        try await until { lab.service.log.contains("warm") }
        lab.call.enteredBackground()
        try await Task.sleep(nanoseconds: 40_000_000)
        XCTAssertEqual(lab.mic.started, 0)
        XCTAssertFalse(lab.call.running || lab.call.preparing || lab.call.working)
        XCTAssertFalse(lab.call.warning.isEmpty)
    }

    @MainActor func testDeuxToursApresEvenementArrierePlanSansRepeterLeDebut() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.start()
        lab.call.enteredBackground()
        for voice in ["siwis", "tom"] {
            lab.call.voice = voice
            let send = try XCTUnwrap(lab.mic.callback)
            send(chunk)
            send(chunk)
            try await until { !lab.call.working }
            XCTAssertTrue(lab.call.running)
            XCTAssertNotNil(lab.mic.callback)
        }
        XCTAssertEqual(lab.service.spoken, ["Bonjour.", "Deux.", "Bonjour.", "Deux."])
        XCTAssertEqual(lab.service.voices, ["siwis", "siwis", "tom", "tom"])
        XCTAssertEqual(Set(lab.service.ids).count, 2)
        XCTAssertEqual(lab.speaker.played, 4)
        XCTAssertEqual(lab.mic.started, 1)
        lab.call.hangUp()
        XCTAssertFalse(lab.mic.isRunning)
        XCTAssertNil(lab.mic.callback)
    }

    @MainActor func testMuetAnnuleLaTranscriptionEtIgnoreLesTramesAnciennes() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.start()
        lab.service.delay = "listen"
        let stale = try XCTUnwrap(lab.mic.callback)
        stale(chunk)
        try await until { lab.service.log.contains("listen") }
        lab.call.toggleMute()
        XCTAssertTrue(lab.call.muted)
        XCTAssertFalse(lab.mic.isRunning)
        stale(chunk)
        lab.call.toggleMute()
        stale(chunk)
        try await Task.sleep(nanoseconds: 40_000_000)
        XCTAssertTrue(lab.mic.isRunning)
        XCTAssertFalse(lab.call.working)
        XCTAssertEqual(lab.service.log.filter { $0 == "listen" }.count, 1)
        XCTAssertTrue(lab.service.ids.isEmpty)
    }

    @MainActor func testInterruptionEtPasDeRepriseSpontanee() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.start()
        let stale = try XCTUnwrap(lab.mic.callback)
        lab.call.interrupt("Casque retiré")
        stale(chunk)
        lab.call.enteredBackground()
        try await Task.sleep(nanoseconds: 40_000_000)
        XCTAssertFalse(lab.mic.isRunning || lab.call.running)
        XCTAssertEqual(lab.call.warning, "Casque retiré")
        XCTAssertEqual(lab.mic.started, 1)
        XCTAssertFalse(lab.service.log.contains("listen"))
    }

    @MainActor func testCouperUneReponseStoppeUneFoisEtRearme() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.start()
        lab.service.delay = "poll"
        lab.call.ask("Essai")
        try await until { lab.service.log.contains("poll") }
        lab.call.cut()
        try await until { !lab.service.stopped.isEmpty }
        XCTAssertEqual(lab.service.stopped, lab.service.ids)
        XCTAssertTrue(lab.call.running)
        XCTAssertEqual(lab.speaker.played, 0)
        XCTAssertTrue(lab.call.answer.isEmpty)
        XCTAssertNotNil(lab.mic.callback)
    }

    @MainActor func testSilenceEtCommandesDAppel() async throws {
        let lab = Lab()
        defer { lab.call.disconnect() }
        try await lab.start()
        lab.service.heard = "  "
        lab.mic.callback?(chunk)
        try await until { !lab.call.working }
        XCTAssertTrue(lab.service.ids.isEmpty)
        lab.service.heard = "Coupe le micro."
        lab.service.action = "mute"
        lab.mic.callback?(chunk)
        try await until { !lab.call.working }
        XCTAssertTrue(lab.call.muted)
        XCTAssertFalse(lab.mic.isRunning)
        lab.call.toggleMute()
        lab.service.action = "end"
        lab.mic.callback?(chunk)
        try await until { !lab.call.working }
        XCTAssertFalse(lab.mic.isRunning || lab.call.running)
        XCTAssertTrue(lab.service.stopped.isEmpty)
    }

    @MainActor func testDeuxPertesDeReseauArretentLeMicro() async throws {
        let lab = Lab(interval: 10_000_000)
        defer { lab.call.disconnect() }
        try await lab.start()
        lab.service.offline = true
        try await until { !lab.call.running }
        XCTAssertEqual(lab.service.losses, 2)
        XCTAssertFalse(lab.mic.isRunning)
        XCTAssertFalse(lab.call.warning.isEmpty)
    }

    @MainActor func testPauseDuPCFermeLAppel() async throws {
        let lab = Lab(interval: 10_000_000)
        defer { lab.call.disconnect() }
        try await lab.start()
        lab.service.pause = true
        try await until { !lab.call.running }
        XCTAssertFalse(lab.mic.isRunning)
        XCTAssertFalse(lab.call.warning.isEmpty)
    }

    @MainActor func testRefusDAudioEtDeTourInattendus() async throws {
        for invalidAudio in [true, false] {
            let lab = Lab()
            defer { lab.call.disconnect() }
            try await lab.start()
            lab.service.invalidWav = invalidAudio
            lab.service.wrongID = !invalidAudio
            lab.mic.callback?(chunk)
            try await until { !lab.call.working }
            XCTAssertFalse(lab.mic.isRunning || lab.call.running)
            XCTAssertEqual(lab.speaker.played, 0)
            XCTAssertFalse(lab.call.warning.isEmpty)
        }
    }
}
