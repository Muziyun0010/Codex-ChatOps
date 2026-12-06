import assert from "node:assert/strict";
import test from "node:test";
import { Element, openPanel, tick, userMessage } from "./panel-fixture.mjs";

async function assertReadOnlyHistory(panel) {
  assert.equal(panel.input.disabled, false);
  assert.match(panel.input.placeholder, /草稿/);
  const original = panel.input.value;
  assert.equal(panel.typeAndEnter("blocked").defaultPrevented, false);
  assert.equal(panel.get("send").disabled, true);
  assert.equal(panel.get("drawer").disabled, true);
  assert.equal(panel.get("clear").disabled, true);
  panel.get("send").dispatch("click");
  const sticker = new Element("button");
  sticker.dataset.stickerId = "example";
  panel.get("drawer").dispatch("click", { target: sticker });
  await tick();
  panel.input.value = original;
  panel.input.dispatch("input");
}

test("repeated create clicks open one chat and route the first message there", async () => {
  let creates = 0;
  const panel = await openPanel("A", { targetSenderOnline: true,
    createConversation: args => {
      assert.equal(args.source_id, "A");
      creates++;
      return { conversation_id: "B" };
    },
  });
  panel.get("conversations").click();
  await tick();
  panel.get("new-conversation").click();
  panel.get("new-conversation").click();
  await tick();
  assert.equal(creates, 1);
  assert.deepEqual(panel.deliveries(), []);
  panel.typeAndEnter("第一条");
  await tick();
  assert.deepEqual(panel.writes(), ["B"]);
});

function requestDelete(panel, id) {
  const list = panel.get("recent-conversations");
  const button = list.querySelectorAll("button").find(button => button.dataset.deleteConversationId === id);
  assert.ok(button);
  assert.equal(button.parentNode.firstElementChild.dataset.conversationId, id);
  list.dispatch("click", { target: button });
}

test("deleting an archived conversation asks for confirmation and preserves the current view and draft", async () => {
  const panel = await openPanel("A", { targetSenderOnline: true, archivedThreads: ["B"],
    initialHistory: { A: [userMessage("a", "当前会话")], B: [userMessage("b", "归档会话")] },
  });
  const { get, input } = panel;
  input.value = "保留草稿";
  input.dispatch("input");
  get("conversations").click();
  await tick();
  get("archived-conversations").click();
  requestDelete(panel, "B");
  assert.equal(get("delete-conversation-dialog").open, true);
  assert.equal(get("delete-conversation-preview").textContent, "归档会话");
  assert.deepEqual(panel.rowIds(), ["a"]);
  get("cancel-delete-conversation").click();
  assert.equal(get("delete-conversation-dialog").open, false);
  assert.ok(panel.history.has("B"));
  assert.ok(!panel.sent.some(message => message.params?.name === "chat_delete_conversation"));

  requestDelete(panel, "B");
  get("confirm-delete-conversation").click();
  get("confirm-delete-conversation").click();
  await tick();
  assert.deepEqual(panel.sent.filter(message => message.params?.name === "chat_delete_conversation")
    .map(message => message.params.arguments.conversation_id), ["B"]);
  assert.equal(get("recent-conversations").textContent, "暂无归档会话");
  assert.deepEqual(panel.rowIds(), ["a"]);
  assert.equal(input.value, "保留草稿");
});

test("deleting the selected conversation returns to the host and deleting the host leaves a stable deleted view", async () => {
  const panel = await openPanel("A", { targetSenderOnline: true,
    initialHistory: { A: [userMessage("a", "当前会话")], B: [userMessage("b", "另一个会话")] },
  });
  await panel.select("B");
  for (const [id, expectedRows] of [["B", ["a"]], ["A", []]]) {
    if (panel.get("conversation-panel").hidden) panel.get("conversations").click();
    await tick();
    requestDelete(panel, id);
    panel.get("confirm-delete-conversation").click();
    await tick();
    assert.deepEqual(panel.rowIds(), expectedRows);
    assert.ok(!panel.history.has(id));
    assert.equal(panel.get("error").hidden, true);
  }
  assert.equal(panel.get("read-only-text").textContent, "会话已删除");
  assert.equal(panel.input.disabled, true);
  assert.equal(panel.get("empty").hidden, true);
});

test("deleting with cross-conversation delivery disabled opens settings without sending a delete request", async () => {
  const panel = await openPanel("A");
  panel.get("conversations").click();
  await tick();
  requestDelete(panel, "B");
  await tick();
  assert.equal(panel.get("conversation-panel").hidden, true);
  assert.equal(panel.get("settings-dialog").open, true);
  assert.match(panel.get("sender-error").textContent, /删除会话前.*启用跨会话发送/);
  assert.equal(panel.get("sender-error").hidden, false);
  assert.ok(!panel.sent.some(message => message.params?.name === "chat_delete_conversation"));
});

function requestArchive(panel, id) {
  const list = panel.get("recent-conversations");
  const button = list.querySelectorAll("button").find(button => button.dataset.archiveConversationId === id);
  assert.ok(button);
  assert.equal(button.parentNode.firstElementChild.dataset.conversationId, id);
  list.dispatch("click", { target: button });
  return button;
}

test("conversation rows expose icon-only archive and delete secondary actions", async () => {
  const panel = await openPanel("A", { targetSenderOnline: true,
    initialHistory: { A: [userMessage("a", "当前会话")], B: [userMessage("b", "普通会话")] },
  });
  const { get } = panel;
  get("conversations").click();
  await tick();

  const list = get("recent-conversations");
  const archiveBtn = requestArchive(panel, "B");
  const deleteBtn = list.querySelectorAll("button").find(button => button.dataset.deleteConversationId === "B");
  assert.equal(archiveBtn.textContent, "");
  assert.match(archiveBtn.innerHTML, /<svg\b/);
  assert.match(archiveBtn.getAttribute("aria-label"), /归档会话/);
  assert.equal(deleteBtn.textContent, "");
  assert.match(deleteBtn.innerHTML, /<svg\b/);
  assert.match(deleteBtn.getAttribute("aria-label"), /删除会话/);

  await tick();
  assert.deepEqual(
    panel.sent.filter(message => message.params?.name === "chat_archive_conversation")
      .map(message => ({ ...message.params.arguments })),
    [{ conversation_id: "B", archived: true }],
  );
  assert.deepEqual(
    list.querySelectorAll("button").filter(button => button.dataset.conversationId).map(button => button.dataset.conversationId),
    ["A"],
  );

  get("archived-conversations").click();
  const unarchiveBtn = requestArchive(panel, "B");
  assert.match(unarchiveBtn.getAttribute("aria-label"), /取消归档/);
  await tick();
  assert.deepEqual(
    panel.sent.filter(message => message.params?.name === "chat_archive_conversation")
      .map(message => ({ ...message.params.arguments })),
    [{ conversation_id: "B", archived: true }, { conversation_id: "B", archived: false }],
  );
  assert.equal(get("recent-conversations").textContent, "暂无归档会话");

  const offlinePanel = await openPanel("A");
  offlinePanel.get("conversations").click();
  await tick();
  requestArchive(offlinePanel, "B");
  await tick();
  assert.equal(offlinePanel.get("conversation-panel").hidden, true);
  assert.equal(offlinePanel.get("settings-dialog").open, true);
  assert.match(offlinePanel.get("sender-error").textContent, /归档会话前.*启用跨会话发送/);
  assert.ok(!offlinePanel.sent.some(message => message.params?.name === "chat_archive_conversation"));
});

function assertPendingSelection(panel) {
  assert.equal(panel.input.disabled, false);
  assert.equal(panel.get("read-only").hidden, false);
  assert.match(panel.get("read-only-text").textContent, /启用.*跨会话发送/);
  assert.equal(panel.get("drawer").disabled, true);
  assert.equal(panel.get("clear").disabled, true);
}

async function assertSend(panel, id) {
  const text = "发给当前主对话";
  const counts = new Map(Array.from(panel.history, ([key, rows]) => [key, rows.length]));
  assert.equal(panel.input.disabled, false);
  assert.equal(panel.get("read-only").hidden, true);
  assert.equal(panel.typeAndEnter(text).defaultPrevented, true);
  await tick();
  assert.deepEqual(panel.writes(), id ? [id] : []);
  assert.deepEqual(panel.deliveries(), [text]);
  for (const [key, rows] of panel.history) {
    assert.equal(rows.length, counts.get(key) + Number(key === id));
    if (key === id) assert.equal(rows.at(-1).text, text);
  }
  assert.equal(panel.input.value, "");
  assert.equal(panel.get("error").hidden, true);
}

const recentHistory = {
  A: [userMessage("recent-A", "A 的历史", "2025-02-01T00:00:00Z")],
  B: [userMessage("old-B", "B 的历史")],
};

