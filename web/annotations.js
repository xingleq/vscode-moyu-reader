"use strict";

const selectionActions = byId("selection-actions");
const markPopover = byId("mark-popover");
const contextMenu = byId("context-menu");
let selectionDraft;
let selectionRangeRef;
let activeMarkAnchor;
let footnoteBack;
let activeNotesTab = "mine";

function bookIdentity(bytes) {
  // The byte length and two independent 32-bit rolling hashes keep a book's
  // ID stable across renames and reimports without depending on a secure origin.
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 0x01000193);
    b = Math.imul(b ^ (byte + 1), 0x85ebca77);
    b ^= b >>> 13;
  }
  return [a, b, bytes.length].map(value => (value >>> 0).toString(16).padStart(8, "0")).join("");
}

function finder(root, id) {
  return [...root.querySelectorAll("[data-note-target]")].find(node => node.dataset.noteTarget === id);
}

function resetFootnote() {
  footnoteBack = undefined;
  byId("back-note").hidden = true;
}

function scrollToPlace(box, gap) {
  reading.scrollTop += box.top - reading.getBoundingClientRect().top - gap;
}

function hideMarkPopover() {
  if (!markPopover) return;
  activeMarkAnchor = undefined;
  markPopover.hidden = true;
  markPopover.replaceChildren();
}

function hideContextMenu() {
  if (!contextMenu) return;
  contextMenu.hidden = true;
  contextMenu.replaceChildren();
}

function placeFixedFloating(el, targetRect, preferAbove = true) {
  const pad = 8;
  el.style.visibility = "hidden";
  el.hidden = false;
  const elW = el.offsetWidth || 180;
  const elH = el.offsetHeight || 36;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  let top = preferAbove ? targetRect.top - elH - 8 : targetRect.bottom + 8;
  if (preferAbove && top < pad) {
    top = targetRect.bottom + 8;
  } else if (!preferAbove && top + elH > vh - pad) {
    top = Math.max(pad, targetRect.top - elH - 8);
  }
  top = Math.max(pad, Math.min(top, Math.max(pad, vh - elH - pad)));

  const centerX = (targetRect.left + targetRect.right) / 2;
  const left = Math.max(pad, Math.min(centerX - elW / 2, Math.max(pad, vw - elW - pad)));

  el.style.top = Math.round(top) + "px";
  el.style.left = Math.round(left) + "px";
  el.style.visibility = "";
}

function placeContextMenuAt(x, y) {
  const pad = 8;
  contextMenu.style.visibility = "hidden";
  contextMenu.hidden = false;
  const w = contextMenu.offsetWidth || 160;
  const h = contextMenu.offsetHeight || 120;
  const left = Math.max(pad, Math.min(x, Math.max(pad, window.innerWidth - w - pad)));
  const top = Math.max(pad, Math.min(y, Math.max(pad, window.innerHeight - h - pad)));
  contextMenu.style.left = Math.round(left) + "px";
  contextMenu.style.top = Math.round(top) + "px";
  contextMenu.style.visibility = "";
}

function selectionRect(range) {
  const rects = range.getClientRects();
  if (rects.length) {
    let top = Infinity, left = Infinity, right = -Infinity, bottom = -Infinity;
    for (const r of rects) {
      if (r.width === 0 && r.height === 0) continue;
      if (r.top < top) top = r.top;
      if (r.left < left) left = r.left;
      if (r.right > right) right = r.right;
      if (r.bottom > bottom) bottom = r.bottom;
    }
    if (Number.isFinite(top)) return { top, left, right, bottom, width: right - left, height: bottom - top };
  }
  return range.getBoundingClientRect();
}

function repositionSelectionBar() {
  if (!selectionRangeRef || !selectionDraft) {
    selectionActions.hidden = true;
    return;
  }
  try {
    const rect = selectionRect(selectionRangeRef);
    const readBox = reading.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0) ||
        rect.bottom < readBox.top || rect.top > readBox.bottom) {
      selectionActions.hidden = true;
      return;
    }
    placeFixedFloating(selectionActions, rect, true);
  } catch {
    selectionActions.hidden = true;
  }
}

async function saveWeReadMarkAsLocal(mark) {
  if (!book) return;
  const quote = mark.quote || mark.markText || "";
  if (!quote.trim()) return;
  const existing = annotations.find(note =>
    note.book === book.identity && note.chapter === chapterIndex && note.start === mark.start && note.quote === quote
  );
  if (existing) {
    showStatus("这条划线已在你的本地笔记中。");
    return;
  }
  const note = {
    id: newEntryId(),
    book: book.identity,
    title: book.title,
    fileName: book.fileName,
    size: book.byteLength,
    shelfId: book.shelfId,
    chapter: chapterIndex,
    chapterTitle: book.chapters[chapterIndex].title,
    start: mark.start,
    quote: quote.slice(0, 2400),
    thought: "",
    created: Date.now(),
  };
  await writeNote(note);
  showStatus("已收藏为你的本地划线。");
}

