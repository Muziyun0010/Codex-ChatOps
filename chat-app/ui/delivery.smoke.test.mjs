import assert from "node:assert/strict";
import test from "node:test";
import { openPanel, tick, userMessage } from "./panel-fixture.mjs";

function writes(panel, text) {
  return panel.sent.filter(message => message.params?.name === "chat_record_user_msg"
    && message.params.arguments.text === text);
}

function deliveryCount(panel, text) {
  return panel.deliveries().filter(message => message === text).length;
}

test("a typed slash command is queued in its original conversation and ordinary chat uses the host view", async () => {
  const panel = await openPanel("A", { targetSenderOnline: true });
  panel.typeAndEnter("/plan 这个呢");
  await tick();
  const [sent] = writes(panel, "/plan 这个呢");
  assert.equal(sent.params.arguments.dispatch, true);
  assert.equal(sent.params.arguments.conversation_id, "A");
  assert.deepEqual(panel.deliveries(), []);

  const row = panel.history.get("A").at(-1);
  panel.typeAndEnter("随后这句话");
  await tick();
  assert.deepEqual(panel.deliveries(), []);
  row.delivery = "failed";
  await panel.notify("tool-result", { structuredContent: { conversation_id: "A", new_messages: [] }, content: [] });
  await tick();
  assert.deepEqual(panel.deliveries(), ["随后这句话"]);
});

function assertReply(panel, id, snippet) {
  const reply = panel.messageBody(id).querySelector(".message-tools").children[1];
  assert.equal(reply.disabled, false, id);
  reply.click();
  assert.equal(panel.get("quote-preview").hidden, false);
  assert.match(panel.get("quote-snippet").textContent, snippet);
  panel.get("cancel-quote").click();
}

function expediteButton(panel) {
  const queued = panel.get("messages").children.find(row => row.dataset.queued === "true");
  assert.ok(queued, "queued row exists");
  assert.equal(queued.querySelector(".message-status-text").textContent, "未读 · 排队中");
  const button = queued.querySelector(".expedite-chip");
  assert.equal(button.disabled, false);
  return button;
}

async function echo(panel, text, conversationId = "A") {
  const row = panel.history.get(conversationId).findLast(message => message.text === text);
  assert.ok(row, "host echo references the saved user row");
  const before = panel.history.get(conversationId).filter(message => message.text === text).length;
  const result = {
    content: [],
    structuredContent: { conversation_id: conversationId, new_messages: [], user_message_ids: [row.id] },
  };
  await panel.notify("tool-input", { arguments: { conversation_id: conversationId, user_message: text } });
  await panel.notify("tool-result", result);
  assert.equal(panel.history.get(conversationId).filter(message => message.text === text).length, before);
  assert.equal(panel.rowIds().filter(id => id === row.id).length, 1);
  return result;
}

const stickers = [{ id: "sample", collection: "测试", description: "早期贴纸" }];

test("a newer manual open owns delivery even when the first tab lookup finishes late", async () => {
  const first = "a".repeat(32), second = "b".repeat(32);
  const delayed = Promise.withResolvers();
  const panel = await openPanel("", {
    initialHistory: { A: [userMessage("a", "A")], B: [userMessage("b", "B")] },
    onLoad: args => args.panel_open_id && {
      conversation_id: "", messages: [], panel_conversation_id: args.panel_open_id === first ? "A" : "B",
    },
    beforeResponse: message => message.params?.arguments?.panel_open_id === first ? delayed.promise : undefined,
  });
  const notifyOpen = id => panel.notify("tool-result", { content: [], structuredContent: {
    conversation_id: "", panel_open_id: id, new_messages: [],
  } });
  await notifyOpen(first);
  panel.input.value = "A 的草稿";
  panel.input.dispatch("input");
  panel.attachFiles(new File(["A"], "for-a.txt", { type: "text/plain" }));
  await notifyOpen(second);
  delayed.resolve();
  await tick();
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "A", new_messages: [] } });
  assert.deepEqual(panel.rowIds(), ["b"]);
  assert.equal(panel.input.value, "");
  assert.equal(panel.get("attachment-list").hidden, true);
  panel.typeAndEnter("留在 B");
  await tick();
  assert.deepEqual(panel.writes(), ["B"]);
  assert.deepEqual(panel.deliveries(), ["留在 B"]);
  await notifyOpen(first);
  assert.deepEqual(panel.rowIds(), ["a"]);
});

