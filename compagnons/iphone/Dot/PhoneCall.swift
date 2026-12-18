import AVFoundation
import Foundation
import Combine
import UserNotifications
import CryptoKit

@MainActor
protocol ReminderCenter: AnyObject {
    func allow() async throws -> Bool
    func pendingIDs() async -> Set<String>
    func shownIDs() async -> Set<String>
    func add(_ request: UNNotificationRequest) async throws
    func cancel(_ ids: Set<String>)
    func clear(_ ids: Set<String>)
}

@MainActor
private final class LocalAlerts: ReminderCenter {
    private var center: UNUserNotificationCenter { .current() }
    func allow() async throws -> Bool {
        try await center.requestAuthorization(options: [.alert, .sound])
    }
    func pendingIDs() async -> Set<String> {
        let requests = await center.pendingNotificationRequests()
        return Set(requests.map(\.identifier))
    }
    func shownIDs() async -> Set<String> {
        let alerts = await center.deliveredNotifications()
        return Set(alerts.map { $0.request.identifier })
    }
    func add(_ request: UNNotificationRequest) async throws { try await center.add(request) }
    func cancel(_ ids: Set<String>) {
        if !ids.isEmpty { center.removePendingNotificationRequests(withIdentifiers: Array(ids)) }
    }
    func clear(_ ids: Set<String>) {
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: Array(ids)) }
    }
}

@MainActor
protocol CallOutput: AnyObject {
    func play(_ data: Data) async throws
    func stop()
}

@MainActor
final class AudioOutput: CallOutput {
    private var player: AVAudioPlayer?

    func play(_ data: Data) async throws {
        let sound = try AVAudioPlayer(data: data)
        player = sound
        defer { if player === sound { stop() } }
        guard sound.play() else { throw DotProblem("Lecture audio impossible.") }
        while sound.isPlaying { try await Task.sleep(nanoseconds: 45_000_000) }
        try Task.checkCancellation()
    }

    func stop() {
        player?.stop()
        player = nil
    }
}

@MainActor
final class PhoneCall: ObservableObject {
    @Published var connected = false
    @Published var running = false
    @Published var muted = false
    @Published var working = false
    @Published private(set) var preparing = false
    @Published private(set) var mode = ""
    @Published private(set) var voiceAvailable = false
    @Published var phase = "Micro fermé"
    @Published var name = "Dot"
    @Published var question = ""
    @Published var answer = ""
    @Published var model = ""
    @Published var warning = ""
    @Published var voice = "siwis"
    @Published var notice = ""

    private var client: DotService?
    private let makeClient: (String) throws -> DotService
    private let input: CallMicrophone
    private let output: CallOutput
    private let defaults: UserDefaults
    private let heartbeat: UInt64
    private let alerts: ReminderCenter
    private var synchronizing = false
    private var listening = UUID()
    private var transcribing = false
    private var operation: Task<Void, Never>?
    private var heart: Task<Void, Never>?
    private var pending: String?
    private var revision = UUID()
    private var session = UUID()

    init(input: CallMicrophone? = nil, output: CallOutput? = nil,
         makeClient: @escaping (String) throws -> DotService = { try DotClient($0) },
         defaults: UserDefaults = .standard, heartbeat: UInt64 = 8_000_000_000,
         alerts: ReminderCenter? = nil) {
        self.input = input ?? AudioInput()
        self.output = output ?? AudioOutput()
        self.makeClient = makeClient
        self.defaults = defaults
        self.heartbeat = heartbeat
        self.alerts = alerts ?? LocalAlerts()
    }

    private func update(_ status: DotReply) {
        name = status.name ?? "Dot"
        mode = status.mode ?? ""
        voiceAvailable = status.voice == true
    }

    func connect(_ address: String) {
        guard !running && !working else { return }
        warning = ""
        notice = ""
        connected = false
        client = nil
        working = true
        phase = "Connexion à NEXUS…"
        let turn = UUID()
        revision = turn
        operation = Task {
            defer { if turn == revision { working = false; phase = "Micro fermé" } }
            do {
                try Task.checkCancellation()
                let origin = try DotClient.origin(address).absoluteString
                let next = try makeClient(origin)
                let response = try await next.status()
                try Task.checkCancellation()
                guard turn == revision else { return }
                self.client = next
                update(response)
                connected = true
                defaults.set(origin, forKey: "nexus.home")
            } catch { if turn == revision { warning = error.localizedDescription } }
        }
    }

    func disconnect() {
        hangUp()
        connected = false
        client = nil
        question = ""
        answer = ""
        model = ""
        notice = ""
        name = "Dot"
        mode = ""
        voiceAvailable = false
        warning = ""
        defaults.removeObject(forKey: "nexus.home")
    }