function formatHotCount(count) {
  if (!count || count < 1000) return String(count || "");
  if (count >= 10000) return (count / 10000).toFixed(count >= 100000 ? 0 : 1).replace(/\.0$/, "") + "w";
  return (count / 1000).toFixed(1).replace(/\.0$/, "") + "k";
}

function positionMarkPopover(anchorEl) {
  if (!markPopover || markPopover.hidden) return;
  const pad = 12;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  markPopover.style.maxHeight = Math.max(180, Math.min(460, vh - pad * 2)) + "px";
  markPopover.style.visibility = "hidden";
  const popW = markPopover.offsetWidth || Math.min(330, vw - pad * 2);
  const popH = markPopover.offsetHeight || 160;

  let top = Math.max(pad, Math.round((vh - popH) / 2));
  let left = Math.max(pad, Math.round((vw - popW) / 2));

  if (anchorEl?.isConnected) {
    const rect = anchorEl.getBoundingClientRect();
    const spaceBelow = vh - rect.bottom - pad - 8;
    const spaceAbove = rect.top - pad - 8;
    if (spaceBelow >= popH) {
      top = rect.bottom + 8;
    } else if (spaceAbove >= popH) {
      top = rect.top - popH - 8;
    } else if (spaceBelow >= spaceAbove) {
      top = Math.max(pad, vh - popH - pad);
    } else {
      top = pad;
    }
    top = Math.max(pad, Math.min(top, Math.max(pad, vh - popH - pad)));
    const centerX = (rect.left + rect.right) / 2;
    left = Math.max(pad, Math.min(centerX - popW / 2, Math.max(pad, vw - popW - pad)));
  }

  markPopover.style.top = Math.round(top) + "px";
  markPopover.style.left = Math.round(left) + "px";
  markPopover.style.visibility = "";
}

function appendReviewCards(container, reviews, emptyText, { hideQuote = false } = {}) {
  if (!reviews.length) {
    if (emptyText) container.append(make("p", emptyText, "hint"));
    return;
  }
  for (const rev of reviews) {
    const card = make("div", "", "review-card");
    const head = make("div", "", "review-meta");
    head.append(make("strong", rev.author || "书友"));
    if (rev.likedCount > 0) head.append(make("span", "赞 " + rev.likedCount, "review-likes"));
    card.append(head);
    if (!hideQuote && rev.abstract) card.append(make("blockquote", rev.abstract, "review-quote"));
    if (rev.content) card.append(make("p", rev.content, "review-body"));
    container.append(card);
  }
}