test("automatic flush owns its queue row through overlapping controls, stale clicks and early host results", async () => {
  const record = Promise.withResolvers();
  const host = Promise.withResolvers();
  const text = "自动发送";
  const panel = await openPanel("A", { beforeResponse: message => {
    if (message.params?.name === "chat_record_user_msg" && message.params.arguments.text === text) return record.promise;
    if (message.method === "ui/message" && message.params.content[0].text === text) return host.promise;
  } });
  panel.typeAndEnter("先发这一条");
  await tick();
  panel.typeAndEnter(text);
  const staleButton = expediteButton(panel);
  await echo(panel, "先发这一条");
  for (let click = 0; click < 5; click++) staleButton.click();
  assert.equal(writes(panel, text).length, 1);
  assert.equal(deliveryCount(panel, text), 0);

  record.resolve();
  await tick();
  assert.equal(deliveryCount(panel, text), 1);
  panel.typeAndEnter("下一条");
  const earlyResult = await echo(panel, text);
  await Promise.all(Array.from({ length: 5 }, () => panel.notify("tool-result", earlyResult)));
  assert.equal(writes(panel, "下一条").length, 0);
  host.resolve();
  await tick();
  assert.equal(writes(panel, "下一条").length, 1);
  assert.equal(deliveryCount(panel, "下一条"), 1);
  assert.equal(writes(panel, text).length, 1);
  assert.equal(deliveryCount(panel, text), 1);
  assertReply(panel, panel.history.get("A").find(row => row.text === text).id, /自动发送/);
});

test("rapid expedite and a stale result cannot deliver the same entry or release the next entry", async () => {
  const record = Promise.withResolvers();
  const text = "加急发送";
  const panel = await openPanel("A", { beforeResponse: message => {
    if (message.params?.name === "chat_record_user_msg" && message.params.arguments.text === text) return record.promise;
  } });
  panel.typeAndEnter("仍在等回复");
  await tick();
  panel.typeAndEnter(text);
  const button = expediteButton(panel);
  for (let click = 0; click < 6; click++) button.click();
  await tick();
  assert.equal(writes(panel, text).length, 1);
  assert.equal(deliveryCount(panel, text), 0);
  record.resolve();
  await tick();
  panel.typeAndEnter("排在加急后");
  await echo(panel, "仍在等回复");
  assert.equal(writes(panel, "排在加急后").length, 0);
  await echo(panel, text);
  assert.equal(writes(panel, "排在加急后").length, 1);
  assert.equal(deliveryCount(panel, text), 1);
  assert.equal(writes(panel, text).length, 1);
});

test("expedite waits for the active transport when the host confirms the same conversation", async () => {
  const record = Promise.withResolvers();
  const host = Promise.withResolvers();
  const first = "当前投递";
  const next = "正在排队的加急";
  const panel = await openPanel("", { beforeResponse: message => {
    if (message.params?.name === "chat_record_user_msg" && message.params.arguments.text === first) return record.promise;
    if (message.method === "ui/message" && message.params.content[0].text === first) return host.promise;
  } });
  await panel.notify("tool-input", { arguments: { conversation_id: "A" } });
  panel.typeAndEnter(first);
  panel.typeAndEnter(next);
  const button = expediteButton(panel);
  for (let click = 0; click < 4; click++) button.click();
  await panel.notify("host-context-changed", { conversationId: "A" });
  assert.equal(writes(panel, next).length, 0);
  record.resolve();
  await tick();
  assert.equal(deliveryCount(panel, first), 1);
  assert.equal(writes(panel, next).length, 0);
  host.resolve();
  await tick();
  assert.equal(writes(panel, first).length, 1);
  assert.equal(writes(panel, next).length, 1);
  assert.equal(deliveryCount(panel, next), 1);
  await echo(panel, next);
});

test("binding preserves the queued send and replaces an unbound combined echo without duplicate rows", async () => {
  const panel = await openPanel("");
  panel.typeAndEnter("本地第一条");
  await tick();
  panel.typeAndEnter("本地第二条");
  await tick();
  const button = expediteButton(panel);
  button.click();
  await tick();
  assert.deepEqual(panel.rowIds(), ["local-1", "local-2"]);
  const combined = userMessage("combined", "本地第一条\r\n\r\n本地第二条", new Date(Date.now() + 1).toISOString());
  panel.history.get("A").push(combined);
  panel.typeAndEnter("确认后发送");
  expediteButton(panel);
  await panel.notify("tool-input", { arguments: { conversation_id: "A", user_message: combined.text } });
  assert.equal(panel.rowIds().some(id => /^local-[12]$/.test(id)), false);
  assertReply(panel, "combined", /本地第一条 本地第二条/);
  await panel.notify("tool-result", {
    content: [],
    structuredContent: { conversation_id: "A", messages: [combined], new_messages: [], user_message_ids: [combined.id] },
  });
  assert.equal(writes(panel, "确认后发送").length, 1);
  assert.equal(deliveryCount(panel, "确认后发送"), 1);
  assert.equal(panel.rowIds().filter(id => id === combined.id).length, 1);
  assert.equal(panel.rowIds().length, 2);
});

