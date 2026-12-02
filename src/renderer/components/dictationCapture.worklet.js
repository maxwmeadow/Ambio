// Chromium delivers the requested 16 kHz mono stream to this audio graph.
class DictationCapture extends AudioWorkletProcessor {
  constructor(options) {
    super()
    this.samples = new Int16Array(options.processorOptions.maxSamples)
    this.offset = 0
    this.port.onmessage = ({ data: { id, kind } }) => {
      const samples = this.samples.slice(0, this.offset)
      if (kind === 'finish') this.samples = new Int16Array(0)
      this.port.postMessage({ id, samples }, [samples.buffer])
    }
  }

  process(inputs) {
    const input = inputs[0]?.[0]
    if (!input || this.offset >= this.samples.length) return true
    const count = Math.min(input.length, this.samples.length - this.offset)
    for (let i = 0; i < count; i++) {
      const value = Math.max(-1, Math.min(1, input[i]))
      this.samples[this.offset + i] = value * (value < 0 ? 32768 : 32767)
    }
    this.offset += count
    if (this.offset === this.samples.length) this.port.postMessage('limit')
    return true
  }
}

registerProcessor('ambio-dictation', DictationCapture)
