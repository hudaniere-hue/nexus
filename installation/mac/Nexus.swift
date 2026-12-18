import AppKit
import ServiceManagement

// L'application est le parent d'un seul serveur local. Aucun arrêt par nom de processus.
final class Nexus: NSObject, NSApplicationDelegate {
    private let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    private let files = FileManager.default
    private let resources = Bundle.main.resourceURL!
    private let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        .appendingPathComponent("NEXUS Mac", isDirectory: true)
    private var data: URL { support.appendingPathComponent("data", isDirectory: true) }
    private var log: URL { support.appendingPathComponent("lancement.log") }
    private var server: Process?
    private var install: Process?
    private var isClosing = false
    private let port: Int = {
        let args = CommandLine.arguments
        guard let i = args.firstIndex(of: "--port") else { return 4242 }
        guard i + 1 < args.count, let n = Int(args[i + 1]), (1024...65535).contains(n) else {
            fputs("Port invalide. Utilise --port 4250.\n", stderr)
            exit(2)
        }
        return n
    }()

    func applicationDidFinishLaunching(_ note: Notification) {
        item.button?.title = "NEXUS"
        updateMenu()
        do {
            try files.createDirectory(at: data, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            if !files.fileExists(atPath: log.path) {
                guard files.createFile(atPath: log.path, contents: nil, attributes: [.posixPermissions: 0o600]) else {
                    throw CocoaError(.fileWriteUnknown)
                }
            }
            try start()
        } catch { failure(error.localizedDescription) }
    }

    private func process(_ args: [String]) throws -> Process {
        let task = Process()
        let root = resources.appendingPathComponent("nexus")
        task.currentDirectoryURL = root
        task.executableURL = Bundle.main.executableURL!.deletingLastPathComponent().appendingPathComponent("node")
        task.arguments = args
        var env = ProcessInfo.processInfo.environment
        for key in Array(env.keys) where key.hasPrefix("NEXUS_") || key.hasPrefix("T3CODE_") ||
              ["NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS"].contains(key) { env.removeValue(forKey: key) }
        env["NEXUS_DATA_DIR"] = data.path
        env["NEXUS_PORT"] = String(port)
        env["NEXUS_MAC_BUNDLE"] = "1"
        if let root = UserDefaults.standard.string(forKey: "driveRoot") { env["NEXUS_GDRIVE_ROOT"] = root }
        task.environment = env
        let stream = try FileHandle(forWritingTo: log)
        try stream.seekToEnd()
        task.standardOutput = stream
        task.standardError = stream
        task.standardInput = FileHandle.nullDevice
        return task
    }

    private func start() throws {
        var args = ["installation/lancer-mac.mjs"]
        if CommandLine.arguments.contains("--sans-navigateur") { args.append("--sans-navigateur") }
        let task = try process(args)
        server = task
        task.terminationHandler = { [weak self] task in
            DispatchQueue.main.async {
                guard let self, !self.isClosing, self.server === task else { return }
                self.server = nil
                if task.terminationStatus == 0 { NSApp.terminate(nil) }
                else { self.failure("Le serveur n’a pas pu démarrer ou s’est arrêté. Vérifie le port \(self.port) et le journal de lancement.") }
            }
        }
        try task.run()
    }

    private func updateMenu() {
        let menu = NSMenu()
        func add(_ name: String, _ selector: Selector, _ key: String = "") -> NSMenuItem {
            let option = NSMenuItem(title: name, action: selector, keyEquivalent: key)
            option.target = self
            menu.addItem(option)
            return option
        }
        _ = add("Ouvrir NEXUS", #selector(openPage), "o")
        _ = add("Guide de démarrage", #selector(guide))
        menu.addItem(.separator())
        if install == nil { _ = add("Installer l’Atelier T3…", #selector(installT3)) }
        else { menu.addItem(withTitle: "Installation de T3 en cours…", action: nil, keyEquivalent: "") }
        _ = add("Choisir le dossier NEXUS de Drive…", #selector(chooseDrive))
        let auto = add("Ouvrir à la connexion", #selector(login))
        auto.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(.separator())
        _ = add("Données de ce Mac", #selector(showData))
        _ = add("Journal de lancement", #selector(showLog))
        _ = add("Quitter NEXUS…", #selector(quit), "q")
        item.menu = menu
    }

    @objc private func openPage() {
        guard server?.isRunning == true else { return }
        NSWorkspace.shared.open(URL(string: "http://127.0.0.1:\(port)/")!)
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        openPage()
        return true
    }
    @objc private func guide() { NSWorkspace.shared.open(resources.appendingPathComponent("Demarrage.txt")) }
    @objc private func showData() { NSWorkspace.shared.open(data) }
    @objc private func showLog() { NSWorkspace.shared.open(log) }

    @discardableResult private func ask(_ title: String, _ detail: String, _ button: String = "OK", cancel: Bool = false) -> Bool {
        NSApp.activate(ignoringOtherApps: true)
        let dialog = NSAlert()
        dialog.messageText = title
        dialog.informativeText = detail
        dialog.addButton(withTitle: button)
        if cancel { dialog.addButton(withTitle: "Annuler") }
        return dialog.runModal() == .alertFirstButtonReturn
    }

    private func failure(_ text: String) {
        if ask("Lancement de NEXUS", text, "Voir le journal", cancel: true) { showLog() }
        isClosing = true
        NSApp.terminate(nil)
    }

    @objc private func chooseDrive() {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        panel.message = "Choisis le dossier NEXUS du compte Google Drive voulu. Les échanges Drive y seront déposés après redémarrage."
        NSApp.activate(ignoringOtherApps: true)
        if panel.runModal() == .OK, let url = panel.url {
            guard url.lastPathComponent == "NEXUS" else {
                ask("Sélectionne le dossier NEXUS", "Crée un dossier NEXUS dans ton Drive pour isoler les échanges.")
                return
            }
            UserDefaults.standard.set(url.path, forKey: "driveRoot")
            ask("Dossier enregistré", "Le nouveau dossier sera utilisé au prochain démarrage.")
        }
    }

    @objc private func login() {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() }
            else {
                try SMAppService.mainApp.register()
                if SMAppService.mainApp.status == .requiresApproval { SMAppService.openSystemSettingsLoginItems() }
            }
        } catch { ask("Ouverture à la connexion", "Place NEXUS dans Applications puis utilise les réglages Ouverture de macOS si nécessaire.\n" + error.localizedDescription) }
        updateMenu()
    }

    @objc private func installT3() {
        guard install == nil else { return }
        guard ask("Installer l’Atelier T3 Code 0.1.16 ?", "Option facultative sous licence MIT. Environ 168 Mo seront téléchargés depuis GitHub et vérifiés. Prévois 500 Mo sur le disque. Tes comptes restent à connecter dans T3.", "Télécharger", cancel: true) else { return }
        do {
            let task = try process(["installation/t3-mac.mjs", "--oui"])
            task.terminationHandler = { [weak self] child in
                DispatchQueue.main.async {
                    guard let self else { return }
                    self.install = nil
                    self.updateMenu()
                    if child.terminationStatus == 0 { self.ask("Atelier T3 installé", "Termine les travaux en cours puis quitte et rouvre NEXUS.") }
                    else if self.ask("Installation interrompue", "NEXUS reste disponible.", "Voir le journal", cancel: true) { self.showLog() }
                }
            }
            try task.run()
            install = task
            updateMenu()
        } catch { ask("Installation impossible", error.localizedDescription) }
    }

    @objc private func quit() { NSApp.terminate(nil) }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if isClosing { return .terminateNow }
        if install?.isRunning == true {
            ask("Installation de T3 en cours", "Attends sa fin avant de quitter NEXUS.")
            return .terminateCancel
        }
        if server?.isRunning == true && !ask("Quitter NEXUS ?", "Cela arrête ce serveur local et peut interrompre les demandes en cours. L’Atelier T3 reste indépendant.", "Quitter", cancel: true) { return .terminateCancel }
        isClosing = true
        if let server, server.isRunning { server.terminate() }
        return .terminateNow
    }
}

let app = NSApplication.shared
let delegate = Nexus()
app.setActivationPolicy(.accessory)
app.delegate = delegate
app.run()
