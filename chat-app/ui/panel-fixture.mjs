import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const html = await readFile(new URL("../dist/chat-app.html", import.meta.url), "utf8");
const [scriptTag, script] = html.match(/<script>([\s\S]+)<\/script>/);
const markup = html.slice(0, html.indexOf(scriptTag));
export const tick = () => new Promise(resolve => setImmediate(resolve));

export class Element {
  listeners = new Map();
  attributes = new Map();
  children = [];
  dataset = {};
  style = { setProperty(name, value) { this[name] = value; } };
  classList = { toggle() {}, remove() {}, contains: name => (this.className || "").split(/\s+/).includes(name) };
  value = "";
  #text = "";
  hidden = false;
  disabled = false;
  scrollHeight = 24;

  constructor(tagName = "") {
    this.tagName = tagName;
  }

  get textContent() {
    // Explicit text stubs take precedence; assembled containers expose their child text.
    return this.#text || this.children.map(child => child instanceof Element ? child.textContent : String(child)).join("");
  }

  set textContent(value) {
    this.replaceChildren();
    this.#text = value == null ? "" : String(value);
  }

  addEventListener(type, listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(listener);
  }

  removeEventListener(type, listener) {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type, props = {}) {
    const event = { target: this, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, ...props };
    for (const listener of this.listeners.get(type) ?? []) listener(event);
    return event;
  }

  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, enabled) {
    if (enabled) this.setAttribute(name, "");
    else this.attributes.delete(name);
  }
  append(...children) {
    for (const child of children) {
      if (child instanceof Element) child.parentNode = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) {
    for (const child of this.children) {
      if (child instanceof Element) child.parentNode = null;
    }
    this.children = [];
    this.#text = "";
    this.append(...children);
  }
  insertBefore(child, reference) {
    if (child === reference) return;
    if (child.parentNode) child.remove();
    const index = reference ? this.children.indexOf(reference) : this.children.length;
    child.parentNode = this;
    this.children.splice(index, 0, child);
  }
  compareDocumentPosition(other) {
    const siblings = this.parentNode.children;
    return siblings.indexOf(other) < siblings.indexOf(this) ? 2 : 4;
  }
  remove() {
    const index = this.parentNode.children.indexOf(this);
    if (index >= 0) this.parentNode.children.splice(index, 1);
    this.parentNode = null;
  }
  get lastElementChild() { return this.children.at(-1); }
  get firstElementChild() { return this.children[0]; }
  get previousElementSibling() {
    const siblings = this.parentNode?.children;
    return siblings?.[siblings.indexOf(this) - 1];
  }
  get nextElementSibling() {
    const siblings = this.parentNode?.children;
    return siblings?.[siblings.indexOf(this) + 1];
  }
  get src() { return this.getAttribute("src") ?? ""; }
  set src(value) { this.setAttribute("src", value); }
  querySelector(selector) { return this.querySelectorAll(selector)[0]; }
  querySelectorAll(selector) {
    const match = selector.startsWith(".")
      ? child => child.className?.split(" ").includes(selector.slice(1)) || child.tagName === selector
      : selector === "[data-message-mutation]" ? child => "messageMutation" in child.dataset
      : child => child.tagName === selector;
    return this.children.filter(child => child instanceof Element)
      .flatMap(child => [...(match(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  closest(selector) {
    const selectors = selector.split(/,\s*/);
    for (let node = this; node; node = node.parentNode) {
      if (selectors.some(s => s.startsWith(".") ? node.className?.split(" ").includes(s.slice(1)) : node.tagName === s)) return node;
    }
    return null;
  }
  matches() { return false; }
  contains(element) { return this === element || this.children.some(child => child.contains?.(element)); }
  getBoundingClientRect() {
    if (this.rect) return this.rect;
    if (this.tagName === "canvas" && this.parentNode) {
      const parent = this.parentNode.getBoundingClientRect();
      const top = parent.top + (parseFloat(this.style.top) || 0);
      const left = parent.left + (parseFloat(this.style.left) || 0);
      const width = parseFloat(this.style.width) || parent.width;
      const height = parseFloat(this.style.height) || parent.height;
      return { top, left, width, height, right: left + width, bottom: top + height };
    }
    return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  getContext() { return null; }
  getAnimations() { return []; }
  showModal() { this.open = true; }
  close() { this.open = false; this.dispatch("close"); }
  scrollTo() {}
  scrollIntoView() {}
  focus() { this.focused = true; }
  setSelectionRange(start, end) {
    this.selectionStart = start;
    this.selectionEnd = end;
  }
  click() { this.dispatch("click"); }
}

export function userMessage(id, text, ts = "2025-01-01T00:00:00Z") {
  return { id, sender: "user", text, ts };
}

export async function openPanel(hostConversationId, {
  hostContext, canMessage = true, canImage = false, onLoad, recordGate, initialHistory, stickers, nativePopovers,
  playAudio, pickReference, projects, composerOptions, messageResult, beforeResponse, trajectories = {}, rewindSteps = {}, targetSenderOnline = false,
  codexEvents, codexDiff, codexThreadMessages, nativeContext = false, contextResult, recallResult, createConversation, archivedThreads = [],
  attachmentFiles = new Map(), navigatorLanguage,
  speechParts = {}, speechPlayback = new Map(), conversationSearch, initialProfile, favoriteItems = [], runScript = runInNewContext,
} = {}) {
  const controls = new Map();
  const i18nNodes = [];
  for (const [, tag, before, id, after] of markup.matchAll(/<(\w+)([^<>]*?)\sid="([^"]+)"([^<>]*)>/g)) {
    const element = new Element(tag);
    element.disabled = /\sdisabled(?=\s|$)/.test(before + after);
    element.hidden = /\shidden(?=\s|$)/.test(before + after);
    element.value = (before + after).match(/\svalue="([^"]*)"/)?.[1] ?? "";
    for (const [, name, value] of (before + after).matchAll(/\s(for|type|aria-expanded|cx|cy|data-i18n|data-i18n-placeholder|data-i18n-title|data-i18n-aria-label|data-language)="([^"]+)"/g)) {
      if (name === "data-language") element.dataset.language = value;
      else element.setAttribute(name, value);
    }
    if (tag === "span" || tag === "button" || tag === "h2" || tag === "p" || tag === "label") {
      if (element.hasAttribute("data-i18n") || element.hasAttribute("data-i18n-placeholder")
        || element.hasAttribute("data-i18n-title") || element.hasAttribute("data-i18n-aria-label")) {
        i18nNodes.push(element);
      }
    }
    controls.set(id, element);
  }
  const get = id => controls.get(id);
  const convLabel = new Element("span");
  convLabel.setAttribute("data-i18n", "header.conversations");
  get("conversations").append(convLabel);
  i18nNodes.push(convLabel);
  for (const id of ["lang-auto", "lang-zh", "lang-en"]) {
    const button = get(id);
    if (button) get("language-choices")?.append(button);
  }
  for (const id of ["chat-name", "favorite-profile-filter"]) {
    get(id).textContent = markup.match(new RegExp(`id="${id}"[^>]*>([^<]+)<`))[1];
  }
  function mockNativePopover(element) {
    element.showPopover = ({ source }) => {
      element.source = source;
      element.popoverOpen = true;
    };
    element.hidePopover = () => {
      if (!element.popoverOpen) return;
      element.popoverOpen = false;
      queueMicrotask(() => element.dispatch("toggle", { newState: "closed" }));
    };
    element.matches = selector => selector === ":popover-open" && Boolean(element.popoverOpen);
  }
  if (nativePopovers) {
    for (const id of ["message-menu", "more-menu", "plus-menu", "project-menu", "composer-options"]) {
      mockNativePopover(get(id));
    }
  }
  get("composer-card").append(new Element(".composer-fluid"));
  const document = new Element();
  document._i18nNodes = i18nNodes;
  document.getElementById = get;
  document.createElement = tag => {
    const node = new Element(tag);
    if (nativePopovers && tag === "div") mockNativePopover(node);
    return node;
  };
  document.createElementNS = (_namespace, tag) => document.createElement(tag);
  document.documentElement = new Element("html");
  document.documentElement.clientWidth = 320;
  document.documentElement.clientHeight = 240;
  document.documentElement.rect = { height: 240 };
  document.body = new Element("body");
  const window = new Element();
  window.innerWidth = 320;
  window.navigator = navigatorLanguage ? { language: navigatorLanguage } : {};
  const motion = new Element();
  motion.matches = false;
  window.matchMedia = () => motion;
  const frames = new Map();
  let frameSequence = 0;
  function runFrame(time = 100) {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback(time);
  }
  const sent = [];
  let profile = { sticker_enthusiasm: "medium", language: "auto", ...initialProfile };
  const history = new Map([["A", []], ["B", []], ...Object.entries(initialHistory ?? {})]);
  const deletedThreads = new Set();
  const reactionFeedback = new WeakMap();
  function pendingFeedback(thread, votesOnly = false) {
    return thread.flatMap(row => {
      const reactions = (row.reactions ?? []).filter(item => reactionFeedback.has(item)).flatMap(item => {
        const rule = stickers?.find(sticker => sticker.id === item.sticker_id)?.feedback;
        if (votesOnly && rule?.mode !== "vote") return [];
        return [{ id: reactionFeedback.get(item), sticker_id: item.sticker_id,
          ...(rule?.mode === "vote" && { instruction: rule.instruction }) }];
      });
      return reactions.length ? [{ message: row, reactions }] : [];
    });
  }
  const archivedSet = new Set(archivedThreads);
  function listThreads() {
    return [...history].filter(([, rows]) => !initialHistory || rows.length)
      .map(([id, rows]) => ({ id, preview: rows.at(-1)?.text || id, count: rows.length,
        ...(archivedSet.has(id) && { archived: true }),
        updated_at: rows.at(-1)?.ts || "2025-01-01T00:00:00Z" }))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
  }
  const deliver = data => window.dispatch("message", { source: window.parent, data: { jsonrpc: "2.0", ...data } });
  window.parent = {
    postMessage(message) {
      sent.push(message);
      if (message.id === undefined || !message.method) return;
      const { method, params } = message;
      let result;
      if (method === "ui/initialize") {
        result = {
          protocolVersion: params.protocolVersion,
          hostInfo: { name: "Test Host", version: "1" },
          hostCapabilities: { serverTools: {}, ...(canMessage && { message: canImage ? { image: {} } : {} }),
            ...(nativeContext && { updateModelContext: { text: {} } }) },
          hostContext: hostContext ?? (hostConversationId ? { conversationId: hostConversationId } : {}),
        };
      } else if (method === "tools/call") {
        const args = params.arguments;
        let structuredContent;
        switch (params.name) {
          case "chat_create_conversation":
            structuredContent = createConversation(args);
            break;
          case "chat_archive_conversation":
            if (args.archived) archivedSet.add(args.conversation_id);
            else archivedSet.delete(args.conversation_id);
            structuredContent = { conversation_id: args.conversation_id, archived: Boolean(args.archived) };
            break;
          case "chat_delete_conversation":
            history.delete(args.conversation_id);
            deletedThreads.add(args.conversation_id);
            structuredContent = { conversation_id: args.conversation_id };
            break;
          case "chat_sender_settings":
            structuredContent = { enabled: targetSenderOnline, online: targetSenderOnline };
            break;
          case "chatops_codex":
            structuredContent = { job_id: args.job_id };
            break;
          case "chat_codex_events":
            structuredContent = codexEvents(args);
            break;
          case "chat_codex_diff":
            structuredContent = codexDiff(args);
            break;
          case "chat_codex_thread_messages":
            result = codexThreadMessages?.(args) ?? { content: [], structuredContent: { messages: [] } };
            break;
          case "chat_recall_message":
            result = recallResult(args);
            break;
          case "chat_codex_feedback":
          case "chat_codex_answer":
            structuredContent = {};
            break;
          case "chat_search_conversations":
            result = conversationSearch(args);
            break;
          case "chat_load_state":
            structuredContent = onLoad?.(args) ?? {
              conversation_id: args.conversation_id,
              ...(deletedThreads.has(args.conversation_id) && { conversation_status: "deleted" }),
              messages: [...(history.get(args.conversation_id) ?? [])],
              closed_satellite_threads: (history.get(args.conversation_id) ?? []).filter(row => row.codex?.satellite_closed).map(row => row.codex.thread_id),
              ...(args.include_votes && { pending_votes: pendingFeedback(history.get(args.conversation_id) ?? [], true) }),
              has_older: false,
              target_sender_online: targetSenderOnline,
              target_sender_enabled: targetSenderOnline,
              stickers,
              ...(args.include_threads && { threads: listThreads() }),
            };
            if (!args.before_id) structuredContent.host_trajectory_id = trajectories[args.conversation_id || structuredContent.panel_conversation_id];
            if (!args.before_id && args.conversation_id in rewindSteps) structuredContent.host_rewind_step = rewindSteps[args.conversation_id];
            break;
          case "chat_record_user_msg": {
            const thread = history.get(args.conversation_id) ?? [];
            const recorded = Array.from(args.messages ?? [args], entry => {
              const attachments = Array.from(entry.images ?? [], ({ id, name, mimeType, data, include_path }) => {
                const attachmentId = id + "." + mimeType.split("/")[1];
                attachmentFiles.set(attachmentId, Buffer.from(data, "base64"));
                return { id: attachmentId, name, mimeType,
                  path: "C:\\plugin-data\\attachments\\" + attachmentId,
                  include_path: args.dispatch || !args.conversation_id || include_path };
              });
              return {
                id: args.messages ? entry.message_id : String(message.id),
                sender: "user", ts: new Date().toISOString(), text: entry.text, sticker_id: entry.sticker_id,
                ...(attachments.length && { attachments }),
                ...(args.dispatch && { delivery: "queued" }),
              };
            });
            const pending_reactions = pendingFeedback(thread);
            if (args.conversation_id) thread.push(...recorded);
            structuredContent = {
              conversation_id: args.conversation_id, pending_reactions,
              host_trajectory_id: args.dispatch ? undefined : trajectories[args.conversation_id],
              ...(args.messages ? { messages: recorded } : recorded[0]),
            };
            break;
          }
          case "chat_get_attachment": {
            const file = attachmentFiles.get(args.attachment_id);
            assert.ok(file);
            const chunkEnd = Math.min(args.offset + 480 * 1024, file.length);
            structuredContent = { data: file.subarray(args.offset, chunkEnd).toString("base64"),
              next_offset: chunkEnd === file.length ? null : chunkEnd };
            break;
          }
          case "chat_clear_history":
            history.set(args.conversation_id, []);
            structuredContent = { conversation_id: args.conversation_id, cleared_at: new Date().toISOString() };
            break;
          case "chat_pick_reference":
            assert.ok(pickReference);
            Promise.resolve(pickReference(args.kind)).then(path => deliver({
              id: message.id,
              result: { content: [], structuredContent: { path } },
            }));
            return;
          case "chat_list_projects":
            if (!projects) {
              queueMicrotask(() => deliver({ id: message.id, result: {
                isError: true, content: [{ type: "text", text: "Unknown tool: chat_list_projects" }],
              } }));
              return;
            }
            structuredContent = { projects };
            break;
          case "chat_composer_options": {
            const entries = composerOptions?.(args) ?? [];
            if (entries.isError) result = entries;
            else structuredContent = Array.isArray(entries) ? { options: entries } : entries;
            break;
          }
          case "chat_react_msg": {
            const row = history.get(args.conversation_id)?.find(item => item.id === args.message_id);
            assert(row, "a reaction must identify a row in the named conversation");
            const reactions = row.reactions ?? [];
            const current = reactions.find(item => item.sticker_id === args.sticker_id);
            const removed = reactions.filter(item => item.sticker_id !== args.sticker_id);
            const mine = current && (!current.assistant || current.count === 2);
            const active = args.active ?? !mine;
            if (active || current?.assistant) {
              const reaction = current?.assistant ? { ...current, count: active ? 2 : 1 }
                : { sticker_id: args.sticker_id, count: 1 };
              if (active) reactionFeedback.set(reaction, reactionFeedback.get(current) ?? String(message.id));
              removed.push(reaction);
            }
            row.reactions = removed;
            structuredContent = { conversation_id: args.conversation_id, message_id: row.id, reactions: row.reactions };
            break;
          }
          case "chat_ack_reactions":
            for (const row of history.get(args.conversation_id) ?? []) {
              for (const reaction of row.reactions ?? []) {
                if (args.reaction_ids.includes(reactionFeedback.get(reaction))) reactionFeedback.delete(reaction);
              }
            }
            structuredContent = { conversation_id: args.conversation_id };
            break;
          case "chat_profile":
            profile = { ...profile, ...args };
            structuredContent = profile;
            break;
          case "chat_list_favorites":
            structuredContent = { favorites: favoriteItems };
            break;
          case "chat_update_favorites": {
            const change = args.change || {};
            if (change.action === "add") {
              let added_count = 0;
              for (const item of change.items || []) {
                if (!favoriteItems.some(entry => entry.id === item.id)) {
                  favoriteItems.push({ ...item, saved_at: new Date().toISOString(), note: item.note || "" });
                  added_count++;
                }
              }
              structuredContent = { favorites: favoriteItems, added_count };
            } else if (change.action === "remove") {
              const ids = new Set(change.ids || []);
              favoriteItems = favoriteItems.filter(item => !ids.has(item.id));
              structuredContent = { favorites: favoriteItems };
            } else if (change.action === "note") {
              const target = favoriteItems.find(item => item.id === change.favorite_id);
              if (target) target.note = change.note || "";
              structuredContent = { favorites: favoriteItems };
            }
            break;
          }
          case "chat_claim_playback":
            structuredContent = { animate: false };
            break;
          case "chat_prepare_voice":
            assert.ok(playAudio);
            break;
          case "chat_get_speech":
          case "chat_speech_playback": {
            assert.ok(playAudio);
            const thread = history.get(args.conversation_id) ?? [];
            const index = thread.findIndex(row => row.id === args.message_id);
            const row = thread[index];
            const progress = row?.speech_part ?? null;
            const next = args.part + 1 < (speechParts[args.message_id] ?? 1) ? args.part + 1 : null;
            const owner = speechPlayback.get(args.conversation_id);
            structuredContent = { next_part: progress };
            if (params.name === "chat_get_speech") {
              const playing = args.part === progress && owner?.message_id === args.message_id;
              if (progress !== null && args.part >= progress && !playing) {
                structuredContent = { audio: "AA==", next_part: next };
              }
            } else if (args.action === "start") {
              assert.ok(args.duration > 0);
              structuredContent.granted = progress === args.part && !owner;
              if (structuredContent.granted) speechPlayback.set(args.conversation_id, args);
            } else if (progress === args.part && owner?.playback_id === args.playback_id) {
              speechPlayback.delete(args.conversation_id);
              if (args.action !== "cancel") {
                structuredContent.next_part = args.action === "finish" ? next : null;
                thread[index] = { ...row, speech_part: structuredContent.next_part };
              }
            }
            break;
          }
          default:
            assert.fail(`Unexpected server tool: ${params.name}`);
        }
        result ??= { content: [], structuredContent };
      } else if (method === "ui/update-model-context") {
        assert.ok(nativeContext);
        result = contextResult?.(params) ?? {};
      } else {
        assert.equal(method, "ui/message");
        result = messageResult?.(params) ?? {};
      }
      const respond = () => deliver({ id: message.id, result });
      const gate = beforeResponse?.(message) ?? (params?.name === "chat_record_user_msg" ? recordGate : undefined);
      if (gate) gate.then(respond);
      else queueMicrotask(respond);
    },
  };
  runScript(script, {
    window, document, Node: { DOCUMENT_POSITION_PRECEDING: 2 }, AbortController, AbortSignal, URL, File, TextEncoder, TextDecoder, atob, btoa, performance,
    AudioContext: playAudio && class {
      state = "running";
      async resume() {}
      async decodeAudioData() { return { duration: 1 }; }
      createBufferSource() {
        return { connect() {}, disconnect() {}, start() { playAudio(() => this.onended()); },
          stop() { this.onended(); } };
      }
    },
    IntersectionObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target) {
        if (target.dataset.attachmentId) {
          queueMicrotask(() => this.callback([{ target, isIntersecting: true }]));
        }
      }
      unobserve() {}
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame(callback) {
      frames.set(++frameSequence, callback);
      return frameSequence;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
    setTimeout: (...args) => setTimeout(...args).unref(),
    clearTimeout,
    console: { debug() {}, warn: console.warn, error: console.error },
  }, { filename: "dist/chat-app.html", displayErrors: false });
  await tick();
  assert(sent.some(message => message.method === "ui/notifications/initialized"));

  async function select(id, listId = "recent-conversations") {
    if (listId === "recent-conversations") {
      get("conversations").dispatch("click");
      await tick();
    }
    const list = get(listId);
    const card = list.querySelectorAll("button").find(button => button.dataset.conversationId === id);
    assert(card, `Missing conversation card ${id}`);
    list.dispatch("click", { target: card });
    await tick();
    assert(sent.some(message => message.params?.name === "chat_load_state"
      && message.params.arguments.conversation_id === id));
  }

  const input = get("input");
  function typeAndEnter(text) {
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    input.dispatch("input");
    return input.dispatch("keydown", { key: "Enter" });
  }
  async function returnToHost() {
    get("conversations").dispatch("click");
    await tick();
    get("current-conversation").dispatch("click");
    await tick();
  }
  async function notify(name, params) {
    deliver({ method: "ui/notifications/" + name, params });
    await tick();
  }
  const teardown = () => deliver({ id: "teardown", method: "ui/resource-teardown", params: {} });
  const writes = () => sent.filter(m => m.params?.name === "chat_record_user_msg")
    .map(m => m.params.arguments.conversation_id);
  const deliveries = () => sent.filter(m => m.method === "ui/message").map(m => m.params.content[0].text);
  const rowIds = () => get("messages").children.map(row => row.dataset.id);
  const messageRow = id => get("messages").children.find(row => row.dataset.id === id);
  const messageBody = id => messageRow(id).querySelector(".row-body");
  const messageBubble = id => messageBody(id).querySelector(".bubble");
  const messageActions = id => messageBody(id).querySelector(".message-tools").children[0];
  function beginFilePick() {
    const plus = get("plus-menu-btn");
    const picker = get("attachment-files");
    assert.equal(plus.tagName, "button");
    assert.equal(picker.getAttribute("type"), "file");
    assert.equal(picker.disabled, false);
    plus.click();
    assert.equal(plus.getAttribute("aria-expanded"), "true");
    get("attach-file").click();
    assert.equal(plus.getAttribute("aria-expanded"), "false");
  }
  function finishFilePick(...files) {
    const picker = get("attachment-files");
    picker.files = files;
    picker.dispatch("change");
  }
  function attachFiles(...files) {
    beginFilePick();
    finishFilePick(...files);
  }
  return { get, input, sent, history, attachmentFiles, select, typeAndEnter, returnToHost, notify, teardown, writes, deliveries, rowIds,
    messageBubble, messageActions, messageBody, messageRow, attachFiles, beginFilePick, finishFilePick,
    runFrame };
}
