"use strict";

const wereadBinds = new Map();
const wereadMarksCache = new Map();
const wereadReviewsCache = new Map();
let wereadActive = false;
let wereadCookieSet = false;
let wereadCookieExpired = false;
let currentWeReadMatches = [];
let wereadLoadSeq = 0;

function initWeReadState(state) {
  wereadBinds.clear();
  for (const bind of state.wereadBinds ?? []) {
    if (bind?.book && bind?.bookId) wereadBinds.set(bind.book, bind);
  }
  wereadCookieSet = Boolean(state.wereadCookieSet);
  wereadCookieExpired = false;
  updateWeReadButton();
}

function isWeReadCookieSet() {
  return wereadCookieSet;
}

function setWeReadCookieStatus(isSet) {
  wereadCookieSet = Boolean(isSet);
  wereadCookieExpired = false;
  wereadReviewsCache.clear();
}

function currentWeReadBind() {
  return book ? wereadBinds.get(book.identity) ?? null : null;
}

function updateWeReadButton() {
  const button = byId("weread");
  if (!button) return;
  const active = Boolean(wereadActive && book);
  button.setAttribute("aria-pressed", String(active));
  const bind = currentWeReadBind();
  button.title = active
    ? (bind ? `微信读书书友模式已开启（已绑定：${bind.title}），点击关闭` : "微信读书书友模式已开启，点击关闭")
    : "切换微信读书书友划线与想法（默认关闭）";
}

function cleanBookQuery(title) {
  const base = String(title || "").replace(/\.(?:txt|epub)$/i, "");
  const stripped = base
    .replace(/[（(\[【][^()（）\[\]【】]{0,24}[）)\]】]/g, " ")
    .replace(/[《》]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const fallback = base.replace(/[《》【】\[\]()（）]/g, " ").replace(/\s+/g, " ").trim();
  return (stripped || fallback).slice(0, 60);
}

function normalizeChar(ch) {
  if (/\s/u.test(ch)) return "";
  const code = ch.charCodeAt(0);
  if (code >= 0xff01 && code <= 0xff5e) {
    ch = String.fromCharCode(code - 0xfee0);
  }
  switch (ch) {
    case "“": case "”": case "‘": case "’": case "「": case "」": case "『": case "』": case "'":
      return "\"";
    case "—": case "–": case "―": case "－":
      return "-";
    case "…": case "·": case "・":
      return ".";
    case "，": return ",";
    case "。": return ".";
    case "！": return "!";
    case "？": return "?";
    case "：": return ":";
    case "；": return ";";
    case "（": return "(";
    case "）": return ")";
    case "、": return ",";
    default: return ch.toLowerCase();
  }
}

function normalizeWithMap(text) {
  const chars = [];
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const mapped = normalizeChar(text[i]);
    if (!mapped) continue;
    chars.push(mapped);
    map.push(i);
  }
  return { norm: chars.join(""), map };
}

function normalizeText(text) {
  let out = "";
  for (let i = 0; i < text.length; i++) out += normalizeChar(text[i]);
  return out;
}

function titlesLookSimilar(a, b) {
  const na = normalizeText(a || "");
  const nb = normalizeText(b || "");
  if (!na || !nb) return false;
  return na === nb || na.includes(nb) || nb.includes(na);
}

