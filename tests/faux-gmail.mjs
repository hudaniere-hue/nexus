// Exécute le vrai script Google dans une boîte isolée, avec un faux Gmail et un faux magasin de réglages.
import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export function fakeGmail({ mails = [], contacts = [] } = {}) {
  const g = { sent: [], props: {}, now: Date.now(), down: 0 };
  const wrap = (m) => ({
    getId: () => m.id,
    getFrom: () => m.de,
    getTo: () => 'moi@exemple.fr',
    getReplyTo: () => m.repondreA || '',
    getSubject: () => m.objet,
    getDate: () => new Date(m.date || g.now),
    isUnread: () => !!m.nonLu,
    getAttachments: () => (m.pieces || []).map((n) => ({ getName: () => n })),
    getPlainBody: () => m.texte || '',
    reply: (texte) => g.sent.push({ reponse: m.id, texte }),
  });
  const context = vm.createContext({
    Date: class extends Date {
      constructor(...a) {
        super(...(a.length ? a : [g.now]));
      }
      static now() {
        return g.now;
      }
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => g.props[k] ?? null,
        setProperty: (k, v) => (g.props[k] = String(v)),
        deleteAllProperties: () => (g.props = {}),
      }),
    },
    Utilities: {
      getUuid: randomUUID,
      Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (t, k) =>
        [...createHmac('sha256', k).update(t, 'utf8').digest()].map((b) => (b > 127 ? b - 256 : b)),
      formatDate: (d) => d.toISOString().slice(0, 10),
    },
    Logger: { log: (t) => (g.log = t) },
    LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (t) => ({ setMimeType: () => t }),
    },
    GmailApp: {
      getInboxUnreadCount: () => 0,
      getMessageById: (id) => {
        const m = mails.find((x) => x.id === id);
        if (!m) throw Error('introuvable');
        return wrap(m);
      },
      search: (q, from, n) => {
        const who = /(?:to|from):(\S+@\S+)/.exec(q)?.[1];
        const found = who ? contacts.filter((c) => c === who).map(() => mails[0] || { id: 'x' }) : mails;
        return found.slice(0, n).map((m) => ({ getMessages: () => [wrap(m)] }));
      },
      sendEmail: (a, objet, texte) => g.sent.push({ a, objet, texte }),
    },
  });
  vm.runInContext(
    readFileSync(new URL('../dot-hub/integration/nexus/mail-script.gs', import.meta.url), 'utf8'),
    context,
  );
  context.cle();
  g.line = 'https://script.google.com/macros/s/AKfycb_exemple_de_deploiement/exec#' + g.log.split('\n')[1];
  g.post = (contents) => JSON.parse(context.doPost({ postData: { contents } }));
  // Google répond par une redirection vers un second domaine.
  let answer;
  g.fetch = async (url, opts = {}) => {
    if (opts.method === 'POST') {
      answer = JSON.stringify(g.post(opts.body));
      g.last = opts.body;
      if (g.down-- > 0) throw Error('réseau');
      return new Response(null, {
        status: 302,
        headers: { location: g.location || 'https://script.googleusercontent.com/macros/echo?x=1' },
      });
    }
    return new Response(answer, { status: 200 });
  };
  return g;
}
