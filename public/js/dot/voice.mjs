import { startLatency } from './latency.mjs';
// Les périodes de silence et la pré-écoute restent dans le navigateur.
// Le mot d'appel est vérifié sur le texte obtenu sur le PC NEXUS, avant tout envoi au cerveau.
export function addressed(text, name) {
  const clean = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
  const words = (s) => Array.from(s.matchAll(/[\p{L}\p{N}]+/gu));
  const tokens = words(text),
    prefix = words(clean(name)).map((m) => m[0]);
  if (!prefix.length || tokens.length < 2) return '';
  const skip = /^(?:he|hey|ok|salut|bonjour|dis)$/u.test(clean(tokens[0][0])) ? 1 : 0;
  for (let i = 0; i < prefix.length; i++) {
    const item = tokens[i + skip];
    if (!item) return '';
    const token = clean(item[0]);
    if (token !== prefix[i] && !(prefix[i] === 'dot' && ['dote', 'dots'].includes(token))) return '';
  }
  const start = tokens[skip + prefix.length];
  return start ? text.slice(start.index).trim() : '';
}

export function speechChunks(text) {
  // Limiter le filtrage à la synthèse. Garder les chiffres ordinaires et les symboles métier.
  const spoken = text
    .replace(
      /[0-9#*]\uFE0F?\u20E3|[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0E\uFE0F\u200D\u{E0020}-\u{E007F}]+/gu,
      ' ',
    )
    .replace(/```[^]*?```/g, ' (code à l’écran) ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'lien à l’écran')
    .replace(/[*#_`>|]/g, ' ')
    .replace(
      /\b(?:GPT|GPU|CPU|VRAM|TTS|STT|SSD|USB|HTTP|HTTPS|T3|Qwen|NEXUS)\b/g,
      (word) =>
        ({ Qwen: 'Quène', NEXUS: 'Nexus', VRAM: 'vé rame', T3: 'té trois' })[word] ||
        word.split('').join(' '),
    )
    .replace(
      /\b([01]?\d|2[0-3]):([0-5]\d)(?![:\d])/g,
      (_match, h, m) => Number(h) + ' heures' + (+m ? ' ' + Number(m) : ''),
    )
    .replace(/\s+/g, ' ')
    .trim();
  const chunks = [];
  let rest = spoken.slice(0, 1250);
  while (rest) {
    let n = rest.slice(0, 200).match(/^.{25,}?[.!?…](?=\s|$)/u)?.[0].length;
    if (!n) n = rest.length <= 200 ? rest.length : Math.max(50, rest.lastIndexOf(' ', 200));
    chunks.push(rest.slice(0, n).trim());
    rest = rest.slice(n).trim();
  }
  if (spoken.length > 1250) chunks.push('La suite est disponible à l’écran.');
  return chunks.filter(Boolean);
}

// La première phrase de prose peut être lue pendant que la suite arrive.
// Attendre le texte complet pour le Markdown, les liens, le code et les titres.
export function firstSentence(text, fast = false) {
  const sample = text.trimStart().slice(0, 200);
  const first =
    sample.match(/^([^\n]{5,185}?[.!?…])\s+(?=[\p{Lu}«“])/u)?.[1] ||
    (fast && text.trimStart().length <= 200 && sample.match(/^([^\n]{5,185}?[.!?…])\s*$/u)?.[1]);
  if (
    !first ||
    /[\[\]*`#<>_]|https?:|(?:^|\s)(?:M|Mme|Dr|Pr|Mlle|etc|St|env|ex|p|réf|cf|[A-Z]|[0-9]+)\.$/iu.test(first)
  )
    return '';
  return first;
}

function encode(frames) {
  let binary = '';
  for (const f of frames)
    binary += String.fromCharCode(...new Uint8Array(f.buffer, f.byteOffset, f.byteLength));
  return btoa(binary);
}
export function detector(onStart, onEnd, onLevel, preview) {
  let probe = null,
    tried = false;
  let ring = [],
    recording = false,
    quiet = 0,
    loud = 0,
    speech = 0,
    tailAge = 0,
    floor = 0.004;
  function reset() {
    probe = null;
    tried = false;
    ring = [];
    recording = false;
    quiet = loud = speech = tailAge = 0;
  }
  function finish() {
    const good = recording && speech > 6;
    const saved = ring,
      ready = probe;
    const pause = quiet * 20;
    reset();
    if (good) onEnd(saved, ready, pause);
  }
  function frame(pcm, mode, holding, playing, fast = false, longPause = false) {
    let energy = 0;
    for (const v of pcm) energy += v * v;
    const rms = Math.sqrt(energy / pcm.length) / 32768;
    onLevel(Math.min(1, rms * 8));
    if (mode === 'push' && !holding) return;
    const high = rms > Math.max(playing ? 0.042 : 0.014, Math.min(0.08, floor * 2.7));
    if (!high && !recording) floor = floor * 0.96 + rms * 0.04;
    ring.push(pcm);
    if (!recording && ring.length > 16) ring.shift();
    loud = high ? loud + 1 : 0;
    if (!recording && (mode === 'push' || loud >= (playing ? 8 : 4))) {
      recording = true;
      speech = loud;
      onStart();
    }
    if (!recording) return;
    // Garder les syllabes faibles après un vrai départ. Elles ne peuvent ni ouvrir
    // le micro, ni interrompre la synthèse, ni entretenir seules un bruit constant.
    const strong = high || mode === 'push';
    const pauseFrames = longPause ? 45 : fast ? 28 : 34;
    const tail = !playing && rms > Math.max(0.008, floor * 1.7);
    // Fenêtre de 240 ms dès la première syllabe faible. Du bruit intermittent
    // ne doit pas reculer sans cesse le moment où la phrase est terminée.
    if (strong) tailAge = 0;
    else if (tail || tailAge) tailAge++;
    if (strong || (tail && tailAge <= 12)) {
      // Une reprise de parole invalide la copie anticipée, même si Whisper a déjà répondu.
      probe = null;
      quiet = 0;
      if (strong) speech++;
    } else quiet++;
    if (fast && preview && !tried && speech > 6 && quiet === 10 && mode !== 'push') {
      tried = true;
      probe = preview(ring.slice());
    }
    if (quiet >= pauseFrames || ring.length >= 1500) finish();
  }
  return {
    frame,
    reset,
    finish,
    get recording() {
      return recording;
    },
  };
}

const defaults = {
  mode: 'free',
  voice: 'tom',
  volume: 0.85,
  rate: 1,
  mic: '',
  output: '',
  fast: true,
  dictation: 'precise',
  longPause: false,
};
export function voiceCall({ post, name, changed, level, send, interrupt, error }) {
  let prefs = { ...defaults };
  try {
    Object.assign(prefs, JSON.parse(localStorage.getItem('nexus.dot.audio') || '{}'));
  } catch {}
  // Choix du moteur indépendant de l’anticipation, du débit et de l’effort du modèle de conversation.
  const light = () => prefs.dictation === 'light';
  let heard = '';
  let live = false,
    muted = false,
    holding = false,
    ctx,
    source,
    stream,
    worklet,
    volume,
    playing,
    phase = '',
    begin = 0,
    opening = false;
  let callId = '',
    revision = 0,
    audioEpoch = 0,
    speechEpoch = 0,
    awaiting = '',
    ready = false,
    timing = null,
    lead = null;
  const aborters = new Set();
  const state = () => ({
    live,
    callId,
    muted,
    holding,
    phase,
    begin,
    opening,
    speaking: !!playing,
    heard,
    canAnnounce:
      prefs.mode !== 'test' &&
      live &&
      ready &&
      !muted &&
      !holding &&
      !playing &&
      !awaiting &&
      !vad.recording &&
      !aborters.size &&
      !lead,
    awaiting,
    ready,
    prefs,
  });
  const update = (msg) => {
    phase = msg;
    changed(state());
  };
  const idle = () =>
    update(
      muted
        ? 'Micro coupé'
        : !ready
          ? 'Préparation de la voix…'
          : awaiting
            ? 'Réflexion…'
            : prefs.mode === 'test'
              ? 'Essai sans envoi'
              : prefs.mode === 'push'
                ? 'Maintiens pour parler'
                : prefs.mode === 'wake'
                  ? 'Dis « ' + name() + ' » puis ta demande'
                  : 'Je t’écoute',
    );
  async function audio(params) {
    const c = new AbortController();
    aborters.add(c);
    try {
      return await post('voice', params, c.signal);
    } finally {
      aborters.delete(c);
    }
  }
  function stopSpeech() {
    speechEpoch++;
    lead = null;
    if (playing) {
      try {
        playing.stop();
      } catch {}
      playing = null;
    }
  }
  async function speak(text, appendEpoch, sample) {
    if (!live || !ctx) return;
    if (appendEpoch === undefined) stopSpeech();
    else if (appendEpoch !== speechEpoch) return false;
    const epoch = speechEpoch;
    const prepare = async (chunk) => {
      const { wav } = await audio({ op: 'speak', voice: prefs.voice, rate: prefs.rate, text: chunk });
      if (speechEpoch !== epoch || !ctx) return null;
      const bytes = Uint8Array.from(atob(wav), (c) => c.charCodeAt(0));
      return ctx.decodeAudioData(bytes.buffer);
    };
    try {
      const chunks = speechChunks(text);
      if (!chunks.length) return;
      update('Préparation de la réponse…');
      sample?.prepared();
      let next = prepare(chunks.shift());
      while (next && live && speechEpoch === epoch) {
        const buffer = await next;
        if (!buffer || speechEpoch !== epoch || !live) break;
        next = chunks.length ? prepare(chunks.shift()) : null;
        next?.catch(() => {});
        const node = (playing = ctx.createBufferSource());
        node.buffer = buffer;
        node.connect(volume);
        update(name() + ' parle');
        await new Promise((resolve) => {
          node.onended = resolve;
          node.start();
          sample?.playing();
        });
        if (playing === node) playing = null;
      }
      return live && speechEpoch === epoch;
    } catch (e) {
      if (speechEpoch === epoch && live) error(e.message);
    } finally {
      if (speechEpoch === epoch && live) idle();
    }
  }
  function cut(cancelInput = false) {
    timing = null;
    if (cancelInput) {
      audioEpoch++;
      vad.reset();
      holding = false;
      level(0);
    }
    stopSpeech();
    if (awaiting) {
      interrupt(awaiting);
      awaiting = '';
    }
    idle();
  }
  const vad = detector(
    () => {
      audioEpoch++;
      if (prefs.mode !== 'wake') cut();
      update('Parle maintenant');
    },
    async (frames, probe, pause) => {
      const sample = startLatency(pause);
      const seq = ++audioEpoch;
      update('Transcription sur le PC…');
      try {
        const early = probe ? await probe : null;
        if (!live || muted || seq !== audioEpoch) return;
        const result = early?.text?.trim()
          ? early
          : await audio({ op: 'listen', pcm: encode(frames), fast: light() && !probe });
        if (!live || muted || seq !== audioEpoch) return;
        // En essai, aucun accès au parseur de commandes ni au modèle de conversation.
        if (prefs.mode === 'test') {
          const label = result.checked
            ? 'Base puis Small'
            : result.engine === 'base'
              ? 'Base'
              : result.engine === 'small'
                ? 'Small'
                : 'Dictée';
          heard = result.text.trim()
            ? label + ' · ' + result.text.trim()
            : 'Aucune parole reconnue. Réessaie.';
          idle();
          return;
        }
        const text = prefs.mode === 'wake' ? addressed(result.text, name()) : result.text.trim();
        if (!text) {
          idle();
          return;
        }
        if (prefs.mode === 'wake') cut();
        const id = (awaiting = crypto.randomUUID());
        update('Réflexion…');
        timing = sample;
        sample.asked();
        const answer = await send(text, id);
        if (answer?.handled) {
          if (awaiting === id) awaiting = '';
          if (live && seq === audioEpoch) {
            if (answer.feedback) {
              sample.first();
              speak(answer.feedback, undefined, sample);
            } else idle();
          }
        } else if (!live || seq !== audioEpoch) interrupt(id);
      } catch (e) {
        if (live && seq === audioEpoch) {
          awaiting = '';
          idle();
          error(e.message);
        }
      }
    },
    level,
    (frames) => audio({ op: 'listen', pcm: encode(frames), fast: light() }).catch(() => null),
  );
  function progress(turn) {
    if (!live || !awaiting || awaiting !== turn.id || !turn.voice || turn.status !== 'running') return;
    const body = turn.reply.trimStart();
    const sample = timing;
    if (body) sample?.first(turn.provider);
    if (lead && !body.startsWith(lead.text)) return;
    const max = prefs.fast ? 5 : 1;
    while (!lead || lead.count < max) {
      const start = lead?.text.length || 0;
      const tail = body.slice(start);
      const next = firstSentence(tail, prefs.fast);
      if (!next) return;
      if (!lead) {
        stopSpeech();
        lead = { id: turn.id, text: '', count: 0, played: Promise.resolve(true), epoch: speechEpoch };
      }
      const piece = lead;
      piece.text = body.slice(0, start + tail.length - tail.trimStart().length + next.length);
      piece.count++;
      piece.played = piece.played.then((ok) => ok && speak(next, piece.epoch, sample));
    }
  }
  async function received(turn) {
    if (!live || !awaiting || turn.id !== awaiting) return;
    if (turn.status === 'running') return progress(turn);
    awaiting = '';
    const prefix = lead;
    lead = null;
    if (turn.status !== 'done') {
      stopSpeech();
      idle();
      return;
    }
    const sample = timing;
    sample?.first(turn.provider);
    let reply = turn.reply.trimStart();
    if (prefix?.id === turn.id) {
      const read = await prefix.played;
      if (!live || prefix.epoch !== speechEpoch || awaiting) return;
      if (read && reply.startsWith(prefix.text)) reply = reply.slice(prefix.text.length).trim();
    }
    if (reply) await speak(reply, undefined, sample);
    else idle();
  }
  function hangup() {
    revision++;
    audioEpoch++;
    timing = null;
    const pending = awaiting;
    if (callId) post('voice', { op: 'release', callId }).catch(() => {});
    callId = '';
    heard = '';
    live = false;
    opening = false;
    holding = false;
    muted = false;
    awaiting = '';
    ready = false;
    stopSpeech();
    vad.reset();
    if (pending) interrupt(pending);
    for (const c of aborters) c.abort();
    stream?.getTracks().forEach((t) => t.stop());
    source?.disconnect();
    worklet?.disconnect();
    volume?.disconnect();
    ctx?.close().catch(() => {});
    ctx = source = stream = worklet = volume = null;
    update('');
  }
  async function call() {
    if (live || opening) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode || !window.isSecureContext) {
      error('Le micro nécessite localhost ou la page HTTPS Tailscale dans un navigateur récent.');
      return;
    }
    const token = ++revision;
    opening = true;
    update('Autorise le microphone…');
    try {
      const context = (ctx = new AudioContext({ latencyHint: 'interactive' }));
      await context.resume();
      const mic = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
          ...(prefs.mic ? { deviceId: { exact: prefs.mic } } : {}),
        },
      });
      if (revision !== token) {
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = mic;
      mic.getAudioTracks()[0].onended = () => {
        if (revision === token) {
          hangup();
          error('Micro déconnecté.');
        }
      };
      if (prefs.output && context.setSinkId) await context.setSinkId(prefs.output);
      await context.audioWorklet.addModule('/js/dot/pcm.mjs');
      if (revision !== token) return;
      volume = context.createGain();
      volume.gain.value = prefs.volume;
      volume.connect(context.destination);
      source = context.createMediaStreamSource(stream);
      worklet = new AudioWorkletNode(context, 'nexus-dot-microphone');
      worklet.port.onmessage = (e) => {
        if (live && !muted && revision === token)
          vad.frame(e.data, prefs.mode, holding, !!playing, prefs.fast, prefs.longPause);
      };
      source.connect(worklet);
      worklet.connect(context.destination);
      callId = crypto.randomUUID();
      live = true;
      opening = false;
      begin = Date.now();
      idle();
      await audio({ op: 'warm', voice: prefs.voice, fast: light() });
      if (revision === token) {
        ready = true;
        if (!awaiting && !playing) idle();
      }
    } catch (e) {
      if (revision === token) {
        hangup();
        error(
          e.name === 'NotAllowedError'
            ? 'Accès micro refusé. Autorise-le dans ton navigateur pour appeler Dot.'
            : e.name === 'NotFoundError' || e.name === 'OverconstrainedError'
              ? 'Micro indisponible. Choisis l’entrée par défaut.'
              : e.message,
        );
      }
    }
  }
  function mute() {
    if (!live) return;
    muted = !muted;
    stream.getAudioTracks().forEach((t) => {
      t.enabled = !muted;
    });
    holding = false;
    vad.reset();
    audioEpoch++;
    level(0);
    idle();
  }
  function hold(down) {
    if (!live || muted || prefs.mode !== 'push' || holding === down) return;
    holding = down;
    if (!holding) vad.finish();
    changed(state());
  }
  function configure(patch) {
    if (patch.mode || patch.dictation || patch.longPause !== undefined) {
      if (live && patch.mode === 'test' && prefs.mode !== 'test') cut(true);
      heard = '';
      vad.reset();
      audioEpoch++;
      holding = false;
    }
    Object.assign(prefs, patch);
    if (volume) volume.gain.value = prefs.volume;
    try {
      localStorage.setItem('nexus.dot.audio', JSON.stringify(prefs));
    } catch {}
    if (live && !playing) idle();
  }
  window.addEventListener('pagehide', hangup);
  window.addEventListener('blur', () => hold(false));
  function shortcut(down) {
    if (!live) return;
    if (prefs.mode === 'push') hold(down);
    else if (down) mute();
  }
  function bindKeys(target) {
    target.addEventListener('keydown', (e) => {
      if (!live || e.key !== 'F8' || e.ctrlKey || e.shiftKey || e.altKey || e.metaKey) return;
      e.preventDefault();
      if (!e.repeat) shortcut(true);
    });
    target.addEventListener('keyup', (e) => {
      if (e.key === 'F8') shortcut(false);
    });
  }
  bindKeys(window);
  window.addEventListener('nexus-dot-f8', (e) => shortcut(e.detail === true));
  return { call, hangup, mute, hold, stopSpeech, cut, configure, speak, state, received, progress, bindKeys };
}
