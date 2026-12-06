import assert from "node:assert/strict";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { openPanel, tick, userMessage } from "./panel-fixture.mjs";

async function openInteractionPanel({
  audio = false, timedReplies = false, speechGate, trajectories, rewindSteps,
  initialHistory, speechParts, speechPlayback, failSpeechFinish, beforeResponse, onLoad,
  decodeAudio = async () => ({ duration: 1 }), voiceCanvas = false,
} = {}) {
  let now = 1000;
  let document;
  let audioSource;
  const speech = Promise.withResolvers();
  const speechRequests = [];
  const holds = new Map();
  function runPanel(script, sandbox, options) {
    const { window } = sandbox;
    document = sandbox.document;
    if (voiceCanvas) {
      document.getElementById("voice-wave-canvas").getContext = () => ({
        setTransform() {}, clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, bezierCurveTo() {}, closePath() {}, stroke() {},
      });
      sandbox.getComputedStyle = () => ({ getPropertyValue: () => "" });
    }
    if (audio) {
      const send = window.parent.postMessage;
      window.parent.postMessage = message => {
        const { name, arguments: args } = message.params ?? {};
        if (name === "chat_get_speech") {
          speechRequests.push(message);
          const gate = speechGate?.(args) ?? speech.promise;
          gate.then(() => send(message));
        } else if (name === "chat_speech_playback" && args.action === "finish" && failSpeechFinish?.()) {
          queueMicrotask(() => window.dispatch("message", { source: window.parent, data: {
            jsonrpc: "2.0", id: message.id, result: { isError: true, content: [{ type: "text", text: "Temporary write failure" }] },
          } }));
        } else send(message);
      };
      sandbox.AudioContext = class {
        state = "running";
        destination = {};
        async resume() {}
        async close() { this.state = "closed"; }
        decodeAudioData() { return decodeAudio(); }
        createBufferSource() {
          audioSource = {
            connect() {},
            disconnect() { this.disconnected = true; },
            start() { this.started = true; },
            stop() { this.onended(); },
          };
          return audioSource;
        }
      };
    }
    return runInNewContext(script, {
      ...sandbox,
      performance: { now: () => now },
      setTimeout(callback, delay, ...args) {
        if (!timedReplies || ![150, 420, 450, 900, 1500, 1800].includes(delay)) {
          return sandbox.setTimeout(callback, delay, ...args);
        }
        const timer = {};
        holds.set(timer, { end: now + delay, callback });
        return timer;
      },
      clearTimeout(id) { if (!holds.delete(id)) sandbox.clearTimeout(id); },
    }, options);
  }

  const second = { ...userMessage("second", "第二条"), sender: "assistant" };
  const panel = await openPanel("A", {
    runScript: runPanel, beforeResponse, onLoad,
    initialHistory: initialHistory ?? (audio ? undefined : { A: [userMessage("first", "第一条"), second] }),
    playAudio: audio ? () => {} : undefined, trajectories, rewindSteps, speechParts, speechPlayback,
  });
  function advance(ms) {
    const end = now + ms;
    while (now < end) {
      now = Math.min(now + 16, end);
      for (const [id, hold] of holds) {
        if (hold.end <= now) {
          holds.delete(id);
          hold.callback();
        }
      }
      panel.runFrame(now);
    }
  }
  return { panel, document, speech, speechRequests, tick, advance,
    get audioSource() { return audioSource; } };
}

async function pushReplies(panel, replies, trajectory) {
  panel.history.get("A").push(...replies);
  await panel.notify("tool-result", { content: [], structuredContent: {
    conversation_id: "A", new_messages: replies, host_trajectory_id: trajectory,
  } });
}

function voiceReply(id, fields) {
  return { id, text: "语音测试", sender: "assistant", batch_id: id,
    ts: new Date(Date.now() + 10).toISOString(), speech_part: 0, ...fields };
}

test("switching chats during voice warmup keeps the same model load", async () => {
  const gate = Promise.withResolvers();
  const { panel } = await openInteractionPanel({ audio: true, initialHistory: { A: [], B: [userMessage("b", "B")] },
    beforeResponse: request => request.params?.name === "chat_prepare_voice" ? gate.promise : undefined });
  try {
    const warm = panel.sent.find(request => request.params?.name === "chat_prepare_voice");
    assert.ok(warm);
    await panel.select("B");
    assert.ok(!panel.sent.some(request => request.method === "notifications/cancelled"
      && request.params.requestId === warm.id));
    assert.equal(panel.sent.filter(request => request.params?.name === "chat_prepare_voice").length, 1);
  } finally {
    gate.resolve();
  }
});

