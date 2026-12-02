import { useEffect, useRef } from 'react'

export function DictationWaveform({ analyser }: { analyser: AnalyserNode }) {
  const ref = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return

    const samples = new Float32Array(analyser.fftSize)
    const levels: number[] = []
    let count = 0
    let barWidth = 0

    const draw = () => {
      const { width, height } = canvas
      context.clearRect(0, 0, width, height)
      if (!count) return
      const step = width / count
      for (let index = 0; index < count; index++) {
        const level = levels[index + levels.length - count] ?? 0
        const size = Math.round(barWidth + level * (height - 4 * barWidth))
        context.globalAlpha = 0.35 + level * 0.65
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

    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(samples)
      const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)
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

  return <div className="ambio-inbox__dictation-waveform" role="status" aria-label="Recording">
    <canvas ref={ref} aria-hidden="true" />
  </div>
}
