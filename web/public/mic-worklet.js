// The microphone's samples handed to the page by blocks of 2048 (some 40 ms), where the voice bar finds the trader's
// sentences in them. Served from the desk's own origin: its security policy runs no script from elsewhere.
const BLOCK = 2048;

class DeskMic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Float32Array(BLOCK);
    this.filled = 0;
  }

  process(inputs) {
    const samples = inputs[0] && inputs[0][0];
    if (!samples) return true;
    for (let i = 0; i < samples.length; i++) {
      this.block[this.filled++] = samples[i];
      if (this.filled === BLOCK) {
        // A MessagePort to the page, not a window: it takes no target origin.
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        this.port.postMessage(this.block);
        this.block = new Float32Array(BLOCK);
        this.filled = 0;
      }
    }
    return true;
  }
}

registerProcessor('desk-mic', DeskMic);
