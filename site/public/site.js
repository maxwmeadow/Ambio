// Apply a saved choice before the stylesheet paints. Storage is optional.
const root = document.documentElement
const preference = matchMedia('(prefers-color-scheme: dark)')
function setTheme(theme) {
  root.dataset.theme = theme
  document.querySelector('#theme')?.setAttribute('aria-pressed', String(theme === 'dark'))
}
let choice
try { choice = localStorage.getItem('theme') } catch {}
const systemTheme = () => preference.matches ? 'dark' : 'light'
setTheme(choice || systemTheme())
preference.addEventListener('change', () => {
  if (!choice) setTheme(systemTheme())
})

// One native scroll area for touch, trackpad and keyboard. The second copy
// keeps the seam out of view while the first item comes around again.
function setupClients() {
  const rail = document.querySelector('.client-scroll')
  const controls = document.querySelector('.client-controls')
  const toggle = controls.querySelector('.autoplay')
  const list = rail.querySelector('ul')
  const copy = list.cloneNode(true)
  copy.setAttribute('aria-hidden', 'true')
  rail.append(copy)
  controls.hidden = false

  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let playing = !reduced.matches
  let visible = false
  let hovering = false
  let frame, lastTime, position

  function advance(time) {
    const elapsed = Math.min(time - lastTime, 80)
    lastTime = time
    position = (position + elapsed * .035) % list.getBoundingClientRect().width
    rail.scrollLeft = position
    frame = requestAnimationFrame(advance)
  }

  function update() {
    cancelAnimationFrame(frame)
    toggle.classList.toggle('paused', !playing)
    toggle.setAttribute('aria-label', playing ? 'Pause scrolling' : 'Start scrolling')
    if (playing && visible && !hovering) {
      position = rail.scrollLeft
      lastTime = performance.now()
      frame = requestAnimationFrame(advance)
    }
  }

  function pause() {
    playing = false
    update()
  }

  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting
    update()
  }).observe(rail)
  rail.addEventListener('mouseenter', () => { hovering = true; update() })
  rail.addEventListener('mouseleave', () => { hovering = false; update() })
  for (const event of ['focus', 'pointerdown', 'wheel']) {
    rail.addEventListener(event, pause, { passive: true })
  }
  reduced.addEventListener('change', pause)
  toggle.addEventListener('click', () => { playing = !playing; update() })
  for (const button of controls.querySelectorAll('[data-step]')) {
    button.addEventListener('click', () => {
      pause()
      // Start on a complete logo, even after a partial swipe or a wrap.
      const width = list.offsetWidth
      const x = rail.scrollLeft % width
      const starts = Array.from(list.children, item => item.offsetLeft)
      const next = button.dataset.step === '1'
      const target = next
        ? starts.find(start => start > x + 2) ?? width
        : starts.findLast(start => start < x - 2) ?? starts.at(-1) - width
      rail.scrollLeft = target < 0 ? x + width : x
      rail.scrollBy({ left: target - x, behavior: reduced.matches ? 'instant' : 'smooth' })
    })
  }
  update()
}

