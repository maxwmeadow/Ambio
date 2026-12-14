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

  const buttons = document.querySelectorAll('[data-view]')
  const captions = document.querySelectorAll('.example figcaption span')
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
