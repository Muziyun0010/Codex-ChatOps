import fileIcons from "./file-icons.json";
import { t } from "./i18n.js";

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function button(className, text) {
  const node = element("button", className, text);
  node.type = "button";
  return node;
}

function counts({ added, removed }) {
  const node = element("span", "diff-counts");
  node.setAttribute("aria-label", t("diff.countsAria", { added, removed }));
  node.append(element("span", "diff-plus", "+" + added), element("span", "diff-minus", "−" + removed));
  return node;
}

function markChangedWords(code, tokens, kept) {
  const parts = [];
  for (let end = 0; end < tokens.length;) {
    const start = end++;
    while (end < tokens.length && kept[end] === kept[start]) end++;
    const text = tokens.slice(start, end).join("");
    parts.push(kept[start] ? text : element("span", "diff-word", text));
  }
  code.replaceChildren(...parts);
}

function highlightReplacement(before, after) {
  if (before.textContent === after.textContent) return;
  const words = /[\p{L}\p{M}\p{N}_$]+|\s+|[^\s]/gu;
  const left = before.textContent.match(words) ?? [];
  const right = after.textContent.match(words) ?? [];
  const stride = right.length + 1;
  // Keep very long generated lines cheap. The whole line already carries its change colour.
  if (!left.length || !right.length || (left.length + 1) * stride > 16384) return;
  const common = new Uint16Array((left.length + 1) * stride);
  for (let i = left.length - 1; i >= 0; i--) {
    for (let j = right.length - 1; j >= 0; j--) {
      const at = i * stride + j;
      common[at] = left[i] === right[j] ? 1 + common[at + stride + 1] : Math.max(common[at + stride], common[at + 1]);
    }
  }
  const keepLeft = new Uint8Array(left.length), keepRight = new Uint8Array(right.length);
  let sharedWord = false;
  for (let i = 0, j = 0; i < left.length && j < right.length;) {
    const at = i * stride + j;
    if (left[i] === right[j]) {
      sharedWord ||= /[\p{L}\p{N}_$]/u.test(left[i]);
      keepLeft[i++] = 1;
      keepRight[j++] = 1;
    } else if (common[at + stride] >= common[at + 1]) i++;
    else j++;
  }
  if (sharedWord) {
    markChangedWords(before, left, keepLeft);
    markChangedWords(after, right, keepRight);
  }
}

function paintLines(container, text, state, more) {
  if (!state) {
    container.replaceChildren();
    state = { oldLine: 1, newLine: 1, removed: [], added: [], paired: 0, tail: "", preview: null };
  }
  state.preview?.remove();
  state.preview = null;
  const lines = (state.tail + text).split(/\r?\n/);
  state.tail = more ? lines.pop() : "";
  if (!more && lines.at(-1) === "") lines.pop();
  const nodes = [];

  function endGroup() {
    state.removed.length = state.added.length = state.paired = 0;
  }

  function makeLine(line, partial) {
    const mark = line[0];
    const kind = { "+": "add", "-": "remove", " ": "context" }[mark];
    if (!kind) return element("div", "diff-meta", line);
    const row = element("div", "diff-line diff-" + kind);
    const source = element("code", "diff-source", line.slice(1));
    row.append(element("span", "diff-number", String(mark === "-" ? state.oldLine : state.newLine)), source);
    if (kind !== "context") {
      row.setAttribute("role", "group");
      row.setAttribute("aria-label", kind === "add" ? t("diff.lineAdd") : t("diff.lineRemove"));
    }
    if (partial) return row;
    if (mark !== "+") state.oldLine++;
    if (mark !== "-") state.newLine++;
    if (kind === "context") endGroup();
    else {
      (kind === "add" ? state.added : state.removed).push(source);
      if (state.paired < Math.min(state.removed.length, state.added.length)) {
        const i = state.paired++;
        highlightReplacement(state.removed[i], state.added[i]);
      }
    }
    return row;
  }

  for (const line of lines) {
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      endGroup();
      const start = Number(hunk[3]) + (hunk[4] === "0" ? 1 : 0);
      if (start > state.newLine) nodes.push(element("div", "diff-gap", t("diff.gap", { count: start - state.newLine })));
      state.oldLine = Number(hunk[1]) + (hunk[2] === "0" ? 1 : 0);
      state.newLine = start;
    } else nodes.push(makeLine(line, false));
  }
  // A 16K transport cut can split even a single line. Show it while awaiting its continuation.
  if (state.tail) nodes.push(state.preview = makeLine(state.tail, true));
  if (!more) endGroup();
  container.append(...nodes);
  return state;
}