test("an unbound pane keeps its text and files until the selected destination is confirmed", async () => {
  const panel = await openPanel("", { initialHistory: { A: [...recentHistory.A], B: [...recentHistory.B] } });
  panel.input.value = "写到一半";
  panel.input.dispatch("input");
  panel.attachFiles(new File(["A"], "当前附件.txt", { type: "text/plain" }));
  await panel.select("A");
  assert.equal(panel.input.disabled, false);
  assert.equal(panel.input.value, "");
  assert.equal(panel.get("send").disabled, true);
  assert.equal(panel.get("attachment-list").hidden, true);
  assert.doesNotMatch(panel.input.placeholder, /翻旧记录/);
  await panel.notify("host-context-changed", { conversationId: "A" });
  assert.equal(panel.input.value, "写到一半");
  panel.get("send").click();
  await tick();
  assert.deepEqual(panel.writes(), ["A"]);
  assert.equal(panel.deliveries().length, 1);
  assert.match(panel.deliveries()[0], /写到一半[\s\S]*当前附件\.txt/);
  assert.deepEqual(panel.history.get("B"), recentHistory.B);
});

test("selecting the real pane rechecks a provisional tool ID against the host's saved tab", async () => {
  const openId = "d".repeat(32);
  let owner = "";
  const panel = await openPanel("", { initialHistory: { A: [...recentHistory.A], B: [...recentHistory.B] }, onLoad: args => {
    if (owner && args.panel_open_id === openId) {
      return { conversation_id: args.conversation_id, panel_conversation_id: owner, messages: [] };
    }
  } });
  await panel.notify("tool-result", { content: [], structuredContent: {
    conversation_id: "", new_messages: [], panel_open_id: openId,
  } });
  await panel.notify("tool-input", { arguments: { conversation_id: "A" } });
  owner = "B";
  await panel.select("B");
  assert.deepEqual(panel.rowIds(), ["old-B"]);
  await assertSend(panel, "B");
});

test("a manual tab restores its own conversation before the first send, including after a delayed host save", async () => {
  const openId = "c".repeat(32);
  let owner = "";
  const panel = await openPanel("", { initialHistory: { A: [...recentHistory.A], B: [...recentHistory.B] }, onLoad: args => {
    if (args.panel_open_id === openId) return { conversation_id: "", messages: [], panel_conversation_id: owner };
  } });
  await panel.notify("tool-input", { arguments: {} });
  const result = { content: [], structuredContent: { conversation_id: "", new_messages: [], panel_open_id: openId } };
  await panel.notify("tool-result", result);
  assert.ok(panel.sent.some(event => event.params?.arguments?.panel_open_id === openId));
  assert.deepEqual(panel.rowIds(), []);
  assert.equal(panel.input.disabled, false);
  owner = "B";
  await panel.notify("tool-result", result);
  assert.deepEqual(panel.rowIds(), ["old-B"]);
  assert.equal(panel.get("clear").disabled, false);
  await assertSend(panel, "B");
  assert.deepEqual(panel.history.get("A"), recentHistory.A);
});

test("confirming an unbound send in a new thread replaces its local echo and preserves its quote", async () => {
  const panel = await openPanel("", { initialHistory: { A: [...recentHistory.A], B: [...recentHistory.B] } });
  const text = "记在主对话里";
  panel.typeAndEnter(text);
  await tick();
  assert.deepEqual(panel.writes(), []);
  assert.deepEqual(panel.deliveries(), [text]);

  await panel.notify("tool-input", { arguments: { conversation_id: "C", user_message: text } });
  assert.deepEqual(panel.rowIds(), ["local-1"]);
  panel.messageBody("local-1").querySelector(".message-tools").children[1].click();
  const echo = userMessage("persisted", text, new Date(Date.now() + 1).toISOString());
  panel.history.set("C", [echo]);
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "C", new_messages: [] } });
  assert.deepEqual(panel.rowIds(), ["persisted"]);
  assert.equal(panel.get("quote-snippet").textContent, text);
  assert.deepEqual(panel.history.get("C"), [echo]);
  assert.deepEqual(panel.history.get("A"), recentHistory.A);
  assert.deepEqual(panel.history.get("B"), recentHistory.B);
  assert.deepEqual(panel.writes(), []);
});

test("confirmation loads the recorded echo and never consumes it twice", async () => {
  const panel = await openPanel("", { initialHistory: { A: [...recentHistory.A] } });
  const text = "连发两条一样的";
  panel.typeAndEnter(text);
  await tick();
  panel.typeAndEnter(text);
  await tick();
  const echoTime = new Date(Date.now() + 1).toISOString();
  panel.history.get("A").push(userMessage("echo-1", text, echoTime));
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "", new_messages: [] } });
  assert.deepEqual(panel.rowIds(), ["local-1", "local-2"]);
  await panel.notify("tool-input", { arguments: { conversation_id: "A" } });
  assert.deepEqual(panel.rowIds(), ["recent-A", "local-2", "echo-1"]);
  const result = { content: [], structuredContent: { conversation_id: "A", new_messages: [] } };
  await panel.notify("tool-result", result);
  assert.deepEqual(panel.rowIds(), ["recent-A", "local-2", "echo-1"]);
  panel.history.get("A").push(userMessage("echo-2", text, echoTime));
  await panel.notify("tool-result", result);
  assert.deepEqual(panel.rowIds(), ["recent-A", "echo-1", "echo-2"]);
  assert.deepEqual(panel.writes(), []);
});

test("chatops_chat binds A: selecting B locks sends, selecting A restores sending and clearing to A", async () => {
  const panel = await openPanel("");
  panel.history.get("B").push({ id: "old-B", sender: "user", ts: "2025-01-01T00:00:00Z", text: "B 的历史" });
  await panel.notify("tool-input", { arguments: { conversation_id: "A" } });
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "A", new_messages: [] } });
  await panel.select("B");
  await assertReadOnlyHistory(panel);
  assert.deepEqual(panel.writes(), []);
  assert.deepEqual(panel.deliveries(), []);
  await panel.select("A");
  await assertSend(panel, "A");
  assert.equal(panel.get("clear").disabled, false);
  panel.get("clear").dispatch("click");
  assert.equal(panel.get("clear-dialog").open, true);
  panel.get("confirm-clear").dispatch("click");
  await tick();
  assert.deepEqual(panel.sent.filter(message => message.params?.name === "chat_clear_history")
    .map(message => message.params.arguments.conversation_id), ["A"]);
  assert.equal(panel.history.get("A").length, 0);
  assert.equal(panel.history.get("B")[0].id, "old-B");
  assert.equal(panel.get("messages").children.length, 0);
});

test("a late host thread ID keeps the browsed conversation separate from the host", async () => {
  const panel = await openPanel("", { hostContext: { conversationId: "" } });
  await panel.select("B");
  await panel.notify("host-context-changed", { threadId: "A" });
  await assertReadOnlyHistory(panel);
  await panel.returnToHost();
  await assertSend(panel, "A");
});

test("withdrawing a context ID drops the old history while the host composer stays usable", async () => {
  const panel = await openPanel("A");
  await panel.notify("host-context-changed", { conversationId: "" });
  await panel.notify("tool-input", { arguments: { conversation_id: "A" } });
  assert.deepEqual(panel.rowIds(), []);
  assert.equal(panel.get("clear").disabled, true);
  await assertSend(panel, "");
});

test("the same panel follows tool bindings from A to B and keeps A's draft separate", async () => {
  const panel = await openPanel("");
  await panel.notify("tool-input", { arguments: { conversation_id: "A" } });
  assert.equal(panel.input.disabled, false);
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "B", new_messages: [] } });
  assert.equal(panel.input.disabled, false);
  assert.equal(panel.sent.findLast(message => message.params?.name === "chat_load_state")
    .params.arguments.conversation_id, "B");
  await panel.select("A");
  await assertReadOnlyHistory(panel);
  await panel.select("B");
  await assertSend(panel, "B");
});

test("ad hoc tool IDs, tool errors and partial tool arguments cannot claim a history card", async () => {
  const panel = await openPanel("");
  await panel.select("B");
  await panel.notify("tool-input-partial", { arguments: { conversation_id: "B" } });
  await panel.notify("tool-result", { isError: true, content: [], structuredContent: { conversation_id: "B", new_messages: [] } });
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "adhoc-012345abcdef", new_messages: [] } });
  assertPendingSelection(panel);
  await panel.returnToHost();
  await assertSend(panel, "");
});

test("a stale server returning a named thread for an empty query cannot display or bind it", async () => {
  const panel = await openPanel("", { onLoad: () => ({
    conversation_id: "B", messages: [{ id: "foreign", sender: "user", ts: new Date().toISOString(), text: "B" }],
  }) });
  assert.equal(panel.get("messages").children.length, 0);
  panel.typeAndEnter("当前");
  await tick();
  assert.deepEqual(panel.writes(), []);
  assert.deepEqual(panel.deliveries(), ["当前"]);
});

