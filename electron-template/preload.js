const { contextBridge, ipcRenderer } = require('electron');

const ALLOWED_WINDOW_ACTIONS = new Set(['minimize', 'toggle-maximize', 'close', 'is-maximized']);

contextBridge.exposeInMainWorld('desktopApp', {
  getAppInfo: () => ipcRenderer.invoke('zip2desktop:get-app-info'),
  windowControls: {
    minimize: () => ipcRenderer.invoke('zip2desktop:window-control', 'minimize'),
    toggleMaximize: () => ipcRenderer.invoke('zip2desktop:window-control', 'toggle-maximize'),
    close: () => ipcRenderer.invoke('zip2desktop:window-control', 'close'),
    isMaximized: () => ipcRenderer.invoke('zip2desktop:window-control', 'is-maximized'),
    sendAction: (action) => {
      if (!ALLOWED_WINDOW_ACTIONS.has(action)) {
        return Promise.reject(new Error('Invalid window action'));
      }
      return ipcRenderer.invoke('zip2desktop:window-control', action);
    },
    onMaximizeChange: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, isMax) => callback(Boolean(isMax));
      ipcRenderer.on('zip2desktop:maximize-changed', listener);
      return () => ipcRenderer.removeListener('zip2desktop:maximize-changed', listener);
    },
  },
  openExternal: (url) => {
    if (typeof url !== 'string') return Promise.resolve(false);
    return ipcRenderer.invoke('zip2desktop:open-external', url);
  },
});
