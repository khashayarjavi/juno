import { randomBytes } from "node:crypto";
import { type IncomingMessage, type OutgoingHttpHeaders, type Server, type ServerResponse, createServer, request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";

/**
 * The provider gateway of engine `open` (Phase 1 Increment 1.1; R2; D-511). OpenCode runs as the agent account, where
 * any command it runs can read its environment and configuration, so the operator's provider keys never reach it. For
 * each OpenCode server the engine opens one gateway on the loopback address: OpenCode's providers name the gateway as
 * their address and a fresh token in place of each key; the gateway takes only a request that carries one of that
 * provider's tokens, puts the operator's key where the token was, and passes the request to the provider's own address
 * as the operator configured it, and the answer back. A token is worth nothing once its server stops.
 */

/**
 * One provider's way through the gateway: where its requests go, and each token with what gives the key it stands for now
 * (undefined: the operator removed it). A key he replaces in /keys serves the sessions that already run (D-595).
 */
export type GatewayRoute = { readonly upstream: URL; readonly secrets: ReadonlyMap<string, () => string | undefined> };

/** Request and answer headers that belong to one connection and are never passed on. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host"]);

export class GatewayError extends Error {
  override readonly name = "GatewayError";
}

/** A `{env:NAME}` reference in a provider's settings: a key the operator keeps in JUNO's environment. */
const REFERENCE = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Every string in `value`, with `replace` applied (objects and arrays walked; nothing else changes). */
function mapStrings(value: unknown, replace: (text: string) => string): unknown {
  if (typeof value === "string") return replace(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, replace));
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, mapStrings(item, replace)]));
  return value;
}

/**
 * THE judgement of which providers go through the gateway, and how (D-413): a provider whose settings name a key
 * (`{env:NAME}`) must give its address (`settings.baseURL`, http or https, naming no key); each key gets a fresh token.
 * A provider that names no key is left as it is. Throws, naming the provider, on a provider that cannot be routed or a
 * key that is not set.
 */
export function gatewayRoutes(providers: Readonly<Record<string, { readonly settings?: Readonly<Record<string, unknown>> | undefined }>>, keys: (name: string) => string | undefined): Map<string, { readonly route: GatewayRoute; readonly tokens: ReadonlyMap<string, string> }> {
  const routes = new Map<string, { readonly route: GatewayRoute; readonly tokens: ReadonlyMap<string, string> }>();
  for (const [id, provider] of Object.entries(providers)) {
    const settings = provider.settings ?? {};
    const names = new Set([...JSON.stringify(settings).matchAll(REFERENCE)].map((match) => match[1] ?? ""));
    if (names.size === 0) continue;
    const base = settings["baseURL"];
    if (typeof base !== "string" || base.includes("{env:")) throw new GatewayError(`provider ${id} names a key, so it must give its address as settings.baseURL (http or https, naming no key)`);
    let upstream: URL;
    try {
      upstream = new URL(base);
    } catch {
      throw new GatewayError(`provider ${id}'s settings.baseURL is not an address`);
    }
    if ((upstream.protocol !== "https:" && upstream.protocol !== "http:") || upstream.username !== "" || upstream.password !== "" || upstream.search !== "" || upstream.hash !== "") throw new GatewayError(`provider ${id}'s settings.baseURL must be a plain http or https address`);
    const tokens = new Map<string, string>();
    const secrets = new Map<string, () => string | undefined>();
    for (const name of names) {
      const value = keys(name);
      if (value === undefined || value === "") throw new GatewayError(`provider ${id}'s key ${name} is not set in JUNO's environment`);
      const token = `juno-gateway-${randomBytes(24).toString("hex")}`;
      tokens.set(name, token);
      secrets.set(token, () => keys(name));
    }
    routes.set(id, { route: { upstream, secrets }, tokens });
  }
  return routes;
}

/**
 * The operator's providers as OpenCode gets them: each routed provider's address is the gateway's, and each key is its
 * token. Providers that name no key are unchanged.
 */