test("a pushed reply saved before the view opened reaches speech only once", async () => {
  const env = await openInteractionPanel({ audio: true, timedReplies: true });
  const { panel, speech, tick, advance } = env;
  const reply = voiceReply("first-live", {
    text: "刚收到", batch_id: "first-batch", ts: new Date(Date.now() - 1000).toISOString(),
  });
  const result = { content: [], structuredContent: { conversation_id: "A", new_messages: [reply] } };
  panel.history.get("A").push(reply);
  await panel.notify("tool-result", result);
  assert.equal(panel.messageRow(reply.id).dataset.voiceState, "synthesizing");

  advance(1500);
  await tick();
  await panel.notify("tool-result", result);
  speech.resolve();
  await tick();
  assert.equal(panel.messageRow(reply.id).dataset.voiceState, "speaking");
  assert.ok(env.audioSource.started);
  env.audioSource.onended();
  await tick();
  advance(1500);
  await tick();
  assert.deepEqual(panel.rowIds(), [reply.id]);
  assert.deepEqual(panel.sent.filter(message => message.params?.name === "chat_get_speech")
    .map(({ params: { arguments: { conversation_id, message_id, part } } }) => [conversation_id, message_id, part]),
  [["A", reply.id, 0]]);
  assert.equal(panel.messageRow(reply.id).dataset.voiceState, undefined);
});

test("the panel waits for playback ownership and only retries the completion write", async () => {
  let finishAttempts = 0, fetches = 0;
  const retry = Promise.withResolvers();
  const speechPlayback = new Map([["A", { message_id: "other-panel-reply" }]]);
  const env = await openInteractionPanel({ audio: true, timedReplies: true, speechPlayback,
    speechGate: () => ++fetches === 2 ? retry.promise : undefined,
    failSpeechFinish: () => ++finishAttempts === 1 });
  const { panel, speech, advance } = env;
  await pushReplies(panel, [voiceReply("retry-save")]);
  speech.resolve();
  await tick();
  assert.equal(env.audioSource, undefined);
  advance(1500);
  await tick();
  assert.equal(panel.messageRow("retry-save").dataset.voiceState, undefined);
  speechPlayback.delete("A");
  retry.resolve();
  await tick();
  const source = env.audioSource;
  assert.ok(source.started);
  source.onended();
  await tick();
  assert.equal(finishAttempts, 1);
  assert.equal(panel.history.get("A")[0].speech_part, 0);

  advance(1500);
  await tick();
  assert.equal(finishAttempts, 2);
  assert.equal(panel.history.get("A")[0].speech_part, null);
  assert.equal(env.audioSource, source);
  assert.equal(env.speechRequests.length, 2);
  assert.equal(speechPlayback.size, 0);
});

test("polling and a repeated result respect every delay even when the animation was already claimed", async () => {
  const { panel, advance, tick } = await openInteractionPanel({ timedReplies: true });
  const replies = [150, 420, 450, 900].map((delay_ms, index) => ({
    id: "live-" + index, sender: "assistant", text: "收到 " + index, batch_id: "live",
    ts: new Date(Date.now() + index + 10).toISOString(), delay_ms,
  }));
  panel.history.get("A").push(...replies);
  const result = { content: [], structuredContent: { conversation_id: "A", new_messages: replies } };
  const visible = () => panel.rowIds().filter(id => id.startsWith("live-"));

  // Let the first poll see the batch before the host notification arrives.
  advance(1500);
  await tick();
  assert.deepEqual(visible(), []);
  await panel.notify("tool-result", result);
  for (const [index, reply] of replies.slice(0, 3).entries()) {
    advance(reply.delay_ms - 1);
    await tick();
    assert.deepEqual(visible(), replies.slice(0, index).map(message => message.id));
    advance(1);
    await tick();
    assert.deepEqual(visible(), replies.slice(0, index + 1).map(message => message.id));
  }

  const loads = () => panel.sent.filter(message => message.params?.name === "chat_load_state").length;
  const beforePoll = loads();
  advance(480);
  await tick();
  assert.equal(loads(), beforePoll + 1);
  assert.deepEqual(visible(), replies.slice(0, 3).map(message => message.id));
  advance(420);
  await tick();
  assert.deepEqual(visible(), replies.map(message => message.id));
  assert.equal(panel.sent.filter(message => message.params?.name === "chat_claim_playback").length, 1);
});