test("host rebind during record (A → B) cancels ui/message, even after switching back", async () => {
  const gate = Promise.withResolvers();
  const panel = await openPanel("A", { recordGate: gate.promise });
  panel.typeAndEnter("在途消息");
  await tick();
  await panel.notify("host-context-changed", { conversationId: "B" });
  await panel.notify("host-context-changed", { conversationId: "A" });
  gate.resolve();
  await tick();
  assert.deepEqual(panel.writes(), ["A"]);
  assert.deepEqual(panel.deliveries(), []);
  assert.equal(panel.input.value, "在途消息");
});

test("reply includes a multiline quote in both the current history write and host delivery", async () => {
  const panel = await openPanel("A", {
    initialHistory: { A: [{ ...userMessage("original", "第一行\n第二行"), sender: "assistant" }] },
  });
  assert.equal(panel.messageBubble("original").dispatch("contextmenu").defaultPrevented, true);
  panel.get("reply-message").dispatch("click");
  assert.equal(panel.get("quote-preview").hidden, false);
  assert.equal(panel.get("quote-author").textContent, "搭档");
  assert.equal(panel.get("quote-snippet").textContent, "第一行 第二行");
  panel.typeAndEnter("我收到啦");
  await tick();
  const outgoing = "> 搭档：第一行\n> 第二行\n\n我收到啦";
  assert.deepEqual(panel.writes(), ["A"]);
  assert.equal(panel.history.get("A").at(-1).text, outgoing);
  assert.deepEqual(panel.deliveries(), [outgoing]);
  assert.equal(panel.get("quote-preview").hidden, true);
  const id = panel.rowIds().at(-1);
  assert.equal(panel.messageBody(id).querySelector(".reply-reference").textContent, "↩ 搭档：第一行 第二行");
  assert.equal(panel.messageBubble(id).querySelector("p").textContent, "我收到啦");
});

test("a quote and a reply stay in the selected thread, independently of the host draft", async () => {
  const panel = await openPanel("A", {
    targetSenderOnline: true,
    initialHistory: { A: [userMessage("a", "A 的记录")], B: [userMessage("b", "B 的记录")] },
  });
  panel.input.value = "继续聊";
  panel.input.dispatch("input");
  await panel.select("B");
  assert.equal(panel.input.disabled, false);
  assert.equal(panel.input.value, "");
  const reply = panel.messageBody("b").querySelector(".message-tools").children[1];
  assert.equal(reply.getAttribute("aria-label"), "回复");
  assert.equal(reply.disabled, false);
  reply.click();
  await tick();
  assert.equal(panel.input.disabled, false);
  assert.equal(panel.input.value, "");
  assert.equal(panel.get("quote-snippet").textContent, "B 的记录");
  assert.deepEqual(panel.deliveries(), []);

  panel.get("cancel-quote").click();
  assert.equal(panel.get("quote-preview").hidden, true);
  assert.equal(panel.get("quote-preview").inert, true);
  assert.equal(panel.input.value, "");
  await panel.select("B");
  panel.messageBubble("b").dispatch("contextmenu");
  panel.get("reply-message").click();
  assert.equal(panel.get("quote-preview").inert, false);
  panel.typeAndEnter("只给 B");
  await tick();
  assert.deepEqual(panel.writes(), ["B"]);
  assert.deepEqual(panel.deliveries(), []);
  assert.deepEqual(panel.history.get("B").map(message => message.text), ["B 的记录", "> 您：B 的记录\n\n只给 B"]);
  await panel.returnToHost();
  assert.equal(panel.input.value, "继续聊");
});

test("switching during a targeted send keeps its receipt, attachments and later reply in B", async () => {
  const gate = Promise.withResolvers();
  const panel = await openPanel("A", {
    targetSenderOnline: true, initialHistory: { A: [...recentHistory.A], B: [...recentHistory.B] },
    beforeResponse: message => message.params?.arguments?.dispatch ? gate.promise : undefined,
  });
  await panel.select("B");
  panel.attachFiles(new File(["only in B"], "B.txt", { type: "text/plain" }));
  panel.typeAndEnter("给 B");
  await tick();
  await panel.returnToHost();
  panel.typeAndEnter("给 A");
  gate.resolve();
  await tick();
  assert.deepEqual(panel.writes(), ["B", "A"]);
  assert.deepEqual(panel.deliveries(), ["给 A"]);
  assert.deepEqual(panel.rowIds(), panel.history.get("A").map(row => row.id));
  const submitted = panel.history.get("B").at(-1);
  assert.match(submitted.text, /给 B[\s\S]*B\.txt[\s\S]*only in B/);
  submitted.delivery = "sent";
  const reply = { ...userMessage("reply-b", "B 的回复"), sender: "assistant" };
  panel.history.get("B").push(reply);
  await panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "A", new_messages: [] } });
  assert.ok(!panel.rowIds().includes("reply-b"));
  await panel.select("B");
  assert.ok(panel.rowIds().includes("reply-b"));
  assert.equal(panel.messageBody(submitted.id).querySelector(".message-status-text").textContent, "已送达");
});

test("avatar satellites open the linked child and return to the same parent draft", async () => {
  const task = (id, thread, text) => ({ ...userMessage(id, text), sender: "codex",
    codex: { job_id: id, thread_id: thread, done: false } });
  const panel = await openPanel("A", { initialHistory: { A: [userMessage("a", "A")], B: [
    task("one", "first", "已交给 Codex：草稿"), task("two", "second", "已交给 Codex：主题"),
    task("again", "first", "继续检查"),
  ] } });
  const nav = panel.get("thread-satellites"), child = panel.get("child-thread");
  assert.ok(nav.hidden);
  await panel.select("B");
  assert.deepEqual(nav.children.map(orbit => orbit.dataset.threadId), ["first", "second"]);
  assert.notEqual(nav.children[0].style["--planet"], nav.children[1].style["--planet"]);
  panel.input.value = "留在 B"; panel.input.dispatch("input");
  const before = panel.sent.length;
  for (const [i, name] of ["草稿", "主题"].entries()) {
    nav.children[i].firstElementChild.click();
    assert.ok(child.open);
    assert.equal(child.dataset.threadId, nav.children[i].dataset.threadId);
    assert.equal(panel.get("child-thread-title").textContent, name);
    panel.get("child-thread-back").click();
    assert.ok(!child.open);
    assert.equal(panel.input.value, "留在 B");
  }
  const opened = panel.sent.slice(before).filter(message => message.method === "tools/call");
  assert.deepEqual(opened.map(message => [message.params.name, message.params.arguments.thread_id]),
    [["chat_codex_thread_messages", "first"], ["chat_codex_thread_messages", "second"]]);
  nav.children[0].firstElementChild.click();
  panel.history.get("B")[0].codex.satellite_closed = true;
  await panel.notify("tool-result", { content: [], structuredContent: {} });
  assert.ok(!child.open);
  assert.deepEqual(nav.children.map(orbit => orbit.dataset.threadId), ["second"]);
  await panel.returnToHost();
  await panel.select("B");
  assert.deepEqual(nav.children.map(orbit => orbit.dataset.threadId), ["second"]);
  assert.equal(panel.input.value, "留在 B");
  nav.children[0].firstElementChild.click();
  await panel.returnToHost();
  assert.ok(!child.open && nav.hidden);
  assert.deepEqual(panel.deliveries(), []);
});

test("a Codex satellite renders its transcript and cancels superseded loads", async () => {
  const task = (id, thread) => ({ ...userMessage(id, thread), sender: "codex",
    codex: { job_id: id, thread_id: thread, done: false } });
  const slow = Promise.withResolvers(), closing = Promise.withResolvers();
  let firstRequests = 0;
  const panel = await openPanel("A", {
    initialHistory: { A: [task("one", "first"), task("two", "second")] },
    codexThreadMessages: ({ thread_id }) => ({ content: [], structuredContent: { messages: [
      { role: "user", text: `派单给 ${thread_id}\n保留换行` },
      { role: "codex", text: `${thread_id} 的回复 <原文>` },
    ] } }),
    beforeResponse: message => message.params?.name === "chat_codex_thread_messages"
      && message.params.arguments.thread_id === "first" ? (++firstRequests === 1 ? slow.promise : closing.promise) : undefined,
  });
  const [first, second] = panel.get("thread-satellites").children.map(orbit => orbit.firstElementChild);
  const child = panel.get("child-thread"), log = panel.get("child-thread-messages");
  const transcript = () => log.children.map(row => [row.dataset.role, ...row.children.map(node => node.textContent)]);
  const load = () => panel.sent.findLast(message => message.params?.name === "chat_codex_thread_messages");
  const cancelled = request => panel.sent.some(message => message.method === "notifications/cancelled"
    && message.params.requestId === request.id);

  first.click();
  const superseded = load();
  assert.match(panel.get("child-thread-status").textContent, /正在读取/);
  assert.ok(log.hidden);
  second.click();
  await tick();
  assert.ok(cancelled(superseded));
  assert.equal(child.dataset.threadId, "second");
  assert.equal(log.hidden, false);
  const expected = [["user", "用户侧", "派单给 second\n保留换行"], ["codex", "Codex", "second 的回复 <原文>"]];
  assert.deepEqual(transcript(), expected);
  assert.ok(log.firstElementChild.querySelector(".mini-avatar")?.querySelector("img"));
  assert.ok(log.lastElementChild.querySelector(".codex-avatar"));
  slow.resolve();
  await tick();
  assert.deepEqual(transcript(), expected);

  first.click();
  const closed = load();
  assert.ok(child.dispatch("cancel").defaultPrevented);
  assert.ok(!child.open);
  await tick();
  assert.ok(cancelled(closed));
  second.click();
  closing.resolve();
  await tick();
  assert.deepEqual(transcript(), expected);
});