// The proposal and the live systems share one map. The tabs change the
// emphasis and the file list without replacing the buildings.
function setupModel() {
  const canvas = document.querySelector('.canvas')
  const views = document.querySelectorAll('[data-view]')
  const systems = Array.from(canvas.querySelectorAll('[data-system]'))
  const proposal = canvas.querySelector('[data-plan]')
  const turn = canvas.querySelector('.turn')
  let index = 0

  function show(view) {
    const overview = view === 'map'
    const item = view === 'sheet' ? 'rules' : systems[index].dataset.system
    canvas.dataset.state = view
    canvas.querySelector('.contents-list').hidden = overview
    turn.hidden = view !== 'files'
    proposal.setAttribute('aria-pressed', String(view === 'sheet'))
    systems.forEach((group, i) => {
      group.setAttribute('aria-pressed', String(view === 'files' && i === index))
    })
    for (const list of canvas.querySelectorAll('[data-contents]')) {
      list.hidden = list.dataset.contents !== item
    }
    for (const button of views) {
      button.setAttribute('aria-pressed', String(button.dataset.view === view))
    }
    for (const text of document.querySelectorAll('[data-caption]')) {
      text.hidden = text.dataset.caption !== (overview ? 'map' : item)
    }
  }

  for (const group of [...systems, proposal]) {
    function open() {
      if (group !== proposal) index = systems.indexOf(group)
      if (group.getAttribute('aria-pressed') === 'true') show('map')
      else show(group === proposal ? 'sheet' : 'files')
    }
    group.addEventListener('click', open)
    group.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault()
        if (!event.repeat) open()
      }
    })
  }
  turn.querySelectorAll('button').forEach((button, i) => {
    button.addEventListener('click', () => {
      index = (index + (i ? 1 : -1) + systems.length) % systems.length
      show('files')
    })
  })
  for (const button of views) button.addEventListener('click', () => show(button.dataset.view))
  document.querySelector('.example').addEventListener('keydown', event => {
    if (event.key !== 'Escape' || canvas.dataset.state === 'map') return
    const target = canvas.dataset.state === 'sheet' ? proposal : systems[index]
    show('map')
    target.focus({ preventScroll: true })
  })
  show('map')
}

// Keep the React reader out of the homepage's initial download.
function setupInvestigation() {
  const host = document.querySelector('ambio-replay')
  const nearby = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return
    nearby.disconnect()
    const fonts = document.createElement('link')
    fonts.rel = 'stylesheet'
    fonts.href = '/replay/fonts.css'
    document.head.append(fonts)
    import('/replay/panel.js')
  }, { rootMargin: '600px' })
  nearby.observe(host)
}

// One continuous round trip. Sample the same quadratic as the dotted path,
// with eased stops at the devices. Keep the letter readable in both directions.
function setupDelivery() {
  const remote = document.querySelector('.remote')
  const letter = remote.querySelector('.message')
  const path = remote.querySelector('.flight')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const length = path.getTotalLength()
  const rest = path.getPointAtLength(length / 2)
  letter.style.transform = `translate(${rest.x}px, ${rest.y}px)`
  let flight
  function deliver() {
    if (reduced.matches || flight?.playState === 'running') return
    const poses = []
    const stops = [[0, .5], [.26, 1], [.38, 1], [.75, 0], [.85, 0], [1, .5]]
    for (let i = 1; i < stops.length; i++) {
      const [start, from] = stops[i - 1]
      const [end, to] = stops[i]
      for (let n = i === 1 ? 0 : 1; n <= 40; n++) {
        const t = n / 40
        const fraction = from + (to - from) * t * t * (3 - 2 * t)
        const { x, y } = path.getPointAtLength(fraction * length)
        const scale = Math.min(1, Math.sin(Math.PI * fraction) * 1.55)
        const bank = 14 * Math.sin(Math.PI * t) * Math.sign(to - from)
        poses.push({ offset: start + t * (end - start), opacity: Math.min(1, scale * 3),
          transform: `translate(${x}px, ${y}px) rotate(${bank}deg) scale(${scale})` })
      }
    }
    remote.classList.add('delivering')
    flight = letter.animate(poses, 4400)
    flight.onfinish = flight.oncancel = () => remote.classList.remove('delivering')
  }
  new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio >= .65) deliver()
  }, { threshold: .65 }).observe(remote)
  remote.addEventListener('pointerenter', deliver)
  reduced.addEventListener('change', () => { if (reduced.matches) flight?.cancel() })
}

