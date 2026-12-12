import { App, applyDocumentTheme, applyHostStyleVariables } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { version } from "../../plugin.json";
import { createCodexDiffView } from "./codex-diff.js";
import { attachComposerFluid, attachThreadField, attachCodexPearlRenderer } from "./chat-effects.js";
import { attachProfileParallax } from "./profile-parallax.js";
import { attachBubbleFoilInspect, shapeMessageTools } from "./message-interaction.js";
import { historyPageSize, capturePrependAnchor, historyWindow, attachSmoothWheelScroll } from "./history-scroll.js";
import { attachVoiceWaves } from "./voice-waves.js";
import { CODEX_AVATAR_SVG, createStatusEmblem, flushDeferredEmblem, setStatusEmblem } from "./status-emblem.js";
import {
  t, getLanguagePref, getLocale, setLanguagePref, applyDomTranslations,
  formatMessageClock, formatMessageDay, formatArchiveClock, formatArchiveDay,
} from "./i18n.js";

const app = new App({ name: "Codex ChatOps", version }, {});
const threadShell = document.getElementById("thread-shell");
const thread = document.getElementById("thread");
const threadDepth = document.getElementById("thread-depth");
const threadField = document.getElementById("thread-field");
const voiceWaveCanvas = document.getElementById("voice-wave-canvas");
const auroraCanvas = document.getElementById("aurora-canvas");
const messages = document.getElementById("messages");
const turnNavigation = document.getElementById("turn-navigation");
const turnPrevBtn = document.getElementById("turn-prev");
const turnNextBtn = document.getElementById("turn-next");
const turnMarks = document.getElementById("turn-marks");
const turnPreview = document.getElementById("turn-preview");
const empty = document.getElementById("empty");
const typingIndicator = document.getElementById("typing-indicator");
const presence = document.getElementById("presence");
const presenceLabel = document.getElementById("presence-label");
const presenceLive = document.getElementById("presence-live");
function setHeaderPresence(state, text) {
  const hidden = value => ["online", "history", "preview"].includes(value);
  if (!hidden(state) && presenceLabel.textContent !== text) {
    presence.querySelector(".is-outgoing")?.remove();
    for (const animation of presenceLabel.getAnimations?.() ?? []) animation.cancel();
    if (!hidden(presence.dataset.state) && typeof presenceLabel.animate === "function" &&
        !globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
      const outgoing = presenceLabel.cloneNode(true);
      outgoing.removeAttribute("id");
      outgoing.classList.add("is-outgoing");
      presence.append(outgoing);
      const timing = { duration: 180, easing: getComputedStyle(presence).getPropertyValue("--ease-out").trim() || "ease-out" };
      const exit = outgoing.animate({ opacity: [1, 0], transform: ["translateY(0)", "translateY(-3px)"] }, timing);
      exit.finished.then(() => outgoing.remove(), () => outgoing.remove());
      presenceLabel.animate({ opacity: [0, 1], transform: ["translateY(3px)", "translateY(0)"] }, timing);
    }
    presenceLabel.textContent = text;
  }
  presence.dataset.state = state;
  if (presenceLive.textContent !== text) presenceLive.textContent = text;
}
const avatarStatus = document.getElementById("avatar-status");
const conversationsButton = document.getElementById("conversations");
const conversationPanel = document.getElementById("conversation-panel");
const conversationSearch = document.getElementById("conversation-search");
const conversationSearchStatus = document.getElementById("conversation-search-status");
const recentConversations = document.getElementById("recent-conversations");
const newConversationButton = document.getElementById("new-conversation");
const activeConversationsTab = document.getElementById("active-conversations-tab");
const conversationsCloseButton = document.getElementById("conversations-close");
const archivedConversationsButton = document.getElementById("archived-conversations");
const menuAvatar = document.getElementById("menu-avatar");
const menuPartner = document.getElementById("menu-partner");
const listTelemetry = document.getElementById("list-telemetry");
let favoritesReturnToList = false;
const favoritesButton = document.getElementById("favorites-btn");
const favoritesPanel = document.getElementById("favorites-panel");
const favoritesCount = document.getElementById("favorites-count");
const favoritesSearch = document.getElementById("favorites-search");
const favoritesFilters = document.getElementById("favorites-filters");
const favoriteProfileFilter = document.getElementById("favorite-profile-filter");
const favoritesList = document.getElementById("favorites-list");
const favoritesStatus = document.getElementById("favorites-status");
const favoritesExportAll = document.getElementById("favorites-export-all");
const moreButton = document.getElementById("more-menu-btn");
const moreMenu = document.getElementById("more-menu");
const codexDialog = document.getElementById("codex-dialog");
const codexFailureReason = document.getElementById("codex-failure-reason");
const codexErrorLine = document.getElementById("codex-error");
const codexLog = document.getElementById("codex-log");
const codexLogState = document.getElementById("codex-log-state");
const codexRetry = document.getElementById("codex-retry");
let codexView;
const diffView = createCodexDiffView({ callTool, showDialogAt, closeDialog, refresh: () => void loadState() });
let diffCursor;
let stateRevision;
let historyBefore = "", preloadQueued = false;
const clearButton = document.getElementById("clear");
const voiceButton = document.getElementById("voice");
const voiceStatus = document.getElementById("voice-status");
const avatarButton = document.getElementById("assistant-avatar-btn");
const headerAvatar = document.getElementById("assistant-avatar-src");
const satellites = document.getElementById("thread-satellites");
const childThread = document.getElementById("child-thread");
const childThreadShell = document.getElementById("child-thread-shell");
const childThreadDepth = document.getElementById("child-thread-depth");
const childThreadScroll = document.getElementById("child-thread-scroll");
const childThreadAvatar = document.getElementById("child-thread-avatar");
const childThreadState = document.getElementById("child-thread-state");
const childThreadStatus = document.getElementById("child-thread-status");
const childThreadRetry = document.getElementById("child-thread-retry");
const childThreadMessages = document.getElementById("child-thread-messages");
let childThreadRequest;
let childThreadWheel, childFieldController;
const chatName = document.getElementById("chat-name");
const defaultName = () => t("brand.defaultName");
let savedProfileName = "";
let savedProfileAvatar = "";
const defaultAvatar = headerAvatar.src;
typingIndicator.querySelector("img")?.setAttribute("src", defaultAvatar);
const clearDialog = document.getElementById("clear-dialog");
const deleteConversationDialog = document.getElementById("delete-conversation-dialog");
const confirmDeleteConversation = document.getElementById("confirm-delete-conversation");
const previewDialog = document.getElementById("preview-dialog");
const previewImg = document.getElementById("preview-img");
const previewCaption = document.getElementById("preview-caption");
const editProfileButton = document.getElementById("edit-profile");
const settingsButton = document.getElementById("open-settings");
const settingsDialog = document.getElementById("settings-dialog");
const settingsTabs = [...document.querySelectorAll("#settings-tabs [role=tab]")];
const languageChoices = document.getElementById("language-choices");
const senderToggle = document.getElementById("sender-enabled");
const senderStatus = document.getElementById("sender-status");
const senderLogs = document.getElementById("sender-logs");
const senderError = document.getElementById("sender-error");
const workflowSettings = document.getElementById("workflow-settings");
const workflowFields = document.getElementById("workflow-settings-fields");
const workflowExpand = document.getElementById("workflow-expand");
const workflowSave = document.getElementById("workflow-save");
const workflowRestore = document.getElementById("workflow-restore");
const workflowUndo = document.getElementById("workflow-undo");
const workflowContextLimit = document.getElementById("workflow-context-limit");
const workflowInstruction = document.getElementById("workflow-instruction");
const workflowStatus = document.getElementById("workflow-status");
let workflowDefault = "";
let workflowBusy = false;
const runtimeSettings = document.getElementById("runtime-settings");
const runtimeFields = document.getElementById("runtime-settings-fields");
const runtimeCodexExe = document.getElementById("runtime-codex-exe");
const runtimeSave = document.getElementById("runtime-save");
const runtimeProbe = document.getElementById("runtime-codex-probe");
const runtimeModels = document.getElementById("runtime-models");
const runtimeLogin = document.getElementById("runtime-login");
const runtimeStatus = document.getElementById("runtime-status");
const runtimeSetupCommand = document.getElementById("runtime-setup-command");
let runtimeBusy = false;
const senderSettingsShortcut = document.getElementById("sender-settings-shortcut");
const profileDialog = document.getElementById("profile-dialog");
const overlayDialogs = [profileDialog, settingsDialog, previewDialog, clearDialog, deleteConversationDialog,
  codexDialog, document.getElementById("diff-dialog")].filter(Boolean);
function panelCovered(port = thread) {
  return overlayDialogs.some(dialog => dialog.open) || Boolean(childThread.open) !== (port === childThreadScroll);
}
function onPanelReveal(callback, options) {
  for (const dialog of [childThread, ...overlayDialogs]) dialog.addEventListener("close", callback, options);
}
for (const dialog of [childThread, ...overlayDialogs]) {
  const sync = () => document.body.toggleAttribute("data-chat-covered", panelCovered());
  dialog.addEventListener("toggle", sync);
  dialog.addEventListener("close", sync);
}
const profileFields = document.getElementById("profile-fields");
const profileName = document.getElementById("profile-name");
const profilePersona = document.getElementById("profile-persona");
const profileSpeechRate = document.getElementById("profile-speech-rate");
const profileAutoSearchStickers = document.getElementById("profile-auto-search-stickers");
const profileSpeechRateValue = document.getElementById("profile-speech-rate-value");
const profileSpeechSlider = document.getElementById("profile-speech-slider");
const enthusiasmOptions = ["low", "medium", "high"].map(key => document.getElementById("enthusiasm-" + key));
const profileThumbnail = document.getElementById("profile-thumbnail");
const chooseProfileAvatar = document.getElementById("choose-profile-avatar");
const profileFile = document.getElementById("profile-file");
const resetProfileAvatar = document.getElementById("reset-profile-avatar");
const profileBackground = document.getElementById("profile-background-image");
const profileBackgroundFile = document.getElementById("profile-background-file");
const resetProfileBackground = document.getElementById("reset-profile-background");
const profileError = document.getElementById("profile-error");
const composerCard = document.getElementById("composer-card");
const input = document.getElementById("input");
const sendButton = document.getElementById("send");
const stickersButton = document.getElementById("stickers");
const stickerSheet = document.getElementById("sticker-sheet");
const sheetSearch = document.getElementById("sheet-search");
const stickerSuggestions = document.getElementById("sticker-suggestions");
const sheetImportToggle = document.getElementById("sheet-import-toggle");
const sheetManageToggle = document.getElementById("sheet-manage-toggle");
const sheetImport = document.getElementById("sheet-import");
const sheetImportCollection = document.getElementById("sheet-import-collection");
const sheetImportCollections = document.getElementById("sheet-import-collections");
const sheetImportTags = document.getElementById("sheet-import-tags");
const sheetTitle = document.getElementById("sheet-title");
const sheetToast = document.getElementById("sheet-toast");
const sheetToastText = document.getElementById("sheet-toast-text");
const sheetToastClose = document.getElementById("sheet-toast-close");
const sheetManageBar = document.getElementById("sheet-manage-bar");
const sheetManageInfo = document.getElementById("sheet-manage-info");
const sheetDeleteCollection = document.getElementById("sheet-delete-collection");
const sheetDeleteConfirm = document.getElementById("sheet-delete-confirm");
const sheetDeleteCancel = document.getElementById("sheet-delete-cancel");
const sheetEditor = document.getElementById("sheet-editor");
const sheetEditDesc = document.getElementById("sheet-edit-desc");
const sheetEditCollection = document.getElementById("sheet-edit-collection");
const sheetEditTags = document.getElementById("sheet-edit-tags");
const sheetEditSave = document.getElementById("sheet-edit-save");
const sheetEditDelete = document.getElementById("sheet-edit-delete");
const sheetEditCancel = document.getElementById("sheet-edit-cancel");
const sheetTabs = document.getElementById("sheet-tabs");
const sheetClose = document.getElementById("sheet-close");
const sheetCaption = document.getElementById("sheet-caption");
const sheetCollection = document.getElementById("sheet-collection");
const drawer = document.getElementById("drawer");
const plusButton = document.getElementById("plus-menu-btn");
const plusMenu = document.getElementById("plus-menu");
const referenceFileButton = document.getElementById("reference-file");
const referenceFolderButton = document.getElementById("reference-folder");
const referenceProjectButton = document.getElementById("reference-project");
const projectMenu = document.getElementById("project-menu");
const composerOptionsMenu = document.getElementById("composer-options");
const attachmentPicker = document.getElementById("attachment-files");
const attachmentList = document.getElementById("attachment-list");
const messageMenu = document.getElementById("message-menu");
const quickStickers = document.getElementById("quick-stickers");
const reactionFeedbackButton = document.getElementById("reaction-feedback-btn");
const reactionMoreButton = document.getElementById("reaction-more-btn");
const reactionPanel = document.getElementById("reaction-panel");
const reactionSearch = document.getElementById("reaction-search");
const reactionDrawer = document.getElementById("reaction-drawer");
const replyButton = document.getElementById("reply-message");
const copyButton = document.getElementById("copy-message");
const favoriteButton = document.getElementById("favorite-message");
const selectionBar = document.getElementById("selection-bar");
const selectionCount = document.getElementById("selection-count");
const selectionAll = document.getElementById("selection-all");
const selectionCopy = document.getElementById("selection-copy");
const selectionExport = document.getElementById("selection-export");
const selectionFavorite = document.getElementById("selection-favorite");
const selectionRecall = document.getElementById("selection-recall");
const quotePreview = document.getElementById("quote-preview");
const quoteAuthor = document.getElementById("quote-author");
const quoteSnippet = document.getElementById("quote-snippet");
const readOnly = document.getElementById("read-only");
const readOnlyText = document.getElementById("read-only-text");
const errorLine = document.getElementById("error");
const messageActionStatus = document.getElementById("message-action-status");

const LIVE_POLL_WINDOW_MS = 15_000;
const SYNC_INTERVAL_MS = 1500;
const VOICE_KEEP_WARM_MS = 90_000;
const PLAYBACK_CLAIM_TIMEOUT_MS = 350;
const REPLY_WAIT_MS = 120_000;
const renderedRows = new Map();
const rowMessages = new WeakMap();
const rowTurnMarks = new WeakSet();
const turns = [];
const pendingReactions = new Map();
let voteContextRequest = Promise.resolve();
let appliedVoteContext;
const composerDrafts = new Map();
let lastDraftEdit = 0;
const MAX_REACTIONS = 5;
const MAX_ATTACHMENTS = 5;
const referenceLabel = kind => ({
  file: t("ref.file"), folder: t("ref.folder"), project: t("ref.project"),
  plugin: t("ref.plugin"), drive: t("ref.drive"),
}[kind] || "");
const composerOptionsLabel = kind => ({
  plugins: t("ref.plugin"), commands: t("ref.commands"), drive: t("ref.drive"),
}[kind] || "");
const MAX_ATTACHMENT_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_IMAGE_PAYLOAD = 640 * 1024;
const MAX_BACKGROUND_DATA_LENGTH = 4 * Math.floor(380 * 1024 / 3);
const PROFILE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MESSAGE_ICONS = {
  expedite: '<path d="m13 2-9 12h7l-1 8 10-12h-7l1-8Z"/>',
  recall: '<path d="m9 4-5 5 5 5M4 9h11a5 5 0 0 1 5 5v5"/>',
  failure: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5m0 3h.01"/>',
};
const codexFailureTitle = outcome => outcome === "failed"
  ? t("codex.failedTitle") : outcome === "disconnected" ? t("codex.disconnectedTitle")
    : outcome === "not_started" ? t("codex.notStartedTitle") : "";
const stickerCache = new Map();
const stickerRequests = [];
let activeStickerRequests = 0;
const ALL_STICKERS = "全部";
const FEEDBACK_COLLECTION = "反馈";
let catalog = new Map();
let activeCollection = ALL_STICKERS;
let inputComposing = false;
let hostConversation = { id: "", authority: "", openId: "", draft: draftFor("") };
let composerDraft = hostConversation.draft;
let selectedThreadId = ""; // An explicit selection stays selected when the host changes.
let conversationStatus = "";
let hostWorking;
let codexWaiting;
const inactiveConversationLabel = status => ({
  archived: t("status.archived"), deleted: t("status.deleted"), unavailable: t("status.unavailable"),
}[status] || "");
let creatingConversation = false;
let archivingConversation;
let deletingConversation;
let targetSenderOnline = false;
const recallingThreads = new Set();
let targetSenderEnabled;
let updatingSenderSettings = false;
const localMessages = [];
const matchedLocalEchoes = new Set();
let localMessageSequence = 0;
let syncTimer;
let syncRequest;
let threads = [];
let liveOtherUnread = 0;
let headerUnreadCount = 0;
let headerUnreadClearTimer = 0;
let headerUnreadBumpTimer = 0;
const renderedThreadUnread = new Map();
const prevThreadStates = new Map();
let animateNextThreadRender = true;
let conversationSearchTimer, conversationSearchRequest;
let conversationOpenedAt = Date.now();
let viewedTrajectoryId;
const pending = [];
const outboxQueue = new Map();
let messageControlState;
let connected = false;
let sending = false;
let replyWait;
let speaking = false;
let clearing = false;
let clearTarget;
let clearedAt = "";
let loaded = false;
let supportsDisplayTransition;
let voiceContext;
let speechRequest;
let speechNeedsSync = true;
let nextVoiceWarmAt = 0;
let speechRetryAt = 0;
let profileLoad;
let defaultPersona;
let savedEnthusiasm;
let draftAvatar;
let draftBackground;
let activeTurnMark;
let previewTurnMark;
let turnFrame;
let activeMenu;
let pickingReference = false;
let filePickerDraft;
let favorites = [];
let favoritesLoaded = false;
let favoritesBusy = false;
let favoriteFilter = "all";
let favoriteNoteDraft;
let favoriteLocation;
let messageStatusTimer;

function canTransitionDisplay() {
  if (supportsDisplayTransition !== undefined) return supportsDisplayTransition;
  if (!window.CSS?.supports?.("transition-behavior", "allow-discrete") || !document.body) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText = "transition: display 1s allow-discrete !important; display: block;";
  document.body.appendChild(probe);
  getComputedStyle(probe).display;
  probe.style.display = "none";
  supportsDisplayTransition = getComputedStyle(probe).display === "block";
  probe.remove();
  return supportsDisplayTransition;
}

function supportsTopLayerExit() {
  return window.CSS?.supports?.("overlay", "auto") && canTransitionDisplay();
}

async function closeDialog(dialog) {
  if (!dialog.open) return;
  if (dialog === profileDialog) return profileLenses ? profileLenses.close() : dialog.close();
  if (!supportsTopLayerExit()) {
    dialog.setAttribute("data-closing", "");
    const animations = dialog.getAnimations({ subtree: true });
    if (animations.length > 0) {
      await Promise.race([
        Promise.allSettled(animations.map((a) => a.finished)),
        new Promise((r) => setTimeout(r, 400)),
      ]);
    }
    if (!dialog.hasAttribute("data-closing")) return;
    dialog.removeAttribute("data-closing");
  }
  dialog.close();
}

function showDialogAt(dialog, trigger) {
  if (dialog.open) return;
  dialog.showModal();
  const source = trigger?.getBoundingClientRect?.();
  const box = dialog.getBoundingClientRect?.();
  if (source && box) {
    const x = Math.max(0, Math.min(box.width, source.left + source.width / 2 - box.left));
    const y = Math.max(0, Math.min(box.height, source.top + source.height / 2 - box.top));
    dialog.style.setProperty("--dialog-origin", `${x}px ${y}px`);
  }
}

function syncPickerSurface() {
  const panel = activeMenu?.menu ?? (stickerSheet.hidden ? null : stickerSheet);
  threadFieldController.setPickerSurface?.(panel?.querySelector(".picker-surface") ?? panel);
}

function closeMenu(restoreFocus = false) {
  const current = activeMenu;
  if (!current) return;
  activeMenu = undefined;
  syncPickerSurface();
  if (current.trigger?.hasAttribute?.("aria-expanded")) {
    current.trigger.setAttribute("aria-expanded", "false");
  }
  if (current.menu === composerOptionsMenu) {
    clearTimeout(current.timer);
    current.request?.abort();
    input.removeAttribute("aria-activedescendant");
  }
  if (current.menu === projectMenu) current.request?.abort();
  if (current.menu === messageMenu) {
    // Keep the outgoing layout intact until the popover leaves the top layer.
    delete messages.dataset.contextMenu;
    for (const image of messageMenu.querySelectorAll("img")) stickerObserver.unobserve(image);
  }
  if (current.menu.hidePopover) {
    current.menu.hidePopover();
  } else {
    delete current.menu.dataset.open;
  }
  if (restoreFocus) {
    current.trigger.focus?.();
  } else {
    const row = current.row;
    const clearFocus = () => {
      const active = document.activeElement;
      if (active && (active === current.trigger || row?.contains?.(active))) {
        active.blur?.();
      }
    };
    clearFocus();
    if (typeof queueMicrotask === "function") queueMicrotask(clearFocus);
  }
}

function openMenu(menu, trigger, { point, row } = {}) {
  if (menu.showPopover) {
    menu.showPopover({ source: trigger });
  } else {
    menu.dataset.open = "";
  }
  activeMenu = { menu, trigger, row, point };
  if (trigger?.hasAttribute?.("aria-expanded")) {
    trigger.setAttribute("aria-expanded", "true");
  }
  positionMenu(activeMenu);
  syncPickerSurface();
}

function positionMenu({ menu, trigger, point }) {
  const atComposer = trigger === plusButton || trigger === input;
  const anchor = (atComposer ? composerCard : trigger).getBoundingClientRect();
  const viewport = window.visualViewport;
  const root = document.documentElement;
  const leftEdge = (viewport?.offsetLeft ?? 0) + 8;
  const topEdge = (viewport?.offsetTop ?? 0) + 8;
  const rightEdge = leftEdge - 16 + (viewport?.width ?? root.clientWidth);
  const bottomEdge = Math.min(topEdge - 8 + (viewport?.height ?? root.clientHeight), document.body.clientHeight) - 8;
  const start = (point?.y ?? anchor.top) - (menu === plusMenu ? 0 : 6);
  const end = (point?.y ?? anchor.bottom) + 6;
  const above = start - topEdge;
  const below = bottomEdge - end;
  // Anchor the near edge. Filtering, pagination and opening a collection only change the far edge.
  const placeAbove = atComposer || above > below;
  // In a short sidebar allow overlap with the anchor so at least one result still fits.
  const minSpace = menu === plusMenu ? 128 : atComposer || menu.dataset.mode === "reaction" ? 180
    : menu === messageMenu && !quickStickers.hidden ? 134 : 96;
  const space = Math.max(0, Math.min(bottomEdge - topEdge, Math.max(minSpace, placeAbove ? above : below)));
  menu.dataset.side = placeAbove ? "above" : "below";
  menu.style.setProperty("--menu-space", space + "px");
  menu.style.top = placeAbove ? "auto" : Math.min(end, bottomEdge - space) + "px";
  menu.style.bottom = placeAbove ? root.clientHeight - Math.max(start, topEdge + space) + "px" : "auto";
  if (menu === plusMenu) {
    menu.style.left = leftEdge - 8 + "px";
    menu.style.width = rightEdge - leftEdge + 16 + "px";
    return;
  }
  const width = menu.offsetWidth;
  const x = point ? point.x - width / 2 : atComposer ? anchor.left : anchor.right - width;
  const left = Math.max(leftEdge, Math.min(x, rightEdge - width));
  const source = atComposer ? trigger.getBoundingClientRect() : anchor;
  const origin = (point?.x ?? source.left + source.width / 2) - left;
  menu.style.left = left + "px";
  menu.style.transformOrigin = `${Math.max(0, Math.min(width, origin))}px ${placeAbove ? "bottom" : "top"}`;
  menu.style.setProperty("--panel-shift", placeAbove ? "6px" : "-5px");
}

let composerPulse;
let caretMirror;
let inputPointerTime = -Infinity;

function pulseAtComposerPoint(clientX, clientY, strength) {
  const box = composerCard.getBoundingClientRect();
  if (!box.width || !box.height) return;
  // Keep the origin anchored to the bottom of the card while the top moves.
  const x = Math.max(0, Math.min(1, (clientX - box.left) / box.width));
  const y = Math.max(0, Math.min(box.height, box.bottom - clientY));
  composerPulse(x, y, strength);
}

function pulseAtCaret(strength) {
  if (!composerPulse || input.disabled || document.hidden || !input.clientWidth) return;
  const offset = input.selectionDirection === "backward" ? input.selectionStart : input.selectionEnd;
  if (!Number.isInteger(offset)) return;
  if (!caretMirror) {
    caretMirror = document.createElement("div");
    caretMirror.style.cssText = "position:fixed;inset:0 auto auto 0;visibility:hidden;pointer-events:none;"
      + "box-sizing:border-box;margin:0;border:0;overflow:hidden;contain:layout style paint";
    caretMirror.setAttribute("aria-hidden", "true");
    caretMirror.append(document.createTextNode(""));
    document.body.append(caretMirror);
  }
  const style = getComputedStyle(input);
  for (const property of ["padding", "font", "lineHeight", "letterSpacing", "wordSpacing", "tabSize",
    "textAlign", "textIndent", "textTransform", "direction", "unicodeBidi", "whiteSpace", "overflowWrap", "wordBreak"]) {
    caretMirror.style[property] = style[property];
  }
  caretMirror.style.width = input.clientWidth + "px";
  const text = caretMirror.firstChild;
  // The last blank line needs a zero-width character to acquire a layout box.
  text.data = input.value + (!input.value || input.value.endsWith("\n") ? "\u200b" : "");
  const range = document.createRange();
  range.setStart(text, offset);
  range.collapse(true);
  const caret = range.getBoundingClientRect();
  const box = input.getBoundingClientRect();
  const x = Math.max(0, Math.min(input.clientWidth, caret.left - input.scrollLeft));
  const y = Math.max(0, Math.min(input.clientHeight, caret.top + caret.height * 0.5 - input.scrollTop));
  pulseAtComposerPoint(box.left + input.clientLeft + x, box.top + input.clientTop + y, strength);
}

function setError(text = "", source = "") {
  errorLine.textContent = text;
  errorLine.hidden = !text;
  errorLine.dataset.source = source;
}

function resetRenderedThread() {
  smoothScrollController?.cancel();
  viewedTrajectoryId = undefined;
  hostWorking = undefined;
  closeChildThread();
  satellites.replaceChildren();
  satellites.hidden = true;
  diffView.reset();
  diffCursor = stateRevision = undefined;
  historyBefore = "";
  preloadQueued = false;
  earlierPageRequest = undefined;
  if (activeMenu?.menu === messageMenu) closeMenu();
  exitSelection();
  pending[0]?.playback?.abort();
  pending.length = 0;
  stopSpeech();
  clearedAt = "";
  for (const image of messages.querySelectorAll("img")) stickerObserver.unobserve(image);
  codexPearl?.unmount(messages);
  mainHistoryWindow?.reset();
  messageArcObserver.disconnect?.();
  messages.replaceChildren();
  renderedRows.clear();
  turnMarks.replaceChildren();
  turns.length = 0;
  turnPrefix = [];
  continuedRowId = undefined;
  visibleTurnMarks = [];
  turnNavigation.hidden = true;
  if (turnPrevBtn) turnPrevBtn.hidden = true;
  if (turnNextBtn) turnNextBtn.hidden = true;
  clearTimeout(turnWaveTimer);
  turnHeightAnim?.cancel();
  delete turnMarks.dataset.wave;
  delete turnNavigation.dataset.wave;
  turnPage = 0;
  firstTurnOrdinal = 0;
  turnSeek = undefined;
  turnJumpUntil = 0;
  activeTurnMark = undefined;
  hideTurnPreview();
}

function overviewThreadId() {
  return connected && !app.getHostCapabilities()?.message ? threads.find(item => !item.archived)?.id || "" : "";
}

function viewedThreadId() {
  return selectedThreadId || hostConversation.id || overviewThreadId();
}

function viewingOtherConversation() {
  return Boolean(selectedThreadId && (selectedThreadId !== hostConversation.id || !hostAcceptsMessages()));
}

function entryInView(entry) {
  return entry.targetId ? entry.targetId === viewedThreadId()
    : entry.conversation === hostConversation && !viewingOtherConversation();
}

function resetThreadView() {
  conversationStatus = threads.find(item => item.id === viewedThreadId())?.archived ? "archived" : "";
  codexWaiting = undefined;
  conversationOpenedAt = Date.now();
  resetRenderedThread();
  loaded = false;
  if (!viewingOtherConversation()) {
    for (const message of localMessages) renderMessage(message);
  }
  for (const entry of outboxQueue.values()) if (entryInView(entry)) renderQueuedMessage(entry);
}

function setConversation({ id, authority = "", openId }, selectedId = selectedThreadId, targetMessageId = "") {
  const current = hostConversation;
  openId ??= id && (!current.id || id === current.id) ? current.openId : "";
  const selectionChanged = selectedId !== selectedThreadId;
  if (!selectionChanged && id === current.id && openId === current.openId && authority === current.authority) return;

  if (input.value !== composerDraft.text) setComposerText(input.value);
  const previousView = viewedThreadId();
  const firstId = !current.id && id;
  const switched = (current.id && current.id !== id) || (current.openId && openId && current.openId !== openId)
    || (!id && authority === "context" && current.authority !== "context");
  if (switched) {
    for (const entry of outboxQueue.values()) {
      if (entry.targetId || entry.conversation !== current) continue;
      if (targetSenderOnline && current.id) {
        entry.targetId = current.id;
      } else {
        removeOutboxEntry(entry, true);
        current.draft.text = [current.draft.text, entry.text].filter(Boolean).join("\n");
        current.draft.quote = [...new Set([...current.draft.quote, ...entry.quote])];
        current.draft.attachments.push(...attachmentsForEditing(entry));
      }
    }
    localMessages.length = 0;
    matchedLocalEchoes.clear();
    endReplyWait(replyWait);
    if (activeMenu?.menu === messageMenu || activeMenu?.menu === plusMenu) closeMenu();
    hostConversation = { id, authority, openId, draft: draftFor(id) };
  } else {
    if (firstId) current.draft = draftFor(id, current.draft);
    Object.assign(current, { id, authority, openId });
  }
  selectedThreadId = selectedId;
  composerDraft = viewingOtherConversation() ? draftFor(selectedId) : hostConversation.draft;
  cancelSyncRequest();
  if (switched || selectionChanged || viewedThreadId() !== previousView) {
    if (activeMenu?.trigger === plusButton || activeMenu?.trigger === input) closeMenu();
    if (!stickerSheet.hidden) setDrawerOpen(false);
    resetThreadView();
  }
  else if (firstId) loaded = false;
  renderComposerDraft();
  renderThreads();
  if (!conversationPanel.hidden && viewedThreadId() !== previousView) updateConversationSearch();
  updateControls();
  return scheduleSync(targetMessageId);
}

function hostAcceptsMessages() {
  const capabilities = app.getHostCapabilities();
  return connected && Boolean(capabilities?.serverTools && capabilities.message);
}

function canSendInView() {
  const id = viewedThreadId();
  if (inactiveConversation() || clearing || id === archivingConversation || id === deletingConversation || recallingThreads.has(id)
    || !connected || !app.getHostCapabilities()?.serverTools) return false;
  return viewingOtherConversation() ? targetSenderOnline : hostAcceptsMessages();
}

function inactiveConversation() {
  return Boolean(inactiveConversationLabel(conversationStatus));
}

function endReplyWait(wait) {
  if (!wait || replyWait !== wait) return;
  clearTimeout(wait.timer);
  replyWait = undefined;
}

function waitForReply(conversation, messageId, trajectoryId) {
  const overlapsReply = Boolean(replyWait);
  endReplyWait(replyWait);
  const wait = { conversation, messageId, trajectoryId, overlapsReply, sentAt: Date.now(), timer: setTimeout(() => {
    endReplyWait(wait);
    updateControls();
  }, REPLY_WAIT_MS) };
  replyWait = wait;
  stateRevision = undefined;
  updateControls();
  return wait;
}

function updateWorkingState() {
  const playingReply = pending.length > 0;
  const workingNow = (connected && hostWorking === true) || Boolean(sending && entryInView(sending)) || playingReply || speaking;
  const changed = document.body.dataset.working !== String(workingNow);
  if (changed) {
    document.body.dataset.working = String(workingNow);
    threadFieldController?.poke();
  }
  const typing = connected && (playingReply || (hostWorking ?? (!viewingOtherConversation() && Boolean(replyWait))));
  if (typingIndicator.hidden === typing) typingIndicator.hidden = !typing;
}

function updateSendButton(canSend = canSendInView()) {
  const items = composerDraft.attachments;
  sendButton.disabled = !canSend || (!input.value.trim() && !items.length)
    || items.filter(item => !item.stickerId).length > MAX_ATTACHMENTS;
}

function updateControls() {
  const capabilities = app.getHostCapabilities();
  const canUseTools = connected && Boolean(capabilities?.serverTools);
  const otherConversation = viewingOtherConversation();
  const canSend = canSendInView();
  const hostReadOnly = connected && !hostAcceptsMessages() && !otherConversation;
  const inactiveLabel = inactiveConversationLabel(conversationStatus);
  const senderOffline = otherConversation && !targetSenderOnline;
  const busy = clearing || Boolean(sending);
  const hasMessages = renderedRows.size > 0 || pending.length > 0;
  input.disabled = clearing || hostReadOnly || Boolean(inactiveLabel);
  const attachments = composerDraft.attachments;
  updateSendButton(canSend);
  renderStickerSuggestions(canSend);
  plusButton.disabled = attachmentPicker.disabled = !canSend || attachments.length >= MAX_ATTACHMENTS;
  referenceFileButton.disabled = referenceFolderButton.disabled = plusButton.disabled || pickingReference;
  referenceProjectButton.disabled = plusButton.disabled;
  if (plusButton.disabled && activeMenu?.trigger === plusButton) closeMenu();
  if (activeMenu?.menu === composerOptionsMenu && (!canSend || (plusButton.disabled && activeMenu.kind !== "commands"))) closeMenu();
  if (attachmentPicker.disabled) delete composerCard.dataset.fileDrag;
  for (const button of attachmentList.querySelectorAll("button")) button.disabled = !canSend;
  const controls = { react: canReactInView(), quote: canStageQuote(), canSend, clearing,
    queueRecall: canUseTools && !clearing && !recallingThreads.has(viewedThreadId()),
    nativeRecall: Boolean(targetSenderOnline && viewedTrajectoryId && !(sending && entryInView(sending))) };
  if (Object.keys(controls).some(key => controls[key] !== messageControlState?.[key])) {
    messageControlState = controls;
    for (const button of messages.querySelectorAll("[data-message-mutation]")) {
      const row = button.closest(".message");
      if (button.dataset.messageMutation === "reply") updateReplyButton(button, row);
      else button.disabled = !canReactInView(rowMessages.get(row));
    }
    for (const status of messages.querySelectorAll(".message-status-text")) refreshMessageStatus(status.closest(".message"));
  }
  replyButton.disabled = !canQuote(activeMenu?.row);
  refreshFavoriteControls();
  drawer.disabled = sheetManageBar.hidden ? !canSend : !canUseTools;
  clearButton.disabled = !canUseTools || !hostConversation.id || otherConversation || busy || !hasMessages
    || Boolean(inactiveLabel) || hostConversation.id === archivingConversation || hostConversation.id === deletingConversation;
  conversationsButton.disabled = !canUseTools || clearing;
  newConversationButton.disabled = conversationsButton.disabled || creatingConversation || Boolean(archivingConversation) || Boolean(deletingConversation);
  confirmDeleteConversation.disabled = conversationsButton.disabled || Boolean(archivingConversation) || Boolean(deletingConversation);
  for (const action of recentConversations.querySelectorAll(".conversation-secondary-action")) {
    action.disabled = conversationsButton.disabled || Boolean(archivingConversation) || Boolean(deletingConversation);
  }
  avatarButton.disabled = editProfileButton.disabled = settingsButton.disabled = !canUseTools;
  if (codexView && codexView.conversation !== viewedThreadId()) {
    codexView.controller.abort();
    codexDialog.close();
  }
  voiceButton.disabled = !canUseTools;
  stickersButton.disabled = !canUseTools;
  readOnly.hidden = !inactiveLabel && !hostReadOnly && !senderOffline;
  senderSettingsShortcut.hidden = !senderOffline || Boolean(inactiveLabel);
  if (inactiveLabel) {
    readOnlyText.textContent = input.placeholder = inactiveLabel;
  } else if (hostReadOnly) {
    input.placeholder = t("composer.placeholderReadOnly");
    readOnlyText.textContent = t("composer.readOnlyHint");
  } else if (senderOffline) {
    input.placeholder = t("composer.placeholderDraft");
    readOnlyText.textContent = targetSenderEnabled ? t("composer.senderPending")
      : t("composer.senderDisabled");
  } else if (!connected) {
    input.placeholder = t("composer.placeholderConnecting");
  } else {
    input.placeholder = t("composer.placeholderActive", { name: chatName.textContent });
    readOnlyText.textContent = t("composer.readOnlyCurrent");
  }
  empty.hidden = !loaded || hasMessages || conversationStatus === "deleted";
  updateWorkingState();
  if (connected) {
    conversationsButton.dataset.view = otherConversation ? "history" : hostReadOnly ? "preview" : "current";
    const viewedThread = threads.find(item => item.id === viewedThreadId());
    const isViewedWorking = !typingIndicator.hidden || (!loaded && Boolean(viewedThread?.working));
    const isViewedSending = Boolean(sending && entryInView(sending));
    const isRecentPreview = Boolean(!hostConversation.id && !targetSenderOnline
      && viewedThreadId() && viewedThreadId() === overviewThreadId());
    let presenceState = "online";
    let presenceText;
    let avatarState;
    if (inactiveLabel) {
      presenceText = inactiveLabel;
      presenceState = conversationStatus === "archived" ? "archived" : "inactive";
    } else if (codexWaiting ?? viewedThread?.codex_waiting) {
      presenceText = t("presence.waitingCodex");
      presenceState = "codex";
    } else if (isViewedSending || pending.length) {
      presenceText = t(isViewedSending ? "presence.sending" : "presence.typing");
      presenceState = "typing";
    } else if (isViewedWorking) {
      presenceText = t("presence.working", { name: chatName.textContent });
      presenceState = "working";
    } else if ((hostReadOnly && viewedThreadId()) || isRecentPreview) {
      presenceText = t("presence.previewRecent");
      presenceState = "preview";
    } else if (otherConversation) {
      presenceText = targetSenderOnline ? t("presence.otherOnline") : t("presence.otherHistory");
      presenceState = "history";
    } else if (loaded) {
      presenceText = t("presence.onlineCurrent");
    } else {
      presenceText = t("presence.online");
      avatarState = "connecting";
    }
    setHeaderPresence(presenceState, presenceText);
    setStatusEmblem(avatarStatus, avatarState || presenceState, {
      deferWhileHidden: document.body.dataset.listView === "true",
    });
    presence.toggleAttribute("data-typing", !typingIndicator.hidden);
  }
  flushOutbox();
}