test("a dispatch fills in the thread name on the original bubble and updates its satellite", async () => {
  const start = { ...userMessage("start", "赛博监工项目 · 新开会话"), sender: "codex",
    codex: { job_id: "job-A", thread_id: "thread-A", done: false, task_summary: "修复消息布局。" } };
  const old = { ...userMessage("old", "赛博监工项目 · 续聊会话"), sender: "codex",
    codex: { job_id: "job-B", thread_id: "thread-B", done: false } };
  const panel = await openPanel("A", { initialHistory: { A: [start, old] } });
  const paragraph = panel.messageBubble("start").querySelector("p");
  const [first, legacy] = panel.get("thread-satellites").children;
  const satellite = first.firstElementChild;
  assert.equal(paragraph.textContent, "赛博监工项目 · 新开会话");
  assert.equal(satellite.textContent, "修复消息布局。");
  assert.equal(legacy.firstElementChild.textContent, "Codex · thread-B");
  satellite.click();
  assert.equal(panel.get("child-thread-title").textContent, "修复消息布局。");
  panel.history.get("A")[0] = { ...start, text: "赛博监工项目 · 新开会话 · 检查消息布局",
    codex: { ...start.codex, thread_name: "检查消息布局" } };
  await panel.notify("tool-result", { content: [], structuredContent: {} });
  assert.deepEqual(panel.rowIds(), ["start", "old"]);
  assert.equal(panel.messageBubble("start").querySelector("p"), paragraph);
  assert.equal(paragraph.textContent, "赛博监工项目 · 新开会话 · 检查消息布局");
  assert.equal(satellite.textContent, "检查消息布局");
  assert.equal(panel.get("child-thread-title").textContent, "检查消息布局");
  assert.equal(panel.get("child-thread").open, true);
  panel.teardown();
});

test("a Codex transcript can be retried after empty records, read errors, and an old MCP process", async () => {
  const row = { ...userMessage("task", "派单"), sender: "codex",
    codex: { job_id: "task", thread_id: "native", done: false } };
  const results = [
    { content: [], structuredContent: { messages: [] } },
    { isError: true, content: [{ type: "text", text: "read failed" }] },
    { isError: true, content: [{ type: "text", text: "Unknown tool: chat_codex_thread_messages" }] },
    { content: [], structuredContent: { messages: [{ role: "codex", text: "恢复读取" }] } },
  ];
  const panel = await openPanel("A", { initialHistory: { A: [row] }, codexThreadMessages: () => results.shift() });
  const retry = panel.get("child-thread-retry"), status = panel.get("child-thread-status");
  panel.get("thread-satellites").firstElementChild.firstElementChild.click();
  for (const detail of [/还没有落盘记录/, /无法读取/, /重启 Codex ChatOps MCP 服务/]) {
    await tick();
    assert.match(status.textContent, detail);
    assert.equal(retry.hidden, false);
    retry.click();
  }
  await tick();
  assert.equal(panel.get("child-thread-messages").firstElementChild.lastElementChild.textContent, "恢复读取");
  assert.ok(retry.hidden);
});

function approvalMessage(id, kind, details) {
  const title = { commandExecution: "允许执行这条命令？", fileChange: "允许修改这些文件？",
    permissions: "允许使用这些权限？" }[kind];
  return { ...userMessage(id, details.reason || title), sender: "codex",
    codex: { job_id: "job-A", request_id: id },
    codex_request: { method: `item/${kind}/requestApproval`, requestId: id, threadId: "native-A",
      turnId: "turn-A", details } };
}

test("the profile name updates existing approvals, replies, reactions and saved favorite authors", async t => {
  const request = approvalMessage("approval", "commandExecution", {});
  const receipt = { ...request, codex_request: undefined,
    codex: { ...request.codex, reply: "已同意", reviewed_by: "assistant" } };
  const rejected = { ...receipt, id: "rejected",
    codex: { ...receipt.codex, request_id: "rejected", reply: "已拒绝" } };
  const message = { ...userMessage("answer", "原来的回复"), sender: "assistant",
    reactions: [{ sticker_id: "wink", count: 2, assistant: true }] };
  const favorite = { ...message, id: "saved", message_id: message.id, conversation_id: "A", author: "旧称呼", note: "" };
  const profileGate = Promise.withResolvers();
  let firstProfile = true;
  const panel = await openPanel("A", {
    initialHistory: { A: [receipt, message], B: [rejected] }, initialProfile: { name: "夜航" },
    stickers: [{ id: "wink", description: "眨眼" }], favoriteItems: [favorite],
    beforeResponse({ params }) {
      if (params?.name === "chat_profile" && firstProfile) {
        firstProfile = false;
        return profileGate.promise;
      }
    },
  });
  t.after(panel.teardown);
  t.after(profileGate.resolve);
  const status = panel.messageBubble("approval").querySelector(".codex-reply");
  const reaction = panel.messageBody("answer").querySelector(".reaction-badge");
  panel.messageBubble("answer").dispatch("contextmenu");
  panel.get("reply-message").click();
  panel.get("favorites-btn").click();
  await tick();
  assert.equal(status.textContent, "搭档 已同意");
  assert.equal(reaction.title, "您和搭档 · 眨眼");

  function assertName(name) {
    assert.equal(status.textContent, name + " 已同意");
    assert.equal(status.querySelector(".codex-reviewer").textContent, name);
    assert.equal(reaction.title, "您和" + name + " · 眨眼");
    assert.equal(reaction.getAttribute("aria-label"), reaction.title + "，2 个回应，已回应");
    assert.equal(panel.messageBubble("answer").getAttribute("aria-label"), name);
    assert.equal(panel.get("quote-author").textContent, name);
    assert.equal(panel.get("favorite-profile-filter").textContent, name);
    assert.equal(panel.get("favorites-list").querySelector(".favorite-author").textContent, name);
    assert.ok(panel.input.placeholder.startsWith("跟" + name + "说点什么"));
  }

  profileGate.resolve();
  await tick();
  assertName("夜航");
  const search = panel.get("favorites-search");
  search.value = "旧称呼";
  search.dispatch("input");
  assert.equal(panel.get("favorites-list").querySelector(".favorite-author"), undefined);
  search.value = "夜航";
  search.dispatch("input");
  assertName("夜航");

  panel.get("assistant-avatar-btn").click();
  await tick();
  assert.ok(panel.get("profile-dialog").open);
  panel.get("profile-name").value = "晨星";
  panel.get("save-profile").click();
  await tick();
  assert.equal(panel.get("favorites-list").querySelector(".favorite-author"), undefined);
  search.value = "晨星";
  search.dispatch("input");
  assertName("晨星");

  await panel.select("B");
  assert.equal(panel.messageBubble("rejected").querySelector(".codex-reply").textContent, "晨星 已拒绝");
});