function openMarkPopover(markEl, localIds, wereadIds) {
  const localNotes = localIds
    .map(id => annotations.find(n => n.id === id))
    .filter(Boolean);
  const wereadMarks = wereadIds
    .map(id => currentWeReadMatches.find(m => m.id === id))
    .filter(Boolean);
  if (!localNotes.length && !wereadMarks.length) return;

  markPopover.replaceChildren();
  const header = make("div", "", "popover-header");
  const titleText = localNotes.length && wereadMarks.length
    ? "我的划线 · 书友热门"
    : localNotes.length ? "我的划线与想法" : "微信读书热门划线";
  const closeBtn = make("button", "×", "popover-close");
  closeBtn.setAttribute("aria-label", "关闭详情");
  closeBtn.addEventListener("click", hideMarkPopover);
  header.append(make("strong", titleText), closeBtn);
  markPopover.append(header);

  const body = make("div", "", "popover-body");

  for (const note of localNotes) {
    const block = make("section", "", "popover-item");
    const quoteEl = make("blockquote", note.quote, "popover-quote");
    quoteEl.title = "点击展开/收起完整摘录";
    quoteEl.addEventListener("click", () => quoteEl.classList.toggle("is-expanded"));
    block.append(quoteEl);
    if (note.thought) block.append(make("p", note.thought, "popover-thought"));
    const actions = make("div", "", "note-actions");
    const editBtn = make("button", note.thought ? "编辑想法" : "写想法");
    const delBtn = make("button", "删除");
    editBtn.addEventListener("click", () => {
      hideMarkPopover();
      editThought(note, () => { if (panel.open) panel.close(); });
    });
    delBtn.addEventListener("click", async () => {
      delBtn.disabled = true;
      try {
        await rpc("remove-note", { note: note.id });
        annotations = annotations.filter(item => item.id !== note.id);
        hideMarkPopover();
        paintAnnotations();
      } catch (error) {
        showStatus("删除失败：" + error.message);
        delBtn.disabled = false;
      }
    });
    actions.append(editBtn, delBtn);
    block.append(actions);
    body.append(block);
  }

  const bind = currentWeReadBind();
  for (const wmark of wereadMarks) {
    const block = make("section", "", "popover-item weread-popover-item");
    if (!localNotes.length) {
      const quoteEl = make("blockquote", wmark.markText || wmark.quote, "popover-quote");
      quoteEl.title = "点击展开/收起完整摘录";
      quoteEl.addEventListener("click", () => quoteEl.classList.toggle("is-expanded"));
      block.append(quoteEl);
    }
    const statLine = make("div", "", "popover-stat");
    statLine.append(make("span", `${wmark.totalCount || 1} 位书友划过`, "hint"));
    const collectBtn = make("button", "收藏划线", "compact-btn");
    collectBtn.addEventListener("click", async () => {
      collectBtn.disabled = true;
      try {
        await saveWeReadMarkAsLocal(wmark);
        collectBtn.textContent = "已收藏";
      } catch (error) {
        showStatus("收藏失败：" + error.message);
        collectBtn.disabled = false;
      }
    });
    statLine.append(collectBtn);
    block.append(statLine);

    const reviewArea = make("div", "", "popover-reviews");
    if (!bind) {
      reviewArea.append(make("p", "当前未绑定微信读书书目。", "hint"));
    } else if (!wereadCookieSet || wereadCookieExpired) {
      const tip = make("p", wereadCookieExpired
        ? "微信读书 Cookie 已过期，更新后可查看书友想法与讨论。"
        : "配置微信读书 Cookie 后，可在此查看本句的书友想法。", "hint");
      const cfgBtn = make("button", "去设置配置 Cookie");
      cfgBtn.addEventListener("click", () => {
        hideMarkPopover();
        openSettingsPanel("weread");
      });
      reviewArea.append(tip, cfgBtn);
    } else {
      const loadingHint = make("p", "正在加载书友想法…", "hint");
      reviewArea.append(loadingHint);
      void ensureWeReadReviews(bind.bookId, wmark.chapterUid).then(res => {
        if (!reviewArea.isConnected) return;
        reviewArea.replaceChildren();
        if (res?.authRequired || res?.authExpired) {
          const tip = make("p", res.authExpired ? "Cookie 已过期，请重新配置以查看书友想法。" : "尚未配置 Cookie。", "hint");
          const cfgBtn = make("button", "去设置配置 Cookie");
          cfgBtn.addEventListener("click", () => { hideMarkPopover(); openSettingsPanel("weread"); });
          reviewArea.append(tip, cfgBtn);
          requestAnimationFrame(() => positionMarkPopover(markEl));
          return;
        }
        const matched = findReviewsForMark(wmark, res?.reviews ?? []);
        if (matched.exact.length) {
          reviewArea.append(make("p", `本句书友想法（${matched.exact.length}）`, "hint"));
          appendReviewCards(reviewArea, matched.exact.slice(0, 8), "", { hideQuote: true });
        } else {
          reviewArea.append(make("p", "这句话暂时还没有书友想法。", "hint"));
        }
        requestAnimationFrame(() => positionMarkPopover(markEl));
      }).catch(error => {
        if (!reviewArea.isConnected) return;
        reviewArea.replaceChildren(make("p", "拉取书友想法失败：" + error.message, "hint"));
        requestAnimationFrame(() => positionMarkPopover(markEl));
      });
    }
    block.append(reviewArea);
    body.append(block);
  }

  markPopover.append(body);
  activeMarkAnchor = markEl;
  markPopover.hidden = false;
  positionMarkPopover(markEl);
}

window.addEventListener("resize", () => {
  if (!markPopover.hidden) positionMarkPopover(activeMarkAnchor);
});

function addContextMenuItem(label, onClick, { disabled = false, danger = false } = {}) {
  const item = make("button", label, "context-menu-item" + (danger ? " is-danger" : ""));
  item.setAttribute("role", "menuitem");
  if (disabled) {
    item.disabled = true;
  } else {
    item.addEventListener("click", () => {
      hideContextMenu();
      onClick();
    });
  }
  contextMenu.append(item);
}

function addContextSeparator() {
  const sep = make("div", "", "context-menu-sep");
  sep.setAttribute("role", "separator");
  contextMenu.append(sep);
}

async function markCurrentSelection() {
  if (!selectionDraft) return;
  if (selectionDraft.quote.length > 2400) { showStatus("每条划线最多选取 2400 字，请缩小选区。"); return; }
  const button = byId("mark-selection");
  button.disabled = true;
  try { await writeNote(selectionDraft); }
  catch (error) { showStatus("无法保存划线：" + error.message); }
  finally { button.disabled = false; }
}