    func call() {
        guard !working && !running, let client else { return }
        working = true
        preparing = true
        warning = ""
        let callID = UUID()
        session = callID
        let turn = UUID()
        revision = turn
        phase = "Préparation de l’appel…"
        operation = Task {
            do {
                try Task.checkCancellation()
                let authorized = await input.permission()
                try Task.checkCancellation()
                guard authorized else { throw DotProblem("Autorise le microphone dans les réglages de l’iPhone.") }
                let status = try await client.status()
                try Task.checkCancellation()
                guard revision == turn, session == callID else { return }
                update(status)
                guard voiceAvailable else { throw DotProblem("Voix indisponibles sur le PC.") }
                _ = try await client.request("voice", ["op":"warm", "voice":voice, "fast":true])
                try Task.checkCancellation()
                guard revision == turn, session == callID else { return }
                try input.start()
                running = true
                preparing = false
                muted = false
                listenAgain()
                monitor(client, callID)
            } catch {
                if revision == turn { hangUp(); warning = error.localizedDescription }
            }
        }
    }

    private func monitor(_ service: DotService, _ callID: UUID) {
        heart?.cancel()
        let interval = heartbeat
        heart = Task { [weak self] in
            var lost = 0
            while !Task.isCancelled {
                do {
                    try await Task.sleep(nanoseconds: interval)
                    guard let self, self.session == callID else { return }
                    guard self.muted || self.input.isRunning else {
                        self.interrupt("Le micro ne répond plus. Relance l’appel.")
                        return
                    }
                    let current = try await service.status()
                    guard !Task.isCancelled, self.session == callID else { return }
                    self.update(current)
                    guard current.voice == true else { throw DotProblem("Voix indisponibles sur le PC.") }
                    lost = 0
                } catch {
                    guard !Task.isCancelled, self?.session == callID else { return }
                    lost += 1
                    if lost >= 2 || error is DotProblem {
                        self?.interrupt("Appel arrêté. Vérifie le réseau et la disponibilité de Dot.")
                        return
                    }
                }
            }
        }
    }

    private func listenAgain() {
        working = false
        pending = nil
        transcribing = false
        guard running && !muted else {
            phase = running ? "Micro coupé" : "Micro fermé"
            return
        }
        let token = UUID()
        listening = token
        input.listen { [weak self] pcm in
            guard let self, self.listening == token, self.running, !self.muted, !self.working else { return }
            self.ask("", pcm: pcm)
        }
        phase = "Je t’écoute"
    }

    func toggleMute() {
        guard running else { return }
        do {
            listening = UUID()
            // Une transcription déjà envoyée peut finir côté PC mais ne doit pas créer de tour.
            try input.mute(!muted)
            muted.toggle()
            if muted && transcribing { abort(); working = false }
            if !working { listenAgain() }
        } catch { hangUp(); warning = "Impossible de réactiver le microphone." }
    }

    private func abort() {
        revision = UUID()
        listening = UUID()
        transcribing = false
        operation?.cancel()
        operation = nil
        output.stop()
        if let id = pending, let service = client {
            Task { _ = try? await service.request("companion", ["op":"stop","id":id]) }
        }
        pending = nil
    }

    func cut() {
        if preparing { hangUp(); return }
        abort()
        listenAgain()
    }

    func interrupt(_ reason: String) {
        guard running || preparing else { return }
        hangUp()
        warning = reason
    }

    func enteredBackground() {
        // Seul un appel déjà ouvert peut continuer verrouillé.
        if preparing { interrupt("Appel annulé avant l’ouverture du micro. Relance-le au premier plan.") }
    }

    func hangUp() {
        session = UUID()
        heart?.cancel()
        heart = nil
        abort()
        input.stop()
        preparing = false
        running = false
        working = false
        muted = false
        phase = "Micro fermé"
    }

    private func play(_ value: String, _ client: DotService, _ turn: UUID) async throws {
        if value.isEmpty { return }
        try Task.checkCancellation()
        guard turn == revision, running else { throw CancellationError() }
        let bytes = try await client.speak(value, voice: voice)
        try Task.checkCancellation()
        guard turn == revision, running else { throw CancellationError() }
        phase = name + " parle"
        try await output.play(bytes)
    }

