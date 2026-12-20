import { check, modelSpec } from '../core.mjs';
import { agyStatus, helium } from './helium.mjs';
import { codex, codexProfile } from './codex.mjs';
import { qwen, voice, voiceStatus } from './local.mjs';

export const engines = {
  profile(model) {
    return modelSpec(model, 'low').family === 'codex' ? codexProfile() : null;
  },
  async run(options) {
    const spec = modelSpec(options.model, options.effort);
    check(
      !options.web || spec.family === 'codex',
      'Le Web intégré nécessite Luna, Sol ou Astra. Aucun changement de modèle automatique.',
    );
    check(
      !options.background || ['luna', 'helium', 'qwen'].includes(options.model),
      'Modèle interdit pour une initiative.',
      403,
    );
    const fn = { codex, gemini: helium, ollama: qwen }[spec.family];
    check(fn, 'Modèle inconnu.');
    return fn(options);
  },
  async quota(provider, signal) {
    check(['gemini', 'codex'].includes(provider), 'Fournisseur inconnu.');
    return provider === 'gemini' ? agyStatus(signal) : codex({ probe: 'quota', signal });
  },
  voice,
  voiceStatus,
};
