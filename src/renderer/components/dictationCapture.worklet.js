const CHUNK_SAMPLES = 2048

// Chromium delivers the requested 16 kHz mono stream to this audio graph.
// It leaves in short chunks; any message asks for the last, partial one.
class DictationCapture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.samples = new Int16Array(CHUNK_SAMPLES)
    this.offset = 0
    this.finished = false
    this.port.onmessage = () => {
      this.finished = true
      this.send()
      this.port.postMessage('finished')
    }
  }

  send() {
    const samples = this.samples.slice(0, this.offset)
    this.offset = 0
    this.port.postMessage(samples, [samples.buffer])
  }

  process(inputs) {
    if (this.finished) return false
    const input = inputs[0]?.[0]
    if (!input) return true
    for (let i = 0; i < input.length; i++) {
      const value = Math.max(-1, Math.min(1, input[i]))
      this.samples[this.offset++] = value * (value < 0 ? 32768 : 32767)
      if (this.offset === this.samples.length) this.send()
    }
    return true
  }
}

registerProcessor('ambio-dictation', DictationCapture)
