// Fitted line icons for the web studies. The native app uses SF Symbols.
const strokes = {
  back:'M15.5 4 7.5 12l8 8',next:'M9 5l7 7-7 7',down:'M5 9l7 7 7-7',send:'M12 20V4m-7 7 7-7 7 7',
  plus:'M12 4v16M4 12h16',x:'M6 6l12 12M6 18 18 6',check:'m4 12 5 5L20 6',
  compose:'M12 5H6Q3 5 3 8v10q0 3 3 3h10q3 0 3-3v-6M10 14l.8-3.3L19 2.5q1-1 2.3.2t.1 2.3L13 13.3z',
  monitor:'M5 4h14q2 0 2 2v10H3V6q0-2 2-2ZM2 19h20',
  folder:'M2 7q0-3 3-3h4l2.5 2.5H19q3 0 3 3V17q0 3-3 3H5q-3 0-3-3ZM2 9.5h20',
  layers:'M12 3 1.8 8 12 13 22.2 8ZM2 12l10 5 10-5M2 16l10 5 10-5',
  search:'M17.2 10.3a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15.5 15.5 21 21',
  reset:'M4 10a8.5 8.5 0 1 1 .8 6M4 4v6h6',
  shield:'M12 2c2 1.5 6 3 9 3v5q0 8-9 12Q3 18 3 10V5q5-.4 9-3Zm-4 9 3 3 5-5',
  file:'M14 2H6Q4 2 4 4v16q0 2 2 2h12q2 0 2-2V8ZM14 2v6h6M8 13h8M8 17h6',
  branch:'M6 15V7M6 7a2.4 2.4 0 1 0 0-4.8A2.4 2.4 0 1 0 6 7ZM6 20a2.4 2.4 0 1 0 0-4.8A2.4 2.4 0 1 0 6 20ZM18 8a2.4 2.4 0 1 0 0-4.8A2.4 2.4 0 1 0 18 8ZM18 8c0 7-9 3-10 8',
  settings:'M3 7h4m5 0h9M7 7a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0ZM3 17h10m5 0h3M13 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 1 0-5 0Z',
  scan:'M3 8V5q0-2 2-2h3m8 0h3q2 0 2 2v3m0 8v3q0 2-2 2h-3m-8 0H5q-2 0-2-2v-3M3 12h18',
  clock:'M21 12a9 9 0 1 0-18 0 9 9 0 1 0 18 0M12 6v6l4 2',
  chat:'M12 3C.7 3-1 14 6 18l-1 3.5 5-2.3C25 21 26 3 12 3Z',
  wave:'M2 12h4l3-8 5 16 3-8h5',
  lock:'M7 11V8a5 5 0 1 1 10 0v3M6 11h12q2 0 2 2v6q0 2-2 2H6q-2 0-2-2v-6q0-2 2-2ZM12 15v2',
  expand:'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  list:'M8 5h13M8 12h13M8 19h13M3 5h.5M3 12h.5M3 19h.5',
  more:'M4 12h.1m7.8 0h.1m7.9 0h.1',
  terminal:'m4 6 6 6-6 6m8 0h8'
}
function icon(name,size=22,weight=1.85) {
  return '<svg width="'+size+'" height="'+size+'" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" stroke-width="'+(name==='more'?3.6:weight)+'"><path d="'+strokes[name]+'"/></svg>'
}
const statusBar = `<div class="status" aria-hidden="true"><b>9:41</b><i></i>
  <svg width="78" height="16" viewBox="0 0 78 16" fill="currentColor">
  <rect y="9" width="3.6" height="5" rx="1"/><rect x="5" y="7" width="3.6" height="7" rx="1"/><rect x="10" y="4" width="3.6" height="10" rx="1"/><rect x="15" y="2" width="3.6" height="12" rx="1"/>
  <path d="M24 5q9-8 18 0l-2 2.1q-7-6-14 0zm3.1 3.4q6-5.4 11.8 0L37 10.5q-4-3.3-8 0zm3.1 3.3q2.8-2.5 5.6 0L33 15Z"/>
  <rect x="48" y="2" width="25" height="12.5" rx="3.5" fill="none" stroke="currentColor" opacity=".5"/><rect x="50" y="4" width="21" height="8.5" rx="2"/><path opacity=".6" d="M75 6q4 2 0 4Z"/>
  </svg></div>`
