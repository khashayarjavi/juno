const { app, BrowserWindow, ipcMain, protocol } = require("electron");
const { readFileSync } = require("node:fs"); const { join, basename, extname } = require("node:path"); const net = require("node:net");
const PAGE = join(__dirname, "page"), KINDS = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
protocol.registerSchemesAsPrivileged([{ scheme: "juno", privileges: { standard: true, secure: true } }]);
app.enableSandbox();
app.whenReady().then(() => {
  protocol.handle("juno", (request) => { const file = basename(new URL(request.url).pathname) || "index.html"; return new Response(readFileSync(join(PAGE, file)), { headers: { "content-type": KINDS[extname(file)] } }); });
  const window = new BrowserWindow({ width: 1100, height: 700, webPreferences: { preload: join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false } });
  const service = net.connect(process.env.PROOF_SOCKET); let held = "";
  service.on("data", (data) => { held += data; const lines = held.split("\n"); held = lines.pop(); for (const line of lines) window.webContents.send("line", line); });
  service.on("close", () => app.quit());
  ipcMain.on("send", (_event, text) => service.write(`${text}\n`));
  void window.loadURL("juno://app/index.html");
});
