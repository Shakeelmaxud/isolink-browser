const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('isolink', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (cfg) => ipcRenderer.invoke('config:save', cfg),
  getState: () => ipcRenderer.invoke('state:get'),
  saveState: (state) => ipcRenderer.invoke('state:save', state),
  tunePartition: (partition) => ipcRenderer.invoke('tune-partition', partition),
  registerGuest: (id, partition) => ipcRenderer.send('guest-partition', { id, partition }),
  onNewTab: (fn) => ipcRenderer.on('new-tab', (e, data) => fn(data)),
  setProxy: (data) => ipcRenderer.invoke('proxy:set', data),
  pickFolder: () => ipcRenderer.invoke('dialog:pickFolder'),
  pickVpnFile: () => ipcRenderer.invoke('dialog:pickVpnFile'),
  loadExtension: (data) => ipcRenderer.invoke('ext:load', data),
  removeExtension: (data) => ipcRenderer.invoke('ext:remove', data),
  importVpn: (srcPath) => ipcRenderer.invoke('vpn:import', srcPath),
  connectVpn: (profile) => ipcRenderer.invoke('vpn:connect', profile),
  disconnectVpn: (id) => ipcRenderer.invoke('vpn:disconnect', id),
  vpnStatus: () => ipcRenderer.invoke('vpn:status')
});
