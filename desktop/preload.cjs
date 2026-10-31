const { contextBridge, ipcRenderer, webUtils } = require('electron')

contextBridge.exposeInMainWorld('shadowtickDesktop', {
  getPathForFile(file) {
    return webUtils.getPathForFile(file)
  },
  selectMediaFile() {
    return ipcRenderer.invoke('media:select-file')
  },
  getAppInfo() {
    return ipcRenderer.invoke('app:get-info')
  },
  checkForUpdates() {
    return ipcRenderer.invoke('app:check-for-updates')
  },
  openReleases() {
    return ipcRenderer.invoke('app:open-releases')
  },
  getModelStatus() {
    return ipcRenderer.invoke('ai:get-model-status')
  },
  downloadModels(ids) {
    return ipcRenderer.invoke('ai:download-models', ids)
  },
  alignLyrics(request) {
    return ipcRenderer.invoke('ai:align-lyrics', request)
  },
  cancelAlignment(requestId) {
    return ipcRenderer.invoke('ai:cancel-alignment', requestId)
  },
  onModelProgress(listener) {
    const handler = (_event, progress) => listener(progress)
    ipcRenderer.on('ai:model-progress', handler)
    return () => ipcRenderer.removeListener('ai:model-progress', handler)
  },
  onAiProgress(listener) {
    const handler = (_event, progress) => listener(progress)
    ipcRenderer.on('ai:progress', handler)
    return () => ipcRenderer.removeListener('ai:progress', handler)
  },
})