function isNearBottom(scrollHeight = thread.scrollHeight) {
  return scrollHeight - thread.clientHeight - thread.scrollTop < 32;
}

function scrollToLatest() {
  smoothScrollController?.cancel();
  thread.scrollTo({ top: thread.scrollHeight, behavior: "instant" });
}

function syncTurnCrest() {
  const before = activeTurnMark?.previousElementSibling, after = activeTurnMark?.nextElementSibling;
  function setWeight(el, weight) {
    if (el && el.dataset.actWeight !== weight) {
      el.dataset.actWeight = weight;
      el.style.setProperty("--act", weight);
    }
  }
  for (const mark of visibleTurnMarks) {
    const weight = mark === activeTurnMark ? "1" : mark === before || mark === after ? "0.52"
      : mark === before?.previousElementSibling || mark === after?.nextElementSibling ? "0.2" : "0";
    setWeight(mark, weight);
  }
  setWeight(turnPrevBtn, visibleTurnMarks[0]?.dataset.actWeight ?? "0");
  setWeight(turnNextBtn, visibleTurnMarks.at(-1)?.dataset.actWeight ?? "0");
}

function activateTurn(mark) {
  if (activeTurnMark !== mark) {
    activeTurnMark?.removeAttribute("aria-current");
    activeTurnMark = mark;
    mark?.setAttribute("aria-current", "true");
  }
  syncTurnCrest();
}

let turnPageSize = 18;
let turnPage = 0;
let firstTurnOrdinal = 0;
let turnPrefix = [];
let continuedRowId, knownTurnOrigin;
function setTurnBoundary(page) {
  turnPageSize = page.turn_page_size ?? 18;
  knownTurnOrigin = Number.isInteger(page.turn_offset);
  turns.splice(0, turnPrefix.length);
  turnPrefix = page.turn_prefix ?? [];
  continuedRowId = page.turn_continues ? page.messages[0]?.id : undefined;
  if (!knownTurnOrigin) return;
  firstTurnOrdinal = page.turn_offset + Number(Boolean(continuedRowId)) - turnPrefix.length;
  turns.unshift(...turnPrefix.map(message => message.id));
}
function pageOfTurn(index) {
  return Math.floor((firstTurnOrdinal + index) / turnPageSize);
}
function turnPageStart(page) {
  return Math.max(0, page * turnPageSize - firstTurnOrdinal);
}
let visibleTurnMarks = [];
let turnWaveTimer;
let turnSeek, turnJumpUntil = 0;
let turnHeightAnim;
let resetTurnWaveProx = () => {};

function applyTurnPage(page, wave = "", nextActiveMark = undefined) {
  const total = turns.length;
  turnNavigation.hidden = knownTurnOrigin ? firstTurnOrdinal + total < 2 : total < 2 && !historyBefore;
  if (turnNavigation.hidden) hideTurnPreview();
  const firstPage = pageOfTurn(0);
  const lastPage = pageOfTurn(Math.max(0, total - 1));
  const nextPage = Math.max(firstPage, Math.min(lastPage, page));
  const start = turnPageStart(nextPage);
  const end = Math.min(total, turnPageStart(nextPage + 1));
  const count = Math.max(1, end - start);
  const pageChanged = nextPage !== turnPage;

  const animateWave = Boolean(wave && !motionPreference?.matches && total > 1);
  const weight = el => Math.max(Number(el?.dataset.actWeight || 0) * .56, Number(el?.style.getPropertyValue?.("--prox") || 0));
  const oldWeights = animateWave ? visibleTurnMarks.map(weight) : [];
  const oldHeight = animateWave && count !== visibleTurnMarks.length ? turnMarks.getBoundingClientRect().height : 0;
  const running = animateWave && turnNavigation.dataset.wave ? turnNavigation.getAnimations?.({ subtree: true }) : [];

  turnPage = nextPage;
  const previousMarks = visibleTurnMarks;
  visibleTurnMarks = turns.slice(start, end).map((id, slot) => {
    const message = rowMessages.get(renderedRows.get(id));
    const mark = previousMarks.find(button => button.dataset.messageId === id)
      ?? createTurnMark(id, message ? messageContent(message) : turnPrefix[start + slot]?.text || t("thread.userMessage"));
    const n = String(count), i = String(slot);
    if (mark.style.getPropertyValue?.("--i") !== i) mark.style.setProperty("--i", i);
    if (mark.style.getPropertyValue?.("--n") !== n) mark.style.setProperty("--n", n);
    if (animateWave) mark.style.setProperty("--from-w", (oldWeights[slot] ?? 0).toFixed(3));
    return mark;
  });
  if (visibleTurnMarks.length !== previousMarks.length || visibleTurnMarks.some((mark, i) => mark !== previousMarks[i])) {
    turnMarks.replaceChildren(...visibleTurnMarks);
  }
  function updatePager(btn, enabled, label, edge) {
    if (!btn) return;
    if (btn.hidden !== !enabled || btn.disabled !== !enabled) btn.hidden = btn.disabled = !enabled;
    if (btn.dataset.pageLabel !== label) btn.dataset.pageLabel = label;
    if (btn.style.getPropertyValue?.("--n") !== String(count)) btn.style.setProperty("--n", String(count));
    if (animateWave) btn.style.setProperty("--from-w", Math.max(weight(btn), edge ?? 0).toFixed(3));
    if (!enabled && previewTurnMark === btn) hideTurnPreview(btn);
  }
  updatePager(turnPrevBtn, knownTurnOrigin ? nextPage > 0 : nextPage > firstPage || historyBefore,
    nextPage > 0 ? t("thread.turnPrevPage", { page: nextPage, total: lastPage + 1 }) : t("thread.turnEarlier"), oldWeights[0]);
  updatePager(turnNextBtn, nextPage < lastPage,
    nextPage >= 0 ? t("thread.turnNextPage", { page: nextPage + 2, total: lastPage + 1 }) : t("thread.turnLater"), oldWeights[count - 1]);
  if (pageChanged) resetTurnWaveProx();
  const activeId = nextActiveMark ?? activeTurnMark?.dataset.messageId;
  activateTurn(visibleTurnMarks.find(mark => mark.dataset.messageId === activeId));
  if (animateWave) {
    const newHeight = oldHeight ? turnMarks.getBoundingClientRect().height : 0;
    if (oldHeight > 0 && newHeight > 0 && Math.abs(oldHeight - newHeight) > 1 && turnMarks.animate) {
      turnHeightAnim?.cancel();
      turnHeightAnim = turnMarks.animate(
        [
          { height: oldHeight.toFixed(1) + "px", overflow: "clip" },
          { height: newHeight.toFixed(1) + "px", overflow: "clip" },
        ],
        { duration: 280, easing: "cubic-bezier(.16, 1, .3, 1)" },
      );
    }
    clearTimeout(turnWaveTimer);
    for (const animation of running ?? []) {
      if (animation.animationName === "turn-wave-sweep" || animation.animationName === "turn-pager-wave-sweep") animation.currentTime = 0;
    }
    turnMarks.dataset.wave = wave;
    turnNavigation.dataset.wave = wave;
    turnWaveTimer = setTimeout(() => {
      delete turnMarks.dataset.wave;
      delete turnNavigation.dataset.wave;
    }, 320 + (count + 1) * 14);
  }
}

async function jumpToTurn(ordinal, wave = "") {
  const seek = turnSeek = {}, conversation = viewedThreadId();
  try {
    while (historyBefore && (ordinal < firstTurnOrdinal || !renderedRows.has(turns[ordinal - firstTurnOrdinal]))
      && ordinal < firstTurnOrdinal + turns.length) {
      if (!earlierPageRequest) cancelSyncRequest();
      if (!await loadEarlierPage() || seek !== turnSeek || conversation !== viewedThreadId()) return;
    }
    const index = Math.max(0, Math.min(turns.length - 1, ordinal - firstTurnOrdinal));
    const row = renderedRows.get(turns[index]);
    if (!row) return;
    applyTurnPage(pageOfTurn(index), wave, turns[index]);
    smoothScrollController?.cancel();
    mainHistoryWindow?.mount(row);
    turnJumpUntil = performance.now() + 1200;
    row.scrollIntoView({ behavior: motionPreference?.matches ? "instant" : "smooth", block: "start" });
  } finally {
    if (turnSeek === seek) turnSeek = undefined;
  }
}

function attachTurnWave() {
  let waveFrame;
  let pointerY = null;

  function clearProxEl(el) {
    if (!el?.style) return;
    if (el.style.removeProperty) el.style.removeProperty("--prox");
    else el.style.setProperty("--prox", "0");
  }

  function clearProxOnly() {
    for (const mark of visibleTurnMarks) clearProxEl(mark);
    clearProxEl(turnPrevBtn);
    clearProxEl(turnNextBtn);
  }

  function clearWave() {
    if (waveFrame) {
      cancelAnimationFrame(waveFrame);
      waveFrame = undefined;
    }
    pointerY = null;
    delete turnNavigation.dataset.scrubbing;
    clearProxOnly();
  }

  resetTurnWaveProx = () => {
    clearProxOnly();
    if (pointerY !== null && !waveFrame && !turnNavigation.hidden) {
      waveFrame = requestAnimationFrame(applyWave);
    }
  };

  function applyWave() {
    waveFrame = undefined;
    if (pointerY === null || motionPreference?.matches || turnNavigation.hidden) return;
    const rail = turnNavigation.getBoundingClientRect?.();
    if (rail && (pointerY < rail.top - 10 || pointerY > rail.bottom + 10)) {
      clearWave();
      return;
    }
    const sigma2 = 2 * 22 * 22;
    const targets = [turnPrevBtn, ...visibleTurnMarks, turnNextBtn];
    const weights = targets.map(mark => {
      if (!mark || mark.hidden) return 0;
      const box = mark.getBoundingClientRect();
      const dy = pointerY - (box.top + box.height / 2);
      return Math.exp(-(dy * dy) / sigma2);
    });
    weights[0] = Math.max(weights[0], weights[1]);
    weights[weights.length - 1] = Math.max(weights.at(-1), weights.at(-2));
    targets.forEach((mark, i) => {
      if (mark && !mark.hidden) mark.style.setProperty("--prox", weights[i] > .02 ? weights[i].toFixed(3) : "0");
    });
  }

  turnNavigation.addEventListener("pointermove", (event) => {
    if (motionPreference?.matches || event.pointerType === "touch" || turnNavigation.hidden) return;
    turnNavigation.dataset.scrubbing = "true";
    pointerY = event.clientY;
    if (!waveFrame) waveFrame = requestAnimationFrame(applyWave);
  }, { passive: true });
  turnNavigation.addEventListener("pointerleave", clearWave);
  for (const event of ["wheel", "touchstart", "pointerdown", "keydown"]) {
    thread.addEventListener(event, () => { turnSeek = undefined; turnJumpUntil = 0; }, { passive: true });
  }
  thread.addEventListener("scrollend", () => {
    const finishing = performance.now() < turnJumpUntil;
    turnJumpUntil = 0;
    if (finishing) renderedRows.get(activeTurnMark?.dataset.messageId)?.scrollIntoView({ behavior: "instant", block: "start" });
  }, { passive: true });
  for (const [btn, delta, wave] of [[turnPrevBtn, -1, "down"], [turnNextBtn, 1, "up"]]) {
    if (!btn) continue;
    btn.addEventListener("pointerenter", () => {
      if (!btn.disabled && btn.dataset.pageLabel) showTurnPreview(btn, btn.dataset.pageLabel);
    });
    btn.addEventListener("pointerleave", () => {
      if (document.activeElement !== btn) hideTurnPreview(btn);
    });
    btn.addEventListener("focus", () => {
      if (!btn.disabled && btn.dataset.pageLabel) showTurnPreview(btn, btn.dataset.pageLabel);
    });
    btn.addEventListener("blur", () => {
      if (!btn.matches(":hover")) hideTurnPreview(btn);
    });
    btn.addEventListener("click", async (event) => {
      if (btn.disabled) return;
      if (event.detail > 0) btn.blur();
      const wanted = turnPage + delta;
      const slot = visibleTurnMarks.indexOf(activeTurnMark);
      const ordinal = wanted * turnPageSize + (slot < 0 ? (delta < 0 ? turnPageSize - 1 : 0)
        : slot + Math.max(0, firstTurnOrdinal - turnPage * turnPageSize));
      await jumpToTurn(ordinal, wave);
      if (btn.disabled) hideTurnPreview(btn);
      else if (btn.matches(":hover") && btn.dataset.pageLabel) showTurnPreview(btn, btn.dataset.pageLabel);
    });
  }
  motionPreference?.addEventListener?.("change", clearWave);
}

function compareMessageTs(a, b) {
  if (a === b) return 0;
  const ta = Date.parse(a);
  const tb = Date.parse(b);
  if (!Number.isNaN(ta) && !Number.isNaN(tb) && ta !== tb) return ta - tb;
  return a < b ? -1 : 1;
}

function scheduleTurnUpdate() {
  if (turnFrame || turnNavigation.hidden) return;
  turnFrame = requestAnimationFrame(() => {
    turnFrame = undefined;
    if (turnNavigation.hidden || turnSeek || performance.now() < turnJumpUntil) return;
    const viewport = thread.getBoundingClientRect();
    if (!turns.length) return;
    const atBottom = thread.scrollHeight > thread.clientHeight + 2
      && thread.scrollTop + thread.clientHeight >= thread.scrollHeight - 2;
    const threshold = viewport.top + Math.min(82, viewport.height * 0.27);
    let low = 0;
    let high = turns.length;
    if (atBottom) {
      low = high;
    } else {
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        const row = renderedRows.get(turns[mid]);
        if (!row || row.getBoundingClientRect().top <= threshold) low = mid + 1;
        else high = mid;
      }
    }
    const index = Math.max(0, low - 1);
    const page = pageOfTurn(index);
    if (page !== turnPage) applyTurnPage(page, page > turnPage ? "up" : "down", turns[index]);
    else {
      const mark = visibleTurnMarks[index - turnPageStart(page)];
      if (mark !== activeTurnMark) activateTurn(mark);
    }
  });
}

function showTurnPreview(mark, label) {
  const rail = turnNavigation.getBoundingClientRect();
  const box = mark.getBoundingClientRect();
  const y = Math.max(14, Math.min(rail.height - 14, box.top - rail.top + box.height / 2));
  previewTurnMark = mark;
  turnPreview.textContent = label;
  turnPreview.style.top = y + "px";
  turnPreview.hidden = false;
}

function hideTurnPreview(mark = previewTurnMark) {
  if (previewTurnMark !== mark) return;
  previewTurnMark = undefined;
  turnPreview.hidden = true;
}

function createTurnMark(id, text) {
  const mark = document.createElement("button");
  mark.type = "button";
  mark.className = "turn-mark";
  mark.dataset.messageId = id;
  const content = text.replace(/\s+/g, " ").trim();
  const label = content.length > 180 ? content.slice(0, 180) + "…" : content || t("thread.userMessage");
  mark.setAttribute("aria-label", label);
  mark.addEventListener("pointerenter", () => showTurnPreview(mark, label));
  mark.addEventListener("pointerleave", () => {
    if (document.activeElement !== mark) hideTurnPreview(mark);
  });
  mark.addEventListener("focus", () => showTurnPreview(mark, label));
  mark.addEventListener("blur", () => {
    if (!mark.matches(":hover")) hideTurnPreview(mark);
  });
  mark.addEventListener("click", (event) => {
    if (event.detail > 0) mark.blur();
    activateTurn(mark);
    void jumpToTurn(firstTurnOrdinal + turnPageStart(turnPage) + visibleTurnMarks.indexOf(mark));
  });
  return mark;
}

function addTurnMark(row, message, nextRow, deferPage) {
  while (nextRow && !rowTurnMarks.has(nextRow)) nextRow = nextRow.nextElementSibling;
  if (nextRow) turns.splice(turns.indexOf(nextRow.dataset.id), 0, message.id);
  else turns.push(message.id);
  rowTurnMarks.add(row);
  if (deferPage) return;
  applyTurnPage(activeTurnMark ? turnPage : pageOfTurn(turns.length - 1));
  scheduleTurnUpdate();
}

function removeTurnMark(row, deferPage) {
  if (!rowTurnMarks.delete(row)) return;
  turns.splice(turns.indexOf(row.dataset.id), 1);
  if (activeTurnMark?.dataset.messageId === row.dataset.id) activateTurn(undefined);
  if (previewTurnMark?.dataset.messageId === row.dataset.id) hideTurnPreview();
  if (deferPage) return;
  applyTurnPage(turnPage);
  scheduleTurnUpdate();
}

function syncTurnMarkForRow(row, deferPage = false) {
  if (!row || row.parentNode !== messages) return;
  const message = rowMessages.get(row);
  if (!message || message.sender !== "user") return;
  const prev = row.previousElementSibling;
  const isGroupStart = prev?.dataset.sender !== "user" && message.id !== continuedRowId;
  if (isGroupStart) {
    if (!rowTurnMarks.has(row)) addTurnMark(row, message, row.nextElementSibling, deferPage);
  } else if (rowTurnMarks.has(row)) {
    removeTurnMark(row, deferPage);
  }
}

function formatMessageTime(ts) {
  const date = new Date(ts);
  if (Number.isNaN(date.getTime())) return date.toString();
  const clock = formatMessageClock(date);
  return date.toDateString() === new Date().toDateString()
    ? clock
    : formatMessageDay(date) + " " + clock;
}

function conversationCard(item, { prevUnread = 0, enter = false, rowIndex = 0, closingBadges = null, threadStates } = {}) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "conversation-card";
  card.dataset.conversationId = item.id;
  card.title = item.id;
  if (item.message_id) card.dataset.messageId = item.message_id;
  else if (item.id === viewedThreadId()) card.setAttribute("aria-current", "true");
  const avatarWrap = document.createElement("span");
  avatarWrap.className = "conv-avatar";
  avatarWrap.setAttribute("aria-hidden", "true");
  const avatarImg = document.createElement("img");
  avatarImg.src = savedProfileAvatar || defaultAvatar;
  avatarImg.alt = "";
  avatarWrap.append(avatarImg);
  const body = document.createElement("span");
  body.className = "conv-body";
  const top = document.createElement("span");
  top.className = "conv-top";
  const preview = document.createElement("span");
  preview.className = "conversation-preview";
  preview.textContent = item.preview;
  const time = document.createElement("time");
  time.className = "conv-time";
  time.dateTime = item.message_id ? item.message_ts : item.updated_at;
  time.textContent = time.dateTime ? formatMessageTime(time.dateTime) : "";
  top.append(preview, time);
  body.append(top);
  if (item.message_id) {
    const excerpt = document.createElement("span");
    excerpt.className = "conversation-excerpt";
    excerpt.textContent = item.excerpt;
    body.append(excerpt);
  }
  const meta = document.createElement("span");
  meta.className = "conversation-meta";
  if (!item.message_id) {
    if (item.latest_message && item.latest_message !== item.preview) {
      meta.textContent = item.latest_message;
    } else if (item.count) {
      meta.append(t("conversations.metaCount", { count: item.count }).replace(/^\s*·\s*/, ""));
    }
  }
  const viewingChat = conversationPanel.hidden && favoritesPanel.hidden;
  const unread = !item.message_id && (!viewingChat || item.id !== viewedThreadId()) ? Math.max(0, Number(item.unread) || 0) : 0;
  if (!item.message_id) {
    const isCurrent = item.id === viewedThreadId();
    const isSending = isCurrent && (Boolean(sending && entryInView(sending)) || pending.length > 0);
    const isWorking = Boolean(item.working) || (isCurrent && (document.body.dataset.working === "true" || pending.length > 0 || !typingIndicator.hidden));
    const threadState = item.archived ? "archived"
      : item.codex_waiting ? "codex"
      : isSending ? "typing"
      : isWorking ? "working"
      : unread > 0 ? "unread"
      : isCurrent ? "online"
      : "idle";
    const previous = threadStates?.get(item.id);
    const statusEl = createStatusEmblem(threadState, "conv-status", {
      ...previous, deferWhileHidden: conversationPanel.hidden,
    });
    threadStates?.set(item.id, { prevState: threadState, emblem: statusEl });
    avatarWrap.append(statusEl);
  }
  let badge = null;
  if (unread > 0) {
    badge = document.createElement("span");
    badge.className = "conv-unread";
    badge.textContent = unread > 99 ? "99+" : String(unread);
    if (enter || prevUnread === 0) {
      badge.dataset.unreadAnim = "enter";
      if (enter) badge.style.setProperty("--badge-delay", `${rowIndex * 24 + 45}ms`);
    } else if (unread !== prevUnread) {
      badge.dataset.unreadAnim = "bump";
    }
  } else if (prevUnread > 0 && !enter && !item.message_id) {
    badge = document.createElement("span");
    badge.className = "conv-unread";
    badge.dataset.closing = "true";
    badge.setAttribute("aria-hidden", "true");
    badge.textContent = prevUnread > 99 ? "99+" : String(prevUnread);
    closingBadges?.push(badge);
  }
  if (meta.textContent || badge) {
    const bottom = document.createElement("span");
    bottom.className = "conv-bottom";
    bottom.append(meta);
    if (badge) bottom.append(badge);
    body.append(bottom);
  }
  card.append(avatarWrap, body);
  return card;
}

function showingArchivedConversations() {
  return archivedConversationsButton.getAttribute("aria-pressed") === "true";
}

let listSwitchDir = 0;

function syncConversationTabs() {
  const archived = showingArchivedConversations();
  activeConversationsTab?.setAttribute("aria-pressed", String(!archived));
  activeConversationsTab?.parentNode?.style?.setProperty?.("--list-tab-index", archived ? "1" : "0");
}

const CONVERSATION_ICONS = {
  archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="m9.5 14 2.5 2.5 2.5-2.5"/><path d="M12 11v5.5"/>',
  unarchive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="m9.5 13.5 2.5-2.5 2.5 2.5"/><path d="M12 16.5V11"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
};