test("read-message recall waits for the native result and restores only the originating draft", async () => {
  const gate = Promise.withResolvers();
  const original = { ...userMessage("sent-one", "原文"),
    attachments: [{ id: "sample.png", mimeType: "image/png", name: "草图.png" }] };
  const a = [original, { ...userMessage("reply", "答复"), sender: "assistant" }];
  const trajectories = { A: "old", B: "separate" };
  let refused = true;
  const panel = await openPanel("A", { trajectories, targetSenderOnline: true,
    attachmentFiles: new Map([["sample.png", Buffer.from([1, 2, 3])]]), initialHistory: {
    A: a, B: [userMessage("other", "另一段对话")],
  }, beforeResponse: m => !refused && m.params?.name === "chat_recall_message" && gate.promise,
  recallResult: args => {
    assert.deepEqual({ ...args }, { conversation_id: "A", message_id: "sent-one", trajectory_id: "old" });
    return refused ? { isError: true, content: [{ type: "text", text: "反重力拒绝撤回" }] } : {
      content: [], structuredContent: { conversation_id: "A", removed_ids: a.map(r => r.id), draft_messages: [original] },
    };
  } });
  const button = panel.messageBody("sent-one").querySelector(".message-status").querySelector(".recall-action");
  panel.input.value = "手头草稿";
  panel.input.dispatch("input");
  button.click();
  await tick();
  assert.match(panel.get("error").textContent, /拒绝撤回/);
  assert.deepEqual(panel.rowIds(), ["sent-one", "reply"]);
  assert.equal(panel.input.value, "手头草稿");
  refused = false;
  button.click();
  await panel.select("B");
  panel.input.value = "B 草稿";
  panel.input.dispatch("input");
  a.splice(0);
  trajectories.A = "new";
  gate.resolve();
  await tick();
  assert.deepEqual(panel.rowIds(), ["other"]);
  assert.equal(panel.input.value, "B 草稿");
  await panel.returnToHost();
  assert.equal(panel.input.value, "原文\n手头草稿");
  assert.match(panel.get("attachment-list").querySelector("img").src, /^blob:/);
  assert.deepEqual(panel.rowIds(), []);
  assert.deepEqual(panel.deliveries(), []);
});

test("a late main-window input precedes the panel send and survives its rewind", async () => {
  const trajectories = { A: "original" }, rewindSteps = {};
  const panel = await openPanel("A", { trajectories, rewindSteps });
  const refresh = () => panel.notify("tool-result", { content: [], structuredContent: {} });
  panel.typeAndEnter("右侧第二条");
  await tick();
  const history = panel.history.get("A");
  const right = history.at(-1);
  assert.deepEqual(panel.rowIds(), [right.id]);
  history.splice(0, 1, { ...userMessage("left", "左侧第一条", right.ts), host_step: 4 }, { ...right, host_step: 5 });
  await refresh();
  assert.deepEqual(panel.rowIds(), ["left", right.id]);
  panel.input.value = "手头草稿";
  panel.input.dispatch("input");
  history.pop();
  trajectories.A = "rewound";
  rewindSteps.A = 4;
  await refresh();
  await refresh();
  assert.deepEqual(panel.rowIds(), ["left"]);
  assert.equal(panel.input.value, "右侧第二条\n手头草稿");
});

test("a main-window rewind can beat the first panel refresh after a send", async () => {
  const trajectories = { A: "original" };
  let snapshot;
  const panel = await openPanel("A", { trajectories, onLoad: () => snapshot });
  panel.typeAndEnter("右侧第二条");
  await tick();
  const right = panel.history.get("A").at(-1);
  trajectories.A = "rewound";
  snapshot = { conversation_id: "A", messages: [{ ...userMessage("left", "左侧第一条"), host_step: 4 }],
    host_rewind_step: 4, host_rewind_ids: [right.id] };
  await panel.notify("tool-result", { content: [], structuredContent: {} });
  assert.deepEqual(panel.rowIds(), ["left"]);
  assert.equal(panel.input.value, right.text);
});

