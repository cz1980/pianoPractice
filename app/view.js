'use strict'
const $ = (id) => document.getElementById(id)
const text = (id, v) => {
  if ($(id).textContent !== String(v)) $(id).textContent = v
}
const esc = (s) =>
  String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const icon = (name) => '<i data-lucide="' + name + '"></i>'
const icons = () => lucide.createIcons()
const clock = (ms) =>
  [Math.floor(Math.max(0, ms) / 60000), Math.floor(Math.max(0, ms) / 1000) % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
const modes = { note: '音符练习', rhythm: '节奏练习', full: '综合练习' },
  hands = { L: '左手', R: '右手', both: '双手' }
let toastId
function toast(s) {
  text('toast', s)
  $('toast').hidden = false
  clearTimeout(toastId)
  toastId = setTimeout(() => ($('toast').hidden = true), 3700)
}
// Verovio only draws accidentals when MusicXML carries an explicit <accidental>;
// a bare <alter> becomes accid.ges (playback only). Fill in visible accidentals
// from key signatures and per-measure accidental state before rendering.
function addAccidentals(root) {
  const sharps = 'FCGDAEB',
    flats = 'BEADGCF',
    names = { '-2': 'flat-flat', '-1': 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' },
    values = { 'flat-flat': -2, flat: -1, natural: 0, sharp: 1, 'double-sharp': 2 }
  const after = ['time-modification', 'stem', 'notehead', 'notehead-text', 'staff', 'beam', 'notations', 'lyric', 'play', 'listen']
  for (const part of all(root, 'part')) {
    let key = {}
    for (const m of all(part, 'measure')) {
      const state = new Map()
      for (const c of [...m.children]) {
        if (c.localName === 'attributes') {
          const k = q(c, 'key > fifths')
          if (k) {
            const f = Number(k.textContent.trim()) || 0
            key = {}
            for (let i = 0; i < Math.abs(f); i++) key[(f > 0 ? sharps : flats)[i]] = f > 0 ? 1 : -1
            state.clear()
          }
          continue
        }
        if (c.localName !== 'note') continue
        const p = q(c, 'pitch')
        if (!p) continue
        const id = val(c, 'staff', '1') + ':' + val(p, 'step') + val(p, 'octave', '4')
        const alter = Number(val(p, 'alter', 0)) || 0
        const acc = q(c, 'accidental')
        if (acc) {
          const v = values[acc.textContent.trim()]
          if (v !== undefined) state.set(id, v)
          continue
        }
        const cur = state.has(id) ? state.get(id) : key[val(p, 'step')] || 0
        const tied = !!q(c, 'tie[type=stop],tied[type=stop]') && !q(c, 'tie[type=start],tied[type=start]')
        if (alter !== cur && !tied && names[String(alter)]) {
          const el = root.createElement('accidental')
          el.textContent = names[String(alter)]
          c.insertBefore(el, [...c.children].find((n) => after.includes(n.localName)) || null)
        }
        state.set(id, alter)
      }
    }
  }
}
class ScoreView {
  constructor() {
    this.vrv = new verovio.toolkit()
    this.zoom = 1
    this.follow = true
    this.paged = false
    $('minus').onclick = () => this.scale(this.zoom - 0.1)
    $('plus').onclick = () => this.scale(this.zoom + 0.1)
    $('zoom').onclick = () => this.scale(1)
    $('layout').onclick = () => {
      this.paged = !this.paged
      text('layout', this.paged ? '整页' : '连续')
      this.showPage(this.currentPage())
      this.scale(this.zoom)
    }
    $('back').onclick = () => this.showPage(this.page - 1)
    $('next').onclick = () => this.showPage(this.page + 1)
    $('follow').onclick = () => {
      this.follow = !this.follow
      $('follow').classList.toggle('chosen', this.follow)
      if (this.follow) this.focus(this.index, true)
    }
    this.markers = []
    new ResizeObserver(() => {
      cancelAnimationFrame(this.resize)
      this.resize = requestAnimationFrame(() => this.scale(this.zoom))
    }).observe($('viewport'))
  }
  load(doc, s) {
    const copy = doc.cloneNode(true)
    all(copy, 'note').forEach((n, i) => n.setAttribute('id', 'sdn' + i))
    all(q(copy, 'part'), 'measure').forEach((m, i) => m.setAttribute('id', 'sdm' + i))
    all(copy, 'credit,defaults > page-layout').forEach((n) => n.remove())
    addAccidentals(copy)
    const v = this.vrv
    v.setOptions({
      inputFrom: 'musicxml',
      pageWidth: 2010,
      pageHeight: 2760,
      adjustPageHeight: true,
      scale: 40,
      svgViewBox: true,
      breaks: 'auto',
      header: 'none',
      footer: 'none',
      pageMarginTop: 25,
      pageMarginBottom: 50,
      pageMarginLeft: 58,
      pageMarginRight: 58,
      spacingStaff: 9,
      spacingSystem: 12,
    })
    if (!v.loadData(xmlText(copy.documentElement)) || !v.getPageCount()) throw Error('无法排版这份乐谱')
    const tmp = document.createElement('template')
    tmp.innerHTML = Array.from({ length: v.getPageCount() }, (_, i) => v.renderToSVG(i + 1)).join('')
    all(tmp.content, 'script,foreignObject,image,a').forEach((e) => e.remove())
    $('sheets').replaceChildren(tmp.content)
    text('song', s.title)
    text('title', s.title)
    text('composer', s.composer)
    this.pages = [...$('sheets').children]
    this.measures = []
    all($('sheets'), '.measure').forEach((g, i) => {
      const b = /^sdm\d+$/.test(g.id) ? Number(g.id.slice(3)) : i
      this.measures[b] = g
      g.dataset.index = b
    })
    this.index = -1
    this.showPage(0)
    this.scale(1)
    $('viewport').scrollTo(0, 0)
  }
  currentPage() {
    return Math.max(
      0,
      this.pages.findIndex((p) => p.contains(this.measures[this.index])),
    )
  }
  showPage(index) {
    this.page = clamp(index, 0, this.pages.length - 1)
    this.pages.forEach((p, i) => (p.style.display = this.paged && i !== this.page ? 'none' : 'block'))
    $('heading').hidden = this.paged && this.page > 0
    $('paging').hidden = !this.paged
    text('pageNo', this.page + 1 + ' / ' + this.pages.length)
    $('back').disabled = !this.page
    $('next').disabled = this.page === this.pages.length - 1
    this.scale(this.zoom)
  }
  scale(z) {
    this.zoom = clamp(z, 0.55, 2.4)
    text('zoom', Math.round(100 * this.zoom) + '%')
    let width = $('viewport').clientWidth - 28
    if (width <= 0 || !this.pages) return
    if (this.paged) {
      const box = this.pages[this.page].viewBox.baseVal
      width = Math.min(
        width,
        (($('viewport').clientHeight - 82 - $('heading').offsetHeight) * box.width) / box.height,
      )
    }
    $('paper').style.width = Math.round(Math.max(width, 160) * this.zoom) + 'px'
  }
  clear() {
    all($('sheets'), '[data-grade]').forEach((n) => n.removeAttribute('data-grade'))
    this.targets([])
    this.index = -1
  }
  paint(e, status) {
    for (const id of e.ids) {
      const n = $(id)
      if (n) n.dataset.grade = status
    }
  }
  targets(group) {
    this.markers.forEach((n) => n.classList.remove('aim'))
    this.markers = []
    for (const e of group) {
      const n = $(e.ids[0])
      if (n) {
        n.classList.add('aim')
        this.markers.push(n)
      }
    }
    for (const [hand, id] of [
      ['L', 'left'],
      ['R', 'right'],
    ]) {
      const notes = group
        .filter((e) => e.hands.includes(hand))
        .map((e) => (e.pitch == null ? '任意键' : pitchName(e.pitch)))
      text(id, notes.join('  ') || '—')
    }
    all($('keyboard'), '.expected').forEach((n) => n.classList.remove('expected'))
    for (const e of group) if (e.pitch != null) $('k' + e.pitch)?.classList.add('expected')
  }
  focus(i, force = false) {
    if (i === this.index && !force) return
    this.index = i
    this.highlight?.remove()
    const g = this.measures[i]
    if (!g) return
    if (this.paged && (this.follow || force) && this.page !== this.currentPage())
      this.showPage(this.currentPage())
    const box = g.getBBox(),
      rect = document.createElementNS(g.namespaceURI, 'rect')
    for (const [k, v] of Object.entries({
      x: box.x - 24,
      y: box.y - 90,
      stroke: 'none',
      width: box.width + 48,
      height: box.height + 180,
      rx: 48,
      fill: '#e0f4ee',
    }))
      rect.setAttribute(k, v)
    g.prepend(rect)
    this.highlight = rect
    if (!this.follow && !force) return
    const r = g.getBoundingClientRect(),
      v = $('viewport').getBoundingClientRect()
    if (r.bottom > v.bottom - 35 || r.top < v.top + 8 || r.right > v.right || r.left < v.left) {
      g.scrollIntoView({ behavior: force ? 'instant' : 'smooth', block: 'center', inline: 'nearest' })
    }
  }
}
const dbReady = new Promise((resolve, reject) => {
  const req = indexedDB.open('piano-studio', 1)
  req.onupgradeneeded = () => {
    for (const name of ['scores', 'reports']) req.result.createObjectStore(name, { keyPath: 'id' })
  }
  req.onsuccess = () => resolve(req.result)
  req.onerror = () => reject(req.error)
})
async function storeData(name, op, arg) {
  const db = await dbReady
  return new Promise((resolve, reject) => {
    const t = db.transaction(name, op === 'getAll' ? 'readonly' : 'readwrite')
    const req = t.objectStore(name)[op](arg)
    t.oncomplete = () => resolve(req.result)
    t.onabort = () => reject(t.error)
  })
}
