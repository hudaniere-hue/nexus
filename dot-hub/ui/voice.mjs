let recording = null,
  playback = null;
function dispose(r) {
  clearTimeout(r.timer);
  if (r.node) r.node.port.onmessage = null;
  r.node?.disconnect();
  r.input?.disconnect();
  r.stream?.getTracks().forEach((track) => track.stop());
  if (r.ctx && r.ctx.state !== 'closed') r.ctx.close().catch(() => {});
}
function finish(keep) {
  const r = recording;
  if (!r) return;
  recording = null;
  dispose(r);
  if (!keep || !r.length) {
    r.resolve(null);
    return;
  }
  const out = new Int16Array(r.length);
  let i = 0;
  for (const frame of r.parts) {
    out.set(frame, i);
    i += frame.length;
  }
  const bytes = new Uint8Array(out.buffer);
  let code = '';
  for (let i = 0; i < bytes.length; i += 16000) code += String.fromCharCode(...bytes.subarray(i, i + 16000));
  r.parts.length = 0;
  r.resolve(btoa(code));
}
export const dictation = {
  finish: () => finish(true),
  async capture() {
    if (!navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode)
      throw Error('Dictée indisponible dans ce navigateur.');
    if (recording || meter) throw Error('Le micro est déjà utilisé.');
    const { promise, resolve } = Promise.withResolvers();
    const r = (recording = { parts: [], length: 0, resolve });
    try {
      r.stream = await navigator.mediaDevices.getUserMedia({
        video: false,
        audio: { channelCount: 1, autoGainControl: true, noiseSuppression: true, echoCancellation: true },
      });
      if (r !== recording || document.hidden) {
        dispose(r);
        if (r === recording) finish(false);
        return null;
      }
      r.ctx = new AudioContext({ sampleRate: 16000 });
      if (r.ctx.sampleRate !== 16000) throw Error();
      await r.ctx.audioWorklet.addModule('/meter.mjs');
      if (r !== recording) return null;
      r.input = r.ctx.createMediaStreamSource(r.stream);
      r.node = new AudioWorkletNode(r.ctx, 'dot-frames', {
        numberOfOutputs: 0,
        channelCount: 1,
        channelCountMode: 'explicit',
      });
      r.node.port.onmessage = ({ data }) => {
        if (r !== recording) return;
        if (r.length + data.length > 16000 * 30) {
          finish(true);
          return;
        }
        r.parts.push(data);
        r.length += data.length;
      };
      r.input.connect(r.node);
      await r.ctx.resume();
      if (r !== recording) return null;
      r.timer = setTimeout(() => finish(true), 30000);
      return await promise;
    } catch (e) {
      if (r === recording) finish(false);
      throw Error('Aucun audio envoyé. ' + micIssue(e));
    }
  },
};
export async function playSpeech(wav) {
  releaseAudio();
  const audio = new Audio('data:audio/wav;base64,' + wav);
  const { promise, resolve } = Promise.withResolvers();
  playback = { audio, resolve };
  audio.onended = audio.onerror = resolve;
  try {
    await audio.play();
    await promise;
  } catch {
    throw Error('Lecture audio impossible dans ce navigateur.');
  } finally {
    if (playback?.audio === audio) playback = null;
  }
}
export function releaseAudio() {
  stopMicTest();
  finish(false);
  if (playback) {
    playback.audio.pause();
    playback.resolve();
    playback = null;
  }
}

