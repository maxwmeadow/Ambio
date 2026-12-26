import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react'
import { localMediaUrl } from '../../shared/agentMessageFormat'
import { Lightbox } from './AttachmentImage'
import { InboxIcon } from './InboxIcon'
import { videoTime } from './videoTime'
import '../styles/videoPlayer.css'

/** Where a video is and whether it is playing, so it carries on in another player. */
export interface VideoMoment { time: number; playing: boolean; volume: number; muted: boolean }

export const videoMoment = (video: HTMLVideoElement): VideoMoment =>
  ({ time: video.currentTime, playing: !video.paused && !video.ended, volume: video.volume, muted: video.muted })

export function resumeVideo(video: HTMLVideoElement, moment: VideoMoment) {
  video.currentTime = moment.time
  video.volume = moment.volume
  video.muted = moment.muted
  if (moment.playing) void video.play().catch(() => {})
}

/** How long the pointer rests before the bar leaves a playing video. */
const REST_MS = 2200
const STEP_SECONDS = 5

/**
 * A video with Ambio's controls, all in one bar along the bottom: play, where
 * it is, sound when it has any, and larger. Larger is the viewer images open
 * in (`onEnlarge`); in the viewer itself it fills the screen. A click on the
 * picture plays or pauses, and a double-click is the larger button.
 */