test("only a committed rewind of the current chat clears typing on refresh", async () => {
  const trajectories = { A: "before", B: "other" };
  const { panel, advance, tick } = await openInteractionPanel({ timedReplies: true, trajectories });
  const assertTypingAfterRefresh = async expected => {
    advance(1500);
    await tick();
    assert.equal(!panel.get("typing-indicator").hidden, expected);
  };
  panel.typeAndEnter("等这一轮");
  await tick();
  trajectories.B = "other-rewound";
  await assertTypingAfterRefresh(true);
  delete trajectories.A;
  await assertTypingAfterRefresh(true);
  trajectories.A = "after";
  await assertTypingAfterRefresh(false);
});

test("conditional polls keep the visible host working until its background task ends", async t => {
  let running = false;
  const { panel, document, advance, tick } = await openInteractionPanel({
    timedReplies: true,
    onLoad: ({ conversation_id, state_after, include_threads }) => ({
      conversation_id,
      messages: [],
      messages_unchanged: state_after === "same-history",
      state_revision: "same-history",
      diff_cursor: 0,
      working: conversation_id === "A" && running,
      ...(include_threads && { threads: ["A", "B"].map(id => ({ id, preview: id, count: 0 })) }),
    }),
  });
  t.after(panel.teardown);

  const assertWorking = expected => {
    assert.equal(document.body.dataset.working, String(expected));
    assert.equal(panel.get("typing-indicator").hidden, !expected);
  };
  const poll = async () => {
    advance(1500);
    await tick();
    assert.equal(panel.sent.findLast(message => message.params?.name === "chat_load_state")
      .params.arguments.state_after, "same-history");
  };

  assertWorking(false);
  running = true;
  for (let i = 0; i < 3; i++) {
    await poll();
    assertWorking(true);
  }
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "A", new_messages: [] } });
  assertWorking(true);
  await panel.select("B");
  assertWorking(false);
  await panel.returnToHost();
  assertWorking(true);
  running = false;
  await poll();
  assertWorking(false);
  assert.deepEqual(panel.deliveries(), []);
});

test("a main-window send appears without a model reply and a native rewind restores the original draft once", async () => {
  const trajectories = { A: "original" }, rewindSteps = {};
  const { panel, advance, tick } = await openInteractionPanel({ timedReplies: true, trajectories, rewindSteps });
  const history = panel.history.get("A");
  history.push({ id: "native-one", text: "主窗口原文", sender: "user", ts: new Date().toISOString(), host_step: 29 });
  advance(1500);
  await tick();
  assert.ok(panel.messageRow("native-one"));
  panel.input.value = "草稿";
  panel.input.dispatch("input");
  history.pop();
  trajectories.A = "rewound";
  rewindSteps.A = 28;
  advance(1500);
  await tick();
  assert.ok(!panel.messageRow("native-one"));
  assert.equal(panel.input.value, "主窗口原文\n草稿");
  advance(1500);
  await tick();
  assert.equal(panel.input.value, "主窗口原文\n草稿");
  assert.deepEqual(panel.deliveries(), []);
});

test("rewinding during delayed bubbles finishes the old batch and plays the new reply once", async () => {
  const trajectories = { A: "before" };
  const { panel, advance, tick } = await openInteractionPanel({ timedReplies: true, trajectories });
  const push = id => pushReplies(panel, [{ id, batch_id: id, sender: "assistant", text: id,
    delay_ms: 1800, ts: new Date().toISOString() }], trajectories.A);
  await push("old");
  assert.equal(panel.get("typing-indicator").hidden, false);
  assert.ok(!panel.messageRow("old"));
  trajectories.A = "after";
  await push("new");
  assert.ok(panel.messageRow("old"));
  assert.ok(!panel.messageRow("new"));
  advance(1800);
  await tick();
  assert.deepEqual(panel.rowIds().slice(-2), ["old", "new"]);
  assert.equal(panel.get("typing-indicator").hidden, true);
});