test("Codex approval symbols send the available decision once and yield to the receipt", async () => {
  const cases = [
    [approvalMessage("command", "commandExecution", { command: "Get-ChildItem" }),
      "允许执行这条命令？", "Get-ChildItem", "accept", "已同意"],
    [approvalMessage("file", "fileChange", { files: ["app.js"], reason: "第一行\n第二行" }),
      "允许修改这些文件？", "app.js", "decline", "已拒绝"],
    [approvalMessage("permission", "permissions", { permissions: { network: { enabled: true } } }),
      "允许使用这些权限？", "network", "accept", "已同意"],
    [approvalMessage("session", "permissions", { permissions: { network: { enabled: true } } }),
      "允许使用这些权限？", "network", "acceptForSession", "本会话已允许"],
    [approvalMessage("file-session", "fileChange", { grantRoot: "C:/work" }),
      "允许修改这些文件？", "C:/work", "acceptForSession", "本会话已允许"],
    [approvalMessage("command-session", "commandExecution", { command: "Get-ChildItem", availableDecisions: ["acceptForSession"] }),
      "允许执行这条命令？", "Get-ChildItem", "acceptForSession", "本会话已允许"],
    [approvalMessage("cancel", "commandExecution", { command: "Get-Location", availableDecisions: ["cancel"] }),
      "允许执行这条命令？", "Get-Location", "cancel", "已取消"],
  ];

  for (const [request, title, detail, action, receipt] of cases) {
    const gate = Promise.withResolvers();
    const history = [request];
    const panel = await openPanel("A", { nativePopovers: true, initialHistory: { A: history },
      beforeResponse(message) {
        if (message.params?.name === "chat_codex_answer") return gate.promise;
      } });
    const bubble = panel.messageBubble(request.id);
    const paragraph = bubble.querySelector("p");
    const form = bubble.querySelector(".codex-approval");
    const [description, ...buttons] = form.querySelector(".codex-approval-row").children;
    const accept = buttons.at(-2), reject = buttons.at(-1);
    const details = form.querySelector(".codex-approval-details");
    assert.equal(description.textContent, title);
    assert.ok(details.querySelectorAll("pre").some(element => element.textContent.includes(detail)));
    if (action === "cancel") {
      assert.ok(!buttons.some(button => button.dataset.action === "acceptForSession"));
      assert.ok(accept.disabled);
      assert.equal(reject.getAttribute("aria-label"), "取消请求");
      accept.click();
      assert.ok(!form.disabled);
    }
    description.click();
    buttons.find(button => button.dataset.action === action).click();
    assert.ok(form.disabled);
    assert.match(description.textContent, /正在把选择送给 Codex/);
    accept.click();
    reject.click();
    const answers = panel.sent.filter(message => message.params?.name === "chat_codex_answer");
    assert.equal(answers.length, 1);
    assert.deepEqual(structuredClone(answers[0].params.arguments), {
      conversation_id: "A", job_id: "job-A", thread_id: "native-A", turn_id: "turn-A",
      request_id: request.id, action, answers: {},
    });
    panel.history.get("A")[0] = { ...request, codex_request: undefined,
      codex: { ...request.codex, reply: receipt } };
    gate.resolve();
    await tick();
    assert.ok(form.hidden && !details.matches(":popover-open"));
    assert.ok(!bubble.querySelector(".codex-approval"));
    const status = bubble.querySelector(".codex-reply");
    assert.equal(status.textContent, receipt);
    assert.equal(status.getAttribute("role"), "status");
    assert.equal(status.dataset.decision, ["accept", "acceptForSession"].includes(action) ? "accepted" : "rejected");
    assert.deepEqual(bubble.querySelectorAll("p"), [paragraph]);
    assert.equal(paragraph.hidden, false);
    assert.equal(paragraph.textContent, request.text);
    assert.equal(paragraph.nextElementSibling, status);
    if (request.id === "command") {
      const ref = panel.history.get("A")[0].codex;
      ref.acknowledged = true;
      await panel.notify("tool-result", { content: [], structuredContent: {} });
      assert.equal(bubble.querySelector(".codex-reply").textContent, "已同意");
      ref.execution = "命令已结束，退出码 1。";
      await panel.notify("tool-result", { content: [], structuredContent: {} });
      assert.equal(status.textContent, "已同意");
    }
    assert.deepEqual(panel.deliveries(), []);
  }
});

test("failed and disconnected receipts open details for their own job on demand", async () => {
  const receipt = (id, codex) => ({ ...userMessage(id, "执行回执"), sender: "codex", codex: { job_id: id, done: true, ...codex } });
  const gate = Promise.withResolvers();
  const panel = await openPanel("A", {
    initialHistory: { A: [receipt("start", { done: false }), receipt("ok", { outcome: "completed", delivery: "failed" }),
      receipt("stop", { outcome: "interrupted" }), receipt("fail", { outcome: "failed" })],
      B: [receipt("lost", { outcome: "disconnected" })] },
    codexEvents: args => ({ job_id: args.job_id, done: true, cursor: 2, pending: [],
      events: args.job_id === "lost" ? [{ method: "connection/error", reason: "连接意外关闭。" }] : [
        { method: "item/completed", kind: "commandExecution", status: "failed", exitCode: 1 },
        { method: "turn/completed", status: "failed", reason: "颜色对比测试未通过。" },
      ] }),
    beforeResponse: msg => msg.params?.name === "chat_codex_events" && msg.params.arguments.job_id === "lost"
      ? gate.promise : undefined,
  });
  const recordRequests = () => panel.sent.filter(m => m.params?.name === "chat_codex_events").map(m => m.params.arguments);
  for (const id of ["start", "ok", "stop"]) assert.ok(!panel.messageBubble(id).querySelector("button"));
  assert.equal(recordRequests().length, 0);
  const bubble = panel.messageBubble("fail");
  const badge = bubble.querySelector(".codex-failure");
  assert.equal(badge.previousElementSibling, bubble.querySelector("p"));
  assert.equal(badge.getAttribute("aria-label"), "查看任务失败详情");
  badge.click();
  await tick();
  assert.equal(panel.get("codex-title").textContent, "任务失败详情");
  assert.equal(panel.get("codex-failure-reason").textContent, "颜色对比测试未通过。");
  assert.deepEqual(panel.get("codex-log").children.map(node => node.textContent), ["命令失败 · 退出码 1"]);
  assert.deepEqual(recordRequests().map(r => [r.conversation_id, r.job_id, r.after]), [["A", "fail", 0]]);
  panel.get("close-codex").click();
  await panel.select("B");
  panel.messageBubble("lost").querySelector(".codex-failure").click();
  assert.equal(panel.get("codex-title").textContent, "任务连接异常详情");
  await panel.returnToHost();
  gate.resolve();
  await tick();
  assert.equal(panel.get("codex-dialog").open, false);
  assert.ok(!panel.messageRow("lost"));
  assert.equal(panel.get("codex-failure-reason").textContent, "执行回执");
  assert.deepEqual(recordRequests().map(r => [r.conversation_id, r.job_id]), [["A", "fail"], ["B", "lost"]]);
  assert.deepEqual(panel.deliveries(), []);
});

