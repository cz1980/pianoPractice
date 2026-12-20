'use strict'
const xmlText = (node) => new XMLSerializer().serializeToString(node)
const q = (el, path) => el?.querySelector(path),
  all = (el, path) => Array.from(el.querySelectorAll(path))
const val = (el, path, fallback = '') => q(el, path)?.textContent?.trim() || fallback
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const steps = 'CDEFGAB',
  pcs = [0, 2, 4, 5, 7, 9, 11]
const pitchName = (m) =>
  ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][Math.round(m) % 12] +
  (Math.floor(m / 12) - 1)
function parseXML(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.querySelector('parsererror')) throw Error('MusicXML 文档损坏或编码不正确')
  return doc
}
function scoreXML(text) {
  const d = parseXML(text)
  if (d.documentElement.localName === 'score-timewise') {
    const old = d.documentElement,
      next = el(d, 'score-partwise', undefined, { version: old.getAttribute('version') || '4.0' })
    for (const child of [...old.children]) if (child.localName !== 'measure') next.append(child)
    for (const def of all(next, 'score-part')) {
      const id = def.getAttribute('id'),
        part = el(d, 'part', undefined, { id })
      for (const m of all(old, 'measure')) {
        const src = [...m.children].find((p) => p.getAttribute('id') === id)
        const measure = m.cloneNode(false)
        if (src) measure.append(...src.childNodes)
        part.append(measure)
      }
      next.append(part)
    }
    d.replaceChild(next, old)
  }
  if (d.documentElement.localName !== 'score-partwise' || !q(d, 'part > measure'))
    throw Error('请使用包含小节的 MusicXML 文件')
  return d
}
function decode(bytes) {
  const enc =
    bytes[0] === 255
      ? 'utf-16le'
      : bytes[0] === 254
        ? 'utf-16be'
        : new TextDecoder().decode(bytes.slice(0, 140)).match(/encoding=['"]([^'"]+)/i)?.[1] || 'utf-8'
  return new TextDecoder(enc).decode(bytes)
}
function readXML(bytes) {
  if (bytes[0] !== 80 || bytes[1] !== 75) return decode(bytes)
  const files = fflate.unzipSync(bytes, {
    filter: (f) => /\.musicxml$|\.xml$/i.test(f.name) && f.originalSize < 80000000,
  })
  const meta = files['META-INF/container.xml']
  const key = meta && q(parseXML(decode(meta)), 'rootfile')?.getAttribute('full-path')
  const data = files[key] || files[Object.keys(files).find((k) => !k.startsWith('META-INF/'))]
  if (!data) throw Error('MXL 中没有找到主谱')
  return decode(data)
}
function el(doc, tag, text, attrs = {}) {
  const node = doc.createElement(tag)
  if (text !== undefined) node.textContent = text
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}
function timeInfo(t) {
  const a = val(t, 'beats', '4'),
    b = Number(val(t, 'beat-type', 4))
  return { sig: a + '/' + b, len: (a.split('+').reduce((s, x) => s + Number(x), 0) * 4) / b || 4 }
}
function inspect(doc) {
  const parts = all(doc, 'score-partwise > part'),
    tracks = [],
    notes = [],
    warnings = []
  const bars = Array.from({ length: Math.max(...parts.map((p) => all(p, 'measure').length)) }, (_, i) => ({
    i,
    parts: [],
    notes: [],
    len: 0,
    actual: 0,
  }))
  let original = 0
  parts.forEach((part, pi) => {
    let div = 1,
      key = 0,
      meter = timeInfo(),
      clefs = {},
      staves = 1,
      transpose = 0,
      vel = 82
    const base = tracks.length
    const count = clamp(
      all(part, 'staves,note > staff').reduce((v, x) => Math.max(v, Number(x.textContent) || 1), 1),
      1,
      64,
    )
    for (let s = 1; s <= count; s++)
      tracks.push({
        pi,
        s,
        name: val(all(doc, 'score-part')[pi], 'part-name', 'P' + (pi + 1)) + (count > 1 ? ' ' + s : ''),
      })
    all(part, 'measure').forEach((m, i) => {
      const bar = bars[i]
      let t = 0,
        prev = 0,
        extent = 0
      for (const c of m.children) {
        if (c.localName === 'attributes') {
          div = Number(val(c, 'divisions', div)) || 1
          key = Number(val(c, 'fifths', key))
          if (q(c, 'time')) meter = timeInfo(q(c, 'time'))
          if (q(c, 'transpose'))
            transpose = Number(val(c, 'chromatic', 0)) + 12 * Number(val(c, 'octave-change', 0))
          staves = Number(val(c, 'staves', staves))
          for (const cl of all(c, 'clef')) clefs[cl.getAttribute('number') || 1] = val(cl, 'sign')
        }
        if (c.localName === 'direction' || c.localName === 'sound') {
          const snd = c.localName === 'sound' ? c : q(c, 'sound')
          const bpm = Number(snd?.getAttribute('tempo') || val(c, 'per-minute'))
          if (bpm > 0) {
            bar.bpm = clamp(bpm, 10, 500)
            original ||= bar.bpm
          }
          const dyn = Number(snd?.getAttribute('dynamics'))
          const name = q(c, 'dynamics')?.firstElementChild?.localName
          vel = dyn
            ? clamp(Math.round(dyn * 0.9), 1, 127)
            : { ppp: 28, pp: 40, p: 55, mp: 68, mf: 82, f: 96, ff: 111, fff: 122 }[name] || vel
        }
        const dur = Number(val(c, 'duration', 0)) / div
        if (c.localName === 'backup') t = Math.max(0, t - dur)
        if (c.localName === 'forward') {
          t += dur
          extent = Math.max(t, extent)
        }
        if (c.localName !== 'note') continue
        const chord = !!q(c, 'chord'),
          offset = chord ? prev : t,
          voice = val(c, 'voice', '1')
        const staff = Number(val(c, 'staff', 1)),
          track = base + staff - 1
        const pitch = q(c, 'pitch'),
          midi = pitch
            ? (Number(val(pitch, 'octave')) + 1) * 12 +
              pcs[steps.indexOf(val(pitch, 'step'))] +
              Number(val(pitch, 'alter', 0))
            : null
        const n = {
          node: c,
          grace: !!q(c, 'grace'),
          id: 'sdn' + notes.length,
          bar: i,
          offset,
          dur,
          div,
          key,
          voice,
          staff,
          track,
          pi,
          midi,
          transpose,
          chord,
          vel: clamp(Math.round(Number(c.getAttribute('dynamics')) * 0.9 || vel), 1, 127),
          tie: !!q(c, 'tie[type=start],tied[type=start]'),
          stop: !!q(c, 'tie[type=stop],tied[type=stop]'),
        }
        notes.push(n)
        bar.notes.push(n)
        if (!chord) {
          prev = t
          t += dur
        }
        extent = Math.max(extent, offset + dur)
      }
      if (
        extent > meter.len + 0.002 ||
        (extent < meter.len - 0.002 &&
          (i > 0 || extent === 0) &&
          m.getAttribute('implicit') !== 'yes' &&
          !q(m, 'multiple-rest'))
      ) {
        warnings.push({ i, pi, actual: extent, expected: meter.len })
      }
      bar.parts[pi] = { m, div, key, meter, clefs: { ...clefs }, staves }
      bar.actual = Math.max(bar.actual, extent)
      bar.len = Math.max(bar.len, meter.len)
      if (q(m, 'repeat[direction=forward]')) bar.start = true
      const rep = q(m, 'repeat[direction=backward]')
      if (rep) bar.repeat = clamp(Number(rep.getAttribute('times') || 2), 2, 8)
    })
  })
  let at = 0,
    bpm = original || 120
  for (const bar of bars) {
    if (bar.bpm) bpm = bar.bpm
    bar.tempo = bpm
    bar.at = at
    if (bar.actual > 0 && (bar.i === 0 || bar.parts[0]?.m.getAttribute('implicit') === 'yes'))
      bar.len = bar.actual
    bar.len = Math.max(bar.len, bar.actual, 0.01)
    for (const n of bar.notes) n.at = at + n.offset
    at += bar.len
  }
  return {
    parts,
    bars,
    tracks,
    notes,
    warnings,
    original,
    length: at,
    title: val(doc, 'work-title') || val(doc, 'movement-title'),
    composer: val(doc, 'creator[type=composer]') || val(doc, 'creator'),
  }
}
