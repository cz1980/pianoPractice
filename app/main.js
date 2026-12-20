'use strict'
let view,
  pulse,
  midi,
  piano,
  song,
  score,
  run,
  library = [],
  historyList = [],
  page = 'studio',
  state = 'idle',
  elapsed = 0,
  frameId,
  lastDisplay = '',
  replaying = false,
  loopTimer,
  octave = 4
const testing = location.search === '?test=1'
const held = new Map(),
  recorded = new Map()
let recording = []
const active = () => ['playing', 'paused', 'starting', 'loop'].includes(state)
const option = (v, t) => new Option(t, v)
function selected(id) {
  return q($(id), '.chosen').dataset.value
}
function choose(id, v) {
  for (const b of $(id).children) b.classList.toggle('chosen', b.dataset.value === v)
}
const valNum = (id) => Number($(id).value)
function config() {
  const c = { mode: selected('mode'), hand: selected('hand'), meter: $('meter').value }
  for (const id of ['bpm', 'lead', 'tol', 'L', 'R', 'delay']) c[id] = valNum(id)
  for (const id of ['split', 'loop', 'adapt', 'independent', 'sound', 'accent', 'keep'])
    c[id] = $(id).checked
  c.from = valNum('from') - 1
  c.to = valNum('to') - 1
  return c
}
function apply(c) {
  for (const [id, value] of Object.entries(c)) {
    if (['mode', 'hand'].includes(id)) choose(id, value)
    else if ($(id)) {
      if (typeof value === 'boolean') $(id).checked = value
      else $(id).value = ['from', 'to'].includes(id) ? value + 1 : value
    }
  }
}
function setting() {
  if (!score || active()) return
  const bound = (id, fallback) =>
    ($(id).value = clamp(Math.round(valNum(id) || fallback), +$(id).min, +$(id).max))
  bound('bpm', 72)
  bound('from', 1)
  bound('to', score.bars.length)
  bound('delay', 0)
  if (valNum('to') < valNum('from')) $('to').value = $('from').value
  const c = config()
  const { from, to, ...prefs } = c
  localStorage.setItem('practice', JSON.stringify({ ...prefs, timingVersion: 1 }))
  $('slider').value = c.bpm
  $('slider').style.setProperty('--value', (100 * (c.bpm - 30)) / 210 + '%')
  $('hint').textContent = {
    note: '弹对后前进，和弦需同时按住。',
    rhythm: c.split
      ? ['L', 'R']
          .filter((h) => c.hand === 'both' || h === c.hand)
          .map((h) => hands[h] + '按 ' + pitchName(c[h]))
          .join('，') + '。'
      : '用任意琴键敲出节奏，不评音高。',
    full: '跟随节拍，同时练习音高与节奏。',
  }[c.mode]
  $('chordRow').hidden = c.mode !== 'note' || c.hand !== 'both'
  $('rhythmRow').hidden = c.mode !== 'rhythm'
  $('bindings').hidden = !c.split
  for (const k of all($('keyboard'), '[data-hand]')) delete k.dataset.hand
  if (c.mode === 'rhythm' && c.split)
    for (const h of ['L', 'R']) {
      const key = $('k' + c[h])
      if (key && (c.hand === 'both' || c.hand === h)) key.dataset.hand = hands[h][0]
    }
  $('delayInfo').hidden = c.mode === 'note' || !c.delay
  $('delayInfo').classList.toggle('warn', Math.abs(c.delay) > c.tol)
  text(
    'delayInfo',
    'MIDI 按键将按' +
      (c.delay > 0 ? '提前' : '推后') +
      ' ' +
      Math.abs(c.delay) +
      ' ms 计分。' +
      (Math.abs(c.delay) > c.tol ? '补偿超过容差，准拍也可能判错。' : ''),
  )
  $('resetDelay').hidden = !c.delay
  $('tolRow').hidden = c.mode === 'note'
  $('adaptRow').hidden = !c.loop || c.mode === 'note'
  for (const id of ['keep', 'accent']) $(id).disabled = !c.sound
  state = 'idle'
  elapsed = 0
  view.clear()
  run = new Practice(score, c, (e, s) => {
    view.paint(e, s)
    if (s === 'miss') feedback({ status: s, e })
  })
  lastDisplay = ''
  feedback({})
  draw(0)
  buttons()
}
function buttons() {
  const paused = state === 'paused',
    playing = state === 'playing'
  $('controls').disabled = active()
  $('play').disabled = state === 'starting' || state === 'loop' || !run?.events.length
  $('play').innerHTML =
    icon(playing ? 'pause' : 'play') +
    (playing ? '暂停练习' : paused ? '继续练习' : state === 'finished' ? '再次练习' : '开始练习')
  $('stop').disabled = !active()
  $('restart').disabled = !run?.events.length
  $('delay').disabled = active()
  $('resetDelay').disabled = active()
  $('import').disabled = active()
  for (const btn of all(document, 'nav button')) btn.disabled = active() && btn.dataset.page !== 'studio'
  if (!playing) $('countdown').hidden = true
  icons()
}
function draw(t) {
  const { bar: i, cursor } = run.position(t)
  const b = run.bars[i - run.c.from]
  const key = [i, cursor, run.done, run.good, run.misses, run.extra.length, state, t < 0].join('/')
  if (key !== lastDisplay) {
    lastDisplay = key
    const label =
      state === 'paused'
        ? '已暂停'
        : state === 'playing'
          ? t < 0
            ? '预备拍'
            : '练习中'
          : state === 'finished'
            ? '已结束'
            : state === 'loop'
              ? '循环中'
              : '准备就绪'
    text('phase', run.events.length ? label : '范围内无音符')
    text('position', '第 ' + (i + 1) + ' / ' + score.bars.length + ' 小节')
    text('tempo', run.c.bpm + ' BPM   ·   ' + b.sig)
    view.focus(i)
    view.targets(run.targets(cursor))
    const ratio = run.accuracy(),
      p = Math.round((run.done / (run.events.length || 1)) * 100)
    text('accuracy', ratio == null ? '—' : Math.round(ratio) + '%')
    $('ring').style.setProperty('--progress', (ratio || 0) + '%')
    text('done', run.done + ' / ' + run.events.length)
    text('percent', p + '%')
    q($('progress'), 'div').style.width = p + '%'
    const misses = run.misses
    text('correct', run.good)
    text('miss', misses)
    text('errors', run.done - run.good - misses)
    text('extra', run.extra.length)
  }
  text('clock', clock(t))
  const beat = state === 'playing' ? pulse.pattern[lastAt(pulse.pattern, t)] : null
  const count = beat?.count || b.count
  if ($('dots').childElementCount !== count) $('dots').innerHTML = '<em></em>'.repeat(count)
  const flash = beat && t >= beat.at && t - beat.at < run.interval * 0.55
  const selectedDot = flash ? $('dots').children[beat.beat] : null
  if (!selectedDot?.classList.contains('on')) {
    q($('dots'), '.on')?.classList.remove('on')
    selectedDot?.classList.add('on')
  }
  $('countdown').hidden = !(state === 'playing' && t < 0)
  if (t < 0)
    text('countdown', Math.min(Math.ceil(-t / run.interval), run.c.lead * run.bars[0].count) || '准备')
}
function feedback({ status, delta, e }) {
  const info = {
    ok: '正确',
    hold: '保持按键',
    extra: '多弹',
    time: '节奏偏差',
    pitch: '音高错误',
    both: '音高与节奏错误',
    miss: '漏弹',
  }
  text('feedback', status ? (e?.hands.length === 1 ? hands[e.hands[0]] + ' · ' : '') + info[status] : '')
  $('feedback').dataset.grade = status || ''
  text(
    'offset',
    delta == null
      ? ''
      : (delta < -0.5 ? '提前 ' : delta > 0.5 ? '延迟 ' : '正拍 ') + Math.abs(Math.round(delta)) + ' ms',
  )
}
function outputNote(n, v, opts = {}) {
  if (!pulse || !$('monitor').checked) return
  if (piano?.ready) {
    const direct =
      opts.fromMidi && piano.hostInput != null && midi?.port && +midi.port.id === piano.hostInput
    if (!direct) piano.note(n, v)
    return
  }
  if (midi?.synth) {
    desk.midi('note ' + n + ' ' + v)
    return
  }
  if (opts.id) {
    if (v && pulse.audio.state === 'suspended') pulse.audio.resume()
    pulse.voice(opts.id, n, v)
  }
}
function updateSound() {
  const el = $('soundEngine')
  if (!el) return
  const pref = $('engine').value
  let msg = ''
  let warn = false
  if (!$('monitor').checked) {
    msg = '已静音'
  } else if (pref !== 'gm' && piano?.ready) {
    const modes = { asio: 'ASIO', exclusive: '独占', 'shared-lowlatency': '共享', shared: '共享' }
    const mode = modes[piano.mode] || piano.mode
    const rate = piano.sampleRate
      ? (piano.sampleRate / 1000).toFixed(1).replace(/\.0$/, '') + ' kHz'
      : ''
    msg =
      (piano.name || 'Pianoteq 9') +
      ' · ' +
      mode +
      ' · ' +
      rate +
      ' / ' +
      piano.buffer +
      ' 帧 · 约 ' +
      Math.round(piano.latency) +
      ' ms'
  } else if (pref !== 'gm' && piano && ['starting', 'stopping'].includes(piano.state)) {
    msg = '正在加载 Pianoteq 9…'
  } else if (midi?.synth) {
    if (pref === 'pianoteq') {
      msg =
        'Pianoteq 不可用' +
        (piano?.error ? '：' + piano.error : '') +
        '，已回退 Windows GM'
      warn = true
    } else if (pref === 'auto' && piano?.state === 'failed') {
      msg = 'Windows GM 钢琴（未检测到 Pianoteq）'
    } else {
      msg = 'Windows GM 钢琴（延迟较高）'
    }
  } else {
    msg = '系统钢琴不可用，使用备用音色'
    warn = true
  }
  el.textContent = msg
  el.title = piano?.ready ? [piano.name, piano.device, piano.format].filter(Boolean).join(' · ') : ''
  el.classList.toggle('warn', warn)
}
function onEngineChange() {
  if (piano?.ready) piano.setInput(midi?.port ? +midi.port.id : null)
  updateSound()
}
function applyEngine() {
  if (!piano || !$('engine')) return
  const pref = $('engine').value
  if (pref === 'gm') {
    piano.setInput(null)
    if (piano.ready || piano.state === 'starting') piano.shutdown()
  } else if (!piano.ready && piano.state !== 'starting') {
    piano.start()
  }
  updateSound()
}
function keyEvent(n, v, stamp, id) {
  const was = held.get(id)
  if ((v && was != null) || (!v && was == null)) return
  if (v) held.set(id, n)
  else held.delete(id)
  $('k' + n)?.classList.toggle('pressed', [...held.values()].includes(n))
  if (v) {
    text('velocity', '力度 ' + v)
    text('pressed', [...new Set(held.values())].map(inputName).join('  '))
  } else if (held.size) text('pressed', [...new Set(held.values())].map(inputName).join('  '))
  outputNote(n, v, { id, fromMidi: id.startsWith('m') })
  if (!v && recorded.has(id)) {
    const r = recorded.get(id)
    r[3] = Math.max(40, Math.round((state === 'playing' ? pulse.now(stamp) - pulse.zero : elapsed) - r[0]))
    recorded.delete(id)
  }
  if (state !== 'playing') return
  const t = pulse.now(stamp) - pulse.zero
  if (!v) {
    run.release(n)
    return
  }
  const result = run.input(n, t, id.startsWith('m'))
  if (!result) return
  const r = [Math.max(0, Math.round(t)), n, v, 300]
  recorded.set(id, r)
  recording.push(r)
  lastDisplay = ''
  draw(pulse.now() - pulse.zero)
  feedback(result)
  if (result.status === 'extra' && run.c.mode === 'rhythm' && run.c.split) {
    const keys = ['L', 'R'].filter((h) => run.c.hand === 'both' || run.c.hand === h)
    if (!keys.some((h) => run.c[h] === n))
      text('feedback', '请按 ' + keys.map((h) => hands[h] + ' ' + pitchName(run.c[h])).join(' / '))
  }
  if (run.free && run.complete(t)) finish(true)
}
function frame() {
  if (state !== 'playing') return
  const t = pulse.now() - pulse.zero
  if (t >= 0) run.tick(t - Math.max(0, run.c.delay) - 18)
  draw(t)
  if (run.complete(t - Math.max(0, run.c.delay))) return finish(true)
  frameId = setTimeout(frame, 16)
}
function halt() {
  clearTimeout(frameId)
  clearTimeout(loopTimer)
  pulse.stop()
  piano?.allOff()
}
async function begin(restart = false) {
  if (!score || state === 'starting') return
  const resume = state === 'paused' && !restart
  halt()
  if (!resume) {
    state = 'idle'
    setting()
    if (!run.events.length) return toast('所选范围内没有可练习的音符')
    if (run.c.mode === 'rhythm' && run.c.split && run.c.L === run.c.R && run.c.hand === 'both')
      return toast('请为左右手选择不同的触发键')
    elapsed = -run.lead
    recorded.clear()
    recording = []
  }
  state = 'starting'
  buttons()
  await pulse.audio.resume()
  if (state !== 'starting') return
  pulse.schedule(run, elapsed)
  state = 'playing'
  buttons()
  frame()
}
function pause() {
  if (state !== 'playing') return
  elapsed = Math.max(-run.lead, pulse.now() - pulse.zero)
  halt()
  state = 'paused'
  for (const n of held.values()) run.release(n)
  buttons()
  draw(elapsed)
}
function finish(natural = false) {
  if (state === 'loop' || state === 'starting') {
    halt()
    state = 'idle'
    setting()
    return
  }
  elapsed = state === 'paused' ? elapsed : pulse.now() - pulse.zero
  halt()
  recorded.clear()
  if (elapsed <= 0 && !run.done) {
    state = 'idle'
    setting()
    return
  }
  const result = {
    ...run.report(Math.round(elapsed)),
    id: crypto.randomUUID(),
    songId: song.id,
    title: song.title,
    recording,
    natural,
  }
  historyList.unshift(result)
  storeData('reports', 'put', result).catch(() => toast('报告保存失败'))
  song.recent = result.date
  storeData('scores', 'put', song)
  state = 'finished'
  buttons()
  draw(elapsed)
  if (natural && run.c.loop) {
    state = 'loop'
    if (run.c.adapt && !run.free)
      $('bpm').value = clamp(run.c.bpm + (result.score >= 90 ? 4 : result.score < 70 ? -4 : 0), 30, 240)
    toast('本轮 ' + result.score + '%  ·  下一轮 ' + $('bpm').value + ' BPM')
    buttons()
    loopTimer = setTimeout(() => begin(true), 1150)
  }
}
function load(item) {
  const doc = scoreXML(item.xml),
    s = inspect(doc)
  s.title = item.title
  timeline(s, { ...config(), from: 0, to: s.bars.length - 1 })
  if (!s.notes.some((n) => n.midi != null)) throw Error('没有可练习的音高')
  view.load(doc, s)
  score = s
  song = item
  document.title = item.title + ' · ScoreDesk'
  localStorage.setItem('song', item.id)
  $('to').max = $('from').max = score.bars.length
  $('from').value = 1
  $('to').value = score.bars.length
  state = 'idle'
  navigate('studio')
  setting()
}
async function importFiles(files) {
  if (active() || !files.length) return
  let first
  for (const file of files) {
    try {
      const xml = readXML(await desk.read(file)),
        data = inspect(scoreXML(xml))
      if (!data.notes.some((n) => n.midi != null)) throw Error('文件中没有可练习的音符')
      timeline(data, { ...config(), from: 0, to: data.bars.length - 1 })
      const item = {
        xml,
        title:
          data.title ||
          file
            .split(/[\\/]/)
            .at(-1)
            .replace(/\.[^.]+$/, ''),
        composer: data.composer,
        bars: data.bars.length,
        id: file,
        recent: Date.now(),
        tempo: data.original,
      }
      await storeData('scores', 'put', item)
      library = library.filter((x) => x.id !== item.id)
      library.unshift(item)
      first ||= item
    } catch (e) {
      toast(e.message)
    }
  }
  if (first && !active())
    try {
      load(first)
    } catch (e) {
      toast(e.message)
    }
}
function navigate(id) {
  if (active() && id !== 'studio') return
  if (replaying) {
    pulse.stop()
    replaying = false
  }
  page = id
  for (const b of all(document, 'nav button')) {
    b.classList.toggle('active', b.dataset.page === page)
    $(b.dataset.page).hidden = b.dataset.page !== page
  }
  if (page === 'library') showLibrary()
  if (page === 'reports') showReport(historyList[0])
  if (page === 'studio' && view?.pages) {
    view.scale(view.zoom)
    if (view.index >= 0) view.focus(view.index, true)
  }
}
function showLibrary() {
  const el = $('library')
  const sorted = [...library].sort((a, b) => b.recent - a.recent)
  el.innerHTML =
    '<div class="headline"><div><small>MY MUSIC</small><h1>乐谱库</h1></div><input id="search" placeholder="搜索曲名或作曲者"></div><p>按最近使用排序 · ' +
    library.length +
    ' 首乐谱　　拖入 MusicXML 或 MXL 即可添加</p><div class="list"></div>'
  const filtered = () => {
    const list = sorted.filter((x) =>
      (x.title + ' ' + x.composer).toLowerCase().includes($('search').value.trim().toLowerCase()),
    )
    const container = q(el, '.list')
    container.innerHTML =
      list
        .map((x, i) => {
          const recent = historyList.find((r) => r.songId === x.id)
          return (
            '<article><div class="cover">' +
            icon('music-2') +
            '</div><div class="name"><h2>' +
            esc(x.title) +
            '</h2><p>' +
            esc(x.composer || '未署名') +
            '　·　' +
            x.bars +
            ' 小节' +
            (x.tempo ? '　·　原速 ' + x.tempo + ' BPM' : '') +
            '</p></div><span class="spacer"></span><span>' +
            (recent ? '最近 ' + recent.score + '%' : '尚未练习') +
            '</span><button class="go" data-i="' +
            i +
            '">' +
            icon('play') +
            '练习</button><button class="remove" data-i="' +
            i +
            '" ' +
            (x.id === song?.id ? 'disabled title="当前曲目"' : 'title="移出乐谱库"') +
            '>' +
            icon('trash-2') +
            '</button></article>'
          )
        })
        .join('') || '<p>没有匹配的乐谱</p>'
    icons()
    container.onclick = async (e) => {
      const b = e.target.closest('button')
      if (!b) return
      const x = list[+b.dataset.i]
      if (b.classList.contains('go')) load(x)
      else if (confirm('从乐谱库移除《' + x.title + '》？原文件和练习报告将保留。')) {
        await storeData('scores', 'delete', x.id)
        library = library.filter((item) => item !== x)
        showLibrary()
      }
    }
  }
  $('search').oninput = filtered
  filtered()
}
const percent = (v) => (v == null ? '—' : v + '%')
function showReport(r) {
  const el = $('reports')
  if (replaying) {
    pulse.stop()
    replaying = false
  }
  if (!r) {
    el.innerHTML =
      '<div class="empty">' +
      icon('chart-column') +
      '<h1>还没有练习报告</h1><p>完成一次练习，或在练习中点停止，即可查看表现。</p><button class="primary" id="return">前往练习</button></div>'
    icons()
    $('return').onclick = () => navigate('studio')
    return
  }
  const c = r.config,
    source = library.find((s) => s.id === r.songId)
  const bad = Object.entries(r.bars)
    .filter(([, b]) => b.bad)
    .sort((a, b) => b[1].bad - a[1].bad)
  const advice = !r.natural
    ? '本轮提前结束，准确率只计算已评估的目标和额外按键。'
    : !bad.length
      ? '本轮没有错误。可以扩大范围，或提高 4 BPM 再试一次。'
      : r.miss || (r.time != null && r.time < (r.pitch ?? 100))
        ? '建议降低 6 BPM，先用节奏模式练熟错拍，再恢复原速。'
        : '建议使用音符模式，分手慢练，弹准和弦后再合手。'
  const trend = historyList
    .filter(
      (x) =>
        x.songId === r.songId &&
        x.config.mode === c.mode &&
        x.config.hand === c.hand &&
        x.config.from === c.from &&
        x.config.to === c.to,
    )
    .slice(0, 12)
    .reverse()
  const points = trend.map((x, i) => [((i + 0.5) / trend.length) * 480, 75 - x.score * 0.68])
  el.innerHTML =
    '<div class="headline"><div><small>PRACTICE REPORT</small><h1>' +
    esc(r.title) +
    '</h1><p>' +
    new Date(r.date).toLocaleString() +
    '　·　' +
    modes[c.mode] +
    '　·　' +
    hands[c.hand] +
    '　·　' +
    c.bpm +
    ' BPM　·　第 ' +
    (c.from + 1) +
    ' – ' +
    (c.to + 1) +
    ' 小节</p></div><button id="replay" ' +
    (!r.recording.length ? 'disabled' : '') +
    '>' +
    icon('headphones') +
    '演奏回放</button><button class="primary" id="again" ' +
    (!source ? 'disabled' : '') +
    '>' +
    icon('rotate-ccw') +
    '再次练习</button></div>' +
    '<div class="reportGrid"><div><div class="cards">' +
    [
      ['整体正确率', r.score + '%'],
      ['练习时长', clock(r.ms)],
      ['已完成目标', r.done + ' / ' + r.total],
      ['平均绝对偏差', r.deviation == null ? '—' : r.deviation + ' ms'],
    ]
      .map(([n, v]) => '<div><p>' + n + '</p><h2>' + v + '</h2></div>')
      .join('') +
    '</div>' +
    '<article><h2>演奏分析</h2><div class="metrics">' +
    [
      ['音符正确率', percent(r.pitch)],
      ['节奏正确率', percent(r.time)],
      ['提前超过 50 ms', r.early],
      ['延迟超过 50 ms', r.late],
      ['漏弹', r.miss],
      ['多弹', r.extra],
      ['音符重试', r.retries],
      ['首次正确', r.good],
    ]
      .map(([n, v]) => '<div class="data"><span>' + n + '</span><b>' + v + '</b></div>')
      .join('') +
    '</div><div id="timingReview" hidden></div><hr><h2>错误小节</h2><p>' +
    advice +
    '</p><div id="bad">' +
    bad
      .map(
        ([i, b]) =>
          '<button data-i="' +
          i +
          '" ' +
          (!source ? 'disabled' : '') +
          '>第 ' +
          (+i + 1) +
          ' 小节 · ' +
          b.bad +
          ' 处 ' +
          icon('arrow-up-right') +
          '</button>',
      )
      .join('') +
    '</div></article>' +
    '<article><h2>正确率趋势</h2><p>相同曲目、模式、左右手和范围的最近 ' +
    trend.length +
    ' 次练习</p><svg class="trend" viewBox="0 0 480 90"><polyline points="' +
    points.join(' ') +
    '" fill="none" stroke="#51ddbb" stroke-width="2"/>' +
    points
      .map(
        ([x, y], i) =>
          '<circle cx="' +
          x +
          '" cy="' +
          y +
          '" r="3" fill="#51ddbb"/><text x="' +
          x +
          '" y="89" text-anchor="middle" fill="#a6b4c6" font-size="9">' +
          trend[i].score +
          '%</text>',
      )
      .join('') +
    '</svg></article></div>' +
    '<article class="history"><h2>练习历史</h2>' +
    historyList
      .map(
        (x, i) =>
          '<button data-i="' +
          i +
          '" class="' +
          (x === r ? 'chosen' : '') +
          '"><div>' +
          esc(x.title) +
          '<p>' +
          new Date(x.date).toLocaleString() +
          ' · ' +
          modes[x.config.mode].slice(0, 2) +
          ' · ' +
          x.config.bpm +
          ' BPM</p></div><b>' +
          x.score +
          '%</b></button>',
      )
      .join('') +
    '</article></div>'
  icons()
  if (c.mode === 'rhythm' && c.delay && source && r.natural && r.recording.length) {
    const info = $('timingReview')
    info.hidden = false
    info.innerHTML =
      '<p>本轮 MIDI 补偿 ' +
      Number(c.delay) +
      ' ms。复核使用已保存的按键时间，保留原成绩。</p><button>按 0 ms 复核</button>'
    q(info, 'button').onclick = () => {
      const revised = reviewRhythm(inspect(scoreXML(source.xml)), r)
      info.textContent = revised
        ? '按 0 ms 复核，' +
          revised.good +
          ' / ' +
          revised.total +
          ' 个目标正确，正确率 ' +
          revised.score +
          '%，平均绝对偏差 ' +
          (revised.deviation == null ? '—' : revised.deviation + ' ms') +
          '。原成绩不变。'
        : '当前曲谱和原练习范围不匹配，无法复核。'
    }
  }
  $('replay').onclick = () => {
    if (replaying) {
      pulse.stop()
      replaying = false
      text('replay', '演奏回放')
      return
    }
    replaying = true
    text('replay', '停止回放')
    pulse.replay(
      r.recording,
      () => {
        replaying = false
        text('replay', '演奏回放')
      },
      (n, v) => midi.sound(n, v),
    )
  }
  function retry(index) {
    load(source)
    const current = config()
    apply({ ...c, loop: false, delay: current.delay, L: current.L, R: current.R, split: current.split })
    if (index != null) {
      $('from').value = $('to').value = index + 1
      $('loop').checked = true
    }
    setting()
    view.focus(run.c.from, true)
    if (index == null) begin()
  }
  $('again').onclick = () => retry(null)
  for (const b of all(el, '#bad button')) b.onclick = () => retry(+b.dataset.i)
  for (const b of all(el, '.history button')) b.onclick = () => showReport(historyList[b.dataset.i])
}
function inputName(n) {
  const c = run?.c
  if (c?.mode === 'rhythm' && c.split) {
    if (n === c.L) return '左手 ' + pitchName(n)
    if (n === c.R) return '右手 ' + pitchName(n)
  }
  return pitchName(n)
}
function setupKeys() {
  let white = 0
  for (let i = 21; i <= 108; i++) {
    const black = [1, 3, 6, 8, 10].includes(i % 12)
    const k = document.createElement('div')
    k.className = black ? 'black' : 'white'
    k.id = 'k' + i
    k.title = pitchName(i)
    k.style.left = ((white - (black ? 0.31 : 0)) / 52) * 100 + '%'
    if (!black) {
      white++
      if (i % 12 === 0) k.textContent = k.title
    }
    k.onpointerdown = (e) => {
      if (page !== 'studio') return
      k.setPointerCapture(e.pointerId)
      keyEvent(i, 90, performance.now(), 'p' + e.pointerId)
    }
    k.onlostpointercapture = (e) => keyEvent(i, 0, performance.now(), 'p' + e.pointerId)
    $('keyboard').append(k)
  }
  const keys = 'awsedftgyhujkolp;'
  const handler = (e) => {
    const id = 'c' + e.code,
      down = e.type === 'keydown'
    if (!down && held.has(id)) return keyEvent(held.get(id), 0, e.timeStamp, id)
    if (
      !down ||
      page !== 'studio' ||
      $('dialog').open ||
      e.ctrlKey ||
      e.altKey ||
      e.metaKey ||
      e.target.matches('input,select')
    )
      return
    if (e.repeat) return
    const name = e.key.toLowerCase(),
      i = keys.indexOf(name)
    if (i >= 0) keyEvent((octave + 1) * 12 + i, 88, e.timeStamp, id)
    if (name === 'z' || name === 'x') {
      octave = clamp(octave + (name === 'z' ? -1 : 1), 1, 6)
      toast('A 键对应 C' + octave)
    }
    if (e.code === 'Space') {
      e.preventDefault()
      $('play').click()
    }
  }
  window.onkeydown = window.onkeyup = handler
  window.onblur = () => {
    for (const [id, n] of held) if (!id.startsWith('m')) keyEvent(n, 0, performance.now(), id)
  }
}
function initUI() {
  for (const b of all(document, 'nav button')) b.onclick = () => navigate(b.dataset.page)
  for (const hand of ['L', 'R']) {
    for (let i = 0; i < 128; i++) $(hand).add(option(i, pitchName(i) + ' · ' + i))
    $(hand).value = rhythmDefaults[hand]
  }
  for (const id of ['mode', 'hand'])
    for (const b of $(id).children)
      b.onclick = () => {
        choose(id, b.dataset.value)
        setting()
      }
  $('controls').onchange = (e) => {
    if (e.target.id === 'to' && valNum('from') > valNum('to')) $('from').value = $('to').value
    setting()
  }
  $('delay').onchange = setting
  $('resetDelay').onclick = () => {
    $('delay').value = 0
    setting()
  }
  $('engine').value = localStorage.getItem('pianoEngine') || 'auto'
  if (!['auto', 'pianoteq', 'gm'].includes($('engine').value)) $('engine').value = 'auto'
  $('engine').onchange = () => {
    localStorage.setItem('pianoEngine', $('engine').value)
    applyEngine()
  }
  $('monitor').onchange = () => {
    if (!$('monitor').checked) desk.allNotesOff()
    updateSound()
  }
  $('slider').oninput = () => {
    $('bpm').value = $('slider').value
    $('slider').style.setProperty('--value', (100 * (valNum('bpm') - 30)) / 210 + '%')
  }
  $('faster').onclick = () => {
    $('bpm').stepUp()
    setting()
  }
  $('slower').onclick = () => {
    $('bpm').stepDown()
    setting()
  }
  $('all').onclick = () => {
    $('from').value = 1
    $('to').value = score.bars.length
    setting()
  }
  $('sheets').onclick = (e) => {
    const m = e.target.closest('[data-index]')
    if (!m || active()) return
    $('from').value = +m.dataset.index + 1
    setting()
  }
  $('play').onclick = () => (state === 'playing' ? pause() : begin())
  $('stop').onclick = () => finish()
  $('restart').onclick = () => begin(true)
  $('import').onclick = async () => importFiles(await desk.pick())
  window.ondragover = (e) => e.preventDefault()
  window.ondrop = (e) => {
    e.preventDefault()
    if (active()) return toast('请先停止练习')
    importFiles(desk.paths([...e.dataTransfer.files]))
  }
  $('help').onclick = () => {
    $('dialog').innerHTML =
      '<h2>电脑键盘试弹</h2><p>白键　A S D F G H J K L ;</p><p>黑键　W E T Y U O P</p><p>当前 A 键为 C' +
      octave +
      '，Z / X 降低或升高一个八度。<br>空格开始或暂停，也可以直接点下方琴键。</p><p>双手和弦建议使用 MIDI 键盘。连接带音源的电钢琴时，可以关闭「按键发声」避免重音。</p><button class="primary">知道了</button>'
    $('dialog').showModal()
    q($('dialog'), 'button').onclick = () => $('dialog').close()
  }
  $('connection').onclick = () => {
    navigate('studio')
    $('ports').scrollIntoView({ block: 'center' })
    $('ports').focus()
  }
  $('refresh').onclick = () => midi.connect()
  $('ports').onchange = () => {
    if ($('ports').value !== '') {
      pause()
      midi.select($('ports').value, true)
    }
  }
  setupKeys()
  const saved = JSON.parse(localStorage.getItem('practice') || '{}')
  const prefs = practicePreferences(saved)
  apply(prefs)
  if (saved.delay && !prefs.delay) toast('旧版延迟补偿超过容差，已恢复为 0 ms。')
  icons()
}
async function boot() {
  view = new ScoreView()
  pulse = new Pulse()
  piano = new PianoEngine(onEngineChange)
  initUI()
  midi = new MidiInput(
    keyEvent,
    (list, port, err) => {
      $('ports').replaceChildren(...list.map((d) => option(d.id, d.name)))
      if (!list.length) $('ports').add(option('', '未检测到设备'))
      if (port) $('ports').value = port.id
      else if (list.length) {
        $('ports').prepend(option('', '请选择 MIDI 设备'))
        $('ports').value = ''
      }
      $('connection').classList.toggle('connected', !!port)
      text('connectionText', port ? 'MIDI · ' + port.name : 'MIDI 未连接')
      piano?.setInput(port ? +port.id : null)
      updateSound()
      if (err) toast(err)
    },
    () => {
      pause()
      toast('MIDI 连接已断开，请重新连接后继续')
    },
  )
  midi.onSynth = () => updateSound()
  midi.onNote = (n, v) => outputNote(n, v)
  midi.connect()
  applyEngine()
  library = await storeData('scores', 'getAll')
  historyList = (await storeData('reports', 'getAll')).sort((a, b) => b.date - a.date)
  const { files, example } = await desk.initial()
  const current = library.find((s) => s.id === localStorage.getItem('song')) || library[0]
  if (current) load(current)
  else await importFiles([example])
  if (files.length) await importFiles(files)
  if (testing) {
    const s = document.createElement('script')
    s.src = '../tests/studio.js'
    document.head.append(s)
  }
}
function failed(e) {
  toast(e.message || String(e))
  if (testing) desk.test('end', e.stack || String(e))
}
window.addEventListener('error', (e) => failed(e.error || e.message))
window.addEventListener('unhandledrejection', (e) => failed(e.reason))
if (verovio.module.calledRun) boot().catch(failed)
else verovio.module.onRuntimeInitialized = () => boot().catch(failed)
