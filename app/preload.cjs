const { contextBridge, ipcRenderer, webUtils } = require('electron')
const api = {
  midi: (cmd) => ipcRenderer.send('midi', cmd),
  allNotesOff: () => ipcRenderer.send('all-notes-off'),
  listen: (fn) => ipcRenderer.on('midi', (_, msg) => fn(msg)),
  piano: (cmd) => ipcRenderer.send('piano', cmd),
  onPiano: (fn) => ipcRenderer.on('piano', (_, msg) => fn(msg)),
  paths: (files) => files.map((f) => webUtils.getPathForFile(f)),
}
for (const key of ['pick', 'initial', 'read', 'test'])
  api[key] = (...args) => ipcRenderer.invoke(key, ...args)
contextBridge.exposeInMainWorld('desk', api)
