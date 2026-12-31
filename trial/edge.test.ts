import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, copyFileSync } from "node:fs";
import { createServer } from "node:https";
import { type AddressInfo, connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { it } from "vitest";
import { ownCertificate } from "../packages/engine/test/index.js";
import { Door } from "../packages/engine/src/index.js";
import { EffectiveParameters } from "../packages/config/src/index.js";
import { boxLauncher, platform } from "../packages/platform/src/index.js";
import { serviceRegistry } from "../packages/mediated/src/index.js";
import { engineBoxes } from "../packages/runner/src/index.js";

// Report only: every line is printed, nothing is asserted but that the trial ran.
const edge = ["C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"].find((path) => existsSync(path)) ?? "msedge-not-found";
const note = (line: string): void => void process.stdout.write(`TRIAL ${line}\n`);

it("tries Edge through a pipe, outside and inside the box", async () => {
  const found = await platform().confinement.find(process.env["JUNO_TEST_PARTS"] ?? join(tmpdir(), "none"), realpathSync.native(tmpdir()));
  note(`box: ${found.level} | ${found.how} | ${found.why ?? ""} | edge: ${edge}`);
  const { key, cert } = ownCertificate(["page.test"]);
  const server = createServer({ key, cert }, (_request, response) => void response.writeHead(200, { "content-type": "text/html", "set-cookie": "seen=1" }).end("<input id='name'><button id='go' onclick=\"document.querySelector('#out').textContent='clicked: '+document.querySelector('#name').value\">Go</button><p id='out'></p>"));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const folder = mkdtempSync(join(realpathSync.native(tmpdir()), "juno-edge-"));
  mkdirSync(join(folder, "exchange"));
  const script = fileURLToPath(new URL("./drive.mjs", import.meta.url));

  const run = promisify(execFile);
  const boxes = engineBoxes(join(folder, "exchange"), EffectiveParameters.defaults(serviceRegistry([])), { level: "strong" });
  const launcher = boxLauncher(found, platform().accounts.self.acting);
  const quiet = ["--no-sandbox", "--disable-gpu", "--disable-crash-reporter", "--disable-breakpad", "--disable-component-update", "--disable-features=NetworkServiceSandbox"];
  const variants: readonly (readonly [string, readonly string[]])[] = [["control: a child's extra pipes", []], ["quiet, no sandbox", quiet], ["quiet, GPU inside", [...quiet, "--in-process-gpu"]], ["quiet, GPU and network inside", [...quiet, "--in-process-gpu", "--enable-features=NetworkServiceInProcess2"]], ["quiet, one process", [...quiet, "--single-process"]], ["quiet, one process, no zygote, no proxy", [...quiet, "--single-process", "--no-zygote", "--no-proxy-server"]]];
  for (const [name, flags] of variants) {
    note(`--- in the box: ${name}`);
    const scratch = mkdtempSync(join(folder, "run-"));
    const control = name.startsWith("control");
    const program = join(scratch, control ? "echo.mjs" : "drive.mjs");
    copyFileSync(control ? script.replace("drive.mjs", "echo.mjs") : script, program);
    const box = await boxes(scratch);
    const door = new Door({ services: { "page.test": () => connect(port, "127.0.0.1") } });
    let out = "";
    try {
      const child = launcher.launch({ program: process.execPath, args: control ? [program] : [program, edge, "JUNO_ADDRESS", "https://page.test/", scratch, ...flags], cwd: scratch, env: {}, home: "private", confines: box.confines({ read: [], keep: [], address: () => door.open() }) });
      child.stdout.on("data", (piece: Buffer) => (out += piece.toString("utf8")));
      child.stderr?.on("data", (piece: Buffer) => (out += `stderr: ${piece.toString("utf8").slice(-600)}\n`));
      child.stdin.end();
      const timer = setTimeout(() => {
        note("killed after 150 s");
        void child.kill("SIGKILL");
      }, 150_000);
      await new Promise<void>((resolve) => {
        child.once("exit", (code) => {
          out += `exit ${String(code)}\n`;
          resolve();
        });
        child.started.catch((error: unknown) => {
          out += `not started: ${String(error)}\n`;
          resolve();
        });
      });
      clearTimeout(timer);
      await child.gone;
    } catch (error: unknown) {
      out += `error: ${String(error)}\n`;
    } finally {
      note(out);
      note(`profile files: ${existsSync(join(scratch, "juno-edge-profile")) ? String(readdirSync(join(scratch, "juno-edge-profile")).length) : "none"}`);
      door.close();
      box.remove();
    }
    const left = await run("tasklist", ["/fi", "imagename eq msedge.exe", "/nh"]).then(({ stdout }) => stdout.split("\n").filter((line) => line.startsWith("msedge")).length, () => -1);
    note(`msedge processes left: ${String(left)}`);
  }
  server.close();
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}, 900_000);
