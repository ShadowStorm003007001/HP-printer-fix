'use strict';
// HP printer fix preload：仅暴露白名单 IPC 与文件路径解析。
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const allowed = new Set([
  'doc:state', 'doc:open', 'doc:switch-tab', 'doc:close-tab', 'doc:render-page', 'doc:mouse', 'doc:key', 'doc:type-text',
  'doc:command', 'doc:select-all', 'doc:selection', 'doc:apply-color', 'doc:undo', 'doc:redo',
  'doc:save', 'doc:copy', 'doc:cut', 'doc:paste', 'doc:clipboard-write',
  'fonts:list', 'printers:list', 'dialog:open', 'dialog:save-as',
  'association:status', 'association:register', 'print:start', 'print:decide',
  'app:startup-file', 'app:force-close',
]);
const events = new Set(['print:event', 'app:request-close', 'app:close-blocked', 'app:open-external', 'doc:meta-updated', 'doc:page-ready']);

contextBridge.exposeInMainWorld('zhixu', {
  invoke(channel, ...args) {
    if (!allowed.has(channel)) return Promise.resolve({ ok: false, error: '未授权的接口：' + channel });
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, callback) {
    if (!events.has(channel)) return () => {};
    const listener = (_event, ...args) => callback(...args);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  ready() { ipcRenderer.send('app:renderer-ready'); },
  pathForFile(file) { return webUtils.getPathForFile(file); },
});
