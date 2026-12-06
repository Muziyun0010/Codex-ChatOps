import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { openPanel, tick, userMessage } from "./panel-fixture.mjs";

test("a scroll repaints the active voice outline in the same event at the new bubble position", async t => {
  let pathY, y = 90, strokes = 0;
  const panel = await openPanel("A", {
    initialHistory: { A: [{ ...userMessage("v", "reply"), sender: "assistant", speech_part: 0 }] },
    playAudio() {},
    runScript(script, env, options) {
      const get = env.document.getElementById;
      get("thread").rect = { left: 0, top: 0, right: 320, bottom: 240, width: 320, height: 240 };
      get("voice-wave-canvas").getContext = () => ({
        setTransform() {}, clearRect() {}, beginPath() {}, moveTo(x, py) { pathY = py; },
        closePath() {}, bezierCurveTo() {}, stroke() { strokes++; },
      });
      env.getComputedStyle = () => ({ getPropertyValue: () => "" });
      return runInNewContext(script, env, options);
    },
  });
  t.after(panel.teardown);
  panel.messageBubble("v").querySelector("p").getBoundingClientRect = () =>
    ({ left: 30, top: y, right: 160, bottom: y + 44, width: 130, height: 44 });
  panel.runFrame();
  const before = pathY, painted = strokes;
  y -= 23.5;
  panel.get("thread").dispatch("scroll");
  assert.ok(strokes > painted);
  assert.equal(pathY, before - 23.5);
});

test("turn navigation and a saved favorite locate messages beyond the mounted tail", async t => {
  const rows = Array.from({ length: 120 }, (_, i) => ({
    ...userMessage("m" + i, "row " + i), sender: i % 2 ? "assistant" : "user",
  }));
  const cursors = [], jumps = [];
  const favorite = { ...rows[3], id: "saved", message_id: "m3", conversation_id: "A", note: "" };
  const panel = await openPanel("A", {
    runScript(script, env, options) {
      const { document, window } = env;
      document.getElementById("thread").clientHeight = 360;
      const create = document.createElement;
      document.createElement = tag => {
        const node = create(tag);
        node.scrollIntoView = opts => jumps.push([node.dataset.id, opts.block]);
        return node;
      };
      const post = window.parent.postMessage;
      window.parent.postMessage = msg => {
        if (msg.params?.name !== "chat_list_favorites") return post(msg);
        queueMicrotask(() => window.dispatch("message", { source: window.parent, data: {
          jsonrpc: "2.0", id: msg.id, result: { content: [], structuredContent: { favorites: [favorite] } },
        } }));
      };
      return runInNewContext(script, env, options);
    },
    onLoad(args) {
      const end = args.before_id ? rows.findIndex(row => row.id === args.before_id) : rows.length;
      assert.ok(end >= 0);
      cursors.push(args.before_id);
      const start = Math.max(0, end - args.limit);
      return { conversation_id: "A", messages: rows.slice(start, end), has_older: start > 0 };
    },
  });
  t.after(panel.teardown);
  assert.equal(panel.rowIds()[0], "m100");
  panel.get("turn-prev").click();
  await tick();
  assert.equal(cursors.at(-1), "m100");
  assert.deepEqual(jumps.at(-1), ["m98", "start"]);
  assert.equal(panel.messageRow("m3"), undefined);
  panel.get("favorites-btn").click();
  await tick();
  const locate = panel.get("favorites-list").querySelectorAll("button").find(btn => btn.textContent === "定位");
  assert.ok(locate);
  locate.click();
  await tick();
  assert.equal(cursors.at(-1), "m20");
  assert.deepEqual(jumps.at(-1), ["m3", "center"]);
  assert.equal(panel.messageRow("m3").dataset.messageHighlight, "true");
  assert.deepEqual(panel.rowIds(), rows.map(row => row.id));
});

test("active voice stops painting and reading geometry outside the buffer and resumes on reentry", async t => {
  const observers = new Map();
  let strokes = 0, reads = 0, playing = false;
  const bounds = { top: 0, left: 0, width: 320, height: 240, bottom: 240, right: 320 };
  const reply = { ...userMessage("voice1", "voice"), sender: "assistant", speech_part: 0 };
  const panel = await openPanel("A", {
    initialHistory: { A: [reply] }, playAudio: () => { playing = true; },
    runScript(script, env, options) {
      const get = env.document.getElementById;
      get("thread").rect = bounds;
      get("voice-wave-canvas").getContext = () => ({
        setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, closePath() {},
        bezierCurveTo() {}, stroke() { strokes++; },
      });
      env.getComputedStyle = () => ({ getPropertyValue: () => "" });
      env.IntersectionObserver = class {
        constructor(callback) { this.notify = callback; }
        observe(node) { observers.set(node, this); }
        unobserve(node) { observers.delete(node); }
        disconnect() {}
      };
      return runInNewContext(script, env, options);
    },
  });
  t.after(panel.teardown);
  const bubble = panel.messageBubble("voice1").querySelector("p");
  bubble.getBoundingClientRect = () => { reads++; return { ...bounds, top: 30, bottom: 65, height: 35 }; };
  const observer = observers.get(bubble);
  assert.ok(playing);
  panel.runFrame(100);
  assert.ok(strokes > 0);
  observer.notify([{ target: bubble, isIntersecting: false }]);
  panel.runFrame(116);
  const parked = [strokes, reads];
  for (let i = 0; i < 8; i++) {
    panel.get("thread").dispatch("scroll");
    panel.runFrame(132 + 16 * i);
  }
  assert.deepEqual([strokes, reads], parked);
  assert.equal(panel.get("voice-wave-canvas").hidden, true);
  assert.equal(panel.messageRow("voice1").dataset.voiceState, "speaking");
  observer.notify([{ target: bubble, isIntersecting: true }]);
  panel.runFrame(300);
  assert.ok(strokes > parked[0]);
  assert.equal(panel.get("voice-wave-canvas").hidden, false);
});