test("diff cards stay outside message actions and open a scrollable file reader on demand", async () => {
  const start = (id, job) => ({ ...userMessage(id, "赛博监工项目 · 新开会话 · " + job), sender: "codex",
    codex: { job_id: job, done: false } });
  const rows = { A: [start("one", "first"), start("two", "second")], B: [userMessage("B-msg", "B")] };
  const item = (path, kind = "modify") => ({ path, previous_path: "", kind, added: kind === "delete" ? 0 : 1, removed: kind === "add" ? 0 : 1 });
  let revision = 1;
  const gate = Promise.withResolvers();
  let anchor = "one";
  const names = [item("src/a.js"), item("src/b.js", "add")];
  const update = (id, rev) => ({ revision: rev, count: id === "one" ? 2 : 1,
    added: id === "one" ? 2 : 0, removed: 1, files: [id === "one" ? names[0] : item("src/a.js", "delete")] });
  const panel = await openPanel("A", { initialHistory: rows,
    onLoad: args => ({ conversation_id: args.conversation_id, messages: rows[args.conversation_id], has_older: false,
      threads: Object.keys(rows).map(id => ({ id, preview: id, count: rows[id].length, updated_at: rows[id][0].ts })),
      diff_cursor: revision, codex_diffs: args.conversation_id !== "A" ? {} : args.diff_after == null
        ? { two: update("two", 1), [anchor]: update("one", revision) }
        : args.diff_after < revision ? { [anchor]: update("one", revision) } : {} }),
    codexDiff: args => {
      if (args.file == null) return { revision: args.revision, files: names.slice(args.offset) };
      const text = [
        "@@ -9,3 +9,2 @@ function example() {", " keep", "-old", " after",
        "@@ -30,6 +29,7 @@", " @@ literal", "+<b>rev" + args.revision + "</b>",
        " tail", " four", " five", " six", " seven", "",
      ].join("\n");
      return { revision: args.revision, text, file: item(args.file), next: null };
    },
    beforeResponse: msg => msg.params?.name === "chat_codex_diff" && msg.params.arguments.file && msg.params.arguments.revision === 3
      ? gate.promise : undefined,
  });
  assert.deepEqual(panel.rowIds(), ["one", "two"]);
  const task = panel.messageRow("one");
  const card = task.querySelector(".diff-card");
  assert.equal(card.parentNode, task);
  assert.equal(card.previousElementSibling, panel.messageBody("one"));
  assert.ok(!card.querySelector(".message-tools") && !panel.messageBody("one").contains(card));
  assert.ok(panel.messageBody("one").querySelector(".message-tools"));
  assert.equal(card.querySelector(".diff-heading-title").textContent, "已编辑 2 个文件");
  assert.equal(card.querySelector(".diff-total").querySelector(".diff-plus").textContent, "+2");
  const otherTaskFile = panel.messageRow("two").querySelector(".diff-open-file");
  assert.equal(otherTaskFile.querySelector(".diff-file-name").textContent, "a.js");
  assert.ok(!panel.sent.some(m => m.params?.name === "chat_codex_diff"));
  assert.equal(card.querySelector(".diff-file-list").hidden, true);
  card.querySelector(".diff-heading").click();
  assert.equal(card.querySelector(".diff-file-list").hidden, false);
  card.querySelector(".diff-heading").click();
  assert.equal(card.querySelector(".diff-file-list").hidden, true);
  card.querySelector(".diff-heading").click();
  card.querySelector(".diff-more-files").click();
  await tick();
  assert.deepEqual(card.querySelectorAll(".diff-file-name").map(node => node.textContent), ["a.js", "b.js"]);
  const openFile = card.querySelector(".diff-open-file");
  assert.equal(openFile.dataset.kind, undefined);
  for (const [row, kind, label] of [[card.querySelectorAll(".diff-open-file")[1], "add", "新增"],
    [otherTaskFile, "delete", "删除"]]) {
    assert.equal(row.dataset.kind, kind);
    assert.ok(row.title.startsWith(label + " · "));
    assert.ok(row.getAttribute("aria-label").includes(row.querySelector(".diff-file-name").textContent));
    assert.equal(row.querySelector(".diff-file-path").nextElementSibling, row.querySelector(".diff-counts"));
  }
  assert.equal(openFile.querySelector(".diff-directory").querySelector("bdi").textContent, "src/");
  assert.ok(openFile.querySelector(".diff-counts"));
  assert.ok(!card.querySelector("code") && !panel.sent.some(m => m.params?.arguments?.file));
  const messages = panel.get("messages");
  messages.dataset.selecting = "true";
  for (const target of [card, openFile.querySelector(".diff-file-name")]) {
    messages.dispatch("pointerdown", { target, button: 0, pointerId: 1 });
    assert.ok(!task.dataset.selected);
    assert.ok(!messages.dispatch("click", { target }).defaultPrevented);
    assert.ok(!messages.dispatch("contextmenu", { target }).defaultPrevented);
  }
  delete messages.dataset.selecting;
  assert.ok(panel.messageBubble("one").dispatch("contextmenu").defaultPrevented);
  panel.get("reply-message").click();
  assert.equal(panel.get("quote-snippet").textContent, "赛博监工项目 · 新开会话 · first");
  assert.ok(!panel.get("diff-dialog").open);
  otherTaskFile.click();
  await tick();
  assert.equal(otherTaskFile.getAttribute("aria-current"), "true");
  assert.equal(openFile.getAttribute("aria-current"), null);
  panel.get("close-diff").click();
  await tick();
  assert.equal(otherTaskFile.getAttribute("aria-current"), "true");
  openFile.click();
  await tick();
  assert.ok(panel.get("diff-dialog").open);
  assert.equal(openFile.getAttribute("aria-current"), "true");
  assert.equal(otherTaskFile.getAttribute("aria-current"), null);
  const code = panel.get("diff-code");
  assert.equal(panel.get("diff-title").textContent, "src/a.js");
  const lines = code.querySelectorAll(".diff-line");
  assert.deepEqual(lines.map(line => line.querySelector(".diff-number").textContent), [9, 10, 10, 29, 30, 31, 32, 33, 34, 35].map(String));
  assert.ok(lines.every(line => line.children.length === 2 && line.children[1].className === "diff-source"));
  assert.equal(lines[3].querySelector("code").textContent, "@@ literal");
  assert.deepEqual(code.querySelectorAll(".diff-gap").map(node => node.textContent), ["8 行未改动", "18 行未改动"]);
  code.clientHeight = 100;
  code.scrollHeight = 260;
  for (const [offset, above, below] of [[0, 0, 1], [12, .5, 1], [80, 1, 1], [148, 1, .5], [160, 1, 0]]) {
    code.scrollTop = offset;
    code.dispatch("scroll");
    assert.equal(Number(code.style["--diff-fade-above"]), above);
    assert.equal(Number(code.style["--diff-fade-below"]), below);
  }
  code.scrollHeight = code.clientHeight;
  code.scrollTop = 0;
  code.dispatch("scroll");
  assert.equal(Number(code.style["--diff-fade-above"]), 0);
  assert.equal(Number(code.style["--diff-fade-below"]), 0);
  const sync = () => panel.notify("tool-result", { content: [], structuredContent: { conversation_id: "A", new_messages: [] } });
  revision = 2;
  await sync();
  await tick();
  assert.equal(code.querySelector(".diff-add").querySelector("code").textContent, "<b>rev2</b>");
  assert.deepEqual(panel.rowIds(), ["one", "two"]);
  const [currentFile, addedFile] = card.querySelectorAll(".diff-open-file");
  assert.equal(currentFile.getAttribute("aria-current"), "true");
  assert.equal(otherTaskFile.getAttribute("aria-current"), null);
  panel.get("close-diff").click();
  await tick();
  addedFile.click();
  await tick();
  assert.equal(currentFile.getAttribute("aria-current"), null);
  panel.get("close-diff").click();
  await tick();
  const fileReads = () => panel.sent.filter(m => m.params?.name === "chat_codex_diff" && m.params.arguments.file).length;
  const readsBeforeUpdate = fileReads();
  revision = 3;
  await sync();
  await tick();
  const reloadedFile = card.querySelectorAll(".diff-open-file")[1];
  assert.equal(reloadedFile.getAttribute("aria-current"), "true");
  assert.equal(fileReads(), readsBeforeUpdate);
  reloadedFile.click();
  await panel.select("B");
  gate.resolve();
  await tick();
  assert.equal(panel.get("diff-dialog").open, false);
  assert.equal(reloadedFile.getAttribute("aria-current"), null);
  assert.equal(code.children.length, 0);
  assert.deepEqual(panel.rowIds(), ["B-msg"]);
  assert.deepEqual(panel.deliveries(), []);
  await panel.select("A");
  const existingCard = panel.messageRow("one").querySelector(".diff-card");
  existingCard.querySelector(".diff-heading").click();
  existingCard.querySelector(".diff-open-file").click();
  await tick();
  anchor = "one-done";
  revision = 4;
  rows.A.push({ ...userMessage(anchor, "Codex 已完成本轮任务。"), sender: "codex",
    codex: { job_id: "first", done: true } });
  await sync();
  await tick();
  assert.ok(!panel.messageRow("one").querySelector(".diff-card"));
  assert.equal(panel.messageRow(anchor).querySelector(".diff-card"), existingCard);
  assert.equal(existingCard.previousElementSibling, panel.messageBody(anchor));
  assert.equal(panel.messageBubble(anchor).querySelector("p").textContent, "Codex 已完成本轮任务");
  assert.equal(panel.get("messages").querySelectorAll(".diff-card").length, 2);
  assert.ok(panel.get("diff-dialog").open);
  assert.match(code.querySelector(".diff-add").textContent, /rev4/);
  assert.equal(panel.sent.findLast(m => m.params?.name === "chat_codex_diff").params.arguments.message_id, anchor);
});

test("a file reader joins replacements split across pages and preserves literal operators", async () => {
  const row = { ...userMessage("patch", "替换调用"), sender: "codex", codex: { job_id: "edit" } };
  const file = { path: "src/calc.js", kind: "modify", added: 2, removed: 1 };
  const first = "@@ -3 +3 @@\n-const width = panel.old(left);\n";
  const second = "+const height = panel.next(left);\n@@ -10,0 +11 @@\n+++value;\n";
  const panel = await openPanel("A", { initialHistory: { A: [row] },
    onLoad: () => ({ conversation_id: "A", messages: [row], diff_cursor: 1,
      codex_diffs: { patch: { revision: 1, count: 1, added: 2, removed: 1, files: [file] } } }),
    codexDiff: ({ offset }) => ({ revision: 1, file, text: offset ? second : first, next: offset ? null : first.length }),
  });
  const code = panel.get("diff-code");
  code.clientHeight = 100;
  code.scrollHeight = 300;
  panel.messageRow("patch").querySelector(".diff-open-file").click();
  await tick();
  assert.equal(code.querySelectorAll(".diff-line").length, 1);
  assert.equal(Number(panel.get("diff-code").style["--diff-fade-below"]), 1);
  code.scrollTop = 195;
  code.dispatch("scroll");
  code.dispatch("scroll");
  await tick();
  const offsets = panel.sent.filter(msg => msg.params?.name === "chat_codex_diff").map(msg => msg.params.arguments.offset);
  assert.deepEqual(offsets, [0, first.length]);
  const [removed, added, increment] = code.querySelectorAll(".diff-line");
  assert.deepEqual(removed.querySelectorAll(".diff-word").map(part => part.textContent), ["width", "old"]);
  assert.deepEqual(added.querySelectorAll(".diff-word").map(part => part.textContent), ["height", "next"]);
  assert.equal(increment.querySelector(".diff-source").textContent, "++value;");
  assert.deepEqual(code.querySelectorAll(".diff-gap").map(part => part.textContent), ["2 行未改动", "7 行未改动"]);
  assert.equal(increment.querySelector(".diff-number").textContent, "11");
  assert.equal(panel.get("diff-retry").hidden, true);
});

