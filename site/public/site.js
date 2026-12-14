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
  const buttons = document.querySelectorAll('[data-view]')
  const captions = document.querySelectorAll('.explain p')
  buttons.forEach(button => button.addEventListener('click', () => {
    document.querySelector('.canvas').dataset.state = button.dataset.view
    buttons.forEach((item, i) => {
      item.setAttribute('aria-pressed', String(item === button))
      captions[i].hidden = item !== button
    })
  }))

  const video = viewer.querySelector('video')
  const image = viewer.querySelector('img')
  document.querySelectorAll('#watch, .shots a').forEach(link => {
    link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || !viewer.showModal) return
      event.preventDefault()
      const shot = link.querySelector('img')
      video.hidden = !!shot
      image.hidden = !shot
      if (shot) {
        image.src = shot.src
        image.alt = shot.alt
      }
      viewer.showModal()
      if (!shot) video.play().catch(() => {}) // Native controls remain available.
    })
  })
  viewer.querySelector('button').addEventListener('click', () => viewer.close())
  viewer.addEventListener('click', event => {
    if (event.target === viewer) viewer.close()
  })
  viewer.addEventListener('close', () => video.pause())
})
