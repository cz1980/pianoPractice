const { app, BrowserWindow, dialog, ipcMain } = require('electron')
const fs = require('node:fs/promises'),
  path = require('node:path'),
  node = { spawn: require('node:child_process').spawn, readline: require('node:readline') }
const test = process.argv.includes('--selftest'),
  root = path.resolve(__dirname, '..')
const supported = (file) => /\.(musicxml|xml|mxl)$/i.test(file)
let win
app.setPath('userData', path.join(app.getPath('appData'), test ? 'SDPracticeTests' : 'SDPractice'))
app.whenReady().then(async () => {
  win = new BrowserWindow({
    width: 1460,
    height: 944,
    minWidth: 1050,
    minHeight: 700,
    show: false,
    backgroundColor: '#11151c',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      partition: test ? 'testing' : 'persist:studio',
    },
  })
  win.removeMenu()
  const wc = win.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  wc.session.setPermissionRequestHandler((wc, p, cb) => cb(false))
  if (test) {
    win.setOpacity(0)
    win.setSkipTaskbar(true)
    win.showInactive()
    await fs.mkdir(path.join(root, 'tmp'), { recursive: true })
    wc.on('console-message', (e) => console.log(e.level, e.message.slice(0, 320), e.lineNumber))
    setTimeout(() => app.exit(2), 60000)
  } else win.once('ready-to-show', () => win.show())
  win.loadFile(path.join(__dirname, 'index.html'), { query: { test: test ? '1' : '0' } })
})
app.on('window-all-closed', () => app.quit())
ipcMain.handle(
  'pick',
  async () =>
    (
      await dialog.showOpenDialog(win, {
        filters: [{ name: 'MusicXML', extensions: ['musicxml', 'xml', 'mxl'] }],
        properties: ['openFile', 'multiSelections'],
      })
    ).filePaths,
)
ipcMain.handle('initial', () => ({
  files: process.argv
    .slice(2)
    .filter(supported)
    .map((f) => path.resolve(f)),
  example: path.join(root, 'examples', 'Canon.musicxml'),
}))
ipcMain.handle('read', async (_, file) => {
  if (!supported(file)) throw Error('请选择 MusicXML、XML 或 MXL 乐谱')
  if ((await fs.stat(file)).size > 64000000) throw Error('乐谱文件过大')
  return new Uint8Array(await fs.readFile(file))
})
if (test)
  ipcMain.handle('test', async (_, kind, v) => {
    if (kind === 'mxl') return path.join(root, 'tests', 'quartet-reference.mxl')
    if (kind === 'resize') win.setSize(...v)
    if (kind === 'capture' && /^\w+$/.test(v)) {
      try {
        await fs.writeFile(
          path.join(root, 'tmp', v + '.png'),
          (await win.webContents.capturePage()).toPNG(),
        )
      } catch (error) {
        console.log('Screenshot skipped', error.message.slice(0, 160))
      }
    }
    if (kind === 'end') {
      await fs.writeFile(path.join(root, 'tests', 'last-run.txt'), v)
      console.log(v)
      app.exit(v.startsWith('OK') ? 0 : 1)
    }
  })

let bridge
let piano
const pianoCommands =
  /^(start|stop|quit|alloff|note (?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-7]) (?:0|[1-9]|[1-9][0-9]|1[01][0-9]|12[0-7])|cc [0-9]{1,3} [0-9]{1,5}(?: (?:[0-9]|1[0-5]))?|input (?:off|[0-9]{1,4}))$/
function startPiano() {
  const child = node.spawn(path.join(__dirname, 'PianoEngine.exe'), [], { windowsHide: true })
  piano = child
  const notify = (line) => {
    if (win && !win.isDestroyed()) win.webContents.send('piano', line)
  }
  node.readline.createInterface({ input: child.stdout }).on('line', notify)
  child.stdin.on('error', () => {})
  child.on('error', (e) => notify('error ' + Buffer.from('无法启动 Pianoteq 引擎：' + e.message).toString('base64')))
  child.on('close', () => {
    if (piano === child) piano = null
    notify('exit')
  })
  return child
}
ipcMain.on('piano', (_, cmd) => {
  if (typeof cmd !== 'string' || !pianoCommands.test(cmd)) return
  if (cmd === 'start') {
    if (!piano) startPiano()
    return
  }
  if (!piano) return
  try {
    piano.stdin.write(cmd + '\n')
  } catch {}
})
ipcMain.on('midi', (_, cmd) => {
  if (
    !/^(list|piano|close|\d{1,4}|note (?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-7]) (?:0|[1-9]|[1-9][0-9]|1[01][0-9]|12[0-7]))$/.test(
      cmd,
    )
  )
    return
  if (!bridge) {
    const child = (bridge = require('node:child_process').spawn(
      path.join(__dirname, 'MidiBridge-v22.exe'),
      [],
      { windowsHide: true },
    ))
    const notify = (line) => {
      if (win && !win.isDestroyed()) win.webContents.send('midi', line)
    }
    require('node:readline').createInterface({ input: child.stdout }).on('line', notify)
    child.stdin.on('error', () => {})
    child.on('error', () => notify('lost'))
    child.on('close', () => {
      bridge = null
      notify('lost')
    })
  }
  bridge.stdin.write(cmd + '\n')
})
ipcMain.on('all-notes-off', () => {
  bridge?.stdin.write('alloff' + String.fromCharCode(10))
  piano?.stdin.write('alloff' + String.fromCharCode(10))
})
app.on('before-quit', () => {
  bridge?.stdin.end()
  try {
    piano?.stdin.write('quit\n')
    piano?.stdin.end()
  } catch {}
})
