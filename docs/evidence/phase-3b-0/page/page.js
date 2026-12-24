// The one page every shell shows. `window.shell` is what each shell gives it: send(text) and onMessage(listener).
const shell = window.shell ?? tauri();
function tauri() {
  const { invoke } = window.__TAURI__.core, { listen } = window.__TAURI__.event;
  let ready;
  return { send: (text) => (ready ?? Promise.resolve()).then(() => invoke("send", { text })), onMessage: (listener) => { ready = listen("line", (event) => listener(event.payload)); } };
}
const boxes = [...Array(5)].map(() => document.getElementById("streams").appendChild(document.createElement("div")));
const got = [0, 0, 0, 0, 0], waiting = ["", "", "", "", ""];
let inOrder = true, worst = 0, last = null, first = 0;
const say = (message) => shell.send(JSON.stringify(message));
const frame = (now) => { if (last !== null) worst = Math.max(worst, now - last); last = now; requestAnimationFrame(frame); };
shell.onMessage((text) => {
  const message = JSON.parse(text);
  if (message.go) { first = performance.now(); requestAnimationFrame(frame); return; }
  if (message.n !== got[message.s]) inOrder = false;
  got[message.s] += 1;
  // Words are drawn once a frame, not once a word: asking for the scroll position after each word makes the page lay itself
  // out each time, and WebKit then falls 10 s behind (measured in the first run).
  if (waiting[message.s] === "") requestAnimationFrame(() => { boxes[message.s].append(waiting[message.s]); waiting[message.s] = ""; boxes[message.s].scrollTop = 1e9; });
  waiting[message.s] += message.text;
  if (got.every((count) => count === message.of)) requestAnimationFrame(() => say({ done: true, got, inOrder, ms: Math.round(performance.now() - first), worstFrameMs: Math.round(worst), ...farsi(), noNetwork: null, agent: navigator.userAgent }));
});
/** Code inside a Farsi sentence reads left to right and stays whole; Farsi letters join (joined is narrower than apart). */
function farsi() {
  const [path] = document.querySelectorAll("#mixed code");
  const at = (offset) => { const range = document.createRange(); range.setStart(path.firstChild, offset); range.setEnd(path.firstChild, offset + 1); return range.getBoundingClientRect().left; };
  const width = (text) => { const span = document.body.appendChild(document.createElement("span")); span.textContent = text; const { width: w } = span.getBoundingClientRect(); span.remove(); return w; };
  return { codeLeftToRight: at(0) < at(path.firstChild.length - 1), sentenceRightToLeft: path.getBoundingClientRect().left > document.querySelectorAll("#mixed code")[1].getBoundingClientRect().left, lettersJoin: width("سسسس") < width("س\u200cس\u200cس\u200cس") };
}
requestAnimationFrame(() => requestAnimationFrame(() => say({ painted: true, at: Date.now() })));