test("a saved delivery can be cancelled with the sender offline and no host trajectory", async () => {
  const waiting = { ...userMessage("waiting", "可以改"), delivery: "queued" };
  const history = [waiting, userMessage("later", "下一条")];
  const panel = await openPanel("A", { initialHistory: { A: history }, recallResult: args => {
    assert.deepEqual({ ...args }, { conversation_id: "A", message_id: "waiting" });
    history.shift();
    return { content: [], structuredContent: { conversation_id: "A", removed_ids: ["waiting"], draft_messages: [waiting] } };
  } });
  panel.messageBody("waiting").querySelector(".recall-action").click();
  await tick();
  assert.deepEqual(panel.rowIds(), ["later"]);
  assert.equal(panel.input.value, "可以改");
  assert.deepEqual(panel.deliveries(), []);
});

test("recalling a queued message restores its text, quote and file alongside the current draft", async () => {
  const panel = await openPanel("A", { initialHistory: {
    A: [userMessage("first-quote", "原来的引用"), userMessage("draft-quote", "草稿的引用")],
  } });
  panel.typeAndEnter("先等回复");
  await tick();
  const replyTo = id => panel.messageBody(id).querySelector(".message-tools").children[1].click();
  replyTo("first-quote");
  panel.attachFiles(new File(["文件正文"], "notes.txt", { type: "text/plain" }));
  panel.typeAndEnter("待编辑的消息");
  const queued = panel.get("messages").children.find(row => row.dataset.queued === "true");
  const recall = queued.querySelector(".recall-action");
  replyTo("draft-quote");
  panel.input.value = "正在写的下一句";
  panel.input.dispatch("input");
  recall.click();
  assert.equal(panel.input.value, "待编辑的消息\n正在写的下一句");
  assert.match(panel.get("quote-snippet").textContent, /原来的引用.*草稿的引用/);
  assert.equal(panel.get("attachment-list").children.length, 1);
  assert.equal(panel.rowIds().includes(queued.dataset.id), false);
  recall.click();
  await echo(panel, "先等回复");
  assert.deepEqual(panel.deliveries(), ["先等回复"]);
  panel.typeAndEnter(panel.input.value.replace("待编辑", "已编辑"));
  await tick();
  assert.match(panel.deliveries()[1], /原来的引用[\s\S]*草稿的引用[\s\S]*已编辑的消息\n正在写的下一句[\s\S]*notes.txt[\s\S]*文件正文/);
});

test("recalling a queued sticker restores an editable draft chip and resends the actual sticker", async () => {
  const panel = await openPanel("A", { stickers });
  panel.typeAndEnter("等一下");
  await tick();
  const drawer = panel.get("drawer");
  drawer.dispatch("click", { target: { closest: () => ({ dataset: { stickerId: "sample" } }) } });
  const queued = panel.get("messages").children.find(row => row.dataset.queued === "true");
  queued.querySelector(".recall-action").click();
  assert.equal(panel.get("attachment-list").children[0].querySelector("small").textContent, "表情");
  await echo(panel, "等一下");
  panel.get("send").click();
  await tick();
  assert.equal(panel.history.get("A").at(-1).sticker_id, "sample");
  assert.equal(panel.get("attachment-list").hidden, true);
});

