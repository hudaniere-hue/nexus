import SwiftUI
import AVFoundation
import Combine

@main
@MainActor
struct DotApp: App {
    var body: some Scene {
        WindowGroup { DotView() }
    }
}

@MainActor struct DotView: View {
    @StateObject private var call: PhoneCall
    @State private var address: String
    @State private var input = ""
    @State private var pendingSync = false
    @Environment(\.scenePhase) private var lifecycle
    @Environment(\.colorScheme) private var appearance
    @FocusState private var addressFocused: Bool

    init(call: PhoneCall? = nil, address: String? = nil) {
        _call = StateObject(wrappedValue: call ?? PhoneCall())
        _address = State(initialValue: address ?? UserDefaults.standard.string(forKey: "nexus.home") ?? "")
    }

    private var accent: Color {
        appearance == .dark ? Color(red: 0.72, green: 0.64, blue: 1) : Color(red: 0.34, green: 0.21, blue: 0.73)
    }

    private var mode: String {
        switch call.mode {
        case "eco": return "Économie · réponse sur le PC"
        case "hybrid": return "GPT + soutien local"
        case "cloud": return "Cloud"
        case "power": return "Performance"
        case "auto": return "Automatique"
        default: return "Discussion générale"
        }
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 18) {
                    head
                    if lifecycle == .active {
                        if call.connected { controls }
                        else { connection }
                        if !call.warning.isEmpty {
                            Label(call.warning, systemImage: "exclamationmark.triangle")
                                .foregroundStyle(.red).font(.callout).frame(maxWidth: .infinity, alignment: .leading)
                        }
                        if call.connected {
                            transcript
                            settings
                        }
                        if !call.running && !call.preparing { reminders }
                        if !call.running { version }
                    } else {
                        Label("Discussion masquée", systemImage: "lock.fill").foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: 560)
                .padding(.horizontal, 20).padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            }
            .scrollDismissesKeyboard(.interactively)
            .background(LinearGradient(colors: [accent.opacity(0.10), .clear],
                                       startPoint: .top, endPoint: .center)
                .background(Color(uiColor: .systemGroupedBackground)).ignoresSafeArea())
            .navigationTitle("NEXUS")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if call.connected && !call.running && !call.preparing && lifecycle == .active {
                    Button("Déconnecter") {
                        call.disconnect()
                        input = ""
                        address = ""
                    }.disabled(pendingSync)
                }
            }
        }
        .tint(accent)
        .onChange(of: lifecycle) { _, phase in
            if phase == .background { call.enteredBackground() }
        }
        .onReceive(audioEvents(AVAudioSession.mediaServicesWereResetNotification)) { _ in
            call.interrupt("Le service audio a redémarré. Relance l’appel.")
        }
        .onReceive(audioEvents(AVAudioSession.mediaServicesWereLostNotification)) { _ in
            call.interrupt("Le service audio est indisponible. Relance l’appel plus tard.")
        }
        .onReceive(audioEvents(AVAudioSession.interruptionNotification)) { info in
            if let kind = info.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
               kind == AVAudioSession.InterruptionType.began.rawValue {
                call.interrupt("Appel interrompu par iOS. Relance-le quand tu es disponible.")
            }
        }
        .onReceive(audioEvents(AVAudioSession.routeChangeNotification)) { info in
            if let reason = info.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
               reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue {
                call.interrupt("Périphérique déconnecté. L’appel est terminé.")
            }
        }
    }

    private func audioEvents(_ event: Notification.Name) -> some Publisher<Notification, Never> {
        NotificationCenter.default.publisher(for: event).receive(on: DispatchQueue.main)
    }

    private var head: some View {
        VStack(spacing: 8) {
            ZStack {
                Circle().fill(accent.opacity(0.1))
                Image("Orb").resizable().scaledToFit().clipShape(Circle()).padding(9)
                    .saturation(call.muted ? 0 : 1)
                    .shadow(color: accent.opacity(0.22), radius: 8, y: 5)
                if call.muted {
                    Image(systemName: "mic.slash.fill").foregroundStyle(.white)
                        .padding(9).background(.black, in: Circle()).offset(x: 32, y: 30)
                }
            }.frame(width: call.connected ? 98 : 118, height: call.connected ? 98 : 118).accessibilityHidden(true)
            Text(lifecycle == .active ? call.name : "Dot").font(.title.bold()).multilineTextAlignment(.center)
            HStack(spacing: 7) {
                if call.working { ProgressView().controlSize(.small) }
                else {
                    Image(systemName: call.running && !call.muted ? "mic.fill" : "mic.slash.fill")
                        .foregroundStyle(call.running && !call.muted ? Color.teal : Color.secondary)
                }
                Text(lifecycle == .active ? call.phase : (call.running && !call.muted ? "Micro ouvert" : "Micro fermé"))
            }.font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
            if call.connected && lifecycle == .active {
                Text(mode).font(.footnote.weight(.semibold)).foregroundStyle(accent)
                    .multilineTextAlignment(.center)
            }
        }
    }

    private var version: some View {
        let info = Bundle.main.infoDictionary
        let number = info?["CFBundleShortVersionString"] as? String ?? ""
        let build = info?["CFBundleVersion"] as? String ?? ""
        return Text("Dot \(number) · version \(build)").font(.caption).foregroundStyle(.secondary)
    }

    private func connect() {
        addressFocused = false
        call.connect(address)
    }

    private var connection: some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Relier ton PC", systemImage: "desktopcomputer").font(.headline)
            Text("Active Tailscale sur l’iPhone. Sur le PC, ouvre Dot et vérifie que l’accès distant est autorisé.")
                .font(.subheadline).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 6) {
                Text("Adresse HTTPS du PC").font(.footnote.weight(.medium))
                TextField("https://pc.reseau.ts.net", text: $address)
                    .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    .textFieldStyle(.roundedBorder).textContentType(.URL)
                    .focused($addressFocused).submitLabel(.go).onSubmit { connect() }
                    .accessibilityLabel("Adresse HTTPS du PC").privacySensitive()
                    .disabled(call.working || pendingSync)
            }
            Button(action: connect) {
                Text("Se connecter").frame(maxWidth: .infinity)
            }.buttonStyle(.borderedProminent).controlSize(.large)
                .disabled(address.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || call.working || pendingSync)
            Label("Seul le bouton Appeler ouvre le micro. Le PC traite le son et peut transmettre le texte au modèle choisi.",
                  systemImage: "lock.shield")
                .font(.footnote).foregroundStyle(.secondary)
        }.card()
    }

    private var controls: some View {
        VStack(spacing: 14) {
            if call.running {
                ViewThatFits(in: .horizontal) {
                    HStack { callButtons }.fixedSize(horizontal: true, vertical: false)
                    VStack { callButtons }
                }.controlSize(.large)
                Text("L’appel peut continuer écran verrouillé. Raccroche pour fermer le micro et la session audio.")
                    .font(.footnote).foregroundStyle(.secondary)
            } else if !call.preparing {
                Button { call.call() } label: {
                    Label("Appeler", systemImage: "phone.fill").frame(maxWidth: .infinity)
                }.buttonStyle(.borderedProminent).controlSize(.large).disabled(call.working || pendingSync)
                if !call.voiceAvailable {
                    Text("Voix indisponibles lors du dernier contrôle. Tu peux écrire ou réessayer l’appel.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
            }
            if call.working {
                Button { call.cut() } label: {
                    Label(call.preparing ? "Annuler l’appel" : "Interrompre", systemImage: "stop.fill")
                }.frame(minHeight: 44)
            }
        }
    }

    @ViewBuilder private var callButtons: some View {
        Button { call.toggleMute() } label: {
            Label(call.muted ? "Réactiver" : "Muet", systemImage: call.muted ? "mic.fill" : "mic.slash.fill")
        }.buttonStyle(.bordered)
        Button(role: .destructive) { call.hangUp() } label: {
            Label("Raccrocher", systemImage: "phone.down.fill")
        }.buttonStyle(.borderedProminent).tint(.red)
    }

    private var transcript: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(call.model.isEmpty ? "Discussion générale" : call.model)
                .font(.caption.bold()).foregroundStyle(accent)
            if lifecycle == .active {
                if !call.question.isEmpty { Text(call.question).foregroundStyle(.secondary) }
                if !call.answer.isEmpty { Text(call.answer).textSelection(.enabled) }
                HStack {
                    TextField("Écrire à Dot", text: $input, axis: .vertical)
                        .lineLimit(1...4).textFieldStyle(.roundedBorder)
                    Button {
                        call.ask(input)
                        input = ""
                    } label: { Image(systemName: "arrow.up.circle.fill").font(.title).frame(width: 44, height: 44) }
                    .disabled(call.working || input.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || input.utf16.count > 3500)
                    .accessibilityLabel("Envoyer")
                }
            } else { Text("Discussion masquée") }
        }.card().privacySensitive()
    }

    private var settings: some View {
        Picker("Voix sur le PC", selection: $call.voice) {
            Text("Siwis").tag("siwis")
            Text("Tom").tag("tom")
        }.pickerStyle(.segmented).disabled(call.working)
            .accessibilityLabel("Voix sur le PC")
    }

    private var reminders: some View {
        DisclosureGroup("Rappels sur cet iPhone") {
            VStack(alignment: .leading, spacing: 12) {
                Text("Copie uniquement les prochaines échéances non privées de la discussion générale, sans texte. Jusqu’à 32 rappels sur sept jours. Après un changement ou une pause sur le PC, synchronise à nouveau ou retire la copie.")
                    .font(.footnote).foregroundStyle(.secondary)
                if call.connected { Button("Synchroniser") { sync(false) } }
                Button("Retirer de cet iPhone", role: .destructive) { sync(true) }
                if !call.notice.isEmpty { Text(call.notice).font(.footnote) }
            }.padding(.top, 12).disabled(pendingSync)
        }.card()
    }

    private func sync(_ remove: Bool) {
        pendingSync = true
        Task {
            await call.syncReminders(remove: remove)
            pendingSync = false
        }
    }
}

private extension View {
    func card() -> some View {
        self.frame(maxWidth: .infinity, alignment: .leading).padding(18)
            .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 22))
    }
}