test("switching conversations cancels a long live delay and loads both histories immediately", async () => {
  const { panel, advance, tick } = await openInteractionPanel({ timedReplies: true });
  const ts = new Date(Date.now() + 10).toISOString();
  const reply = { id: "slow-live", sender: "assistant", text: "稍等一下", batch_id: "slow", ts, delay_ms: 1800 };
  panel.history.get("A").push(reply);
  panel.history.get("B").push({ ...reply, id: "past-B", batch_id: "past" });
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "A", new_messages: [reply] } });
  advance(1500);
  await tick();
  assert.ok(!panel.messageRow(reply.id));

  await panel.select("B");
  assert.deepEqual(panel.rowIds(), ["past-B"]);
  await panel.returnToHost();
  assert.deepEqual(panel.rowIds(), ["first", "second", reply.id]);
  advance(1800);
  await tick();
  assert.deepEqual(panel.rowIds(), ["first", "second", reply.id]);
  assert.equal(panel.sent.filter(message => message.params?.name === "chat_claim_playback").length, 1);
});

test("hiding the page skips the interrupted reply and only catches up on replies that never started", async () => {
  const env = await openInteractionPanel({ audio: true, speechParts: { reply: 2 } });
  const { panel, document, speech, tick } = env;
  const oldTs = offset => new Date(Date.now() - 60_000 + offset).toISOString();
  await pushReplies(panel, [voiceReply("reply", { ts: oldTs(0) })]);
  speech.resolve();
  await tick();
  assert.ok(env.audioSource.started);
  env.audioSource.onended();
  await tick();
  const interrupted = env.audioSource;
  assert.ok(interrupted.started);
  assert.equal(panel.history.get("A")[0].speech_part, 1);

  document.hidden = true;
  document.dispatch("visibilitychange");
  await tick();
  assert.equal(interrupted.disconnected, true);
  assert.equal(panel.messageRow("reply").dataset.voiceState, undefined);
  assert.equal(panel.history.get("A")[0].speech_part, null);
  await pushReplies(panel, [voiceReply("missed", { ts: oldTs(1000) })]);
  assert.equal(panel.messageRow("missed"), undefined);

  document.hidden = false;
  document.dispatch("visibilitychange");
  await tick();
  assert.notEqual(env.audioSource, interrupted);
  assert.equal(panel.messageRow("reply").dataset.voiceState, undefined);
  assert.equal(panel.messageRow("missed").dataset.voiceState, "speaking");
  env.audioSource.onended();
  await tick();
  assert.deepEqual(env.speechRequests.map(({ params: { arguments: args } }) => [args.message_id, args.part]),
    [["reply", 0], ["reply", 1], ["missed", 0]]);
  assert.ok(panel.history.get("A").every(reply => reply.speech_part === null));
});

