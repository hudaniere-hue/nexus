class MonoFrames extends AudioWorkletProcessor {
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (channel?.length) {
      const samples = new Int16Array(channel.length);
      for (let i = 0; i < channel.length; i++)
        samples[i] = Math.round(32767 * Math.max(-1, Math.min(1, channel[i])));
      this.port.postMessage(samples, [samples.buffer]);
    }
    return true;
  }
}
registerProcessor('dot-frames', MonoFrames);
