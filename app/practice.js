'use strict'
const rhythmDefaults = { L: 48, R: 72, split: true }
function practicePreferences(saved) {
  const prefs = { ...rhythmDefaults, ...saved }
  // Upgrade the original defaults only once. Keep later manual choices.
  if (!saved.timingVersion) {
    if (saved.L === 48 && saved.R === 60) Object.assign(prefs, rhythmDefaults)
    if (Math.abs(saved.delay) > saved.tol) prefs.delay = 0
  }
  return prefs
}

// Use original, uncompensated attack times. Never overwrite the saved report.
function reviewRhythm(score, report) {
  const c = report.config
  if (
    !report.natural ||
    c.mode !== 'rhythm' ||
    !c.delay ||
    !report.recording.length ||
    c.to >= score.bars.length
  )
    return null
  const test = new Practice(score, { ...c, delay: 0 })
  if (test.events.length !== report.total) return null
  for (const [at, pitch] of report.recording) test.press(pitch, at)
  test.tick(Infinity)
  return test.report(report.ms)
}
// MusicXML offsets are quarter notes. BPM counts denominator beats.
// Keep one attack for tied notes, one physical key for a unison.
function timeline(score, c) {
  const bars = [],
    events = [],
    beats = [],
    ties = new Map(),
    groups = new Map()
  const interval = 60000 / c.bpm
  let ms = 0
  for (const b of score.bars.slice(c.from, c.to + 1)) {
    const sig = c.meter || b.parts.find(Boolean).meter.sig
    const [top, den] = sig.split('/'),
      count = top.split('+').reduce((s, n) => s + Number(n), 0)
    if (!(count >= 1 && count <= 64 && +den > 0 && +den <= 128 && Number.isFinite(b.len) && b.len < 5000))
      throw Error('不支持的拍号或小节长度')
    const quarter = (interval * Number(den)) / 4
    bars.push({ bar: b.i, at: ms, sig, count })
    if (!c.meter)
      for (let j = 0; j * interval < b.len * quarter - 0.001; j++)
        beats.push({ at: ms + j * interval, beat: j % count, count })
    for (const n of [...b.notes].sort((a, b) => a.offset - b.offset)) {
      if (
        n.grace ||
        n.midi === null ||
        !Number.isFinite(n.midi) ||
        n.node.getAttribute('print-object') === 'no'
      )
        continue
      const hand = n.track === 0 ? 'R' : 'L',
        pitch = Math.round(n.midi + n.transpose)
      if (c.hand !== 'both' && c.hand !== hand) continue
      const key = [n.track, n.voice, pitch].join('/'),
        tied = ties.get(key)
      if (n.stop && tied && Math.abs(tied.end - n.at) < 0.001) {
        tied.event.ids.push(n.id)
        tied.end = n.at + n.dur
        if (!n.tie) ties.delete(key)
        continue
      }
      const at = Math.round((ms + n.offset * quarter) * 1000) / 1000
      const rhythm = c.mode === 'rhythm',
        any = rhythm && !c.split
      const id = at + '@' + (rhythm ? (any ? '*' : hand) : pitch)
      let e = groups.get(id)
      if (!e) {
        e = {
          at,
          bar: b.i,
          pitch: rhythm ? (any ? null : c[hand]) : pitch,
          hands: [],
          ids: [],
          state: '',
          errors: 0,
        }
        events.push(e)
        groups.set(id, e)
      }
      if (!e.hands.includes(hand)) e.hands.push(hand)
      e.ids.push(n.id)
      if (n.tie) ties.set(key, { event: e, end: n.at + n.dur })
    }
    ms += b.len * quarter
  }
  if (c.meter) {
    const count = bars[0].count
    for (let j = 0; j * interval < ms - 0.001; j++) beats.push({ at: j * interval, beat: j % count, count })
  }
  events.sort((a, b) => a.at - b.at)
  return { events, bars, beats, interval, length: ms, lead: bars[0].count * c.lead * interval }
}
function lastAt(list, t) {
  let l = 0,
    r = list.length
  while (l < r) {
    const m = (l + r) >> 1
    if (list[m].at <= t) l = m + 1
    else r = m
  }
  return Math.max(0, l - 1)
}
class Practice {
  constructor(score, config, paint = () => {}) {
    this.c = { ...config }
    Object.assign(this, timeline(score, this.c))
    this.paint = paint
    this.free = config.mode === 'note'
    this.extra = []
    this.misses = 0
    this.done = 0
    this.good = 0
    this.cursor = 0
    this.startIndex = 0
    this.lanes = (this.free && config.independent ? ['L', 'R'] : ['*']).map((h) => ({
      i: 0,
      events: this.events.filter((e) => h === '*' || e.hands.includes(h)),
    }))
  }
  // Both markers must point to the same attack, including during the
  // interval between the last keystroke of one bar and the next downbeat.
  position(t) {
    if (this.free) return { bar: this.events[this.cursor]?.bar ?? this.c.to, cursor: this.cursor }
    const clockBar = this.bars[lastAt(this.bars, t)].bar
    let cursor = this.cursor
    while (cursor < this.events.length && (this.events[cursor].state || this.events[cursor].bar < clockBar))
      cursor++
    const next = this.events[cursor]
    // Don't jump across bars of rests or show a future attack on another page.
    if (
      next &&
      next.bar > clockBar &&
      (next.bar > clockBar + 1 || next.at - t > this.interval + this.c.tol)
    )
      return { bar: clockBar, cursor: this.events.length }
    return { bar: next?.bar ?? clockBar, cursor }
  }
  targets(cursor = this.cursor) {
    if (!this.free) {
      const first = this.events[cursor],
        out = []
      for (let j = cursor; j < this.events.length && this.events[j].at === first.at; j++)
        if (!this.events[j].state) out.push(this.events[j])
      return out
    }
    const out = new Set()
    for (const lane of this.lanes) {
      const list = lane.events
      while (list[lane.i]?.state) lane.i++
      for (let i = lane.i; i < list.length && list[i].at === list[lane.i].at; i++)
        if (!list[i].state) out.add(list[i])
    }
    return [...out]
  }
  commit(e, state, delta) {
    e.state = state
    e.delta = delta
    this.done++
    if (state === 'miss') this.misses++
    if (state === 'ok' && !e.errors) this.good++
    while (this.events[this.cursor]?.state) this.cursor++
    this.paint(e, state)
  }
  tick(t) {
    if (this.free) return
    while (this.cursor < this.events.length && this.events[this.cursor].at + this.c.tol < t) {
      const e = this.events[this.cursor]
      if (e.pending != null) {
        const diff = e.pending - e.at
        this.commit(e, Math.abs(diff) <= this.c.tol ? 'pitch' : 'both', diff)
      } else this.commit(e, 'miss')
    }
  }
  wrong(t, bar) {
    this.extra.push({ at: t, bar })
    return { status: 'extra' }
  }
  input(key, rawTime, midi) {
    if (this.free) return rawTime < 0 ? null : this.press(key, rawTime)
    const adjusted = rawTime - (midi ? this.c.delay : 0)
    if (adjusted < -this.c.tol && rawTime < 0) return null
    return this.press(key, adjusted)
  }
  press(key, t) {
    if (this.free) {
      const group = this.targets(),
        match = group.find((e) => e.pitch === key)
      if (!match) {
        if (!group.length) return this.wrong(t, group[0]?.bar)
        const e = group
          .filter((x) => x.down == null)
          .sort((a, b) => Math.abs(a.pitch - key) - Math.abs(b.pitch - key))[0]
        if (!e) return this.wrong(t, group[0]?.bar)
        e.errors++
        this.paint(e, 'pitch')
        return { status: 'pitch', e }
      }
      if (match.down != null) return this.wrong(t, match.bar)
      match.down = key
      this.paint(match, 'ok')
      const chord = group.filter((e) => !this.c.independent || e.hands.some((h) => match.hands.includes(h)))
      const finished = chord.every((e) => e.down != null)
      if (finished) for (const e of chord) this.commit(e, 'ok')
      return { status: finished ? 'ok' : 'hold', e: match }
    }
    this.tick(t)
    const { tol, mode } = this.c
    // Nearest onset wins. Never consume a later target for a stray key.
    const window = Math.max(tol, Math.min(330, this.interval * 0.45))
    let nearest = null
    for (let i = this.startIndex; i < this.events.length; i++) {
      const e = this.events[i]
      if (e.at < t - window) {
        this.startIndex = i + 1
        continue
      }
      if (e.at > t + window) break
      if (mode === 'rhythm' && e.pitch != null && e.pitch !== key) continue
      if (nearest === null || Math.abs(t - e.at) < Math.abs(t - nearest)) nearest = e.at
    }
    const bar = this.bars[lastAt(this.bars, t)].bar
    if (nearest === null) return this.wrong(t, bar)
    const cand = []
    for (let j = this.startIndex; j < this.events.length && this.events[j].at <= nearest; j++) {
      const e = this.events[j]
      if (e.at === nearest && (mode !== 'rhythm' || e.pitch == null || e.pitch === key)) cand.push(e)
    }
    const delta = t - nearest
    const exact = cand.find((e) => e.pitch === key || e.pitch == null)
    if (exact?.state === 'miss') {
      // A just-expired attack can be classified as late, without moving the clock.
      this.misses--
      exact.state = Math.abs(delta) <= tol ? 'ok' : 'time'
      exact.delta = delta
      if (exact.state === 'ok') this.good++
      this.paint(exact, exact.state)
      return { status: exact.state, delta, e: exact }
    }
    if (exact && !exact.state) {
      if (exact.pending != null) {
        const other = cand.find((e) => e !== exact && !e.state && e.pending == null)
        if (other) {
          other.pending = exact.pending
          this.paint(other, 'pitch')
        } else this.wrong(exact.pending, bar)
        delete exact.pending
      }
      const status = Math.abs(delta) <= tol ? 'ok' : 'time'
      this.commit(exact, status, delta)
      return { status, delta, e: exact }
    }
    // An early stray tap must not block the following on-beat tap.
    if (exact?.state === 'time' && exact.delta < -tol && Math.abs(delta) <= tol) {
      this.wrong(exact.at + exact.delta, exact.bar)
      exact.state = 'ok'
      exact.delta = delta
      this.good++
      this.paint(exact, 'ok')
      return { status: 'ok', delta, e: exact }
    }
    if (exact) return this.wrong(t, bar)
    // A wrong note in a chord stays provisional until other pitches arrive.
    const e = cand
      .filter((e) => !e.state && e.pending == null)
      .sort((a, b) => Math.abs(a.pitch - key) - Math.abs(b.pitch - key))[0]
    if (!e) {
      const late = cand.find((e) => e.state === 'miss')
      if (!late) return this.wrong(t, bar)
      this.misses--
      late.state = Math.abs(delta) <= tol ? 'pitch' : 'both'
      late.delta = delta
      this.paint(late, late.state)
      return { status: late.state, delta, e: late }
    }
    e.pending = t
    this.paint(e, 'pitch')
    return { status: Math.abs(delta) <= tol ? 'pitch' : 'both', delta, e }
  }
  release(key) {
    if (this.free)
      for (const e of this.targets())
        if (e.down === key) {
          delete e.down
          this.paint(e, e.errors ? 'pitch' : '')
        }
  }
  complete(t) {
    return (
      this.events.length > 0 &&
      (this.free
        ? this.done === this.events.length
        : t >= Math.max(this.length, this.events.at(-1).at + Math.max(340, this.c.tol + 1)))
    )
  }
  accuracy() {
    const total = this.done + this.extra.length
    return total ? (100 * this.good) / total : null
  }
  report(ms) {
    const played = this.events.filter((e) => e.state || e.errors || e.pending != null)
    const deltas = [],
      bars = {},
      add = (i, k) => {
        const b = (bars[i] ??= { total: 0, bad: 0 })
        b.total++
        if (k) b.bad++
      }
    let pitch = 0,
      time = 0,
      miss = 0,
      retries = 0
    for (const e of played) {
      let s = e.state,
        d = e.delta
      if (!s && e.pending != null) {
        d = e.pending - e.at
        s = Math.abs(d) <= this.c.tol ? 'pitch' : 'both'
      }
      if (s === 'ok' || s === 'time') if (!e.errors) pitch++
      if (s === 'ok' || s === 'pitch') time++
      if (s === 'miss') miss++
      if (d != null) deltas.push(d)
      retries += e.errors
      add(e.bar, s !== 'ok' || e.errors)
    }
    for (const e of this.extra) add(e.bar, true)
    const total = played.length + this.extra.length
    const pct = (n) => (total ? Math.round((1000 * n) / total) / 10 : 0)
    return {
      date: Date.now(),
      ms,
      config: this.c,
      total: this.events.length,
      done: this.done,
      good: this.good,
      score: pct(this.good),
      pitch: this.c.mode === 'rhythm' ? null : pct(pitch),
      time: this.free ? null : pct(time),
      extra: this.extra.length,
      miss,
      retries,
      bars,
      early: deltas.filter((d) => d < -50).length,
      late: deltas.filter((d) => d > 50).length,
      deviation: deltas.length
        ? Math.round(deltas.reduce((s, d) => s + Math.abs(d), 0) / deltas.length)
        : null,
    }
  }
}