test("a new batch waits for earlier bubbles, and switching conversations skips its active reply", async () => {
  const ids = ["old-playing", "old-prefetch", "new-playing", "new-prefetch"];
  const gates = new Map(ids.map(id => [id, Promise.withResolvers()]));
  const env = await openInteractionPanel({ audio: true, timedReplies: true,
    speechGate: ({ message_id }) => gates.get(message_id).promise });
  const { panel, speechRequests, tick } = env;
  const replies = ids.map((id, index) => voiceReply(id, {
    batch_id: index < 2 ? "old" : "new", ts: new Date(Date.now() + 10 + index).toISOString(),
    delay_ms: index % 2 ? 150 : 0 }));
  const cancelled = id => {
    const request = speechRequests.find(message => message.params.arguments.message_id === id);
    assert.ok(request);
    assert.ok(panel.sent.some(message => message.method === "notifications/cancelled" &&
      message.params.requestId === request.id));
  };
  await pushReplies(panel, replies.slice(0, 2));
  gates.get(ids[0]).resolve();
  await tick();
  const oldAudio = env.audioSource;
  assert.ok(oldAudio.started);
  await pushReplies(panel, replies.slice(2));
  assert.equal(panel.messageRow(ids[0]).dataset.voiceState, "speaking");
  assert.equal(oldAudio.disconnected, undefined);
  assert.deepEqual(speechRequests.map(request => request.params.arguments.message_id), ids.slice(0, 2));
  gates.get(ids[1]).resolve();
  env.advance(150);
  await tick();
  assert.equal(env.audioSource, oldAudio);
  oldAudio.onended();
  await tick();
  assert.equal(panel.messageRow(ids[1]).dataset.voiceState, "speaking");
  env.audioSource.onended();
  await tick();
  assert.equal(panel.messageRow(ids[2]).dataset.voiceState, "synthesizing");
  gates.get(ids[2]).resolve();
  await tick();
  const newAudio = env.audioSource;
  assert.notEqual(newAudio, oldAudio);
  assert.ok(newAudio.started);
  await panel.select("B");
  cancelled(ids[3]);
  assert.ok(newAudio.disconnected);
  gates.get(ids[3]).resolve();
  await tick();
  await panel.returnToHost();
  assert.notEqual(env.audioSource, newAudio);
  assert.deepEqual(panel.rowIds(), ids);
  assert.equal(panel.messageRow(ids[2]).dataset.voiceState, undefined);
  assert.equal(panel.messageRow(ids[3]).dataset.voiceState, "speaking");
  env.audioSource.onended();
  await tick();
  assert.ok(panel.history.get("A").every(reply => reply.speech_part === null));
  assert.deepEqual(speechRequests.map(request => request.params.arguments.message_id), [...ids, ids[3]]);
});

test("turning off voice skips the interrupted reply and re-enabling only catches up after the user's last message", async () => {
  const history = [voiceReply("legacy", { ts: "2025-01-01T00:00:00Z", speech_part: undefined }),
    voiceReply("answered", { ts: "2025-01-01T00:00:01Z" }),
    { id: "user-reply", sender: "user", text: "已回复", ts: "2025-01-01T00:00:02Z" },
    voiceReply("done", { ts: "2025-01-01T00:00:03Z", speech_part: null }),
    voiceReply("backlog", { ts: "2025-01-01T00:00:04Z" })];
  const env = await openInteractionPanel({ audio: true, initialHistory: { A: history }, speechParts: { backlog: 2 } });
  const { panel, speech, speechRequests, tick } = env;
  const requested = () => speechRequests.map(({ params: { arguments: { message_id, part } } }) => `${message_id}:${part}`);
  assert.deepEqual(requested(), ["backlog:0"]);
  speech.resolve();
  await tick();
  const interrupted = env.audioSource;
  assert.ok(interrupted.started);
  panel.get("voice").click();
  await tick();
  assert.equal(interrupted.disconnected, true);
  assert.equal(panel.get("voice").dataset.playing, undefined);
  assert.equal(history.find(message => message.id === "backlog").speech_part, null);
  await pushReplies(panel, [voiceReply("answered-while-muted", { ts: "2025-01-01T00:00:05Z" })]);
  panel.history.get("A").push({ id: "user-while-muted", sender: "user", text: "已回复", ts: "2025-01-01T00:00:06Z" });
  await pushReplies(panel, [voiceReply("muted", { ts: "2025-01-01T00:00:07Z" })]);
  assert.deepEqual(requested(), ["backlog:0", "backlog:1"]);
  panel.get("voice").click();
  await tick();
  assert.equal(panel.messageRow("muted").dataset.voiceState, "speaking");
  env.audioSource.onended();
  await tick();
  assert.deepEqual(requested(), ["backlog:0", "backlog:1", "muted:0"]);
});

test("closing the panel saves the interrupted reply before acknowledging teardown", async () => {
  const saved = Promise.withResolvers();
  const history = [voiceReply("closing")];
  const env = await openInteractionPanel({ audio: true, initialHistory: { A: history },
    beforeResponse: ({ params }) => params?.arguments?.action === "skip" ? saved.promise : undefined });
  const { panel, speech } = env;
  speech.resolve();
  await tick();
  assert.ok(env.audioSource.started);
  panel.teardown();
  await tick();
  assert.equal(panel.messageRow("closing").dataset.voiceState, undefined);
  assert.equal(history[0].speech_part, null);
  assert.ok(!panel.sent.some(message => message.id === "teardown"));
  saved.resolve();
  await tick();
  assert.ok(panel.sent.find(message => message.id === "teardown")?.result);
  const reopened = await openInteractionPanel({ audio: true, initialHistory: { A: history } });
  assert.equal(reopened.speechRequests.length, 0);
});