function writeCurrentSelection() {
  if (!selectionDraft) return;
  if (selectionDraft.quote.length > 2400) { showStatus("每条记录最多引用 2400 字，请缩小选区。"); return; }
  const draft = selectionDraft;
  selectionActions.hidden = true;
  editThought(draft, () => { if (panel.open) panel.close(); });
}

function syncSelectionDraft(showBar = true) {
  const selection = document.getSelection();
  if (selection && selection.rangeCount && !selection.isCollapsed && book) {
    const range = selection.getRangeAt(0);
    if (content.contains(range.startContainer) && content.contains(range.endContainer)) {
      const prefix = range.cloneRange();
      prefix.selectNodeContents(content);
      prefix.setEnd(range.startContainer, range.startOffset);
      const quote = range.toString();
      if (quote.trim()) {
        const start = prefix.toString().length;
        const existing = annotations.find(note => note.book === book.identity &&
          note.chapter === chapterIndex && note.start === start && note.quote === quote);
        selectionDraft = existing ?? {
          id: newEntryId(), book: book.identity, title: book.title, fileName: book.fileName,
          size: book.byteLength, shelfId: book.shelfId, chapter: chapterIndex,
          chapterTitle: book.chapters[chapterIndex].title, start, quote,
          thought: "", created: Date.now(),
        };
        selectionRangeRef = range.cloneRange();
        hideMarkPopover();
        if (showBar) repositionSelectionBar();
        return true;
      }
    }
  }
  if (!selectionActions.contains(document.activeElement) && !contextMenu.contains(document.activeElement)) {
    selectionDraft = undefined;
    selectionRangeRef = undefined;
    selectionActions.hidden = true;
  }
  return false;
}

reading.addEventListener("contextmenu", event => {
  if (!book) return;
  event.preventDefault();
  hideMarkPopover();
  contextMenu.replaceChildren();

  const hasSelection = syncSelectionDraft(false);
  if (hasSelection && selectionDraft) {
    selectionActions.hidden = true;
    addContextMenuItem("划线", () => { void markCurrentSelection(); });
    addContextMenuItem("划线并写想法", () => writeCurrentSelection());
    const cleanQuote = selectionDraft.quote.trim();
    if (cleanQuote.length <= 60) {
      addContextSeparator();
      addContextMenuItem("在全书搜索选中词", () => {
        if (typeof openSearchPanel === "function") openSearchPanel(cleanQuote);
      });
    }
    placeContextMenuAt(event.clientX, event.clientY);
    return;
  }

  const markEl = event.target.closest?.("mark.reader-mark, mark.weread-mark");
  if (markEl) {
    const localIds = (markEl.dataset.localIds || "").split(",").filter(Boolean);
    const wereadIds = (markEl.dataset.wereadIds || "").split(",").filter(Boolean);
    const localNote = localIds.map(id => annotations.find(n => n.id === id)).find(Boolean);
    const wereadMark = wereadIds.map(id => currentWeReadMatches.find(m => m.id === id)).find(Boolean);
    if (localNote) {
      addContextMenuItem(localNote.thought ? "查看 / 编辑想法" : "给这条划线写想法", () => {
        editThought(localNote, () => { if (panel.open) panel.close(); });
      });
      addContextMenuItem("删除这条划线", async () => {
        try {
          await rpc("remove-note", { note: localNote.id });
          annotations = annotations.filter(item => item.id !== localNote.id);
          paintAnnotations();
        } catch (error) { showStatus("删除失败：" + error.message); }
      }, { danger: true });
    }
    if (wereadMark) {
      if (localNote) addContextSeparator();
      addContextMenuItem(`查看书友想法（${wereadMark.totalCount || 1} 人划过）`, () => {
        openMarkPopover(markEl, localIds, wereadIds);
      });
      addContextMenuItem("收藏为我的划线", () => {
        void saveWeReadMarkAsLocal(wereadMark).catch(error => showStatus("收藏失败：" + error.message));
      });
    }
    if (contextMenu.childNodes.length) {
      placeContextMenuAt(event.clientX, event.clientY);
      return;
    }
  }

  addContextMenuItem("回到章首", () => {
    reading.scrollTop = 0;
    reading.focus({ preventScroll: true });
  });
  addContextMenuItem("上一章", () => showChapter(chapterIndex - 1), { disabled: chapterIndex <= 0 });
  addContextMenuItem("下一章", () => showChapter(chapterIndex + 1), { disabled: chapterIndex >= book.chapters.length - 1 });
  addContextSeparator();
  addContextMenuItem("切换老板键伪装", () => toggleBoss());
  placeContextMenuAt(event.clientX, event.clientY);
});

