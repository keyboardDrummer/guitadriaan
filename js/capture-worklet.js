// Runs on the audio thread and passes microphone samples to the page in blocks of 512.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(512);
    this.fill = 0;
    this.start = null;
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels.length) return true;
    if (this.start === null) this.start = currentTime;
    for (let i = 0; i < channels[0].length; i++) {
      let sum = 0;
      for (const c of channels) sum += c[i];
      this.block[this.fill++] = sum / channels.length;
      if (this.fill === 512) {
        this.port.postMessage({ start: this.start, block: this.block }, [this.block.buffer]);
        this.block = new Float32Array(512);
        this.fill = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