test("the latest sent message accepts reactions before its conversation and echo arrive", async () => {
  const saved = Promise.withResolvers();
  const text = "刚发出去的一条";
  const stickers = [
    { id: "approve", description: "认可", collection: "反馈" },
    { id: "undo", description: "撤掉", collection: "反馈" },
  ];
  const panel = await openPanel("", {
    stickers,
    initialHistory: { A: [userMessage("older", "预览里的旧消息")] },
    beforeResponse: message => {
      if (message.params?.name === "chat_react_msg") return saved.promise;
    },
  });
  const reactionCalls = () => panel.sent
    .filter(message => message.params?.name === "chat_react_msg").map(message => message.params.arguments);

  panel.typeAndEnter(text);
  await tick();
  const button = panel.messageActions("local-1");
  assert.equal(button.disabled, false);
  for (const sticker of stickers) {
    button.click();
    panel.get("quick-stickers").children.find(choice => choice.dataset.stickerId === sticker.id).click();
  }
  const badges = panel.messageBody("local-1").querySelector(".reactions");
  assert.equal(badges.children.length, 2);
  badges.children[1].querySelector(".recall-action").click();
  assert.equal(badges.children.length, 1);
  assert.deepEqual(reactionCalls(), []);
  assert.deepEqual(panel.deliveries(), [text]);

  panel.typeAndEnter("下一条");
  const echoed = userMessage("persisted", text, new Date(Date.now() + 1).toISOString());
  panel.history.set("C", [echoed]);
  await panel.notify("tool-result", {
    content: [],
    structuredContent: { conversation_id: "C", messages: [echoed], new_messages: [], user_message_ids: [echoed.id] },
  });
  assert.equal(reactionCalls().length, 1);
  assert.equal(reactionCalls()[0].conversation_id, "C");
  assert.equal(reactionCalls()[0].message_id, echoed.id);
  assert.equal(reactionCalls()[0].sticker_id, "approve");
  assert.deepEqual(panel.deliveries(), [text]);

  saved.resolve();
  await tick();
  assert.equal(panel.rowIds().includes("local-1"), false);
  assert.equal(panel.history.get("A")[0].reactions, undefined);
  assert.deepEqual(echoed.reactions, [{ sticker_id: "approve", count: 1 }]);
  assert.equal(panel.deliveries().length, 2);
  assert.match(panel.deliveries()[1], /^下一条[\s\S]*在「您：刚发出去的一条」上贴了 「认可」/);
});

test("an assistant sticker ends only its own turn and the user can join and undo it", async () => {
  const older = userMessage("older", "之前的消息");
  const panel = await openPanel("A", { stickers, initialHistory: { A: [older] } });
  panel.typeAndEnter("辛苦了");
  await tick();
  const target = panel.history.get("A").at(-1);
  const assistantReaction = [{ sticker_id: "sample", count: 1, assistant: true }];
  const badge = id => panel.messageBody(id).querySelector(".reaction-badge");
  const push = (conv, id) => panel.notify("tool-result", { content: [], structuredContent: {
    conversation_id: conv, new_messages: [], reacted_message: { message_id: id, reactions: assistantReaction },
  } });
  await push("B", target.id);
  assert.equal(badge(target.id), undefined);
  older.reactions = assistantReaction;
  await push("A", older.id);
  panel.typeAndEnter("下一条");
  await tick();
  assert.deepEqual(panel.deliveries(), ["辛苦了"]);

  target.reactions = assistantReaction;
  await push("A", target.id);
  assert.deepEqual(panel.deliveries(), ["辛苦了", "下一条"]);
  assert.deepEqual(panel.rowIds(), panel.history.get("A").map(row => row.id));
  assert.equal(badge(target.id).getAttribute("aria-pressed"), "false");
  assert.match(badge(target.id).title, /^搭档/);
  assert.equal(panel.messageBody(target.id).querySelector(".recall-action"), undefined);
  badge(target.id).click();
  await tick();
  assert.equal(badge(target.id).getAttribute("aria-pressed"), "true");
  assert.equal(badge(target.id).children.at(-1), "2");
  panel.messageBody(target.id).querySelector(".recall-action").click();
  await tick();
  assert.equal(badge(target.id).getAttribute("aria-pressed"), "false");
  assert.equal(badge(target.id).children.at(-1), "1");
  assert.deepEqual(panel.deliveries(), ["辛苦了", "下一条"]);
});

test("a rewind releases queued delivery once and an expedited new turn survives the old snapshot", async () => {
  const trajectories = { A: "original" };
  const panel = await openPanel("A", { trajectories });
  const refresh = () => panel.notify("tool-result", { content: [], structuredContent: {} });
  panel.typeAndEnter("第一轮");
  await tick();
  panel.typeAndEnter("排队");
  assert.deepEqual(panel.deliveries(), ["第一轮"]);
  trajectories.A = "second";
  await refresh();
  await refresh();
  assert.deepEqual(panel.deliveries(), ["第一轮", "排队"]);
  assert.equal(panel.get("typing-indicator").hidden, false);

  trajectories.A = "third";
  panel.typeAndEnter("马上发");
  expediteButton(panel).click();
  await tick();
  await refresh();
  assert.deepEqual(panel.deliveries(), ["第一轮", "排队", "马上发"]);
  assert.equal(panel.get("typing-indicator").hidden, false);
  await echo(panel, "马上发");
  assert.equal(panel.get("typing-indicator").hidden, true);
});

