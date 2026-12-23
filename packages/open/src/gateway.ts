import { randomBytes } from "node:crypto";
import { type IncomingMessage, type OutgoingHttpHeaders, type RequestListener, type Server, type ServerResponse, createServer, request as httpRequest } from "node:http";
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
 * What a token stands for: what gives its key now (undefined: the operator removed it), and the only headers (lower case)
 * and query parameters it is put back in. A key he replaces in /keys serves the sessions that already run (D-595).
 */
export type GatewaySecret = { readonly now: () => string | undefined; readonly headers: ReadonlySet<string>; readonly query: ReadonlySet<string> };
/** One provider's way through the gateway: where its requests go, and each token with what it stands for. */
export type GatewayRoute = { readonly upstream: URL; readonly secrets: ReadonlyMap<string, GatewaySecret> };

/** The headers in which providers take a key given as a setting of its own, such as `apiKey`. */
const CREDENTIAL_HEADERS = ["authorization", "x-api-key", "api-key", "x-goog-api-key"] as const;

/** Request and answer headers that belong to one connection and are never passed on. */
const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "host"]);

export class GatewayError extends Error {
  override readonly name = "GatewayError";
}

/** A `{env:NAME}` reference in a provider's settings: a key the operator keeps in JUNO's environment. */
const REFERENCE = /\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Whether a setting names the key `name`. */
function namesKey(setting: unknown, name: string): boolean {
  return (JSON.stringify(setting) ?? "").includes(`{env:${name}}`);
}

/** The members of a setting that is an object, by name; none for anything else. */
function members(setting: unknown): readonly (readonly [string, unknown])[] {
  return typeof setting === "object" && setting !== null && !Array.isArray(setting) ? Object.entries(setting) : [];
}

/**
 * THE judgement of where a key goes (D-413; D-695): the header or the query parameter the provider's settings write it in
 * (`headers`, `queryParams`), and for any other setting the headers providers take a key in. Nowhere else: a command that
 * holds the token could put it in a header the provider repeats in its answer, and read the key there (B-91).
 */
function placesOf(settings: Readonly<Record<string, unknown>>, name: string): Pick<GatewaySecret, "headers" | "query"> {
  const { headers, queryParams, ...others } = settings;
  const written = members(headers).filter(([, value]) => namesKey(value, name)).map(([header]) => header.toLowerCase());
  return {
    headers: new Set([...written, ...(namesKey(others, name) ? CREDENTIAL_HEADERS : [])]),
    query: new Set(members(queryParams).filter(([, value]) => namesKey(value, name)).map(([parameter]) => parameter)),
  };
}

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
 * A provider that names no key is left as it is, unless `all`: a box reaches no address but JUNO's. Throws, naming the provider, on a provider that cannot be routed or a
 * key that is not set.
 */
