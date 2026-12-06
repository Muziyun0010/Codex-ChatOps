import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { openPanel, tick, userMessage } from "./panel-fixture.mjs";

const stickers = [
  { id: "wave", description: "宇航员挥手", collection: "科幻", collection_key: "sci-fi", tags: ["招呼"], aliases: ["Signal"] },
  { id: "grin", description: "笑出声", collection: "日常", collection_key: "daily", tags: ["偷笑"] },
  { id: "thumb", description: "竖起拇指", collection: "日常", collection_key: "daily" },
  { id: "feedback-approve", description: "认可这条", collection: "反馈", tags: ["招呼"], feedback: { mode: "vote" } },
];

function enterText(field, value, event = {}) {
  field.value = value;
  field.setSelectionRange(value.length, value.length);
  field.dispatch("input", event);
}

function stickerIds(container) {
  return container.querySelectorAll("button").map(button => button.dataset.stickerId);
}

test("sticker sheet and reaction picker search descriptions, aliases, tags and packs", async t => {
  const panel = await openPanel("A", { stickers, initialHistory: { A: [userMessage("target", "你好")] } });
  t.after(panel.teardown);
  panel.get("stickers").click();
  const drawer = panel.get("drawer");
  const field = panel.get("sheet-search");
  for (const [query, expected] of [
    ["挥手", ["wave"]], [" ＳＩＧＮＡＬ 招呼 ", ["wave"]], ["daily", ["grin", "thumb"]], ["未知", []],
  ]) {
    enterText(field, query);
    assert.deepEqual(stickerIds(drawer), expected);
  }
  assert.equal(drawer.textContent, "没有匹配的表情包");
  panel.get("sheet-tabs").children.find(tab => tab.textContent === "日常").click();
  enterText(field, "Signal");
  assert.deepEqual(stickerIds(drawer), []);
  enterText(field, "");
  assert.deepEqual(stickerIds(drawer), ["grin", "thumb"]);

  panel.get("sheet-close").click();
  panel.messageActions("target").click();
  panel.get("reaction-more-btn").click();
  const reactionField = panel.get("reaction-search");
  assert.equal(reactionField.hidden, false);
  enterText(reactionField, "signal");
  const reactions = panel.get("reaction-drawer");
  assert.deepEqual(stickerIds(reactions), ["wave"]);
  reactions.firstElementChild.click();
  await tick();
  assert.ok(panel.sent.some(message => message.params?.name === "chat_react_msg"
    && message.params.arguments.sticker_id === "wave"));
});

test("a metadata-only refresh updates search and suggestions through the existing catalog", async t => {
  let catalog = stickers;
  const panel = await openPanel("A", {
    onLoad: ({ conversation_id }) => ({ conversation_id, messages: [], stickers: catalog }),
  });
  t.after(panel.teardown);
  panel.get("stickers").click();
  enterText(panel.get("sheet-search"), "联络");
  enterText(panel.input, "想和大家先联络");
  assert.deepEqual(stickerIds(panel.get("drawer")), []);
  assert.equal(panel.get("sticker-suggestions").hidden, true);
  catalog = [{ ...stickers[0], tags: ["联络"], aliases: ["Hi"] }, ...stickers.slice(1)];
  panel.get("conversations").click();
  await tick();
  assert.deepEqual(stickerIds(panel.get("drawer")), ["wave"]);
  assert.deepEqual(stickerIds(panel.get("sticker-suggestions")), ["wave"]);
  enterText(panel.get("sheet-search"), "hi");
  assert.deepEqual(stickerIds(panel.get("drawer")), ["wave"]);
});

test("text suggestions wait for composition and stage a removable sticker without sending the draft", async t => {
  const panel = await openPanel("A", { stickers });
  t.after(panel.teardown);
  const suggestions = panel.get("sticker-suggestions");
  const text = "想和大家打个招呼";
  enterText(panel.input, text, { isComposing: true });
  assert.equal(suggestions.hidden, true);
  panel.input.dispatch("compositionend");
  assert.deepEqual(stickerIds(suggestions), ["wave"]);
  suggestions.firstElementChild.click();
  assert.equal(panel.input.value, text);
  assert.equal(panel.writes().length, 0);
  assert.equal(suggestions.hidden, true);
  const remove = panel.get("attachment-list").querySelector("button");
  assert.equal(remove.getAttribute("aria-label"), "移除 宇航员挥手");
  remove.click();
  assert.deepEqual(stickerIds(suggestions), ["wave"]);
  suggestions.firstElementChild.click();
  panel.input.dispatch("keydown", { key: "Enter" });
  await tick();
  assert.ok(panel.history.get("A").some(row => row.text === text));
  const queued = panel.get("messages").children.find(row => row.dataset.id.startsWith("local-queued-"));
  assert.ok(queued?.querySelector("img"));

  enterText(panel.input, "This signalman is on duty");
  assert.equal(suggestions.hidden, true);
  enterText(panel.input, "A signal from orbit");
  assert.deepEqual(stickerIds(suggestions), ["wave"]);
});

