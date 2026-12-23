import { execFileSync } from "node:child_process";
import net from "node:net";
import os from "node:os";
const listen = (port, host) => new Promise((r) => { const s = net.createServer((c) => c.end("inside")); s.on("error", (e) => r(`${host} ${port} ${e.code}`)); s.listen(port, host, () => r(`${host} ${port} listens`)); });
console.log(await listen(3000, undefined), await listen(3001, "127.0.0.1"), await listen(3002, "::1"));
for (const [cmd, args] of [["netstat.exe", ["-ano", "-p", "TCP"]], ["powershell.exe", ["-NoProfile", "-Command", "Get-NetTCPConnection -State Listen | Select-Object LocalAddress,LocalPort,OwningProcess | Out-String"]]]) {
  try { console.log(cmd, execFileSync(cmd, args, { encoding: "utf8", timeout: 30000 }).split("\n").filter((l) => /300[0-2]|Active/.test(l)).join("|")); } catch (e) { console.log(cmd, String(e.message).slice(0, 400)); }
}
console.log("pid", process.pid, Object.values(os.networkInterfaces()).flat().map((a) => a.address).join(" "));
console.log("READY");
setInterval(() => undefined, 1000);