export function gatewayRoutes(providers: Readonly<Record<string, { readonly settings?: Readonly<Record<string, unknown>> | undefined }>>, keys: (name: string) => string | undefined, all = false): Map<string, { readonly route: GatewayRoute; readonly tokens: ReadonlyMap<string, string> }> {
  const routes = new Map<string, { readonly route: GatewayRoute; readonly tokens: ReadonlyMap<string, string> }>();
  for (const [id, provider] of Object.entries(providers)) {
    const settings = provider.settings ?? {};
    const names = new Set([...JSON.stringify(settings).matchAll(REFERENCE)].map((match) => match[1] ?? ""));
    if (names.size === 0 && !all) continue;
    const base = settings["baseURL"];
    if (typeof base !== "string" || base.includes("{env:")) throw new GatewayError(`provider ${id} ${names.size === 0 ? "is used from JUNO's sandbox" : "names a key"}, so it must give its address as settings.baseURL (http or https, naming no key)`);
    let upstream: URL;
    try {
      upstream = new URL(base);
    } catch {
      throw new GatewayError(`provider ${id}'s settings.baseURL is not an address`);
    }
    if ((upstream.protocol !== "https:" && upstream.protocol !== "http:") || upstream.username !== "" || upstream.password !== "" || upstream.search !== "" || upstream.hash !== "") throw new GatewayError(`provider ${id}'s settings.baseURL must be a plain http or https address`);
    const tokens = new Map<string, string>();
    const secrets = new Map<string, GatewaySecret>();
    for (const name of names) {
      const value = keys(name);
      if (value === undefined || value === "") throw new GatewayError(`provider ${id}'s key ${name} is not set in JUNO's environment`);
      const token = `juno-gateway-${randomBytes(24).toString("hex")}`;
      tokens.set(name, token);
      secrets.set(token, { now: () => keys(name), ...placesOf(settings, name) });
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

/** Answers a box's requests for `routes`, at JUNO's one address of it: the gateway without a port of its own (3A.5). */
export function gatewayAnswers(routes: ReadonlyMap<string, GatewayRoute>): RequestListener {
  return (incoming, outgoing) => forward(routes, incoming, outgoing);
}

function refuse(outgoing: ServerResponse, status: number, reason: string): void {
  outgoing.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  outgoing.end(`${reason}\n`);
}

/** One request: `/<provider>/<rest>` goes to the provider's address plus `<rest>`, with each key in its token's place, and only there. */
function forward(routes: ReadonlyMap<string, GatewayRoute>, incoming: IncomingMessage, outgoing: ServerResponse): void {
  // Any program of the agent account can write to this port: what is no address is refused, never thrown (D-695).
  const target = URL.parse(incoming.url ?? "/", "http://gateway.invalid");
  if (target === null) return refuse(outgoing, 400, "that is not an address");
  const [, id = "", ...rest] = target.pathname.split("/");
  const route = routes.get(id);
  if (route === undefined) return refuse(outgoing, 404, "JUNO's gateway has no such provider");
  const keys: (Pick<GatewaySecret, "headers" | "query"> & { readonly token: string; readonly key: string })[] = [];
  for (const [token, { now, headers, query }] of route.secrets) {
    const key = now();
    if (key === undefined || key === "") return refuse(outgoing, 403, "the operator removed this provider's key from JUNO");
    keys.push({ token, key, headers, query });
  }
  let presented = false;
  /** `text`, found in the header or query parameter `name`, with the key of each token that belongs there. */
  const reveal = (text: string, kind: "headers" | "query", name: string): string => {
    let out = text;
    for (const secret of keys) {
      if (!secret[kind].has(name) || !out.includes(secret.token)) continue;
      presented = true;
      out = out.split(secret.token).join(secret.key);
    }
    return out;
  };
  const headers: OutgoingHttpHeaders = {};
  for (const [name, value] of Object.entries(incoming.headers)) {
    if (value === undefined || HOP_BY_HOP.has(name.toLowerCase())) continue;
    headers[name] = Array.isArray(value) ? value.map((item) => reveal(item, "headers", name)) : reveal(value, "headers", name);
  }
  // A query without a key's own parameter goes on exactly as it came.
  const query = new URLSearchParams(target.search);
  if (keys.some((secret) => [...secret.query].some((name) => query.has(name)))) {
    const revealed = new URLSearchParams([...query].map(([name, value]): [string, string] => [name, reveal(value, "query", name)]));
    target.search = revealed.toString();
  }
  // Only OpenCode, holding this server's token, may use the operator's key, and only where that provider takes it.
  if (!presented && keys.length > 0) return refuse(outgoing, 403, "JUNO's gateway takes only a request that carries its token where the provider takes its key");
  const upstream = new URL(route.upstream.href);
  upstream.pathname = `${upstream.pathname.replace(/\/$/, "")}/${rest.join("/")}`;
  upstream.search = target.search;
  // A body whose length is not said keeps its own frame, or the provider would read it as a request of its own.
  if (incoming.headers["transfer-encoding"] !== undefined) headers["transfer-encoding"] = "chunked";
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