test("a queued host message follows its original ID when the host moves to another thread", async () => {
  const panel = await openPanel("A", { targetSenderOnline: true,
    initialHistory: { A: [...recentHistory.A], B: [...recentHistory.B] } });
  panel.typeAndEnter("A 的问题");
  await tick();
  panel.typeAndEnter("A 的补充");
  await panel.notify("host-context-changed", { conversationId: "B" });
  assert.deepEqual(panel.deliveries(), ["A 的问题"]);
  const requests = panel.sent.filter(m => m.params?.name === "chat_record_user_msg").map(m => m.params.arguments);
  assert.deepEqual(requests.map(m => [m.conversation_id, m.dispatch === true]), [["A", false], ["A", true]]);
  assert.deepEqual(panel.history.get("B"), recentHistory.B);
});

test("the global chat sends only to the visible destination with no host message capability", async () => {
  const panel = await openPanel("", { targetSenderOnline: true, canMessage: false,
    initialHistory: { A: [...recentHistory.A], B: [...recentHistory.B] } });
  await panel.select("B");
  panel.typeAndEnter("全局窗口给 B");
  await tick();
  assert.deepEqual(panel.writes(), ["B"]);
  assert.deepEqual(panel.deliveries(), []);
  assert.equal(panel.history.get("B").at(-1).delivery, "queued");
  assert.deepEqual(panel.history.get("A"), recentHistory.A);
});

test("a file dialog from B cannot attach a file to A after selecting A", async () => {
  const panel = await openPanel("A", { targetSenderOnline: true });
  await panel.select("B");
  panel.beginFilePick();
  await panel.select("A");
  panel.finishFilePick(new File(["private"], "B.txt"));
  assert.equal(panel.get("attachment-list").hidden, true);
  assert.equal(panel.get("send").disabled, true);
});

test("votes update model context without starting a turn, retract on undo, and stay out of other chats", async () => {
  const stickers = [{ id: "feedback-approve", collection: "反馈", description: "认可",
    feedback: { mode: "vote", instruction: "沿用这条回复的处理方式。" } }];
  const reply = (id, text) => ({ ...userMessage(id, text), sender: "assistant" });
  const panel = await openPanel("A", { nativeContext: true, targetSenderOnline: true, stickers,
    initialHistory: { A: [reply("one", "A 的回答")], B: [reply("two", "B 的回答")] } });
  const vote = async id => {
    panel.messageActions(id).click();
    panel.get("quick-stickers").firstElementChild.click();
    await tick(); await tick();
  };
  const contexts = () => panel.sent.filter(m => m.method === "ui/update-model-context").map(m => m.params.content);
  await vote("one");
  assert.match(contexts().at(-1)[0].text, /A 的回答.*沿用/);
  assert.deepEqual(panel.deliveries(), []);
  panel.messageBody("one").querySelector(".recall-action").click();
  await tick(); await tick();
  assert.equal(contexts().at(-1).length, 0);
  await vote("one");
  panel.typeAndEnter("下一条");
  await tick(); await tick();
  assert.deepEqual(panel.deliveries(), ["下一条"]);
  await panel.select("B");
  const count = contexts().length;
  await vote("two");
  assert.equal(contexts().length, count);
  assert.ok(!contexts().some(parts => parts.some(p => p.text.includes("B 的回答"))));
});

test("when host context updates are rejected the next message carries the vote once", async () => {
  const stickers = [{ id: "feedback-dislike", description: "不合适", collection: "反馈",
    feedback: { mode: "vote", instruction: "请避开这个答法。" } }];
  const panel = await openPanel("A", { nativeContext: true, contextResult: () => ({ isError: true }), stickers,
    initialHistory: { A: [{ ...userMessage("target", "旧答法"), sender: "assistant" }] } });
  panel.messageActions("target").click();
  panel.get("quick-stickers").firstElementChild.click();
  await tick(); await tick();
  assert.deepEqual(panel.deliveries(), []);
  panel.typeAndEnter("换个思路");
  await tick(); await tick();
  assert.equal(panel.deliveries().length, 1);
  assert.match(panel.deliveries()[0], /旧答法.*避开这个答法/);
  assert.equal(panel.sent.filter(m => m.params?.name === "chat_ack_reactions").length, 1);
});

test("action stickers target the selected reply without consuming a draft, and native Codex controls bypass host messages", async () => {
  const stickers = [{ id: "feedback-redo", collection: "反馈", description: "重答这条",
    feedback: { mode: "request", instruction: "请重新回答原问题。" } }];
  const panel = await openPanel("A", { stickers, targetSenderOnline: true, initialHistory: {
    A: [{ ...userMessage("old", "原来的答案"), sender: "assistant" },
      { ...userMessage("native", "Codex 回执"), sender: "codex", codex: { job_id: "job", done: true } }],
    B: [{ ...userMessage("other", "B 的答案"), sender: "assistant" }] } });
  async function choose(id) {
    panel.messageActions(id).click();
    panel.get("quick-stickers").firstElementChild.click();
    await tick(); await tick();
  }
  panel.input.value = "未发送的草稿"; panel.input.dispatch("input");
  await choose("old");
  assert.equal(panel.input.value, "未发送的草稿");
  assert.match(panel.deliveries()[0], /原来的答案[\s\S]*重新回答/);
  await choose("native");
  assert.ok(panel.sent.some(m => m.params?.name === "chat_codex_feedback" && m.params.arguments.message_id === "native"));
  assert.equal(panel.deliveries().length, 1);
  await panel.select("B");
  await choose("other");
  const sent = panel.sent.filter(m => m.params?.name === "chat_record_user_msg").at(-1).params.arguments;
  assert.equal(sent.dispatch, true);
  assert.equal(sent.conversation_id, "B");
  assert.equal(sent.feedback.message_id, "other");
});

test("a sticker reaction survives reload and only its separate recall button removes it", async () => {
  const stickers = ["ok", "wave", "wow", "cheer", "smile", "wink"].map(id => ({
    id, collection: "测试贴纸", description: id === "wink" ? "眨眼" : id,
  }));
  const panel = await openPanel("A", {
    stickers,
    initialHistory: { A: [userMessage("target", "看这条"),
      { ...userMessage("sticker", ""), sticker_id: "wink" }], B: [userMessage("other", "另一段对话")] },
  });
  panel.messageActions("target").dispatch("click");
  const quick = panel.get("quick-stickers");
  assert.equal(quick.hidden, false);
  assert.equal(quick.children.length, 5);
  quick.children[0].dispatch("click");
  await tick();
  assert.deepEqual(panel.writes(), []);
  assert.deepEqual(panel.deliveries(), []);
  assert.deepEqual(panel.rowIds(), ["target", "sticker"]);
  assert.deepEqual(panel.history.get("A")[0].reactions, [{ sticker_id: "wink", count: 1 }]);
  assert.equal(panel.messageBody("target").querySelector(".reaction-badge").attributes.get("aria-pressed"), "true");
  await panel.select("B");
  await panel.returnToHost();
  const badge = panel.messageBody("target").querySelector(".reaction-badge");
  assert.ok(badge);
  badge.dispatch("click");
  await tick();
  assert.equal(panel.history.get("A")[0].reactions.length, 1);
  panel.messageBody("target").querySelector(".recall-action").click();
  await tick();
  assert.deepEqual(panel.history.get("A")[0].reactions, []);
  assert.equal(panel.messageBody("target").querySelector(".reactions").hidden, true);
});

test("the attachment picker and image paste preview files and send a supported image block", async () => {
  const panel = await openPanel("A", { canImage: true });
  const text = new File(["const value = 1;"], "demo.js");
  const image = new File([new Uint8Array([137, 80, 78, 71])], "capture.png", { type: "image/png" });
  const removed = new File(["remove me"], "remove.txt");
  let opened = 0;
  panel.get("attachment-files").addEventListener("click", () => opened++);
  panel.get("plus-menu-btn").click();
  assert.equal(opened, 0);
  panel.get("plus-menu-btn").click();
  panel.attachFiles(text, removed);
  assert.equal(opened, 1);
  const list = panel.get("attachment-list");
  assert.equal(list.children.length, 2);
  list.children[1].querySelector("button").dispatch("click");
  const paste = panel.input.dispatch("paste", { clipboardData: { files: [image], getData: () => "" } });
  assert.equal(paste.defaultPrevented, true);
  assert.ok(list.children[1].querySelector("img").src.startsWith("blob:"));
  assert.equal(panel.get("send").disabled, false);
  panel.get("send").dispatch("click");
  await tick();
  const { content } = panel.sent.findLast(message => message.method === "ui/message").params;
  assert.match(content[0].text, /demo\.js[\s\S]*const value = 1;[\s\S]*capture\.png/);
  assert.doesNotMatch(content[0].text, /remove\.txt/);
  assert.equal(content[1].type, "image");
  assert.equal(content[1].mimeType, "image/png");
  assert.equal(content[1].data, "iVBORw==");
  const recorded = panel.history.get("A").at(-1);
  assert.equal(recorded.attachments[0].name, "capture.png");
  assert.equal(recorded.attachments[0].include_path, false);
  assert.equal(panel.messageBubble(recorded.id).querySelector("img").src, "data:image/png;base64,iVBORw==");
  assert.equal(list.hidden, true);
});

