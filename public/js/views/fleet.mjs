import { localToolsCheck } from '../node-agents.mjs';
import { api } from '../api.mjs';
import { hydrateIcons } from '../icons.mjs';
import { escapeHtml } from '../markdown.mjs';

function renderTailscaleSection(ts, ui) {
  if (ts === undefined || ui.tailscaleLoading) {
    return `
      <div class="empty-state">
        Interrogation du réseau Tailscale local en cours…
      </div>
    `;
  }

  if (!ts.available) {
    return `
      <div class="empty-state" style="text-align:left">
        <div class="flex-between">
          <strong>Tailscale non détecté ou arrêté</strong>
          <span class="badge badge-danger">Indisponible</span>
        </div>
        <p class="muted" style="margin:0.45rem 0 0;font-size:0.8rem">
          Détail : <code>${escapeHtml(ts.error || 'Vérifie que Tailscale est bien connecté sur ce PC.')}</code>
        </p>
      </div>
    `;
  }

  const onlineCount = (ts.peers || []).filter((p) => p.online).length;
  const userDraft = ui.tailscaleSshUser !== undefined ? ui.tailscaleSshUser : (ts.defaultUser || '');

  return `
    <div class="list-row" style="background:rgba(167,139,250,0.08);border-color:rgba(167,139,250,0.28);flex-wrap:wrap">
      <div class="flex-gap">
        <span class="dot dot-ok"></span>
        <strong>Tailnet : ${escapeHtml(ts.tailnetName || 'Actif')}</strong>
        ${ts.self?.ipv4 ? `<span class="badge badge-violet">Ce PC : ${escapeHtml(ts.self.ipv4)}</span>` : ''}
      </div>
      <div class="flex-gap">
        <span class="badge badge-ok">${onlineCount} en ligne</span>
        <span class="badge badge-muted">${(ts.peers || []).length} appareil(s) distant(s)</span>
      </div>
    </div>

    ${ts.peers.length === 0 ? `
      <div class="empty-state">Aucun autre appareil trouvé sur ce Tailnet.</div>
    ` : `
      <div class="grid-2">
        ${ts.peers.map((p, idx) => {
          const targetOptions = [];
          if (p.ipv4) targetOptions.push({ val: p.ipv4, label: `${p.ipv4} (IP Tailscale directe)` });
          if (p.shortDns && p.shortDns !== p.ipv4) targetOptions.push({ val: p.shortDns, label: `${p.shortDns} (Nom court)` });
          if (p.dnsName && p.dnsName !== p.shortDns) targetOptions.push({ val: p.dnsName, label: `${p.dnsName} (MagicDNS)` });

          return `
            <div class="card" style="padding:0.95rem;background:var(--surface-sub);border-left:3px solid ${p.online ? 'var(--ok)' : 'var(--dim)'};display:grid;gap:0.65rem">
              <div class="flex-between">
                <div class="flex-gap">
                  <span class="dot ${p.online ? 'dot-ok' : 'dot-muted'}"></span>
                  <strong style="font-size:0.98rem">${escapeHtml(p.hostName)}</strong>
                  <span class="badge ${p.isMobile ? 'badge-muted' : 'badge-violet'}">${escapeHtml(p.osLabel)}</span>
                </div>
                <span class="badge ${p.online ? 'badge-ok' : 'badge-muted'}">${escapeHtml(p.connectionMode)}</span>
              </div>

              <div class="mono muted" style="font-size:0.76rem;display:flex;gap:0.75rem;flex-wrap:wrap">
                ${p.ipv4 ? `<span>IP : <strong>${escapeHtml(p.ipv4)}</strong></span>` : ''}
                ${p.dnsName ? `<span>DNS : ${escapeHtml(p.dnsName)}</span>` : ''}
                ${!p.online && p.lastSeen ? `<span>Vu : ${new Date(p.lastSeen).toLocaleString('fr-FR')}</span>` : ''}
              </div>

              ${p.alreadyAdded ? `
                <div class="flex-between" style="padding-top:0.25rem;border-top:1px solid var(--line)">
                  <span class="badge badge-ok">Déjà dans la flotte ✓</span>
                  <span class="muted" style="font-size:0.75rem">Prêt dans la liste ci-dessus</span>
                </div>
              ` : `
                <div style="display:grid;gap:0.5rem;padding-top:0.45rem;border-top:1px solid var(--line)">
                  <div class="form-row">
                    <div class="field">
                      <label for="ts-user-${idx}">Utilisateur SSH</label>
                      <input type="text" id="ts-user-${idx}" data-ts-user-input value="${escapeHtml(userDraft)}" placeholder="Ex: moi (vide si alias)">
                    </div>
                    <div class="field">
                      <label for="ts-target-${idx}">Adresse cible</label>
                      <select id="ts-target-${idx}">
                        ${targetOptions.map((o) => `<option value="${escapeHtml(o.val)}">${escapeHtml(o.label)}</option>`).join('')}
                      </select>
                    </div>
                  </div>
                  <div class="flex-between">
                    <span class="muted" style="font-size:0.73rem">OS configuré : <strong>${p.remoteOs === 'windows' ? 'Windows (PowerShell)' : 'Linux / macOS (Bash)'}</strong></span>
                    <button
                      class="btn btn-violet btn-sm"
                      type="button"
                      data-import-ts="${idx}"
                      data-ts-name="${escapeHtml(p.hostName)}"
                      data-ts-os="${escapeHtml(p.remoteOs)}"
                    >
                      <span class="icon-slot" data-icon="plus"></span> Importer &amp; Tester
                    </button>
                  </div>
                </div>
              `}
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;
}

export function renderFleet(container, ctx) {
  const { state, ui, notify, refreshState, openNewNodeModal } = ctx;
  const { nodes, env } = state;

  if (ctx.activeView() !== 'fleet') return;
  const redraw = () => {
    if (ctx.activeView() === 'fleet') renderFleet(container, ctx);
  };
  const loadTailscale = async () => {
    const query = ui.tailscaleRequest = Symbol();
    ui.tailscaleLoading = true;
    redraw();
    try {
      const result = await api.getTailscalePeers();
      if (ui.tailscaleRequest === query) ui.tailscaleData = result;
    } catch (err) {
      if (ui.tailscaleRequest === query) ui.tailscaleData = { available: false, error: err.message, peers: [] };
    } finally {
      if (ui.tailscaleRequest === query) {
        ui.tailscaleLoading = false;
        redraw();
      }
    }
  };

  if (ui.tailscaleData === undefined && !ui.tailscaleLoading) {
    loadTailscale();
    return;
  }

  container.innerHTML = `
    <section class="card ux-fleet" style="display:grid;gap:0.9rem">
      <div class="card-header" style="margin-bottom:0">
        <div>
          <h2 class="card-title"><span class="icon-slot" data-icon="server"></span> Machines actives dans NEXUS (${nodes.length})</h2>
          <p class="muted" style="margin:0.2rem 0 0;font-size:0.82rem">
            Ces machines apparaissent dans les sélecteurs de <strong>Missions</strong> et de l’<strong>Arène Duel &amp; Relais</strong>.
          </p>
        </div>
        <button class="btn btn-violet btn-sm" type="button" id="btn-add-node">
          <span class="icon-slot" data-icon="plus"></span> Ajouter manuellement
        </button>
      </div>

      <div class="grid-2">
        ${nodes.map((n) => {
          const check = n.type === 'ssh' ? n.lastCheck : localToolsCheck(env);
          return `
            <div class="card" style="background:var(--surface-sub);border-top:3px solid ${n.type === 'ssh' ? 'var(--violet)' : 'var(--cyan)'};display:grid;gap:0.65rem;min-width:0;overflow:hidden">
              <div class="flex-between" style="flex-wrap:wrap;gap:.45rem">
                <div class="flex-gap" style="min-width:0">
                  <span class="badge ${n.type === 'ssh' ? 'badge-violet' : 'badge-cyan'}">${n.type === 'ssh' ? 'SSH DISTANT' : 'LOCAL'}</span>
                  <strong style="font-size:1rem">${escapeHtml(n.name)}</strong>
                </div>
                <div class="flex-gap">
                  ${n.type === 'ssh'
                    ? `<button class="btn btn-ghost btn-sm" type="button" data-test-node="${escapeHtml(n.id)}">Tester SSH</button>`
                    : `<button class="btn btn-ghost btn-sm" type="button" id="check-local-tools" ${ui.localChecking ? 'disabled' : ''}>${ui.localChecking ? 'Vérification…' : 'Revérifier les outils'}</button>`}
                  ${n.id !== 'local' ? `<button class="btn btn-danger btn-sm" type="button" data-del-node="${escapeHtml(n.id)}">Supprimer</button>` : ''}
                </div>
              </div>

              <div class="list-stack" style="font-size:0.8rem">
                ${n.type === 'ssh'
                  ? `<div><span class="muted">Cible SSH :</span> <code class="mono">${escapeHtml(n.sshAlias)}</code> · OS : <strong>${escapeHtml(n.remoteOs)}</strong></div>`
                  : `<div><span class="muted">Station :</span> <strong>${escapeHtml(env.host)}</strong>${env.cpu ? ' · ' + escapeHtml(env.cpu) : ''}</div>`
                }
                ${n.defaultCwd ? `<div><span class="muted">Dossier par défaut :</span> <code class="mono">${escapeHtml(n.defaultCwd)}</code></div>` : ''}
                ${n.notes ? `<div class="muted">${escapeHtml(n.notes)}</div>` : ''}
              </div>

              ${check ? `
                <div class="list-row" style="padding:0.5rem 0.7rem;flex-wrap:wrap;min-width:0">
                  <div class="flex-gap" style="min-width:0;flex:1 1 220px;align-items:flex-start">
                    <span class="dot ${n.type === 'ssh' ? (check.ok ? 'dot-ok' : 'dot-err') : (check.tools.agy && check.tools.claude ? 'dot-ok' : 'dot-warn')}" style="margin-top:0.35rem;flex-shrink:0"></span>
                    <span style="font-size:0.78rem;word-break:break-word;overflow-wrap:anywhere;min-width:0">${escapeHtml(String(check.message || '').slice(0, 180))}${String(check.message || '').length > 180 ? '…' : ''}</span>
                  </div>
                  <div class="flex-gap">
                    <span class="badge ${check.tools?.agy ? 'badge-cyan' : 'badge-muted'}">agy ${check.tools?.agy ? '✓' : '✗'}</span>
                    <span class="badge ${check.tools?.claude ? 'badge-amber' : 'badge-muted'}">claude ${check.tools?.claude ? '✓' : '✗'}</span>
                    ${typeof check.session === 'boolean'
                      ? `<span class="badge ${check.session ? 'badge-cyan' : 'badge-muted'}" title="Gemini (agy) a besoin d’une session Windows ouverte sur ce PC pour retrouver ta connexion Google">session ${check.session ? '✓' : '✗'}</span>`
                      : ''}
                  </div>
                </div>
              ` : ''}
            </div>
          `;
        }).join('')}
      </div>
    </section>

    <section class="card ux-fleet" style="display:grid;gap:0.9rem">
      <div class="card-header" style="margin-bottom:0">
        <div>
          <h2 class="card-title"><span class="icon-slot" data-icon="radar"></span> Radar Tailscale · détection automatique</h2>
          <p class="muted" style="margin:0.2rem 0 0;font-size:0.82rem">
            Détecte automatiquement ton portable et les autres appareils de ton réseau Tailscale local pour les importer en 1 clic.
          </p>
        </div>
        <button class="btn btn-ghost btn-sm" type="button" id="btn-refresh-tailscale" ${ui.tailscaleLoading ? 'disabled' : ''}>
          <span class="icon-slot" data-icon="refresh"></span> ${ui.tailscaleLoading ? 'Scan…' : 'Rafraîchir Tailscale'}
        </button>
      </div>

      ${renderTailscaleSection(ui.tailscaleData, ui)}
    </section>

    <section class="card ux-fleet">
      <div class="card-header">
        <h2 class="card-title"><span class="icon-slot" data-icon="shield"></span> Fonctionnement du pont SSH</h2>
      </div>
      <div class="grid-2">
        <div>
          <p style="margin-top:0">NEXUS réutilise directement <code>C:\\WINDOWS\\System32\\OpenSSH\\ssh.exe</code> en mode non interactif (<code>BatchMode=yes</code>) avec encodage Base64 UTF-8 :</p>
          <ul style="padding-left:1.2rem;margin:0;display:grid;gap:0.35rem;color:var(--muted)">
            <li>Si tu utilises Tailscale SSH ou une clé SSH sans mot de passe (ou chargée dans <code>ssh-agent</code>), le bouton <strong>Importer &amp; Tester</strong> valide instantanément <code>agy</code> et <code>claude</code> sur ton portable.</li>
            <li>Si tu as déjà créé un alias personnalisé dans ton <code>~/.ssh/config</code> (avec un port ou une clé dédiée), clique sur <strong>Ajouter manuellement</strong> et saisis simplement le nom de cet alias.</li>
            <li>NEXUS ne lit jamais le contenu de tes clés privées dans <code>.ssh</code>.</li>
          </ul>
        </div>
        <div class="cmd-preview" style="align-self:center"># Vérification équivalente dans PowerShell :
tailscale status
ssh -o BatchMode=yes moi@100.x.y.z "claude --version"
ssh -o BatchMode=yes moi@100.x.y.z "agy --version"</div>
      </div>
    </section>
  `;

  hydrateIcons(container);

  container.querySelector('#btn-add-node')?.addEventListener('click', () => openNewNodeModal());
  container.querySelector('#btn-refresh-tailscale')?.addEventListener('click', loadTailscale);

  container.querySelectorAll('[data-ts-user-input]').forEach((inp) => {
    inp.addEventListener('input', (e) => {
      ui.tailscaleSshUser = e.target.value;
    });
  });

  container.querySelectorAll('[data-import-ts]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const idx = btn.getAttribute('data-import-ts');
      const hostName = btn.getAttribute('data-ts-name');
      const remoteOs = btn.getAttribute('data-ts-os');
      const userVal = container.querySelector(`#ts-user-${idx}`)?.value.trim() || '';
      const targetVal = container.querySelector(`#ts-target-${idx}`)?.value.trim() || '';

      if (!targetVal) {
        notify('Adresse Tailscale manquante pour cet appareil.', 'err');
        return;
      }

      const sshAlias = userVal ? `${userVal}@${targetVal}` : targetVal;
      btn.disabled = true;
      btn.textContent = 'Import & test…';

      try {
        const created = await api.createNode({
          name: `${hostName} (Tailscale)`,
          sshAlias,
          remoteOs,
          defaultCwd: '',
          notes: `Importé automatiquement depuis Tailscale (${targetVal})`,
        });

        notify(`"${hostName}" ajouté ! Test de liaison SSH en cours…`, 'info');
        const checkRes = await api.testNode(created.id);
        notify(
          checkRes.test.ok
            ? `Connexion SSH réussie vers ${hostName} (${checkRes.test.latencyMs} ms) !`
            : `Nœud ajouté, mais le test SSH a répondu : ${checkRes.test.message}`,
          checkRes.test.ok ? 'ok' : 'err',
        );

        await refreshState({silent:true});
        await loadTailscale();
      } catch (err) {
        notify(err.message, 'err');
        btn.disabled = false;
        btn.textContent = 'Importer & Tester';
      }
    });
  });

  container.querySelector('#check-local-tools')?.addEventListener('click', () => ctx.recheckTools());

  container.querySelectorAll('[data-test-node]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-test-node');
      btn.disabled = true;
      btn.textContent = 'Test…';
      try {
        const res = await api.testNode(id);
        notify(res.test.message, res.test.ok ? 'ok' : 'err');
        await refreshState({silent:true});
        redraw();
      } catch (err) {
        notify(err.message, 'err');
        btn.disabled = false;
        btn.textContent = 'Tester SSH';
      }
    });
  });

  container.querySelectorAll('[data-del-node]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-del-node');
      const node = nodes.find(n=>n.id===id);
      if (!node || !confirm(`Retirer « ${node.name || id} » des machines de NEXUS ? Les fichiers de cette machine restent en place.`)) return;
      btn.disabled = true;
      try {
        await api.deleteNode(id);
        notify('Machine retirée de NEXUS.', 'info');
        await refreshState({silent:true});
        if (ctx.activeView() === 'fleet') await loadTailscale();
      } catch (error) {
        notify(error.message, 'err');
      } finally { btn.disabled = false; }
    });
  });
}
