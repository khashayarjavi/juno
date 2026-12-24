// The page's port (`BridgePort`, packages/app/src/bridge.ts), made before any script of the page runs, in every frame.
(() => {
  "use strict";
  const window = globalThis;
  for (const peer of ["RTCPeerConnection", "webkitRTCPeerConnection"]) Reflect.deleteProperty(window, peer);
  window.open = () => null;
  // The page's policy lets no text become markup (Trusted Types). WebKit knows that since Safari 26; on a system with an
  // older one the same ways are shut here.
  if (window.trustedTypes === undefined) {
    const { Document, DOMParser, Element, HTMLIFrameElement, NamedNodeMap, Range, ShadowRoot } = window;
    const shut = () => {
      throw new TypeError("no text becomes markup here");
    };
    for (const kind of [Element, ShadowRoot]) for (const name of ["innerHTML", "outerHTML"]) if (name in kind.prototype) Object.defineProperty(kind.prototype, name, { set: shut });
    Object.defineProperty(HTMLIFrameElement.prototype, "srcdoc", { set: shut });
    // The same by the attribute's name, however it is written.
    for (const name of ["setAttribute", "setAttributeNS", "toggleAttribute"]) {
      const set = Element.prototype[name];
      const at = name === "setAttributeNS" ? 1 : 0;
      Object.defineProperty(Element.prototype, name, {
        value(...given) {
          given[at] = String(given[at]);
          return /^(.*:)?srcdoc$/i.test(given[at]) ? shut() : Reflect.apply(set, this, given);
        },
      });
    }
    for (const [kind, names] of [[Element, ["insertAdjacentHTML", "setHTMLUnsafe", "setAttributeNode", "setAttributeNodeNS"]], [NamedNodeMap, ["setNamedItem", "setNamedItemNS"]], [ShadowRoot, ["setHTMLUnsafe"]], [Document, ["write", "writeln", "execCommand"]], [Range, ["createContextualFragment"]], [DOMParser, ["parseFromString"]]])
      for (const name of names) Object.defineProperty(kind.prototype, name, { value: shut });
    Object.defineProperty(Document, "parseHTMLUnsafe", { value: shut });
  }
  if (window.top !== window) return;
  const { ipc } = window;
  const early = [];
  let listener = null;
  // Named by the window alone, and nothing a page could gain by: it only tells the page what it calls it with.
  Object.defineProperty(window, "junoTell", { value: (text) => (listener === null ? void early.push(text) : listener(text)) });
  window.juno = Object.freeze({
    send: (text) => ipc.postMessage(`t${text}`),
    listen: (hear) => {
      listener = hear;
      for (const text of early.splice(0)) hear(text);
    },
  });
  ipc.postMessage("r");
})();