function setupWalkthrough(viewer) {
  const player = document.querySelector('.player')
  const video = player.querySelector('video')
  const controls = player.querySelector('.transport')
  const toggle = controls.querySelector('.playback')
  const elapsed = controls.querySelector('.elapsed')
  const seek = controls.querySelector('input')
  const expand = controls.querySelector('.expand')
  const links = Array.from(document.querySelectorAll('#chapters a'))
  const starts = links.map(link => Number(link.hash.slice(3)))
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let current = -1
  let fetching = false
  let playWhenReady = false
  let pendingTime = 0
  let inView = false
  let resume = !reduced.matches && !navigator.connection?.saveData

  const clock = time => '0:' + String(Math.floor(time)).padStart(2, '0')

  // Leave a gap in the track at each cut. The preview sheet is six columns
  // wide with one still per second, so hovering never seeks the playing movie.
  const gaps = starts.slice(1).map(time => {
    const x = time / seek.max * 100 + '%'
    return `transparent calc(${x} - 2px), #142923 0 calc(${x} + 2px), transparent 0`
  })
  seek.style.setProperty('--cuts', 'linear-gradient(to right,' + gaps.join(',') + ')')
  const preview = controls.querySelector('.preview')
  seek.addEventListener('pointermove', event => {
    const rect = seek.getBoundingClientRect()
    const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left - 6) / (rect.width - 12)))
    const time = Math.floor(fraction * seek.max)
    const index = Math.min(time, seek.max - 1)
    preview.style.setProperty('--x', fraction * 100 + '%')
    preview.style.backgroundPosition = (index % 6) * 20 + '% ' + Math.floor(index / 6) * 25 + '%'
    preview.dataset.time = clock(time)
    preview.hidden = false
  })
  seek.addEventListener('pointerleave', () => { preview.hidden = true })

  function syncPosition() {
    const time = video.readyState ? video.currentTime : pendingTime
    seek.value = time
    seek.setAttribute('aria-valuetext', Math.floor(time) + ' seconds')
    seek.style.setProperty('--position', time / seek.max * 100 + '%')
    elapsed.textContent = clock(time)
    const index = starts.findLastIndex(start => time >= start)
    if (current === index) return
    links[current]?.removeAttribute('aria-current')
    links[index].setAttribute('aria-current', 'step')
    // The message composer is at the far right of the desktop.
    player.classList.toggle('composer', index === 2)
    current = index
  }

  function syncPlayback() {
    const playing = playWhenReady || !video.paused
    const label = video.ended ? 'Replay' : playing ? 'Pause' : 'Play'
    toggle.setAttribute('aria-label', label + ' walkthrough')
    toggle.classList.toggle('playing', playing)
    toggle.classList.toggle('ended', video.ended)
  }

  // The static host returns the entire MP4 even for a Range request.
  // A local object URL makes every chapter seekable from the first play.
  async function load() {
    if (fetching || video.src.startsWith('blob:')) return
    fetching = true
    player.setAttribute('aria-busy', 'true')
    try {
      const response = await fetch(video.src)
      if (!response.ok) throw new Error('Walkthrough unavailable')
      const blob = await response.blob()
      video.src = URL.createObjectURL(blob)
      video.preload = 'metadata'
      if (playWhenReady) video.play().catch(() => syncPlayback())
    } catch {
      pause()
      resume = false
      player.removeAttribute('aria-busy')
      elapsed.textContent = 'Retry'
    } finally {
      fetching = false
    }
  }

  video.addEventListener('loadedmetadata', () => {
    player.removeAttribute('aria-busy')
    video.currentTime = pendingTime
    playWhenReady = false
    syncPlayback()
  }, { once: true })

  function play() {
    resume = true
    playWhenReady = !video.readyState
    if (!video.src.startsWith('blob:')) load()
    else video.play().catch(() => syncPlayback())
    syncPlayback()
  }

  function pause() {
    playWhenReady = false
    video.pause()
    syncPlayback()
  }

  function togglePlayback() {
    if (video.paused && !playWhenReady) play()
    else {
      resume = false
      pause()
    }
  }

  function jump(time) {
    pendingTime = time
    if (video.readyState) video.currentTime = time
    else load()
    syncPosition()
  }

  function updateVisibility() {
    if (document.hidden || viewer.open || !inView) pause()
    else if (resume) play()
  }

  for (const event of ['timeupdate', 'seeking', 'loadedmetadata']) video.addEventListener(event, syncPosition)
  for (const event of ['play', 'pause', 'ended', 'seeked']) video.addEventListener(event, syncPlayback)
  video.addEventListener('ended', () => { resume = false })
  video.addEventListener('click', togglePlayback)
  toggle.addEventListener('click', togglePlayback)
  seek.addEventListener('input', () => jump(Number(seek.value)))

  links.forEach((link, index) => link.addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey) return
    event.preventDefault()
    jump(starts[index])
    player.scrollIntoView({ block: 'nearest' })
    play()
  }))

  if (document.fullscreenEnabled) {
    expand.addEventListener('click', () => {
      if (document.fullscreenElement) document.exitFullscreen()
      else player.requestFullscreen()
    })
    player.addEventListener('fullscreenchange', () => {
      expand.setAttribute('aria-label', document.fullscreenElement ? 'Exit full screen' : 'Full screen')
    })
  } else if (video.webkitEnterFullscreen) {
    expand.addEventListener('click', () => {
      if (!video.readyState) {
        video.addEventListener('loadedmetadata', () => video.webkitEnterFullscreen(), { once: true })
        play()
      } else video.webkitEnterFullscreen()
    })
  } else expand.hidden = true

  // Fetch shortly before scrolling to the player, unless playback is opt-in.
  const nearby = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting) return
    nearby.disconnect()
    if (resume) load()
  }, { rootMargin: '250px' })
  nearby.observe(player)

  // Start once when the action is in view. A deliberate pause survives scrolling.
  new IntersectionObserver(([entry]) => {
    if (entry.intersectionRatio >= .6) inView = true
    else if (!entry.isIntersecting) inView = false
    else return
    updateVisibility()
  }, { threshold: [0, .6] }).observe(player)
  document.addEventListener('visibilitychange', updateVisibility)
  viewer.addEventListener('close', updateVisibility)
  reduced.addEventListener('change', () => {
    resume = false
    pause()
  })
  controls.hidden = false
  video.controls = false
  syncPosition()
  syncPlayback()
  return pause
}

