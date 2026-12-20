import { randomInt, timingSafeEqual } from 'node:crypto';
import { check, fail, iso, uid } from './core.mjs';

// Le client récupère un identifiant opaque. Il ne peut modifier ni la question,
// ni les preuves, ni le modèle dans la demande de confirmation.
export class Consents {
  constructor(clock = Date.now) {
    this.clock = clock;
    this.clear();
  }
  clear() {
    this.pending = null;
    this.pass = null;
  }
  prepare(action, preview) {
    const expires = this.clock() + 120000;
    const token = uid();
    this.pending = { token, action, expires };
    return { preview: { ...preview, token, expires: iso(expires) } };
  }
  take(token) {
    const p = this.pending;
    check(p && p.token === token, 'Demande absente ou déjà utilisée.', 409);
    this.pending = null;
    check(p.expires > this.clock(), 'Cette autorisation a expiré. Prépare une nouvelle demande.', 409);
    return p.action;
  }
  offer(text, grants) {
    const code = String(randomInt(10000000, 100000000));
    this.pass = { code, text, grants, expires: this.clock() + 180000, attempts: 0 };
    return { code, expires: iso(this.pass.expires) };
  }
  redeem(code) {
    const p = this.pass;
    const denied = () => fail('Bilan indisponible. Prépare un nouveau partage depuis Dot.', 403);
    if (!p || this.clock() >= p.expires) {
      this.pass = null;
      throw denied();
    }
    if (
      typeof code !== 'string' ||
      !/^\d{8}$/.test(code) ||
      !timingSafeEqual(Buffer.from(p.code), Buffer.from(code))
    ) {
      if (++p.attempts >= 5) this.pass = null;
      throw denied();
    }
    this.pass = null;
    return p;
  }
}