function searchResponse(matches, next_offset = null) {
  return { content: [], structuredContent: { matches, next_offset } };
}

test("conversation search debounces input, ignores superseded results and follows the archive filter", async t => {
  const calls = [];
  let resolveOld;
  const old = new Promise(resolve => { resolveOld = resolve; });
  const active = { id: "A", preview: "正在进行的整理", updated_at: "2025-01-01T00:00:00Z" };
  const archived = { id: "B", preview: "归档整理", updated_at: "2025-01-01T00:00:00Z" };
  const panel = await openPanel("A", {
    archivedThreads: ["B"],
    conversationSearch(args) {
      calls.push(structuredClone(args));
      if (args.query === "旧") return searchResponse([{ ...active, preview: "过期结果" }]);
      if (args.query === "失败") return { isError: true, content: [{ type: "text", text: "offline" }] };
      return searchResponse(args.query === "整理" ? [args.archived ? archived : active] : []);
    },
    beforeResponse: ({ params }) => params?.name === "chat_search_conversations" && params.arguments.query === "旧" ? old : undefined,
  });
  t.after(panel.teardown);
  panel.get("conversations").click();
  await tick();
  const field = panel.get("conversation-search");
  const list = panel.get("recent-conversations");
  const status = panel.get("conversation-search-status");
  enterText(field, "过渡");
  enterText(field, "旧");
  await delay(220);
  assert.deepEqual(calls.map(args => args.query), ["旧"]);

  enterText(field, "整理");
  field.dispatch("keydown", { key: "Enter" });
  await delay(10);
  assert.equal(list.querySelector(".conversation-preview").textContent, active.preview);
  resolveOld();
  await tick();
  assert.equal(list.querySelector(".conversation-preview").textContent, active.preview);

  panel.get("archived-conversations").click();
  await delay(220);
  assert.deepEqual(calls.at(-1), { query: "整理", conversation_id: "A", archived: true, offset: 0 });
  assert.equal(list.querySelector(".conversation-preview").textContent, archived.preview);

  enterText(field, "失败");
  field.dispatch("keydown", { key: "Enter" });
  await delay(10);
  assert.match(status.textContent, /无法搜索/);
  enterText(field, "不存在");
  field.dispatch("keydown", { key: "Enter" });
  await delay(10);
  assert.match(status.textContent, /没有匹配/);
  enterText(field, "");
  assert.equal(status.hidden, true);
  assert.equal(list.querySelector("button").dataset.conversationId, "B");
});

test("conversation search can page to a match and locate its message beyond the mounted history", { timeout: 2000 }, async t => {
  const history = Array.from({ length: 106 }, (_, index) => userMessage("b" + index, "message " + index));
  const summary = { id: "B", preview: "工程会话", updated_at: history[0].ts, count: history.length };
  const searchOffsets = [], readCursors = [];
  const { promise: located, resolve: onLocation } = Promise.withResolvers();
  const panel = await openPanel("A", {
    runScript(script, globals, options) {
      const create = globals.document.createElement;
      globals.document.createElement = tag => {
        const element = create(tag);
        element.scrollIntoView = ({ block }) => {
          if (element.dataset.id === "b1" && block === "center") onLocation();
        };
        return element;
      };
      return runInNewContext(script, globals, options);
    },
    onLoad(args) {
      if (args.conversation_id !== "B") return { conversation_id: args.conversation_id, messages: [], threads: [summary] };
      readCursors.push(args.before_id);
      const end = args.before_id ? history.findIndex(row => row.id === args.before_id) : history.length;
      const start = Math.max(0, end - args.limit);
      return { conversation_id: "B", messages: history.slice(start, end), has_older: start > 0 };
    },
    conversationSearch({ offset }) {
      searchOffsets.push(offset);
      return offset ? searchResponse([{ ...summary, message_id: "b1", message_ts: history[1].ts, excerpt: "message 1" }])
        : searchResponse([summary], 1);
    },
  });
  t.after(panel.teardown);
  panel.get("conversations").click();
  const field = panel.get("conversation-search");
  enterText(field, "工程");
  field.dispatch("keydown", { key: "Enter" });
  await delay(10);
  const list = panel.get("recent-conversations");
  assert.equal(list.firstElementChild.dataset.conversationId, "B");
  list.lastElementChild.click();
  await tick();
  assert.deepEqual(searchOffsets, [0, 1]);
  const result = list.lastElementChild;
  assert.equal(result.querySelector(".conversation-excerpt").textContent, "message 1");
  list.dispatch("click", { target: result });
  await located;
  assert.equal(panel.get("conversation-panel").hidden, true);
  assert.ok(readCursors.some(Boolean));
  assert.equal(panel.messageRow("b1").dataset.messageHighlight, "true");
});