// Keep native context menu only on editable inputs so users can right-click paste Cookie/search terms.
document.addEventListener("contextmenu", event => {
  const target = event.target;
  if (reading.contains(target)) return;
  if (target?.matches?.("input, textarea, [contenteditable]") || target?.closest?.("input, textarea, [contenteditable]")) return;
  event.preventDefault();
});

contextMenu.addEventListener("pointerdown", event => {
  if (event.pointerType === "mouse") event.preventDefault();
});

content.addEventListener("click", event => {
  hideContextMenu();
  const ref = event.target.closest("a[data-note-ref]");
  if (ref) {
    event.preventDefault();
    const id = ref.dataset.noteRef;
    const path = ref.dataset.notePath;
    const location = footnoteBack ?? { chapter: chapterIndex, top: reading.scrollTop, ref };
    const sameFile = !path || book.chapters[chapterIndex].path === path;
    let target = sameFile && finder(content, id);
    if (!target && path) {
      const index = book.chapters.findIndex((chapter, i) => {
        if (i === chapterIndex || chapter.path !== path) return false;
        try { return Boolean(finder(book.render(chapter, false), id)); }
        catch { return false; }
      });
      if (index >= 0 && showChapter(index)) target = finder(content, id);
    }
    if (!target) { showStatus("这条注释的跳转位置在当前书籍中找不到。"); return; }
    showStatus("");
    content.querySelector(".footnote-target.is-current")?.classList.remove("is-current");
    footnoteBack = location;
    byId("back-note").hidden = false;
    target.classList.add("is-current");
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    scrollToPlace(target.getBoundingClientRect(), 10);
    return;
  }

  const sel = document.getSelection();
  if (sel && !sel.isCollapsed && sel.toString().trim()) return;

  const markEl = event.target.closest("mark.reader-mark, mark.weread-mark");
  if (!markEl) {
    hideMarkPopover();
    return;
  }
  const localIds = (markEl.dataset.localIds || "").split(",").filter(Boolean);
  const wereadIds = (markEl.dataset.wereadIds || "").split(",").filter(Boolean);
  openMarkPopover(markEl, localIds, wereadIds);
});

document.addEventListener("pointerdown", event => {
  if (!contextMenu.hidden && !contextMenu.contains(event.target)) {
    hideContextMenu();
  }
  if (!markPopover.hidden && !markPopover.contains(event.target) &&
      !event.target.closest?.("mark.reader-mark, mark.weread-mark")) {
    hideMarkPopover();
  }
});

byId("back-note").addEventListener("click", () => {
  if (!footnoteBack) return;
  const { chapter, top, ref } = footnoteBack;
  if (chapter !== chapterIndex && !showChapter(chapter)) return;
  content.querySelector(".footnote-target.is-current")?.classList.remove("is-current");
  resetFootnote();
  reading.scrollTop = top;
  (ref.isConnected ? ref : reading).focus({ preventScroll: true });
});

document.addEventListener("selectionchange", () => {
  if (!contextMenu.hidden) return;
  syncSelectionDraft(true);
});
reading.addEventListener("mouseup", event => {
  if (event.button !== 0) return;
  requestAnimationFrame(() => {
    if (contextMenu.hidden) syncSelectionDraft(true);
  });
});
reading.addEventListener("keyup", () => {
  if (contextMenu.hidden) syncSelectionDraft(true);
});

selectionActions.addEventListener("pointerdown", event => {
  if (event.pointerType === "mouse") event.preventDefault();
});

function buildHighlightSegments(localEntries, wereadEntries) {
  const points = new Set();
  for (const item of localEntries) { points.add(item.start); points.add(item.end); }
  for (const item of wereadEntries) { points.add(item.start); points.add(item.end); }
  const sorted = [...points].sort((a, b) => a - b);
  const segments = [];
  for (let i = 0; i + 1 < sorted.length; i++) {
    const start = sorted[i];
    const end = sorted[i + 1];
    if (end <= start) continue;
    const locals = localEntries.filter(item => item.start <= start && item.end >= end);
    const wereads = wereadEntries.filter(item => item.start <= start && item.end >= end);
    if (!locals.length && !wereads.length) continue;
    let hotCountEnd = 0;
    for (const w of wereads) {
      if (w.end === end && w.totalCount > hotCountEnd) hotCountEnd = w.totalCount;
    }
    segments.push({
      start,
      end,
      localIds: locals.map(item => item.id),
      hasThought: locals.some(item => Boolean(item.thought)),
      thoughtEnd: locals.some(item => Boolean(item.thought) && item.end === end),
      wereadIds: wereads.map(item => item.id),
      hotCountEnd,
    });
  }
  return segments;
}

