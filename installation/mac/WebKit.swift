// Exercice WebKit sur un profil éphémère, sans compte ni navigation extérieure.
import AppKit
import WebKit

guard ProcessInfo.processInfo.environment["GITHUB_ACTIONS"] == "true" else { exit(2) }
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let config = WKWebViewConfiguration()
config.websiteDataStore = .nonPersistent()
let view = WKWebView(frame: NSRect(x: 0, y: 0, width: 1280, height: 900), configuration: config)
view.load(URLRequest(url: URL(string: "http://127.0.0.1:46280/#/projets")!))
let limit = Date().addingTimeInterval(35)
let check = """
(() => {
  const button = document.querySelector('#btn-add-project');
  if (!button) return 'attente';
  button.click();
  const field = document.querySelector('#np-path');
  if (!document.querySelector('#np-pick')) return 'sélecteur';
  if (!field || !field.placeholder.includes('/Users/')) return 'chemin';
  const edit = document.querySelector('#np-edit');
  if (!edit || ![...edit.options].some(o => o.value === 'none')) return 'droits';
  document.querySelector('#generic-modal [data-close-modal]').click();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true }));
  return document.querySelector('#palette-modal:not(.hidden)') ? 'ok' : 'palette';
})()
"""
var checking = false
let timer = Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
    if Date() > limit { print("WebKit : la vue Projets n’est pas apparue."); exit(1) }
    guard !checking else { return }
    checking = true
    view.evaluateJavaScript(check) { result, error in
        checking = false
        if let error { print(error.localizedDescription); exit(1) }
        guard let value = result as? String, value != "attente" else { return }
        guard value == "ok" else { print("WebKit : échec \(value)"); exit(1) }
        print("WebKit : Projets, ajout, lecture seule et palette ⌘K vérifiés.")
        exit(0)
    }
}
app.run()
