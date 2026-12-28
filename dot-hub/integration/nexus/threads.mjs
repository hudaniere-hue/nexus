import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, hash, uid, fail, clean, redact, norm } from '../../src/core.mjs';
import { readOwn, replaceOwn } from './notebook.mjs';
import { armKey } from './validate-key.mjs';
import { addressesIn } from './mail.mjs';

const validId = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,119}$/;
const refOf = (f) => hash([f.projetId, f.id, f.runId]);
// Référence donnée par le veilleur pour le même tour.
const shortRef = (f) =>
  createHash('sha256')
    .update(f.id + '|' + f.runId)
    .digest('hex')
    .slice(0, 12);
// Un tour achevé peut rester ouvert sans aucune demande structurée.
const completed = (f) =>
  f.statut === 'completed' &&
  !!f.runId &&
  !f.enCours &&
  !f.attend &&
  !f.accord &&
  !f.question &&
  !f.clos &&
  !f.reporte &&
  !f.range &&
  !f.echec &&
  !f.archived;
const guard = (f) =>
  hash([
    refOf(f),
    f.titre,
    f.provider,
    f.modele,
    f.statut,
    f.enCours,
    f.attend,
    f.question,
    f.accord,
    f.attend || completed(f) ? f.maj : null,
  ]);
const allowed = (f) =>
  !f.accord && ((f.attend && f.question) || (f.enCours && !f.attend && !f.question) || completed(f));
const stale = 'Le fil a changé ou n’est plus disponible. Refais le point avant de répondre.';
const approval = 'Oui, envoie';
const consent = (s) => /^oui[\s,]+envoie[.! ]*$/iu.test(s.trim());