function paintAnnotations() {
  for (const mark of content.querySelectorAll("mark.reader-mark, mark.weread-mark")) {
    mark.replaceWith(...mark.childNodes);
  }
  content.normalize();
  if (!book) return;

  const chapterText = content.textContent;
  const localEntries = annotations
    .filter(note => note.book === book.identity && note.chapter === chapterIndex &&
      chapterText.slice(note.start, note.start + note.quote.length) === note.quote)
    .map(note => ({
      id: note.id,
      start: note.start,
      end: note.start + note.quote.length,
      thought: note.thought,
    }));

  const wereadEntries = wereadActive ? currentWeReadMatches : [];
  const segments = buildHighlightSegments(localEntries, wereadEntries);
  if (!segments.length) return;

  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  for (let node; (node = walker.nextNode());) textNodes.push(node);

  let passed = 0;
  let segIdx = 0;
  for (const node of textNodes) {
    const cursor = passed;
    passed += node.length;
    while (segIdx < segments.length && segments[segIdx].end <= cursor) segIdx++;
    if (segIdx >= segments.length) break;
    let consumed = 0;
    const fragment = document.createDocumentFragment();
    for (let i = segIdx; i < segments.length && segments[i].start < passed; i++) {
      const seg = segments[i];
      const a = Math.max(0, seg.start - cursor);
      const b = Math.min(node.length, seg.end - cursor);
      if (b <= a) continue;
      if (a > consumed) fragment.append(node.data.slice(consumed, a));
      const classes = [];
      if (seg.localIds.length) classes.push("reader-mark");
      if (seg.hasThought) classes.push("has-thought");
      if (seg.wereadIds.length) classes.push("weread-mark");
      const mark = make("mark", node.data.slice(a, b), classes.join(" "));
      if (seg.localIds.length) mark.dataset.localIds = seg.localIds.join(",");
      if (seg.wereadIds.length) mark.dataset.wereadIds = seg.wereadIds.join(",");
      const isSegTail = cursor + b === seg.end;
      if (isSegTail && seg.thoughtEnd) mark.dataset.thoughtDot = "1";
      if (isSegTail && seg.hotCountEnd > 0 && config.wereadShowCount) {
        mark.dataset.hotCount = formatHotCount(seg.hotCountEnd);
      }
      fragment.append(mark);
      consumed = b;
    }
    if (consumed) {
      if (consumed < node.length) fragment.append(node.data.slice(consumed));
      node.replaceWith(fragment);
    }
  }
}

async function writeNote(note) {
  await rpc("put-note", { value: note });
  annotations = [...annotations.filter(item => item.id !== note.id), note];
  selectionDraft = undefined;
  selectionRangeRef = undefined;
  selectionActions.hidden = true;
  document.getSelection()?.removeAllRanges();
  paintAnnotations();
}

function editThought(note, after) {
  const body = openPanel("划线笔记");
  const excerpt = make("blockquote", note.quote, "editor-quote");
  const label = make("label", "想法（可选）");
  label.htmlFor = "thought";
  const input = make("textarea", "", "note-input");
  input.id = "thought";
  input.maxLength = 4000;
  input.value = note.thought;
  const save = make("button", "保存", "primary");
  const notice = make("p", "", "hint");
  notice.setAttribute("role", "status");
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      await writeNote({ ...note, thought: input.value.trim() });
      after();
    } catch (error) {
      notice.textContent = "无法保存：" + error.message;
      save.disabled = false;
    }
  });
  body.append(excerpt, label, input, save, notice);
  input.focus();
}

byId("mark-selection").addEventListener("click", () => { void markCurrentSelection(); });

byId("write-selection").addEventListener("click", () => writeCurrentSelection());

async function gotoAnnotation(note, status) {
  if (!book || book.identity !== note.book) {
    const item = shelf.find(entry => entry.identity === note.book || entry.id === note.shelfId) ||
      shelf.find(entry => entry.name === note.fileName && entry.size === note.size);
    if (!item) { status.textContent = "先通过书架打开原书，再定位这条记录。"; return; }
    if (loading) return;
    loading = true;
    try {
      const bytes = await readShelfBook(item);
      if (bookIdentity(bytes) !== note.book) { status.textContent = "书架中的文件与划线来源不同。请打开原书。"; return; }
      loadBook(item.name, bytes, item.id);
    } catch (error) { status.textContent = error.message; return; }
    finally { loading = false; }
  }
  selectMatch(note.chapter, note.start, note.quote.length);
}