export function VideoPlayer({ video, src, label, onEnlarge, onError, onContextMenu }: {
  video: RefObject<HTMLVideoElement>; src: string; label: string; onEnlarge?: () => void; onError?: () => void; onContextMenu?: (event: MouseEvent) => void
}) {
  const frame = useRef<HTMLSpanElement>(null)
  const position = useRef<HTMLInputElement>(null)
  const rest = useRef<ReturnType<typeof setTimeout>>()
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  const [sound, setSound] = useState(false)
  const [level, setLevel] = useState(1)
  const [full, setFull] = useState(false)
  const [resting, setResting] = useState(false)

  const place = () => {
    const bar = position.current
    const player = video.current
    if (!bar || !player) return
    const length = Number.isFinite(player.duration) ? player.duration : 0
    bar.value = String(player.currentTime)
    bar.style.setProperty('--done', `${length ? player.currentTime / length * 100 : 0}%`)
  }
  // The position glides with the picture; the browser reports the time only four times a second.
  useEffect(() => {
    if (!playing) return
    let next = requestAnimationFrame(function glide() { place(); next = requestAnimationFrame(glide) })
    return () => cancelAnimationFrame(next)
  }, [playing])
  useEffect(() => {
    const changed = () => setFull(!!frame.current && document.fullscreenElement === frame.current)
    document.addEventListener('fullscreenchange', changed)
    return () => { document.removeEventListener('fullscreenchange', changed); clearTimeout(rest.current) }
  }, [])

  const wake = () => {
    setResting(false)
    clearTimeout(rest.current)
    rest.current = setTimeout(() => setResting(true), REST_MS)
  }
  const read = () => {
    const player = video.current
    if (!player) return
    setTime(player.currentTime)
    // Chromium says whether there is sound only by having decoded some.
    if ((player as HTMLVideoElement & { webkitAudioDecodedByteCount?: number }).webkitAudioDecodedByteCount) setSound(true)
    place()
  }
  const toggle = () => {
    const player = video.current
    if (!player) return
    if (player.paused || player.ended) void player.play().catch(() => {})
    else player.pause()
  }
  const seek = (to: number) => {
    const player = video.current
    if (!player || !Number.isFinite(player.duration)) return
    player.currentTime = Math.min(player.duration, Math.max(0, to))
    read()
  }
  const mute = () => {
    const player = video.current
    if (!player) return
    player.muted = !player.muted
    if (!player.muted && !player.volume) player.volume = 1
  }
  const larger = () => {
    if (onEnlarge) return onEnlarge()
    void (document.fullscreenElement ? document.exitFullscreen() : frame.current?.requestFullscreen())?.catch(() => {})
  }
  const keys = (event: KeyboardEvent) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const onButton = event.target instanceof HTMLButtonElement
    const act = event.key === ' ' && !onButton ? toggle
      : event.key === 'ArrowLeft' ? () => seek((video.current?.currentTime ?? 0) - STEP_SECONDS)
        : event.key === 'ArrowRight' ? () => seek((video.current?.currentTime ?? 0) + STEP_SECONDS)
          : event.key === 'm' && sound ? mute
            : event.key === 'f' ? larger : undefined
    if (!act) return
    event.preventDefault()
    event.stopPropagation()
    wake()
    act()
  }

  const largerLabel = onEnlarge ? 'Open large' : full ? 'Leave full screen' : 'Full screen'
  return <span ref={frame} className="ambio-video" data-large={!onEnlarge || undefined} data-resting={playing && resting || undefined}
    onPointerMove={wake} onPointerLeave={() => setResting(true)} onFocus={wake} onKeyDown={keys} onContextMenu={onContextMenu}>
    <video ref={video} src={src} preload="metadata" tabIndex={0} aria-label={label} onError={onError} onClick={toggle} onDoubleClick={larger}
      onLoadedMetadata={event => { setDuration(event.currentTarget.duration); read() }} onDurationChange={event => setDuration(event.currentTarget.duration)}
      onPlay={() => { setPlaying(true); wake() }} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
      onTimeUpdate={read} onSeeked={read} onVolumeChange={event => setLevel(event.currentTarget.muted ? 0 : event.currentTarget.volume)} />
    <span className="ambio-video__bar" role="group" aria-label={`Controls for ${label}`}>
      <button type="button" aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause' : 'Play'} onClick={toggle}><InboxIcon name={playing ? 'pause' : 'play'} size={18} /></button>
      <span className="ambio-video__time">{videoTime(time)}{Number.isFinite(duration) && duration > 0 && <span> / {videoTime(duration)}</span>}</span>
      <input ref={position} type="range" min={0} max={Number.isFinite(duration) ? duration : 0} step="any" defaultValue={0} disabled={!Number.isFinite(duration) || !duration}
        aria-label="Position" aria-valuetext={videoTime(time)} onInput={event => seek(Number(event.currentTarget.value))} />
      {sound && <button type="button" aria-label={level ? 'Mute' : 'Unmute'} title={level ? 'Mute' : 'Unmute'} onClick={mute}><InboxIcon name={level ? 'sound' : 'muted'} size={18} /></button>}
      <button type="button" aria-label={largerLabel} title={largerLabel} onClick={larger}><InboxIcon name={full ? 'shrink' : 'enlarge'} size={18} /></button>
    </span>
  </span>
}

/** A video large, from the moment it had reached; closing hands back the moment it got to. */
export function VideoLightbox({ path, src, label, from, onClose }: { path: string; src: string; label: string; from: VideoMoment; onClose: (at: VideoMoment) => void }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!video.current) return
    resumeVideo(video.current, from)
    video.current.focus({ preventScroll: true })
  }, []) // Only where it starts: from then on this player leads.
  return <Lightbox path={path} label={label} kind="video" onClose={() => onClose(video.current ? videoMoment(video.current) : from)}>
    <VideoPlayer video={video} src={src} label={label} />
  </Lightbox>
}

/** A video on this computer opened large by itself: it plays at once, and one that cannot play here says so. */
export function LocalVideoLightbox({ path, label, onClose }: { path: string; label: string; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => { if (video.current) { video.current.focus({ preventScroll: true }); void video.current.play().catch(() => {}) } }, [])
  return <Lightbox path={path} label={label} kind="video" onClose={onClose}>
    {failed ? <p>This video cannot play here. Open shows it in your video player.</p>
      : <VideoPlayer video={video} src={localMediaUrl(path)} label={label} onError={() => setFailed(true)} />}
  </Lightbox>
}