test("the tail mounts first and scrolling prepends one disk page, including equal timestamps", async () => {
  const rows = Array.from({ length: 200 }, (_, i) => userMessage("m" + i, "message " + i));
  const requests = [];
  const panel = await openPanel("A", {
    runScript(script, env, options) {
      const thread = env.document.getElementById("thread");
      thread.clientHeight = 360;
      thread.scrollTop = 0;
      return runInNewContext(script, env, options);
    },
    onLoad(args) {
      requests.push(args);
      const end = args.before_id ? rows.findIndex(row => row.id === args.before_id) : rows.length;
      const page = rows.slice(Math.max(0, end - args.limit), end);
      return { conversation_id: "A", messages: page, has_older: end > page.length, diff_cursor: 4 };
    },
  });
  assert.deepEqual(panel.rowIds(), rows.slice(-20).map(row => row.id));
  const anchor = panel.messageRow("m180");
  const thread = panel.get("thread");
  anchor.getBoundingClientRect = () => ({ top: panel.rowIds().indexOf("m180") * 36 - thread.scrollTop });
  const anchorTop = anchor.getBoundingClientRect().top;
  thread.dispatch("scroll");
  await tick();
  assert.deepEqual(panel.rowIds(), rows.slice(-40).map(row => row.id));
  assert.equal(panel.messageRow("m180"), anchor);
  assert.equal(thread.scrollTop, 720);
  assert.equal(anchor.getBoundingClientRect().top, anchorTop);
  assert.equal(requests.at(-1).before_id, "m180");
  assert.equal(requests.at(-1).diff_after, undefined);
  panel.teardown();
});

test("locating a far-back favorite mounts neighboring rows and blocks historyWindow bottom-snap", async t => {
  const rows = Array.from({ length: 120 }, (_, i) => ({
    ...userMessage("m" + i, "row " + i), sender: i % 2 ? "assistant" : "user",
  }));
  const favorite = { ...rows[12], id: "saved-jump", message_id: "m12", conversation_id: "A", note: "" };
  let observer, thread;
  const panel = await openPanel("A", {
    runScript(script, env, options) {
      const { document, window } = env;
      thread = document.getElementById("thread");
      thread.clientHeight = 360;
      thread.scrollHeight = 4000;
      thread.scrollTop = 4000 - 360;
      env.IntersectionObserver = class {
        constructor(callback) { observer = this; this.notify = callback; }
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      const create = document.createElement;
      document.createElement = tag => {
        const node = create(tag);
        node.scrollIntoView = () => { thread.scrollTop = 320; };
        return node;
      };
      const post = window.parent.postMessage;
      window.parent.postMessage = msg => {
        if (msg.params?.name !== "chat_list_favorites") return post(msg);
        queueMicrotask(() => window.dispatch("message", { source: window.parent, data: {
          jsonrpc: "2.0", id: msg.id, result: { content: [], structuredContent: { favorites: [favorite] } },
        } }));
      };
      return runInNewContext(script, env, options);
    },
    onLoad(args) {
      const end = args.before_id ? rows.findIndex(row => row.id === args.before_id) : rows.length;
      const start = Math.max(0, end - args.limit);
      return { conversation_id: "A", messages: rows.slice(start, end), has_older: start > 0 };
    },
  });
  t.after(panel.teardown);
  panel.get("favorites-btn").click();
  await tick();
  const locate = panel.get("favorites-list").querySelectorAll("button").find(btn => btn.textContent === "定位");
  assert.ok(locate);
  locate.click();
  await tick();
  const targetRow = panel.messageRow("m12");
  assert.ok(targetRow);
  assert.equal(targetRow.dataset.messageHighlight, "true");
  assert.equal(targetRow.dataset.parked, undefined);
  assert.equal(panel.messageRow("m10").dataset.parked, undefined);
  assert.equal(panel.messageRow("m14").dataset.parked, undefined);
  observer.notify([
    { target: targetRow, isIntersecting: true },
    { target: panel.messageRow("m119"), isIntersecting: false },
  ]);
  assert.equal(thread.scrollTop, 320);
});