function renderMyNotesTab(controls, list) {
  const filter = make("select");
  filter.setAttribute("aria-label", "按书籍筛选");
  filter.add(new Option("全部书籍", ""));
  const groups = new Map();
  for (const note of [...annotations].sort((a, b) => b.created - a.created)) {
    if (!groups.has(note.book)) {
      groups.set(note.book, []);
      filter.add(new Option(note.title, note.book));
    }
    groups.get(note.book).push(note);
  }
  const status = make("p", "", "hint");
  status.setAttribute("role", "status");
  filter.className = "notes-filter";
  function render() {
    list.replaceChildren();
    status.textContent = groups.size ? "" : "选中正文即可划线或写想法。";
    for (const [id, notes] of groups) {
      if (filter.value && filter.value !== id) continue;
      const group = make("section", "", "note-group");
      group.append(make("h3", notes[0].title));
      for (const note of notes) {
        const entry = make("article", "", "note-entry");
        entry.append(make("blockquote", note.quote));
        if (note.thought) entry.append(make("p", note.thought));
        const actions = make("div", "", "note-actions");
        const jump = make("button", "定位 · " + note.chapterTitle);
        const edit = make("button", note.thought ? "编辑想法" : "写想法");
        const remove = make("button", "删除");
        jump.addEventListener("click", () => gotoAnnotation(note, status));
        edit.addEventListener("click", () => editThought(note, () => showAnnotations("mine")));
        remove.addEventListener("click", async () => {
          remove.disabled = true;
          try {
            await rpc("remove-note", { note: note.id });
            annotations = annotations.filter(item => item.id !== note.id);
            paintAnnotations();
            if (list.isConnected) {
              const remaining = groups.get(id).filter(item => item.id !== note.id);
              if (remaining.length) groups.set(id, remaining);
              else {
                groups.delete(id);
                [...filter.options].find(option => option.value === id)?.remove();
              }
              render();
            }
          } catch (error) { status.textContent = error.message; remove.disabled = false; }
        });
        actions.append(jump, edit, remove);
        entry.append(actions);
        group.append(entry);
      }
      list.append(group);
    }
  }
  filter.addEventListener("change", render);
  controls.append(filter, status);
  render();
}

function renderWeReadHotTab(controls, list) {
  const status = make("p", "", "hint");
  status.setAttribute("role", "status");
  if (!book) {
    status.textContent = "请先从书架打开一本书。";
    controls.append(status);
    return;
  }
  const bind = currentWeReadBind();
  const bar = make("div", "", "note-actions");
  if (!bind) {
    status.textContent = "当前书籍尚未绑定微信读书书目（免登录可查看全书热门划线）。";
    const bindBtn = make("button", "搜索并绑定微信读书", "primary");
    bindBtn.addEventListener("click", openWeReadBindPanel);
    bar.append(bindBtn);
    controls.append(status, bar);
    return;
  }
  const toggleBtn = make("button", wereadActive ? "关闭正文叠加" : "开启正文叠加", wereadActive ? "" : "primary");
  const changeBtn = make("button", "管理绑定");
  toggleBtn.addEventListener("click", async () => {
    await toggleWeReadMode();
    showAnnotations("hot");
  });
  changeBtn.addEventListener("click", openWeReadBindPanel);
  bar.append(toggleBtn, changeBtn);
  controls.append(status, bar);

  status.textContent = `已绑定「${bind.title}」，正在读取热门划线…`;
  void ensureWeReadBestMarks(bind.bookId).then(data => {
    if (!list.isConnected) return;
    list.replaceChildren();
    const chapterHits = matchWeReadMarksForChapter(content.textContent, book.chapters[chapterIndex]?.title, data);
    const items = data?.items ?? [];
    status.textContent = `全书 ${items.length} 条热门划线 · 本章命中 ${chapterHits.length} 处`;
    if (chapterHits.length) {
      const chapGroup = make("section", "", "note-group");
      chapGroup.append(make("h3", "本章热门划线"));
      for (const hit of chapterHits) {
        const entry = make("article", "", "note-entry");
        entry.append(make("blockquote", hit.markText || hit.quote));
        const actions = make("div", "", "note-actions");
        const jump = make("button", `定位 · ${hit.totalCount || 1} 人划过`);
        const saveBtn = make("button", "收藏为我的划线");
        jump.addEventListener("click", () => selectMatch(chapterIndex, hit.start, hit.end - hit.start));
        saveBtn.addEventListener("click", async () => {
          saveBtn.disabled = true;
          try { await saveWeReadMarkAsLocal(hit); saveBtn.textContent = "已收藏"; }
          catch (error) { status.textContent = error.message; saveBtn.disabled = false; }
        });
        actions.append(jump, saveBtn);
        entry.append(actions);
        chapGroup.append(entry);
      }
      list.append(chapGroup);
    }
    const topGroup = make("section", "", "note-group");
    topGroup.append(make("h3", "全书 Top 热门划线"));
    for (const item of items.slice(0, 30)) {
      const entry = make("article", "", "note-entry");
      entry.append(make("blockquote", item.markText));
      entry.append(make("p", `${item.totalCount || 1} 人划过`, "hint"));
      topGroup.append(entry);
    }
    list.append(topGroup);
  }).catch(error => {
    if (!status.isConnected) return;
    status.textContent = isPermissionDeniedError(error)
      ? "未授予 net:weread.qq.com 权限。"
      : "加载失败：" + error.message;
    if (isPermissionDeniedError(error)) renderPermissionButton(controls, status);
  });
}

