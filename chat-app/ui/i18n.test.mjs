import assert from "node:assert/strict";
import test from "node:test";
import { openPanel, tick, userMessage } from "./panel-fixture.mjs";

test("auto-detects English UI from navigator.language", async () => {
  const panel = await openPanel("A", {
    navigatorLanguage: "en-US",
    targetSenderOnline: true,
    initialHistory: {
      A: [userMessage("u1", "Hello there")],
      B: [userMessage("b1", "Archived note")],
    },
  });
  const { get } = panel;

  assert.equal(get("chat-name").textContent, "Partner");
  assert.equal(get("conversations").textContent, "Conversations");
  assert.equal(get("archived-conversations").textContent, "Archived");
  assert.equal(get("open-settings").textContent, "Settings");
  assert.match(get("input").placeholder, /^Message Partner/);
  assert.equal(get("presence").textContent, "Online · Current chat");

  get("conversations").click();
  await tick();
  const archiveBtn = get("recent-conversations").querySelectorAll("button")
    .find(button => button.dataset.archiveConversationId === "B");
  const deleteBtn = get("recent-conversations").querySelectorAll("button")
    .find(button => button.dataset.deleteConversationId === "B");
  assert.match(archiveBtn.getAttribute("aria-label"), /^Archive conversation /);
  assert.match(deleteBtn.getAttribute("aria-label"), /^Delete conversation /);
});

test("settings language toggle persists preference and translates UI live", async () => {
  const panel = await openPanel("A", {
    targetSenderOnline: true,
    initialHistory: { A: [userMessage("u1", "你好")] },
  });
  const { get } = panel;

  assert.equal(get("chat-name").textContent, "搭档");
  assert.equal(get("conversations").textContent, "会话");

  get("open-settings").click();
  await tick();
  assert.equal(get("settings-dialog").open, true);
  assert.equal(get("lang-auto").getAttribute("aria-pressed"), "true");

  get("language-choices").dispatch("click", { target: get("lang-en") });
  await tick();
  assert.equal(get("chat-name").textContent, "Partner");
  assert.equal(get("conversations").textContent, "Conversations");
  assert.equal(get("archived-conversations").textContent, "Archived");
  assert.equal(get("settings-title").textContent, "Settings");
  assert.equal(get("lang-en").getAttribute("aria-pressed"), "true");
  assert.deepEqual(
    panel.sent.filter(msg => msg.params?.name === "chat_profile" && msg.params.arguments?.language)
      .map(msg => ({ ...msg.params.arguments })),
    [{ language: "en" }],
  );

  get("language-choices").dispatch("click", { target: get("lang-zh") });
  await tick();
  assert.equal(get("chat-name").textContent, "搭档");
  assert.equal(get("conversations").textContent, "会话");
  assert.equal(get("settings-title").textContent, "插件设置");
});

test("favorite toggle adds and removes cleanly in English UI", async () => {
  const panel = await openPanel("A", {
    navigatorLanguage: "en-US",
    targetSenderOnline: true,
    initialHistory: { A: [userMessage("u1", "Save me")] },
  });
  const { get } = panel;
  const row = get("messages").children[0];
  row.querySelector(".bubble").dispatch("contextmenu", { clientX: 20, clientY: 20 });
  assert.equal(get("favorite-message").textContent, "Favorite");
  assert.equal(get("favorite-message").dataset.favorited, "false");

  get("favorite-message").click();
  await tick();
  assert.match(get("message-action-status").textContent, /Added to favorites/);

  row.querySelector(".bubble").dispatch("contextmenu", { clientX: 20, clientY: 20 });
  assert.equal(get("favorite-message").textContent, "Unfavorite");
  assert.equal(get("favorite-message").dataset.favorited, "true");

  get("favorite-message").click();
  await tick();
  assert.match(get("message-action-status").textContent, /Removed favorite/);
});