test("a text-only host receives the original path and the panel reloads and opens the image from history", async () => {
  const panel = await openPanel("A");
  const bytes = Buffer.alloc(500 * 1024, 9);
  panel.attachFiles(new File([bytes], "large.png", { type: "image/png" }));
  panel.typeAndEnter("请看这张图");
  await tick();

  const [record] = panel.history.get("A");
  const [image] = record.attachments;
  const { content } = panel.sent.findLast(message => message.method === "ui/message").params;
  assert.equal(content.length, 1);
  assert.equal(content[0].text, "请看这张图\n\n附件：large.png\n本地图片路径：" + image.path);
  assert.deepEqual(panel.attachmentFiles.get(image.id), bytes);
  assert.equal(panel.messageBubble(record.id).querySelector("p").textContent, "请看这张图");

  const dataUri = "data:image/png;base64," + bytes.toString("base64");
  const verifyPreview = view => {
    const thumbnail = view.messageBubble(record.id).querySelector(".message-image");
    assert.equal(thumbnail.querySelector("img").src, dataUri);
    thumbnail.click();
    assert.equal(view.get("preview-dialog").open, true);
    assert.equal(view.get("preview-img").src, dataUri);
    assert.equal(view.get("preview-caption").textContent, "large.png");
    view.get("preview-dialog").close();
  };
  verifyPreview(panel);
  await panel.select("B");
  assert.equal(panel.messageRow(record.id), undefined);
  await panel.returnToHost();
  verifyPreview(panel);
  const reopened = await openPanel("A", { initialHistory: { A: [record] }, attachmentFiles: panel.attachmentFiles });
  verifyPreview(reopened);
  assert.deepEqual(reopened.sent.filter(item => item.params?.name === "chat_get_attachment")
    .map(item => item.params.arguments.offset), [0, 480 * 1024]);
});

test("typing @drive: searches the host, pages results and ignores the previous query", async () => {
  const first = { label: "年度报告", path: "https://docs.google.com/document/d/first/edit" };
  const second = { label: "预算说明", path: "https://drive.google.com/file/d/second/view" };
  const slow = Promise.withResolvers();
  const lookups = [];
  const panel = await openPanel("A", {
    nativePopovers: true,
    beforeResponse: ({ params }) => params?.arguments?.kind === "drive" && params.arguments.query === "" ? slow.promise : undefined,
    composerOptions: ({ kind, query, page_token }) => {
      assert.equal(kind, "drive");
      lookups.push([query, page_token]);
      if (!query) return [{ label: "旧查询结果", path: "https://drive.google.com/file/d/stale/view" }];
      return page_token ? { options: [first, second] } : { options: [first], next_page_token: "next" };
    },
  });
  const { get, input } = panel;
  const menu = get("composer-options");
  const type = text => {
    input.value = text;
    const caret = text.indexOf(" 再处理");
    input.setSelectionRange(caret, caret);
    input.dispatch("input");
  };
  const buttons = () => menu.querySelectorAll("button");
  const names = () => buttons().map(button => button.querySelector("span").textContent);
  type("请看 @drive: 再处理");
  assert.equal(menu.popoverOpen, true);
  assert.equal(input.dispatch("keydown", { key: "Enter" }).defaultPrevented, true);
  type("请看 @drive:year end 再处理");
  await new Promise(resolve => setTimeout(resolve, 330));
  assert.deepEqual(names(), [first.label, "加载更多文件"]);
  slow.resolve();
  await tick();
  assert.deepEqual(names(), [first.label, "加载更多文件"]);
  buttons()[1].click();
  await tick();
  assert.deepEqual(names(), [first.label, second.label]);
  assert.deepEqual(lookups, [["", ""], ["year end", ""], ["year end", "next"]]);
  buttons()[1].click();
  assert.equal(input.value, "请看 再处理");
  assert.equal(get("attachment-list").querySelector("use").getAttribute("href"), "#context-icon-drive");
  assert.equal(get("attachment-list").querySelector("span").title, second.path);
  assert.deepEqual(panel.deliveries(), []);
});

test("a selection from the add menu cannot attach to a newly bound conversation", async () => {
  let finish;
  const panel = await openPanel("A", { pickReference: () => new Promise(resolve => { finish = resolve; }) });
  panel.get("plus-menu-btn").click();
  panel.get("reference-folder").click();
  assert.equal(panel.get("reference-folder").disabled, true);
  await panel.notify("host-context-changed", { conversationId: "B" });
  finish(String.raw`E:\属于 A 的目录`);
  await tick();
  assert.equal(panel.get("attachment-list").hidden, true);
  assert.equal(panel.get("reference-folder").disabled, false);
  assert.equal(panel.get("send").disabled, true);
  assert.deepEqual(panel.deliveries(), []);
});

test("pending and staged project references stay isolated across conversation switches", async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const root = String.raw`E:\项目\搭档`;
  const panel = await openPanel("A", {
    nativePopovers: true,
    projects: [{ name: "搭档", roots: [root] }],
    beforeResponse: message => message.params?.name === "chat_list_projects" && pending,
  });
  const plus = panel.get("plus-menu-btn");
  const menu = panel.get("project-menu");
  const list = panel.get("attachment-list");
  plus.click();
  panel.get("reference-project").click();
  assert.equal(menu.source, plus);
  assert.match(menu.children[0].textContent, /正在读取/);
  await panel.notify("host-context-changed", { conversationId: "B" });
  assert.equal(menu.popoverOpen, false);
  finish();
  await tick();
  assert.equal(menu.querySelector("button"), undefined);
  assert.equal(list.hidden, true);

  plus.click();
  panel.get("reference-project").click();
  await tick();
  const option = menu.querySelector("button");
  option.click();
  assert.equal(list.hidden, false);
  await panel.notify("host-context-changed", { conversationId: "A" });
  assert.equal(list.hidden, true);
  option.click();
  panel.typeAndEnter("只发给 A");
  await tick();
  await panel.notify("host-context-changed", { conversationId: "B" });
  assert.equal(list.hidden, false);
  panel.get("send").click();
  await tick();
  assert.deepEqual(panel.writes(), ["A", "B"]);
  assert.deepEqual(panel.deliveries(), ["只发给 A", `引用项目：搭档（${root}）`]);
  assert.equal(panel.history.get("B").at(-1).text, panel.deliveries()[1]);
});

test("the native file picker retains its selection across a host binding revision", async () => {
  const panel = await openPanel("");
  await panel.notify("tool-input", { arguments: { conversation_id: "A" } });
  panel.beginFilePick();
  await panel.notify("host-context-changed", { conversationId: "A" });
  panel.finishFilePick(new File(["picked while rebinding"], "selected.txt"));
  assert.equal(panel.get("attachment-list").children.length, 1);
  assert.equal(panel.get("send").disabled, false);
  panel.get("send").dispatch("click");
  await tick();
  assert.deepEqual(panel.writes(), ["A"]);
  assert.match(panel.deliveries()[0], /selected\.txt[\s\S]*picked while rebinding/);
});

test("attachments stay with A if the host switches to B during image preparation", async () => {
  const bytes = Promise.withResolvers();
  class PendingImage extends File {
    async arrayBuffer() {
      await bytes.promise;
      return super.arrayBuffer();
    }
  }
  const panel = await openPanel("A", { canImage: true });
  panel.attachFiles(new PendingImage(["image"], "for-a.png", { type: "image/png" }));
  panel.get("send").dispatch("click");
  await panel.notify("host-context-changed", { conversationId: "B" });
  bytes.resolve();
  await tick();
  assert.equal(panel.input.disabled, false);
  assert.deepEqual(panel.writes(), []);
  assert.deepEqual(panel.deliveries(), []);
  assert.equal(panel.get("attachment-list").hidden, true);
  await assertSend(panel, "B");
  await panel.notify("host-context-changed", { conversationId: "A" });
  assert.equal(panel.get("attachment-list").hidden, false);
});

test("first confirmation keeps an in-flight send in its own conversation", async () => {
  const bytes = Promise.withResolvers();
  const file = new File(["image"], "first.png", { type: "image/png" });
  file.arrayBuffer = async () => {
    await bytes.promise;
    return File.prototype.arrayBuffer.call(file);
  };
  const panel = await openPanel("", { canImage: true, initialHistory: { A: [userMessage("older", "旧会话")] } });
  panel.attachFiles(file);
  panel.typeAndEnter("发给当前主对话");
  await panel.notify("host-context-changed", { conversationId: "C" });
  bytes.resolve();
  await tick();
  assert.deepEqual(panel.writes(), ["C"]);
  assert.equal(panel.deliveries().length, 1);
  assert.match(panel.deliveries()[0], /发给当前主对话[\s\S]*first\.png/);
  assert.equal(panel.history.get("A").length, 1);
  assert.equal(panel.input.value, "");
});