function renderWeReadReviewsTab(controls, list) {
  const status = make("p", "", "hint");
  status.setAttribute("role", "status");
  if (!book) {
    status.textContent = "请先从书架打开一本书。";
    controls.append(status);
    return;
  }
  const bind = currentWeReadBind();
  if (!bind) {
    status.textContent = "先绑定微信读书书目后再查看书友想法。";
    const bindBtn = make("button", "绑定微信读书", "primary");
    bindBtn.addEventListener("click", openWeReadBindPanel);
    controls.append(status, bindBtn);
    return;
  }
  if (!wereadCookieSet || wereadCookieExpired) {
    status.textContent = wereadCookieExpired
      ? "微信读书 Cookie 已过期，请重新配置。"
      : "查看书友具体想法需要配置微信读书 Cookie（安全保存在系统钥匙串）。";
    const cfgBtn = make("button", "去设置配置 Cookie", "primary");
    cfgBtn.addEventListener("click", () => openSettingsPanel("weread"));
    controls.append(status, cfgBtn);
    return;
  }
  const bar = make("div", "", "note-actions");
  const refreshBtn = make("button", "刷新想法");
  const cfgBtn = make("button", "管理 Cookie");
  refreshBtn.addEventListener("click", () => {
    wereadReviewsCache.delete(bind.bookId + ":0");
    showAnnotations("reviews");
  });
  cfgBtn.addEventListener("click", () => openSettingsPanel("weread"));
  bar.append(refreshBtn, cfgBtn);
  controls.append(status, bar);
  status.textContent = `正在加载「${bind.title}」的书友想法…`;

  void ensureWeReadReviews(bind.bookId, 0).then(res => {
    if (!list.isConnected) return;
    list.replaceChildren();
    if (res?.authRequired || res?.authExpired) {
      status.textContent = res.authExpired ? "Cookie 已过期，请重新配置。" : "尚未配置 Cookie。";
      const btn = make("button", "去设置配置 Cookie", "primary");
      btn.addEventListener("click", () => openSettingsPanel("weread"));
      list.append(btn);
      return;
    }
    const reviews = res?.reviews ?? [];
    status.textContent = reviews.length ? `已加载 ${reviews.length} 条书友想法` : "暂无可展示的书友想法。";
    appendReviewCards(list, reviews, "当前书目暂未拉取到公开书友想法。");
  }).catch(error => {
    if (!status.isConnected) return;
    status.textContent = isPermissionDeniedError(error)
      ? "未授予 net:weread.qq.com 权限。"
      : "加载书友想法失败：" + error.message;
    if (isPermissionDeniedError(error)) renderPermissionButton(controls, status);
  });
}

async function showAnnotations(tab = activeNotesTab) {
  activeNotesTab = tab;
  const body = openPanel("划线和想法");
  await ready;
  if (!body.isConnected || (body.closest("dialog") && !panel.open)) return;
  body.replaceChildren();

  const tabs = make("div", "", "panel-tabs");
  tabs.setAttribute("role", "tablist");
  const controls = make("div", "", "panel-controls");
  const list = make("div", "", "panel-results");

  function switchTab(nextTab) {
    activeNotesTab = nextTab;
    for (const btn of tabs.querySelectorAll("button")) {
      btn.setAttribute("aria-selected", String(btn.dataset.tab === nextTab));
    }
    controls.replaceChildren(tabs);
    list.replaceChildren();
    if (nextTab === "mine") renderMyNotesTab(controls, list);
    else if (nextTab === "hot") renderWeReadHotTab(controls, list);
    else renderWeReadReviewsTab(controls, list);
  }

  for (const [id, label] of [["mine", "我的笔记"], ["hot", "书友热门"], ["reviews", "书友想法"]]) {
    const btn = make("button", label);
    btn.dataset.tab = id;
    btn.setAttribute("role", "tab");
    btn.setAttribute("aria-selected", String(id === activeNotesTab));
    btn.addEventListener("click", () => switchTab(id));
    tabs.append(btn);
  }

  controls.append(tabs);
  body.append(controls, list);
  switchTab(activeNotesTab);
}

toolbarAction("notes", () => showAnnotations(activeNotesTab));
void restoreLastBook();