// La vue NEXUS distingue question et permission mais ne livre pas le libellé.
// Sélectionner uniquement la question ouverte du tour et ses options textuelles.
export function pendingQuestion(home, f) {
  let db;
  try {
    db = new DatabaseSync(join(home, 'userdata', 'statev2.sqlite'), { readOnly: true, timeout: 500 });
    const matches = db
      .prepare(
        `SELECT r.runtime_request_id AS id,
      json_extract(i.payload_json,'$.questions') AS questions
      FROM orchestration_v2_projection_runtime_requests r
      JOIN orchestration_v2_projection_turn_items i ON i.thread_id=r.thread_id
      AND i.node_id=r.node_id AND i.provider_turn_id=r.provider_turn_id
      AND json_extract(i.payload_json,'$.requestId')=r.runtime_request_id
      WHERE r.thread_id=? AND i.run_id=? AND r.kind='user_input'
      AND r.status='pending' AND r.resolved_at IS NULL AND i.type='user_input_request' LIMIT 2`,
      )
      .all(f.id, f.runId);
    if (matches.length !== 1) return null;
    const questions = JSON.parse(matches[0].questions);
    if (
      !Array.isArray(questions) ||
      !questions.length ||
      questions.some((q) => !q?.question || q.isSecret || q.secret)
    )
      return null;
    return { key: hash([matches[0].id, questions]), questions };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

/** Texte entier avec ses lignes, secrets masqués. Trop long, on garde la fin : c'est là que se trouve la demande. */
const whole = (value, max) => {
  const s = redact(String(value ?? '')).trim();
  return s.length > max ? '… ' + s.slice(-max) : s;
};
/** `direct` : la personne lit et écrit elle-même sur sa page, sans modèle entre elle et T3. Texte entier, sans filtre de style. */
export function threads(get, safe, delivery, { direct = false } = {}) {
  let seen, pending;
  function discard() {
    pending?.key?.stop();
    pending = null;
  }
  async function rows(includeIdle = false) {
    const data = await get('t3/fils?force=1');
    check(data.disponible === true && Array.isArray(data.fils), 'T3 indisponible sur ce Mac.');
    return data.fils.filter(
      (f) =>
        (includeIdle || (!f.clos && !f.archived && !f.echec && (f.enCours || f.attend || completed(f)))) &&
        typeof f.id === 'string' &&
        validId.test(f.id) &&
        f.projetId,
    );
  }
  function entry(f) {
    return {
      ref: refOf(f),
      projet: safe(f.projetNom, 90),
      titre: safe(f.titre, 130),
      agent: safe(f.modele || f.provider, 80),
      etat: f.accord
        ? 'approbation dans T3 uniquement'
        : f.question
          ? 'question'
          : f.attend
            ? 'attente à vérifier dans T3'
            : f.clos
              ? 'clos'
              : f.echec
                ? 'échec'
                : f.enCours
                  ? 'en cours'
                  : completed(f)
                    ? 'tour terminé · fil ouvert'
                    : 'inactif',
      reporte: !!f.reporte,
      maj: safe(f.maj, 40),
    };
  }
  function search(recherche) {
    const terms = norm(recherche).split(' ').filter(Boolean);
    check(terms.join('').length >= 2, 'Précise le titre ou le projet du fil.');
    return (f) => {
      const { titre, projet, agent } = entry(f);
      const info = norm([titre, projet, agent].join(' '));
      return terms.every((t) => info.includes(t));
    };
  }
  async function display({ ref, recherche }) {
    check(Boolean(ref) !== Boolean(recherche), 'Précise une référence ou une recherche.');
    const matches = (await rows(true)).filter(ref ? (f) => refOf(f) === ref : search(recherche));
    if (matches.length !== 1)
      return {
        ouverture: false,
        total: matches.length,
        choix: matches.slice(0, 8).map(entry),
        suite: 'Demande de préciser le fil avant de réessayer.',
      };
    const f = matches[0];
    if (seen?.ref !== refOf(f)) {
      discard();
      seen = null;
    }
    delivery.open(f.id);
    return { ouverture: true, statut: 'Affichage demandé dans NEXUS, sans envoi.', ...entry(f) };
  }
  async function active({ projet, filtre = 'tous', recherche } = {}) {
    const match = recherche ? search(recherche) : () => true;
    const hits = (await rows()).filter(
      (f) =>
        (!projet || f.projetId === projet) &&
        match(f) &&
        (filtre === 'tous' ||
          (filtre === 'attente' && f.attend) ||
          (filtre === 'en_cours' && f.enCours) ||
          (filtre === 'termines' && completed(f))),
    );
    return { total: hits.length, fils: hits.slice(0, 40).map(entry) };
  }
  async function find(ref) {
    const hits = (await rows()).filter((f) => refOf(f) === ref || shortRef(f) === ref);
    check(hits.length === 1 && hits[0].runId, stale);
    return hits[0];
  }
  async function progress({ ref }) {
    discard();
    seen = null;
    const before = await find(ref);
    const raw = await get('t3/fil?id=' + encodeURIComponent(before.id));
    const f = await find(ref);
    check(guard(before) === guard(f), stale);
    const messages = (raw.messages || [])
      .filter((m) => m.role === 'assistant' && m.runId === f.runId && typeof m.text === 'string')
      .map((m) =>
        direct ? whole(m.text, 12000) : safe(m.text.replace(/https?:\/\/\S+|file:\S+/gi, '[lien omis]'), 850),
      )
      .filter(Boolean)
      .slice(direct ? -1 : -2);
    const request = f.question && !f.accord ? delivery?.question?.(f) : null;
    const questions = (request?.questions || []).slice(0, 4).map((q) => ({
      texte: direct ? whole(q.question, 4000) : safe(q.question, 480),
      choix: Array.isArray(q.options)
        ? q.options.slice(0, 8).map((o) => (direct ? whole(o?.label, 600) : safe(o?.label, 140)))
        : [],
      ...(direct
        ? {
            details: (q.options || []).slice(0, 8).map((o) => whole(o?.description, 600)),
            plusieurs: q.multiSelect === true,
          }
        : {}),
    }));
    const readable = !completed(f) || (raw.statut === 'completed' && messages.length > 0);
    seen = readable
      ? { ref, guard: guard(f), request: request?.key, until: Date.now() + (direct ? 3600000 : 300000) }
      : null;
    return {
      ...entry(f),
      derniersMessagesAgent: messages,
      questions,
      reponsePossible:
        readable && !!delivery?.reply && allowed(f) && (!f.question || request?.questions.length === 1),
    };
  }
  async function target(ref) {
    check(delivery?.reply === true, 'Réponses T3 désactivées.');
    const { projects } = await get('state');
    const f = await find(ref);
    check(seen?.ref === ref && seen.until > Date.now() && seen.guard === guard(f), stale);
    check(allowed(f), 'Vérifie cette demande directement dans T3. Aucune approbation par Dot.');
    check(
      projects.some(
        (p) => p.id === f.projetId && (!p.nodeId || p.nodeId === 'local') && p.editPolicy !== 'none' && p.path,
      ),
      'Projet en lecture seule ou indisponible.',
    );
    if (f.question) {
      const request = delivery.question?.(f);
      check(
        request && request.key === seen.request && request.questions.length === 1,
        'Question modifiée, multiple ou indisponible. Réponds directement dans T3.',
      );
    }
    return f;
  }
  async function draft({ ref, texte }) {
    discard();
    // Écrit de sa main : seules la longueur et les commandes de terminal comptent.
    if (direct)
      check(
        typeof texte === 'string' &&
          texte.trim() &&
          texte.length <= 4000 &&
          !/[\0-\x08\x0b-\x1f\x7f]/.test(texte),
        'Écris de 1 à 4 000 caractères.',
      );
    else
      check(
        texte &&
          texte.length <= 600 &&
          clean(texte) === texte &&
          redact(texte) === texte &&
          safe(texte, 600) === texte &&
          !/\p{Cf}/u.test(texte),
        'Utilise une phrase simple de 600 caractères maximum, sans secret, lien privé ou pièce jointe.',
      );
    const session = delivery.proof('preparer', { ref, texte });
    const f = await target(ref);
    const brouillon = hash(uid());
    const d = (pending = { ref, texte, brouillon, session, until: Date.now() + 120000 });
    try {
      d.key = await delivery.arm?.(d, async () => {
        check(pending === d && d.until > Date.now(), stale);
        discard();
        return deliver(d);
      });
    } catch {}
    if (pending !== d) {
      d.key?.stop();
      throw fail(stale);
    }
    return {
      ...entry(f),
      brouillon,
      texte,
      mode: f.attend
        ? 'réponse à une question'
        : completed(f)
          ? 'nouveau tour sur le fil ouvert'
          : 'prochain tour',
      consigne: d.key
        ? 'Annonce le fil et relis intégralement le texte. Puis indique la touche ' +
          d.key.label +
          ' pour envoyer sous deux minutes, ou le message écrit « Oui, envoie ». La touche effectue directement l’envoi. Ne lance jamais dot_t3_confirmer après un appui ou un accord oral. Toute correction exige un nouveau brouillon.'
        : 'Relis mot pour mot le texte et précise le destinataire. Termine ton tour. Attends « ' +
          approval +
          ' » seul dans un nouveau message. En appel, demande de l’écrire dans ce même fil. Le contexte transmis par la voix ne vaut pas accord. Tout changement exige un nouveau brouillon.',
    };
  }
  async function confirm({ brouillon }) {
    const d = pending;
    discard();
    check(d && d.brouillon === brouillon && d.until > Date.now(), 'Brouillon absent, expiré ou déjà utilisé.');
    check(
      delivery.proof('confirmer', { brouillon }) === d.session,
      'Confirmation dans une autre conversation.',
    );
    return deliver(d);
  }
  async function deliver(d) {
    const before = await target(d.ref);
    await delivery.verify(before);
    const f = await target(d.ref);
    check(d.until > Date.now() && guard(f) === guard(before), stale);
    seen = null;
    await delivery.send(f, d.texte);
    let navigation = true;
    try {
      delivery.open(f.id);
    } catch {
      navigation = false;
    }
    return { statut: 'accepté par T3', navigation, ...entry(f) };
  }
  return {
    active,
    progress,
    display,
    draft,
    confirm,
    canView: !!delivery,
    canReply: !!delivery && delivery.reply === true,
  };
}

// Le Hub peut encapsuler l'appel MCP. Seuls le nom et les arguments de
// l'outil viennent de cette enveloppe, jamais la session ni l'accord.
const mailFields = ['ref', 'a', 'objet', 'texte'];
function t3Call(tool) {
  if (!tool || typeof tool.name !== 'string') return;
  const decode = (x) => {
    if (typeof x !== 'string') return x;
    try {
      return JSON.parse(x);
    } catch {
      return x;
    }
  };
  let name = tool.name,
    args = decode(tool.args);
  if (name === 'call_mcp_tool') {
    if (decode(args?.ServerName) !== 'dot-personnel') return;
    name = decode(args.ToolName);
    if (!/^dot_(?:t3_(?:preparer|confirmer)|mail_(?:preparer|envoyer))$/.test(name)) return;
    args = decode(args.Arguments);
    if (typeof args === 'string') args = decode(args);
  } else {
    if (!/^mcp_dot[-_]personnel_dot_(?:t3_(?:preparer|confirmer)|mail_(?:preparer|envoyer))$/.test(name))
      return;
    name = name.replace(/^mcp_dot[-_]personnel_/, '');
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return;
  if (name === 'dot_mail_preparer') {
    if (Object.entries(args).some(([k, v]) => !mailFields.includes(k) || typeof v !== 'string')) return;
    return ['mail_preparer', ...mailFields.map((k) => args[k] || '')];
  }
  if (name === 'dot_mail_envoyer')
    return Object.keys(args).length === 1 && typeof args.brouillon === 'string'
      ? ['mail_envoyer', args.brouillon]
      : undefined;
  const prepare = name === 'dot_t3_preparer';
  const keys = prepare ? ['ref', 'texte'] : ['brouillon'];
  if (Object.keys(args).length !== keys.length || keys.some((k) => typeof args[k] !== 'string' || !args[k]))
    return;
  return prepare ? ['preparer', args.ref, args.texte] : ['confirmer', args.brouillon];
}

// Le modèle ne fournit ni l'identité de conversation ni le feu vert.
// Le hook ne conserve que des empreintes et le verdict, jamais la conversation.
export function witness(root, event) {
  const { conversationId: id, rootConversationId, lastUserInput, toolCall, hookEventName } = event;
  const call = t3Call(toolCall);
  if (
    !call ||
    hookEventName !== 'PreToolUse' ||
    typeof id !== 'string' ||
    !id.trim() ||
    rootConversationId !== id ||
    typeof lastUserInput !== 'string' ||
    !lastUserInput.trim()
  )
    return;
  const key = hash(call);
  const path = join(root, 'attestation-t3.json');
  replaceOwn(
    path,
    readOwn(path, 1024),
    JSON.stringify({
      session: hash(id),
      key,
      yes: consent(lastUserInput),
      at: Date.now(),
      // Adresses que la personne a écrites elle-même, en empreintes. Une adresse lue dans un mail n'y figure jamais.
      ...(call[0] === 'mail_preparer'
        ? {
            typed: addressesIn(lastUserInput)
              .slice(0, 5)
              .map((a) => hash(a)),
          }
        : {}),
    }),
  );
}
/** Consomme la preuve d'un appel : bon outil, mêmes arguments, message récent, accord écrit si nécessaire. */
export function mailProof(root) {
  return (op, args) => {
    const path = join(root, 'attestation-t3.json');
    const raw = readOwn(path, 1024);
    const proof = JSON.parse(raw || '{}');
    const key = hash(
      op === 'mail_preparer' ? [op, ...mailFields.map((k) => args[k] || '')] : [op, args.brouillon],
    );
    check(
      proof.session && proof.key === key && Date.now() >= proof.at && Date.now() - proof.at < 15000,
      'Demande non vérifiée par Antigravity. Aucun envoi.',
    );
    replaceOwn(path, raw, '{}');
    check(
      proof.yes === (op === 'mail_envoyer'),
      'Accord non reconnu. Aucun envoi. Après relecture, écris uniquement « Oui, envoie » dans le même fil.',
    );
    return { session: proof.session, typed: proof.typed || [] };
  };
}
/**
 * T3 peut être mis à jour sans que le profil de Dot le sache. Prendre le correctif le plus récent de la même branche, jamais une branche inconnue :
 * la commande d'envoi pourrait y avoir changé.
 */
const t3Bin = process.platform === 'win32' ? 't3.exe' : 't3';
export function t3Version(home, version) {
  const [major, minor, patch] = version.split('.').map(Number);
  let found = [];
  try {
    found = readdirSync(join(home, 'runtime', 'versions'))
      .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
      .map((v) => v.split('.').map(Number))
      .filter((v) => v[0] === major && v[1] === minor && v[2] >= patch)
      .filter((v) => existsSync(join(home, 'runtime', 'versions', v.join('.'), t3Bin)))
      .sort((a, b) => b[2] - a[2]);
  } catch {}
  return found[0]?.join('.') || version;
}
export function localDelivery(options, root) {
  if (!options?.enabled) return;
  const { home, version } = options;
  check(isAbsolute(home) && /^\d+\.\d+\.\d+$/.test(version), 'Installation T3 invalide.');
  function cli(args, input = '') {
    return new Promise((ok, no) => {
      const p = execFile(
        // Relu à chaque envoi : T3 peut changer de version pendant que Dot reste ouvert.
        join(home, 'runtime', 'versions', t3Version(home, version), t3Bin),
        ['thread', ...args, '--base-dir', home, '--json'],
        {
          windowsHide: true,
          timeout: 14000,
          maxBuffer: 500000,
          env: { ...process.env, T3CODE_HOME: home, T3CODE_TELEMETRY_ENABLED: 'false', DO_NOT_TRACK: '1' },
        },
        (err, out) => {
          if (err) return no(Error());
          try {
            ok(JSON.parse(out));
          } catch {
            no(Error());
          }
        },
      );
      p.stdin.on('error', () => {});
      p.stdin.end(input, 'utf8');
    });
  }
  return {
    reply: options.reply === true,
    arm: options.reply === true ? (draft, accept) => armKey(root, draft, accept) : undefined,
    question: (f) => pendingQuestion(home, f),
    proof(op, args) {
      const path = join(root, 'attestation-t3.json');
      const raw = readOwn(path, 1024);
      const proof = JSON.parse(raw || '{}');
      const key = hash(op === 'preparer' ? [op, args.ref, args.texte] : [op, args.brouillon]);
      check(
        proof.session && proof.key === key && Date.now() >= proof.at && Date.now() - proof.at < 15000,
        'Intervention Antigravity non vérifiée. Aucun envoi.',
      );
      replaceOwn(path, raw, '{}');
      check(
        proof.yes === (op === 'confirmer'),
        'Accord non reconnu. Aucun envoi. Après relecture, écris uniquement « Oui, envoie » dans le même fil.',
      );
      return proof.session;
    },
    async verify(f) {
      const { thread: t } = await cli(['show', f.id, '--messages', '1']);
      check(
        t?.threadId === f.id &&
          t.latestRunId === f.runId &&
          !t.archived &&
          !t.settled &&
          (!completed(f) ||
            (t.status === 'completed' &&
              !t.snoozed &&
              !t.waitingForInput &&
              !t.needsApproval &&
              !t.needsAnswer)) &&
          t.pendingRequestCount === (f.question ? 1 : 0),
        stale,
      );
    },
    async send(f, text) {
      try {
        const r = await cli(['send', f.id, '-'], text);
        if (r.error || (r.threadId || r.thread?.threadId || r.thread?.id || r.id) !== f.id) throw Error();
      } catch {
        throw fail('Résultat incertain. Vérifie le fil dans T3, ne renvoie pas le message.');
      }
    },
    open(id) {
      const path = join(root, 'ouvrir-t3.json');
      replaceOwn(path, readOwn(path, 512), JSON.stringify({ id, at: Date.now(), event: uid() }));
    },
  };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url) &&
  process.argv[2] === 'hook'
) {
  try {
    let raw = '';
    process.stdin.setEncoding('utf8');
    for await (const part of process.stdin) {
      raw += part;
      if (raw.length > 150000) throw Error();
    }
    witness(process.argv[3], JSON.parse(raw));
  } catch {}
  process.stdout.write('{}\n');
}
