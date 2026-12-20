'use strict'
class MidiInput {
  constructor(onKey, onDevices, onLost) {
    Object.assign(this, { onKey, onDevices, onLost, devices: [], held: new Set() })
    desk.listen((msg) => this.message(msg))
  }
  connect() {
    this.previous = null
    desk.midi('list')
    desk.midi('piano')
    this.timer ||= setInterval(() => desk.midi('list'), 1600)
  }
  message(msg) {
    const [type, ...p] = msg.split(' ')
    if (type === 'lost') {
      this.release()
      this.port = null
      this.generation = null
      this.onLost()
      clearInterval(this.timer)
      this.timer = null
      return this.onDevices([], null, 'MIDI 服务不可用，请刷新')
    }
    if (type === 'synth' && (p[0] === 'ready' || p[0] === 'unavailable')) {
      this.synth = p[0] === 'ready'
      this.onSynth?.(this.synth)
      return
    }
    if (type === 'key') {
      if (+p[0] === this.generation) {
        const data = +p[1],
          time = p[2] - performance.timeOrigin
        this.receive(
          [data & 255, (data >> 8) & 127, (data >> 16) & 127],
          Math.abs(time - performance.now()) < 2000 ? time : performance.now(),
        )
      }
      return
    }
    if (type === 'list' && this.previous !== msg) {
      this.previous = msg
      this.devices = p.map((entry) => {
        const [id, name] = entry.split(':')
        return { id, name: new TextDecoder().decode(Uint8Array.from(atob(name), (c) => c.charCodeAt(0))) }
      })
      const current = this.devices.find((d) => d.id === this.port?.id && d.name === this.port.name)
      if (!current && this.port) {
        this.release()
        this.port = null
        this.generation = null
        desk.midi('close')
        this.onLost()
      }
      const wanted = localStorage.getItem('midiPort')
      const preferred = this.devices.find((d) => d.name === wanted)
      const next = preferred || current || this.devices.at(-1)
      if (next && next.id !== current?.id) this.select(next.id)
      else this.onDevices(this.devices, current)
    }
    if (type === 'open' && this.wanted === p[0]) {
      this.port = +p[2] === 0 ? this.devices.find((d) => d.id === p[0]) : null
      if (this.port && !localStorage.getItem('midiPort')) localStorage.setItem('midiPort', this.port.name)
      this.generation = this.port ? +p[1] : null
      this.onDevices(this.devices, this.port, this.port ? '' : '无法打开 MIDI 设备，请检查是否被占用并刷新')
    }
  }
  sound(n, v) {
    if (this.onNote) return this.onNote(n, v)
    if (this.synth) desk.midi('note ' + n + ' ' + v)
  }
  select(id, save = false) {
    this.release()
    this.generation = null
    this.wanted = id
    if (save) localStorage.setItem('midiPort', this.devices.find((d) => d.id === id).name)
    desk.midi(id)
  }
  receive([status, n, v], time) {
    const cmd = status & 240,
      channel = status & 15
    if (cmd === 176 && [120, 123].includes(n)) return this.release()
    if (cmd !== 128 && cmd !== 144) return
    const down = cmd === 144 && v > 0,
      id = channel * 128 + n
    if (this.held.has(id) === down) return
    if (down) this.held.add(id)
    else this.held.delete(id)
    this.onKey(n, down ? v : 0, time, 'm' + id)
  }
  release() {
    for (const id of this.held) this.onKey(id % 128, 0, performance.now(), 'm' + id)
    this.held.clear()
  }
}
class Pulse {
  constructor() {
    this.audio = new AudioContext({ latencyHint: 'interactive' })
    this.voices = new Map()
  }
  now(timestamp = performance.now()) {
    const a = this.audio,
      p = a.getOutputTimestamp()
    if (p.performanceTime > 0 && p.contextTime > 0)
      return p.contextTime * 1000 + (timestamp - p.performanceTime)
    return a.currentTime * 1000 + timestamp - performance.now()
  }
  stop() {
    clearInterval(this.timer)
    if (this.onSound) this.onSound(-1, 0)
    this.onSound = null
    if (this.bus) {
      this.bus.disconnect()
      this.bus = null
    }
  }
  tone(hz, at, duration, gain, bus, type = 'sine') {
    const a = this.audio,
      osc = a.createOscillator(),
      env = a.createGain()
    osc.type = type
    osc.frequency.value = hz
    env.gain.setValueAtTime(0, at)
    env.gain.linearRampToValueAtTime(gain, at + 0.003)
    env.gain.exponentialRampToValueAtTime(0.0001, at + duration)
    osc.connect(env)
    env.connect(bus)
    osc.start(at)
    osc.stop(at + duration + 0.005)
    return env
  }
  voice(id, n, v) {
    const a = this.audio,
      at = a.currentTime
    const env = this.voices.get(id)
    if (env) {
      env.gain.cancelAndHoldAtTime(at)
      env.gain.setTargetAtTime(0, at, 0.03)
      this.voices.delete(id)
    }
    if (v)
      this.voices.set(
        id,
        this.tone(440 * 2 ** ((n - 69) / 12), at, 3, (0.11 * v) / 127, a.destination, 'triangle'),
      )
  }
  schedule(run, offset) {
    this.stop()
    const a = this.audio,
      bus = (this.bus = a.createGain())
    bus.connect(a.destination)
    this.zero = a.currentTime * 1000 + 105 - offset
    const pattern = run.beats.slice()
    const count = run.bars[0].count
    for (let j = 1; j <= count * run.c.lead; j++)
      pattern.unshift({ at: -j * run.interval, beat: (count - (j % count)) % count, count })
    this.pattern = pattern
    let i = pattern.findIndex((b) => b.at >= offset - 0.01)
    if (i < 0) i = pattern.length
    const pump = () => {
      if (run.free) {
        const until = a.currentTime * 1000 + 160 - this.zero
        while (pattern.at(-1).at + run.interval <= until) {
          const prev = pattern.at(-1)
          pattern.push({
            at: prev.at + run.interval,
            beat: (prev.beat + 1) % prev.count,
            count: prev.count,
          })
        }
      }
      while (i < pattern.length && pattern[i].at + this.zero <= a.currentTime * 1000 + 160) {
        const b = pattern[i++],
          at = (b.at + this.zero) / 1000
        if (at < a.currentTime - 0.015 || !run.c.sound || (b.at >= 0 && !run.c.keep)) continue
        const accent = run.c.accent && b.beat === 0
        this.tone(accent ? 1568 : 988, Math.max(at, a.currentTime), 0.085, accent ? 0.29 : 0.18, bus)
      }
    }
    pump()
    this.timer = setInterval(pump, 25)
  }
  replay(recording, done, sound) {
    this.stop()
    const onSound = (n, v) => {
      if (n >= 0) sound(n, v)
    }
    let i = 0
    const end = recording.reduce((max, r) => Math.max(max, r[0] + Math.min(4000, r[3] + 80)), 0)
    const origin = performance.now() + 80
    const held = []
    const pump = () => {
      const now = performance.now() - origin
      while (held.length && held[0][0] <= now) onSound(held.shift()[1], 0)
      while (i < recording.length && recording[i][0] <= now) {
        const [at, n, v, len] = recording[i++]
        onSound(n, v)
        held.push([at + Math.min(4000, len), n])
        held.sort((a, b) => a[0] - b[0])
      }
      if (i === recording.length && now > end) {
        for (const [, n] of held) onSound(n, 0)
        this.stop()
        done()
      }
    }
    this.onSound = (n, v) => {
      if (n < 0) for (const [, key] of held) onSound(key, 0)
    }
    this.timer = setInterval(pump, 6)
  }
}
const b64text = (s) => {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(s || ''), (c) => c.charCodeAt(0)))
  } catch {
    return ''
  }
}
// Low latency piano output through the native VST3 host (Pianoteq 9).
class PianoEngine {
  constructor(onChange) {
    Object.assign(this, {
      onChange,
      state: 'idle',
      ready: false,
      error: '',
      name: '',
      device: '',
      format: '',
      mode: '',
      sampleRate: 0,
      period: 0,
      buffer: 0,
      latency: 0,
      hostInput: null,
      wantedInput: 'off',
      pendingStart: false,
    })
    desk.onPiano((msg) => this.message(msg))
  }
  start() {
    if (this.state === 'starting' || this.ready) return
    if (this.state === 'stopping') {
      this.pendingStart = true
      return
    }
    this.state = 'starting'
    this.error = ''
    this.onChange?.()
    desk.piano('start')
  }
  shutdown() {
    if (this.state === 'idle') return
    this.pendingStart = false
    this.ready = false
    this.hostInput = null
    this.state = 'stopping'
    this.onChange?.()
    desk.piano('quit')
  }
  note(n, v) {
    if (this.ready) desk.piano('note ' + n + ' ' + v)
  }
  allOff() {
    if (this.ready) desk.piano('alloff')
  }
  setInput(id) {
    const want = id == null ? 'off' : String(id)
    if (this.wantedInput === want) return
    this.wantedInput = want
    if (this.ready) desk.piano('input ' + want)
  }
  message(msg) {
    const [type, ...p] = msg.split(' ')
    if (type === 'ready') {
      this.sampleRate = +p[0] || 0
      this.period = +p[1] || 0
      this.buffer = +p[2] || 0
      this.latency = +p[3] || 0
      this.mode = p[4] || ''
      this.name = b64text(p[5]) || 'Pianoteq 9'
      this.device = b64text(p[6])
      this.format = b64text(p[7])
      this.ready = true
      this.state = 'ready'
      this.error = ''
      this.hostInput = null
      if (this.wantedInput !== 'off') desk.piano('input ' + this.wantedInput)
      this.onChange?.()
    } else if (type === 'error') {
      this.error = b64text(p[0]) || 'Pianoteq 引擎启动失败'
      this.ready = false
      this.hostInput = null
      this.state = 'failed'
      this.onChange?.()
    } else if (type === 'exit') {
      const previous = this.state
      this.ready = false
      this.hostInput = null
      if (previous === 'stopping' || previous === 'idle') {
        this.state = 'idle'
        this.error = ''
        if (this.pendingStart) {
          this.pendingStart = false
          this.start()
          return
        }
      } else {
        this.state = 'failed'
        if (!this.error) this.error = 'Pianoteq 引擎已退出'
      }
      this.onChange?.()
    } else if (type === 'input') {
      if (p[0] === 'ok') this.hostInput = +p[1]
      else if (p[0] === 'fail' || p[0] === 'off') this.hostInput = null
      this.onChange?.()
    }
  }
}
