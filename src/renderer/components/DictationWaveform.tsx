import { useEffect, useRef } from 'react'

export function DictationWaveform({ analyser }: { analyser?: AnalyserNode }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const samples = analyser ? new Float32Array(analyser.fftSize) : undefined
    const levels: number[] = []
    let count = 0
    let barWidth = 0
    let now = performance.now()
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false

    const draw = () => {
      const { width, height } = canvas
      context.clearRect(0, 0, width, height)
      if (!count) return
      const step = width / count
      const t = (now / 1200) % 1
      for (let index = 0; index < count; index++) {
        let size: number
        let alpha: number
        if (analyser) {
          const level = levels[index + levels.length - count] ?? 0
          size = Math.round(barWidth + level * (height - 4 * barWidth))
          alpha = 0.35 + level * 0.65
        } else if (reducedMotion) {
          size = barWidth
          alpha = 0.35
        } else {
          // A soft wave gliding across the baseline while the microphone opens.
          const x = count > 1 ? index / (count - 1) : 0
          const wave = 0.5 + 0.5 * Math.cos(2 * Math.PI * (x - t))
          const crest = wave * wave
          size = Math.round(barWidth + crest * barWidth * 1.5)
          alpha = 0.22 + crest * 0.45
        }
        context.globalAlpha = alpha
        context.fillRect(Math.round((index + 0.5) * step - barWidth / 2), Math.round((height - size) / 2), barWidth, size)
      }
    }
    const resize = () => {
      const ratio = window.devicePixelRatio || 1
      canvas.width = Math.round(canvas.clientWidth * ratio)
      canvas.height = Math.round(canvas.clientHeight * ratio)
      context.fillStyle = getComputedStyle(canvas).color
      count = Math.floor(canvas.clientWidth / 5)
      barWidth = Math.max(1, Math.round(2 * ratio))
      draw()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(canvas)
    resize()

    if (!analyser) {
      if (reducedMotion) return () => observer.disconnect()
      let frame = 0
      const step = (timestamp: number) => {
        now = timestamp
        draw()
        frame = window.requestAnimationFrame(step)
      }
      frame = window.requestAnimationFrame(step)
      return () => {
        window.cancelAnimationFrame(frame)
        observer.disconnect()
      }
    }

    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples!)
      const rms = Math.sqrt(samples!.reduce((sum, value) => sum + value * value, 0) / samples!.length)
      // Lift quiet speech while giving loud input room to vary.
      const strength = Math.sqrt(Math.max(0, rms - 0.008))
      levels.push(1 - Math.exp(-3.4 * strength))
      if (levels.length > count) levels.splice(0, levels.length - count)
      draw()
    }, 40)

    return () => {
      window.clearInterval(timer)
      observer.disconnect()
    }
  }, [analyser])

  return <div className="ambio-inbox__dictation-waveform" data-state={analyser ? 'recording' : 'starting'}
    role="status" aria-label={analyser ? 'Recording' : 'Starting microphone'} title={analyser ? undefined : 'Starting microphone…'}>
    <canvas ref={ref} aria-hidden="true" />
  </div>
}
