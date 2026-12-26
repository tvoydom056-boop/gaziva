// Only copy PCM on the audio thread. The other end of the port belongs to the MP3 worker.
class MeetCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Int16Array(1152 * 4);
    this.used = 0;
    this.stopped = false;
    this.port.onmessage = () => {
      this.stopped = true;
      if (this.used) this.port.postMessage(this.block.subarray(0, this.used));
      this.port.postMessage('end');
    };
  }

  process(inputs, outputs) {
    if (this.stopped) return false;
    // Keep the timeline intact when all microphones are muted. Output stays silent.
    const channel = inputs[0][0] ?? outputs[0][0];
    for (const sample of channel) {
      this.block[this.used++] = Math.max(-1, Math.min(1, sample)) * 32767;
      if (this.used === this.block.length) {
        this.port.postMessage(this.block);
        this.used = 0;
      }
    }
    return true;
  }
}

registerProcessor('meet-capture', MeetCapture);
