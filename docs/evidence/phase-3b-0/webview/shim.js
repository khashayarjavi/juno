(() => { const listeners = []; window.__line = (line) => listeners.forEach((listener) => listener(line));
  const post = window.chrome?.webview ? (text) => window.chrome.webview.postMessage(text) : (text) => window.webkit.messageHandlers.shell.postMessage(text);
  window.chrome?.webview?.addEventListener("message", (event) => window.__line(event.data));
  window.shell = { send: post, onMessage: (listener) => listeners.push(listener) }; })();