function matchWeReadMarksForChapter(chapterText, chapterTitle, data, maxCount = 60) {
  if (!chapterText || !data?.items?.length) return [];
  const { norm, map } = normalizeWithMap(chapterText);
  if (!norm) return [];

  const matchedChapterUids = new Set();
  for (const ch of data.chapters ?? []) {
    if (titlesLookSimilar(chapterTitle, ch.title)) matchedChapterUids.add(ch.chapterUid);
  }

  const ordered = [...data.items].sort((a, b) => {
    const aSame = matchedChapterUids.has(a.chapterUid) ? 1 : 0;
    const bSame = matchedChapterUids.has(b.chapterUid) ? 1 : 0;
    if (aSame !== bSame) return bSame - aSame;
    return (b.totalCount || 0) - (a.totalCount || 0);
  });

  const hits = [];
  const seenSpan = new Set();
  for (const item of ordered) {
    if (hits.length >= maxCount) break;
    const normQuote = normalizeText(item.markText || "");
    if (normQuote.length < 4) continue;

    let normStart = norm.indexOf(normQuote);
    let normEnd = normStart >= 0 ? normStart + normQuote.length : -1;

    // Anchor fallback for long passages with minor punctuation/OCR differences.
    if (normStart < 0 && normQuote.length >= 16) {
      for (const anchorLen of [10, 6]) {
        const head = normQuote.slice(0, anchorLen);
        const tail = normQuote.slice(-anchorLen);
        const hIdx = norm.indexOf(head);
        if (hIdx < 0) continue;
        const minSpan = Math.max(anchorLen * 2, Math.round(normQuote.length * 0.7));
        const maxSpan = Math.round(normQuote.length * 1.35) + 24;
        const tIdx = norm.indexOf(tail, hIdx + anchorLen);
        if (tIdx >= 0) {
          const span = tIdx + tail.length - hIdx;
          if (span >= minSpan && span <= maxSpan) {
            normStart = hIdx;
            normEnd = tIdx + tail.length;
            break;
          }
        }
      }
    }

    if (normStart < 0 || normEnd <= normStart || normEnd > map.length) continue;
    const rawStart = map[normStart];
    const rawEnd = map[normEnd - 1] + 1;
    const spanKey = rawStart + ":" + rawEnd;
    if (seenSpan.has(spanKey)) continue;
    seenSpan.add(spanKey);

    hits.push({
      id: item.bookmarkId || ("wr_" + hits.length + "_" + rawStart),
      start: rawStart,
      end: rawEnd,
      quote: chapterText.slice(rawStart, rawEnd),
      markText: item.markText,
      totalCount: item.totalCount || 0,
      chapterUid: item.chapterUid || 0,
      range: item.range || "",
    });
  }
  return hits;
}