test("a saved assistant reaction releases the outbox when the tool notification is missed", async () => {
  const panel = await openPanel("A", { stickers });
  panel.typeAndEnter("收到");
  await tick();
  const target = panel.history.get("A").at(-1);
  panel.typeAndEnter("还有一件事");
  await tick();
  assert.deepEqual(panel.deliveries(), ["收到"]);
  target.reactions = [{ sticker_id: "sample", count: 1, assistant: true }];
  await panel.notify("tool-result", { content: [], structuredContent: {} });
  assert.deepEqual(panel.deliveries(), ["收到", "还有一件事"]);
  assert.equal(panel.messageBody(target.id).querySelector(".reaction-badge").children.at(-1), "1");
});

test("waiting messages and their new sticker feedback leave in one ordered host send", async () => {
  const stickers = [{ id: "approve", description: "赞成", collection: "反馈" }];
  const panel = await openPanel("A", { stickers, initialHistory: {
    A: [{ ...userMessage("target", "先看看这个方案"), sender: "assistant" }],
  } });
  panel.typeAndEnter("上一轮");
  await tick();
  panel.messageActions("target").click();
  panel.get("quick-stickers").firstElementChild.click();
  await tick();
  panel.typeAndEnter("第一条排队");
  panel.attachFiles(new File(["补充内容"], "notes.txt", { type: "text/plain" }));
  panel.typeAndEnter("第二条排队");
  assert.deepEqual(panel.deliveries(), ["上一轮"]);

  await echo(panel, "上一轮");
  assert.equal(panel.deliveries().length, 2);
  assert.match(panel.deliveries()[1], /^第一条排队\n\n第二条排队\n\n附件：notes\.txt[\s\S]*补充内容/);
  assert.match(panel.deliveries()[1], /\[贴表情回应 .+\]\n- 在「搭档：先看看这个方案」上贴了 「赞成」（approve）/);
  const batch = panel.sent.find(message => message.params?.name === "chat_record_user_msg" && message.params.arguments.messages);
  const entries = batch.params.arguments.messages;
  assert.deepEqual(Array.from(entries, entry => entry.text.split("\n")[0]), ["第一条排队", "第二条排队"]);
  assert.deepEqual(panel.history.get("A").slice(-2).map(row => row.id), Array.from(entries, entry => entry.message_id));
  assert.equal(panel.rowIds().filter(id => id.startsWith("local-queued-")).length, 0);
  assert.equal(panel.sent.filter(message => message.params?.name === "chat_ack_reactions").length, 1);

  await panel.notify("tool-result", { content: [], structuredContent: {
    conversation_id: "A", new_messages: [], user_message_ids: Array.from(entries, entry => entry.message_id),
  } });
  panel.typeAndEnter("后续");
  await tick();
  assert.equal(panel.deliveries().at(-1), "后续");
});

test("adding or undoing a reaction stays quiet, and rejected sends keep the additions for retry", async () => {
  const reactionResponse = Promise.withResolvers();
  let reject = true;
  const panel = await openPanel("A", {
    stickers: ["keep", "undo", "legacy"].map(id => ({ id, description: id, collection: "反馈" })),
    initialHistory: { A: [
      { ...userMessage("target", "这条"), reactions: [{ sticker_id: "legacy", count: 1 }] },
      userMessage("reverted", "那条"),
    ] },
    beforeResponse: message => {
      if (message.params?.name === "chat_react_msg" && message.params.arguments.sticker_id === "keep") {
        return reactionResponse.promise;
      }
    },
    messageResult: () => reject ? { isError: true } : {},
  });
  function react(row, id) {
    panel.messageActions(row).click();
    panel.get("quick-stickers").children.find(button => button.dataset.stickerId === id).click();
  }
  react("reverted", "undo");
  await tick();
  panel.messageBody("reverted").querySelector(".recall-action").click();
  await tick();
  react("target", "keep");
  panel.typeAndEnter("重试也要带上");
  await tick();
  assert.deepEqual(panel.deliveries(), []);
  reactionResponse.resolve();
  await tick();
  assert.equal(panel.deliveries().length, 1);
  assert.match(panel.deliveries()[0], /「keep」/);
  assert.doesNotMatch(panel.deliveries()[0], /undo|legacy/);
  assert.equal(panel.sent.filter(message => message.params?.name === "chat_ack_reactions").length, 0);

  reject = false;
  panel.typeAndEnter("重试也要带上");
  await tick();
  assert.match(panel.deliveries()[1], /「keep」/);
  assert.equal(panel.sent.filter(message => message.params?.name === "chat_ack_reactions").length, 1);
});