test("the voice effect follows the audio source and a reply can supersede audio still being decoded", async () => {
  const decode = Promise.withResolvers();
  const env = await openInteractionPanel({ audio: true, decodeAudio: () => decode.promise });
  const { panel, speech, tick } = env;
  const voice = panel.get("voice");
  await pushReplies(panel, [voiceReply("waiting", { ts: "2025-01-01T00:00:00Z" })]);
  speech.resolve();
  await tick();
  assert.equal(panel.messageRow("waiting").dataset.voiceState, "synthesizing");
  assert.equal(voice.dataset.playing, undefined);

  panel.history.get("A").push({ id: "answer", sender: "user", text: "已回复", ts: "2025-01-01T00:00:01Z" });
  await pushReplies(panel, []);
  decode.resolve({ duration: 1 });
  await tick();
  assert.equal(env.audioSource, undefined);
  assert.equal(panel.messageRow("waiting").dataset.voiceState, undefined);

  await pushReplies(panel, [voiceReply("next", { ts: "2025-01-01T00:00:02Z" })]);
  assert.ok(env.audioSource.started);
  assert.equal(panel.messageRow("next").dataset.voiceState, "speaking");
  assert.equal(voice.dataset.playing, "true");
  env.audioSource.onended();
  await tick();
  assert.equal(panel.messageRow("next").dataset.voiceState, undefined);
  assert.equal(voice.dataset.playing, undefined);
});

test("a fading offscreen bubble does not erase the active wave, and the toolbar indicates offscreen playback", async () => {
  const env = await openInteractionPanel({ audio: true, voiceCanvas: true });
  const { panel, speech, advance, tick } = env;
  const rect = (top, width, height) => ({ top, left: 0, bottom: top + height, right: width, width, height });
  const thread = panel.get("thread");
  const canvas = panel.get("voice-wave-canvas");
  thread.rect = rect(0, 320, 240);
  await pushReplies(panel, [voiceReply("first"), voiceReply("second")]);
  const first = panel.messageBubble("first").querySelector("p");
  const second = panel.messageBubble("second").querySelector("p");
  first.rect = rect(40, 150, 40);
  second.rect = rect(110, 150, 40);
  speech.resolve();
  await tick();
  advance(700);
  assert.equal(canvas.hidden, false);

  first.rect = rect(-400, 150, 40);
  env.audioSource.onended();
  await tick();
  advance(800);
  assert.equal(panel.messageRow("second").dataset.voiceState, "speaking");
  assert.equal(canvas.hidden, false);

  second.rect = rect(-320, 150, 40);
  thread.dispatch("scroll");
  assert.equal(canvas.hidden, true);
  assert.equal(panel.get("voice").dataset.playing, "true");
  env.audioSource.onended();
  await tick();
  assert.equal(panel.get("voice").dataset.playing, undefined);
});

test("a playback failure leaves the oldest bubble pending and retries it before the next one", async () => {
  let failures = 1;
  const env = await openInteractionPanel({ audio: true, timedReplies: true,
    async decodeAudio() { if (failures-- > 0) throw new Error("Audio device unavailable"); return { duration: 1 }; },
  });
  const { panel, speech, tick, advance } = env;
  await pushReplies(panel, [voiceReply("retry")]);
  speech.resolve();
  await tick();
  assert.equal(env.audioSource, undefined);
  assert.equal(panel.history.get("A")[0].speech_part, 0);
  await pushReplies(panel, [voiceReply("later")]);
  advance(1499);
  await tick();
  assert.equal(env.audioSource, undefined);
  advance(1);
  await tick();
  assert.equal(panel.messageRow("retry").dataset.voiceState, "speaking");
  assert.equal(panel.messageRow("later").dataset.voiceState, undefined);
  env.audioSource.onended();
  await tick();
  assert.equal(panel.messageRow("later").dataset.voiceState, "speaking");
  env.audioSource.onended();
  await tick();
  assert.ok(panel.history.get("A").every(reply => reply.speech_part === null));
});
