"use strict";

const positions = new Map();
let saveTimer;
let pendingPosition;
let restoredTop;
let startedStamp = 0;

function textRangeAt(start, length = 1) {
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let passed = 0;
  let found = false;
  for (let node; (node = walker.nextNode());) {
    const end = passed + node.length;
    if (!found && start < end) { range.setStart(node, start - passed); found = true; }
    if (found && start + length <= end) {
      range.setEnd(node, start + length - passed);
      return range;
    }
    passed = end;
  }
  return null;
}

function visibleAnchor() {
  const view = reading.getBoundingClientRect();
  const box = content.getBoundingClientRect();
  const left = box.left + parseFloat(getComputedStyle(content).paddingLeft);
  if (!view.height || left >= view.right) return null;
  for (const y of [5, 16, 29]) {
    const point = document.caretPositionFromPoint?.(left + 3, view.top + y);
    const caret = point ? null : document.caretRangeFromPoint?.(left + 3, view.top + y);
    const node = point?.offsetNode ?? caret?.startContainer;
    let offset = point?.offset ?? caret?.startOffset;
    if (!node || node.nodeType !== Node.TEXT_NODE || !content.contains(node) || !node.length) continue;
    offset = Math.min(offset, node.length - 1);
    const glyph = document.createRange();
    glyph.setStart(node, offset);
    glyph.setEnd(node, offset + 1);
    const rect = glyph.getBoundingClientRect();
    const delta = rect.top - view.top;
    if (Math.abs(delta) > view.height / 2) continue;
    const prefix = document.createRange();
    prefix.selectNodeContents(content);
    prefix.setEnd(node, offset);
    return { offset: prefix.toString().length, delta };
  }
  return null;
}

function queuePosition() {
  if (!book?.shelfId || sessionBooks.has(book.shelfId) || !BRIDGE?.postMessage || !reading.clientHeight) return;
  if (restoredTop === reading.scrollTop) return;
  restoredTop = undefined;
  const at = Math.max(Date.now(), startedStamp + 1);
  startedStamp = at;
  pendingPosition = { book: book.shelfId, chapter: chapterIndex, chapterTitle: book.chapters[chapterIndex].title,
    top: reading.scrollTop, at };
  if (!saveTimer) saveTimer = setTimeout(flushPosition, 250);
}

function flushPosition() {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const snapshot = pendingPosition;
  pendingPosition = undefined;
  if (!snapshot || book?.shelfId !== snapshot.book || chapterIndex !== snapshot.chapter) return;
  const range = Math.max(0, reading.scrollHeight - reading.clientHeight);
  const lineHeight = parseFloat(getComputedStyle(content).lineHeight) || 25;
  const position = {
    ...snapshot,
    page: 1 + Math.floor(snapshot.top / Math.max(1, reading.clientHeight)),
    line: 1 + Math.floor(snapshot.top / lineHeight),
    fraction: range ? snapshot.top / range : 0,
    anchor: visibleAnchor(),
  };
  positions.set(position.book, position);
  void rpc("put-position", { value: position }).catch(error => {
    // Surface persistence errors without turning a routine scroll into a modal.
    byId("position").title = "续读位置未写入本地：" + error.message;
  });
}

function restorePosition(position) {
  const range = position?.anchor ? textRangeAt(position.anchor.offset) : null;
  if (range) reading.scrollTop += range.getBoundingClientRect().top -
    reading.getBoundingClientRect().top - position.anchor.delta;
  else if (position) reading.scrollTop = position.fraction * (reading.scrollHeight - reading.clientHeight);
  restoredTop = reading.scrollTop;
  updatePosition();
}

function settleBookPosition(position) {
  restorePosition(position);
  if (!position?.anchor) return;
  const activeBook = book;
  const activeChapter = chapterIndex;
  const top = restoredTop;
  const images = [...content.querySelectorAll("img")].filter(image => !image.complete);
  if (!images.length) return;
  Promise.allSettled(images.map(image => image.decode())).then(() => {
    if (book === activeBook && chapterIndex === activeChapter && restoredTop === top) restorePosition(position);
  });
}

async function restoreLastBook() {
  if (!BRIDGE?.postMessage) return;
  await ready;
  if (book || loading || !shelf.length) return;
  const latest = [...shelf].sort((a, b) => (positions.get(b.id)?.at ?? 0) - (positions.get(a.id)?.at ?? 0) || b.created - a.created)[0];
  loading = true;
  try {
    loadBook(latest.name, await readShelfBook(latest), latest.id, false);
  } catch (error) {
    showStatus("未能续读「" + latest.title + "」：" + error.message);
  } finally { loading = false; }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushPosition();
});
window.addEventListener("pagehide", flushPosition);