// Éviter la coupure arbitraire au milieu d’une phrase et la lecture à haute
// voix des URL et des marqueurs de référence. Audio uniquement à la demande.
export function speechChunks(text) {
  let clean = String(text)
    .replace(/\[([^\]\n]+)\]\(https?:\/\/[^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+|\s*\[\d+\]/g, '')
    .replace(/[*`#_]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const parts = [];
  while (clean && parts.length < 6) {
    let end = clean.length;
    if (end > 400) {
      const prefix = clean.slice(0, 400);
      end = Math.max(...['. ', '? ', '! ', '… '].map((mark) => prefix.lastIndexOf(mark) + 1));
      if (end < 130) end = prefix.lastIndexOf(' ');
      if (end < 30) end = 399;
    }
    const chunk = clean.slice(0, end).trim();
    if (chunk) parts.push(chunk);
    clean = clean.slice(end).trimStart();
  }
  return { parts, truncated: !!clean };
}

export function micIssue(error) {
  switch (error?.name) {
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Aucune entrée audio détectée. Vérifie le micro dans Windows et, à distance, la redirection du son entrant.';
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'Accès au micro refusé. Vérifie l’autorisation du site et la confidentialité du microphone dans Windows.';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'Micro indisponible ou occupé. Vérifie le périphérique choisi et les autres applications audio.';
    default:
      return 'Le navigateur n’a pas pu utiliser le micro. Vérifie le périphérique d’entrée.';
  }
}

// Une fenêtre éphémère. On ne garde que les niveaux et la durée du signal.
// Le résultat n'est ni une identification du locuteur, ni une transcription.
export function micSummary({ peak, heard, samples, clipped }) {
  if (!samples) return 'Mesure impossible. Vérifie que le navigateur peut lire le micro.';
  if (peak < 0.0001)
    return 'Entrée ouverte, aucun signal mesurable. Vérifie le mode muet ou le micro sélectionné.';
  if (clipped >= 3) return 'Signal très fort, saturation possible. Éloigne un peu le micro ou réduis son gain.';
  if (heard < 3) return 'Signal faible ou trop bref. Parle près du micro et vérifie le niveau d’entrée.';
  return 'Signal détecté. Le navigateur reçoit du son. La reconnaissance des mots reste à vérifier.';
}
let meter = null;
export function stopMicTest() {
  meter?.finish('Test interrompu. Micro libéré.');
}
export function measureMic(onLevel = () => {}) {
  if (recording || meter || playback) throw Error('Une opération audio est déjà en cours.');
  if (document.hidden || !navigator.mediaDevices?.getUserMedia || !window.AudioContext)
    throw Error('Le test du micro demande un onglet actif dans un navigateur compatible.');
  const result = Promise.withResolvers();
  const stats = { peak: 0, heard: 0, samples: 0, clipped: 0 };
  const r = (meter = { finish: end });
  function end(message) {
    if (r !== meter) return;
    meter = null;
    clearInterval(r.interval);
    r.buffer?.fill(0);
    r.analyser?.disconnect();
    dispose(r);
    document.removeEventListener('visibilitychange', hide);
    window.removeEventListener('pagehide', stopMicTest);
    result.resolve(message);
  }
  function hide() {
    if (document.hidden) stopMicTest();
  }
  document.addEventListener('visibilitychange', hide);
  window.addEventListener('pagehide', stopMicTest);
  r.timer = setTimeout(
    () => end('Délai dépassé. Vérifie l’autorisation du microphone dans le navigateur.'),
    30000,
  );
  async function begin() {
    const stream = await navigator.mediaDevices.getUserMedia({ video: false, audio: true });
    // Une demande d'autorisation peut aboutir longtemps après l'annulation.
    if (r !== meter) {
      stream.getTracks().forEach((t) => t.stop());
      return;
    }
    r.stream = stream;
    // Le délai de permission est distinct du temps d’accès au micro.
    // Même si le navigateur suspend son moteur audio, la piste sera coupée.
    clearTimeout(r.timer);
    const start = performance.now();
    r.timer = setTimeout(() => end(micSummary(stats)), 3000);
    if (document.hidden) return stopMicTest();
    const [track] = stream.getAudioTracks();
    if (!track || track.readyState === 'ended') return end(micIssue({ name: 'NotFoundError' }));
    track.addEventListener('ended', () => end('Micro déconnecté pendant le test.'), { once: true });
    r.ctx = new AudioContext();
    r.input = r.ctx.createMediaStreamSource(stream);
    r.analyser = r.ctx.createAnalyser();
    r.analyser.fftSize = 2048;
    r.input.connect(r.analyser);
    r.buffer = new Float32Array(r.analyser.fftSize);
    await r.ctx.resume();
    if (r !== meter) return;
    function tick() {
      if (r !== meter) return;
      if (document.hidden) return stopMicTest();
      try {
        r.analyser.getFloatTimeDomainData(r.buffer);
        let sum = 0,
          peak = 0;
        for (const n of r.buffer) {
          sum += n * n;
          peak = Math.max(peak, Math.abs(n));
        }
        r.buffer.fill(0);
        const rms = Math.sqrt(sum / r.buffer.length);
        stats.samples++;
        stats.peak = Math.max(peak, stats.peak);
        if (peak >= 0.99) stats.clipped++;
        if (rms >= 0.008) stats.heard++;
        const level = Math.min(100, Math.max(0, Math.round(((20 * Math.log10(rms) + 65) * 100) / 65)));
        onLevel(level, Math.max(1, Math.ceil(3 - (performance.now() - start) / 1000)));
      } catch (e) {
        end(micIssue(e));
      }
    }
    r.interval = setInterval(tick, 60);
    tick();
  }
  begin().catch((e) => end(micIssue(e)));
  return result.promise;
}