export function gatewayProviders<P extends { readonly settings?: Readonly<Record<string, unknown>> | undefined }>(providers: Readonly<Record<string, P>>, routes: ReadonlyMap<string, { readonly tokens: ReadonlyMap<string, string> }>, address: string): Record<string, P> {
  const out: Record<string, P> = {};
  for (const [id, provider] of Object.entries(providers)) {
    const routed = routes.get(id);
    if (routed === undefined) {
      out[id] = provider;
      continue;
    }
    const settings = mapStrings(provider.settings ?? {}, (text) => text.replace(REFERENCE, (_whole, name: string) => routed.tokens.get(name) ?? "")) as Record<string, unknown>;
    out[id] = { ...provider, settings: { ...settings, baseURL: `${address}/${id}` } };
  }
  return out;
}

/** Puts each token's key where the token is. */
function reveal(text: string, secrets: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [token, value] of secrets) out = out.split(token).join(value);
  return out;
}

/** Whether `text` carries one of the route's tokens. */
function carries(text: string, secrets: GatewayRoute["secrets"]): boolean {
  for (const token of secrets.keys()) if (text.includes(token)) return true;
  return false;
}

export class ProviderGateway {
  /** The loopback address and port: the providers' address is this, then `/<provider id>`. */
  readonly address: string;
  readonly #server: Server;

  private constructor(server: Server, address: string) {
    this.#server = server;
    this.address = address;
  }

  /** Opens a gateway for `routes` (provider id → route) on the loopback address, at a port the system picks. */
  static async open(routes: ReadonlyMap<string, GatewayRoute>): Promise<ProviderGateway> {
    const server = createServer((incoming, outgoing) => forward(routes, incoming, outgoing));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
    const bound = server.address();
    if (typeof bound !== "object" || bound === null) throw new GatewayError("the gateway did not listen");
    return new ProviderGateway(server, `http://127.0.0.1:${String(bound.port)}`);
  }

  close(): Promise<void> {
    this.#server.closeAllConnections();
    return new Promise((resolve) => this.#server.close(() => resolve()));
  }
}

function refuse(outgoing: ServerResponse, status: number, reason: string): void {
  outgoing.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  outgoing.end(`${reason}\n`);
}

/** One request: `/<provider>/<rest>` goes to the provider's address plus `<rest>`, with its keys in place of its tokens. */
function forward(routes: ReadonlyMap<string, GatewayRoute>, incoming: IncomingMessage, outgoing: ServerResponse): void {
  // Any program of the agent account can write to this port: what is no address is refused, never thrown (D-701).
  const target = URL.parse(incoming.url ?? "/", "http://gateway.invalid");
  if (target === null) return refuse(outgoing, 400, "that is not an address");
  const [, id = "", ...rest] = target.pathname.split("/");
  const route = routes.get(id);
  if (route === undefined) return refuse(outgoing, 404, "JUNO's gateway has no such provider");
  const keys = new Map<string, string>();
  for (const [token, now] of route.secrets) {
    const value = now();
    if (value === undefined || value === "") return refuse(outgoing, 403, "the operator removed this provider's key from JUNO");
    keys.set(token, value);
  }
  const headers: OutgoingHttpHeaders = {};
  let presented = carries(target.search, route.secrets);
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    const values = Array.isArray(value) ? value : [value];
    if (values.some((item) => carries(item, route.secrets))) presented = true;
    headers[name] = Array.isArray(value) ? values.map((item) => reveal(item, keys)) : reveal(value, keys);
  }
  // Only OpenCode, holding this server's token, may use the operator's key.
  if (!presented) return refuse(outgoing, 403, "JUNO's gateway takes only a request that carries its token");
  const upstream = new URL(route.upstream.href);
  upstream.pathname = `${upstream.pathname.replace(/\/$/, "")}/${rest.join("/")}`;
  upstream.search = reveal(target.search, keys);
  const send = upstream.protocol === "https:" ? httpsRequest : httpRequest;
  const call = send(upstream, { method: incoming.method ?? "GET", headers }, (answer) => {
    const { statusCode = 0 } = answer;
    if (statusCode < 100) {
      answer.destroy();
      return refuse(outgoing, 502, "the provider's answer was none");
    }
    const back: OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(answer.headers)) if (value !== undefined && !HOP_BY_HOP.has(name.toLowerCase())) back[name] = value;
    outgoing.writeHead(statusCode, back);
    answer.pipe(outgoing);
  });
  call.on("error", () => {
    if (!outgoing.headersSent) refuse(outgoing, 502, "JUNO's gateway could not reach the provider");
    else outgoing.destroy();
  });
  incoming.pipe(call);
}
