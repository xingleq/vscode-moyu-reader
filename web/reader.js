"use strict";

const byId = id => document.getElementById(id);
const reading = byId("reading");
const content = byId("content");
const panel = byId("panel");
const toolbar = byId("toolbar");
const buttons = [...toolbar.querySelectorAll("button")];
let book;
let chapterIndex = 0;
let currentChapterChars = 0;
let loading = false;
let progressFrame = 0;

let statusTimer;
function showStatus(message) {
  clearTimeout(statusTimer);
  const el = byId("status");
  el.textContent = message;
  el.hidden = !message;
  if (message && book && !/失败|无法|未授予|找不到|超时|正在/.test(message)) {
    statusTimer = setTimeout(() => {
      if (el.textContent === message) el.hidden = true;
    }, 3500);
  }
}

function estimateReadingMinutes(chars) {
  if (chars <= 0) return 0;
  return Math.max(1, Math.ceil(chars / 400));
}

function updatePosition() {
  progressFrame = 0;
  if (!book || reading.hidden) return;
  const range = reading.scrollHeight - reading.clientHeight;
  const fraction = range <= 1 ? 1 : Math.min(1, Math.max(0, reading.scrollTop / range));
  const percent = Math.round(fraction * 100);
  const atEnd = range - reading.scrollTop <= 1;

  let bookPercent;
  if (book.totalChars > 0 && Array.isArray(book.chapterStarts)) {
    const chapterChars = book.chapters[chapterIndex]?.charCount ?? currentChapterChars;
    const readChars = book.chapterStarts[chapterIndex] + chapterChars * fraction;
    bookPercent = Math.min(100, Math.round(readChars / book.totalChars * 100));
  } else {
    bookPercent = Math.min(100, Math.round((chapterIndex + fraction) / Math.max(1, book.chapters.length) * 100));
  }

  const remainingChars = atEnd ? 0 : Math.max(0, Math.round(currentChapterChars * (1 - fraction)));
  const remainingMins = estimateReadingMinutes(remainingChars);
  const etaText = atEnd ? "本章末尾" : `约剩 ${remainingMins} 分钟`;
  const compact = `${chapterIndex + 1}/${book.chapters.length} 章 · 全书 ${bookPercent}% · ${etaText}`;
  const full = `${chapterIndex + 1} / ${book.chapters.length} 章 · 本章 ${percent}% · 全书 ${bookPercent}% · ${etaText}`;
  const position = byId("position");
  position.textContent = compact;
  position.title = full;
  byId("chapter-progress").value = percent;
}

function updateChapterNav() {
  const nav = byId("chapter-nav");
  if (!book || book.chapters.length <= 1) {
    nav.hidden = true;
    return;
  }
  const prevBtn = byId("chapter-prev");
  const nextBtn = byId("chapter-next");
  const hasPrev = chapterIndex > 0;
  const hasNext = chapterIndex < book.chapters.length - 1;
  prevBtn.hidden = !hasPrev;
  nextBtn.hidden = !hasNext;
  if (hasPrev) {
    const prevTitle = book.chapters[chapterIndex - 1].title;
    prevBtn.textContent = "← 上一章：" + prevTitle;
    prevBtn.title = prevTitle;
  }
  if (hasNext) {
    const nextTitle = book.chapters[chapterIndex + 1].title;
    nextBtn.textContent = "下一章：" + nextTitle + " →";
    nextBtn.title = nextTitle;
  }
  nav.hidden = !hasPrev && !hasNext;
}

function syncControls() {
  for (const [id, disabled] of Object.entries({
    search: !book,
    toc: !book,
    previous: !book || chapterIndex === 0,
    next: !book || chapterIndex >= book.chapters.length - 1,
    weread: !book,
  })) byId(id).setAttribute("aria-disabled", String(disabled));
}

function showChapter(index, preparedBody, record = true) {
  if (!book || index < 0 || index >= book.chapters.length) return false;
  const chapter = book.chapters[index];
  let body;
  try {
    body = preparedBody ?? book.render(chapter);
  } catch (error) {
    showStatus(error.message);
    return false;
  }
  flushPosition();
  showStatus("");
  if (typeof hideContextMenu === "function") hideContextMenu();
  if (typeof hideMarkPopover === "function") hideMarkPopover();
  chapterIndex = index;
  syncControls();
  byId("book-title").textContent = book.title + " · " + chapter.title;
  byId("book-title").hidden = false;
  content.classList.toggle("txt", book.kind === "txt");
  content.replaceChildren(body);
  currentChapterChars = content.textContent.replace(/\s+/g, "").length;
  if (!chapter.charCount) chapter.charCount = currentChapterChars;
  resetFootnote();
  if (typeof syncWeReadForChapter === "function") syncWeReadForChapter();
  paintAnnotations();
  updateChapterNav();
  reading.hidden = false;
  byId("footer").hidden = false;
  reading.scrollTop = 0;
  restoredTop = undefined;
  updatePosition();
  if (record) queuePosition();
  document.dispatchEvent(new Event("reader-chapter"));
  return true;
}

function loadBook(name, bytes, shelfId, record = true) {
  const nextBook = ChapterBooks.open(name, bytes);
  const identity = bookIdentity(bytes);
  shelfId ??= shelf.find(item => item.identity === identity)?.id;
  const saved = positions.get(shelfId);
  const index = Number.isInteger(saved?.chapter) && nextBook.chapters[saved.chapter] ? saved.chapter : 0;
  const body = nextBook.render(nextBook.chapters[index]);
  flushPosition();
  book = Object.assign(nextBook, { identity, fileName: name, byteLength: bytes.length, shelfId });
  if (typeof onBookLoadedForWeRead === "function") onBookLoadedForWeRead();
  showChapter(index, body, false);
  settleBookPosition(saved);
  if (record) { restoredTop = undefined; queuePosition(); }
  if (!panel.open) reading.focus({ preventScroll: true });
}