function parseRangeBounds(range) {
  const m = String(range || "").match(/^(\d+)-(\d+)$/);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function findReviewsForMark(mark, reviews) {
  if (!reviews?.length) return { exact: [], chapter: [] };
  const exact = [];
  const chapter = [];
  const markBounds = parseRangeBounds(mark.range);
  const normMark = normalizeText(mark.markText || mark.quote || "");

  for (const rev of reviews) {
    if (!rev.content) continue;
    let isExact = false;
    if (mark.chapterUid && rev.chapterUid === mark.chapterUid && markBounds) {
      const rb = parseRangeBounds(rev.range);
      if (rb && rb[0] <= markBounds[1] && rb[1] >= markBounds[0]) isExact = true;
    }
    if (!isExact && normMark.length >= 6 && rev.abstract) {
      const normAbs = normalizeText(rev.abstract);
      if (normAbs.length >= 6 && (normAbs.includes(normMark) || normMark.includes(normAbs))) {
        isExact = true;
      }
    }
    if (isExact) exact.push(rev);
    else if (!mark.chapterUid || !rev.chapterUid || rev.chapterUid === mark.chapterUid) chapter.push(rev);
  }
  return { exact, chapter: chapter.slice(0, 8) };
}

async function ensureWeReadBestMarks(bookId, force = false) {
  if (!force && wereadMarksCache.has(bookId)) return wereadMarksCache.get(bookId);
  const data = await rpc("weread-bestmarks", { bookId, force });
  wereadMarksCache.set(bookId, data);
  return data;
}

async function ensureWeReadReviews(bookId, chapterUid = 0, force = false) {
  const key = bookId + ":" + (chapterUid || 0);
  if (!force && wereadReviewsCache.has(key)) return wereadReviewsCache.get(key);
  const data = await rpc("weread-reviews", {
    bookId,
    chapterUid: chapterUid || undefined,
    maxIdx: 0,
  });
  if (data?.authExpired) wereadCookieExpired = true;
  if (data?.authRequired) wereadCookieSet = false;
  wereadReviewsCache.set(key, data);
  return data;
}

function isWeReadContextCurrent(activeIdentity, activeChapter, expectedBookId, seq) {
  return Boolean(
    wereadActive &&
    book &&
    book.identity === activeIdentity &&
    chapterIndex === activeChapter &&
    currentWeReadBind()?.bookId === expectedBookId &&
    seq === wereadLoadSeq
  );
}

function onBookLoadedForWeRead() {
  wereadLoadSeq++;
  currentWeReadMatches = [];
  updateWeReadButton();
}

function syncWeReadForChapter() {
  const seq = ++wereadLoadSeq;
  currentWeReadMatches = [];
  if (!wereadActive || !book) return;
  const bind = currentWeReadBind();
  if (!bind) return;
  const cached = wereadMarksCache.get(bind.bookId);
  if (cached) {
    currentWeReadMatches = matchWeReadMarksForChapter(
      content.textContent,
      book.chapters[chapterIndex]?.title,
      cached,
    );
    return;
  }
  const activeIdentity = book.identity;
  const activeChapter = chapterIndex;
  const expectedBookId = bind.bookId;
  void ensureWeReadBestMarks(expectedBookId).then(data => {
    if (!isWeReadContextCurrent(activeIdentity, activeChapter, expectedBookId, seq)) return;
    currentWeReadMatches = matchWeReadMarksForChapter(
      content.textContent,
      book.chapters[chapterIndex]?.title,
      data,
    );
    paintAnnotations();
  }).catch(error => {
    if (!isWeReadContextCurrent(activeIdentity, activeChapter, expectedBookId, seq)) return;
    showStatus(isPermissionDeniedError(error)
      ? "未授予微信读书联网权限，请在设置中打开权限设置开启 net:weread.qq.com。"
      : "拉取微信读书热门划线失败：" + error.message);
  });
}

function renderPermissionButton(container, statusEl) {
  const btn = make("button", "打开 OpenIDEA 权限设置", "primary");
  btn.addEventListener("click", () => {
    void rpc("open-permissions").catch(error => {
      if (statusEl) statusEl.textContent = "请在 OpenIDEA「设置 → 插件 → MoYu Reader」中授予权限：" + error.message;
    });
  });
  container.append(btn);
}

function openWeReadBindPanel() {
  if (!book) return;
  const body = openPanel("微信读书");
  const activeBook = book;
  const bind = currentWeReadBind();

  const controls = make("div", "", "panel-controls");
  const status = make("p", "", "hint");
  status.setAttribute("role", "status");

  if (bind) {
    const boundCard = make("div", "", "weread-bind-card");
    const meta = make("div", "", "book-details");
    meta.append(make("strong", "已绑定：" + bind.title), make("small", bind.author || "微信读书书目"));
    const actions = make("div", "", "note-actions");
    const refreshBtn = make("button", "刷新热门划线");
    const unbindBtn = make("button", "解除绑定");
    const cookieBtn = make("button", wereadCookieSet && !wereadCookieExpired ? "管理 Cookie" : "配置 Cookie 看想法");
    refreshBtn.addEventListener("click", async () => {
      refreshBtn.disabled = true;
      status.textContent = "正在刷新热门划线…";
      const activeIdentity = activeBook.identity;
      const activeChapter = chapterIndex;
      const expectedBookId = bind.bookId;
      const seq = ++wereadLoadSeq;
      try {
        const data = await ensureWeReadBestMarks(expectedBookId, true);
        if (isWeReadContextCurrent(activeIdentity, activeChapter, expectedBookId, seq)) {
          currentWeReadMatches = matchWeReadMarksForChapter(content.textContent, book.chapters[chapterIndex]?.title, data);
          paintAnnotations();
          status.textContent = `已刷新：全书 ${data.items?.length ?? 0} 条热门划线，本章匹配 ${currentWeReadMatches.length} 处。`;
        } else {
          status.textContent = `已刷新缓存：全书 ${data.items?.length ?? 0} 条热门划线。`;
        }
      } catch (error) {
        status.textContent = isPermissionDeniedError(error) ? "未授予 net:weread.qq.com 权限。" : error.message;
        if (isPermissionDeniedError(error)) renderPermissionButton(controls, status);
      } finally { refreshBtn.disabled = false; }
    });
    unbindBtn.addEventListener("click", async () => {
      unbindBtn.disabled = true;
      try {
        await rpc("weread-bind", { book: activeBook.identity, value: null });
        wereadBinds.delete(activeBook.identity);
        if (book?.identity === activeBook.identity) {
          wereadLoadSeq++;
          currentWeReadMatches = [];
          updateWeReadButton();
          paintAnnotations();
        }
        openWeReadBindPanel();
      } catch (error) {
        status.textContent = error.message;
        unbindBtn.disabled = false;
      }
    });
    cookieBtn.addEventListener("click", () => openSettingsPanel("weread"));
    actions.append(refreshBtn, unbindBtn, cookieBtn);
    boundCard.append(meta, actions);
    controls.append(boundCard);
  }

  const form = make("div", "", "search-form");
  const input = make("input");
  input.type = "search";
  input.value = cleanBookQuery(activeBook.title);
  input.placeholder = "输入书名搜索微信读书";
  input.setAttribute("aria-label", "微信读书书名关键词");
  const searchBtn = make("button", "搜书", "primary");
  form.append(input, searchBtn);

  const permHolder = make("div", "", "note-actions");
  const list = make("div", "", "dialog-list panel-results");
  controls.append(form, status, permHolder);
  body.append(controls, list);

  async function runSearch() {
    const keyword = input.value.trim();
    if (!keyword) { status.textContent = "请输入书名关键词。"; input.focus(); return; }
    list.replaceChildren();
    permHolder.replaceChildren();
    status.textContent = "正在搜索微信读书…";
    searchBtn.disabled = true;
    try {
      const res = await rpc("weread-search", { keyword });
      const books = res?.books ?? [];
      if (!books.length) {
        status.textContent = "未找到匹配书目，可尝试精简书名重新搜索。";
        return;
      }
      status.textContent = `找到 ${books.length} 本，选择对应书目即可叠加热门划线（免登录）。`;
      for (const item of books) {
        const card = make("button", "", "search-result");
        card.append(
          make("strong", item.title + (item.author ? " · " + item.author : "")),
          make("span", item.intro || "点击绑定该书目", "result-snippet"),
        );
        if (bind?.bookId === item.bookId) card.setAttribute("aria-current", "true");
        card.addEventListener("click", async () => {
          card.disabled = true;
          status.textContent = "正在绑定并加载热门划线…";
          const nextBind = {
            book: activeBook.identity,
            bookId: item.bookId,
            title: item.title,
            author: item.author || "",
          };
          try {
            await rpc("weread-bind", { book: activeBook.identity, value: nextBind });
            wereadBinds.set(activeBook.identity, nextBind);
            if (book?.identity !== activeBook.identity) {
              status.textContent = `已为「${activeBook.title}」绑定「${item.title}」。`;
              if (panel.open) panel.close();
              return;
            }
            wereadActive = true;
            updateWeReadButton();
            const activeChapter = chapterIndex;
            const seq = ++wereadLoadSeq;
            const marksData = await ensureWeReadBestMarks(item.bookId);
            if (!isWeReadContextCurrent(activeBook.identity, activeChapter, item.bookId, seq)) return;
            currentWeReadMatches = matchWeReadMarksForChapter(
              content.textContent,
              book.chapters[chapterIndex]?.title,
              marksData,
            );
            paintAnnotations();
            status.textContent = `已绑定「${item.title}」，全书 ${marksData.items?.length ?? 0} 条热门划线，本章命中 ${currentWeReadMatches.length} 处。`;
            if (panel.open) panel.close();
          } catch (error) {
            status.textContent = "绑定或拉取失败：" + error.message;
            card.disabled = false;
          }
        });
        list.append(card);
      }
    } catch (error) {
      if (isPermissionDeniedError(error)) {
        status.textContent = "尚未授予 net:weread.qq.com 权限，授权后即可使用微信读书书友模式。";
        renderPermissionButton(permHolder, status);
      } else {
        status.textContent = "搜索失败：" + error.message;
      }
    } finally { searchBtn.disabled = false; }
  }

  searchBtn.addEventListener("click", runSearch);
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    void runSearch();
  });

  if (!bind && input.value) void runSearch();
}

