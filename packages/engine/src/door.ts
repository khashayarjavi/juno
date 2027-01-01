import { type RequestListener, type Server, type ServerResponse, createServer } from "node:http";
import { BlockList, connect } from "node:net";
import { type Duplex, duplexPair } from "node:stream";

/**
 * JUNO's one address, as a program in a box reaches it (`JUNO_ADDRESS`; spec/architecture.md §5.6; Phase 3A Increment
 * 3A.5). It listens nowhere: each connection comes over the box's own input and output (`Confines.address`). Behind it is
 * what the engine puts there: the answers to plain requests, the services it names, and, as an ordinary web proxy, the
 * hosts it opens. Nothing else of any network is reached from the box.
 */
export type DoorOptions = {
  /** Answers a request to the address itself. */
  readonly answer?: RequestListener;
  /** JUNO's end of a connection to a service, by the name the box asks for (relay.mjs). */
  readonly services?: Readonly<Record<string, () => Duplex>>;
  /** The hosts a program of the box may always reach, over TLS alone: a name, or `*.` and a name for all below it. */
  readonly hosts?: readonly string[];
  /** Whether a name that stands for an address of this machine or its own network is refused: whoever named the host owns the name. */
  readonly publicOnly?: boolean;
  /** Every public host over TLS, and no address of this machine or its own network: the page reader's way out (D-798). */
  readonly anyPublic?: boolean;
  /** Tests stand in; else `OWN_NETWORKS`. */
  readonly own?: BlockList;
};

/** The addresses no public host has: this machine's own, and those of the networks it is in. */
export const OWN_NETWORKS = new BlockList();
for (const [net, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]] as const) OWN_NETWORKS.addSubnet(net, prefix, "ipv4");
for (const [net, prefix] of [["::", 96], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2002::", 16], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8]] as const) OWN_NETWORKS.addSubnet(net, prefix, "ipv6");

const TLS = "443";

const refuse = (response: ServerResponse, status: number, reason: string): void => {
  response.writeHead(status, { "content-type": "text/plain; charset=utf-8" });
  response.end(`${reason}\n`);
};

export class Door {
  readonly #server: Server;
  readonly #options: DoorOptions;
  readonly #sockets = new Set<Duplex>();
  /** The hosts opened for a while, each as often as it was opened. */
  readonly #opened = new Map<string, number>();
  /** Each connection of the box that leads to a host, or is on its way there. */
  readonly #carried = new Map<Duplex, string>();
  #closed = false;

  constructor(options: DoorOptions) {
    this.#options = options;
    this.#server = createServer((request, response) => {
      // A whole address is a proxy's plain request: only TLS is carried, so nobody on the way reads or changes it.
      if (options.answer === undefined || request.url?.startsWith("/") !== true) return refuse(response, 403, "JUNO opens no such address to an AI's program");
      options.answer(request, response);
    });
    this.#server.on("connect", (request, socket: Duplex, head: Buffer) => this.#carry(request.url ?? "", socket, head));
    this.#server.on("clientError", (_error, socket) => socket.destroy());
  }

  /** The box's connection to this address (`Confines.address`). */
  readonly open = (): Duplex => {
    const [box, juno] = duplexPair();
    if (this.#closed) return juno.destroy(), box.destroy();
    this.#keep(juno);
    // Cut off with a word unsaid: the box hears it at once, as over any network. What was said to its end is read first.
    juno.on("close", () => {
      if (!juno.writableFinished) box.destroy();
    });
    this.#server.emit("connection", juno);
    return box;
  };

  /**
   * Opens `host` until the answer is called: for as long as one call the kernel allowed runs. Then what leads there is cut
   * off too: a program the call left running keeps no line of it (D-769 item 5).
   */
  allow(host: string): () => void {
    const name = host.toLowerCase();
    this.#opened.set(name, (this.#opened.get(name) ?? 0) + 1);
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      const left = (this.#opened.get(name) ?? 1) - 1;
      if (left > 0) return void this.#opened.set(name, left);
      this.#opened.delete(name);
      if (!this.#reaches(name)) for (const [socket, to] of this.#carried) if (to === name) socket.destroy();
    };
  }

  /** Nothing of the box reaches anything from now on. */
  close(): void {
    this.#closed = true;
    for (const socket of this.#sockets) socket.destroy();
  }

  /** THE judgement of which host the box reaches (D-413). */
  #reaches(host: string): boolean {
    const name = host.toLowerCase();
    return this.#options.anyPublic === true || this.#opened.has(name) || (this.#options.hosts ?? []).some((each) => (each.startsWith("*.") ? name.endsWith(each.slice(1)) : name === each));
  }

  #keep(socket: Duplex): void {
    this.#sockets.add(socket);
    socket.on("error", () => undefined);
    socket.on("close", () => this.#sockets.delete(socket));
  }

  #carry(target: string, socket: Duplex, head: Buffer): void {
    const [, host = "", port = ""] = /^([^:/@\s]+):(\d{1,5})$/.exec(target) ?? [];
    const service = Object.hasOwn(this.#options.services ?? {}, host) ? this.#options.services?.[host] : undefined;
    if (service === undefined && (port !== TLS || !this.#reaches(host))) {
      socket.end("HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain; charset=utf-8\r\nconnection: close\r\n\r\nJUNO opens no such address to an AI's program\n");
      return;
    }
    const other = service?.() ?? connect({ host, port: Number(port), ...(this.#options.publicOnly === true || this.#options.anyPublic === true ? { blockList: this.#options.own ?? OWN_NETWORKS } : {}) });
    this.#keep(other);
    if (service === undefined) this.#carried.set(socket, host.toLowerCase());
    let joined = false;
    let why = "";
    other.once("error", (error: NodeJS.ErrnoException) => (why = error.code ?? error.message));
    const join = (): void => {
      joined = true;
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) other.write(head);
      socket.pipe(other).pipe(socket);
    };
    if (service === undefined) other.once("connect", join);
    else join();
    other.on("close", () => {
      if (joined) socket.destroy();
      else socket.end(`HTTP/1.1 502 Bad Gateway\r\ncontent-type: text/plain; charset=utf-8\r\nconnection: close\r\n\r\nJUNO could not reach it (${why})\n`);
    });
    socket.on("close", () => {
      this.#carried.delete(socket);
      other.destroy();
    });
  }
}