function toolbarAction(id, perform) {
  byId(id).addEventListener("click", event => {
    if (event.currentTarget.getAttribute("aria-disabled") !== "true") perform();
  });
}

function openPanel(title) {
  const left = title === "目录" || title === "书架";
  const right = title === "搜索全书" || title === "划线和想法" || title === "微信读书";
  if ((left && matchMedia("(min-width: 1000px)").matches) || (right && matchMedia("(min-width: 720px)").matches)) {
    if (panel.open) panel.close();
    const pane = byId(left ? "left-pane" : "right-pane");
    const heading = make("div", "", "panel-header");
    const close = make("button", "×");
    close.setAttribute("aria-label", "关闭" + title);
    close.addEventListener("click", () => { pane.hidden = true; byId(left ? "toc" : "search").focus(); });
    heading.append(make("h2", title), close);
    const body = make("div", "", "panel-body");
    pane.replaceChildren(heading, body);
    pane.dataset.panel = title;
    pane.hidden = false;
    return body;
  }
  byId("panel-title").textContent = title;
  const body = byId("panel-body");
  body.replaceChildren();
  if (!panel.open) panel.showModal();
  return body;
}

toolbarAction("previous", () => showChapter(chapterIndex - 1));
toolbarAction("next", () => showChapter(chapterIndex + 1));
byId("chapter-prev").addEventListener("click", () => {
  if (showChapter(chapterIndex - 1)) reading.focus({ preventScroll: true });
});
byId("chapter-next").addEventListener("click", () => {
  if (showChapter(chapterIndex + 1)) reading.focus({ preventScroll: true });
});
byId("close").addEventListener("click", () => panel.close());
byId("top").addEventListener("click", () => { reading.scrollTop = 0; reading.focus({ preventScroll: true }); });
reading.addEventListener("scroll", () => {
  if (!progressFrame) progressFrame = requestAnimationFrame(updatePosition);
  queuePosition();
  if (typeof hideContextMenu === "function") hideContextMenu();
  if (typeof repositionSelectionBar === "function") repositionSelectionBar();
}, { passive: true });
content.addEventListener("load", updatePosition, true);
new ResizeObserver(() => {
  updatePosition();
  if (typeof hideContextMenu === "function") hideContextMenu();
  if (typeof repositionSelectionBar === "function") repositionSelectionBar();
}).observe(reading);
syncControls();

// Keyboard reading navigation when focus is in the reading pane.
window.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
  if (!byId("camouflage").hidden) return;
  const target = event.target;
  const isEditable = target && (target.matches?.("input, textarea, select, [contenteditable]") || target.closest?.("input, textarea, select, [contenteditable]"));
  if (isEditable) return;

  if (event.key === "Escape") {
    const ctxMenu = byId("context-menu");
    if (ctxMenu && !ctxMenu.hidden) {
      event.preventDefault();
      if (typeof hideContextMenu === "function") hideContextMenu();
      return;
    }
    const popover = byId("mark-popover");
    if (popover && !popover.hidden) {
      event.preventDefault();
      if (typeof hideMarkPopover === "function") hideMarkPopover();
      return;
    }
    const sel = document.getSelection();
    if (sel && !sel.isCollapsed) {
      event.preventDefault();
      sel.removeAllRanges();
      return;
    }
    if (!panel.open) {
      const rightPane = byId("right-pane");
      if (!rightPane.hidden) { rightPane.hidden = true; reading.focus({ preventScroll: true }); return; }
      const leftPane = byId("left-pane");
      if (!leftPane.hidden) { leftPane.hidden = true; reading.focus({ preventScroll: true }); return; }
    }
    return;
  }

  if (panel.open || !book || reading.hidden) return;
  if (toolbar.contains(target)) return;
  const inSidePane = target?.closest?.(".side-pane");
  if (inSidePane) return;

  const step = Math.max(80, Math.round(reading.clientHeight * 0.85));
  if (event.key === " " || event.key === "j" || event.key === "J") {
    if (target?.tagName === "BUTTON" && event.key === " ") return;
    event.preventDefault();
    const direction = event.key === " " && event.shiftKey ? -1 : 1;
    reading.scrollBy({ top: step * direction, behavior: "smooth" });
  } else if (event.key === "k" || event.key === "K") {
    event.preventDefault();
    reading.scrollBy({ top: -step, behavior: "smooth" });
  } else if (event.key === "[" || event.key === "ArrowLeft") {
    if (chapterIndex > 0) {
      event.preventDefault();
      showChapter(chapterIndex - 1);
      reading.focus({ preventScroll: true });
    }
  } else if (event.key === "]" || event.key === "ArrowRight") {
    if (chapterIndex < book.chapters.length - 1) {
      event.preventDefault();
      showChapter(chapterIndex + 1);
      reading.focus({ preventScroll: true });
    }
  }
});

if (!("focusGroup" in HTMLElement.prototype)) {
  const activate = index => buttons.forEach((button, i) => { button.tabIndex = i === index ? 0 : -1; });
  activate(0);
  toolbar.addEventListener("focusin", event => {
    const index = buttons.indexOf(event.target);
    if (index >= 0) activate(index);
  });
  toolbar.addEventListener("keydown", event => {
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    const offsets = { ArrowRight: 1, ArrowLeft: -1 };
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1 :
      Object.hasOwn(offsets, event.key) ? (index + offsets[event.key] + buttons.length) % buttons.length : null;
    if (next === null) return;
    event.preventDefault();
    buttons[next].focus();
  });
}