async function toggleWeReadMode() {
  if (!book) return;
  await ready;
  if (!book) return;
  if (wereadActive) {
    wereadLoadSeq++;
    wereadActive = false;
    currentWeReadMatches = [];
    if (typeof hideMarkPopover === "function") hideMarkPopover();
    updateWeReadButton();
    paintAnnotations();
    showStatus("已切换回纯本地阅读模式。");
    return;
  }
  const bind = currentWeReadBind();
  if (!bind) {
    openWeReadBindPanel();
    return;
  }
  const activeIdentity = book.identity;
  const activeChapter = chapterIndex;
  const expectedBookId = bind.bookId;
  const seq = ++wereadLoadSeq;
  wereadActive = true;
  updateWeReadButton();
  showStatus(`正在加载「${bind.title}」微信读书热门划线…`);
  try {
    const data = await ensureWeReadBestMarks(expectedBookId);
    if (!isWeReadContextCurrent(activeIdentity, activeChapter, expectedBookId, seq)) return;
    currentWeReadMatches = matchWeReadMarksForChapter(
      content.textContent,
      book.chapters[chapterIndex]?.title,
      data,
    );
    paintAnnotations();
    showStatus(`微信读书书友模式已开启：本章匹配 ${currentWeReadMatches.length} 处热门划线。`);
  } catch (error) {
    if (!isWeReadContextCurrent(activeIdentity, activeChapter, expectedBookId, seq)) return;
    wereadActive = false;
    updateWeReadButton();
    showStatus(isPermissionDeniedError(error)
      ? "未授予 net:weread.qq.com 权限，请点击设置中的「打开权限设置」授权。"
      : "开启微信读书模式失败：" + error.message);
  }
}

toolbarAction("weread", toggleWeReadMode);

window.WeReadAlign = {
  normalizeWithMap,
  normalizeText,
  matchWeReadMarksForChapter,
  findReviewsForMark,
  cleanBookQuery,
};