    func ask(_ typed: String, pcm: Data? = nil) {
        guard let client, !working else { return }
        if let pcm {
            guard running, !muted, (6...960_000).contains(pcm.count), pcm.count.isMultiple(of: 2) else { return }
        } else {
            guard !typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  typed.utf16.count <= 3500 else { return }
        }
        let turn = UUID()
        revision = turn
        working = true
        warning = ""
        listening = UUID()
        input.listen(nil)
        transcribing = pcm != nil
        let aloud = running
        operation = Task {
            defer { if turn == revision { listenAgain() } }
            do {
                try Task.checkCancellation()
                var text = typed
                if let pcm {
                    phase = "Transcription sur le PC…"
                    let heard = try await client.request("voice", ["op":"listen","pcm":pcm.base64EncodedString(),"fast":true])
                    text = heard.text ?? ""
                }
                try Task.checkCancellation()
                transcribing = false
                text = text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !text.isEmpty, turn == revision else { return }
                guard text.utf16.count <= 3500 else { throw DotProblem("Demande trop longue. Essaie une phrase plus courte.") }
                let id = UUID().uuidString.lowercased()
                pending = id
                question = text
                model = ""
                answer = ""
                phase = "Réflexion…"
                let first = try await client.request("companion",["op":"ask","id":id,"text":text,"voice":aloud])
                guard turn == revision else { return }
                if first.handled == true {
                    pending = nil
                    if first.action == "end" { hangUp(); return }
                    if first.action == "mute" && !muted { toggleMute() }
                    answer = first.reply ?? ""
                    if aloud { try await play(answer,client,turn) }
                    return
                }
                guard first.id == id else { throw DotProblem("Réponse inattendue. Vérifie Dot sur le PC.") }
                let deadline = ContinuousClock.now.advanced(by: .seconds(270))
                var lead = ""
                while ContinuousClock.now < deadline {
                    try Task.checkCancellation()
                    let step = try await client.request("companion",["op":"poll","id":id])
                    guard turn == revision else { return }
                    guard step.id == id else { throw DotProblem("Réponse inattendue. Vérifie Dot sur le PC.") }
                    model = step.model ?? ""
                    answer = step.reply ?? ""
                    if step.status == "done" {
                        pending = nil
                        if aloud {
                            let parts = !lead.isEmpty && step.lead == lead ? step.tail : step.speech
                            for piece in parts ?? [] { try await play(piece,client,turn) }
                            try await Task.sleep(nanoseconds: 220_000_000)
                        }
                        return
                    }
                    guard step.status == "running" else { throw DotProblem(step.problem ?? "Demande interrompue.") }
                    if aloud && lead.isEmpty, let start = step.lead, !start.isEmpty {
                        lead = start
                        try await play(start,client,turn)
                    }
                    try await Task.sleep(nanoseconds: 180_000_000)
                }
                throw DotProblem("Délai dépassé. Vérifie la discussion avant de recommencer.")
            } catch {
                if turn == revision {
                    let message = error.localizedDescription
                    if running { hangUp() } else { cut() }
                    warning = message
                }
            }
        }
    }

    func syncReminders(remove: Bool) async {
        guard !synchronizing else { return }
        synchronizing = true
        defer { synchronizing = false }
        let prefix = "nexus.dot."
        if remove {
            let pending = await alerts.pendingIDs()
            alerts.cancel(pending.filter { $0.hasPrefix(prefix) })
            let shown = await alerts.shownIDs()
            alerts.clear(shown.filter { $0.hasPrefix(prefix) })
            notice = "Rappels retirés de cet iPhone."
            return
        }
        let origin = client
        var added: Set<String> = []
        do {
            guard let origin else { throw DotProblem("Connecte le PC avant de synchroniser les rappels.") }
            @MainActor func checkOrigin() throws {
                try Task.checkCancellation()
                guard origin === client else { throw DotProblem("Connexion modifiée. Synchronise à nouveau.") }
            }
            let result = try await origin.request("companion", ["op": "reminders"])
            try checkOrigin()
            let upcoming = try Due.checked(result.reminders)
            if !upcoming.isEmpty {
                guard try await alerts.allow() else { throw DotProblem("Notifications non autorisées.") }
            }
            let pending = await alerts.pendingIDs()
            let old = pending.filter { $0.hasPrefix(prefix) }
            var keep: Set<String> = []
            try checkOrigin()
            for due in upcoming {
                let delay = due.at / 1000 - Date().timeIntervalSince1970
                guard delay >= 1 else { continue }
                // Même échéance, même identifiant opaque. Un changement de date crée une nouvelle alerte.
                let stamp = Data("\(due.id)|\(due.at.bitPattern)".utf8)
                let id = prefix + Data(SHA256.hash(data: stamp)).base64EncodedString()
                keep.insert(id)
                if old.contains(id) { continue }
                let content = UNMutableNotificationContent()
                content.title = "Dot"
                content.body = "Un rappel est prévu dans NEXUS."
                content.sound = .default
                let trigger = UNTimeIntervalNotificationTrigger(timeInterval: delay, repeats: false)
                try await alerts.add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
                added.insert(id)
                try checkOrigin()
            }
            // Une erreur avant ce point laisse la copie précédente intacte.
            alerts.cancel(old.subtracting(keep))
            notice = "Échéances copiées sur cet iPhone · \(keep.count)"
        } catch {
            alerts.cancel(added)
            notice = error.localizedDescription
        }
    }
}
