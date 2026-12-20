'use strict'
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
async function snap(name) {
  await wait(280)
  await desk.test('capture', name)
}
const checks = []
function expect(ok, name) {
  if (!ok) throw Error(name)
  checks.push(name)
}
const press = (n, v = 92) => midi.receive([144, n, v], performance.now())
async function tests() {
  await wait(600)
  await snap('studio')
  expect($('sdn0') && $('sdm0') && run.events.length === 80, 'Canon · score rendered and 80 targets')
  checks.push(
    'Windows MIDI · ' +
      midi.devices.map((d) => d.name).join(', ') +
      ' · opened ' +
      (midi.port?.name || 'none'),
  )
  const c = config()
  expect(
    run.bars[0].sig === '4/4' && Math.abs(run.lead - 40000 / 12) < 0.001,
    '72 BPM and four preparation beats',
  )
  for (let i = 0; i < 25 && piano?.state === 'starting'; i++) await wait(200)
  console.log('synth-test', midi.synth, piano?.state, piano?.mode, soundEngine.textContent)
  expect(midi.synth === true || piano?.ready, 'Native piano output ready')
  if (piano?.ready)
    expect(
      piano.latency > 0 &&
        piano.sampleRate > 0 &&
        piano.buffer > 0 &&
        ['asio', 'exclusive', 'shared-lowlatency', 'shared'].includes(piano.mode),
      'Low latency piano engine · ' + piano.mode + ' ' + piano.buffer + ' frames',
    )
  const engineWasReady = !!piano?.ready
  midi.sound(60, 84)
  midi.sound(64, 73)
  midi.sound(67, 93)
  await wait(180)
  midi.sound(60, 0)
  midi.sound(64, 0)
  midi.sound(67, 0)
  desk.allNotesOff()
  await wait(60)
  if (engineWasReady) expect(piano.state === 'ready', 'Piano engine stays alive while playing')
  const free = { ...c, mode: 'note' }
  let p = new Practice(score, free)
  p.press(10, 12000)
  expect(p.cursor === 0 && p.done === 0, 'Wrong note does not advance')
  p.press(78, 13000)
  p.release(78)
  p.press(38, 14000)
  expect(!p.done, 'Chord needs simultaneous held pitches')
  p.press(78, 15000)
  expect(p.done === 2 && p.good === 1, 'Chord completed and first-attempt penalty retained')
  p = new Practice(score, { ...free, independent: true })
  p.press(78, 0)
  p.press(76, 10)
  expect(
    p.done === 2 && p.targets().some((x) => x.pitch === 38) && p.targets().some((x) => x.pitch === 74),
    'Independent hand cursors',
  )
  p = new Practice(score, { ...c, mode: 'rhythm', split: false })
  expect(
    p.events.length === 48 && p.press(22, 40).status === 'ok' && p.done === 1,
    'Any key rhythm merges simultaneous attacks',
  )
  p = new Practice(score, { ...c, mode: 'rhythm', split: true })
  expect(
    p.press(23, 20).status === 'extra' &&
      p.press(c.R, 40).status === 'ok' &&
      p.done === 1 &&
      p.press(c.R, 80).status === 'extra',
    'Wrong trigger and extra presses isolated',
  )
  p.tick(200)
  expect(
    p.events.find((x) => x.hands[0] === 'L').state === 'miss',
    'Missing left hand is detected separately',
  )
  p = new Practice(score, c)
  expect(
    p.press(78, 150).status === 'ok' && p.press(38, 175).status === 'time',
    'Tolerance boundary and late pitch',
  )
  expect(
    p.press(76, 630).status === 'time' && p.press(40, 841).status === 'pitch',
    'Early correct pitch and on-time wrong pitch',
  )
  p.tick(1000)
  expect(p.report(1400).pitch === 75 && p.report(1400).time === 50, 'Separate pitch and rhythm scores')
  p = new Practice(score, c)
  p.press(79, 0)
  p.press(78, 3)
  p.press(38, 20)
  expect(p.good === 2 && p.extra.length === 1, 'Stray chord pitch never consumes next target')
  p.tick(50000)
  expect(p.report(50000).miss === 78, 'Full mode clock advances even in silence')
  const testDoc = scoreXML(
    '<score-partwise><part id="P1"><measure number="1"><attributes><divisions>2</divisions><time><beats>6</beats><beat-type>8</beat-type></time></attributes><note><rest/><duration>1</duration></note><note><pitch><step>C</step><octave>4</octave></pitch><duration>3</duration><dot/></note><note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>3</duration></note><note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><tie type="start"/></note></measure><measure number="2"><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes><note><pitch><step>G</step><octave>4</octave></pitch><duration>2</duration><tie type="stop"/></note><note><pitch><step>G</step><octave>4</octave></pitch><duration>4</duration></note></measure></part></score-partwise>',
  )
  const sc = inspect(testDoc)
  p = new Practice(sc, { ...c, to: 1, bpm: 120 })
  expect(
    p.events.map((e) => e.at).join() === '500,500,2000,3500' &&
      p.lead === 3000 &&
      p.events[2].ids.length === 2,
    'Rest, dotted chord, repeated pitch, 6/8, meter change and tie',
  )
  p = new Practice(sc, { ...c, from: 1, to: 1 })
  expect(p.events.length === 2, 'Reattack ties at start of excerpt')
  p = new Practice(score, { ...c, meter: '3/4', bpm: 60 })
  expect(
    p.beats
      .slice(0, 7)
      .map((b) => b.beat)
      .join() === '0,1,2,0,1,2,0',
    'Custom meter accents span written bar lines',
  )
  p = new Practice(score, { ...c, hand: 'R', to: 0 })
  expect(p.events.length === 4 && p.events.every((e) => e.hands.join() === 'R'), 'Right-hand excerpt')
  p = new Practice(score, { ...c, hand: 'L', to: 0 })
  expect(p.events.length === 4 && p.events.every((e) => e.hands.join() === 'L'), 'Left-hand excerpt')
  const input = []
  const dummy = Object.create(MidiInput.prototype)
  dummy.held = new Set()
  dummy.onKey = (...args) => input.push(args)
  dummy.receive([144, 63, 100], 0)
  dummy.receive([144, 63, 100], 2)
  dummy.receive([144, 63, 0], 5)
  dummy.receive([144, 63, 41], 6)
  dummy.receive([128, 63, 100], 7)
  expect(
    input.map((x) => x[1]).join() === '100,0,41,0',
    'Velocity, duplicate messages, note off, repeated note',
  )
  dummy.generation = 82
  dummy.message('key 82 ' + (144 + 60 * 256 + 86 * 65536) + ' ' + Date.now())
  dummy.message('key 81 ' + (144 + 62 * 256 + 77 * 65536) + ' ' + Date.now())
  expect(
    input.length === 5 && input[4][0] === 60 && input[4][1] === 86,
    'Native packed input and stale device rejection',
  )
  dummy.onLost = () => input.push(['lost'])
  dummy.onDevices = () => {}
  dummy.message('lost')
  expect(input.at(-1)[0] === 'lost' && !dummy.held.size, 'Disconnect releases stuck keys')
  const old = {
    ...c,
    mode: 'rhythm',
    bpm: 75,
    hand: 'R',
    meter: '4/4',
    split: false,
    R: 60,
    L: 48,
    delay: 250,
  }
  const updated = practicePreferences(old)
  expect(
    updated.delay === 0 && updated.split && updated.R === 72 && updated.L === 48,
    'Upgrade 250 ms and original rhythm bindings',
  )
  expect(
    practicePreferences({ ...old, timingVersion: 1 }).split === false &&
      practicePreferences({ ...old, delay: 22 }).delay === 22,
    'Remember manual preferences',
  )
  const taps = Array.from({ length: 48 }, (_, i) => [
    (i < 16 ? i * 800 : 12800 + (i - 16) * 400) + [0, 32, -60, 70][i % 4],
    72,
  ])
  const reviewed = reviewRhythm(score, {
    config: old,
    recording: taps,
    ms: 25600,
    total: 48,
    natural: true,
  })
  expect(reviewed.score === 100 && old.delay === 250, 'Review at zero delay leaves original intact')
  apply(updated)
  setting()
  if (!$('toast').hidden) await wait(3800)
  expect($('k72').dataset.hand === '右' && !$('k48').dataset.hand, 'Right-hand key marker')
  for (const [i, [t, n]] of taps.entries()) {
    const result = run.input(n, t, true)
    expectTap(result, i)
    draw(t)
    if (i === 15) {
      expect(
        view.index === 4 &&
          view.highlight.parentNode === $('sdm4') &&
          view.markers[0].closest('.measure') === $('sdm4') &&
          $('position').textContent.includes('第 5 /'),
        'Bar frame and blue note move together at the 4 to 5 transition',
      )
      await snap('transition')
    }
  }
  function expectTap(result, i) {
    if (result.status !== 'ok') throw Error('Tap ' + i)
  }
  expect(
    run.good === 48 && !run.misses && !run.extra.length,
    '75 BPM right hand · quarter and eighth notes',
  )
  apply({ ...updated, hand: 'both' })
  setting()
  expect($('k48').dataset.hand === '左' && $('k72').dataset.hand === '右', 'C3 and C5 markers')
  expect(
    run.input(48, 0, true).e.hands[0] === 'L' &&
      run.input(72, 22, true).e.hands[0] === 'R' &&
      run.good === 2,
    'Separate left/right rhythm hits',
  )
  await snap('hands')
  apply({ ...updated, delay: 250 })
  setting()
  expect(!$('delayInfo').hidden && $('delayInfo').classList.contains('warn'), 'Compensation warning')
  run.tick(12000)
  draw(12800)
  expect(
    view.index === 4 && view.markers[0].closest('.measure') === $('sdm4'),
    'Late input grace does not leave the display behind',
  )
  $('resetDelay').click()
  expect(run.c.delay === 0 && $('delayInfo').hidden, 'Reset compensation')
  p = new Practice(score, { ...updated, delay: 35 })
  expect(
    p.input(72, 35, true).delta === 0 && p.input(72, 800, false).delta === 0,
    'MIDI-only compensation applied once',
  )
  p = new Practice(score, updated)
  p.press(72, 0)
  p.press(72, 535)
  p.press(72, 815)
  expect(
    p.good === 2 && p.extra.length === 1 && p.done === 2,
    'Early stray tap does not mask a correct beat',
  )
  apply(c)
  setting()
  await begin()
  await snap('count')
  expect(
    pulse.pattern.filter((x) => x.at < 0).length === 4 && state === 'playing' && !$('countdown').hidden,
    'AudioContext count-in',
  )
  pause()
  const time = elapsed
  await wait(95)
  expect(state === 'paused' && elapsed === time, 'Paused clock')
  await begin()
  expect(state === 'playing' && run.done === 0, 'Resume')
  finish()
  expect(page === 'studio' && !active(), 'Manual stop stays in studio')
  apply({ ...free, lead: 0, to: 0 })
  setting()
  await begin()
  await wait(245)
  press(64)
  press(64, 0)
  expect($('sdn0').dataset.grade === 'pitch' && run.done === 0, 'Live red marker')
  press(78)
  press(38)
  press(78, 0)
  press(38, 0)
  expect($('sdn0').dataset.grade === 'ok' && run.done === 2, 'Live green marker')
  await snap('performance')
  for (const e of run.events.slice(2)) press(e.pitch)
  for (const n of [...held.values()]) press(n, 0)
  expect(
    page === 'studio' && historyList[0].score === 87.5,
    'Complete practice stays in studio and saves report',
  )
  navigate('reports')
  expect(page === 'reports', 'Reports open only by request')
  await snap('report')
  expect((await storeData('reports', 'getAll')).length >= 1, 'History stored')
  $('replay').click()
  await wait(50)
  expect(replaying, 'Replay recorded inputs')
  $('replay').click()
  q($('bad'), 'button').click()
  expect(
    run.c.loop && run.c.from === 0 && run.c.to === 0 && page === 'studio',
    'Jump to wrong bar and set loop',
  )
  apply({
    ...c,
    mode: 'rhythm',
    split: false,
    lead: 0,
    bpm: 240,
    sound: false,
    to: 0,
    loop: true,
    adapt: true,
  })
  setting()
  await begin()
  await wait(1520)
  expect(
    state === 'loop' && historyList[0].miss === 4 && valNum('bpm') === 236,
    'Silent metronome and adaptive looping',
  )
  await wait(1200)
  expect(state === 'playing' && run.c.bpm === 236, 'Loop restarts at adjusted tempo')
  finish()
  expect(page === 'studio', 'Stopping a loop stays in studio')
  navigate('reports')
  const firstReport = historyList.find((r) => r.recording.length)
  showReport(firstReport)
  const recordingLength = firstReport.recording.length
  $('replay').click()
  expect(replaying && recordingLength > 0, 'Piano replay starts')
  await wait(180)
  $('replay').click()
  expect(!replaying, 'Piano replay can be cancelled safely')
  await wait(900)
  expect(!replaying, 'Stopped replay completes cleanup')
  navigate('studio')
  navigate('studio')
  await importFiles([await desk.test('mxl')])
  expect(score.bars.length === 682 && view.pages.length > 1, 'MXL multi-page import')
  $('layout').click()
  view.focus(681, true)
  expect(view.page > 0, 'Automatic page turn')
  $('layout').click()
  view.focus(0, true)
  view.focus(681, true)
  expect($('viewport').scrollTop > 0, 'Scroll to current measure')
  navigate('library')
  await snap('library')
  navigate('studio')
  await desk.test('resize', [1050, 700])
  await snap('compact')
  await desk.test('end', 'OK · ' + checks.length + ' checks\n' + checks.join('\n'))
}
tests()
