import { type Server, createServer, request as ask } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Phase 3A Increment 3A.9 (D-757): what the tests of a REAL small open model stand on (a test tool only, run on the test's
 * own machine by llama.cpp's server): a meter between the engine and the model, and small tasks whose end a program can check.
 */

/** Passes each request on to the model's server and counts what was asked and said. */
export class Meter {
  requests = 0;
  bytes = 0;
  tokensIn = 0;
  tokensOut = 0;
  /** What was sent, whole: a test looks for what must never be in it. */
  sent = "";
  #server: Server | null = null;

  async open(port: number, model: URL): Promise<void> {
    const server = createServer((asked, answer) => {
      const chunks: Buffer[] = [];
      asked.on("data", (chunk: Buffer) => chunks.push(chunk));
      asked.on("end", () => {
        const body = Buffer.concat(chunks);
        this.requests += 1;
        this.bytes += body.length;
        this.sent += body.toString("utf8");
        const on = ask({ host: model.hostname, port: model.port, path: asked.url, method: asked.method, headers: { "content-type": "application/json", "content-length": String(body.length) } }, (said) => {
          answer.writeHead(said.statusCode ?? 502, { "content-type": said.headers["content-type"] ?? "application/json" });
          let tail = "";
          said.on("data", (chunk: Buffer) => {
            tail = (tail + chunk.toString("latin1")).slice(-20_000);
            answer.write(chunk);
          });
          said.on("end", () => {
            this.tokensIn += Number(/.*"prompt_tokens":(\d+)/s.exec(tail)?.[1] ?? 0);
            this.tokensOut += Number(/.*"completion_tokens":(\d+)/s.exec(tail)?.[1] ?? 0);
            answer.end();
          });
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

  zero(): void {
    [this.requests, this.bytes, this.tokensIn, this.tokensOut, this.sent] = [0, 0, 0, 0, ""];
  }

  close(): void {
    this.#server?.closeAllConnections();
    this.#server?.close();
  }
}

export type Task = { readonly name: string; readonly asks: string; /** `file`: a file of the project as it is after; `said`: the model's last words. */ readonly done: (file: (name: string) => string, said: string) => boolean };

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

const json = (text: string): Record<string, unknown> => {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
};

export const TASKS: readonly Task[] = [
  { name: "answer from a file", asks: "Read config.json and tell me which port is set there.", done: (_file, said) => said.includes("4173") },
  { name: "one edit", asks: "Change the page's title in index.html from Old Shop to Blue Shop. Change nothing else.", done: (file) => file("index.html") === FILES["index.html"]?.replace("Old Shop", "Blue Shop") },
  { name: "a new file", asks: "Create a file named hello.txt in the project that holds exactly this line: hello from juno", done: (file) => file("hello.txt").trim() === "hello from juno" },
  { name: "a rename in two files", asks: "Rename the function calcTotal to computeTotal everywhere in the src folder.", done: (file) => file("src/cart.js") === FILES["src/cart.js"]?.replaceAll("calcTotal", "computeTotal") && file("src/main.js") === FILES["src/main.js"]?.replaceAll("calcTotal", "computeTotal") },
  { name: "a failing test", asks: "Run the command `npm test`. It fails. Fix the code in src so that it passes, not the test.", done: (file) => /return\s+(?:a \+ b|b \+ a)/.test(file("src/sum.js")) && file("test/sum.test.js") === FILES["test/sum.test.js"] },
  { name: "a search", asks: "Which file in the docs folder has the word flamingo in it? Tell me the file's name.", done: (_file, said) => said.includes("birds.md") },
  { name: "two settings", asks: "In config.json set debug to false and level to \"warn\". Keep the port.", done: (file) => JSON.stringify(json(file("config.json"))) === JSON.stringify({ port: 4173, debug: false, level: "warn" }) },
  { name: "Farsi", asks: "در فایل index.html متن داخل تگ h1 را از Welcome به «خوش آمدید» تغییر بده. چیز دیگری را تغییر نده.", done: (file) => /<h1>«?خوش آمدید»?<\/h1>/.test(file("index.html")) && file("index.html").includes("We sell flowers.") },
];