function conversationActionButton(key, label) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "quiet conversation-secondary-action";
  button.title = label;
  button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CONVERSATION_ICONS[key]}</svg>`;
  return button;
}

function finalizeClosingBadge(badge) {
  if (typeof requestAnimationFrame !== "function") {
    badge.remove();
    return;
  }
  requestAnimationFrame(async () => {
    const anims = typeof badge.getAnimations === "function" ? badge.getAnimations() : [];
    if (anims.length > 0) {
      await Promise.race([
        Promise.allSettled(anims.map(a => a.finished)),
        new Promise(resolve => {
          const timer = setTimeout(resolve, 320);
          timer?.unref?.();
        }),
      ]);
    }
    badge.remove();
  });
}

function syncConversationsUnreadBadge(count = liveOtherUnread) {
  if (!conversationsButton) return;
  const n = Math.max(0, Number(count) || 0);
  if (n > 0) {
    clearTimeout(headerUnreadClearTimer);
    headerUnreadClearTimer = 0;
    const label = n > 99 ? "99+" : String(n);
    conversationsButton.dataset.unread = label;
    conversationsButton.dataset.unreadText = label;
    if (headerUnreadCount > 0 && n !== headerUnreadCount) {
      clearTimeout(headerUnreadBumpTimer);
      delete conversationsButton.dataset.unreadBump;
      void conversationsButton.offsetWidth;
      conversationsButton.dataset.unreadBump = "1";
      headerUnreadBumpTimer = setTimeout(() => {
        delete conversationsButton.dataset.unreadBump;
        headerUnreadBumpTimer = 0;
      }, 340);
      headerUnreadBumpTimer?.unref?.();
    }
    headerUnreadCount = n;
    return;
  }
  clearTimeout(headerUnreadBumpTimer);
  headerUnreadBumpTimer = 0;
  delete conversationsButton.dataset.unread;
  delete conversationsButton.dataset.unreadBump;
  if (conversationsButton.dataset.unreadText) {
    clearTimeout(headerUnreadClearTimer);
    headerUnreadClearTimer = setTimeout(() => {
      if (!conversationsButton.dataset.unread) delete conversationsButton.dataset.unreadText;
      headerUnreadClearTimer = 0;
    }, 230);
    headerUnreadClearTimer?.unref?.();
  }
  headerUnreadCount = 0;
}

function renderThreads() {
  if (conversationSearch.value.trim()) return;
  recentConversations.replaceChildren();
  const threadIds = new Set(threads.map(item => item.id));
  for (const id of prevThreadStates.keys()) {
    if (!threadIds.has(id)) prevThreadStates.delete(id);
  }
  const archived = showingArchivedConversations();
  const viewingChat = conversationPanel.hidden && favoritesPanel.hidden;
  const enter = animateNextThreadRender;
  const shiftDir = listSwitchDir;
  listSwitchDir = 0;
  if (enter) {
    recentConversations.style?.setProperty?.("--list-shift", `${shiftDir > 0 ? 14 : shiftDir < 0 ? -14 : 0}px`);
  }
  const closingBadges = [];
  const nextRenderedUnread = new Map();
  let rowIndex = 0;
  for (const item of threads) {
    if (Boolean(item.archived) !== archived) continue;
    const actionLabel = archived ? t("conversations.unarchiveLabel") : t("conversations.archiveLabel");
    const archive = conversationActionButton(archived ? "unarchive" : "archive", actionLabel);
    archive.dataset.archiveConversationId = item.id;
    archive.setAttribute("aria-label", t("conversations.archiveAria", { action: actionLabel, preview: item.preview }));
    const remove = conversationActionButton("trash", t("conversations.deleteLabel"));
    remove.className += " danger-action";
    remove.dataset.deleteConversationId = item.id;
    remove.setAttribute("aria-haspopup", "dialog");
    remove.setAttribute("aria-label", t("conversations.deleteAria", { preview: item.preview }));
    const row = document.createElement("div");
    row.className = "conversation-row";
    if (enter) {
      row.dataset.rowEnter = "true";
      row.style.setProperty("--row-delay", `${rowIndex * 24}ms`);
    }
    const prevUnread = renderedThreadUnread.get(item.id) || 0;
    const unread = !viewingChat || item.id !== viewedThreadId() ? Math.max(0, Number(item.unread) || 0) : 0;
    nextRenderedUnread.set(item.id, unread);
    row.append(conversationCard(item, { prevUnread, enter, rowIndex, closingBadges, threadStates: prevThreadStates }), archive, remove);
    recentConversations.append(row);
    rowIndex++;
  }
  for (const badge of closingBadges) finalizeClosingBadge(badge);
  renderedThreadUnread.clear();
  for (const [id, count] of nextRenderedUnread) renderedThreadUnread.set(id, count);
  animateNextThreadRender = false;
  const totalUnread = threads.reduce((sum, item) => (
    !item.archived && (!viewingChat || item.id !== viewedThreadId()) ? sum + Math.max(0, Number(item.unread) || 0) : sum
  ), 0);
  liveOtherUnread = totalUnread;
  syncConversationsUnreadBadge(totalUnread);
  const count = recentConversations.children.length;
  if (listTelemetry) {
    listTelemetry.textContent = `${String(count).padStart(2, "0")} ${archived ? "ARCHIVED" : "CHANNELS"}`;
  }
  if (archived && !count) {
    const emptyBox = document.createElement("div");
    emptyBox.className = "list-empty";
    if (enter && emptyBox.dataset) {
      emptyBox.dataset.rowEnter = "true";
      emptyBox.style?.setProperty?.("--row-delay", "0ms");
    }
    const icon = document.createElement("span");
    icon.className = "list-empty-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/></svg>';
    const label = document.createElement("span");
    label.className = "list-empty-label";
    label.textContent = t("conversations.emptyArchived");
    emptyBox.append(icon, label);
    recentConversations.append(emptyBox);
  }
}

function cancelConversationSearch() {
  clearTimeout(conversationSearchTimer);
  conversationSearchRequest?.abort();
}

function updateConversationSearch(delay = 180) {
  cancelConversationSearch();
  if (!conversationSearch.value.trim()) {
    conversationSearchStatus.hidden = true;
    renderThreads();
    return;
  }
  recentConversations.replaceChildren();
  conversationSearchStatus.textContent = t("conversations.searching");
  conversationSearchStatus.hidden = false;
  conversationSearchTimer = setTimeout(() => void searchConversations(), delay);
}

async function searchConversations(offset = 0, moreButton) {
  if (conversationPanel.hidden || moreButton?.disabled) return;
  const request = conversationSearchRequest = new AbortController();
  const { signal } = request;
  if (moreButton) moreButton.disabled = true;
  conversationSearchStatus.textContent = t("conversations.searching");
  conversationSearchStatus.hidden = false;
  try {
    const { structuredContent: results } = await callTool("chat_search_conversations", {
      query: conversationSearch.value.trim(), conversation_id: viewedThreadId(),
      archived: showingArchivedConversations(), offset,
    }, { signal, timeout: 6000 });
    if (signal.aborted) return;
    moreButton?.remove();
    for (const item of results.matches) recentConversations.append(conversationCard(item));
    conversationSearchStatus.hidden = Boolean(recentConversations.children.length);
    conversationSearchStatus.textContent = t("conversations.noMatches");
    if (results.next_offset != null) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "quiet";
      more.textContent = t("conversations.loadMore");
      more.addEventListener("click", () => void searchConversations(results.next_offset, more));
      recentConversations.append(more);
    }
  } catch {
    if (!signal.aborted) conversationSearchStatus.textContent = t("conversations.searchFailed");
  } finally {
    if (conversationSearchRequest === request) conversationSearchRequest = undefined;
    if (moreButton) moreButton.disabled = false;
  }
}

function forgetConversation(id) {
  const inView = viewedThreadId() === id;
  for (const entry of outboxQueue.values()) {
    if ((entry.targetId || entry.conversation.id) === id) removeOutboxEntry(entry);
  }
  if (id === hostConversation.id) {
    localMessages.length = 0;
    matchedLocalEchoes.clear();
    endReplyWait(replyWait);
  }
  const draft = inView ? composerDraft : composerDrafts.get(id);
  if (draft) {
    for (const item of draft.attachments) releaseAttachment(item);
    draft.attachments.length = draft.quote.length = 0;
    draft.text = "";
    draft.revision = ++lastDraftEdit;
    composerDrafts.delete(id);
  }
  if (inView) {
    conversationStatus = "deleted";
    renderComposerDraft();
    resetRenderedThread();
  }
  threads = threads.filter(item => item.id !== id);
  renderThreads();
  return inView;
}

function syncListViewState() {
  const bodyState = document.body.dataset;
  if (!conversationPanel.hidden || !favoritesPanel.hidden) {
    if (bodyState.listView !== "true") {
      bodyState.listView = "true";
      setStatusEmblem(avatarStatus, avatarStatus?.dataset?.state || "connecting", { deferWhileHidden: true });
    }
  } else {
    delete bodyState.listView;
    flushDeferredEmblem(avatarStatus);
  }
}

function setHeaderPanelOpen(panel, button, open) {
  panel.hidden = !open;
  syncListViewState();
  button.setAttribute("aria-expanded", String(open));
  if (open) {
    const trigger = button.getBoundingClientRect?.();
    const box = panel.getBoundingClientRect?.();
    if (trigger && box) {
      panel.style.setProperty("--conversation-origin", `${trigger.left + trigger.width / 2 - box.left}px`);
    }
  }
}

function setConversationPanelOpen(open) {
  if (open && !favoritesPanel.hidden) closeFavoritesPanel(false, { immediate: true });
  if (open) {
    renderedThreadUnread.clear();
    animateNextThreadRender = true;
  }
  setHeaderPanelOpen(conversationPanel, conversationsButton, open);
  if (open) updateConversationSearch();
  else {
    cancelConversationSearch();
    const active = threads.find(entry => entry.id === viewedThreadId());
    if (active?.unread) {
      active.unread = 0;
      renderThreads();
      scheduleSync();
    } else if (favoritesPanel.hidden && threads.length) {
      renderThreads();
    }
    syncSearchIslandState(conversationSearch);
  }
  updateControls();
}

async function callTool(name, args = {}, options) {
  const result = await app.callServerTool({ name, arguments: args }, options);
  if (result.isError) {
    throw new Error(result.content?.[0]?.text || t("rpc.requestFailed"));
  }
  return result;
}

function isMissingTool(error, name) {
  const detail = error.message || "";
  return error.code === -32601
    || ((/\btools?\b/i.test(detail) || detail.includes(name))
      && /\b(?:unknown|unrecognized|not found|not registered|not available|no such|no tool|does not exist|unsupported)\b/i.test(detail));
}

function renderLanguageChoices() {
  if (!languageChoices) return;
  const pref = getLanguagePref();
  for (const button of languageChoices.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.language === pref));
  }
}

function renderSenderSettings() {
  if (!settingsDialog.open || updatingSenderSettings) return;
  renderLanguageChoices();
  senderToggle.checked = targetSenderEnabled === true;
  senderToggle.disabled = typeof targetSenderEnabled !== "boolean";
  senderStatus.dataset.state = senderToggle.disabled ? "error" : !targetSenderEnabled ? "off" : targetSenderOnline ? "online" : "waiting";
  senderStatus.textContent = senderToggle.disabled ? t("settings.statusUnavailable")
    : !targetSenderEnabled ? t("settings.statusOff")
    : targetSenderOnline ? t("settings.statusOnline") : t("settings.statusWaiting");
  senderLogs.hidden = !targetSenderEnabled || targetSenderOnline || !senderLogs.lastElementChild.textContent;
  document.getElementById("runtime-sender").textContent = senderStatus.textContent;
}

async function changeSenderSettings(enabled) {
  if (updatingSenderSettings) return;
  updatingSenderSettings = true;
  senderToggle.disabled = true;
  senderLogs.hidden = true;
  senderError.hidden = true;
  senderStatus.dataset.state = "waiting";
  senderStatus.textContent = enabled === undefined ? t("settings.reading") : t("settings.saving");
  cancelSyncRequest();
  try {
    const { structuredContent } = await callTool("chat_sender_settings", enabled === undefined ? {} : { enabled });
    targetSenderEnabled = structuredContent.enabled;
    targetSenderOnline = structuredContent.online;
    senderLogs.lastElementChild.textContent = structuredContent.logs || "";
  } catch (error) {
    senderError.textContent = isMissingTool(error, "chat_sender_settings")
      ? t("settings.reloadMcp") : error.message || t("settings.updateFailed");
    senderError.hidden = false;
  } finally {
    updatingSenderSettings = false;
    renderSenderSettings();
    updateControls();
    cancelSyncRequest();
    scheduleSync();
  }
}

function selectSettingsTab(tab) {
  const previous = settingsTabs.findIndex(button => button.getAttribute("aria-selected") === "true");
  const offset = Math.sign(settingsTabs.indexOf(tab) - previous) * 12;
  settingsDialog.style.setProperty("--tab-shift", offset + "px");
  for (const button of settingsTabs) {
    const current = tab === button;
    button.tabIndex = current ? 0 : -1;
    button.setAttribute("aria-selected", String(current));
    document.getElementById(button.getAttribute("aria-controls")).hidden = !current;
  }
  if (!workflowSettings.hidden && workflowFields.disabled) void editWorkflow();
  if (!runtimeSettings.hidden && runtimeFields.disabled) void editRuntime();
}

function expandInstruction(expanded) {
  workflowExpand.setAttribute("aria-expanded", String(expanded));
  workflowExpand.dataset.i18n = expanded ? "settings.collapse" : "settings.expand";
  workflowExpand.textContent = t(workflowExpand.dataset.i18n);
  document.getElementById("workflow-options").inert = expanded;
}

function updateWorkflowControls() {
  const dirty = workflowContextLimit.value !== workflowContextLimit.defaultValue
    || workflowInstruction.value !== workflowInstruction.defaultValue
    || [...workflowFields.querySelectorAll("input[type=radio]")].some(radio => radio.checked !== radio.defaultChecked);
  workflowSave.disabled = workflowUndo.disabled = !dirty;
  workflowRestore.disabled = workflowInstruction.value === workflowDefault;
  workflowStatus.classList.remove("error");
  workflowStatus.textContent = dirty ? t("settings.unsaved") : "";
}

async function editWorkflow(save = false) {
  if (workflowBusy) return;
  const contextLimit = Number(workflowContextLimit.value);
  if (save && (!workflowContextLimit.value.trim() || !Number.isInteger(contextLimit)
      || (contextLimit !== 0 && (contextLimit < 1000 || contextLimit > 10000000)))) {
    expandInstruction(false);
    workflowStatus.textContent = t("settings.workflowInvalidLimit");
    workflowStatus.classList.add("error");
    workflowContextLimit.focus();
    return;
  }
  const args = save ? {
    reply_target: workflowSettings.elements.namedItem("reply_target").value,
    reviewer: workflowSettings.elements.namedItem("reviewer").value,
    context_limit: contextLimit,
    instruction: workflowInstruction.value,
  } : {};
  workflowBusy = true;
  workflowFields.disabled = true;
  workflowStatus.classList.remove("error");
  workflowStatus.textContent = t(save ? "settings.saving" : "settings.reading");
  try {
    const { structuredContent: config } = await callTool("chat_workflow_settings", args);
    workflowDefault = config.default_instruction;
    for (const radio of workflowFields.querySelectorAll("input[type=radio]")) {
      radio.defaultChecked = radio.checked = radio.value === config[radio.name];
    }
    workflowContextLimit.defaultValue = workflowContextLimit.value = String(config.context_limit);
    workflowInstruction.defaultValue = workflowInstruction.value = config.instruction;
    updateWorkflowControls();
    workflowFields.disabled = false;
    workflowStatus.textContent = save ? t("settings.workflowSaved") : "";
  } catch (error) {
    workflowFields.disabled = !save;
    workflowStatus.classList.add("error");
    workflowStatus.textContent = isMissingTool(error, "chat_workflow_settings")
      ? t("settings.reloadMcp") : error.message || t("settings.statusUnavailable");
  } finally {
    workflowBusy = false;
  }
}

function displayCodexProbe(info) {
  const native = info.codex_probe;
  runtimeModels.replaceChildren();
  runtimeLogin.hidden = !native?.requires_login;
  document.getElementById("runtime-login-command").textContent = info.login_command || "";
  runtimeProbe.textContent = info.codex_error || "";
  runtimeProbe.dataset.state = info.codex_error ? "error" : "off";
  if (!native) return;
  if (native.requires_login || !native.models.length) {
    runtimeProbe.dataset.state = "waiting";
    runtimeProbe.textContent = t(native.requires_login ? "settings.codexLoginRequired" : "settings.codexNoModels");
    return;
  }
  runtimeProbe.dataset.state = "online";
  runtimeProbe.textContent = t("settings.codexConnected", { count: native.models.length });
  for (const model of native.models) {
    const name = document.createElement("dt");
    name.textContent = model.model;
    if (model.default) {
      const mark = document.createElement("span");
      mark.textContent = t("settings.defaultModel");
      name.append(mark);
    }
    const efforts = document.createElement("dd");
    for (const effort of model.efforts) {
      const label = document.createElement(effort === model.default_effort ? "strong" : "span");
      label.textContent = effort;
      efforts.append(label);
    }
    if (!efforts.childElementCount) efforts.textContent = "—";
    runtimeModels.append(name, efforts);
  }
}

function updateRuntimeDraft() {
  runtimeSave.disabled = runtimeCodexExe.value === runtimeCodexExe.defaultValue;
  runtimeStatus.classList.remove("error");
  runtimeStatus.textContent = runtimeSave.disabled ? "" : t("settings.runtimeDraft");
}

async function editRuntime(save = false, probe = false) {
  if (runtimeBusy) return;
  runtimeBusy = true;
  runtimeFields.disabled = true;
  runtimeStatus.classList.remove("error");
  runtimeStatus.textContent = t(save ? "settings.saving" : probe ? "settings.checking" : "settings.reading");
  displayCodexProbe({});
  try {
    const { structuredContent: info } = await callTool("chat_runtime_settings", {
      ...(save || probe ? { codex_exe: runtimeCodexExe.value } : {}),
      check_only: probe,
    });
    if (!probe) {
      runtimeCodexExe.value = info.codex_exe;
      runtimeCodexExe.defaultValue = info.codex_exe;
    }
    document.getElementById("runtime-version").textContent = info.version;
    document.getElementById("runtime-python").textContent = info.python_version + " · " + info.python;
    document.getElementById("runtime-data-dir").textContent = info.data_dir;
    document.getElementById("runtime-codex-home").textContent = info.codex_home;
    document.getElementById("runtime-dependencies").textContent = t(info.isolated ? "settings.isolatedRuntime" : "settings.systemRuntime")
      + " · " + Object.entries(info.dependencies).map(([name, version]) => name + " " + (version || "—")).join(" · ");
    document.getElementById("runtime-tasks").textContent = String(info.active_tasks);
    const detected = document.getElementById("runtime-codex-detected");
    detected.textContent = info.codex_detected || (info.codex_error ? "" : t("settings.codexMissing"));
    displayCodexProbe(info);
    detected.classList.toggle("error", !info.codex_detected);
    document.getElementById("runtime-setup").hidden = info.isolated;
    runtimeSetupCommand.textContent = info.setup_command;
    runtimeFields.disabled = false;
    updateRuntimeDraft();
    if (save) runtimeStatus.textContent = t("settings.runtimeSaved");
    document.getElementById("runtime-busy-warning").hidden = !info.active_tasks;
  } catch (error) {
    runtimeFields.disabled = !save && !probe;
    runtimeStatus.classList.add("error");
    runtimeStatus.textContent = isMissingTool(error, "chat_runtime_settings")
      ? t("settings.reloadMcp") : error.message || t("settings.statusUnavailable");
  } finally {
    runtimeBusy = false;
  }
}

function openSettings(trigger) {
  if (settingsButton.disabled || settingsDialog.open) return;
  closeMenu(true);
  renderLanguageChoices();
  expandInstruction(false);
  workflowFields.disabled = true;
  workflowStatus.textContent = "";
  runtimeFields.disabled = true;
  runtimeStatus.textContent = "";
  selectSettingsTab(settingsTabs[0]);
  showDialogAt(settingsDialog, trigger);
  void changeSenderSettings();
}

function showConversationError(message, openSenderSettings = false) {
  if (openSenderSettings || message.includes("启用跨会话发送")) {
    setConversationPanelOpen(false);
    openSettings(conversationsButton);
    if (settingsDialog.open) {
      senderError.textContent = message;
      senderError.hidden = false;
    }
  }
  setError(message);
}

function openCodex(trigger, receipt) {
  if (!viewedThreadId() || codexDialog.open) return;
  closeMenu(true);
  codexView = { conversation: viewedThreadId(), jobId: receipt.codex.job_id, controller: new AbortController(), cursor: 0 };
  codexErrorLine.hidden = true;
  codexDialog.dataset.outcome = receipt.codex.outcome || "";
  codexLog.replaceChildren();
  document.getElementById("codex-usage").textContent = "";
  const ids = document.getElementById("codex-identifiers");
  ids.open = false;
  const list = ids.querySelector("dl");
  list.replaceChildren();
  for (const key of ["job_id", "thread_id", "turn_id"]) {
    const id = receipt.codex[key];
    if (!id) continue;
    const label = document.createElement("dt");
    label.textContent = t("codex." + key);
    const value = document.createElement("dd");
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "quiet";
    copy.textContent = t("settings.copy");
    copy.setAttribute("aria-label", copy.textContent + " " + label.textContent);
    copy.addEventListener("click", () => void copyPanelValue(copy, id));
    value.append(id, copy);
    list.append(label, value);
  }
  codexFailureReason.hidden = false;
  codexFailureReason.textContent = receipt.text;
  document.getElementById("codex-title").textContent = codexFailureTitle(receipt.codex.outcome) || t("codex.title");
  showDialogAt(codexDialog, trigger);
  codexLog.parentElement.scrollTop = 0;
  void receiveCodexEvents(codexView);
}

function codexError(view, error) {
  if (view !== codexView) return;
  codexErrorLine.textContent = String(error?.message || error);
  codexErrorLine.hidden = false;
  codexLogState.textContent = "";
  codexRetry.hidden = false;
}

function codexEventText(event) {
  const method = event.method;
  if (method === "turn/started") return t("codex.turnStarted");
  if (method === "turn/completed") {
    const status = {
      completed: t("codex.completed"), interrupted: t("codex.interrupted"), failed: t("codex.failed"),
    }[event.status] || event.status;
    return status;
  }
  if (method === "error") return event.reason;
  if (method === "item/completed" && event.kind === "agentMessage") return event.text;
  if (method === "item/started" || method === "item/completed") {
    const kind = {
      commandExecution: t("codex.kind.commandExecution"), fileChange: t("codex.kind.fileChange"),
      mcpToolCall: t("codex.kind.mcpToolCall"), dynamicToolCall: t("codex.kind.dynamicToolCall"),
      webSearch: t("codex.kind.webSearch"),
    }[event.kind];
    if (!kind) return "";
    const stage = method === "item/started" ? t("codex.stage.started")
      : ({ failed: t("codex.stage.failed"), declined: t("codex.stage.declined") }[event.status] || t("codex.stage.done"));
    const details = event.exitCode != null ? t("codex.exitCode", { code: event.exitCode })
      : event.files != null ? t("codex.fileCount", { count: event.files }) : event.tool;
    return [[kind, stage].join(getLocale() === "en" ? " " : ""), details].filter(Boolean).join(" · ");
  }
  if (method === "request/answered") return t("codex.requestAnswered");
  return "";
}

const codexApprovalLabels = method => ({
  "item/commandExecution/requestApproval": [t("codex.approval.commandPrompt"), t("codex.approval.commandAccept"), t("codex.approval.commandDecline")],
  "item/fileChange/requestApproval": [t("codex.approval.filePrompt"), t("codex.approval.fileAccept"), t("codex.approval.fileDecline")],
  "item/permissions/requestApproval": [t("codex.approval.permPrompt"), t("codex.approval.permAccept"), t("codex.approval.permDecline")],
}[method]);

function drawCodexApproval(box, request, messageId, actionButton) {
  const [title, acceptLabel, declineLabel] = codexApprovalLabels(request.method);
  const { reason, availableDecisions, grantRoot } = request.details;
  const shortReason = reason?.trim();
  const hasReason = Boolean(shortReason && !/[\r\n]/.test(shortReason));

  const row = document.createElement("div");
  row.className = "codex-approval-row";
  const description = document.createElement("button");
  description.type = "button";
  description.className = "codex-approval-description";
  const headingEl = document.createElement("strong");
  headingEl.className = "codex-approval-title";
  headingEl.textContent = title;
  description.append(headingEl);
  if (hasReason) {
    const reasonEl = document.createElement("span");
    reasonEl.className = "codex-approval-reason";
    reasonEl.textContent = shortReason;
    description.append(reasonEl);
  }
  description.setAttribute("aria-expanded", "false");

  const panel = document.createElement("div");
  panel.className = "codex-approval-details";
  panel.id = "codex-approval-details-" + messageId;
  panel.setAttribute("popover", "manual");
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", t("codex.approval.detailsAria"));
  panel.tabIndex = 0;
  panel.addEventListener("wheel", event => event.stopPropagation(), { passive: true });
  description.setAttribute("aria-controls", panel.id);

  const labels = {
    command: t("codex.approval.command"), cwd: t("codex.approval.cwd"), reason: t("codex.approval.reason"),
    files: t("codex.approval.files"), grantRoot: t("codex.approval.grantRoot"),
    permissions: t("codex.approval.permissions"), additionalPermissions: t("codex.approval.additionalPermissions"),
    networkApprovalContext: t("codex.approval.network"), availableDecisions: t("codex.approval.decisions"),
    kind: t("codex.approval.kind"), environmentId: t("codex.approval.envId"),
  };
  for (const [key, value] of Object.entries(request.details)) {
    const heading = document.createElement("div");
    heading.className = "codex-approval-detail-label";
    heading.textContent = Object.hasOwn(labels, key) ? labels[key] : key;
    const detail = document.createElement("pre");
    detail.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
    panel.append(heading, detail);
  }
  if (!panel.firstElementChild) panel.textContent = t("codex.approval.noDetails");

  const reject = availableDecisions && !availableDecisions.includes("decline") && availableDecisions.includes("cancel")
    ? "cancel" : "decline";
  const actions = [
    ["acceptForSession", grantRoot ? t("codex.approval.acceptSessionRoot") : t("codex.approval.acceptSession"), "m2 12 4 4L16 6m-5 9 2 2L23 7"],
    ["accept", acceptLabel, "m5 12 4 4L19 6"],
    [reject, reject === "cancel" ? t("codex.approval.cancelRequest") : declineLabel, "m6 6 12 12M18 6 6 18"],
  ];
  row.append(description);
  for (const [action, label, path] of actions) {
    if (availableDecisions && !availableDecisions.includes(action)) continue;
    const button = actionButton(label, action);
    button.className = "message-status-action codex-approval-action";
    button.dataset.action = action;
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = `<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg></span>`;
    row.append(button);
  }
  box.append(row, panel);

  let pinned = false;
  function showDetails(open) {
    if (box.hidden || panel.matches(":popover-open") === open) return;
    if (open) panel.showPopover({ source: description });
    else panel.hidePopover();
    description.setAttribute("aria-expanded", String(open));
  }
  box.addEventListener("pointerenter", event => {
    if (event.pointerType !== "touch") showDetails(true);
  });
  box.addEventListener("pointerleave", event => {
    if (event.pointerType !== "touch" && !pinned && !box.matches(":focus-within")) showDetails(false);
  });
  box.addEventListener("focusin", () => showDetails(true));
  box.addEventListener("focusout", event => {
    if (!pinned && !box.contains(event.relatedTarget) && !box.matches(":hover")) showDetails(false);
  });
  description.addEventListener("click", () => {
    pinned = !pinned;
    showDetails(pinned);
  });
  box.addEventListener("keydown", event => {
    if (event.key !== "Escape" || !panel.matches(":popover-open")) return;
    event.preventDefault();
    pinned = false;
    if (panel.contains(event.target)) description.focus();
    showDetails(false);
  });
}

function drawCodexRequest(conversation, jobId, request, messageId, question) {
  const box = document.createElement("fieldset");
  const approval = Boolean(codexApprovalLabels(request.method));
  box.className = approval ? "codex-request codex-approval" : "codex-request";
  const inputs = new Map();
  if (!approval) {
    const legend = document.createElement("legend");
    legend.textContent = t("codex.question.legend");
    box.append(legend);
    for (const q of request.details.questions) {
      const label = document.createElement("label");
      label.textContent = q.question;
      const select = q.options?.length && !q.isOther;
      const input = document.createElement(select ? "select" : "input");
      if (select) {
        for (const text of ["", ...q.options.map(o => o.label)]) {
          const option = document.createElement("option");
          option.value = text;
          option.textContent = text || t("codex.question.selectPlaceholder");
          input.append(option);
        }
      } else {
        input.type = q.isSecret ? "password" : "text";
        input.placeholder = (q.options || []).map(o => o.label).join(" / ");
      }
      label.append(input);
      box.append(label);
      inputs.set(q.id, input);
    }
  }
  function actionButton(label, action) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dialog-cancel";
    button.textContent = label;
    button.addEventListener("click", async () => {
      if (conversation !== viewedThreadId() || box.disabled || button.disabled) return;
      box.disabled = true;
      const description = box.querySelector(".codex-approval-description");
      const originalNodes = description
        ? Array.from(description.children).filter(node => !node.classList?.contains?.("codex-pearl-canvas"))
        : [];
      if (description) {
        for (const node of originalNodes) node.remove();
        const sendingEl = document.createElement("span");
        sendingEl.className = "codex-approval-sending";
        sendingEl.textContent = t("codex.question.sending");
        description.append(sendingEl);
      }
      const errorLine = box.querySelector(".codex-request-error");
      if (approval && errorLine) errorLine.hidden = true;
      try {
        await callTool("chat_codex_answer", {
          conversation_id: conversation, job_id: jobId, thread_id: request.threadId,
          turn_id: request.turnId, request_id: request.requestId, action,
          answers: Object.fromEntries([...inputs].map(([id, input]) => [id, input.value])),
        }, { timeout: 10000 });
        if (approval) {
          const details = box.querySelector(".codex-approval-details");
          if (details?.matches(":popover-open")) details.hidePopover();
          box.hidden = true;
          if (question) question.hidden = false;
        }
        if (conversation === viewedThreadId()) {
          cancelSyncRequest();
          scheduleSync();
        }
      } catch (error) {
        box.disabled = false;
        if (description) {
          description.querySelector(".codex-approval-sending")?.remove();
          for (const node of originalNodes) description.append(node);
        }
        if (conversation === viewedThreadId()) scheduleSync();
        let line = box.querySelector(".codex-request-error");
        if (!line) {
          line = document.createElement("p");
          line.className = "codex-request-error";
          line.setAttribute("role", "alert");
          box.append(line);
        }
        line.textContent = error.message || String(error);
        line.hidden = false;
      }
    });
    return button;
  }
  if (approval) drawCodexApproval(box, request, messageId, actionButton);
  else box.append(actionButton(t("codex.question.sendAnswer"), "answer"));
  return box;
}

function updateCodexBubble(bubble, message) {
  if (!message.codex) return;
  const title = message.codex.done && message.codex.job_id && codexFailureTitle(message.codex.outcome);
  if (title && !bubble.querySelector(".codex-failure")) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "message-status-action codex-failure";
    button.title = t("codex.viewTitle", { title });
    button.setAttribute("aria-label", button.title);
    button.setAttribute("aria-haspopup", "dialog");
    button.innerHTML = `<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${MESSAGE_ICONS.failure}</svg></span>`;
    button.addEventListener("click", () => openCodex(button, message));
    bubble.append(button);
  }
  const delivery = message.codex.done && message.codex.delivery;
  if (delivery) {
    let status = bubble.querySelector(".codex-delivery");
    if (!status) {
      status = document.createElement(title ? "small" : "button");
      status.className = "codex-delivery";
      if (!title) {
        status.type = "button";
        status.setAttribute("aria-haspopup", "dialog");
        status.addEventListener("click", () => openCodex(status, message));
      }
      bubble.append(status);
    }
    if (status.dataset.delivery !== delivery) status.dataset.delivery = delivery;
    const outcome = message.codex.outcome || (title ? "failed" : "completed");
    if (status.dataset.outcome !== outcome) status.dataset.outcome = outcome;
    const label = {
      queued: targetSenderEnabled === false ? t("codex.receipt.queuedNeedSender") : t("codex.receipt.queued"),
      sending: t("codex.receipt.sending"), sent: t("codex.receipt.sent"), failed: t("codex.receipt.failed"),
      unconfirmed: t("codex.receipt.unconfirmed"), too_long: t("codex.receipt.tooLong"),
    }[delivery] || "";
    if (status.textContent !== label) status.textContent = label;
    if (!title) {
      status.title = t("codex.viewTitle", { title: t("codex.title") });
      status.setAttribute("aria-label", label + " · " + status.title);
    }
  }
  if (!("request_id" in message.codex)) return;
  const request = message.codex_request;
  const form = bubble.querySelector(".codex-request");
  const question = bubble.querySelector("p");
  if (request && !form) bubble.append(drawCodexRequest(viewedThreadId(), message.codex.job_id, request, message.id, question));
  if (!request && form) form.remove();
  if (question && question.hidden !== Boolean(request && !form?.hidden)) question.hidden = Boolean(request && !form?.hidden);
  const { reply, execution } = message.codex;
  if (reply || execution) {
    let status = bubble.querySelector(".codex-reply");
    if (!status) {
      status = document.createElement("div");
      status.className = "codex-reply";
      status.setAttribute("role", "status");
      bubble.append(status);
    }
    if (reply === "已同意" || reply === "本会话已允许") status.dataset.decision = "accepted";
    else if (reply === "已拒绝" || reply === "已取消") status.dataset.decision = "rejected";
    else delete status.dataset.decision;
    const reviewerName = reply && message.codex.reviewed_by === "assistant" ? chatName.textContent : "";
    const decision = reply || execution || "";
    if (status.textContent !== (reviewerName ? reviewerName + " " + decision : decision)) {
      if (reviewerName) {
        const reviewer = document.createElement("span");
        reviewer.className = "codex-reviewer";
        reviewer.textContent = reviewerName;
        status.replaceChildren(reviewer, " " + decision);
      } else status.textContent = decision;
    }
  }
}

async function receiveCodexEvents(view) {
  codexRetry.hidden = true;
  codexErrorLine.hidden = true;
  codexLogState.textContent = t("codex.loading");
  try {
    while (view === codexView) {
      const { structuredContent: state } = await callTool("chat_codex_events", {
        conversation_id: view.conversation, job_id: view.jobId, after: view.cursor,
      }, { signal: view.controller.signal, timeout: 30_000 });
      if (view !== codexView || view.controller.signal.aborted || state.job_id !== view.jobId) return;
      codexLogState.textContent = "";
      if (state.missed) {
        const gap = document.createElement("li");
        gap.textContent = t("codex.missedEvents");
        codexLog.append(gap);
      }
      for (const event of state.events) {
        if (event.method === "thread/tokenUsage/updated") {
          document.getElementById("codex-usage").textContent = t("codex.tokens", { tokens: event.tokens });
        } else if (["connection/error", "dispatch/rejected"].includes(event.method)) {
          if (event.reason) codexFailureReason.textContent = event.reason;
        } else {
          if (event.method === "turn/completed" && event.reason) codexFailureReason.textContent = event.reason;
          const text = codexEventText(event);
          if (!text) continue;
          const row = document.createElement("li");
          row.textContent = text;
          row.dataset.kind = event.kind || event.method;
          row.toggleAttribute("data-problem", event.method === "error" || event.status === "failed"
            || event.status === "declined" || Boolean(event.exitCode));
          codexLog.append(row);
        }
      }
      while (codexLog.children.length > 100) codexLog.firstElementChild.remove();
      view.cursor = state.cursor;
      if (state.done) {
        if (!codexLog.childElementCount) codexLogState.textContent = t("codex.emptyLog");
        return;
      }
    }
  } catch (error) { if (!view.controller.signal.aborted) codexError(view, error); }
}

codexRetry.addEventListener("click", () => {
  if (codexView && !codexRetry.hidden) void receiveCodexEvents(codexView);
});
document.getElementById("close-codex").addEventListener("click", () => void closeDialog(codexDialog));
codexDialog.addEventListener("close", () => {
  if (codexDialog.open) return;
  codexView?.controller.abort();
  codexView = undefined;
});

function applyUiLocale() {
  applyDomTranslations(document);
  renderLanguageChoices();
  applyProfile({ name: savedProfileName, avatar: savedProfileAvatar });
  updateVoiceTitle();
  for (const row of messages.children) {
    if (row.dataset.parked) continue;
    const message = rowMessages.get(row);
    if (!message) continue;
    if (row.dataset.sender === "user") row.querySelector(".bubble")?.setAttribute("aria-label", messageAuthor(message));
    const favMark = row.querySelector(".favorite-mark");
    if (favMark) {
      favMark.title = t("favorites.marked");
      favMark.setAttribute("aria-label", t("favorites.marked"));
    }
    const expedite = row.querySelector(".expedite-chip");
    if (expedite) {
      expedite.title = t("msg.expediteTitle");
      expedite.setAttribute("aria-label", t("msg.expediteAria"));
      expedite.innerHTML = `<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${MESSAGE_ICONS.expedite}</svg>${t("msg.expediteLabel")}</span>`;
    }
    const reactions = row.dataset.reactions ? JSON.parse(row.dataset.reactions) : [];
    row.querySelectorAll(".reaction-badge").forEach((button, index) => {
      if (reactions[index]) setReactionLabel(button, reactions[index]);
    });
    if (row.dataset.sender === "user") refreshMessageStatus(row);
  }
  renderThreads();
  if (!favoritesPanel.hidden) renderFavorites();
  else refreshFavoriteControls();
  if (!stickerSheet.hidden) renderStickerSheet();
  else renderStickerSuggestions();
  if (messages.dataset.selecting) refreshSelection();
  renderSenderSettings();
  diffView.retranslate();
  renderAttachments();
  updateControls();
}

function applyProfile(profile) {
  let localeChanged = false;
  if (profile.language !== undefined) {
    localeChanged = setLanguagePref(profile.language);
    renderLanguageChoices();
  }
  savedProfileName = profile.name || "";
  savedProfileAvatar = profile.avatar || "";
  const name = savedProfileName || defaultName();
  const nameChanged = chatName.textContent !== name;
  const avatar = savedProfileAvatar || defaultAvatar;
  chatName.textContent = name;
  chatName.title = name;
  document.title = t("brand.docTitle", { name });
  headerAvatar.src = avatar;
  headerAvatar.alt = name;
  menuAvatar.src = avatar;
  menuPartner.textContent = name;
  avatarButton.setAttribute("aria-label", t("header.avatarAria", { name }));
  voiceButton.setAttribute("aria-label", t("header.voiceAria", { name }));
  updateControls();
  for (const image of document.querySelectorAll(".mini-avatar img")) image.src = avatar;
  for (const image of document.querySelectorAll(".conv-avatar img")) image.src = avatar;
  for (const mini of document.querySelectorAll(".mini-avatar")) mini.title = avatarButton.title;
  if (nameChanged) {
    favoriteProfileFilter.textContent = name;
    for (const reviewer of messages.querySelectorAll(".codex-reviewer")) reviewer.textContent = name;
    for (const row of messages.children) {
      if (row.dataset.parked) continue;
      if (row.dataset.sender === "assistant") row.querySelector(".bubble")?.setAttribute("aria-label", name);
      if (!row.dataset.reactions) continue;
      const reactions = JSON.parse(row.dataset.reactions);
      row.querySelectorAll(".reaction-badge").forEach((button, index) => {
        if (reactions[index].assistant) setReactionLabel(button, reactions[index]);
      });
    }
    if (!favoritesPanel.hidden) renderFavorites();
  }
  renderQuote();
  if (localeChanged) applyUiLocale();
}

function loadProfile() {
  profileLoad ??= callTool("chat_profile", {}, { timeout: 6000 })
    .then(({ structuredContent }) => {
      applyProfile(structuredContent);
      return structuredContent;
    })
    .finally(() => { profileLoad = undefined; });
  return profileLoad;
}

function setProfileError(text = "") {
  profileError.textContent = text;
  profileError.hidden = !text;
}

function showProfileSpeechRate() {
  const rate = Number(profileSpeechRate.value);
  const multiplier = rate.toFixed(1) + "×";
  profileSpeechRateValue.textContent = multiplier;
  profileSpeechRate.setAttribute("aria-valuetext", multiplier);
  profileSpeechSlider.style.setProperty("--speech-progress", ((rate - 0.8) / 0.7 * 100) + "%");
}

function setProfileAvatar(url) {
  profileThumbnail.src = url || defaultAvatar;
  resetProfileAvatar.disabled = !url;
}

function setProfileBackground(url) {
  profileBackground.hidden = !url;
  if (url) profileBackground.src = url;
  else profileBackground.removeAttribute("src");
  resetProfileBackground.disabled = !url;
}

async function openProfileEditor() {
  if (avatarButton.disabled || profileDialog.open) return;
  if (activeMenu?.menu === moreMenu) closeMenu(true);
  if (errorLine.dataset.source === "profile") setError();
  try {
    const profile = await loadProfile();
    if (profileDialog.open) return;
    profileName.defaultValue = chatName.textContent;
    profileName.value = profileName.defaultValue;
    profileSpeechRate.defaultValue = String(profile.speech_rate ?? 1);
    profileSpeechRate.value = profileSpeechRate.defaultValue;
    showProfileSpeechRate();
    profileAutoSearchStickers.defaultChecked = profile.auto_search_stickers ?? true;
    profileAutoSearchStickers.checked = profileAutoSearchStickers.defaultChecked;
    savedEnthusiasm = profile.sticker_enthusiasm ?? "medium";
    for (const option of enthusiasmOptions) option.checked = option.value === savedEnthusiasm;
    defaultPersona = profile.default_persona ?? "";
    profilePersona.defaultValue = profile.persona ?? defaultPersona;
    profilePersona.value = profilePersona.defaultValue;
    profileFile.value = "";
    profileBackgroundFile.value = "";
    draftAvatar = undefined;
    draftBackground = undefined;
    setProfileAvatar(profile.avatar || "");
    setProfileBackground(profile.background || "");
    setProfileError();
    profileDialog.showModal();
    profileLenses?.open();
  } catch {
    setError(t("profile.loadFailed"), "profile");
  }
}

async function previewProfileFile(picker, isBackground = false) {
  const file = picker.files?.[0];
  picker.value = "";
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) {
    setProfileError(t("profile.imgTooBig"));
    return;
  }
  if (isBackground && (file.type ? !PROFILE_IMAGE_TYPES.has(file.type) : !/\.(?:jpe?g|png|webp)$/i.test(file.name))) {
    setProfileError(t("profile.bgFormat"));
    return;
  }
  profileFields.disabled = true;
  setProfileError();
  try {
    const image = await createImageBitmap(file);
    const canvas = document.createElement("canvas");
    try {
      const context = canvas.getContext?.("2d");
      if (!context) {
        setProfileError(t("profile.imgReadFailed"));
        return;
      }
      if (isBackground) {
        let scale = Math.min(1, 1600 / Math.max(image.width, image.height));
        for (let attempt = 0; attempt < 4; attempt++, scale *= 0.72) {
          canvas.width = Math.max(1, Math.round(image.width * scale));
          canvas.height = Math.max(1, Math.round(image.height * scale));
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          const uri = canvas.toDataURL("image/webp", 0.84 - attempt * 0.06);
          const comma = uri.indexOf(",");
          if (uri.startsWith("data:image/") && comma >= 0 && uri.length - comma - 1 <= MAX_BACKGROUND_DATA_LENGTH) {
            draftBackground = uri;
            setProfileBackground(uri);
            return;
          }
        }
        setProfileError(t("profile.bgTooBig"));
      } else {
        canvas.width = canvas.height = 256;
        const side = Math.min(image.width, image.height);
        context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side,
          0, 0, canvas.width, canvas.height);
        draftAvatar = canvas.toDataURL("image/webp", 0.92);
        setProfileAvatar(draftAvatar);
      }
    } finally {
      image.close?.();
    }
  } catch {
    setProfileError(t("profile.imgInvalid"));
  } finally {
    profileFields.disabled = false;
  }
}

async function saveProfile() {
  if (profileFields.disabled || profileDialog.hasAttribute("data-closing")) return;
  const name = profileName.value.trim();
  if (!name) {
    setProfileError(t("profile.nameRequired"));
    profileLenses?.showIdentity();
    profileName.focus();
    return;
  }
  profileFields.disabled = true;
  setProfileError();
  try {
    const args = {};
    if (name !== profileName.defaultValue) args.name = name;
    if (draftAvatar !== undefined) args.avatar = draftAvatar;
    if (draftBackground !== undefined) args.background = draftBackground;
    if (profilePersona.value !== profilePersona.defaultValue) args.persona = profilePersona.value;
    if (profileSpeechRate.value !== profileSpeechRate.defaultValue) args.speech_rate = Number(profileSpeechRate.value);
    if (profileAutoSearchStickers.checked !== profileAutoSearchStickers.defaultChecked) {
      args.auto_search_stickers = profileAutoSearchStickers.checked;
    }
    const enthusiasm = enthusiasmOptions.find(option => option.checked)?.value;
    if (enthusiasm && enthusiasm !== savedEnthusiasm) args.sticker_enthusiasm = enthusiasm;
    const { structuredContent } = await callTool("chat_profile", args, { timeout: 6000 });
    applyProfile(structuredContent);
    await closeDialog(profileDialog);
  } catch (error) {
    setProfileError(error.message || t("profile.saveFailed"));
  } finally {
    profileFields.disabled = false;
  }
}

let activeVoiceRow;
let voiceWaves;

function setVoiceMessageState(row, state) {
  if (activeVoiceRow === row && row?.dataset.voiceState === state) return;
  if (activeVoiceRow && activeVoiceRow !== row) {
    delete activeVoiceRow.dataset.voiceState;
    delete activeVoiceRow.dataset.voiceTail;
  }
  activeVoiceRow = row;
  if (row) {
    row.dataset.voiceState = state;
    row.dataset.voiceTail = "true";
  }
  if (state === "speaking") voiceButton.dataset.playing = "true";
  else delete voiceButton.dataset.playing;
  voiceWaves?.update(row?.querySelector(".bubble")?.querySelector("p"), state);
}

function setVoiceStatus(text = "") {
  voiceStatus.textContent = text;
  voiceStatus.hidden = !text;
}

function stopSpeech(turnOff = false) {
  speechNeedsSync = true;
  if (turnOff) nextVoiceWarmAt = 0;
  speechRetryAt = 0;
  if (turnOff || !speechRequest?.warming) speechRequest?.controller.abort();
  setVoiceMessageState();
  setVoiceStatus();
  return speechRequest?.done;
}

function updateVoiceTitle() {
  voiceButton.title = voiceButton.getAttribute("aria-pressed") === "true"
    ? t("header.voiceDisable") : t("header.voiceEnable");
}

async function resumeVoice() {
  const context = voiceContext;
  if (!context) return;
  try {
    await context.resume();
    if (voiceContext === context) void playSpeech();
  } catch {
    if (voiceContext === context && !speechNeedsSync && nextSpeechMessage().message) {
      setVoiceStatus(t("voice.tapToPlay"));
    }
  }
}

function enableVoice() {
  try {
    voiceContext = new AudioContext();
  } catch {
    voiceButton.setAttribute("aria-pressed", "false");
    updateVoiceTitle();
    setVoiceStatus(t("voice.playFailed"));
    return;
  }
  voiceButton.setAttribute("aria-pressed", "true");
  updateVoiceTitle();
  setVoiceStatus();
  void playSpeech();
  void resumeVoice();
}

async function disableVoice() {
  const context = voiceContext;
  voiceContext = undefined;
  const stopped = stopSpeech(true);
  voiceButton.setAttribute("aria-pressed", "false");
  updateVoiceTitle();
  await context?.close().catch(() => {});
  await stopped;
}

function toggleVoice() {
  if (voiceContext) return disableVoice();
  speechNeedsSync = true;
  scheduleSync();
  enableVoice();
}

async function playSpeechAudio(context, buffer, signal, row) {
  const source = context.createBufferSource();
  source.buffer = buffer;
  const analyser = typeof context.createAnalyser === "function" ? context.createAnalyser() : null;
  let stop;
  try {
    if (analyser) {
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.76;
      source.connect(analyser);
      analyser.connect(context.destination);
      voiceWaves?.setAnalyser(analyser, context.sampleRate, signal);
    } else {
      source.connect(context.destination);
    }
    return await new Promise(resolve => {
      source.onended = () => resolve("finish");
      stop = () => {
        resolve("skip");
        source.stop();
      };
      signal.addEventListener("abort", stop, { once: true });
      source.start();
      speaking = true;
      setVoiceMessageState(row, "speaking");
      updateWorkingState();
    });
  } finally {
    voiceWaves?.setAnalyser(null);
    if (stop) signal.removeEventListener("abort", stop);
    source.onended = null;
    source.disconnect();
    analyser?.disconnect();
    speaking = false;
    setVoiceMessageState();
    updateWorkingState();
  }
}

function nextSpeechMessage(skipId) {
  let message, batch, repliedAt;
  for (let row = messages.lastElementChild; row; row = row.previousElementSibling) {
    const item = rowMessages.get(row);
    if (item?.sender === "user" && !outboxQueue.has(item.id) && (!item.delivery || item.delivery === "sent")) {
      repliedAt = item.ts;
      break;
    }
    if (item?.speech_part != null && item.id !== skipId) {
      message = item;
    }
  }
  for (const waiting of pending) {
    for (const item of waiting.messages) {
      if (item.speech_part == null || item.id === skipId || renderedRows.has(item.id)) continue;
      if (repliedAt && compareMessageTs(item.ts, repliedAt) < 0) continue;
      if (message && compareMessageTs(message.ts, item.ts) <= 0) continue;
      message = item;
      batch = waiting;
    }
  }
  return { message, batch };
}

function updateSpeechPart(message, part) {
  if (part === null || (message.speech_part !== null && part > (message.speech_part ?? -1))) {
    message.speech_part = part;
  }
}

async function changeSpeechPlayback(playback, action, duration = 0) {
  const args = { ...playback, action, duration };
  for (let attempts = action === "finish" || action === "skip" ? 3 : 1; ; attempts--) {
    try {
      const { structuredContent } = await callTool("chat_speech_playback", args, { timeout: 6000 });
      return structuredContent;
    } catch (error) {
      if (attempts === 1 || isMissingTool(error, "chat_speech_playback")) throw error;
      await new Promise(resolve => setTimeout(resolve, SYNC_INTERVAL_MS));
    }
  }
}

async function playSpeech() {
  if (speechRequest || !voiceContext || document.hidden || clearing || activeStickerRequests > 1) return;
  const context = voiceContext;
  const conversationId = viewedThreadId();
  const hasSpeech = !speechNeedsSync && Boolean(nextSpeechMessage().message);
  const readyToPlay = hasSpeech && context.state === "running";
  if (performance.now() < (readyToPlay ? speechRetryAt : nextVoiceWarmAt)) {
    if (hasSpeech && !readyToPlay) setVoiceStatus(t("voice.tapToPlay"));
    return;
  }
  const request = new AbortController();
  const { signal } = request;
  const options = { signal, timeout: 90_000 };
  let finishRequest;
  const done = new Promise(resolve => { finishRequest = resolve; });
  speechRequest = { controller: request, warming: !readyToPlay, done };
  try {
    if (!readyToPlay) {
      const firstWarmUp = nextVoiceWarmAt === 0;
      nextVoiceWarmAt = performance.now() + VOICE_KEEP_WARM_MS;
      if (firstWarmUp) setVoiceStatus(t("voice.warming"));
      await callTool("chat_prepare_voice", {}, options);
      if (!signal.aborted) setVoiceStatus();
      return;
    }
    const getPart = async (message, part) => {
      signal.throwIfAborted();
      nextVoiceWarmAt = performance.now() + VOICE_KEEP_WARM_MS;
      const { structuredContent } = await callTool("chat_get_speech", {
        conversation_id: conversationId, message_id: message.id, part,
      }, options);
      return structuredContent;
    };
    let continuingMessage, prefetched;
    while (!signal.aborted && context.state === "running") {
      const continuing = continuingMessage?.speech_part != null && renderedRows.has(continuingMessage.id);
      const { message, batch } = continuing ? { message: continuingMessage } : nextSpeechMessage();
      if (!message) break;
      if (batch) {
        setVoiceMessageState();
        await new Promise(resolve => {
          batch.onVoiceRowReady = resolve;
          signal.addEventListener("abort", resolve, { once: true });
        });
        signal.removeEventListener("abort", batch.onVoiceRowReady);
        delete batch.onVoiceRowReady;
        continue;
      }
      const row = renderedRows.get(message.id);
      const part = message.speech_part;
      if (!speechRetryAt) setVoiceMessageState(row, "synthesizing");
      setVoiceStatus();
      let speech;
      if (prefetched) {
        const result = await prefetched.result;
        if (prefetched.id === message.id && prefetched.part === part) speech = result;
        prefetched = undefined;
      }
      speech ??= await getPart(message, part);
      if (signal.aborted) break;
      if (part !== message.speech_part) continue;
      let state = speech;
      if (speech.audio) {
        const canStart = () => !signal.aborted && context.state === "running" && message.speech_part === part
          && renderedRows.get(message.id) === row && (continuing || nextSpeechMessage().message === message);
        const bytes = Uint8Array.from(atob(speech.audio), byte => byte.charCodeAt(0));
        const buffer = await context.decodeAudioData(bytes.buffer);
        if (!canStart()) continue;
        const playback = { conversation_id: conversationId, message_id: message.id, part, playback_id: newClientId() };
        let endAction = "cancel";
        try {
          state = await changeSpeechPlayback(playback, "start", buffer.duration);
          if (state.granted) {
            if (!canStart()) continue;
            speechRetryAt = 0;
            const playing = playSpeechAudio(context, buffer, signal, row);
            const next = speech.next_part == null ? nextSpeechMessage(message.id).message : message;
            if (next) {
              const nextPart = speech.next_part ?? next.speech_part;
              prefetched = { id: next.id, part: nextPart, result: getPart(next, nextPart).catch(() => undefined) };
            }
            endAction = await playing;
            if (endAction === "finish") continuingMessage = message;
            continue;
          }
        } finally {
          if (endAction !== "cancel") {
            await changeSpeechPlayback(playback, endAction)
              .finally(() => updateSpeechPart(message, endAction === "finish" ? speech.next_part : null));
          } else if (state?.granted !== false) {
            await changeSpeechPlayback(playback, endAction).catch(() => {});
          }
        }
      }
      updateSpeechPart(message, state.next_part);
      if (message.speech_part === part) {
        speechRetryAt = performance.now() + SYNC_INTERVAL_MS;
        return;
      }
      speechRetryAt = 0;
    }
  } catch (error) {
    if (!signal.aborted) {
      const oldServer = isMissingTool(error, "chat_speech_playback");
      if (readyToPlay) speechRetryAt = performance.now() + (oldServer ? VOICE_KEEP_WARM_MS : SYNC_INTERVAL_MS);
      setVoiceStatus(oldServer ? t("voice.restartMcp")
        : readyToPlay ? t("voice.retrying") : t("voice.warmFailed"));
    }
  } finally {
    request.abort();
    setVoiceMessageState();
    speechRequest = undefined;
    finishRequest();
    void playSpeech();
    pumpStickerRequests();
  }
}

function pumpStickerRequests() {
  if (!connected) return;
  // Reserve two of Antigravity's four concurrent app tool calls for history & user actions.
  while (stickerRequests.length && activeStickerRequests < (speechRequest ? 1 : 2)) {
    const { load, resolve, reject } = stickerRequests.shift();
    activeStickerRequests += 1;
    load().then(resolve, reject)
      .finally(() => {
        activeStickerRequests -= 1;
        void playSpeech();
        pumpStickerRequests();
      });
  }
}

function requestImage(load) {
  const request = new Promise((resolve, reject) => stickerRequests.push({ load, resolve, reject }));
  pumpStickerRequests();
  return request;
}

const DRAWER_PAGE_SIZE = 48;
const THUMB_BATCH_SIZE = 16;
const stickerThumbCache = new Map();
let thumbnailBatch;
let editingStickerId = "";
let pendingStickerDelete;
let sheetToastTimer = 0;
let drawerItems = [];
let drawerRenderedCount = 0;

function requestStickerThumb(id) {
  const cached = stickerThumbCache.get(id);
  if (cached) return cached;
  if (!thumbnailBatch) {
    const ids = [];
    const thumbnails = Promise.resolve().then(async () => {
      if (thumbnailBatch?.ids === ids) thumbnailBatch = undefined;
      const result = await callTool("chat_get_sticker", { action: "thumbnails", sticker_ids: ids });
      return result.structuredContent?.thumbnails;
    }).catch(() => undefined);
    thumbnailBatch = { ids, thumbnails };
  }
  const { ids, thumbnails } = thumbnailBatch;
  ids.push(id);
  if (ids.length === THUMB_BATCH_SIZE) thumbnailBatch = undefined;
  const request = thumbnails.then(images => {
    const uri = images?.[id];
    return typeof uri === "string" && uri.startsWith("data:image/") ? uri : requestStickerUri(id);
  }).catch(error => {
    if (stickerThumbCache.get(id) === request) stickerThumbCache.delete(id);
    throw error;
  });
  stickerThumbCache.set(id, request);
  return request;
}

function requestStickerUri(id) {
  if (!stickerCache.has(id)) {
    stickerCache.set(id, requestImage(() => loadImageUri("chat_get_sticker", { sticker_id: id })).catch(error => {
      stickerCache.delete(id);
      throw error;
    }));
  }
  return stickerCache.get(id);
}

async function loadImageUri(tool, args, mimeType, stillNeeded = () => true) {
  const chunks = [];
  let offset = 0;
  do {
    if (!stillNeeded()) throw new Error(t("msg.leftImageConv"));
    const { structuredContent: { data, next_offset, mime_type } } = await callTool(tool, { ...args, offset });
    mimeType ??= mime_type;
    if (typeof data !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)
      || !/^image\/(?:jpeg|png|webp|gif)$/.test(mimeType)
      || (next_offset !== null && (!Number.isInteger(next_offset) || next_offset <= offset
        || next_offset >= MAX_ATTACHMENT_IMAGE_BYTES))) throw new Error(t("msg.invalidImage"));
    chunks.push(data);
    offset = next_offset;
  } while (offset !== null);
  return `data:${mimeType};base64,${chunks.join("")}`;
}

const stickerObserver = new IntersectionObserver((entries) => {
  for (const { target: image, isIntersecting } of entries) {
    if (!isIntersecting) continue;
    stickerObserver.unobserve(image);
    const attachment = image.dataset.attachmentId;
    const request = attachment
      ? requestImage(() => loadImageUri("chat_get_attachment", { attachment_id: attachment },
        image.dataset.mimeType, () => messages.contains(image)))
      : (image.dataset.thumb === "true"
        ? requestStickerThumb(image.dataset.stickerId)
        : requestStickerUri(image.dataset.stickerId));
    request.then((uri) => {
      const scrollTop = thread.scrollTop;
      if (messages.contains(image) && isNearBottom()) image.addEventListener("load", () => {
        if (image.isConnected && Math.abs(thread.scrollTop - scrollTop) < 32) scrollToLatest();
      }, { once: true });
      image.src = uri;
    }, () => {
      image.alt = attachment ? t("msg.imageFailedAttachment", { alt: image.alt }) : t("msg.imageFailedSticker");
    });
  }
});

function stickerImage(id, alt, className, thumb = false) {
  const image = document.createElement("img");
  image.dataset.stickerId = id;
  if (thumb) image.dataset.thumb = "true";
  image.alt = alt;
  image.className = className;
  stickerObserver.observe(image);
  return image;
}

function showSheetToast(message, tone = "info", durationMs = 4800) {
  if (!sheetToast || !sheetToastText) return;
  clearTimeout(sheetToastTimer);
  sheetToast.dataset.tone = tone;
  sheetToastText.textContent = message;
  sheetToast.hidden = false;
  if (durationMs > 0) {
    sheetToastTimer = setTimeout(() => { sheetToast.hidden = true; }, durationMs);
  }
}

function stickersInCollection(collection) {
  return Array.from(catalog.values()).filter(sticker =>
    collection === ALL_STICKERS ? sticker.collection !== FEEDBACK_COLLECTION : sticker.collection === collection
  );
}

function normalizeStickerText(value) {
  return value.normalize("NFKC").toLowerCase().trim();
}

function stickerSearchFields(sticker) {
  return [sticker.description, sticker.id, sticker.collection, sticker.collection_key,
    ...(sticker.aliases ?? []), ...(sticker.tags ?? [])].filter(Boolean).map(normalizeStickerText);
}

function filterStickers(stickers, query) {
  const terms = normalizeStickerText(query).split(/\s+/).filter(Boolean);
  if (!terms.length) return stickers;
  return stickers.filter(sticker => {
    const fields = stickerSearchFields(sticker);
    return terms.every(term => fields.some(field => field.includes(term)));
  });
}

function stickerWords(text) {
  return text.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

function stickerSuggestionScore(sticker, text, words) {
  let score = 0;
  for (const term of new Set(stickerSearchFields(sticker))) {
    if (text === term) return 100;
    if (term.length < 2) continue;
    const phrase = stickerWords(term);
    if (phrase && words.includes(/\p{Script=Han}/u.test(term) ? phrase : " " + phrase + " ")) {
      score += Math.min(term.length, 30);
    } else if (!score && !/\s/.test(text) && term.includes(text)) {
      score = 1;
    }
  }
  return score;
}

function renderStickerSuggestions(canSend = canSendInView()) {
  const text = normalizeStickerText(input.value);
  let matches = [];
  const { attachments } = composerDraft;
  if (canSend && !inputComposing && text.length >= 2 && attachments.length < MAX_ATTACHMENTS && !composerOptionToken()) {
    const words = " " + stickerWords(text) + " ";
    matches = [...catalog.values()]
      .filter(sticker => !isProtectedSticker(sticker) && !attachments.some(item => item.stickerId === sticker.id))
      .map(sticker => ({ sticker, score: stickerSuggestionScore(sticker, text, words) }))
      .filter(result => result.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map(result => result.sticker);
  }
  stickerSuggestions.hidden = !matches.length;
  const buttons = stickerSuggestions.querySelectorAll("button");
  if (buttons.length === matches.length && matches.every((sticker, index) =>
    buttons[index].dataset.stickerId === sticker.id && buttons[index].title === sticker.description)) return;
  for (const image of stickerSuggestions.querySelectorAll("img")) stickerObserver.unobserve(image);
  stickerSuggestions.replaceChildren(...matches.map(sticker => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sticker-choice";
    button.dataset.stickerId = sticker.id;
    button.title = sticker.description;
    button.setAttribute("aria-label", t("composer.addSuggestionAria", { desc: sticker.description }));
    button.append(stickerImage(sticker.id, "", "", true));
    button.addEventListener("click", () => {
      addAttachments([{ stickerId: sticker.id, name: sticker.description }]);
      input.focus?.({ preventScroll: true });
    });
    return button;
  }));
}

function collectionDisplayName(name) {
  if (name === ALL_STICKERS) return t("stickers.allCollection");
  if (name === FEEDBACK_COLLECTION) return t("stickers.feedbackCollection");
  return name;
}

function updateSheetCaption(sticker) {
  const feedback = activeCollection === FEEDBACK_COLLECTION;
  const key = feedback ? "stickers.captionFeedback" : "stickers.captionDirect";
  sheetCaption.textContent = sticker?.description || t(key);
  sheetCaption.title = sheetCaption.textContent;
  sheetCollection.textContent = sticker ? collectionDisplayName(sticker.collection)
    : drawerItems.length ? t("stickers.collectionCount", { count: drawerItems.length }) : "";
}

function resetStickerDelete(restoreFocus = false) {
  const trigger = pendingStickerDelete?.trigger;
  pendingStickerDelete = undefined;
  trigger?.removeAttribute("aria-expanded");
  if (sheetManageInfo.firstElementChild) stickerObserver.unobserve(sheetManageInfo.firstElementChild);
  sheetDeleteConfirm.hidden = true;
  sheetDeleteCancel.hidden = true;
  // Imported packs can share a display name. Offer bulk deletion only for one unambiguous key.
  const items = !sheetManageBar.hidden && activeCollection !== ALL_STICKERS && activeCollection !== FEEDBACK_COLLECTION
    ? stickersInCollection(activeCollection) : [];
  const key = items[0]?.collection_key;
  sheetDeleteCollection.value = key && items.every(item => item.collection_key === key && !isProtectedSticker(item)) ? key : "";
  sheetDeleteCollection.hidden = !sheetDeleteCollection.value;
  sheetManageInfo.textContent = sheetDeleteCollection.value
    ? t("stickers.collectionSummary", { name: activeCollection, count: items.length })
    : activeCollection === FEEDBACK_COLLECTION ? t("stickers.protected") : t("stickers.captionManage");
  sheetManageInfo.title = activeCollection === ALL_STICKERS ? t("stickers.allSummary") : sheetManageInfo.textContent;
  if (restoreFocus) trigger?.focus({ preventScroll: true });
}

function requestStickerDelete(trigger, stickerId) {
  if (stickerSheet.hidden || sheetManageBar.hidden || stickersButton.disabled || sheetEditor.disabled) return;
  if (pendingStickerDelete?.trigger === trigger) return resetStickerDelete(true);
  const pack = trigger === sheetDeleteCollection;
  const sticker = catalog.get(stickerId);
  if (pack ? !sheetDeleteCollection.value : !sticker || isProtectedSticker(sticker)) return;
  if (pendingStickerDelete) resetStickerDelete();
  const request = pack ? { action: "delete_collection", collection_key: sheetDeleteCollection.value, confirm: true }
    : { action: "delete_sticker", sticker_id: stickerId };
  pendingStickerDelete = { trigger, request };
  trigger.setAttribute("aria-expanded", "true");
  sheetToast.hidden = true;
  sheetDeleteCollection.hidden = true;
  if (!pack) {
    const last = !stickersInCollection(sticker.collection).some(item =>
      item.collection_key === sticker.collection_key && item.id !== stickerId);
    sheetManageInfo.title = last ? t("stickers.deleteLast", { name: sticker.collection })
      : sticker.description || collectionDisplayName(sticker.collection);
    sheetManageInfo.replaceChildren(stickerImage(stickerId, "", "", true), sheetManageInfo.title);
  }
  sheetDeleteConfirm.textContent = t(pack ? "stickers.deleteCollectionConfirm" : "stickers.deleteOneConfirm");
  sheetDeleteConfirm.hidden = false;
  sheetDeleteCancel.hidden = false;
  sheetDeleteCancel.focus({ preventScroll: true });
}

function setSheetMode(mode) {
  const browsing = mode === "browse" || mode === "manage";
  const managing = mode === "manage" || mode === "edit";
  const wasManaging = !sheetManageBar.hidden;
  sheetImport.hidden = mode !== "import";
  sheetEditor.hidden = mode !== "edit";
  sheetManageBar.hidden = !managing;
  sheetImportToggle.setAttribute("aria-expanded", String(!sheetImport.hidden));
  sheetManageToggle.setAttribute("aria-pressed", String(managing));
  sheetSearch.parentElement.hidden = !browsing;
  sheetTabs.parentElement.hidden = !browsing;
  sheetCaption.parentElement.hidden = mode !== "browse";
  sheetTitle.hidden = browsing;
  if (!browsing) sheetTitle.textContent = t(mode === "edit" ? "stickers.editTitle" : "stickers.importAria");
  if (sheetEditor.hidden) editingStickerId = "";
  if (managing !== wasManaging) {
    drawer.disabled = managing ? stickersButton.disabled : !canSendInView();
    // Keep the current scroll position, loaded batches and image elements in place.
    for (const button of drawer.querySelectorAll(".protected-sticker")) button.disabled = managing;
    for (const badge of drawer.querySelectorAll(".sticker-del-badge")) badge.hidden = !managing;
    updateSheetCaption(null);
  }
  resetStickerDelete();
}

function selectStickerCollection(name) {
  activeCollection = name;
  for (const tab of sheetTabs.children) {
    const selected = tab.dataset.collection === name;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
    if (selected) {
      drawer.parentElement.setAttribute("aria-labelledby", tab.id);
      tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
  renderStickerGrid();
}

function renderStickerSheet({ keepPosition = false } = {}) {
  const covers = new Map();
  for (const sticker of catalog.values()) {
    if (!covers.has(sticker.collection)) covers.set(sticker.collection, sticker.id);
  }
  const names = [...covers.keys()].filter(name => name !== FEEDBACK_COLLECTION && name !== ALL_STICKERS);
  sheetImportCollections.replaceChildren(...names.map(name => new Option(name, name)));
  names.unshift(ALL_STICKERS);
  if (covers.has(FEEDBACK_COLLECTION)) names.unshift(FEEDBACK_COLLECTION);
  if (!names.includes(activeCollection)) activeCollection = ALL_STICKERS;
  const samePack = keepPosition && [...sheetTabs.children].some(tab =>
    tab.dataset.collection === activeCollection && tab.getAttribute("aria-selected") === "true");
  const scrollTop = drawer.scrollTop;
  const scrollLeft = sheetTabs.scrollLeft;
  const rendered = drawerRenderedCount;
  for (const image of sheetTabs.querySelectorAll("img")) stickerObserver.unobserve(image);
  sheetTabs.replaceChildren();
  names.forEach((name, index) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.role = "tab";
    tab.id = "pack-" + index;
    tab.className = "sheet-tab";
    tab.setAttribute("aria-controls", "sheet-page");
    tab.dataset.collection = name;
    const label = document.createElement("span");
    tab.title = label.textContent = collectionDisplayName(name);
    const cover = document.createElement("span");
    cover.className = "sheet-cover";
    cover.setAttribute("aria-hidden", "true");
    cover.append(name === ALL_STICKERS ? contextIcon("gallery") : stickerImage(covers.get(name), "", "", true));
    tab.append(cover, label);
    tab.addEventListener("click", () => {
      if (activeCollection !== name) selectStickerCollection(name);
    });
    sheetTabs.append(tab);
  });
  if (samePack) sheetTabs.scrollLeft = scrollLeft;
  selectStickerCollection(activeCollection);
  if (samePack) {
    if (rendered > drawerRenderedCount && drawerRenderedCount < drawerItems.length) {
      appendDrawerBatch(rendered - drawerRenderedCount);
    }
    drawer.scrollTop = scrollTop;
  }
}

function renderStickerGrid() {
  for (const image of drawer.querySelectorAll("img")) stickerObserver.unobserve(image);
  drawer.replaceChildren();
  drawer.scrollTop = 0;
  const query = sheetSearch.value.trim();
  drawerItems = filterStickers(stickersInCollection(activeCollection), query);
  drawerRenderedCount = 0;
  if (!drawerItems.length) {
    const label = document.createElement("div");
    label.className = "hint";
    const action = document.createElement("button");
    action.type = "button";
    action.textContent = t(query ? "search.clear" : "stickers.importAria");
    action.addEventListener("click", () => {
      if (query) {
        sheetSearch.value = "";
        renderStickerGrid();
        sheetSearch.focus({ preventScroll: true });
      } else {
        setSheetMode("import");
        sheetImportCollection.focus({ preventScroll: true });
      }
    });
    label.append(contextIcon(query ? "search" : "gallery"), t(query ? "stickers.emptySearch" : "stickers.empty"), action);
    drawer.append(label);
  } else {
    appendDrawerBatch();
  }
  updateSheetCaption(null);
  resetStickerDelete();
}

function isProtectedSticker(sticker) {
  return Boolean(sticker.feedback) || sticker.collection === FEEDBACK_COLLECTION || sticker.collection_key === "feedback";
}

function createDrawerChoice(sticker) {
  const button = document.createElement("button");
  button.type = "button";
  button.dataset.stickerId = sticker.id;
  const protectedSticker = isProtectedSticker(sticker);
  button.className = protectedSticker ? "sticker-choice protected-sticker" : "sticker-choice";
  button.disabled = !sheetManageBar.hidden && protectedSticker;
  button.setAttribute("aria-label", `${sticker.description} (${collectionDisplayName(sticker.collection)})`);
  button.append(stickerImage(sticker.id, sticker.description, "", true));
  button.addEventListener("pointerenter", () => updateSheetCaption(sticker));
  button.addEventListener("focus", () => updateSheetCaption(sticker));
  if (protectedSticker) return button;
  const entry = document.createElement("div");
  entry.className = "sheet-entry";
  const remove = document.createElement("button");
  remove.type = "button";
  remove.hidden = sheetManageBar.hidden;
  remove.className = "sticker-del-badge";
  remove.setAttribute("aria-controls", "sheet-manage-bar");
  remove.setAttribute("aria-label", t("stickers.deleteOneAria", { desc: sticker.description || sticker.id }));
  remove.title = t("stickers.deleteOneTitle");
  remove.append(contextIcon("remove"));
  remove.addEventListener("click", () => requestStickerDelete(remove, sticker.id));
  entry.append(button, remove);
  return entry;
}

function appendDrawerBatch(count = DRAWER_PAGE_SIZE) {
  drawer.querySelector(".drawer-more")?.remove();
  const next = drawerItems.slice(drawerRenderedCount, drawerRenderedCount + count);
  for (const sticker of next) drawer.append(createDrawerChoice(sticker));
  drawerRenderedCount += next.length;
  const remaining = drawerItems.length - drawerRenderedCount;
  if (remaining > 0) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "drawer-more";
    more.textContent = t("stickers.loadMore", { remaining });
    more.addEventListener("click", () => appendDrawerBatch());
    drawer.append(more);
  }
}

function setDrawerOpen(open) {
  if (open !== stickerSheet.hidden) return;
  stickersButton.setAttribute("aria-expanded", String(open));
  if (open) {
    sheetSearch.value = "";
    setSheetMode("browse");
  } else {
    if (stickerSheet.contains(document.activeElement)) stickersButton.focus({ preventScroll: true });
    if (pendingStickerDelete) resetStickerDelete();
  }
  stickerSheet.hidden = !open;
  syncPickerSurface();
  if (open) renderStickerSheet();
}

function openStickerEditor(stickerId) {
  const current = catalog.get(stickerId);
  if (!current || isProtectedSticker(current)) return;
  editingStickerId = stickerId;
  setSheetMode("edit");
  const preview = document.getElementById("sheet-edit-preview");
  if (preview.firstElementChild) stickerObserver.unobserve(preview.firstElementChild);
  preview.replaceChildren(stickerImage(stickerId, current.description, "", true));
  sheetEditDesc.value = current.description || "";
  sheetEditCollection.value = current.collection;
  sheetEditTags.value = (current.tags || []).join(", ");
  sheetEditDesc.focus({ preventScroll: true });
}

function closeStickerEditor() {
  const id = editingStickerId;
  setSheetMode("manage");
  const button = [...drawer.querySelectorAll(".sticker-choice")].find(item => item.dataset.stickerId === id);
  (button || sheetManageToggle).focus({ preventScroll: true });
}

async function saveStickerEditor() {
  if (!editingStickerId || sheetEditor.disabled) return;
  if (pendingStickerDelete) resetStickerDelete();
  const stickerId = editingStickerId;
  const description = sheetEditDesc.value.trim();
  const collectionName = sheetEditCollection.value.trim();
  const tags = sheetEditTags.value.split(/[,，]/).map(item => item.trim()).filter(Boolean);
  sheetEditor.disabled = true;
  try {
    const args = { action: "update", sticker_id: stickerId, description, tags };
    if (collectionName) args.collection_name = collectionName;
    const { structuredContent } = await callTool("chat_get_sticker", args);
    const updated = structuredContent?.sticker;
    if (updated) {
      if (editingStickerId === stickerId && updated.collection && updated.collection !== catalog.get(stickerId)?.collection) {
        activeCollection = updated.collection;
      }
      catalog.set(stickerId, updated);
      renderStickerSuggestions();
    }
    if (editingStickerId === stickerId) setSheetMode("manage");
    renderStickerSheet({ keepPosition: true });
    showSheetToast(t("stickers.updateDone"));
  } catch (error) {
    showSheetToast(error.message || t("stickers.updateFailed"), "error");
  } finally {
    sheetEditor.disabled = false;
  }
}

async function confirmStickerDelete() {
  if (!pendingStickerDelete || sheetEditor.disabled || stickersButton.disabled) return;
  const { request } = pendingStickerDelete;
  const pack = request.action === "delete_collection";
  const name = activeCollection;
  sheetDeleteConfirm.disabled = sheetDeleteCancel.disabled = sheetEditor.disabled = true;
  try {
    const { structuredContent } = await callTool("chat_get_sticker", request);
    const removed = structuredContent?.removed_ids;
    if (!Array.isArray(removed) || !removed.length || (pack
      ? structuredContent.removed_collection_key !== request.collection_key
      : removed.length !== 1 || removed[0] !== request.sticker_id)) {
      throw new Error(t("stickers.deleteUnconfirmed"));
    }
    for (const id of removed) {
      catalog.delete(id);
      stickerCache.delete(id);
      stickerThumbCache.delete(id);
    }
    renderStickerSuggestions();
    if (removed.includes(editingStickerId)) setSheetMode("manage");
    renderStickerSheet({ keepPosition: true });
    showSheetToast(pack ? t("stickers.deleteCollectionDone", { name, count: removed.length }) : t("stickers.deleteDone"));
  } catch (error) {
    showSheetToast(error.message || t(pack ? "stickers.deleteCollectionFailed" : "stickers.deleteFailed"), "error");
  } finally {
    sheetDeleteConfirm.disabled = sheetDeleteCancel.disabled = sheetEditor.disabled = false;
    if (pendingStickerDelete) resetStickerDelete(true);
  }
}

async function importStickers(kind) {
  if (sheetImport.disabled || stickersButton.disabled) return;
  sheetImport.disabled = true;
  showSheetToast(kind === "sticker_folder" ? t("stickers.importOpeningFolder") : t("stickers.importOpeningImages"), "info", 0);
  try {
    const { structuredContent: result } = await callTool("chat_pick_reference", {
      kind, collection: sheetImportCollection.value.trim(), tags: sheetImportTags.value.trim(),
    }, { timeout: 300_000 });
    if (result?.cancelled) {
      sheetToast.hidden = true;
      return;
    }
    if (!result?.stickers) throw new Error(t("stickers.importFailed"));
    if (result.added && !sheetImport.hidden) {
      activeCollection = result.collection_name || (result.collections.length === 1 ? result.collections[0] : ALL_STICKERS);
      sheetSearch.value = "";
      setSheetMode("browse");
    }
    applyStickerCatalog(result.stickers);
    const targetLabel = result.collection_name ? t("stickers.importTargetCol", { name: result.collection_name }) : "";
    const skippedLabel = result.skipped ? t("stickers.importToastSkipped", { skipped: result.skipped }) : "";
    showSheetToast(
      result.added > 0
        ? t("stickers.importToastDone", { added: result.added, target: targetLabel, skipped: skippedLabel })
        : t("stickers.importToastNone", { skipped: result.skipped }),
      result.added > 0 ? "info" : "error",
    );
  } catch (error) {
    showSheetToast(error.message || t("stickers.importFailed"), "error");
  } finally {
    sheetImport.disabled = false;
  }
}

let previewPointerOpener;

function openStickerPreview(stickerId, trigger, byPointer = false) {
  const meta = catalog.get(stickerId);
  previewDialog.dataset.stickerId = stickerId;
  previewCaption.textContent = meta ? `${collectionDisplayName(meta.collection)} · ${meta.description}` : stickerId;
  previewImg.removeAttribute("src");
  previewPointerOpener = byPointer ? trigger : undefined;
  if (byPointer) trigger?.blur?.();
  showDialogAt(previewDialog, trigger);
  requestStickerUri(stickerId).then((uri) => {
    if (!previewDialog.open || previewDialog.dataset.stickerId !== stickerId) return;
    previewImg.src = uri;
    previewImg.alt = meta?.description || stickerId;
  }, () => {
    if (!previewDialog.open || previewDialog.dataset.stickerId !== stickerId) return;
    previewCaption.textContent = t("stickers.previewFailed");
  });
}

function attachmentThumbnail({ id, name, mimeType, preview }) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-image";
  button.setAttribute("aria-label", t("stickers.enlargeAria", { name }));
  const image = document.createElement("img");
  image.alt = name;
  const syncThumbWidth = () => {
    if (!image.naturalWidth || !image.naturalHeight) return;
    const fitted = Math.max(1, Math.min(220, image.naturalWidth, Math.round(180 * image.naturalWidth / image.naturalHeight)));
    button.style.maxWidth = `min(${fitted}px, 100%)`;
  };
  image.addEventListener("load", syncThumbWidth);
  if (preview) {
    image.src = preview;
    syncThumbWidth();
  } else {
    image.dataset.attachmentId = id;
    image.dataset.mimeType = mimeType;
    stickerObserver.observe(image);
  }
  button.append(image);
  button.addEventListener("click", (event) => {
    if (!image.getAttribute("src")) return;
    delete previewDialog.dataset.stickerId;
    previewImg.src = image.src;
    previewImg.alt = name;
    previewCaption.textContent = name;
    previewPointerOpener = event.detail > 0 ? button : undefined;
    if (event.detail > 0) button.blur?.();
    showDialogAt(previewDialog, button);
  });
  return button;
}

function messageAuthor(message) {
  if (message.sender === "assistant") return chatName.textContent;
  if (message.author) return message.author;
  if (message.sender === "user") return t("msg.userAuthor");
  if (message.sender === "codex") return "Codex";
  return chatName.textContent;
}

function messageParts(message) {
  const text = (message.text || "").replace(/\r\n?/g, "\n");
  const arrow = /^↩ ([^\n]+)(?:\n\n?([\s\S]*)|$)/.exec(text);
  if (arrow && (arrow[2] || message.sticker_id || message.attachments?.length)) {
    return { reference: arrow[1].trim(), text: arrow[2] || "" };
  }
  if (!text.startsWith("> ")) return { text };
  const split = text.indexOf("\n\n");
  if (split < 0 && !message.sticker_id && !message.attachments?.length) return { text };
  const block = split < 0 ? text : text.slice(0, split);
  const lines = block.split("\n");
  if (!lines.every(line => line === ">" || line.startsWith("> "))) return { text };
  const reference = lines.map(line => line.slice(2)).join(" ").replace(/\s+/g, " ").trim();
  return { reference, text: split < 0 ? "" : text.slice(split + 2) };
}

function messageContent(message) {
  const sticker = message.sticker_id;
  const codex = message.codex;
  const baseText = codex && (codex.reply || codex.execution) && message.text === "Codex 正在等待您的授权。"
    ? [codex.reply, codex.execution].filter(Boolean).join(" · ")
    : messageParts(message).text;
  return [baseText, sticker && (catalog.get(sticker)?.description || sticker),
    ...(message.attachments ?? []).map(({ name }) => t("msg.imageLabel", { name }))].filter(Boolean).join("\n");
}

function canStageQuote() {
  return !inactiveConversation() && !clearing && (canSendInView() || (viewingOtherConversation() && connected));
}

function canQuote(row) {
  return row?.parentNode === messages && renderedRows.get(row.dataset.id) === row && canStageQuote();
}

function updateReplyButton(button, row) {
  button.disabled = !canQuote(row);
  const label = t("msg.replyBtn");
  if (button.title === label) return;
  button.title = label;
  button.setAttribute("aria-label", label);
}

function renderQuote() {
  const quotedMessages = composerDraft.quote;
  const [message] = quotedMessages;
  const nowOpen = Boolean(message);
  quotePreview.hidden = quotePreview.inert = !nowOpen;
  if (nowOpen) {
    quoteAuthor.textContent = quotedMessages.length === 1
      ? messageAuthor(message) : t("composer.quoteMulti", { count: quotedMessages.length });
    quoteSnippet.textContent = (quotedMessages.length === 1
      ? messageContent(message) : quotedMessages.map(item => messageSummary(item, 90)).join(" · "))
      .replace(/\s+/g, " ").trim();
  }
}

function setQuote(...items) {
  composerDraft.quote = items;
  renderQuote();
}

function messageSummary(message, limit) {
  const content = messageContent(message);
  const characters = limit ? Array.from(content.trim()) : [];
  const excerpt = !limit ? content : characters.length > limit
    ? characters.slice(0, limit).join("").trimEnd() + "…" : characters.join("");
  return messageAuthor(message) + "：" + excerpt;
}

function stageQuote(message) {
  closeMenu();
  setQuote(message);
  input.focus?.({ preventScroll: true });
}

function selectQuote(row) {
  if (canQuote(row)) stageQuote(rowMessages.get(row));
}

function canReactInView(message) {
  if (inactiveConversation() || clearing || outboxQueue.has(message?.id)) return false;
  return localMessages.includes(message)
    || (connected && Boolean(viewedThreadId() && app.getHostCapabilities()?.serverTools));
}

function canReact(row) {
  return row.parentNode === messages && !pendingReactions.has(row) && canReactInView(rowMessages.get(row));
}

function userReacted(reaction) {
  return !reaction.assistant || reaction.count > 1;
}

function userReactionIds(reactions) {
  return new Set(reactions.filter(userReacted).map(({ sticker_id }) => sticker_id));
}

// The assistant only adds reactions. A delayed reply must preserve the other party's edits.
function withAssistantReactions(reactions, additions) {
  const badges = new Map(reactions.map(badge => [badge.sticker_id, badge]));
  for (const { sticker_id, assistant } of additions) {
    const badge = badges.get(sticker_id);
    if (assistant && !badge?.assistant) {
      badges.set(sticker_id, { sticker_id, count: (badge?.count ?? 0) + 1, assistant: true });
    }
  }
  return Array.from(badges.values());
}

function makeRecallButton(label, recall) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "message-status-action recall-action";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.innerHTML = `<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${MESSAGE_ICONS.recall}</svg></span>`;
  button.addEventListener("click", recall);
  return button;
}

function setReactionLabel(button, reaction, description = catalog.get(reaction.sticker_id)?.description || reaction.sticker_id) {
  const mine = userReacted(reaction);
  const name = chatName.textContent;
  const author = reaction.assistant ? (mine ? t("msg.reactionAuthorBoth", { name }) : name) : t("msg.userAuthor");
  button.title = author + " · " + description;
  button.setAttribute("aria-label", t("msg.reactionAria", {
    title: button.title, count: reaction.count,
    state: mine ? t("msg.reactionMine") : t("msg.reactionJoin"),
  }));
}

function updateReactions(row, reactions) {
  const fingerprint = reactions.length ? JSON.stringify(reactions) : "";
  const previous = row.dataset.reactions;
  if (previous === fingerprint) return;
  row.dataset.reactions = fingerprint;
  if (row.dataset.parked) return;

  const previousIds = new Set(JSON.parse(previous || "[]").map(({ sticker_id }) => sticker_id));
  const badges = row.querySelector(".reactions");
  for (const image of badges.querySelectorAll("img")) stickerObserver.unobserve(image);
  badges.replaceChildren();
  badges.hidden = !reactions.length;
  updateReactionStrip(badges.parentNode);
  for (const reaction of reactions.slice(0, MAX_REACTIONS)) {
    const { sticker_id: id, count } = reaction;
    const mine = userReacted(reaction);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "reaction-badge";
    if (previous !== undefined && !previousIds.has(id)) {
      button.className += " is-landing";
      const clearLanding = (event) => {
        if (event && event.target !== button) return;
        button.classList.remove("is-landing");
        button.removeEventListener("animationend", clearLanding);
        clearTimeout(landingTimeout);
      };
      button.addEventListener("animationend", clearLanding);
      const landingTimeout = setTimeout(clearLanding, 600);
    }
    button.setAttribute("aria-pressed", String(mine));
    button.dataset.messageMutation = "reaction";
    button.disabled = !canReactInView(rowMessages.get(row));
    const description = catalog.get(id)?.description || id;
    setReactionLabel(button, reaction, description);
    button.append(stickerImage(id, "", ""), String(count));
    button.addEventListener("click", () => void changeReaction(row, id, "add"));
    const group = document.createElement("span");
    group.className = "reaction-item";
    group.append(button);
    if (mine) {
      const recall = makeRecallButton(t("msg.recallReaction", { desc: description }), () => void changeReaction(row, id, "remove"));
      recall.dataset.messageMutation = "reaction";
      recall.disabled = button.disabled;
      group.append(recall);
    }
    badges.append(group);
  }
  if (activeMenu?.menu === messageMenu && activeMenu.row === row) {
    const activeIds = userReactionIds(reactions);
    for (const choices of [quickStickers, reactionDrawer]) {
      for (const button of choices.children) {
        if (button.hasAttribute("aria-pressed")) button.setAttribute("aria-pressed", String(activeIds.has(button.dataset.stickerId)));
      }
    }
  }
}

async function sendCodexFeedback(row, stickerId) {
  const threadId = viewedThreadId();
  const message = rowMessages.get(row);
  const request = callTool("chat_codex_feedback", {
    conversation_id: threadId, message_id: message.id, sticker_id: stickerId, operation_id: newClientId(),
  });
  pendingReactions.set(row, { threadId, request });
  try {
    const result = await request;
    if (threadId === viewedThreadId()) setMessageStatus(result.content?.[0]?.text || t("codex.accepted"));
  } catch (error) {
    if (threadId === viewedThreadId()) setError(error.message || t("codex.rejectOp"), "reaction");
  } finally {
    pendingReactions.delete(row);
    scheduleSync();
  }
}

function changeReaction(row, stickerId, action = "choose") {
  if (!canReact(row)) return;
  const message = rowMessages.get(row);
  const feedback = catalog.get(stickerId)?.feedback;
  if (action === "choose" && feedback?.mode === "request") {
    if (message.codex?.job_id) return sendCodexFeedback(row, stickerId);
    if (!canSendInView()) return setError(t("msg.reactionNeedSender"), "reaction");
    return sendMessage(feedback.instruction, "", { target: message, stickerId,
      messageId: localMessages.includes(message) ? "" : message.id });
  }
  const active = action !== "remove";
  if (userReactionIds(JSON.parse(row.dataset.reactions || "[]")).has(stickerId) === active) return;
  if (!localMessages.includes(message)) return saveMessageReactions(row, [stickerId], active);

  const before = message.reactions ?? [];
  let reactions = before.filter(reaction => reaction.sticker_id !== stickerId);
  if (reactions.length === before.length) {
    if (feedback?.mode === "vote") reactions = reactions.filter(item => catalog.get(item.sticker_id)?.feedback?.mode !== "vote");
    if (reactions.length >= MAX_REACTIONS) {
      setError(t("msg.reactionMax", { max: MAX_REACTIONS }), "reaction");
      return;
    }
    reactions.push({ sticker_id: stickerId, count: 1 });
  }
  message.reactions = reactions;
  updateReactions(row, reactions);
  if (errorLine.dataset.source === "reaction") setError();
}

async function saveMessageReactions(row, stickerIds, active = true) {
  const message = rowMessages.get(row);
  const threadId = viewedThreadId();
  const stillViewingRow = () => threadId === viewedThreadId() && row.parentNode === messages;
  cancelSyncRequest();
  const request = (async () => {
    let result = await pendingReactions.get(row)?.request.catch(() => undefined);
    const saved = result?.structuredContent?.reactions;
    const existing = userReactionIds(saved ?? JSON.parse(row.dataset.reactions || "[]"));
    for (const stickerId of stickerIds) {
      if (existing.has(stickerId) === active) continue;
      result = await callTool("chat_react_msg", {
        conversation_id: threadId, message_id: message.id, sticker_id: stickerId, active,
      });
    }
    return result;
  })();
  pendingReactions.set(row, { threadId, request });
  try {
    const result = await request;
    if (!result) return;
    const { structuredContent: state } = result;
    if (state.conversation_id !== threadId || state.message_id !== message.id) throw new Error(t("msg.reactionMismatch"));
    if (stillViewingRow()) {
      cancelSyncRequest();
      updateReactions(row, withAssistantReactions(state.reactions, JSON.parse(row.dataset.reactions || "[]")));
      if (errorLine.dataset.source === "reaction") setError();
    }
  } catch (error) {
    if (stillViewingRow()) {
      const detail = error.message || "";
      setError(isMissingTool(error, "chat_react_msg") ? t("msg.reactionNeedRestart")
        : detail || t("msg.reactionFailed"), "reaction");
    }
  } finally {
    if (pendingReactions.get(row)?.request === request) pendingReactions.delete(row);
    scheduleSync();
  }
}

function fillReactionChoices(container, row, stickerIds) {
  const activeIds = userReactionIds(JSON.parse(row.dataset.reactions || "[]"));
  for (const id of stickerIds) {
    const sticker = catalog.get(id);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "sticker-choice";
    button.dataset.stickerId = id;
    button.title = sticker.description;
    button.setAttribute("aria-label", sticker.feedback?.mode === "request" ? sticker.description : `${t("msg.reactionBtn")}: ${sticker.description}`);
    if (sticker.feedback?.mode !== "request") button.setAttribute("aria-pressed", String(activeIds.has(id)));
    button.append(stickerImage(id, "", "", container === reactionDrawer));
    button.addEventListener("click", (event) => {
      if (activeMenu?.row !== row || !canReact(row)) return;
      closeMenu(event?.detail === 0);
      void changeReaction(row, id);
    });
    container.append(button);
  }
}

function setReactionCollection(collection = "", row) {
  reactionSearch.value = "";
  reactionPanel.inert = !collection;
  reactionFeedbackButton.setAttribute("aria-expanded", String(collection === FEEDBACK_COLLECTION));
  reactionMoreButton.setAttribute("aria-expanded", String(collection === ALL_STICKERS));
  if (collection) {
    reactionDrawer.setAttribute("aria-label", collection === FEEDBACK_COLLECTION ? t("msgMenu.feedbackStickersAria") : t("msgMenu.allStickers"));
  }
  renderReactionDrawer(collection, row);
}

function renderReactionDrawer(collection, row) {
  for (const image of reactionDrawer.querySelectorAll("img")) stickerObserver.unobserve(image);
  reactionDrawer.replaceChildren();
  if (!collection) return;
  reactionDrawer.scrollTop = 0;
  const stickers = filterStickers(stickersInCollection(collection), reactionSearch.value);
  if (stickers.length) {
    fillReactionChoices(reactionDrawer, row, stickers.map(sticker => sticker.id));
  } else {
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = t("stickers.emptySearch");
    reactionDrawer.append(hint);
  }
}

function openMessageActions(row, trigger, mode, point) {
  if (messages.dataset.selecting) return;
  closeMenu();
  const canReply = canQuote(row);
  replyButton.disabled = !canReply;
  copyButton.querySelector("span").textContent = t("msgMenu.copy");
  delete copyButton.dataset.copied;
  for (const image of quickStickers.querySelectorAll("img")) stickerObserver.unobserve(image);
  quickStickers.replaceChildren();
  const canChooseSticker = canReact(row) && catalog.size > 0;
  quickStickers.hidden = !canChooseSticker;
  if (mode === "reaction" && !canChooseSticker) return;
  setReactionCollection();
  messageMenu.dataset.mode = mode;
  if (mode === "context") messages.dataset.contextMenu = "true";
  refreshFavoriteMenu(row);
  const quickLimit = 5;
  const ordinaryIds = new Set(stickersInCollection(ALL_STICKERS).map(sticker => sticker.id));
  const feedbackIds = stickersInCollection(FEEDBACK_COLLECTION).slice(0, quickLimit).map(sticker => sticker.id);
  reactionFeedbackButton.hidden = mode !== "reaction" || !feedbackIds.length;
  reactionMoreButton.hidden = mode !== "reaction" || !ordinaryIds.size;
  if (canChooseSticker) {
    const stickerIds = new Set(feedbackIds);
    let recent = messages.lastElementChild;
    for (let i = 0; recent && i < 24 && stickerIds.size < quickLimit; i++, recent = recent.previousElementSibling) {
      const id = rowMessages.get(recent)?.sticker_id;
      if (ordinaryIds.has(id)) stickerIds.add(id);
    }
    for (const id of ordinaryIds) {
      if (stickerIds.size === quickLimit) break;
      stickerIds.add(id);
    }
    fillReactionChoices(quickStickers, row, stickerIds);
  }
  openMenu(messageMenu, trigger, { point, row });
  const firstStickerAction = reactionFeedbackButton.hidden ? quickStickers.firstElementChild : reactionFeedbackButton;
  const firstAction = mode === "reaction" ? firstStickerAction : canReply ? replyButton : copyButton;
  firstAction?.focus({ preventScroll: true });
}

async function copyPanelValue(button, value) {
  const original = button.textContent;
  button.disabled = true;
  const copied = await writeClipboard(value, button.closest("dialog"));
  button.textContent = t(copied ? "settings.copied" : "favorites.copyFailed");
  setTimeout(() => {
    button.textContent = button.dataset.i18n ? t(button.dataset.i18n) : original;
    button.disabled = false;
  }, 1500);
}

async function writeClipboard(content, parent) {
  try {
    await window.navigator.clipboard.writeText(content);
    return true;
  } catch {
    const field = document.createElement("textarea");
    field.value = content;
    field.readOnly = true;
    field.style.cssText = "position:fixed;left:0;top:0;opacity:0;pointer-events:none";
    // Keep the selection inside the active top layer on sandboxed hosts.
    parent.append(field);
    try {
      field.select();
      return document.execCommand("copy");
    } catch {
      return false;
    } finally {
      field.remove();
    }
  }
}

async function copyMessage(row, button, current = activeMenu, restoreFocus = false) {
  const message = rowMessages.get(row);
  if (!message) return;
  const copied = await writeClipboard(messageContent(message), current?.menu ?? row);
  if (current) {
    if (activeMenu !== current) return;
    button.dataset.copied = String(copied);
    button.querySelector("span").textContent = t(copied ? "msgMenu.copied" : "msgMenu.copyFailed");
    button.focus?.();
  } else {
    button.title = copied ? t("msgMenu.copied") : t("msgMenu.copyFailed");
    button.setAttribute("aria-label", button.title);
  }
  setTimeout(() => {
    if (current && copied && activeMenu === current) closeMenu(restoreFocus);
    if (!current) {
      button.title = t("msgMenu.copy");
      button.setAttribute("aria-label", button.title);
    }
  }, 650);
}

function canUseFavorites() {
  return connected && Boolean(app.getHostCapabilities()?.serverTools);
}

function favoriteItem(row) {
  const message = rowMessages.get(row);
  const queued = outboxQueue.get(message.id);
  const local = queued || localMessages.includes(message);
  return {
    ...(local && { id: `${message.id}@${message.ts}` }),
    conversation_id: local ? (queued?.conversation.id || "") : viewedThreadId(),
    message_id: local ? "" : message.id,
    sender: message.sender,
    author: messageAuthor(message),
    text: message.text || "",
    sticker_id: message.sticker_id || "",
    message_ts: message.ts,
  };
}

function findFavorite(item) {
  return item.message_id ? favorites.find(favorite => favorite.conversation_id === item.conversation_id
    && favorite.message_id === item.message_id) : favorites.find(favorite => favorite.id === item.id);
}

function refreshFavoriteMenu(row = activeMenu?.row) {
  const favorite = row?.parentNode === messages && findFavorite(favoriteItem(row));
  favoriteButton.dataset.favorited = String(Boolean(favorite));
  favoriteButton.querySelector("span").textContent = t(favorite ? "msgMenu.unfavorite" : "msgMenu.favorite");
  favoriteButton.disabled = !canUseFavorites() || favoritesBusy || row?.parentNode !== messages;
}

function updateReactionStrip(strip) {
  strip.hidden = strip.firstElementChild.hidden && strip.lastElementChild.hidden;
}

function updateRowFavorite(row, mark = row.querySelector(".favorite-mark")) {
  if (!mark) return;
  mark.hidden = !findFavorite(favoriteItem(row));
  updateReactionStrip(mark.parentNode);
}

function refreshFavoriteMarks() {
  for (const mark of messages.querySelectorAll(".favorite-mark")) updateRowFavorite(mark.closest(".message"), mark);
}

function refreshFavoriteControls() {
  favoritesButton.disabled = !canUseFavorites();
  const title = favoritesLoaded ? t("favorites.titleCount", { count: favorites.length }) : t("favorites.title");
  favoritesButton.title = title;
  favoritesButton.setAttribute("aria-label", title);
  favoritesCount.textContent = favoritesLoaded ? t("favorites.count", { count: favorites.length }) : "";
  favoritesExportAll.disabled = !favorites.length;
  for (const button of favoritesList.querySelectorAll(".favorite-quote")) button.disabled = !canStageQuote();
  for (const button of favoritesList.querySelectorAll(".favorite-mutation")) button.disabled = favoritesBusy;
  refreshFavoriteMenu();
  if (messages.dataset.selecting) refreshSelection();
}

function setFavoriteStatus(text = "") {
  favoritesStatus.textContent = text;
  favoritesStatus.hidden = !text;
}

function setMessageStatus(text) {
  clearTimeout(messageStatusTimer);
  messageActionStatus.textContent = text;
  messageActionStatus.hidden = false;
  messageStatusTimer = setTimeout(() => { messageActionStatus.hidden = true; }, 2400);
}

async function useFavorites(action, { refresh = false, panel = false } = {}) {
  if (!canUseFavorites() || favoritesBusy) return;
  favoritesBusy = true;
  refreshFavoriteControls();
  let tool;
  let changed = false;
  async function request(change) {
    tool = change ? "chat_update_favorites" : "chat_list_favorites";
    const { structuredContent } = await callTool(tool, change ? { change } : {});
    if (!Array.isArray(structuredContent?.favorites)) throw new Error(t("favorites.loadError"));
    favorites = structuredContent.favorites;
    changed = true;
    return structuredContent;
  }
  if (!panel && errorLine.dataset.source === "favorites") setError();
  try {
    if (!favoritesLoaded || refresh) {
      if (!favoritesPanel.hidden) setFavoriteStatus(t("favorites.loading"));
      await request();
      favoritesLoaded = true;
      setFavoriteStatus();
    }
    await action?.(request);
  } catch (error) {
    const detail = isMissingTool(error, tool) ? t("favorites.needRestart")
      : error.message || t("favorites.opFailed");
    if (panel || !favoritesPanel.hidden) setFavoriteStatus(detail);
    else setError(detail, "favorites");
  } finally {
    favoritesBusy = false;
    if (changed) refreshFavoriteMarks();
    if (changed && !favoritesPanel.hidden) renderFavorites();
    refreshFavoriteControls();
  }
}

function archiveTime(ts, relative = false) {
  const date = new Date(ts);
  if (!ts || Number.isNaN(date.getTime())) return t("time.unknown");
  const pad = value => String(value).padStart(2, "0");
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (relative && date.toDateString() === new Date().toDateString()) return t("time.today", { clock });
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

function archiveMessages(items, heading = "") {
  const sections = items.map(item => {
    const label = `${messageAuthor(item)} · ${archiveTime(item.message_ts)}`;
    const entries = [heading ? "## " + label : label, messageContent(item)];
    if (item.saved_at) entries.push(t("favorites.savedAtPrefix", { time: archiveTime(item.saved_at) }));
    if (item.note) entries.push(t("favorites.notePrefix", { note: item.note }));
    return entries.filter(Boolean).join(heading ? "\n\n" : "\n");
  });
  if (heading) sections.unshift("# " + heading);
  return sections.join("\n\n") + (heading ? "\n" : "");
}

function canDownloadMarkdown() {
  for (let view = window; view.parent !== view; view = view.parent) {
    const frame = view.frameElement;
    // MCP hosts can nest the app in a cross-origin sandbox whose flags are inaccessible.
    if (!frame || (frame.hasAttribute("sandbox") && !frame.sandbox.contains("allow-downloads"))) return false;
  }
  return true;
}

async function exportMarkdown(items, heading, parent, report) {
  const content = archiveMessages(items, heading);
  try {
    if (canDownloadMarkdown()) {
      const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = `${heading}-${archiveTime(Date.now()).slice(0, 10)}.md`;
      link.hidden = true;
      parent.append(link);
      try {
        link.click();
        report(t("export.needDownload"));
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      return;
    }
  } catch {
    // Download restrictions may also surface as a synchronous error.
  }
  report(await writeClipboard(content, parent) ? t("export.copiedFallback") : t("export.failedFallback"));
}

const FAVORITE_FILTER_ORDER = ["all", "assistant", "user", "note"];
let lastFavoritesOrigin = null;
const VT_DURATION_MS = 560;
const VT_EASING = "cubic-bezier(0.28, 0.08, 0.22, 1)";

function syncFavoritesTabIndicator(filter = favoriteFilter) {
  const index = Math.max(0, FAVORITE_FILTER_ORDER.indexOf(filter));
  favoritesFilters?.style?.setProperty?.("--fav-tab-index", String(index));
}

function runFavoritesWorldTransition(mode, anchorEl, updateDom, afterFocus) {
  const root = document.documentElement;
  const canTransition = typeof document.startViewTransition === "function"
    && !motionPreference?.matches
    && typeof requestAnimationFrame === "function"
    && root?.style;
  if (!canTransition) {
    updateDom();
    afterFocus?.();
    return;
  }
  const rect = anchorEl?.getBoundingClientRect?.();
  const vw = window.innerWidth || 420;
  const vh = window.innerHeight || 820;
  const hasRect = rect && (rect.width > 0 || rect.height > 0);
  const origin = hasRect
    ? { x: rect.left + rect.width * 0.5, y: rect.top + rect.height * 0.5 }
    : (lastFavoritesOrigin ?? { x: vw * 0.82, y: 86 });
  if (hasRect && mode === "favorites-open") lastFavoritesOrigin = origin;
  const { x, y } = origin;
  const r = Math.ceil(Math.hypot(Math.max(x, vw - x), Math.max(y, vh - y)) + 36);
  const isOpen = mode === "favorites-open";
  const isLight = root.getAttribute("data-theme") !== "dark";
  const maxS = Math.ceil(r / (isLight ? 0.165 : 0.22));
  const posCollapsed = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
  const posExpanded = `${(x - maxS / 2).toFixed(1)}px ${(y - maxS / 2).toFixed(1)}px`;
  const sizeCollapsed = "0px 0px";
  const sizeExpanded = `${maxS}px ${maxS}px`;
  root.dataset.vtMode = mode;
  let transition;
  try {
    transition = document.startViewTransition(() => {
      updateDom();
    });
  } catch {
    delete root.dataset.vtMode;
    updateDom();
    afterFocus?.();
    return;
  }
  Promise.resolve(transition?.ready).then(() => {
    if (typeof root.animate !== "function") return;
    const timing = { duration: VT_DURATION_MS, easing: VT_EASING, fill: "both" };
    root.animate(
      {
        maskSize: isOpen ? [sizeCollapsed, sizeExpanded] : [sizeExpanded, sizeCollapsed],
        maskPosition: isOpen ? [posCollapsed, posExpanded] : [posExpanded, posCollapsed],
        filter: isOpen ? ["blur(2.5px)", "blur(0px)"] : ["blur(0px)", "blur(2.5px)"],
        transform: isOpen ? ["scale(1.016)", "scale(1)"] : ["scale(1)", "scale(1.016)"],
      },
      { ...timing, pseudoElement: isOpen ? "::view-transition-new(root)" : "::view-transition-old(root)" }
    );
    root.animate(
      {
        opacity: isOpen ? [1, 0.56] : [0.56, 1],
        transform: isOpen ? ["scale(1)", "scale(0.974)"] : ["scale(0.974)", "scale(1)"],
        filter: isOpen ? ["blur(0px)", "blur(3px)"] : ["blur(3px)", "blur(0px)"],
      },
      { ...timing, pseudoElement: isOpen ? "::view-transition-old(root)" : "::view-transition-new(root)" }
    );
  }).catch(() => {});
  Promise.resolve(transition?.finished).finally(() => {
    if (root.dataset.vtMode === mode) delete root.dataset.vtMode;
    afterFocus?.();
  });
}

function closeFavoritesPanel(restoreFocus = false, { returnToList = false, immediate = false } = {}) {
  const shouldReturn = returnToList && favoritesReturnToList;
  const wasOpen = !favoritesPanel.hidden;
  favoritesReturnToList = false;
  const updateDom = () => {
    setHeaderPanelOpen(favoritesPanel, favoritesButton, false);
    favoriteLocation = undefined;
    syncSearchIslandState(favoritesSearch);
    if (shouldReturn) setConversationPanelOpen(true);
  };
  const focusAfter = () => {
    if (shouldReturn) {
      if (restoreFocus) favoritesButton.focus?.();
      return;
    }
    if (restoreFocus) (conversationPanel.hidden ? conversationsButton : favoritesButton).focus?.();
  };
  if (immediate || !wasOpen) {
    updateDom();
    focusAfter();
    return;
  }
  const anchor = shouldReturn ? favoritesButton : document.getElementById("favorites-close");
  runFavoritesWorldTransition("favorites-close", anchor, updateDom, focusAfter);
}

function openFavoritesPanel() {
  closeMenu();
  const fromList = !conversationPanel.hidden;
  favoritesReturnToList = fromList;
  const updateDom = () => {
    if (fromList) setConversationPanelOpen(false);
    setHeaderPanelOpen(favoritesPanel, favoritesButton, true);
    setFavoriteStatus(favoritesBusy && !favoritesLoaded ? t("favorites.loading") : "");
    syncFavoritesTabIndicator();
    renderFavorites(false, { animate: false });
    syncSearchIslandState(favoritesSearch);
    void useFavorites(undefined, { refresh: true, panel: true });
  };
  runFavoritesWorldTransition("favorites-open", favoritesButton, updateDom, () => {
    document.getElementById("favorites-close")?.focus?.({ preventScroll: true });
  });
}

function renderFavorites(focusNote = false, { animate = false, dir = 1 } = {}) {
  const restoreNoteFocus = focusNote === true || document.activeElement?.classList?.contains?.("favorite-note-input");
  for (const image of favoritesList.querySelectorAll("img")) stickerObserver.unobserve(image);
  favoritesList.replaceChildren();
  if (animate) favoritesList.style?.setProperty?.("--fav-shift", `${dir >= 0 ? 14 : -14}px`);
  const query = favoritesSearch.value.trim().toLowerCase();
  const visible = favorites.filter(item => {
    const sender = item.sender === "user" ? t("favorites.filterMe") : item.sender;
    const matches = favoriteFilter === "all" || favoriteFilter === item.sender
      || (favoriteFilter === "note" && item.note.trim());
    return matches && (!query || [messageContent(item), item.note, messageAuthor(item), sender]
      .some(value => value.toLowerCase().includes(query)));
  });
  if (!visible.length && favoritesLoaded) {
    const emptyState = document.createElement("p");
    emptyState.className = "favorites-feedback";
    emptyState.textContent = favorites.length ? t("favorites.emptyFiltered") : t("favorites.empty");
    if (animate && emptyState.dataset) {
      emptyState.dataset.favEnter = "true";
      emptyState.style?.setProperty?.("--fav-delay", "0ms");
    }
    favoritesList.append(emptyState);
  }
  let idx = 0;
  for (const item of visible) {
    const card = document.createElement("article");
    card.className = "favorite-card";
    if (animate && card.dataset) {
      card.dataset.favEnter = "true";
      card.style?.setProperty?.("--fav-delay", `${Math.min(idx, 7) * 26}ms`);
    }
    idx++;
    const author = document.createElement("div");
    author.className = "favorite-author";
    author.textContent = messageAuthor(item);
    card.append(author);
    const { text } = messageParts(item);
    if (text) {
      const body = document.createElement("p");
      body.className = "favorite-text";
      body.textContent = text;
      card.append(body);
    }
    if (item.sticker_id) {
      card.append(stickerImage(item.sticker_id, catalog.get(item.sticker_id)?.description || item.sticker_id, "favorite-sticker"));
    }
    const meta = document.createElement("div");
    meta.className = "favorite-meta";
    for (const [label, ts] of [[t("favorites.savedAt"), item.saved_at], [t("favorites.originalTs"), item.message_ts]]) {
      const time = document.createElement("time");
      time.dateTime = ts;
      time.textContent = `${label} ${archiveTime(ts, true)}`;
      meta.append(time);
    }
    card.append(meta);

    const note = document.createElement("div");
    note.className = "favorite-note favorite-text";
    note.textContent = item.note ? t("favorites.notePrefix", { note: item.note }) : t("favorites.noteEmpty");
    const editor = document.createElement("input");
    editor.type = "text";
    editor.className = "favorite-note-input";
    editor.setAttribute("aria-label", t("favorites.noteInputAria"));
    editor.placeholder = t("favorites.notePlaceholder");
    const editing = favoriteNoteDraft?.id === item.id;
    editor.value = editing ? favoriteNoteDraft.note : item.note;
    note.hidden = editing;
    editor.hidden = !editing;
    card.append(note, editor);
    const actions = document.createElement("div");
    actions.className = "favorite-actions";
    function addAction(label, handler, className = "") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = ("quiet " + className).trim();
      button.textContent = label;
      button.addEventListener("click", handler);
      actions.append(button);
      return button;
    }
    addAction(t("favorites.copy"), async () => setFavoriteStatus(
      await writeClipboard(text || messageContent(item), favoritesPanel) ? t("favorites.copied") : t("favorites.copyFailed")));
    addAction(t("favorites.quote"), () => {
      if (!canStageQuote()) return;
      closeFavoritesPanel();
      stageQuote(item);
    }, "favorite-quote");
    addAction(t("favorites.locate"), () => void locateFavorite(item));
    const noteButton = addAction(t("favorites.noteAction"), () => {
      if (favoritesBusy) return;
      favoriteNoteDraft = { id: item.id, note: item.note };
      renderFavorites(true);
    }, "favorite-mutation");
    editor.addEventListener("input", () => {
      if (favoriteNoteDraft?.id === item.id) favoriteNoteDraft.note = editor.value;
    });
    editor.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        favoriteNoteDraft = undefined;
        editor.hidden = true;
        note.hidden = false;
        noteButton.focus?.();
      } else if (event.key === "Enter") {
        event.preventDefault();
        void useFavorites(async change => {
          const draft = favoriteNoteDraft;
          const note = editor.value;
          await change({ action: "note", favorite_id: item.id, note });
          if (favoriteNoteDraft === draft && draft?.note === note) favoriteNoteDraft = undefined;
          setFavoriteStatus(t("favorites.noteSaved"));
        }, { panel: true });
      }
    });
    addAction(t("favorites.exportAction"), () => void exportMarkdown([item], t("favorites.exportFilePrefix"), favoritesPanel, setFavoriteStatus));
    addAction(t("favorites.remove"), () => void useFavorites(async change => {
      await change({ action: "remove", ids: [item.id] });
      if (favoriteNoteDraft?.id === item.id) favoriteNoteDraft = undefined;
      setFavoriteStatus(t("favorites.removed"));
    }, { panel: true }), "favorite-mutation danger-action");
    card.append(actions);
    favoritesList.append(card);
    if (editing && restoreNoteFocus) editor.focus?.();
  }
  refreshFavoriteControls();
}

const highlightTimers = new WeakMap();

function findFavoriteRow(item) {
  if (item.message_id) {
    const byId = renderedRows.get(item.message_id);
    if (byId) return byId;
  }
  const children = Array.from(messages.children);
  const exact = children.find(candidate => favoriteItem(candidate).id === item.id);
  if (exact || item.message_id) return exact;
  const itemTs = Date.parse(item.message_ts);
  return children.find(candidate => {
    const msg = rowMessages.get(candidate);
    if (!msg || msg.sender !== item.sender) return false;
    if ((msg.text || "") !== (item.text || "") || (msg.sticker_id || "") !== (item.sticker_id || "")) return false;
    return Number.isFinite(itemTs) && Math.abs(Date.parse(candidate.dataset.ts) - itemTs) < 60_000;
  });
}

async function locateFavorite(item) {
  const location = favoriteLocation = {};
  let row = (!item.conversation_id || item.conversation_id === viewedThreadId()) ? findFavoriteRow(item) : undefined;
  if (!row && item.conversation_id) {
    if (item.conversation_id !== viewedThreadId() && conversationsButton.disabled) {
      setFavoriteStatus(t("favorites.locateBusy"));
      return;
    }
    setFavoriteStatus(t("favorites.locateSearching"));
    const loaded = await (item.conversation_id === viewedThreadId()
      ? scheduleSync(item.message_id) : selectConversation(item.conversation_id, item.message_id));
    if (favoriteLocation !== location) return;
    if (item.conversation_id !== viewedThreadId()) {
      setFavoriteStatus(t("favorites.locateSwitched"));
      return;
    }
    if (!loaded) {
      setFavoriteStatus(t("favorites.locateReadFailed"));
      return;
    }
    if (item.message_id && pending.some(batch => batch.messages.some(message => message.id === item.message_id))) flushPending();
    row = findFavoriteRow(item);
  }
  if (!row) {
    setFavoriteStatus(t("favorites.locateMissing"));
    return;
  }
  closeFavoritesPanel();
  revealMessage(row);
}

function revealMessage(row) {
  smoothScrollController?.cancel();
  turnJumpUntil = performance.now() + 1400;
  mainHistoryWindow?.mount(row);
  for (const dir of ["previousElementSibling", "nextElementSibling"]) {
    let cursor = row[dir];
    for (let i = 0; i < 10 && cursor; i++, cursor = cursor[dir]) mainHistoryWindow?.mount(cursor);
  }
  const rowRect = row.getBoundingClientRect?.();
  const threadRect = thread.getBoundingClientRect?.();
  const farJump = threadRect?.height > 0 && rowRect && Math.abs(rowRect.top - threadRect.top) > threadRect.height * 1.5;
  const behavior = motionPreference?.matches || farJump ? "instant" : "smooth";
  thread.focus?.({ preventScroll: true });
  row.scrollIntoView({ behavior, block: "center" });
  if (typeof requestAnimationFrame === "function" && thread.clientHeight > 0) {
    requestAnimationFrame(() => {
      if (row.parentNode !== messages) return;
      const rect = row.getBoundingClientRect?.();
      const port = thread.getBoundingClientRect?.();
      if (!rect || !port?.height) return;
      if (rect.bottom < port.top + 16 || rect.top > port.bottom - 16) {
        row.scrollIntoView({ behavior: "instant", block: "center" });
      }
    });
  }
  const prevTimer = highlightTimers.get(row);
  if (prevTimer) clearTimeout(prevTimer);
  if (row.dataset.messageHighlight) {
    delete row.dataset.messageHighlight;
    void row.offsetWidth;
  }
  row.dataset.messageHighlight = "true";
  highlightTimers.set(row, setTimeout(() => {
    highlightTimers.delete(row);
    delete row.dataset.messageHighlight;
  }, 1800));
}

function selectedRows() {
  return Array.from(messages.children).filter(row => row.dataset.selected === "true");
}

function refreshSelection() {
  const rows = selectedRows();
  selectionBar.hidden = !messages.dataset.selecting;
  selectionCount.textContent = t("selection.count", { count: rows.length });
  selectionAll.disabled = !messages.children.length;
  selectionAll.textContent = rows.length && rows.length === messages.children.length
    ? t("selection.unselectAll") : t("selection.selectAll");
  selectionCopy.disabled = selectionExport.disabled = !rows.length;
  selectionFavorite.disabled = !rows.length || !canUseFavorites() || favoritesBusy;
  selectionRecall.hidden = selectionRecall.disabled = !rows.length || !rows.every(recallableEntry);
  try {
    codexPearl?.selection();
  } catch (error) {
    console.warn("Could not refresh Codex pearl selection:", error);
  }
}

function toggleSelectedRow(row) {
  if (row.dataset.selected) delete row.dataset.selected;
  else row.dataset.selected = "true";
  refreshSelection();
}

function exitSelection() {
  if (!messages.dataset.selecting) return;
  delete messages.dataset.selecting;
  for (const row of selectedRows()) delete row.dataset.selected;
  refreshSelection();
}

function updateRowGrouping(row) {
  const time = row.querySelector("time");
  const prev = row.previousElementSibling;
  const prevTs = prev?.dataset.ts;
  const gapMs = prevTs ? Date.parse(time.dateTime) - Date.parse(prevTs) : Infinity;
  const hideTime = Boolean(prevTs) && gapMs < 300_000;
  time.hidden = hideTime;
  const sameSenderClose = hideTime && prev?.dataset.sender === row.dataset.sender;
  row.classList.toggle("compact", sameSenderClose);
  row.classList.toggle("group-gap", Boolean(prev) && !sameSenderClose && hideTime);
}

function makeMiniAvatar() {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "mini-avatar";
  button.title = avatarButton.title;
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-label", t("profile.openAria"));
  button.addEventListener("click", openProfileEditor);
  const img = document.createElement("img");
  img.src = headerAvatar.src;
  img.alt = "";
  button.append(img);
  return button;
}


function makeCodexAvatar() {
  const badge = document.createElement("span");
  badge.className = "mini-avatar codex-avatar";
  badge.setAttribute("aria-hidden", "true");
  badge.innerHTML = CODEX_AVATAR_SVG;
  return badge;
}

const messageArcObserver = new ResizeObserver(shapeMessageTools);
function createMessageBody(avatar, text) {
  const body = document.createElement("div");
  body.className = "row-body";
  const content = document.createElement("div");
  content.className = "message-content";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (text != null) {
    const paragraph = document.createElement("p");
    paragraph.textContent = text;
    bubble.append(paragraph);
  }
  if (avatar) body.append(avatar);
  body.append(content);
  content.append(bubble);
  return { body, content, bubble };
}

const requestDraftBodies = new WeakMap();
const mainHistoryWindow = historyWindow(thread, messages, mountMessageBody, row => {
  const bubble = row.querySelector(".bubble");
  if (bubble) {
    messageArcObserver.unobserve?.(bubble);
  }
  for (const image of row.querySelectorAll("img")) stickerObserver.unobserve(image);
  const message = rowMessages.get(row);
  if (message.codex_request) requestDraftBodies.set(row, row.querySelector(".row-body"));
  diffView.park(message);
  if (row === activeVoiceRow) voiceWaves?.update(undefined);
  codexPearl?.unmount(row);
  row.replaceChildren(row.firstElementChild);
}, () => smoothScrollController, () => performance.now() < turnJumpUntil);

function renderMessage(message, animated = false, beforeRow, prepending = false) {
  if (renderedRows.has(message.id) || (!message.task_event && message.ts <= clearedAt && !outboxQueue.has(message.id))) return;
  const row = document.createElement("div");
  row.className = "message " + message.sender;
  row.dataset.id = message.id;
  row.dataset.ts = message.ts;
  row.dataset.sender = message.sender;
  rowMessages.set(row, message);

  const time = document.createElement("time");
  time.dateTime = message.ts;
  time.className = "time";
  time.textContent = formatMessageTime(message.ts);
  row.append(time);
  const lastTs = messages.lastElementChild?.dataset.ts;
  const later = beforeRow ?? (lastTs && compareMessageTs(lastTs, message.ts) > 0
    ? Array.from(messages.children).find(child => compareMessageTs(child.dataset.ts, message.ts) > 0)
    : null);
  messages.insertBefore(row, later ?? null);
  renderedRows.set(message.id, row);
  updateRowGrouping(row);
  syncTurnMarkForRow(row, prepending);
  if (later && !(beforeRow && prepending)) {
    updateRowGrouping(later);
    syncTurnMarkForRow(later, prepending);
  }
  if (messages.dataset.selecting && !prepending) refreshSelection();
  if (mainHistoryWindow) mainHistoryWindow.observe(row, message.text, animated);
  else mountMessageBody(row, animated);
  return row;
}

function isCodexNotice(message) {
  return message.sender === "codex"
    && !message.codex_request
    && !("request_id" in (message.codex || {}))
    && !message.sticker_id
    && !(message.attachments?.length);
}

function mountMessageBody(row, animated = false) {
  const message = rowMessages.get(row);
  const reactions = row.dataset.reactions === undefined ? message.reactions ?? [] : JSON.parse(row.dataset.reactions || "[]");
  const draft = requestDraftBodies.get(row);
  requestDraftBodies.delete(row);
  const body = draft && message.codex_request ? draft : buildMessageBody(row, message);
  const notice = isCodexNotice(message);
  row.classList.toggle("codex-notice", notice);
  row.append(body);
  const bubble = body.querySelector(".bubble");
  updateCodexBubble(bubble, message);
  if ((message.sender === "codex" || message.codex) && !notice) codexPearl?.mount(row);
  if (draft === body) {
    for (const image of body.querySelectorAll("img")) if (!image.src) stickerObserver.observe(image);
  }
  messageArcObserver.observe(bubble);
  refreshMessageStatus(row);
  delete row.dataset.reactions;
  updateReactions(row, reactions);
  updateRowFavorite(row);
  diffView.mount(row, message);
  if (row === activeVoiceRow) voiceWaves?.update(bubble.querySelector("p"), row.dataset.voiceState);

  if (animated && !document.hidden) {
    const animClass = message.sticker_id && !messageParts(message).text ? "arriving-sticker"
      : message.sender === "user" ? "arriving-user" : "arriving-sw";
    bubble.className += " " + animClass;
    if (animClass === "arriving-user" && composerCard) {
      const cBox = composerCard.getBoundingClientRect?.();
      const bBox = bubble.getBoundingClientRect?.();
      if (cBox?.width > 0 && bBox?.width > 0) {
        const dx = Math.max(-26, Math.min(-14, (cBox.right - bBox.right - 36) * 0.5));
        const dy = Math.max(10, Math.min(26, (cBox.top - bBox.bottom + 24) * 0.32));
        bubble.style.setProperty("--launch-x", `${dx.toFixed(1)}px`);
        bubble.style.setProperty("--launch-y", `${dy.toFixed(1)}px`);
      }
    }
    threadFieldController?.disturbFromElement(bubble, message.sender);
    const clearAnim = () => {
      bubble.classList.remove(animClass);
      if (animClass === "arriving-user" && bubble.style?.removeProperty) {
        bubble.style.removeProperty("--launch-x");
        bubble.style.removeProperty("--launch-y");
      }
    };
    const animations = bubble.getAnimations?.() ?? [];
    if (!animations.length) {
      clearAnim();
    } else {
      void Promise.allSettled(animations.map((animation) => animation.finished)).then(clearAnim);
    }
  }
}

function buildMessageBody(row, message) {
  const { reference, text: rawText } = messageParts(message);
  const text = isCodexNotice(message) ? rawText.replace(/。+$/, "") : rawText;
  const avatar = message.sender === "assistant" ? makeMiniAvatar()
    : (message.sender === "codex" && !isCodexNotice(message) ? makeCodexAvatar() : undefined);
  const { body, content, bubble } = createMessageBody(avatar, text || undefined);
  if (reference) {
    const summary = document.createElement("div");
    summary.className = "reply-reference";
    summary.textContent = "↩ " + reference;
    summary.title = reference;
    content.insertBefore(summary, bubble);
  }
  bubble.setAttribute("aria-label", messageAuthor(message));

  for (const attachment of message.attachments ?? []) {
    if (attachment.preview || IMAGE_TYPES.has(attachment.mimeType)) bubble.append(attachmentThumbnail(attachment));
  }
  if (message.sticker_id) {
    const description = catalog.get(message.sticker_id)?.description || t("msg.stickerFallback");
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "sticker-btn";
    btn.setAttribute("aria-label", t("stickers.enlargeAria", { name: description }));
    btn.append(stickerImage(message.sticker_id, description, "sticker"));
    btn.addEventListener("click", (event) => openStickerPreview(message.sticker_id, btn, event.detail > 0));
    bubble.append(btn);
  }

  const tools = document.createElement("div");
  tools.className = "message-tools";
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", t("msg.toolsAria"));
  function toolButton(key, label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "glass-icon";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.append(contextIcon(key));
    tools.append(button);
    return button;
  }
  const reaction = toolButton("reaction", t("msg.reactionBtn"));
  const reply = toolButton("reply", t("msg.replyBtn"));
  const copy = toolButton("copy", t("msg.copyBtn"));
  const arc = document.createElement("span");
  arc.className = "tools-arc";
  arc.setAttribute("aria-hidden", "true");
  arc.innerHTML = `<svg aria-hidden="true"><path class="tools-arc-fill"/><path class="tools-arc-rim"/><path class="tools-arc-glow is-1"/><path class="tools-arc-glow is-2"/><path class="tools-arc-glow is-3"/></svg>`;
  tools.append(arc);
  reaction.dataset.messageMutation = "reaction";
  reaction.disabled = !canReactInView(message);
  reply.dataset.messageMutation = "reply";
  reaction.setAttribute("aria-controls", "message-menu");
  reaction.setAttribute("popovertarget", "message-menu");
  reaction.setAttribute("aria-expanded", "false");
  reaction.addEventListener("click", event => {
    event.preventDefault();
    if (!canReact(row)) return;
    if (activeMenu?.trigger === reaction && messageMenu.dataset.mode === "reaction") closeMenu(event?.detail === 0);
    else openMessageActions(row, reaction, "reaction");
  });
  reply.addEventListener("click", event => {
    if (event?.detail > 0) reply.blur?.();
    selectQuote(row);
  });
  copy.addEventListener("click", event => {
    if (event?.detail > 0) copy.blur?.();
    void copyMessage(row, copy, null);
  });
  bubble.addEventListener("contextmenu", event => {
    event.preventDefault();
    const point = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : undefined;
    openMessageActions(row, bubble, "context", point);
  });
  const strip = document.createElement("div");
  strip.className = "reaction-strip";
  strip.hidden = true;
  const badges = document.createElement("div");
  badges.className = "reactions";
  const favMark = document.createElement("span");
  favMark.className = "favorite-mark";
  favMark.title = t("favorites.marked");
  favMark.setAttribute("aria-label", t("favorites.marked"));
  favMark.hidden = true;
  favMark.append(contextIcon("favorite"));
  strip.append(badges, favMark);
  if (message.sender === "user") {
    const foot = document.createElement("div");
    foot.className = "message-foot";
    const status = document.createElement("div");
    status.className = "message-status";
    const expedite = document.createElement("button");
    expedite.type = "button";
    expedite.className = "message-status-action expedite-chip";
    expedite.title = t("msg.expediteTitle");
    expedite.setAttribute("aria-label", t("msg.expediteAria"));
    expedite.innerHTML = `<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${MESSAGE_ICONS.expedite}</svg>${t("msg.expediteLabel")}</span>`;
    expedite.hidden = true;
    expedite.addEventListener("click", () => {
      const entry = recallableEntry(row);
      if (!entry) return;
      entry.expedited = true;
      flushOutbox();
    });
    const statusText = document.createElement("span");
    statusText.className = "message-status-text";
    const group = document.createElement("span");
    group.className = "queued-status";
    group.append(statusText);
    status.append(group);
    status.append(expedite);
    foot.append(strip, status);
    content.append(foot);
  } else {
    content.append(strip);
  }
  content.append(tools);
  updateReplyButton(reply, row);
  return body;
}

function removeMessageRow(row, preserveQuote = false) {
  codexPearl?.unmount(row);
  mainHistoryWindow?.unobserve(row);
  if (activeMenu?.row === row) closeMenu();
  if (activeVoiceRow === row) stopSpeech();
  const message = rowMessages.get(row);
  if (!preserveQuote && composerDraft.quote.includes(message)) {
    setQuote(...composerDraft.quote.filter(item => item !== message));
  }
  removeTurnMark(row);
  for (const image of row.querySelectorAll("img")) stickerObserver.unobserve(image);
  const bubble = row.querySelector(".bubble");
  if (bubble) {
    messageArcObserver.unobserve?.(bubble);
  }
  renderedRows.delete(row.dataset.id);
  const next = row.nextElementSibling;
  row.remove();
  if (next) {
    updateRowGrouping(next);
    syncTurnMarkForRow(next);
  }
  if (messages.dataset.selecting) refreshSelection();
}

async function playPending() {
  while (pending.length) {
    const batch = pending[0];
    batch.playback = new AbortController();
    const { signal } = batch.playback;
    let animate = false;
    try {
      const { structuredContent } = await callTool("chat_claim_playback", { batch_id: batch.id }, {
        signal, timeout: PLAYBACK_CLAIM_TIMEOUT_MS,
      });
      animate = Boolean(structuredContent?.animate);
    } catch {
      // The claim controls the arrival effect. The queue still owns the timing.
    }
    if (signal.aborted) return;
    try {
      for (const [index, message] of batch.messages.entries()) {
        const delay = message.delay_ms || (index ? 440 + Math.floor(Math.random() * 160) : 0);
        if (delay) {
          await new Promise(resolve => {
            const cancel = () => {
              clearTimeout(timer);
              resolve();
            };
            const timer = setTimeout(() => {
              signal.removeEventListener("abort", cancel);
              resolve();
            }, delay);
            signal.addEventListener("abort", cancel, { once: true });
          });
          if (signal.aborted) return;
        }
        const scroll = isNearBottom();
        renderMessage(message, animate);
        if (scroll) scrollToLatest();
        batch.onVoiceRowReady?.();
      }
    } catch {
      // Release the batch so the next snapshot can retry any missing rows.
    }
    pending.shift();
    batch.onVoiceRowReady?.();
    updateControls();
  }
}

function flushPending(finish = () => true) {
  const scroll = isNearBottom();
  const active = pending[0];
  for (const batch of pending.splice(0)) {
    if (finish(batch)) {
      batch.playback?.abort();
      for (const message of batch.messages) renderMessage(message);
      batch.onVoiceRowReady?.();
    } else pending.push(batch);
  }
  if (scroll) scrollToLatest();
  updateControls();
  if (pending.length && pending[0] !== active) void playPending();
}

function queueIncoming(state, incoming, freshAfter = -Infinity) {
  const { conversation_id: conversationId, host_trajectory_id: trajectoryId = viewedTrajectoryId } = state;
  const queuedIds = new Set(pending.flatMap(batch => batch.messages.map(message => message.id)));
  if (!incoming.length || clearing || conversationStatus === "deleted" || document.hidden || !conversationId
    || conversationId !== viewedThreadId()) return queuedIds;

  const startPlayback = !pending.length;
  const batches = new Map(pending.map(batch => [batch.id, batch]));
  let addedBatch = false;
  for (const message of incoming) {
    if (message.sender !== "assistant" || !message.batch_id || message.ts <= clearedAt
      || !(Date.parse(message.ts) >= freshAfter) || queuedIds.has(message.id) || renderedRows.has(message.id)) continue;
    let batch = batches.get(message.batch_id);
    if (!batch) {
      batch = { id: message.batch_id, trajectoryId, messages: [] };
      batches.set(batch.id, batch);
      pending.push(batch);
      addedBatch = true;
    }
    batch.messages.push(message);
    queuedIds.add(message.id);
  }
  if (addedBatch && state.new_messages && trajectoryId && trajectoryId !== viewedTrajectoryId) cancelSyncRequest();
  if (startPlayback && pending.length) void playPending();
  return queuedIds;
}

function applyStickerCatalog(stickers) {
  if (!stickers || (stickers.length === catalog.size && stickers.every(item => {
    const known = catalog.get(item.id);
    return known?.description === item.description && known?.collection === item.collection
      && known?.collection_key === item.collection_key
      && known?.feedback?.mode === item.feedback?.mode && known?.feedback?.instruction === item.feedback?.instruction
      && ["tags", "aliases"].every(field => {
        const previous = known?.[field] ?? [];
        const current = item[field] ?? [];
        return previous.length === current.length && previous.every((value, index) => value === current[index]);
      });
  }))) return;
  catalog = new Map(stickers.map(item => [item.id, item]));
  renderQuote();
  renderStickerSuggestions();
  if (activeMenu?.menu === messageMenu && messageMenu.dataset.mode === "reaction") closeMenu(true);
  if (!stickerSheet.hidden) renderStickerSheet();
}

function closeChildThread() {
  childThreadRequest?.abort();
  if (!childThread.open) return;
  childThreadWheel?.cancel();
  childThread.close();
}

async function loadChildThread() {
  if (!childThread.open) return;
  childThreadRequest?.abort();
  const request = childThreadRequest = new AbortController();
  const { signal } = request;
  const tool = "chat_codex_thread_messages";
  childThreadWheel?.cancel();
  childLog = undefined;
  childThreadPearl?.unmount(childThreadMessages);
  childHistoryWindow?.reset();
  childThreadMessages.replaceChildren();
  childThreadMessages.hidden = true;
  childThreadState.hidden = false;
  childThreadRetry.hidden = true;
  childThreadStatus.textContent = t("child.loading");
  try {
    const { structuredContent } = await callTool(tool, { thread_id: childThread.dataset.threadId }, { signal });
    if (signal.aborted || !childThread.open) return;
    const log = structuredContent?.messages;
    if (!Array.isArray(log)) throw new Error("Invalid Codex transcript");
    if (!log.length) {
      childThreadStatus.textContent = t("child.empty");
      childThreadRetry.hidden = false;
      return;
    }
    childLog = log;
    childPageStart = log.length;
    appendChildHistory();
    childThreadState.hidden = true;
    childThreadMessages.hidden = false;
    childThreadScroll.scrollTop = childPageStart ? childThreadScroll.scrollHeight : 0;
    updateThreadDepth(childThreadScroll, childThreadDepth);
  } catch (error) {
    if (signal.aborted || !childThread.open) return;
    childThreadStatus.textContent = isMissingTool(error, tool)
      ? t("child.restartMcp")
      : error.message || t("child.readFailed");
    childThreadRetry.hidden = false;
  } finally {
    if (childThreadRequest === request) childThreadRequest = undefined;
  }
}

let childLog, childPageStart = 0;
function makeChildAssistantAvatar() {
  const badge = document.createElement("span");
  badge.className = "mini-avatar";
  badge.setAttribute("aria-hidden", "true");
  const img = document.createElement("img");
  img.src = headerAvatar.src;
  img.alt = "";
  badge.append(img);
  return badge;
}

function mountChildRow(row) {
  const { role, text } = childLog[Number(row.dataset.index)];
  const author = document.createElement("span");
  author.className = "child-thread-author sr-only";
  author.textContent = role === "user" ? t("child.userSide") : "Codex";
  const avatar = role === "codex" ? makeCodexAvatar() : makeChildAssistantAvatar();
  row.append(author, createMessageBody(avatar, text).body);
  if (role === "codex") childThreadPearl?.mount(row);
}
const childHistoryWindow = historyWindow(childThreadScroll, childThreadMessages, mountChildRow,
  row => { childThreadPearl?.unmount(row); row.replaceChildren(); }, () => childThreadWheel);
function appendChildHistory() {
  if (!childLog || !childPageStart || !childThread.open) return;
  const end = childPageStart;
  childPageStart = Math.max(0, end - historyPageSize(childThreadScroll));
  const anchor = childThreadMessages.firstElementChild;
  const restore = capturePrependAnchor(childThreadScroll, childThreadMessages, anchor, childThreadWheel);
  const fragment = document.createDocumentFragment?.();
  for (let i = childPageStart; i < end; i++) {
    const { role, text } = childLog[i];
    const previousRole = childLog[i - 1]?.role;
    const row = document.createElement("li");
    row.dataset.index = String(i);
    row.dataset.role = role;
    row.className = "message " + role;
    if (previousRole) row.className += role === previousRole ? " compact" : " group-gap";
    if (fragment) fragment.append(row);
    else childThreadMessages.insertBefore(row, anchor ?? null);
    if (childHistoryWindow) childHistoryWindow.observe(row, text);
    else mountChildRow(row);
  }
  if (fragment) childThreadMessages.insertBefore(fragment, anchor ?? null);
  restore?.();
}

function codexThreadTitle(value) {
  const title = value?.trim() || "";
  return title.split("·").some(part => ["新开会话", "续聊会话"].includes(part.trim())) ? "" : title;
}

function renderThreadSatellites(closedThreads = new Set(), allThreads) {
  const titles = new Map(allThreads);
  const unnamed = new Set();
  for (const [id, title] of titles) {
    if (!codexThreadTitle(title)) {
      unnamed.add(id);
      titles.set(id, "");
    }
  }
  for (const row of allThreads && !unnamed.size ? [] : messages.children) {
    const message = rowMessages.get(row), ref = message?.codex;
    const id = ref?.thread_id;
    if (!id || closedThreads.has(id) || (allThreads && !unnamed.has(id))) continue;
    const name = codexThreadTitle(ref.thread_name);
    if (name || !titles.get(id)) {
      const task = !ref.done && ref.request_id == null
        ? codexThreadTitle(ref.task_summary || message.text?.replace(/^已交给 Codex[：:]\s*/, "")) : "";
      const summary = task.split(/\n|(?<=[。！？!?])|(?<=\.)\s+/, 1)[0].replace(/\s+/g, " ").slice(0, 64);
      titles.set(id, name || summary);
    }
  }
  for (const id of closedThreads) titles.delete(id);
  const existing = new Map(Array.from(satellites.children, orbit => [orbit.dataset.threadId, orbit]));
  let slot = 0;
  for (const [id, name] of titles) {
    const title = name || "Codex · " + id.slice(0, 8);
    let orbit = existing.get(id);
    if (!orbit) {
      orbit = document.createElement("div");
      orbit.className = "satellite-orbit";
      orbit.dataset.threadId = id;
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-haspopup", "dialog");
      button.setAttribute("aria-controls", "child-thread");
      button.append(document.createElement("span"));
      button.addEventListener("click", () => {
        childThreadAvatar.src = headerAvatar.src;
        document.getElementById("child-thread-title").textContent = button.firstElementChild.textContent;
        childThread.dataset.threadId = id;
        if (!childThread.open) childThread.showModal();
        childFieldController ??= attachThreadField(childThreadShell, childThreadDepth,
          document.getElementById("child-thread-field"), childThreadScroll, effects);
        void loadChildThread();
      });
      orbit.append(button);
      satellites.append(orbit);
    }
    if (orbit.dataset.slot !== String(slot)) {
      orbit.dataset.slot = String(slot);
      const spread = slot / (slot + 2), phase = (9 + slot * 61.8034) % 100, period = 25 + 9 * spread;
      orbit.style.setProperty("--orbit-width", (59 + 19 * spread) + "px");
      orbit.style.setProperty("--orbit-height", (49 + 9 * spread) + "px");
      orbit.style.setProperty("--planet", `hsl(${(194 + slot * 137.508) % 360} 72% 62%)`);
      orbit.style.setProperty("--phase", phase + "%");
      orbit.style.setProperty("--period", period + "s");
      orbit.style.setProperty("--delay", (-period * phase / 100) + "s");
    }
    const label = orbit.firstElementChild.firstElementChild;
    if (label.textContent !== title) {
      label.textContent = title;
      orbit.firstElementChild.setAttribute("aria-label", title);
    }
    if (childThread.open && childThread.dataset.threadId === id) {
      const heading = document.getElementById("child-thread-title");
      if (heading.textContent !== title) heading.textContent = title;
    }
    slot++;
  }
  for (const [id, orbit] of existing) if (!titles.has(id)) orbit.remove();
  satellites.hidden = !titles.size;
  if (childThread.open && !titles.has(childThread.dataset.threadId)) closeChildThread();
}
document.getElementById("child-thread-back").addEventListener("click", closeChildThread);
childThread.addEventListener("cancel", event => {
  event.preventDefault();
  closeChildThread();
});
childThread.addEventListener("close", () => {
  if (childThread.open) return;
  childThreadRequest?.abort();
  childFieldController?.disconnect?.();
  childFieldController = undefined;
  childLog = undefined;
  childThreadPearl?.unmount(childThreadMessages);
  childHistoryWindow?.reset();
  childThreadMessages.replaceChildren();
});
childThreadRetry.addEventListener("click", loadChildThread);

async function applyState(state, wait, allowLive, signal, autoScroll = true) {
  const scrollHeight = thread.scrollHeight;
  const scroll = isNearBottom(scrollHeight);
  let rowsChanged = false;
  if (errorLine.dataset.source === "history") setError();
  const openingHistory = !loaded && state.messages.length > 80;
  const trajectory = state.host_trajectory_id;
  const previous = viewedTrajectoryId;
  const stale = item => {
    if (!trajectory || !item) return false;
    item.trajectoryId ||= previous || trajectory;
    return item.trajectoryId !== trajectory;
  };
  if (previous && trajectory && previous !== trajectory) {
    allowLive = false;
    stopSpeech();
  }
  if (trajectory) viewedTrajectoryId = trajectory;
  if (wait && replyWait === wait && wait.conversation.id === state.conversation_id) {
    if (stale(wait)
      || state.messages.some(message => wait.responseId ? message.id === wait.responseId
        : (message.id === wait.messageId && (message.reactions?.some(reaction => reaction.assistant)
          || ["failed", "too_long", "unconfirmed"].includes(message.delivery)))
          || (!wait.overlapsReply && message.sender === "assistant" && Date.parse(message.ts) >= wait.sentAt))) {
      endReplyWait(wait);
    }
  }
  if (pending.some(stale)) flushPending(stale);
  applyStickerCatalog(state.stickers);
  if (state.pending_votes) void updateVoteContext(state.conversation_id, state.pending_votes);

  const reactionAdditions = new Map();
  if (hostConversation.id && !viewingOtherConversation() && localMessages.length) {
    for (const message of state.messages) {
      if (message.sender !== "user" || matchedLocalEchoes.has(message.id)) continue;
      const match = findLocalEcho(message);
      if (!match) continue;
      const matched = new Set(localMessages.splice(...match));
      matchedLocalEchoes.add(message.id);
      if (replyWait && [...matched].some(item => item.id === replyWait.messageId)) {
        replyWait.messageId = message.id;
      }
      if (composerDraft.quote.some(item => matched.has(item))) {
        setQuote(...new Set(composerDraft.quote.map(item => matched.has(item) ? message : item)));
      }
      const additions = new Set();
      for (const local of matched) {
        for (const { sticker_id } of local.reactions ?? []) additions.add(sticker_id);
        const row = renderedRows.get(local.id);
        if (row) {
          removeMessageRow(row);
          rowsChanged = true;
        }
      }
      if (additions.size) reactionAdditions.set(message.id, [...additions]);
    }
    if (!localMessages.length) matchedLocalEchoes.clear();
  }
  const freshAfter = Math.max(conversationOpenedAt, Date.now() - LIVE_POLL_WINDOW_MS);
  const queuedIds = queueIncoming(state, allowLive ? state.messages : [], freshAfter);
  let sliceStart = performance.now();
  for (const message of state.messages) {
    if (openingHistory && performance.now() - sliceStart >= 8) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve, 0));
      if (signal.aborted) return;
      sliceStart = performance.now();
    }
    if (!message.task_event && message.ts <= clearedAt) continue;
    let row = renderedRows.get(message.id);
    if (row) {
      const previous = rowMessages.get(row);
      updateSpeechPart(previous, message.speech_part);
      if (message.host_step != null) previous.host_step = message.host_step;
      if (message.codex) {
        const bubble = row.querySelector(".bubble");
        if (previous.text !== message.text) {
          previous.text = message.text;
          const paragraph = bubble?.querySelector("p");
          if (paragraph) paragraph.textContent = messageParts(message).text;
        }
        previous.codex = message.codex;
        previous.codex_request = message.codex_request;
        if (bubble) {
          updateCodexBubble(bubble, message);
          const notice = isCodexNotice(message);
          row.classList.toggle("codex-notice", notice);
          if (notice) codexPearl?.unmount(row);
          else codexPearl?.mount(row);
        }
      }
      if (previous.delivery !== message.delivery) {
        previous.delivery = message.delivery;
        refreshMessageStatus(row);
      }
      if (!pendingReactions.has(row)) updateReactions(row, message.reactions ?? []);
    } else if (!queuedIds.has(message.id)) {
      row = renderMessage(message, false, undefined, true);
      rowsChanged ||= Boolean(row);
    }
    const additions = reactionAdditions.get(message.id);
    if (row && additions) void saveMessageReactions(row, additions);
  }
  // An earlier native input can arrive after its successor is already on screen.
  let nextRow;
  for (let i = state.messages.length - 1; i >= 0; i--) {
    const row = renderedRows.get(state.messages[i].id);
    if (!row) continue;
    if (nextRow && row.nextElementSibling !== nextRow && (row.compareDocumentPosition(nextRow) & Node.DOCUMENT_POSITION_PRECEDING)) {
      const oldNext = row.nextElementSibling;
      removeTurnMark(row);
      messages.insertBefore(row, nextRow);
      for (const affected of [oldNext, row, nextRow]) {
        if (!affected) continue;
        updateRowGrouping(affected);
        syncTurnMarkForRow(affected);
      }
      rowsChanged = true;
    }
    nextRow = row;
  }
  loaded = true;
  if (rowsChanged) {
    applyTurnPage(activeTurnMark ? turnPage : pageOfTurn(Math.max(0, turns.length - 1)));
    scheduleTurnUpdate();
    if (messages.dataset.selecting) refreshSelection();
  }
  applyDiffUpdates(state);
  if (state.closed_satellite_threads || state.messages.some(message => message.codex)) {
    renderThreadSatellites(new Set(state.closed_satellite_threads), state.satellite_threads);
  }
  updateControls();
  if (autoScroll && scroll && (rowsChanged || thread.scrollHeight !== scrollHeight)) scrollToLatest();
}

function applyDiffUpdates(state) {
  for (const [id, summary] of Object.entries(state.codex_diffs || {})) {
    const row = renderedRows.get(id);
    if (row) diffView.update(row, state.conversation_id, rowMessages.get(row), summary);
  }
  if (state.diff_cursor != null) diffCursor = state.diff_cursor;
}

function cancelSyncRequest() {
  syncRequest?.abort();
  syncRequest = undefined;
}

let earlierPageRequest;
function loadEarlierPage() {
  if (earlierPageRequest) return earlierPageRequest;
  if (!historyBefore) return;
  if (syncRequest) {
    preloadQueued = true;
    return;
  }
  const pending = loadState("", false, true);
  earlierPageRequest = pending;
  pending.finally(() => { if (earlierPageRequest === pending) earlierPageRequest = undefined; });
  return pending;
}

async function loadState(targetMessageId = "", polling = false, earlier = false) {
  if (syncRequest || clearing) return;
  const conversationId = viewedThreadId();
  const openId = !hostConversation.authority && hostAcceptsMessages() ? hostConversation.openId : "";
  const opening = !loaded;
  const pageSize = historyPageSize(thread);
  const wait = replyWait;
  const request = new AbortController();
  syncRequest = request;
  const conditional = polling && loaded && !targetMessageId && !speechNeedsSync && !pendingReactions.size && !pending.length;
  const readPage = async (beforeId = "") => {
    const { structuredContent: page } = await callTool("chat_load_state", {
      conversation_id: conversationId,
      limit: pageSize,
      ...(!beforeId && conditional && stateRevision && { state_after: stateRevision }),
      ...(!beforeId && canUpdateVoteContext(conversationId) && { include_votes: true }),
      include_threads: !beforeId && (!app.getHostCapabilities()?.message || !conversationPanel.hidden),
      ...(!beforeId && (!conversationPanel.hidden || !favoritesPanel.hidden) && { mark_read: false }),
      ...(!beforeId && diffCursor != null && { diff_after: diffCursor }),
      ...(beforeId && { before_id: beforeId }),
      ...(!beforeId && openId && { panel_open_id: openId }),
    }, { signal: request.signal, timeout: 6000 });
    if (page.conversation_id !== conversationId) throw new Error(t("sync.convMismatch"));
    return page;
  };
  try {
    if (earlier && historyBefore) {
      const cursor = historyBefore;
      const page = await readPage(cursor);
      if (request.signal.aborted || historyBefore !== cursor) return;
      const anchor = renderedRows.get(cursor) ?? messages.firstElementChild;
      const restore = capturePrependAnchor(thread, messages, anchor, smoothScrollController, true);
      const previousTurns = turns.length - turnPrefix.length;
      const oldFirst = firstTurnOrdinal + turnPrefix.length;
      setTurnBoundary(page);
      historyBefore = page.has_older && page.messages[0]?.id !== cursor ? page.messages[0]?.id || "" : "";
      for (const message of page.messages) renderMessage(message, false, anchor, true);
      if (anchor) {
        updateRowGrouping(anchor);
        syncTurnMarkForRow(anchor, true);
      }
      if (!Number.isInteger(page.turn_offset)) firstTurnOrdinal = oldFirst - (turns.length - previousTurns);
      if (messages.dataset.selecting) refreshSelection();
      for (const [id, summary] of Object.entries(page.codex_diffs ?? {})) {
        const row = renderedRows.get(id);
        if (row) diffView.update(row, conversationId, rowMessages.get(row), summary);
      }
      restore?.();
      applyTurnPage(turnPage);
      scheduleTurnUpdate();
      return true;
    }
    const state = await readPage();
    if (request.signal.aborted) return;
    const previousStatus = conversationStatus;
    if (state.conversation_status) {
      conversationStatus = state.conversation_status;
      if (inactiveConversation() && replyWait?.conversation.id === conversationId) endReplyWait(replyWait);
      if (conversationStatus === "unavailable" && previousStatus !== conversationStatus) resetRenderedThread();
      if (conversationStatus === "deleted" && previousStatus !== "deleted") {
        forgetConversation(conversationId);
      }
    }
    const senderChanged = !updatingSenderSettings && (targetSenderOnline !== (state.target_sender_online === true)
      || targetSenderEnabled !== state.target_sender_enabled);
    if (senderChanged) {
      targetSenderOnline = state.target_sender_online === true;
      targetSenderEnabled = state.target_sender_enabled;
      renderSenderSettings();
    }
    const owner = openId && parseConversationId(state.panel_conversation_id);
    if (owner) {
      if (wait && wait === replyWait && !wait.conversation.id && (!conversationId || conversationId === owner)) {
        wait.trajectoryId ||= state.host_trajectory_id;
      }
      return setConversation({ id: owner, authority: "pane", openId }, selectedThreadId, targetMessageId);
    }
    if (state.threads && JSON.stringify(state.threads) !== JSON.stringify(threads)) {
      threads = state.threads;
      renderThreads();
      if (viewedThreadId() !== conversationId) {
        resetThreadView();
        updateControls();
        syncRequest = undefined;
        void loadState();
        return;
      }
    } else if (!state.threads && conversationPanel.hidden && favoritesPanel.hidden) {
      liveOtherUnread = Math.max(0, Number(state.unread_total) || 0);
      syncConversationsUnreadBadge(liveOtherUnread);
    }
    if (!hostAcceptsMessages() && !selectedThreadId && !hostConversation.id && overviewThreadId()) {
      return setConversation(hostConversation, overviewThreadId(), targetMessageId);
    }
    const workingChanged = typeof state.working === "boolean" && hostWorking !== state.working;
    if (workingChanged) hostWorking = state.working;
    const codexWaitingChanged = codexWaiting !== (state.codex_waiting === true);
    codexWaiting = state.codex_waiting === true;
    if (state.messages_unchanged) {
      if (errorLine.dataset.source === "history") setError();
      if (state.pending_votes) void updateVoteContext(conversationId, state.pending_votes);
      applyDiffUpdates(state);
      if (workingChanged || codexWaitingChanged || senderChanged || previousStatus !== conversationStatus) updateControls();
      return true;
    }
    // An open view can miss more than one window while hidden. Walk back only if
    // the new window does not overlap a mounted page. An explicit jump seeks its target.
    let pageRows = state.messages.length;
    const tailTurns = opening && !state.turn_prefix && Number.isInteger(state.turn_offset)
      ? state.messages.filter((m, i, rows) => m.sender === "user" && rows[i - 1]?.sender !== "user").length : 0;
    const tailPage = Math.floor((state.turn_offset + tailTurns - 1) / turnPageSize);
    let seekingTarget = Boolean(targetMessageId && !renderedRows.has(targetMessageId));
    const rewound = viewedTrajectoryId && state.host_trajectory_id && viewedTrajectoryId !== state.host_trajectory_id;
    const oldIds = rewound ? [...Array.from(messages.children, row => row.dataset.id), ...pending.flatMap(batch => batch.messages.map(m => m.id))]
      : [...renderedRows.keys()].filter(id => rowMessages.get(renderedRows.get(id))?.delivery === "host_queued");
    const needsOlder = (page) => {
      if (seekingTarget && page.messages.some(message => message.id === targetMessageId)) seekingTarget = false;
      const oldest = page.messages[0];
      if (!page.has_older || !oldest) return false;
      if (rewound || targetMessageId) return rewound || seekingTarget;
      if (opening) return pageRows < pageSize || (tailTurns && page.turn_offset > tailPage * turnPageSize);
      return loaded && !page.messages.some(message => renderedRows.has(message.id))
        && !pending.some(batch => batch.messages.some(message => message.id === oldest.id));
    };
    const pages = [state.messages];
    let page = state;
    while (conversationId && needsOlder(page)) {
      const cursor = page.messages[0].id;
      page = await readPage(cursor);
      if (page.messages.some(message => message.id === cursor)) break;
      pageRows += page.messages.length;
      if (request.signal.aborted) return;
      pages.push(page.messages);
      if (page.codex_diffs) state.codex_diffs = { ...page.codex_diffs, ...state.codex_diffs };
    }
    if (pages.length > 1) state.messages = pages.reverse().flat();
    const extendsHistory = historyBefore && state.messages.some(message => message.id === historyBefore);
    const stableMark = extendsHistory && !Number.isInteger(page.turn_offset) && turns.at(-1);
    const stableOrdinal = firstTurnOrdinal + turns.length - 1;
    if (opening || rewound || extendsHistory) {
      setTurnBoundary(page);
      historyBefore = page.has_older ? state.messages[0]?.id || "" : "";
    }
    // The initial snapshot and explicit history lookups render immediately.
    await applyState(state, wait, loaded && !targetMessageId, request.signal, !targetMessageId);
    if (request.signal.aborted) return;
    const stableIndex = stableMark ? turns.indexOf(stableMark) : -1;
    if (stableIndex >= 0) {
      firstTurnOrdinal = stableOrdinal - stableIndex;
      applyTurnPage(turnPage);
    }
    if (oldIds.length) {
      const retained = new Set(state.messages.map(m => m.id));
      const restored = [];
      for (const id of oldIds) {
        const row = renderedRows.get(id);
        if (row && !id.startsWith("local-") && !retained.has(id)) {
          const message = rowMessages.get(row);
          if (!rewound && page.has_older && message.ts <= state.messages[0]?.ts) continue;
          if (message?.sender === "user" && (!rewound || state.host_rewind_ids?.includes(id) || (Number.isInteger(state.host_rewind_step)
              && message.host_step === state.host_rewind_step + 1))) restored.push(message);
          removeMessageRow(row);
        }
      }
      if (restored.length && !recallingThreads.has(conversationId)) {
        const draft = composerDraft;
        await restoreHostDraft(draft, restored);
        if (draft === composerDraft) renderComposerDraft();
      }
      updateControls();
    }
    if (!request.signal.aborted) {
      speechNeedsSync = false;
      stateRevision = pendingReactions.size || (replyWait && replyWait !== wait) ? undefined : state.state_revision;
    }
    return true;
  } catch (error) {
    if (request.signal.aborted || (!errorLine.hidden && errorLine.dataset.source !== "history")) return;
    const detail = String(error?.message ?? error);
    const staleServer = /\b(include_threads|before_id|mark_read)\b/.test(detail)
      && /unexpected keyword argument|unexpected_keyword_argument|additional propert/i.test(detail);
    setError(staleServer
      ? t("sync.oldServer")
      : t("sync.retrying"), "history");
  } finally {
    if (syncRequest === request) {
      syncRequest = undefined;
      if (preloadQueued) {
        preloadQueued = false;
        if (!document.hidden && nearHistoryStart(thread)) void loadEarlierPage();
      }
      void playSpeech();
    }
  }
}

function scheduleSync(targetMessageId = "", polling = false) {
  clearTimeout(syncTimer);
  if (!connected || document.hidden || !app.getHostCapabilities()?.serverTools) return;
  if (targetMessageId) cancelSyncRequest();
  const request = loadState(targetMessageId, polling);
  syncTimer = setTimeout(() => scheduleSync("", true), SYNC_INTERVAL_MS);
  return request;
}

function selectConversation(conversationId, targetMessageId = "") {
  if (conversationId && conversationsButton.disabled) return;
  setConversationPanelOpen(false);
  setError();
  const nextSelectedId = conversationId && conversationId === hostConversation.id && hostAcceptsMessages() ? "" : conversationId;
  if (targetMessageId && (nextSelectedId || hostConversation.id) === viewedThreadId()) return scheduleSync(targetMessageId);
  return setConversation(hostConversation, nextSelectedId, targetMessageId);
}

async function openConversationMessage(conversationId, messageId) {
  let row = conversationId === viewedThreadId() && renderedRows.get(messageId);
  if (row) {
    setConversationPanelOpen(false);
    setError();
  } else {
    if (!await selectConversation(conversationId, messageId) || conversationId !== viewedThreadId()) return;
    if (pending.some(batch => batch.messages.some(message => message.id === messageId))) flushPending();
    row = renderedRows.get(messageId);
  }
  if (row) revealMessage(row);
  else setError(t("sync.missingOriginal"));
}

let inputResizeAnimation;

function resizeInput() {
  const previous = parseFloat(input.style.height) || 24;
  const visible = inputResizeAnimation?.playState === "running"
    ? input.getBoundingClientRect().height : previous;
  // Measure at full width, even if the previous height animation is still running.
  input.style.setProperty("overflow", "hidden", "important");
  input.style.setProperty("height", "0px", "important");
  const contentHeight = input.scrollHeight;
  const next = Math.max(24, Math.min(112, contentHeight));
  input.style.height = next + "px";
  input.style.overflow = "";
  if (next === previous) return;

  const opening = next > previous;
  inputResizeAnimation?.cancel();
  if (input.animate && visible !== next && !document.hidden && !motionPreference?.matches) {
    const style = getComputedStyle(input);
    const duration = parseFloat(style.getPropertyValue(opening ? "--composer-expand-duration" : "--composer-collapse-duration"));
    const easing = style.getPropertyValue(opening ? "--ease-soft-expand" : "--ease-soft-collapse").trim();
    const keyframes = { height: [visible + "px", next + "px"] };
    // Keep the text pinned to the top while the field grows to fit it.
    if (contentHeight <= next) keyframes.overflow = ["clip", "clip"];
    inputResizeAnimation = input.animate(keyframes, { duration, easing });
  }
}

function draftFor(id, panelDraft) {
  const saved = composerDrafts.get(id);
  if (saved && panelDraft && saved !== panelDraft) {
    saved.text = [saved.text, panelDraft.text].filter(Boolean).join("\n");
    saved.quote = [...new Set([...saved.quote, ...panelDraft.quote])];
    saved.attachments.push(...panelDraft.attachments);
    saved.revision = Math.max(saved.revision, panelDraft.revision);
  }
  const draft = saved ?? panelDraft ?? { text: "", quote: [], attachments: [], revision: 0 };
  if (id && !saved) composerDrafts.set(id, draft);
  return draft;
}

function renderComposerDraft() {
  if (input.value !== composerDraft.text) {
    input.value = composerDraft.text;
    resizeInput();
  }
  renderQuote();
  renderAttachments();
}

function setComposerText(text) {
  composerDraft.text = text;
  composerDraft.revision = ++lastDraftEdit;
  if (input.value !== text) input.value = text;
  resizeInput();
}

function attachmentsForEditing(entry) {
  return entry.stickerId ? [...entry.attachments, {
    stickerId: entry.stickerId, name: catalog.get(entry.stickerId)?.description || entry.stickerId,
  }] : entry.attachments;
}

function releaseAttachment(item) {
  if (item.preview) URL.revokeObjectURL(item.preview);
}

function attachmentSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

const WIRE_REFERENCE_LABELS = {
  file: "引用文件", folder: "引用文件夹", project: "引用项目", plugin: "插件", drive: "Drive 文件",
};

function attachmentSummary({ name, file, path, referenceKind, plugin }) {
  if (file) return `附件：${name}（${attachmentSize(file.size)}）`;
  if (referenceKind === "plugin") return `引用插件：${name}（${plugin}）\n插件目录：${path}`;
  if (referenceKind === "drive") return `引用 Drive 文件：${name}\n文件链接：${path}`;
  const label = WIRE_REFERENCE_LABELS[referenceKind];
  return referenceKind === "project" ? `${label}：${name}（${path}）` : `${label}：${path}`;
}

function renderAttachments() {
  const items = composerDraft.attachments;
  const nowOpen = Boolean(items.length);
  attachmentList.hidden = !nowOpen;
  for (const image of attachmentList.querySelectorAll("img")) stickerObserver.unobserve(image);
  if (nowOpen) {
    attachmentList.replaceChildren();
  } else {
    setTimeout(() => { if (attachmentList.hidden) attachmentList.replaceChildren(); }, 440);
    return;
  }
  for (const item of items) {
    const chip = document.createElement("div");
    chip.className = "attachment-item";
    if (item.stickerId) {
      chip.append(stickerImage(item.stickerId, "", ""));
    } else if (item.preview) {
      const image = document.createElement("img");
      image.src = item.preview;
      image.alt = "";
      chip.append(image);
    } else {
      chip.append(composerIcon(item.logo, item.plugin === "gdrive" ? "drive" : item.referenceKind || "attachment"));
    }
    const label = document.createElement("div");
    label.className = "attachment-label";
    const name = document.createElement("span");
    name.textContent = item.name;
    name.title = item.path || item.name;
    const detail = document.createElement("small");
    detail.textContent = item.stickerId ? t("attach.stickerBadge") : item.file ? attachmentSize(item.file.size) : referenceLabel(item.referenceKind);
    label.append(name, detail);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "glass-icon";
    remove.textContent = "×";
    remove.setAttribute("aria-label", t("attach.removeAria", { name: item.name }));
    remove.addEventListener("click", () => {
      const index = composerDraft.attachments.indexOf(item);
      if (!canSendInView() || index < 0) return;
      composerDraft.attachments.splice(index, 1);
      releaseAttachment(item);
      if (errorLine.dataset.source === "attachment" && composerDraft.attachments.length <= MAX_ATTACHMENTS) setError();
      renderAttachments();
      updateControls();
    });
    chip.append(label, remove);
    attachmentList.append(chip);
  }
}

function addAttachments(sources) {
  if (!canSendInView() || !sources.length) return;
  const supported = sources.filter(source => !source.type?.startsWith("image/") || IMAGE_TYPES.has(source.type));
  const items = composerDraft.attachments;
  const room = Math.max(0, MAX_ATTACHMENTS - items.length);
  for (const source of supported.slice(0, room)) {
    if (source.referenceKind || source.stickerId) {
      items.push(source);
      continue;
    }
    const file = source;
    items.push({
      file,
      name: (file.name || t("attach.pastedImage")).replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 180),
      ...(IMAGE_TYPES.has(file.type) && { id: newClientId(), preview: URL.createObjectURL(file) }),
    });
  }
  if (supported.length !== sources.length) setError(t("attach.imageFormat"), "attachment");
  else if (supported.length > room) setError(t("attach.maxCount", { max: MAX_ATTACHMENTS }), "attachment");
  else if (errorLine.dataset.source === "attachment") setError();
  renderAttachments();
  updateControls();
}

async function pickReference(referenceKind) {
  if (plusButton.disabled || pickingReference) return;
  closeMenu(true);
  const draft = composerDraft;
  const sameConversation = () => draft === composerDraft && canSendInView();
  const tool = "chat_pick_reference";
  pickingReference = true;
  updateControls();
  try {
    const { structuredContent: { path } } = await callTool(tool, { kind: referenceKind }, { timeout: 125_000 });
    if (!path || !sameConversation()) return;
    addAttachments([{
      path,
      referenceKind,
      name: path.split(/[/\\]/).filter(Boolean).at(-1) || path,
    }]);
  } catch (error) {
    if (sameConversation()) {
      setError(isMissingTool(error, tool)
        ? t("attach.pickerRestart")
        : error.message || t("attach.pickerFailed"), "attachment");
    }
  } finally {
    pickingReference = false;
    updateControls();
  }
}

function contextMenuOption(name, detail, select, icon) {
  const button = document.createElement("button");
  button.type = "button";
  const label = icon ? document.createElement("span") : button;
  label.textContent = name;
  if (detail) {
    button.title = detail;
    const info = document.createElement("small");
    info.textContent = detail;
    label.append(info);
  }
  if (icon) button.append(icon, label);
  button.addEventListener("click", select);
  return button;
}

async function pickProject() {
  if (plusButton.disabled || activeMenu?.menu !== plusMenu) return;
  closeMenu();
  const status = document.createElement("p");
  status.className = "hint";
  status.setAttribute("role", "status");
  status.textContent = t("codexProjects.loading");
  const draft = composerDraft;
  const results = document.createElement("div");
  results.className = "project-results";
  results.append(status);
  projectMenu.replaceChildren(results);
  openMenu(projectMenu, plusButton);
  projectMenu.focus?.({ preventScroll: true });
  const menu = activeMenu;
  const isCurrent = () => activeMenu === menu && composerDraft === draft && !plusButton.disabled;
  menu.request = new AbortController();
  const tool = "chat_list_projects";
  try {
    const { structuredContent: { projects } } = await callTool(tool, {}, { timeout: 65_000, signal: menu.request.signal });
    if (!isCurrent()) return;
    const options = projects.flatMap(({ name, roots }) => roots.map(path => {
      const option = contextMenuOption(name, path, () => {
        if (!isCurrent() || draft.attachments.some(item => item.path === path && item.referenceKind === "project")) return;
        closeMenu(true);
        addAttachments([{ name, path, referenceKind: "project" }]);
      }, contextIcon("project"));
      option.disabled = draft.attachments.some(item => item.path === path && item.referenceKind === "project");
      if (option.disabled) option.title = t("codexProjects.attached");
      return option;
    }));
    if (options.length) {
      const search = document.createElement("input");
      search.type = "search";
      search.className = "panel-search";
      search.placeholder = t("codexProjects.search");
      search.setAttribute("aria-label", search.placeholder);
      search.addEventListener("input", () => {
        const tokens = search.value.trim().toLocaleLowerCase().split(/\s+/);
        for (const option of options) {
          const text = option.textContent.toLocaleLowerCase();
          option.hidden = !tokens.every(token => text.includes(token));
        }
        status.hidden = options.some(option => !option.hidden);
        results.scrollTop = 0;
      });
      status.hidden = true;
      status.textContent = t("codexProjects.noMatch");
      results.append(...options);
      projectMenu.replaceChildren(search, results);
      if (document.activeElement === projectMenu) search.focus({ preventScroll: true });
    } else {
      status.textContent = t("codexProjects.empty");
    }
  } catch (error) {
    if (!isCurrent()) return;
    status.textContent = isMissingTool(error, tool)
      ? t("codexProjects.restart")
      : error.message || t("codexProjects.failed");
  }
  const folder = contextMenuOption(t("codexProjects.chooseFolder"), "", () => {
    if (isCurrent()) void pickReference("folder");
  }, contextIcon("folder"));
  folder.className = "choose-project-folder";
  projectMenu.append(folder);
}

projectMenu.addEventListener("keydown", event => {
  if (event.isComposing) return;
  const choices = [...projectMenu.querySelectorAll("input, button:enabled:not([hidden])")];
  const current = choices.indexOf(event.target);
  if (event.key === "Enter" && event.target.matches("input")) {
    event.preventDefault();
    const matches = choices.filter(el => el.matches("button:not(.choose-project-folder)"));
    if (matches.length === 1) matches[0].click();
    else matches[0]?.focus();
  } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const next = current + (event.key === "ArrowDown" ? 1 : -1);
    choices[(next + choices.length) % choices.length]?.focus();
  }
});

function contextIcon(name) {
  const svgNamespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(svgNamespace, "svg");
  icon.setAttribute("class", "context-icon");
  icon.setAttribute("viewBox", "0 0 24 24");
  icon.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS(svgNamespace, "use");
  shape.setAttribute("href", "#context-icon-" + name);
  icon.append(shape);
  return icon;
}

function composerIcon(logo, fallback) {
  if (!logo) return contextIcon(fallback);
  const icon = document.createElement("img");
  icon.className = "context-icon";
  icon.alt = "";
  icon.referrerPolicy = "no-referrer";
  icon.addEventListener("error", () => icon.replaceWith(contextIcon(fallback)), { once: true });
  icon.src = logo;
  return icon;
}

function composerOptionToken() {
  const cursor = input.selectionStart ?? input.value.length;
  if ((input.selectionEnd ?? cursor) !== cursor) return;
  const before = input.value.slice(0, cursor);
  const drive = /(?:^|\s)([@＠]drive[:：])([^@＠\r\n]*)$/i.exec(before);
  if (drive) {
    const [, marker, query] = drive;
    return { kind: "drive", query: query.trim(), start: cursor - marker.length - query.length, end: cursor };
  }
  const match = /(?:^|\s)([/@／＠])([^/\s@／＠\\]*)$/.exec(before);
  if (!match) return;
  const [, marker, query] = match;
  const suffix = /^[^/\s@／＠\\]*/.exec(input.value.slice(cursor))[0];
  return { kind: "/／".includes(marker) ? "commands" : "plugins", query,
    start: cursor - query.length - marker.length, end: cursor + suffix.length };
}

function setComposerOptionSelection(menu, index, scroll = false) {
  const rows = composerOptionsMenu.querySelectorAll("button");
  if (!rows.length) return;
  menu.index = index;
  rows.forEach((row, position) => row.setAttribute("aria-selected", String(position === index)));
  input.setAttribute("aria-activedescendant", rows[index].id);
  if (scroll) rows[index].scrollIntoView({ block: "nearest" });
}

function chooseComposerOption(menu, option) {
  if (activeMenu !== menu || menu.draft !== composerDraft || !canSendInView()) return;
  const token = composerOptionToken();
  if (token?.kind !== menu.kind || (menu.kind === "drive" && token.query !== menu.query)) return;
  const referenceKind = { plugins: "plugin", drive: "drive" }[menu.kind];
  if (referenceKind && plusButton.disabled) return;
  const { path, logo, label, name } = option;
  const before = input.value.slice(0, token.start);
  let after = input.value.slice(token.end);
  if (!referenceKind || !before || /\s$/.test(before)) after = after.replace(/^ /, "");
  const insertion = referenceKind ? "" : `/${name} `;
  closeMenu();
  setComposerText(before + insertion + after);
  if (referenceKind && !composerDraft.attachments.some(item => item.referenceKind === referenceKind && item.path === path)) {
    addAttachments([{ referenceKind, name: label, plugin: name, path, logo }]);
  }
  input.focus?.({ preventScroll: true });
  const caret = before.length + insertion.length;
  input.setSelectionRange?.(caret, caret);
  updateSendButton();
}

function renderComposerOptions(menu, token, paging = false) {
  const { kind } = menu;
  const query = token.query.toLowerCase();
  const options = menu.options ?? [];
  const matching = kind === "drive" ? options : options.filter(option =>
    [option.name, option.label, option.source].some(value => value?.toLowerCase().includes(query)));
  const rows = matching.map(option => {
    const name = kind === "commands" ? "/" + option.name : option.label;
    const detail = [option.source, option.description].filter(Boolean).join(" · ");
    let fallback = kind === "drive" || option.name === "gdrive" ? "drive" : "plugin";
    if (kind === "commands") {
      fallback = document.getElementById("context-icon-" + option.icon) ? option.icon : option.fallback_icon || "code";
    }
    return contextMenuOption(name, detail, () => chooseComposerOption(menu, option), composerIcon(option.logo, fallback));
  });
  if (menu.nextPageToken) {
    const label = menu.request ? t("contextMenu.loading", { subject: composerOptionsLabel(kind) }) : t("contextMenu.loadMore");
    const more = contextMenuOption(label, "", () => {
      if (activeMenu === menu && !menu.request && composerOptionToken()?.query === menu.query) {
        menu.index = options.length;
        requestComposerOptions(menu, token, menu.nextPageToken);
      }
    }, contextIcon("drive"));
    more.disabled = Boolean(menu.request);
    rows.push(more);
  }
  const hasOptions = rows.length > 0;
  rows.forEach((row, index) => {
    row.id = "composer-option-" + index;
    row.tabIndex = -1;
    row.setAttribute("role", "option");
  });
  if (!hasOptions || menu.error) {
    const status = document.createElement("p");
    status.className = "hint";
    status.setAttribute("role", "status");
    const subject = composerOptionsLabel(kind);
    status.textContent = menu.error || (menu.request ? t("contextMenu.loading", { subject }) : t("contextMenu.empty", { subject }));
    rows.push(status);
  }
  // Keep "Load more" selected while pending, then select the first file in its place.
  const scrollTop = paging ? composerOptionsMenu.scrollTop : 0;
  composerOptionsMenu.replaceChildren(...rows);
  composerOptionsMenu.scrollTop = scrollTop;
  if (hasOptions) setComposerOptionSelection(menu, paging ? Math.min(menu.index, rows.length - 1) : 0, paging);
  else input.removeAttribute("aria-activedescendant");
}

function requestComposerOptions(menu, token, pageToken = "", delay = 0) {
  clearTimeout(menu.timer);
  menu.request?.abort();
  const request = menu.request = new AbortController();
  const { kind } = menu;
  menu.query = token.query;
  menu.error = "";
  if (!pageToken) {
    menu.options = undefined;
    menu.nextPageToken = "";
  }
  renderComposerOptions(menu, token, Boolean(pageToken));

  const load = async () => {
    const tool = "chat_composer_options";
    const args = { kind, conversation_id: viewedThreadId() || "" };
    if (kind === "drive") Object.assign(args, { query: token.query, page_token: pageToken });
    try {
      const { structuredContent } = await callTool(tool, args, { signal: request.signal, timeout: 40_000 });
      if (request.signal.aborted) return;
      const { options, next_page_token = "" } = structuredContent;
      menu.options = pageToken
        ? [...new Map([...menu.options, ...options].map(option => [option.path, option])).values()]
        : options;
      menu.nextPageToken = next_page_token === pageToken ? "" : next_page_token;
    } catch (error) {
      if (!request.signal.aborted) {
        const oldDriveSchema = kind === "drive" && /\b(?:literal_error|unexpected_keyword_argument)\b/.test(error.message);
        menu.error = isMissingTool(error, tool) || oldDriveSchema
          ? t("contextMenu.reload")
          : error.message || t("contextMenu.failed");
      }
    } finally {
      if (activeMenu === menu && menu.request === request) {
        menu.request = undefined;
        const current = composerOptionToken();
        if (current?.kind === kind && (kind !== "drive" || current.query === menu.query)) {
          renderComposerOptions(menu, current, Boolean(pageToken));
        }
      }
    }
  };
  if (delay) menu.timer = setTimeout(load, delay);
  else void load();
}

function showComposerOptions() {
  const current = activeMenu?.menu === composerOptionsMenu ? activeMenu : undefined;
  const token = composerOptionToken();
  if (!token || !canSendInView() || (token.kind !== "commands" && plusButton.disabled)) {
    if (current) closeMenu();
    return;
  }
  const { kind, query } = token;
  if (current?.kind === kind) {
    if (kind !== "drive") renderComposerOptions(current, token);
    else if (current.query !== query) requestComposerOptions(current, token, "", 300);
    return;
  }
  closeMenu();
  composerOptionsMenu.setAttribute("aria-label", composerOptionsLabel(kind));
  composerOptionsMenu.replaceChildren();
  openMenu(composerOptionsMenu, input);
  const menu = activeMenu;
  Object.assign(menu, { kind, draft: composerDraft });
  requestComposerOptions(menu, token);
}

function insertComposerTrigger(trigger) {
  if (plusButton.disabled || activeMenu?.menu !== plusMenu) return;
  closeMenu();
  const start = input.selectionStart ?? input.value.length;
  const end = input.selectionEnd ?? start;
  const before = input.value.slice(0, start);
  const after = input.value.slice(end);
  const prefix = before && !/\s$/.test(before) ? before + " " : before;
  const suffix = after && !/^\s/.test(after) ? " " + after : after;
  setComposerText(prefix + trigger + suffix);
  input.focus?.({ preventScroll: true });
  const caret = prefix.length + trigger.length;
  input.setSelectionRange?.(caret, caret);
  updateSendButton();
  showComposerOptions();
}

function insertSlashCommand(command) {
  closeMenu();
  const current = input.value;
  const prefix = "/" + command + " ";
  const pattern = new RegExp(`(^|\\s)/${command}(?=\\s|$)`);
  const existing = pattern.exec(current);
  if (!existing || existing.index !== 0 || !current.startsWith(prefix)) {
    setComposerText(prefix + current.replace(pattern, "$1").trimStart());
  }
  input.focus?.({ preventScroll: true });
  input.setSelectionRange?.(prefix.length, prefix.length);
  updateControls();
}

async function resizeAttachment(file, limit) {
  if (limit < 16 * 1024) return;
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1440 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const image = await new Promise(resolve => canvas.toBlob(resolve, "image/webp", 0.76));
    if (image?.size && image.size <= limit) return encodeAttachment(image);
  } finally {
    bitmap.close();
  }
}

async function encodeAttachment(image) {
  const bytes = new Uint8Array(await image.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 16384) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 16384));
  }
  return { type: "image", data: btoa(binary), mimeType: image.type };
}

async function prepareAttachments(items, imageSpace) {
  const notes = [];
  const uploads = [];
  const images = [];
  for (const item of items) {
    const { file, name } = item;
    const info = attachmentSummary(item);
    if (!file) {
      notes.push(info);
    } else if (item.preview) {
      if (!file.size) throw new Error(t("attach.emptyImage", { name }));
      const original = await encodeAttachment(file);
      const native = imageSpace > 0 && (file.size <= imageSpace ? original
        : await resizeAttachment(file, imageSpace).catch(() => undefined));
      uploads.push({ id: item.id, name, data: original.data, mimeType: original.mimeType, include_path: !native });
      if (native) {
        images.push(native);
        imageSpace -= Math.ceil(native.data.length * 3 / 4);
      }
    } else if (file.type.startsWith("text/") || /\.(?:txt|md|csv|tsv|log|json|jsonl|xml|ya?ml|ini|toml|sql|js|mjs|ts|tsx|jsx|py|java|c|h|cpp|hpp|cs|rs|go|sh|ps1|html?|css)$/i.test(name)) {
      const snippet = await file.slice(0, 6144).arrayBuffer().then(buffer => {
        const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer, { stream: file.size > buffer.byteLength });
        return decoded.includes("\0") ? "" : decoded.slice(0, 3000).trim();
      }).catch(() => "");
      notes.push(snippet ? info + "\n内容片段：\n" + snippet : info + " · 仅附文件信息");
    } else {
      notes.push(info + " · 仅附文件信息");
    }
  }
  return { notes, uploads, images, imageSpace: Math.max(imageSpace, 0) };
}

function formatQuote(items) {
  return items.map(message => messageSummary(message, 420)).join("\n").split("\n")
    .map(line => line ? "> " + line : ">").join("\n");
}

function userDeliveryText(text = "", stickerId = "", attachments = []) {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  const body = [normalized, ...attachments.map(({ name, path, include_path }) =>
    "附件：" + name + (include_path ? "\n本地图片路径：" + path : ""))].filter(Boolean).join("\n\n");
  if (!stickerId) return body;
  const description = catalog.get(stickerId)?.description || stickerId;
  const note = `[表情包: ${stickerId} - ${description}]`;
  return [body, note].filter(Boolean).join(body.startsWith("> ") ? "\n\n" : "\n");
}

function canUpdateVoteContext(conversationId) {
  return Boolean(conversationId && conversationId === hostConversation.id && !viewingOtherConversation()
    && app.getHostCapabilities()?.updateModelContext);
}

function updateVoteContext(conversationId, feedback) {
  if (!canUpdateVoteContext(conversationId)) return Promise.resolve(false);
  const votes = feedback.flatMap(({ message, reactions }) => reactions.filter(r => r.instruction)
    .map(r => messageSummary(message, 160) + " · " + r.instruction));
  const text = votes.length ? "用户对本会话回复的反馈\n" + votes.join("\n") : "";
  // The host replaces the previous context on each update, so submit snapshots in order.
  voteContextRequest = voteContextRequest.then(async () => {
    if (!canUpdateVoteContext(conversationId)) return false;
    if (appliedVoteContext?.conversationId === conversationId && appliedVoteContext.text === text) return true;
    if (!appliedVoteContext && !text) return true;
    try {
      const result = await app.updateModelContext({ content: text ? [{ type: "text", text }] : [] }, { timeout: 3500 });
      if (result?.isError) return false;
      appliedVoteContext = { conversationId, text };
      return true;
    } catch { return false; }
  });
  return voteContextRequest;
}

function reactionDeliveryText(messageId, feedback) {
  if (!feedback.length) return "";
  const lines = feedback.map(({ message, reactions }) => {
    const target = messageSummary(message, 100).replace(/\s+/g, " ").trim();
    const stickers = reactions.map(({ sticker_id: id, instruction }) => {
      const description = (catalog.get(id)?.description || id).replace(/\s+/g, " ").trim();
      return "「" + description + "」（" + id + "）" + (instruction ? " · " + instruction : "");
    });
    return "- 在「" + target + "」上贴了 " + stickers.join("、");
  });
  return ["[贴表情回应 " + messageId + "]", ...lines, "[/贴表情回应]"].join("\n");
}

function findLocalEcho(message) {
  const timestamp = Date.parse(message.ts);
  const delivery = userDeliveryText(message.text, message.sticker_id, message.attachments);
  for (let start = 0; start < localMessages.length; start++) {
    let remaining = delivery;
    for (let index = start; index < localMessages.length; index++) {
      const local = localMessages[index];
      if (timestamp < Date.parse(local.ts)) break;
      const text = userDeliveryText(local.text, local.sticker_id, local.attachments);
      if (remaining === text) return [start, index - start + 1];
      if (!remaining.startsWith(text + "\n")) break;
      remaining = remaining.slice(text.length).replace(/^\n+/, "");
    }
  }
}

function recallableEntry(row) {
  if (row?.parentNode !== messages || clearing) return;
  const entry = outboxQueue.get(row.dataset.id);
  if (entry && entryInView(entry)) return entry;
}

function refreshMessageStatus(row) {
  const queued = outboxQueue.has(row.dataset.id);
  if (queued) row.dataset.queued = "true";
  else delete row.dataset.queued;
  const statusText = row.querySelector(".message-status-text");
  const status = rowMessages.get(row)?.delivery;
  const label = queued ? t("delivery.queuedUnread") : ({
    queued: t("delivery.queued"), host_queued: t("delivery.hostQueued"), sending: t("delivery.sending"), sent: t("delivery.sent"),
    failed: t("delivery.failed"), too_long: t("delivery.tooLong"), unconfirmed: t("delivery.unconfirmed"),
  }[status] || t("delivery.read"));
  if (statusText && statusText.textContent !== label) statusText.textContent = label;
  const button = row.querySelector(".expedite-chip");
  if (button) {
    button.hidden = !queued;
    button.disabled = !recallableEntry(row);
    const group = row.querySelector(".queued-status");
    let recall = group?.querySelector(".recall-action");
    const enabled = queued ? !button.disabled : status === "queued" ? messageControlState?.queueRecall
      : canSendInView() && messageControlState?.nativeRecall && !row.dataset.id.startsWith("local-") && (!status || status === "sent" || status === "host_queued");
    const queueOnly = queued || status === "queued" || status === "host_queued";
    const label = queueOnly ? t("delivery.recallQueued") : t("delivery.recallTurn");
    if (group && enabled && recall?.title !== label) {
      recall?.remove();
      recall = makeRecallButton(label, () => {
        if (outboxQueue.has(row.dataset.id)) recallMessages([row]);
        else void recallHostMessage(row, queueOnly);
      });
      group.insertBefore(recall, statusText);
    }
    if (recall) {
      recall.hidden = recall.disabled = !enabled;
    }
  }
}

async function restoreHostDraft(draft, restored) {
  let imageReference = false;
  draft.text = [...restored.map(m => m.text), draft.text].filter(Boolean).join("\n");
  draft.revision = ++lastDraftEdit;
  for (const m of restored) {
    if (m.sticker_id) draft.attachments.push(...attachmentsForEditing({ stickerId: m.sticker_id, attachments: [] }));
    for (const image of m.attachments ?? []) {
      try {
        const uri = await loadImageUri("chat_get_attachment", { attachment_id: image.id }, image.mimeType);
        const bytes = Uint8Array.from(atob(uri.slice(uri.indexOf(",") + 1)), c => c.charCodeAt(0));
        const file = new File([bytes], image.name, { type: image.mimeType });
        draft.attachments.push({ id: image.id.replace(/\.[^.]+$/, ""), file, name: image.name, preview: URL.createObjectURL(file) });
      } catch {
        draft.attachments.push({ referenceKind: "file", path: image.path, name: image.name });
        imageReference = true;
      }
    }
  }
  return imageReference;
}

async function recallHostMessage(row, queueOnly) {
  const conversation = viewedThreadId();
  if (!conversation || row.parentNode !== messages || recallingThreads.has(conversation) || clearing) return;
  const localQueue = queueOnly && rowMessages.get(row)?.delivery === "queued";
  if (!localQueue && (!viewedTrajectoryId || !targetSenderOnline || !canSendInView() || (sending && entryInView(sending)))) return;
  const draft = composerDraft;
  recallingThreads.add(conversation);
  if (errorLine.dataset.source === "recall") setError();
  updateControls();
  try {
    const { structuredContent: result } = await callTool("chat_recall_message", {
      conversation_id: conversation, message_id: row.dataset.id, ...(!localQueue && { trajectory_id: viewedTrajectoryId }),
      ...(queueOnly && !localQueue && { queue_only: true }),
    }, { timeout: 35000 });
    if (result?.conversation_id !== conversation || !result.removed_ids?.includes(row.dataset.id)
        || !result.draft_messages?.length) throw new Error(t("delivery.recallUnconfirmed"));
    const imageReference = await restoreHostDraft(draft, result.draft_messages);
    if (viewedThreadId() === conversation) {
      cancelSyncRequest();
      for (const id of result.removed_ids) {
        const removed = renderedRows.get(id);
        if (removed) removeMessageRow(removed);
      }
      if (replyWait?.conversation.id === conversation && result.removed_ids.includes(replyWait.messageId)) endReplyWait(replyWait);
      renderComposerDraft();
      if (imageReference) setError(t("attach.originalMissing"), "attachment");
      await loadState();
    }
  } catch (error) {
    if (viewedThreadId() === conversation) setError(isMissingTool(error, "chat_recall_message")
      ? t("delivery.recallReload") : error.message || t("delivery.recallFailed"), "recall");
  } finally {
    recallingThreads.delete(conversation);
    updateControls();
    if (viewedThreadId() === conversation && draft === composerDraft && !input.disabled) input.focus?.({ preventScroll: true });
    flushOutbox();
  }
}

function removeOutboxEntry(entry, transfer = false) {
  outboxQueue.delete(entry.id);
  const row = renderedRows.get(entry.id);
  if (row) removeMessageRow(row, transfer);
  if (!transfer) {
    for (const item of entry.attachments) releaseAttachment(item);
  }
}

function discardOutbox(owner) {
  for (const entry of outboxQueue.values()) {
    if (!entry.targetId && entry.conversation === owner) removeOutboxEntry(entry);
  }
}

function recallMessages(rows) {
  const entries = rows.map(recallableEntry);
  if (!entries.length || !entries.every(Boolean)) return false;
  closeMenu();
  for (const entry of entries) removeOutboxEntry(entry, true);
  const recalledText = entries.map(entry => entry.text).filter(Boolean).join("\n");
  const quotes = [...entries.flatMap(entry => entry.quote), ...composerDraft.quote];
  composerDraft.quote = Array.from(new Map(quotes.map(message => [message.id, message])).values());
  composerDraft.attachments.push(...entries.flatMap(attachmentsForEditing));
  setComposerText([recalledText, input.value].filter(Boolean).join("\n"));
  renderComposerDraft();
  if (composerDraft.attachments.filter(item => !item.stickerId).length > MAX_ATTACHMENTS) {
    setError(t("attach.overflowRestored", { max: MAX_ATTACHMENTS }), "attachment");
  }
  updateControls();
  if (!input.disabled) {
    input.focus?.({ preventScroll: true });
    if (recalledText) input.setSelectionRange?.(recalledText.length, recalledText.length);
  }
  return true;
}

function renderQueuedMessage(entry, animated = false) {
  const quote = entry.quote.length ? formatQuote(entry.quote) : "";
  const notes = entry.attachments.filter(item => !item.preview).map(attachmentSummary);
  renderMessage({
    id: entry.id,
    sender: "user",
    ts: entry.ts,
    text: [quote, entry.text, ...notes].filter(Boolean).join("\n\n"),
    attachments: entry.attachments.filter(item => item.preview),
    sticker_id: entry.stickerId,
  }, animated);
}

function startsWithSlashCommand(text) {
  return /^[/／][^/\s@／＠\\]+(?=\s|$)/u.test(text);
}

function flushOutbox() {
  if (sending || !outboxQueue.size || clearing) return;
  const entries = [...outboxQueue.values()];
  const available = entry => {
    const id = entry.targetId || entry.conversation.id;
    return id !== deletingConversation && !recallingThreads.has(id)
      && !(inactiveConversation() && entryInView(entry))
      && !threads.some(item => item.archived && item.id === id)
      && (entry.targetId || (entry.conversation === hostConversation && hostAcceptsMessages()));
  };
  const ready = entry => available(entry) && (entry.targetId || (!replyWait && (!pending.length || viewingOtherConversation())));
  const first = entries.find(entry => entry.expedited && available(entry)) || entries.find(ready);
  if (!first) return;
  if (first.expedited || first.targetId || startsWithSlashCommand(first.text)) return void deliverMessages([first]);

  const batch = [];
  let attachments = 0;
  let imageBytes = 0;
  for (const entry of entries) {
    if (entry.targetId || entry.conversation !== first.conversation) continue;
    if (startsWithSlashCommand(entry.text)) break;
    // Keep the same attachment limits as a single send.
    const bytes = entry.attachments.reduce((size, item) => size + (item.preview ? item.file.size : 0), 0);
    if (batch.length && (attachments + entry.attachments.length > MAX_ATTACHMENTS
      || imageBytes + bytes > MAX_ATTACHMENT_IMAGE_BYTES)) break;
    batch.push(entry);
    attachments += entry.attachments.length;
    imageBytes += bytes;
  }
  void deliverMessages(batch);
}

function newClientId() {
  return globalThis.crypto?.randomUUID?.()
    ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function sendMessage(text, stickerId = "", feedback) {
  if (!canSendInView() || (!text && !stickerId && !composerDraft.attachments.length)) return;
  const messageId = newClientId();
  const attachments = stickerId || feedback ? [] : composerDraft.attachments.splice(0);
  const targetId = viewingOtherConversation() ? selectedThreadId : "";
  const entry = { messageId, conversation: hostConversation, targetId, draft: composerDraft,
    text, stickerId, quote: feedback ? [feedback.target] : composerDraft.quote, attachments,
    feedback, expedited: Boolean(feedback) };
  if (!feedback) {
    composerPulse?.(stickerId ? 0.14 : 0.88, composerCard.clientHeight * 0.27, 1.15);
    if (!stickerId) setComposerText("");
    setQuote();
    renderAttachments();
  }
  const sameDestinationQueued = [...outboxQueue.values()].some(item => entryInView(item));
  if (sending || (!targetId && (replyWait || pending.length)) || sameDestinationQueued) {
    entry.id = "local-queued-" + messageId;
    entry.ts = new Date().toISOString();
    outboxQueue.set(entry.id, entry);
    if (stickerId) setDrawerOpen(false);
    renderQueuedMessage(entry, true);
    updateControls();
  } else {
    entry.draftRevision = composerDraft.revision;
    void deliverMessages([entry]);
  }
  scrollToLatest();
}

async function deliverMessages(entries) {
  const first = entries[0];
  const { conversation, targetId } = first;
  const slashCommand = startsWithSlashCommand(first.text);
  const dispatch = Boolean(targetId || slashCommand);
  const canDeliver = () => !clearing && !(inactiveConversation() && entryInView(first)) && (targetId ? connected && app.getHostCapabilities()?.serverTools
    : conversation === hostConversation && hostAcceptsMessages());
  if (sending || !canDeliver() || entries.some(entry => entry.id && outboxQueue.get(entry.id) !== entry)) return;
  const direct = !first.id;
  const items = entries.flatMap(entry => entry.attachments);
  sending = first;
  const queuedMessages = entries.map(({ id }) => id && rowMessages.get(renderedRows.get(id)));
  // Once delivery starts, the batch owns the files and rows can no longer be recalled.
  if (!direct) {
    for (const entry of entries) removeOutboxEntry(entry, true);
  }
  setError();
  updateControls();
  let saved = false;
  let delivered = false;
  const temporaryMessages = [];
  let wait;
  try {
    if (slashCommand && !targetSenderOnline) throw new Error(t("send.needSenderForSlash"));
    if (items.reduce((bytes, item) => bytes + (item.preview ? item.file.size : 0), 0) > MAX_ATTACHMENT_IMAGE_BYTES) {
      throw new Error(t("send.maxImageSize"));
    }
    const images = [];
    const records = [];
    let imageSpace = !dispatch && app.getHostCapabilities()?.message?.image ? MAX_IMAGE_PAYLOAD : 0;
    for (const entry of entries) {
      const quote = entry.quote.length ? formatQuote(entry.quote) : "";
      const prepared = entry.attachments.length ? await prepareAttachments(entry.attachments, imageSpace)
        : { notes: [], uploads: [], images: [], imageSpace };
      imageSpace = prepared.imageSpace;
      const text = [quote, entry.text, ...prepared.notes].filter(Boolean).join("\n\n").replace(/\r\n?/g, "\n");
      records.push({ text, sticker_id: entry.stickerId, message_id: entry.messageId,
        ...(prepared.uploads.length && { images: prepared.uploads }),
        ...(entry.feedback?.messageId && { feedback: {
          message_id: entry.feedback.messageId, sticker_id: entry.feedback.stickerId,
        } }) });
      images.push(...prepared.images);
    }
    const recordIn = targetId || conversation.id;
    if (slashCommand && !recordIn) throw new Error(t("send.slashNeedsConv"));
    if (!targetId && entryInView(first) && canDeliver() && recordIn && localMessages.some(message => message.reactions?.length)) {
      // The reply can release the outbox before its history snapshot has been applied.
      cancelSyncRequest();
      await loadState();
    }
    if (canDeliver() && recordIn && pendingReactions.size) {
      await Promise.allSettled(Array.from(pendingReactions.values())
        .filter(change => change.threadId === recordIn).map(change => change.request));
    }
    if (!canDeliver()) {
      setError(t("send.convSwitched"));
      return;
    }
    let messagesToRender;
    let trajectoryId = entryInView(first) ? viewedTrajectoryId : undefined;
    let feedback = [];
    if (recordIn || records.some(record => record.images?.length)) {
      const { structuredContent: state } = await callTool("chat_record_user_msg", {
        conversation_id: recordIn,
        ...(dispatch && { dispatch: true }),
        ...(records.length === 1 ? records[0] : { messages: records }),
      });
      const { pending_reactions = [], host_trajectory_id, ...recorded } = state;
      if (recorded.conversation_id !== recordIn) throw new Error(t("send.convMismatch"));
      trajectoryId = host_trajectory_id || trajectoryId;
      messagesToRender = recorded.messages ?? [recorded];
      if (messagesToRender.length !== records.length) throw new Error(t("send.countMismatch"));
      feedback = pending_reactions;
      saved = Boolean(recordIn);
      if (!canDeliver()) {
        setError(t("send.savedOtherTurn"));
        return;
      }
    }
    if (!recordIn) {
      for (const { text, sticker_id, attachments } of (messagesToRender ?? records)) {
        const message = {
          id: "local-" + ++localMessageSequence,
          sender: "user", text, sticker_id, ts: new Date().toISOString(), attachments,
        };
        localMessages.push(message);
        temporaryMessages.push(message);
      }
      messagesToRender = temporaryMessages;
    }
    for (const [index, message] of messagesToRender.entries()) {
      if (!entryInView(first)) break;
      renderMessage(message, true);
      const queuedMessage = queuedMessages[index];
      if (queuedMessage && composerDraft.quote.includes(queuedMessage)) {
        setQuote(...composerDraft.quote.map(item => item === queuedMessage ? message : item));
      }
    }
    if (direct && first.stickerId && entryInView(first)) setDrawerOpen(false);
    if (targetId) {
      delivered = true;
      scheduleSync();
      return;
    }

    const lastId = messagesToRender.at(-1).id;
    if (dispatch) {
      wait = waitForReply(conversation, lastId, trajectoryId);
      delivered = true;
      scheduleSync();
      return;
    }
    const outgoing = messagesToRender.map(record => userDeliveryText(record.text, record.sticker_id, record.attachments));
    const nativeVotes = await updateVoteContext(recordIn, feedback);
    if (!canDeliver()) throw new Error(t("send.hostSwitched"));
    const remaining = nativeVotes ? feedback.map(entry => ({ ...entry, reactions: entry.reactions.filter(r => !r.instruction) }))
      .filter(entry => entry.reactions.length) : feedback;
    const appended = reactionDeliveryText(lastId, remaining);
    if (appended) outgoing.push(appended);
    wait = waitForReply(conversation, lastId, trajectoryId);
    if (entryInView(first)) scrollToLatest();
    const result = await app.sendMessage({
      role: "user",
      content: [{ type: "text", text: outgoing.join("\n\n") }, ...images],
    });
    if (result.isError) throw new Error(t("send.hostRejected"));
    delivered = true;
    if (feedback.length) {
      const reactionIds = feedback.flatMap(({ reactions }) => reactions.map(({ id }) => id));
      const acknowledge = () => callTool("chat_ack_reactions", {
        conversation_id: recordIn, reaction_ids: reactionIds,
      }, { timeout: 3500 });
      await acknowledge().catch(acknowledge).catch(() => {
        if (recordIn === hostConversation.id) setError(t("send.reactionFailed"), "reaction");
      });
    }
    scheduleSync();
  } catch (error) {
    endReplyWait(wait);
    for (const local of temporaryMessages) {
      const index = localMessages.indexOf(local);
      if (index >= 0) {
        localMessages.splice(index, 1);
        const row = renderedRows.get(local.id);
        if (row) removeMessageRow(row);
      }
    }
    if (entryInView(first)) setError(dispatch || items.some(item => item.preview) && !saved
      ? error.message || t("send.imageFailed")
      : saved ? t("send.savedHostFailed") : t("send.failed"));
  } finally {
    if (delivered) {
      for (const item of items) releaseAttachment(item);
    } else if (!first.feedback && !(entryInView(first) && conversationStatus === "deleted")) {
      const draft = targetId ? first.draft : conversation.draft;
      if (targetId) {
        draft.text = [...entries.map(entry => entry.text), draft.text].filter(Boolean).join("\n");
      } else if (!draft.text && (!direct || first.draftRevision === draft.revision)) {
        draft.text = entries.map(entry => entry.text).filter(Boolean).join("\n");
      }
      if (!draft.quote.length) draft.quote = [...new Set(entries.flatMap(entry => entry.quote))];
      draft.attachments.push(...entries.flatMap(attachmentsForEditing));
      if (draft === composerDraft) renderComposerDraft();
    }
    sending = false;
    updateControls();
  }
}

async function clearHistory() {
  if (clearing) return;
  const conversation = clearTarget;
  if (clearButton.disabled || conversation !== hostConversation) {
    await closeDialog(clearDialog);
    return;
  }
  const conversationId = conversation.id;
  clearing = true;
  cancelSyncRequest();
  stopSpeech();
  setError();
  updateControls();
  try {
    await closeDialog(clearDialog);
    if (conversation !== hostConversation || viewingOtherConversation()) return;
    const { structuredContent } = await callTool("chat_clear_history", {
      conversation_id: conversationId,
    });
    if (conversation !== hostConversation || viewedThreadId() !== conversationId) return;
    discardOutbox(conversation);
    diffView.reset();
    diffCursor = stateRevision = undefined;
    historyBefore = "";
    setTurnBoundary({});
    firstTurnOrdinal = turnPage = 0;
    exitSelection();
    endReplyWait(replyWait);
    clearedAt = structuredContent.cleared_at;
    localMessages.length = 0;
    matchedLocalEchoes.clear();
    loaded = true;
    flushPending();
    for (const row of Array.from(messages.children)) {
      if (!rowMessages.get(row)?.task_event && row.dataset.ts <= clearedAt) removeMessageRow(row);
    }
    renderThreadSatellites();
  } catch {
    setError(t("clear.failed"));
  } finally {
    clearing = false;
    updateControls();
    scheduleSync();
  }
}

composerCard.addEventListener("pointerdown", (event) => {
  if (!composerPulse || !event.isPrimary || event.button !== 0 || document.hidden || composerCard.hidden || input.disabled
    || event.target.closest(":disabled")) return;
  if (event.target === input) inputPointerTime = event.timeStamp;
  pulseAtComposerPoint(event.clientX, event.clientY, 0.72);
});
composerCard.addEventListener("dragover", event => {
  if (!Array.from(event.dataTransfer?.types ?? []).includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = attachmentPicker.disabled ? "none" : "copy";
  if (!attachmentPicker.disabled) composerCard.dataset.fileDrag = "true";
});
composerCard.addEventListener("dragleave", event => {
  if (!composerCard.contains(event.relatedTarget)) delete composerCard.dataset.fileDrag;
});
composerCard.addEventListener("drop", event => {
  delete composerCard.dataset.fileDrag;
  const files = Array.from(event.dataTransfer?.files ?? []);
  if (!files.length && !Array.from(event.dataTransfer?.types ?? []).includes("Files")) return;
  event.preventDefault();
  if (!attachmentPicker.disabled) addAttachments(files);
});
input.addEventListener("focus", (event) => {
  // Pointer focus already has the click's pulse. Keyboard focus uses the caret.
  if (event.timeStamp - inputPointerTime > 100) pulseAtCaret(0.72);
});
input.addEventListener("compositionstart", () => {
  inputComposing = true;
  renderStickerSuggestions();
});
input.addEventListener("input", event => {
  setComposerText(input.value);
  updateSendButton();
  pulseAtCaret(0.62);
  inputComposing = event.isComposing === true;
  if (!inputComposing) showComposerOptions();
  renderStickerSuggestions();
});
input.addEventListener("compositionend", () => {
  inputComposing = false;
  showComposerOptions();
  renderStickerSuggestions();
});
input.addEventListener("selectionchange", () => {
  if (activeMenu?.menu === composerOptionsMenu) showComposerOptions();
});
input.addEventListener("paste", event => {
  if (!canSendInView()) return;
  const clipboard = event.clipboardData;
  const files = Array.from(clipboard?.files ?? []).filter(file => file.type.startsWith("image/"));
  if (!files.length) {
    for (const item of clipboard?.items ?? []) {
      if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
      const file = item.getAsFile();
      if (file) files.push(file);
    }
  }
  if (!files.length) return;
  if (!clipboard.getData("text/plain")) event.preventDefault();
  addAttachments(files);
});
input.addEventListener("keydown", (event) => {
  if (event.isComposing || event.keyCode === 229) return;
  const menu = activeMenu;
  if (menu?.menu === composerOptionsMenu) {
    if (event.key === "Escape") {
      event.preventDefault();
      closeMenu(true);
      return;
    }
    const options = composerOptionsMenu.querySelectorAll("button");
    if (options.length && !event.shiftKey) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const offset = event.key === "ArrowDown" ? 1 : -1;
        setComposerOptionSelection(menu, (menu.index + offset + options.length) % options.length, true);
        return;
      }
      if (event.key === "Tab" || event.key === "Enter") {
        event.preventDefault();
        options[menu.index].click();
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && (menu.kind === "drive" || menu.request)) {
      event.preventDefault();
      return;
    }
  }
  if (event.key !== "Enter" || event.shiftKey) return;
  if (sendButton.disabled) return;
  event.preventDefault();
  submitComposer();
});
function submitComposer() {
  if (sendButton.disabled) return;
  if (activeMenu?.menu === composerOptionsMenu) closeMenu();
  const text = input.value.trim();
  const stickers = composerDraft.attachments.filter(item => item.stickerId);
  if (stickers.length) composerDraft.attachments = composerDraft.attachments.filter(item => !item.stickerId);
  if (text || composerDraft.attachments.length) sendMessage(text);
  for (const item of stickers) sendMessage("", item.stickerId);
}
sendButton.addEventListener("click", submitComposer);
stickersButton.addEventListener("click", event => {
  closeMenu();
  setDrawerOpen(stickerSheet.hidden);
  if (!event.detail && !stickerSheet.hidden) sheetSearch.focus({ preventScroll: true });
});
sheetClose.addEventListener("click", () => setDrawerOpen(false));
sheetSearch.addEventListener("input", event => {
  if (!event.isComposing) renderStickerGrid();
});
sheetSearch.addEventListener("compositionend", renderStickerGrid);
sheetImportToggle.addEventListener("click", () => setSheetMode(sheetImport.hidden ? "import" : "browse"));
sheetManageToggle.addEventListener("click", () => setSheetMode(sheetManageBar.hidden ? "manage" : "browse"));
sheetToastClose.addEventListener("click", () => { sheetToast.hidden = true; });
sheetDeleteCollection.addEventListener("click", () => requestStickerDelete(sheetDeleteCollection));
sheetDeleteCancel.addEventListener("click", () => resetStickerDelete(true));
sheetDeleteConfirm.addEventListener("click", () => void confirmStickerDelete());
sheetEditSave.addEventListener("click", () => void saveStickerEditor());
sheetEditCancel.addEventListener("click", closeStickerEditor);
sheetEditDelete.addEventListener("click", () => requestStickerDelete(sheetEditDelete, editingStickerId));
document.getElementById("sheet-import-images").addEventListener("click", () => void importStickers("sticker_images"));
document.getElementById("sheet-import-folder").addEventListener("click", () => void importStickers("sticker_folder"));
drawer.addEventListener("scroll", () => {
  if (drawerRenderedCount < drawerItems.length
    && drawer.scrollTop + drawer.clientHeight >= drawer.scrollHeight - 80) {
    appendDrawerBatch();
  }
});
drawer.addEventListener("pointerleave", () => updateSheetCaption(null));
sheetTabs.addEventListener("wheel", event => {
  if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      || sheetTabs.scrollWidth <= sheetTabs.clientWidth) return;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? sheetTabs.clientWidth : 1;
  sheetTabs.scrollLeft += event.deltaY * unit;
  event.preventDefault();
}, { passive: false });
sheetTabs.addEventListener("keydown", event => {
  const tabs = [...sheetTabs.children];
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  const tab = tabs[(next + tabs.length) % tabs.length];
  tab.click();
  tab.focus({ preventScroll: true });
});
drawer.addEventListener("click", event => {
  const id = event.target.closest("button")?.dataset.stickerId;
  if (!id) return;
  if (!sheetManageBar.hidden) {
    openStickerEditor(id);
    return;
  }
  if (!catalog.get(id)?.feedback) return sendMessage("", id);
  const quote = composerDraft.quote;
  const row = quote.length ? quote.length === 1 && renderedRows.get(quote[0].id)
    : [...messages.children].reverse().find(item => ["assistant", "codex"].includes(rowMessages.get(item)?.sender));
  if (!row || !canReact(row)) return setError(t("msg.reactionPickTarget"), "reaction");
  setDrawerOpen(false);
  void changeReaction(row, id);
});
clearButton.addEventListener("click", () => {
  if (clearButton.disabled) return;
  closeMenu(true);
  clearTarget = hostConversation;
  showDialogAt(clearDialog, moreButton);
});
voiceButton.addEventListener("click", () => void toggleVoice());
for (const event of ["click", "keydown"]) {
  document.addEventListener(event, () => {
    if (voiceContext?.state === "suspended") void resumeVoice();
  });
}
avatarButton.addEventListener("click", openProfileEditor);
editProfileButton.addEventListener("click", openProfileEditor);
settingsButton.addEventListener("click", () => openSettings(moreButton));
senderSettingsShortcut.addEventListener("click", () => openSettings(senderSettingsShortcut));
senderToggle.addEventListener("change", () => {
  if (settingsDialog.open && !senderToggle.disabled) void changeSenderSettings(senderToggle.checked);
});
for (const tab of settingsTabs) {
  tab.addEventListener("click", () => selectSettingsTab(tab));
  tab.addEventListener("keydown", event => {
    const index = settingsTabs.indexOf(tab);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: settingsTabs.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const destination = settingsTabs[(next + settingsTabs.length) % settingsTabs.length];
    selectSettingsTab(destination);
    destination.focus();
  });
}
workflowSettings.addEventListener("submit", event => {
  event.preventDefault();
  if (!workflowSave.disabled) void editWorkflow(true);
});
workflowSettings.addEventListener("input", updateWorkflowControls);
workflowContextLimit.addEventListener("invalid", () => expandInstruction(false));
workflowSettings.addEventListener("reset", () => queueMicrotask(updateWorkflowControls));
workflowRestore.addEventListener("click", () => {
  workflowInstruction.value = workflowDefault;
  updateWorkflowControls();
  workflowInstruction.focus();
});
workflowExpand.addEventListener("click", () => {
  const expanded = workflowExpand.getAttribute("aria-expanded") !== "true";
  expandInstruction(expanded);
  if (expanded) workflowInstruction.focus({ preventScroll: true });
});
document.getElementById("runtime-refresh").addEventListener("click", () => void editRuntime(false, true));
runtimeCodexExe.addEventListener("input", () => {
  document.getElementById("runtime-codex-detected").textContent = "";
  displayCodexProbe({});
  updateRuntimeDraft();
});
runtimeCodexExe.addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.isComposing) {
    event.preventDefault();
    void editRuntime(false, true);
  }
});
runtimeSave.addEventListener("click", () => void editRuntime(true));
for (const button of runtimeSettings.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const command = document.getElementById(button.dataset.copy).textContent;
    await copyPanelValue(button, command);
  });
}
languageChoices?.addEventListener("click", event => {
  const next = event.target.closest("button")?.dataset.language;
  if (!next || next === getLanguagePref()) return;
  setLanguagePref(next);
  applyUiLocale();
  if (app.getHostCapabilities()?.serverTools) {
    void callTool("chat_profile", { language: next }, { timeout: 6000 })
      .then(({ structuredContent }) => applyProfile(structuredContent))
      .catch(() => {});
  }
});
document.getElementById("close-settings").addEventListener("click", () => void closeDialog(settingsDialog));
profileSpeechRate.addEventListener("input", showProfileSpeechRate);
chooseProfileAvatar.addEventListener("click", () => profileFile.click());
profileFile.addEventListener("change", () => void previewProfileFile(profileFile));
document.getElementById("choose-profile-background").addEventListener("click", () => profileBackgroundFile.click());
profileBackgroundFile.addEventListener("change", () => void previewProfileFile(profileBackgroundFile, true));
resetProfileBackground.addEventListener("click", () => {
  draftBackground = "";
  setProfileBackground("");
  setProfileError();
});
resetProfileAvatar.addEventListener("click", () => {
  draftAvatar = "";
  setProfileAvatar("");
  setProfileError();
});
document.getElementById("reset-profile-persona").addEventListener("click", () => {
  profilePersona.value = defaultPersona;
  setProfileError();
});
document.getElementById("cancel-profile").addEventListener("click", () => void closeDialog(profileDialog));
document.getElementById("save-profile").addEventListener("click", () => void saveProfile());
document.getElementById("cancel-clear").addEventListener("click", () => void closeDialog(clearDialog));
document.getElementById("confirm-clear").addEventListener("click", () => void clearHistory());
conversationsButton.addEventListener("click", () => {
  closeMenu();
  setConversationPanelOpen(conversationPanel.hidden);
  if (!conversationPanel.hidden) scheduleSync();
});
function syncSearchIslandState(input) {
  const island = input?.closest?.("[data-search-island]");
  if (!island) return;
  const hasValue = Boolean(input.value);
  if (hasValue) island.dataset.hasValue = "true";
  else delete island.dataset.hasValue;
  const clearBtn = island.querySelector?.(".search-island-clear");
  if (clearBtn) clearBtn.hidden = !hasValue;
}

function bindSearchIsland(input, onClear) {
  syncSearchIslandState(input);
  const island = input?.closest?.("[data-search-island]");
  const clearBtn = island?.querySelector?.(".search-island-clear");
  island?.addEventListener?.("click", event => {
    if (clearBtn && event.target?.closest?.(".search-island-clear") === clearBtn) return;
    input.focus?.();
  });
  clearBtn?.addEventListener?.("click", event => {
    event.stopPropagation();
    input.value = "";
    syncSearchIslandState(input);
    onClear();
    input.focus?.();
  });
  input.addEventListener("input", () => syncSearchIslandState(input));
  input.addEventListener("keydown", event => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    if (input.value) {
      input.value = "";
      syncSearchIslandState(input);
      onClear();
    } else {
      input.blur?.();
    }
  });
}

bindSearchIsland(conversationSearch, () => updateConversationSearch(0));
bindSearchIsland(favoritesSearch, renderFavorites);

conversationSearch.addEventListener("input", event => {
  if (!event.isComposing) updateConversationSearch();
});
conversationSearch.addEventListener("compositionend", () => updateConversationSearch());
conversationSearch.addEventListener("keydown", event => {
  if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  updateConversationSearch(0);
});
favoritesButton.addEventListener("click", () => {
  if (favoritesButton.disabled) return;
  if (favoritesPanel.hidden) openFavoritesPanel();
  else closeFavoritesPanel();
});
document.getElementById("favorites-close").addEventListener("click", () => closeFavoritesPanel(true, { returnToList: true }));
favoritesSearch.addEventListener("input", renderFavorites);
favoritesFilters.addEventListener("click", event => {
  const filter = event.target.closest("button")?.dataset.favoriteFilter;
  if (!filter || filter === favoriteFilter) return;
  const prevIdx = FAVORITE_FILTER_ORDER.indexOf(favoriteFilter);
  const nextIdx = FAVORITE_FILTER_ORDER.indexOf(filter);
  favoriteFilter = filter;
  for (const button of favoritesFilters.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.favoriteFilter === filter));
  }
  syncFavoritesTabIndicator(filter);
  renderFavorites(false, { animate: true, dir: nextIdx >= prevIdx ? 1 : -1 });
});
favoritesExportAll.addEventListener("click", () => {
  if (favorites.length) void exportMarkdown(favorites, t("favorites.title"), favoritesPanel, setFavoriteStatus);
});
moreButton.addEventListener("click", event => {
  event.preventDefault();
  const wasOpen = activeMenu?.menu === moreMenu;
  closeMenu(wasOpen);
  if (!wasOpen) {
    openMenu(moreMenu, moreButton);
    if (!event.detail) moreMenu.querySelector("button:enabled")?.focus({ preventScroll: true });
  }
});
plusButton.addEventListener("click", event => {
  event.preventDefault();
  if (plusButton.disabled) return;
  const wasOpen = activeMenu?.trigger === plusButton;
  closeMenu(wasOpen);
  if (wasOpen) return;
  setDrawerOpen(false);
  openMenu(plusMenu, plusButton);
  if (!event.detail) plusMenu.querySelector("button:enabled")?.focus({ preventScroll: true });
});
document.getElementById("attach-file").addEventListener("click", () => {
  if (attachmentPicker.disabled) return;
  closeMenu(true);
  filePickerDraft = composerDraft;
  attachmentPicker.click();
});
referenceFileButton.addEventListener("click", () => void pickReference("file"));
referenceFolderButton.addEventListener("click", () => void pickReference("folder"));
referenceProjectButton.addEventListener("click", () => void pickProject());
document.getElementById("mention-context").addEventListener("click", () => insertComposerTrigger("@"));
document.getElementById("slash-operations").addEventListener("click", () => insertComposerTrigger("/"));
document.getElementById("browser-context").addEventListener("click", () => {
  if (!plusButton.disabled && activeMenu?.menu === plusMenu) insertSlashCommand("browser");
});
document.getElementById("drive-context").addEventListener("click", () => insertComposerTrigger("@drive:"));
composerOptionsMenu.addEventListener("mousedown", event => {
  if (event.target.closest("button")) event.preventDefault();
});
attachmentPicker.addEventListener("change", () => {
  const files = Array.from(attachmentPicker.files ?? []);
  attachmentPicker.value = "";
  if (filePickerDraft === composerDraft) addAttachments(files);
  filePickerDraft = undefined;
});
replyButton.addEventListener("click", () => selectQuote(activeMenu?.row));
copyButton.addEventListener("click", event => void copyMessage(activeMenu?.row, copyButton, activeMenu, event?.detail === 0));
favoriteButton.addEventListener("click", event => {
  const menu = activeMenu;
  if (favoriteButton.disabled || menu?.row?.parentNode !== messages || messageMenu.dataset.mode !== "context") return;
  const restore = event?.detail === 0;
  const item = favoriteItem(menu.row);
  const remove = favoriteButton.dataset.favorited === "true";
  void useFavorites(async change => {
    const favorite = findFavorite(item);
    // The first click can discover a pre-existing favorite. Show its remove action
    // without treating the click on "收藏" as permission to remove it.
    if (!remove && favorite) return;
    if (remove && favorite) await change({ action: "remove", ids: [favorite.id] });
    if (!remove) await change({ action: "add", items: [item] });
    if (activeMenu === menu) closeMenu(restore);
    setMessageStatus(remove ? t("sel.favRemoved") : t("sel.favAddedOne"));
  });
});
selectionAll.addEventListener("click", () => {
  const rows = Array.from(messages.children);
  const allSelected = rows.every(row => row.dataset.selected === "true");
  for (const row of rows) {
    if (allSelected) delete row.dataset.selected;
    else row.dataset.selected = "true";
  }
  refreshSelection();
});
selectionCopy.addEventListener("click", async () => {
  const rows = selectedRows();
  if (!rows.length) return;
  const content = archiveMessages(rows.map(favoriteItem));
  if (await writeClipboard(content, selectionBar)) {
    if (rows.every(row => row.parentNode === messages && row.dataset.selected)
      && selectedRows().length === rows.length) exitSelection();
    setMessageStatus(t("sel.copied", { count: rows.length }));
  } else {
    setError(t("favorites.copyFailed"));
  }
});
selectionExport.addEventListener("click", () => {
  const rows = selectedRows();
  if (rows.length) void exportMarkdown(rows.map(favoriteItem), t("export.chatPrefix"), selectionBar, setMessageStatus);
});
selectionFavorite.addEventListener("click", () => {
  const rows = selectedRows();
  if (!rows.length) return;
  const items = rows.map(favoriteItem);
  void useFavorites(async change => {
    const state = await change({ action: "add", items });
    const savedCount = items.filter(findFavorite).length;
    if (savedCount === items.length && rows.every(row => row.parentNode === messages && row.dataset.selected)
      && selectedRows().length === rows.length) exitSelection();
    setMessageStatus(savedCount === items.length
      ? t("sel.favAdded", { count: savedCount, added: state.added_count })
      : t("sel.favSaved", { count: savedCount }));
  });
});
selectionRecall.addEventListener("click", () => {
  if (recallMessages(selectedRows())) exitSelection();
});
document.getElementById("selection-cancel").addEventListener("click", exitSelection);
for (const [button, collection] of [[reactionFeedbackButton, FEEDBACK_COLLECTION], [reactionMoreButton, ALL_STICKERS]]) {
  button.addEventListener("click", event => {
    if (activeMenu?.menu !== messageMenu || button.hidden) return;
    const next = button.getAttribute("aria-expanded") === "true" ? "" : collection;
    setReactionCollection(next, activeMenu.row);
    if (next && !event.detail) reactionSearch.focus({ preventScroll: true });
  });
}
function filterReactionDrawer() {
  if (activeMenu?.menu !== messageMenu || reactionPanel.inert) return;
  const collection = reactionFeedbackButton.getAttribute("aria-expanded") === "true" ? FEEDBACK_COLLECTION : ALL_STICKERS;
  renderReactionDrawer(collection, activeMenu.row);
}
reactionSearch.addEventListener("input", event => {
  if (!event.isComposing) filterReactionDrawer();
});
reactionSearch.addEventListener("compositionend", filterReactionDrawer);
document.getElementById("cancel-quote").addEventListener("click", () => {
  setQuote();
  if (!input.disabled) input.focus?.({ preventScroll: true });
});
for (const menu of [moreMenu, plusMenu, projectMenu, composerOptionsMenu, messageMenu]) {
  menu.addEventListener("toggle", event => {
    if (event.newState === "closed" && activeMenu?.menu === menu && !menu.matches(":popover-open")) {
      closeMenu();
    }
  });
}
document.addEventListener("pointerdown", event => {
  if (!stickerSheet.hidden && !stickerSheet.contains(event.target) && !stickersButton.contains(event.target)) {
    setDrawerOpen(false);
  }
  if (!favoritesPanel.hidden && !favoritesPanel.contains(event.target) && !favoritesButton.contains(event.target)) {
    closeFavoritesPanel();
  }
  const current = activeMenu;
  if (current && !current.menu.showPopover
    && !current.menu.contains(event.target) && !current.trigger.contains(event.target)) {
    closeMenu();
  }
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || panelCovered()) return;
  if (activeMenu) {
    event.preventDefault();
    closeMenu(true);
  } else if (!stickerSheet.hidden) {
    event.preventDefault();
    if (pendingStickerDelete && !sheetDeleteCancel.disabled) resetStickerDelete(true);
    else if (!sheetEditor.hidden) closeStickerEditor();
    else if (!sheetImport.hidden || !sheetManageBar.hidden) setSheetMode("browse");
    else if (sheetSearch.value) {
      sheetSearch.value = "";
      renderStickerGrid();
    } else setDrawerOpen(false);
  } else if (!favoritesPanel.hidden) {
    event.preventDefault();
    closeFavoritesPanel(true);
  } else if (!conversationPanel.hidden) {
    event.preventDefault();
    setConversationPanelOpen(false);
    conversationsButton.focus?.();
  } else if (messages.dataset.selecting) {
    event.preventDefault();
    exitSelection();
  }
});
const motionPreference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
const effects = { panelCovered, onPanelReveal, motionPreference };
motionPreference?.addEventListener?.("change", () => {
  if (motionPreference.matches) inputResizeAnimation?.cancel();
});
function updateThreadDepth(container, depth) {
  if (!motionPreference?.matches) {
    const value = `${Math.min(9, Math.max(0, container.scrollTop) * 0.012)}px`;
    if (depth.style.getPropertyValue?.("--thread-depth") !== value) depth.style.setProperty("--thread-depth", value);
  }
}
function nearHistoryStart(port) {
  return port.scrollTop <= Math.max(160, port.clientHeight * .65);
}
function watchHistoryScroll(port, depth, preload) {
  let lastTop = Infinity;
  port.addEventListener("scroll", () => {
    const top = port.scrollTop;
    updateThreadDepth(port, depth);
    if (top <= lastTop && nearHistoryStart(port)) preload();
    lastTop = top;
  }, { passive: true });
}
watchHistoryScroll(thread, threadDepth, () => {
  if (performance.now() >= turnJumpUntil) void loadEarlierPage();
});
watchHistoryScroll(childThreadScroll, childThreadDepth, appendChildHistory);
thread.addEventListener("scroll", () => {
  scheduleTurnUpdate();
  if (activeMenu?.menu === messageMenu) closeMenu();
}, { passive: true });
turnMarks.addEventListener("scroll", () => {
  const mark = previewTurnMark;
  if (mark && document.activeElement === mark) showTurnPreview(mark, mark.getAttribute("aria-label"));
  else hideTurnPreview();
}, { passive: true });
let threadFieldController = { disturbFromElement() {}, poke() {} };
let smoothScrollController = { cancel() {} };

try {
  let viewportHeight = thread.clientHeight;
  const turnResizeObserver = new ResizeObserver(entries => {
    const height = thread.clientHeight;
    const contentHeight = thread.scrollHeight;
    if (height < viewportHeight && thread.scrollTop >= contentHeight - viewportHeight - 2) {
      thread.scrollTop = Math.max(0, contentHeight - height);
    }
    if (height !== viewportHeight && (activeMenu?.trigger === input || activeMenu?.trigger === plusButton)) {
      positionMenu(activeMenu);
    }
    if (entries.some(({ target }) => target !== messages)) {
      const picker = !stickerSheet.hidden ? stickerSheet : activeMenu?.menu === plusMenu ? plusMenu : null;
      const bounds = picker?.getBoundingClientRect();
      if (bounds) {
        const overlap = threadShell.getBoundingClientRect().bottom - bounds.top;
        threadShell.style.setProperty("--picker-overlap", Math.max(0, overlap) + "px");
      } else {
        threadShell.style.removeProperty("--picker-overlap");
      }
    }
    viewportHeight = height;
    scheduleTurnUpdate();
  });
  turnResizeObserver.observe(thread);
  turnResizeObserver.observe(messages);
  turnResizeObserver.observe(plusMenu);
  turnResizeObserver.observe(stickerSheet);
} catch {}
try { attachTurnWave(); } catch {}
try {
  threadFieldController = attachThreadField(threadShell, threadDepth, threadField, thread, effects,
    () => document.body.dataset.working === "true", auroraCanvas);
} catch {}
try { voiceWaves = attachVoiceWaves(voiceWaveCanvas, thread, messages, effects); } catch {}
let codexPearl, childThreadPearl;
try { codexPearl = attachCodexPearlRenderer(thread, messages, effects); } catch {}
try { childThreadPearl = attachCodexPearlRenderer(childThreadScroll, childThreadMessages, effects); } catch {}
try {
  smoothScrollController = attachSmoothWheelScroll(thread, [messages, typingIndicator], () => {
    voiceWaves?.syncPosition?.();
    codexPearl?.syncScroll();
  }, () => Boolean(historyBefore), loadEarlierPage, effects);
} catch {}
try {
  childThreadWheel = attachSmoothWheelScroll(childThreadScroll, [childThreadMessages], () => childThreadPearl?.syncScroll(),
    () => childPageStart > 0, appendChildHistory, effects);
} catch {}
try { attachBubbleFoilInspect(messages, codexPearl, threadFieldController, toggleSelectedRow, closeMenu, effects); } catch {}
let profileLenses;
try { profileLenses = attachProfileParallax(profileDialog, profileFields, profilePersona, chooseProfileAvatar, motionPreference); } catch {}
window.addEventListener("resize", () => closeMenu());
window.visualViewport?.addEventListener("resize", () => closeMenu());
conversationsCloseButton?.addEventListener("click", () => {
  setConversationPanelOpen(false);
  conversationsButton.focus?.();
});
activeConversationsTab?.addEventListener("click", () => {
  if (!showingArchivedConversations()) return;
  renderedThreadUnread.clear();
  listSwitchDir = -1;
  animateNextThreadRender = true;
  archivedConversationsButton.setAttribute("aria-pressed", "false");
  syncConversationTabs();
  updateConversationSearch();
});
archivedConversationsButton.addEventListener("click", () => {
  const nextArchived = !showingArchivedConversations();
  renderedThreadUnread.clear();
  listSwitchDir = nextArchived ? 1 : -1;
  animateNextThreadRender = true;
  archivedConversationsButton.setAttribute("aria-pressed", String(nextArchived));
  syncConversationTabs();
  updateConversationSearch();
});
newConversationButton.addEventListener("click", async () => {
  if (newConversationButton.disabled) return;
  creatingConversation = true;
  updateControls();
  const source = viewedThreadId();
  try {
    const { structuredContent } = await callTool("chat_create_conversation", {
      source_id: conversationStatus === "deleted" ? "" : source,
    }, { timeout: 12000 });
    const id = parseConversationId(structuredContent?.conversation_id);
    if (!id) throw new Error(t("conversations.noNewId"));
    archivedConversationsButton.setAttribute("aria-pressed", "false");
    syncConversationTabs();
    if (source === viewedThreadId()) await selectConversation(id);
  } catch (error) {
    showConversationError(error.message || t("conversations.newFailed"));
  } finally {
    creatingConversation = false;
    updateControls();
  }
});
recentConversations.addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (button?.dataset.conversationId) {
    const { conversationId, messageId } = button.dataset;
    const clicked = threads.find(entry => entry.id === conversationId);
    if (clicked?.unread) {
      clicked.unread = 0;
      renderThreads();
    }
    if (messageId) void openConversationMessage(conversationId, messageId);
    else void selectConversation(conversationId);
    return;
  }
  if (button?.dataset.archiveConversationId) {
    const item = threads.find(entry => entry.id === button.dataset.archiveConversationId);
    if (!item || archivingConversation || deletingConversation || conversationsButton.disabled) return;
    const nextArchived = !item.archived;
    const actionWord = nextArchived ? t("conversations.archiveLabel") : t("conversations.unarchiveLabel");
    if (targetSenderEnabled === false) {
      showConversationError(t("conversations.actionNeedSender", { action: actionWord.toLowerCase() }), true);
      return;
    }
    if (sending && (sending.targetId || sending.conversation.id) === item.id) {
      showConversationError(t("conversations.actionBusy", { action: actionWord.toLowerCase() }));
      return;
    }
    archivingConversation = item.id;
    setError();
    updateControls();
    try {
      await callTool("chat_archive_conversation", { conversation_id: item.id, archived: nextArchived }, { timeout: 12000 });
      item.archived = nextArchived;
      if (viewedThreadId() === item.id) conversationStatus = nextArchived ? "archived" : "";
      renderThreads();
      scheduleSync();
    } catch (error) {
      showConversationError(error.message || t("conversations.actionFailed", { action: actionWord.toLowerCase() }));
    } finally {
      archivingConversation = undefined;
      updateControls();
    }
    return;
  }
  const item = threads.find(item => item.id === button?.dataset.deleteConversationId);
  if (!item || confirmDeleteConversation.disabled || deleteConversationDialog.open) return;
  if (targetSenderEnabled === false) {
    showConversationError(t("conversations.deleteNeedSender"), true);
    return;
  }
  deleteConversationDialog.dataset.conversationId = item.id;
  document.getElementById("delete-conversation-preview").textContent = item.preview;
  showDialogAt(deleteConversationDialog, button);
});
document.getElementById("cancel-delete-conversation").addEventListener("click", () => void closeDialog(deleteConversationDialog));
confirmDeleteConversation.addEventListener("click", async () => {
  if (!deleteConversationDialog.open || confirmDeleteConversation.disabled) return;
  const id = deleteConversationDialog.dataset.conversationId;
  if (sending && (sending.targetId || sending.conversation.id) === id) {
    await closeDialog(deleteConversationDialog);
    setError(t("conversations.deleteBusy"));
    return;
  }
  deletingConversation = id;
  setError();
  updateControls();
  try {
    await closeDialog(deleteConversationDialog);
    await callTool("chat_delete_conversation", { conversation_id: id }, { timeout: 12000 });
    cancelSyncRequest();
    const restoreFocus = recentConversations.contains(document.activeElement);
    const wasViewed = forgetConversation(id);
    if (restoreFocus) conversationsButton.focus({ preventScroll: true });
    if (wasViewed && id !== hostConversation.id) {
      if (hostConversation.id && hostAcceptsMessages()) return selectConversation("");
      const next = threads.find(item => !item.archived) ?? threads[0];
      if (next) return selectConversation(next.id);
    }
    scheduleSync();
  } catch (error) {
    showConversationError(error.message || t("conversations.deleteFailed"));
  } finally {
    deletingConversation = undefined;
    updateControls();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    cancelSyncRequest();
    cancelConversationSearch();
    flushPending();
    stopSpeech();
  } else if (!conversationPanel.hidden) {
    updateConversationSearch();
  }
  scheduleSync();
});

for (const dlg of overlayDialogs) {
  dlg.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (dlg !== profileDialog || !profileFields.disabled) void closeDialog(dlg);
  });
  dlg.addEventListener("click", (event) => {
    if (event.target === dlg && (dlg !== profileDialog || !profileFields.disabled)) void closeDialog(dlg);
  });
}
previewDialog.addEventListener("close", () => {
  const opener = previewPointerOpener;
  previewPointerOpener = undefined;
  if (!opener) return;
  if (document.activeElement === opener) opener.blur?.();
  queueMicrotask(() => {
    if (document.activeElement === opener) opener.blur?.();
  });
});

function parseConversationId(value) {
  const id = typeof value === "string" ? value.trim() : "";
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id) ? id : "";
}

function applyHostContext(context) {
  if (context?.theme) applyDocumentTheme(context.theme);
  if (context?.styles?.variables) applyHostStyleVariables(context.styles.variables);
  if (context && "containerDimensions" in context) {
    const box = context.containerDimensions;
    const height = box?.height ?? box?.maxHeight;
    document.body.style.setProperty("--panel-height", Number.isFinite(height) && height > 0 ? height + "px" : "100dvh");
  }
  if (context && ("conversationId" in context || "threadId" in context)) {
    // Read the aliases supplied in this notification. The SDK's merged context can retain an old alias.
    const id = parseConversationId(context.conversationId);
    const threadId = parseConversationId(context.threadId);
    const hostId = id && threadId && id !== threadId ? "" : id || threadId;
    if (id || threadId || hostConversation.id) setConversation({ id: hostId, authority: "context" });
  }
}

function bindFromTool(value, openId) {
  if (value) {
    const id = parseConversationId(value);
    if (!hostConversation.authority && id && !/^adhoc-[a-f0-9]{12}$/.test(id)) setConversation({ id });
  } else if (openId && openId !== hostConversation.openId
    && !(hostConversation.authority === "context" && hostConversation.id)) {
    setConversation({ id: "", openId });
  }
}

app.ontoolinput = ({ arguments: args }) => {
  if (!hostConversation.openId) bindFromTool(args?.conversation_id);
};
app.ontoolresult = (result) => {
  const state = result.structuredContent;
  if (result.isError) {
    if (!viewingOtherConversation()) {
      setError(result.content?.[0]?.text || t("send.hostErrorFallback", { name: chatName.textContent }));
      const wait = replyWait;
      if (wait && !wait.overlapsReply && (!state?.conversation_id || state.conversation_id === wait.conversation.id)) {
        endReplyWait(wait);
      }
      updateControls();
    }
  } else if (Array.isArray(state?.new_messages)) {
    // Only the host-pushed chatops_chat result, never the result of an app history read.
    bindFromTool(state.conversation_id, state.panel_open_id);
    const reacted = state.reacted_message;
    if (reacted && viewedThreadId() === state.conversation_id) {
      const row = renderedRows.get(reacted.message_id);
      if (row) {
        cancelSyncRequest();
        updateReactions(row, withAssistantReactions(JSON.parse(row.dataset.reactions || "[]"), reacted.reactions));
      }
    }
    const wait = replyWait;
    if (wait && wait.conversation.id === state.conversation_id
      && (!state.host_trajectory_id || !wait.trajectoryId || wait.trajectoryId === state.host_trajectory_id)) {
      const ids = Array.isArray(state.user_message_ids) ? state.user_message_ids : reacted && [reacted.message_id];
      const matches = ids?.includes(wait.messageId) || (localMessages.some(message => message.id === wait.messageId)
        && state.messages?.some(message => {
          if (!ids?.includes(message.id)) return false;
          const match = findLocalEcho(message);
          return match && localMessages.slice(match[0], match[0] + match[1]).some(local => local.id === wait.messageId);
        }));
      // An expedited send can overlap an earlier host turn. Its result must identify the current send.
      if (matches || (!ids && !wait.overlapsReply)) {
        if (state.new_messages.length) wait.responseId = state.new_messages[0].id;
        else {
          endReplyWait(wait);
          updateControls();
        }
      }
    }
    if (state.new_messages.length) {
      queueIncoming(state, state.new_messages);
      updateControls();
    }
  }
  scheduleSync();
};
app.ontoolcancelled = () => {
  if (!replyWait?.overlapsReply) endReplyWait(replyWait);
  updateControls();
  scheduleSync();
};
app.onhostcontextchanged = applyHostContext;
app.onteardown = async () => {
  connected = false;
  clearTimeout(syncTimer);
  cancelSyncRequest();
  cancelConversationSearch();
  await disableVoice();
  return {};
};

async function preloadFavorites() {
  if (favoritesLoaded || favoritesBusy || !canUseFavorites()) return;
  if (typeof navigator !== "undefined" && String(navigator.userAgent || "").startsWith("Node")) return;
  try {
    const { structuredContent } = await callTool("chat_list_favorites", {});
    if (!Array.isArray(structuredContent?.favorites)) return;
    favorites = structuredContent.favorites;
    favoritesLoaded = true;
    refreshFavoriteMarks();
    refreshFavoriteControls();
  } catch {}
}

async function connect() {
  try {
    await app.connect();
    connected = true;
    applyHostContext(app.getHostContext());
    pumpStickerRequests();
    updateControls();
    if (app.getHostCapabilities()?.serverTools) {
      enableVoice();
      void loadProfile().catch(() => {});
      void preloadFavorites();
    }
    scheduleSync();
  } catch {
    setHeaderPresence("offline", t("presence.disconnected"));
    setStatusEmblem(avatarStatus, "offline", { deferWhileHidden: document.body.dataset.listView === "true" });
    setError(t("presence.connectFailed"));
  }
}

applyDomTranslations(document);
setHeaderPresence("connecting", t("presence.connecting"));
renderLanguageChoices();
applyProfile({ name: savedProfileName, avatar: savedProfileAvatar });
updateVoiceTitle();
setStatusEmblem(avatarStatus, "connecting");
updateControls();
void connect();
// Give the static composer a frame before creating its WebGL context.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    try {
      composerPulse = attachComposerFluid(composerCard, effects);
    } catch (error) {
      console.warn("Composer fluid could not start.", error);
    }
  });
});
