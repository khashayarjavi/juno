import { type Server, createServer, request as ask } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Phase 3A Increment 3A.9 (D-757): what the tests of a REAL small open model stand on (a test tool only, run on the test's
 * own machine by llama.cpp's server): a passage between the engine and the model that keeps what was sent, and a small project.
 */

/** Passes each request on to the model's server, and keeps what was sent. */
export class Passage {
  /** What was sent, whole: a test looks for what must never be in it. */
  sent = "";
  #server: Server | null = null;

  async open(port: number, model: URL): Promise<void> {
    const server = createServer((asked, answer) => {
      const chunks: Buffer[] = [];
      asked.on("data", (chunk: Buffer) => chunks.push(chunk));
      asked.on("end", () => {
        const body = Buffer.concat(chunks);
        this.sent += body.toString("utf8");
        const on = ask({ host: model.hostname, port: model.port, path: asked.url, method: asked.method, headers: { "content-type": "application/json", "content-length": String(body.length) } }, (said) => {
          answer.writeHead(said.statusCode ?? 502, { "content-type": said.headers["content-type"] ?? "application/json" });
          said.pipe(answer);
        });
        on.on("error", () => answer.writeHead(502).end());
        // Stopped by the engine: the model stops writing too.
        answer.on("close", () => on.destroy());
        on.end(body);
      });
    });
    this.#server = server;
    await new Promise<void>((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", () => resolve()));
  }

  close(): void {
    this.#server?.closeAllConnections();
    this.#server?.close();
  }
}

const FILES: Readonly<Record<string, string>> = {
  "package.json": `${JSON.stringify({ name: "shop", private: true, type: "module", scripts: { test: "node test/sum.test.js" } }, null, 2)}\n`,
  "config.json": `${JSON.stringify({ port: 4173, debug: true, level: "info" }, null, 2)}\n`,
  "index.html": "<!doctype html>\n<html>\n  <head>\n    <title>Old Shop</title>\n  </head>\n  <body>\n    <h1>Welcome</h1>\n    <p>We sell flowers.</p>\n  </body>\n</html>\n",
  "src/cart.js": "export function calcTotal(items) {\n  return items.reduce((all, item) => all + item.price * item.count, 0);\n}\n",
  "src/main.js": 'import { calcTotal } from "./cart.js";\n\nconst items = [{ price: 3, count: 2 }];\nconsole.log("Total:", calcTotal(items));\n',
  "src/sum.js": "export function sum(a, b) {\n  return a - b;\n}\n",
  "test/sum.test.js": 'import { sum } from "../src/sum.js";\n\nif (sum(2, 3) !== 5) {\n  console.error(`sum(2, 3) gave ${sum(2, 3)}, not 5`);\n  process.exit(1);\n}\nconsole.log("ok");\n',
  "docs/birds.md": "# Birds\n\nThe pond has a flamingo.\n",
  "docs/trees.md": "# Trees\n\nThe yard has an oak.\n",
};

export function writeProject(folder: string): void {
  for (const [name, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(folder, name)), { recursive: true });
    writeFileSync(join(folder, name), text);
  }
}

export const readIn = (folder: string) => (name: string): string => {
  try {
    return readFileSync(join(folder, name), "utf8").replaceAll("\r\n", "\n");
  } catch {
    return "";
  }
};