const kindLabel = kind => ({
  add: t("diff.kind.add"),
  delete: t("diff.kind.delete"),
  rename: t("diff.kind.rename"),
  copy: t("diff.kind.copy"),
}[kind] || "");
const noLines = file => file.binary ? t("diff.noLinesBinary") : t("diff.noLinesEmpty");

const iconNames = new Map(Object.entries(fileIcons.names));
const iconExtensions = new Map(Object.entries(fileIcons.extensions));

function fileTypeIcon(basename) {
  const name = basename.toLowerCase();
  let token = iconNames.get(name);
  for (let dot = name.indexOf("."); !token && dot >= 0; dot = name.indexOf(".", dot + 1)) {
    token = iconExtensions.get(name.slice(dot + 1));
  }
  token ??= "default";
  const icon = element("span", "diff-file-type");
  icon.setAttribute("aria-hidden", "true");
  icon.style.color = fileIcons.palette[fileIcons.tones[token]] || "var(--muted)";
  icon.innerHTML = `<svg viewBox="0 0 16 16" focusable="false"><use href="#file-tree-builtin-${token}"></use></svg>`;
  return icon;
}

export function createCodexDiffView({ callTool, showDialogAt, closeDialog, refresh }) {
  const dialog = document.getElementById("diff-dialog");
  const title = document.getElementById("diff-title");
  const totals = document.getElementById("diff-totals");
  const code = document.getElementById("diff-code");
  const note = document.getElementById("diff-note");
  const retry = document.getElementById("diff-retry");
  const cards = new Map();
  let reader;

  function updateScrollEdges() {
    const visible = dialog.open && code.clientHeight > 0;
    const remaining = code.scrollHeight - code.clientHeight - code.scrollTop;
    const hasNextPage = reader?.next != null;
    const fadeDistance = Math.min(90, Math.max(24, code.clientHeight * .24));
    function strength(distance) {
      if (!visible) return "0";
      const t = Math.min(1, Math.max(0, distance / fadeDistance));
      return (t * t * (3 - 2 * t)).toFixed(3);
    }
    const viewport = code.parentElement;
    const above = strength(code.scrollTop);
    const below = strength(hasNextPage ? fadeDistance : remaining);
    code.style.setProperty("--diff-fade-above", above);
    code.style.setProperty("--diff-fade-below", below);
    viewport?.style.setProperty("--diff-fade-above", above);
    viewport?.style.setProperty("--diff-fade-below", below);
    if (visible && hasNextPage && !reader.request && retry.hidden && remaining < 48) void loadFile(reader, true);
  }
  code.addEventListener("scroll", updateScrollEdges, { passive: true });
  new ResizeObserver(updateScrollEdges).observe(code);

  const current = (card, revision) => cards.get(card.jobId) === card && revision === card.summary.revision;
  function read(card, revision, args, signal) {
    return callTool("chat_codex_diff", { conversation_id: card.conversation, message_id: card.id, revision, ...args },
      { signal }).then(result => result.structuredContent);
  }

  async function loadFile(view, append = false) {
    const { card, file } = view;
    const revision = card.summary.revision;
    view.request?.abort();
    const request = view.request = new AbortController();
    if (!append) view.next = null;
    const offset = append ? view.next : 0;
    retry.hidden = true;
    note.textContent = code.children.length ? "" : t("diff.loading");
    try {
      const page = await read(card, revision, { file: file.path, offset }, request.signal);
      if (reader !== view || request.signal.aborted || !current(card, revision)) return;
      if (page.changed) { view.next = null; refresh(); return; }
      if (page.absent) {
        totals.replaceChildren();
        view.lines = null;
        view.next = null;
        code.replaceChildren();
        note.textContent = t("diff.removedFile");
        return;
      }
      if (page.next != null && page.next <= offset) throw new Error(t("diff.cannotContinue"));
      const top = code.scrollTop, left = code.scrollLeft;
      if (!append) totals.replaceChildren(counts(page.file));
      view.next = page.next;
      view.lines = paintLines(code, page.text, append ? view.lines : null, page.next != null);
      note.textContent = code.children.length || page.text ? "" : noLines(page.file);
      if (!append) {
        code.scrollTop = top;
        code.scrollLeft = left;
      }
    } catch (error) {
      if (reader !== view || request.signal.aborted) return;
      note.textContent = error.message || t("diff.readFailed");
      retry.hidden = false;
    } finally {
      if (reader === view && !request.signal.aborted) {
        view.request = null;
        updateScrollEdges();
      }
    }
  }
  retry.addEventListener("click", () => {
    if (dialog.open && reader) void loadFile(reader, reader.next != null);
  });
  document.getElementById("close-diff").addEventListener("click", () => void closeDialog(dialog));
  dialog.addEventListener("close", () => {
    if (dialog.open) return;
    if (reader) {
      const { card, file, trigger } = reader;
      reader.request?.abort();
      reader = { card, file, trigger };
      if (document.activeElement === document.body && trigger.isConnected) trigger.focus({ preventScroll: true });
    }
    code.replaceChildren();
    updateScrollEdges();
  });

  function openFile(card, file, trigger) {
    reader?.request?.abort();
    reader?.trigger.removeAttribute("aria-current");
    trigger.setAttribute("aria-current", "true");
    reader = { card, file, trigger, next: null, lines: null };
    title.textContent = file.previous_path ? file.previous_path + " → " + file.path : file.path;
    totals.replaceChildren(counts(file));
    code.replaceChildren();
    code.scrollTop = code.scrollLeft = 0;
    showDialogAt(dialog, trigger);
    updateScrollEdges();
    void loadFile(reader);
  }

  function fileRow(card, file) {
    const open = button("diff-open-file");
    open.setAttribute("aria-haspopup", "dialog");
    if (reader?.card === card && reader.file.path === file.path) {
      reader.trigger.removeAttribute("aria-current");
      reader.trigger = open;
      open.setAttribute("aria-current", "true");
    }
    open.addEventListener("click", () => openFile(card, file, open));
    const split = file.path.lastIndexOf("/") + 1;
    const basename = file.path.slice(split);
    const path = element("span", "diff-file-path");
    if (split) {
      const directory = element("span", "diff-directory");
      const name = element("bdi", "", file.path.slice(0, split));
      name.dir = "ltr";
      directory.append(name);
      path.append(directory);
    }
    path.append(element("span", "diff-file-name", basename));
    open.append(fileTypeIcon(basename), path);
    const label = kindLabel(file.kind) || (file.binary ? t("diff.kind.binary") : "");
    const totals = counts(file);
    if (file.kind === "add" || file.kind === "delete") {
      open.dataset.kind = file.kind;
      open.title = label + " · " + file.path;
      open.setAttribute("aria-label", open.title + "，" + totals.getAttribute("aria-label"));
    } else if (label) open.append(element("small", "diff-kind", label));
    open.append(totals);
    return open;
  }

  async function loadNames(card, target) {
    const revision = card.summary.revision;
    card.more.disabled = true;
    try {
      while (card.names.length < target && card.names.length < card.summary.count) {
        const page = await read(card, revision, { offset: card.names.length }, card.request.signal);
        if (!current(card, revision)) return;
        if (page.changed) { refresh(); return; }
        if (!page.files.length) break;
        card.names.push(...page.files);
        card.list.append(...page.files.map(file => fileRow(card, file)));
      }
      card.more.hidden = card.names.length >= card.summary.count;
      card.more.textContent = t("diff.moreFiles");
      card.moreError = false;
    } catch (error) {
      if (current(card, revision)) {
        card.more.textContent = t("diff.retryFiles");
        card.moreError = true;
      }
    } finally {
      if (current(card, revision)) card.more.disabled = false;
    }
  }

  function update(row, conversation, message, summary) {
    const { id, codex: { job_id: jobId } } = message;
    let card = cards.get(jobId);
    if (card?.deferred?.summary.revision > summary.revision) return;
    if (card?.root && (card.summary.revision > summary.revision ||
        (card.root.parentNode === row && card.summary.revision === summary.revision))) return;
    if (row.dataset.parked && (!reader || reader.card !== card)) {
      if (!card) cards.set(jobId, card = {});
      card.deferred = { id, conversation, summary };
      return;
    }
    if (card) delete card.deferred;
    if (!card?.root) {
      const root = element("section", "diff-card");
      const header = button("diff-heading");
      const label = element("span", "diff-heading-title");
      const total = element("span", "diff-total");
      const list = element("div", "diff-files");
      const moreNames = button("diff-more-files", t("diff.moreFiles"));
      header.append(element("span", "diff-chevron", "▸"), label, total);
      header.setAttribute("aria-expanded", "false");
      const body = element("div", "diff-file-list");
      body.hidden = true;
      body.append(list, moreNames);
      root.append(header, body);
      card = { id, jobId, conversation, root, label, total, list, more: moreNames, names: [] };
      cards.set(jobId, card);
      header.addEventListener("click", () => {
        body.hidden = !body.hidden;
        header.setAttribute("aria-expanded", String(!body.hidden));
      });
      moreNames.addEventListener("click", () => void loadNames(card, card.names.length + 1));
    }
    if (!row.dataset.parked && card.root.parentNode !== row) row.insertBefore(card.root, row.querySelector(".row-body").nextElementSibling);
    const shown = card.names.length;
    card.request?.abort();
    card.request = new AbortController();
    card.id = id;
    card.summary = summary;
    card.label.textContent = t("diff.editedCount", { count: summary.count });
    card.total.replaceChildren(counts(summary));
    card.names = [...summary.files];
    card.list.replaceChildren(...card.names.map(file => fileRow(card, file)));
    card.more.hidden = card.names.length >= summary.count;
    card.more.textContent = t("diff.moreFiles");
    card.moreError = false;
    card.more.disabled = false;
    if (shown > card.names.length) void loadNames(card, shown);
    if (dialog.open && reader?.card === card) void loadFile(reader);
  }

  function reset() {
    reader?.request?.abort();
    reader?.trigger.removeAttribute("aria-current");
    reader = undefined;
    if (dialog.open) dialog.close();
    for (const card of cards.values()) card.request?.abort();
    cards.clear();
  }
  function park(message) {
    const job = message.codex?.job_id, card = cards.get(job);
    if (!card?.root || card.id !== message.id || reader?.card === card ||
        card.root.querySelector(".diff-heading")?.getAttribute("aria-expanded") === "true") return;
    card.request.abort();
    cards.set(job, { deferred: card.deferred ?? { id: card.id, conversation: card.conversation, summary: card.summary } });
  }

  function mount(row, message) {
    const card = cards.get(message.codex?.job_id);
    const latest = card?.deferred ?? card;
    if (latest?.id === message.id) update(row, latest.conversation, message, latest.summary);
  }
  function retranslate() {
    for (const card of cards.values()) {
      if (!card.root || !card.summary) continue;
      card.label.textContent = t("diff.editedCount", { count: card.summary.count });
      card.total.replaceChildren(counts(card.summary));
      card.list.replaceChildren(...card.names.map(file => fileRow(card, file)));
      card.more.textContent = card.moreError ? t("diff.retryFiles") : t("diff.moreFiles");
    }
  }
  return { update, park, mount, reset, retranslate, dialog };
}
