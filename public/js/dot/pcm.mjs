// Exécuté par Web Audio. Mono à 16 kHz, blocs de 20 ms, sortie toujours silencieuse.
class DotMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Int16Array(320);
    this.i = 0;
    this.phase = 0;
    this.sum = 0;
    this.count = 0;
  }
  process(inputs) {
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const value of samples) {
      this.sum += value;
      this.count++;
      this.phase += 16000;
      if (this.phase < sampleRate) continue;
      this.phase -= sampleRate;
      this.frame[this.i++] = Math.round(Math.max(-1, Math.min(1, this.sum / this.count)) * 32767);
      this.sum = 0;
      this.count = 0;
      if (this.i === 320) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Int16Array(320);
        this.i = 0;
      }
    }
    return true;
  }
}
registerProcessor('nexus-dot-microphone', DotMicrophone);