document.addEventListener('DOMContentLoaded', () => {
  const theme = document.querySelector('#theme')
  theme.hidden = false
  setTheme(root.dataset.theme)
  theme.addEventListener('click', () => {
    choice = root.dataset.theme === 'dark' ? 'light' : 'dark'
    setTheme(choice)
    try { localStorage.setItem('theme', choice) } catch {}
  })

  const menu = document.querySelector('#menu')
  const header = document.querySelector('header')
  menu.hidden = false
  function toggleMenu(open) {
    header.classList.toggle('expanded', open)
    menu.setAttribute('aria-expanded', String(open))
    if (open) header.querySelector('nav a').focus()
  }
  menu.addEventListener('click', () => toggleMenu(!header.classList.contains('expanded')))
  document.addEventListener('click', event => {
    if (!menu.contains(event.target)) toggleMenu(false)
  })
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && header.classList.contains('expanded')) {
      toggleMenu(false)
      menu.focus()
    }
  })

  const viewer = document.querySelector('dialog')
  if (!viewer) return

  setupClients()
  setupModel()
  setupInvestigation()
  setupDelivery()

  const video = viewer.querySelector('video')
  const pauseWalkthrough = setupWalkthrough(viewer)
  document.querySelector('#watch').addEventListener('click', event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || !viewer.showModal) return
    event.preventDefault()
    pauseWalkthrough()
    viewer.showModal()
    video.play().catch(() => {}) // Native controls remain available.
  })
  viewer.querySelector('button').addEventListener('click', () => viewer.close())
  viewer.addEventListener('click', event => {
    if (event.target === viewer) viewer.close()
  })
  viewer.addEventListener('close', () => video.pause())
})
