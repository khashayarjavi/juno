// The Claude Agent SDK of the JUNO that was just installed, whose model is scripted (D-002; Phase 3A Increment 3A.8):
// what the real Claude Code sends to Anthropic's address arrives at the driver's own server on this machine, over TLS with
// a certificate made for this run. drive.mjs copies this file beside the installed SDK and names it in the engines file.
import net from "node:net";
import { syncBuiltinESMExports } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { query as real } from "./sdk.mjs";

const { port, authority } = JSON.parse(readFileSync(fileURLToPath(new URL("scripted.json", import.meta.url)), "utf8"));
const connect = net.connect;
net.connect = (...args) => (args[0]?.host === "api.anthropic.com" ? connect({ host: "127.0.0.1", port }) : connect(...args));
syncBuiltinESMExports();

export const query = ({ prompt, options }) => real({ prompt, options: { ...options, env: { ...options.env, NODE_EXTRA_CA_CERTS: authority } } });
