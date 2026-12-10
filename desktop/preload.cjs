const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('barecode', Object.freeze({
  state: () => ipcRenderer.invoke('workbench:state'),
  select: (folder) => ipcRenderer.invoke('workbench:select', folder),
  runReview: (id) => ipcRenderer.invoke('workbench:run-review', id),
  traceList: (id) => ipcRenderer.invoke('workbench:trace-list', id),
  traceRead: (id, entry) => ipcRenderer.invoke('workbench:trace-read', id, entry),
  newConversation: () => ipcRenderer.invoke('workbench:conversation-new'),
  renameConversation: (id, title) => ipcRenderer.invoke('workbench:conversation-rename', id, title),
  forkConversation: (id) => ipcRenderer.invoke('workbench:conversation-fork', id),
  deleteConversation: (id) => ipcRenderer.invoke('workbench:conversation-delete', id),
  clearHistory: () => ipcRenderer.invoke('workbench:clear-history'),
  choose: () => ipcRenderer.invoke('workbench:choose'),
  snapshot: () => ipcRenderer.invoke('workbench:snapshot'),
  run: (options) => ipcRenderer.invoke('workbench:run', options),
  decide: (id, allow) => ipcRenderer.invoke('workbench:decide', id, allow),
  stop: () => ipcRenderer.invoke('workbench:stop'),
  setPermissions: (mode) => ipcRenderer.invoke('workbench:permissions', mode),
  upgradeResult: () => ipcRenderer.invoke('workbench:upgrade-result'),
  appearance: () => ipcRenderer.invoke('workbench:appearance'),
  saveAppearance: (theme) => ipcRenderer.invoke('workbench:appearance-save', theme),
  preferences: () => ipcRenderer.invoke('workbench:preferences'),
  savePreferences: (config) => ipcRenderer.invoke('workbench:preferences-save', config),
  models: (connection) => ipcRenderer.invoke('workbench:models', connection),
  account: () => ipcRenderer.invoke('workbench:account'),
  login: () => ipcRenderer.invoke('workbench:login'),
  cancelLogin: () => ipcRenderer.invoke('workbench:login-cancel'),
  logout: () => ipcRenderer.invoke('workbench:logout'),
  onEvent: (f) => {
    const listener = (_, event) => f(event);
    ipcRenderer.on('workbench:event', listener);
    return () => ipcRenderer.removeListener('workbench:event', listener);
  },
}));
