import { Buffer } from "node:buffer";
import { request } from "node:http";
import process from "node:process";
import { URL } from "node:url";

/**
 * JUNO's governor plugin for OpenCode 2 (engine `open`; Phase 0 Increment 0.5; D-499). OpenCode loads it from the
 * configuration engine `open` writes, told where JUNO's channel is (a Unix socket, or JUNO's one address of a sandbox)
 * and its token. It decides
 * nothing: every tool call OpenCode is about to run (`execute.before`, which OpenCode runs for the main agent's calls,
 * a sub-agent's, parallel calls and Code Mode's inner calls) is handed to JUNO, and the call is blocked by throwing
 * unless JUNO answers `allow`; on an allow, the input is replaced by the one JUNO judged. Each result goes back to JUNO
 * (`execute.after`). Any failure to reach JUNO, or any answer it cannot read, blocks the call (fail closed).
 */

function post(options, path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const { hostname, port } = options.address === undefined ? {} : new URL(options.address);
    const sent = request({ ...(options.address === undefined ? { socketPath: options.socket, path } : { hostname, port, path: `/-${path}` }), method: "POST", headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data), authorization: `Bearer ${options.token}` } }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () => {
        try {
          resolve({ status: response.statusCode, body: JSON.parse(text) });
        } catch (error) {
          reject(error);
        }
      });
    });
    sent.on("error", reject);
    sent.end(data);
  });
}

export default {
  id: "juno-governor",
  async setup(context) {
    // In a sandbox OpenCode finds this file by itself and gives it no options: they are in a variable, hidden like the rest.
    const options = process.env.JUNO_GOVERNOR === undefined ? (context.options ?? {}) : JSON.parse(process.env.JUNO_GOVERNOR);
    if ((typeof options.socket !== "string" && typeof options.address !== "string") || typeof options.token !== "string" || !Array.isArray(options.strip) || !options.strip.every((name) => typeof name === "string")) {
      throw new Error("juno-governor: JUNO's channel is not configured, so OpenCode must not run");
    }
    // D-505: no command OpenCode starts sees the variables that let it drive OpenCode's own server or JUNO's channel
    // (the server's password, the configuration that holds the channel's token) or the provider keys: each is removed
    // from the command's environment before it starts. A build of OpenCode without this hook does not run under JUNO.
    if (typeof context.shell?.hook !== "function") throw new Error("juno-governor: this OpenCode cannot hide JUNO's secrets from its commands, so it must not run");
    await context.shell.hook("create.before", async (event) => {
      for (const name of options.strip) Reflect.deleteProperty(event.env, name);
    });
    await context.tool.hook("execute.before", async (event) => {
      let answer;
      try {
        answer = await post(options, "/judge", { tool: event.tool, id: event.id, session: event.sessionID, agent: event.agent, codemode: event.codemode, input: event.input });
      } catch (error) {
        throw new Error(`JUNO could not be reached, so this call is blocked: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
      }
      const body = answer.body;
      if (answer.status !== 200 || typeof body !== "object" || body === null || body.decision !== "allow" || typeof body.input !== "object" || body.input === null) {
        throw new Error(typeof body?.reason === "string" ? body.reason : "JUNO did not allow this call");
      }
      event.input = body.input;
    });
    await context.tool.hook("execute.after", async (event) => {
      const output = event.status === "completed" ? event.result : event.error;
      try {
        await post(options, "/result", { tool: event.tool, id: event.id, session: event.sessionID, input: event.input, status: event.status, output });
      } catch {
        // JUNO records a missing result itself (mode C's result_missing).
      }
    });
    // Ready only once every hook is registered: JUNO uses this server only after this answer.
    const ready = await post(options, "/ready", {});
    if (ready.status !== 200) throw new Error("juno-governor: JUNO refused the plugin's ready report");
  },
};
