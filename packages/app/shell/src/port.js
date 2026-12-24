// The page's port (`BridgePort`, packages/app/src/bridge.ts), made before any script of the page runs, in every frame.
(() => {
  "use strict";
  const window = globalThis;
  for (const peer of ["RTCPeerConnection", "webkitRTCPeerConnection"]) Reflect.deleteProperty(window, peer);
  window.open = () => null;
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
