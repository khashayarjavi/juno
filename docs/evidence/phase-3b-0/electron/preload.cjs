const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("shell", { send: (text) => ipcRenderer.send("send", text), onMessage: (listener) => ipcRenderer.on("line", (_event, line) => listener(line)) });
