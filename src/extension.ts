import * as vscode from "vscode";
import * as fs from "fs/promises";
import * as path from "path";

const VIEW_ID = "moyu-reader.view";
const SECRET_KEY = "moyu-reader.weread-cookie";
const WEREAD_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const WEREAD_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const MAX_BOOK_BYTES = 64 * 1024 * 1024;

type JsonObject = Record<string, unknown>;

function isEntryId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-fA-F]{24}$/.test(value);
}

function assertEntryId(value: unknown): string {
  if (!isEntryId(value)) throw new Error("Invalid entry ID");
  return value;
}

function assertWeReadBookId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new Error("Invalid WeRead bookId");
  }
  return value;
}

function truncateChars(text: string, maxChars: number): string {
  return Array.from(text).slice(0, maxChars).join("");
}

class ReaderStore {
  private readonly root: string;
  private readonly booksDir: string;
  private readonly cacheDir: string;
  private readyPromise?: Promise<void>;

  constructor(root: string) {
    this.root = root;
    this.booksDir = path.join(root, "books");
    this.cacheDir = path.join(root, "weread-cache");
  }

  private async ensureDirs(): Promise<void> {
    if (!this.readyPromise) {
      this.readyPromise = (async () => {
        await fs.mkdir(this.root, { recursive: true });
        await fs.mkdir(this.booksDir, { recursive: true });
        await fs.mkdir(this.cacheDir, { recursive: true });
      })();
    }
    await this.readyPromise;
  }

  private async readJson<T>(filePath: string, fallback: T): Promise<T> {
    try {
      const raw = await fs.readFile(filePath, "utf8");
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private async writeJson(filePath: string, value: unknown): Promise<void> {
    await this.ensureDirs();
    const tmp = `${filePath}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(value), "utf8");
    await fs.rename(tmp, filePath);
  }

  private stateFile(name: string): string {
    return path.join(this.root, `${name}.json`);
  }

  async getSettings(): Promise<unknown> {
    return this.readJson<unknown>(this.stateFile("settings"), null);
  }

  async setSettings(value: unknown): Promise<void> {
    const encoded = JSON.stringify(value);
    if (encoded.length > 4096) throw new Error("Settings exceed 4 KiB");
    await this.writeJson(this.stateFile("settings"), value);
  }

  async getMap(name: string): Promise<Record<string, JsonObject>> {
    return this.readJson<Record<string, JsonObject>>(this.stateFile(name), {});
  }

  async setMap(name: string, data: Record<string, JsonObject>): Promise<void> {
    await this.writeJson(this.stateFile(name), data);
  }

  async putPart(bookId: string, part: number, base64: string): Promise<void> {
    await this.ensureDirs();
    const dir = path.join(this.booksDir, bookId);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, `part-${part}.b64`), base64, "utf8");
  }

  async getPart(bookId: string, part: number): Promise<string> {
    const filePath = path.join(this.booksDir, bookId, `part-${part}.b64`);
    try {
      return await fs.readFile(filePath, "utf8");
    } catch {
      throw new Error("Missing book data");
    }
  }

  async removeBookFiles(bookId: string): Promise<void> {
    await fs.rm(path.join(this.booksDir, bookId), { recursive: true, force: true });
  }

  async getWeReadCache(bookId: string): Promise<JsonObject | null> {
    return this.readJson<JsonObject | null>(path.join(this.cacheDir, `${bookId}.json`), null);
  }

  async setWeReadCache(bookId: string, payload: JsonObject): Promise<void> {
    try {
      await this.writeJson(path.join(this.cacheDir, `${bookId}.json`), payload);
    } catch {
      // Cache write failure should not interrupt online display.
    }
  }
}

async function wereadGet(url: string, cookie?: string): Promise<JsonObject> {
  const headers: Record<string, string> = {
    "User-Agent": WEREAD_USER_AGENT,
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "Referer": "https://weread.qq.com/",
  };
  if (cookie) headers["Cookie"] = cookie;

  const response = await fetch(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(12_000),
  });
  if (response.status === 401 || response.status === 403) {
    return { errCode: -2010 };
  }
  if (!response.ok) {
    throw new Error(`微信读书请求失败（HTTP ${response.status}）`);
  }
  const text = await response.text();
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? (parsed as JsonObject) : {};
  } catch {
    throw new Error("微信读书返回了无法解析的数据。");
  }
}

function isWeReadAuthError(data: JsonObject): boolean {
  const code = typeof data.errCode === "number"
    ? data.errCode
    : typeof data.errcode === "number"
      ? data.errcode
      : null;
  if (code === -2010 || code === -2012 || code === -2013) return true;
  return Object.keys(data).length === 0;
}

class MoYuReaderProvider implements vscode.WebviewViewProvider {
  private view?: vscode.WebviewView;
  private readonly store: ReaderStore;

  constructor(private readonly context: vscode.ExtensionContext) {
    this.store = new ReaderStore(context.globalStorageUri.fsPath);
  }

  public toggleBoss(): void {
    this.postHostMessage({ event: "boss-toggle" });
  }

  private postHostMessage(payload: unknown): void {
    if (!this.view) return;
    void this.view.webview.postMessage({
      type: "host-message",
      text: JSON.stringify(payload),
    });
  }

  public async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    this.view = webviewView;
    const webRoot = vscode.Uri.joinPath(this.context.extensionUri, "web");
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [webRoot],
    };

    webviewView.onDidDispose(() => {
      if (this.view === webviewView) this.view = undefined;
    });

    webviewView.webview.onDidReceiveMessage(async (msg: unknown) => {
      if (!msg || typeof msg !== "object") return;
      const packet = msg as Record<string, unknown>;
      if (packet.type === "open-file") {
        await this.handleOpenFile(webviewView.webview, Number(packet.reqId));
        return;
      }
      if (packet.type === "rpc" && typeof packet.text === "string") {
        await this.handleRpc(packet.text);
      }
    });

    webviewView.webview.html = await this.buildHtml(webviewView.webview, webRoot);
  }

  private async buildHtml(webview: vscode.Webview, webRoot: vscode.Uri): Promise<string> {
    const htmlPath = path.join(webRoot.fsPath, "index.html");
    let html = await fs.readFile(htmlPath, "utf8");
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `script-src ${webview.cspSource}`,
      `img-src ${webview.cspSource} data: blob:`,
      `font-src ${webview.cspSource} data:`,
    ].join("; ");

    html = html.replace(
      "<head>",
      `<head>\n  <meta http-equiv="Content-Security-Policy" content="${csp}">`,
    );
    html = html.replace(/(href|src)="\.\/([^"]+)"/g, (_match, attr: string, rel: string) => {
      const uri = webview.asWebviewUri(vscode.Uri.joinPath(webRoot, ...rel.split("/")));
      return `${attr}="${uri.toString()}"`;
    });
    return html;
  }

  private async handleOpenFile(webview: vscode.Webview, reqId: number): Promise<void> {
    try {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        openLabel: "打开书籍",
        filters: { "电子书": ["txt", "epub"] },
      });
      if (!picked || !picked.length) {
        await webview.postMessage({ type: "open-file-result", reqId, file: null });
        return;
      }
      const fileUri = picked[0];
      const stat = await fs.stat(fileUri.fsPath);
      if (stat.size > MAX_BOOK_BYTES) {
        throw new Error("单本电子书大小上限为 64 MiB。");
      }
      const bytes = await fs.readFile(fileUri.fsPath);
      await webview.postMessage({
        type: "open-file-result",
        reqId,
        file: {
          name: path.basename(fileUri.fsPath),
          base64: bytes.toString("base64"),
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await webview.postMessage({ type: "open-file-result", reqId, error: message });
    }
  }

  private async handleRpc(rawText: string): Promise<void> {
    let request: JsonObject;
    try {
      request = JSON.parse(rawText) as JsonObject;
    } catch {
      return;
    }
    const id = request.id;
    if (typeof id !== "number") return;
    try {
      const value = await this.process(request);
      this.postHostMessage({ id, value });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.postHostMessage({ id, error: message });
    }
  }

  private async process(request: JsonObject): Promise<unknown> {
    const op = typeof request.op === "string" ? request.op : "";
    switch (op) {
      case "init": {
        const [settings, shelfMap, notesMap, posMap, bindsMap, secretVal] = await Promise.all([
          this.store.getSettings(),
          this.store.getMap("shelf"),
          this.store.getMap("notes"),
          this.store.getMap("positions"),
          this.store.getMap("weread-binds"),
          this.context.secrets.get(SECRET_KEY),
        ]);
        return {
          settings,
          shelf: Object.values(shelfMap),
          notes: Object.values(notesMap),
          positions: Object.values(posMap),
          wereadBinds: Object.values(bindsMap),
          wereadCookieSet: Boolean(secretVal && secretVal.trim()),
        };
      }

      case "put-position": {
        const position = (request.value ?? {}) as JsonObject;
        const id = assertEntryId(position.book);
        const at = typeof position.at === "number" ? position.at : NaN;
        if (!Number.isFinite(at)) throw new Error("Invalid reading timestamp");
        const shelfMap = await this.store.getMap("shelf");
        if (!Object.prototype.hasOwnProperty.call(shelfMap, id)) return null;
        const posMap = await this.store.getMap("positions");
        const savedAt = typeof posMap[id]?.at === "number" ? (posMap[id].at as number) : 0;
        if (savedAt > at) return null;
        if (JSON.stringify(position).length > 4096) throw new Error("Invalid reading position");
        posMap[id] = position;
        await this.store.setMap("positions", posMap);
        return null;
      }

      case "put-note": {
        const note = (request.value ?? {}) as JsonObject;
        const id = assertEntryId(note.id);
        assertEntryId(note.book);
        if (JSON.stringify(note).length > 32768) throw new Error("Note exceeds 32 KiB");
        const notesMap = await this.store.getMap("notes");
        notesMap[id] = note;
        await this.store.setMap("notes", notesMap);
        return null;
      }

      case "remove-note": {
        const id = assertEntryId(request.note);
        const notesMap = await this.store.getMap("notes");
        delete notesMap[id];
        await this.store.setMap("notes", notesMap);
        return null;
      }

      case "settings": {
        await this.store.setSettings(request.value ?? {});
        return null;
      }

      case "put-part":
      case "get-part": {
        const id = assertEntryId(request.book);
        const part = typeof request.part === "number" && Number.isInteger(request.part) && request.part >= 0 && request.part < 128
          ? request.part
          : -1;
        if (part < 0) throw new Error("Invalid book part");
        if (op === "get-part") {
          return this.store.getPart(id, part);
        }
        const value = request.value;
        if (typeof value !== "string" || value.length > 700_000) throw new Error("Invalid book data");
        await this.store.putPart(id, part, value);
        return null;
      }

      case "commit-book": {
        const id = assertEntryId(request.book);
        const value = (request.value ?? {}) as JsonObject;
        if (JSON.stringify(value).length > 4096) throw new Error("Invalid book description");
        const shelfMap = await this.store.getMap("shelf");
        shelfMap[id] = value;
        await this.store.setMap("shelf", shelfMap);
        return null;
      }

      case "remove-book": {
        const id = assertEntryId(request.book);
        const [shelfMap, posMap] = await Promise.all([
          this.store.getMap("shelf"),
          this.store.getMap("positions"),
        ]);
        delete shelfMap[id];
        delete posMap[id];
        await Promise.all([
          this.store.setMap("shelf", shelfMap),
          this.store.setMap("positions", posMap),
          this.store.removeBookFiles(id),
        ]);
        return null;
      }

      case "weread-search":
        return this.wereadSearch(request);

      case "weread-bind": {
        const book = assertEntryId(request.book);
        const bindsMap = await this.store.getMap("weread-binds");
        const value = request.value as JsonObject | null | undefined;
        if (!value || typeof value.bookId !== "string" || !value.bookId) {
          delete bindsMap[book];
          await this.store.setMap("weread-binds", bindsMap);
          return null;
        }
        assertWeReadBookId(value.bookId);
        if (JSON.stringify(value).length > 4096) throw new Error("Invalid WeRead binding");
        bindsMap[book] = value;
        await this.store.setMap("weread-binds", bindsMap);
        return null;
      }

      case "weread-bestmarks":
        return this.wereadBestMarks(request);

      case "weread-reviews":
        return this.wereadReviews(request);

      case "weread-secret-set": {
        const raw = typeof request.value === "string" ? request.value.trim() : "";
        const cleaned = raw.replace(/^cookie:/i, "").trim();
        if (!cleaned) {
          await this.context.secrets.delete(SECRET_KEY);
          return { set: false };
        }
        if (cleaned.length > 16_384 || /[\r\n\0]/.test(cleaned)) {
          throw new Error("Cookie 格式无效（不能包含换行或超过 16 KiB）。");
        }
        await this.context.secrets.store(SECRET_KEY, cleaned);
        return { set: true };
      }

      case "open-weread": {
        await vscode.env.openExternal(vscode.Uri.parse("https://weread.qq.com/"));
        return null;
      }

      case "open-permissions":
        return null;

      default:
        throw new Error("Unknown reader request");
    }
  }

  private async wereadSearch(request: JsonObject): Promise<JsonObject> {
    const raw = typeof request.keyword === "string" ? request.keyword.trim() : "";
    if (!raw) throw new Error("请输入搜索关键词。");
    const keyword = truncateChars(raw, 80);
    const url = `https://weread.qq.com/web/search/global?keyword=${encodeURIComponent(keyword)}&maxIdx=0&fragmentSize=120&count=12`;
    const data = await wereadGet(url);
    const books: JsonObject[] = [];
    const list = Array.isArray(data.books) ? data.books : [];
    for (const entry of list.slice(0, 12)) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as JsonObject;
      const info = obj.bookInfo && typeof obj.bookInfo === "object" ? (obj.bookInfo as JsonObject) : obj;
      const bookId = typeof info.bookId === "string" ? info.bookId : "";
      const title = typeof info.title === "string" ? info.title.trim() : "";
      if (!bookId || !title) continue;
      books.push({
        bookId,
        title: truncateChars(title, 120),
        author: truncateChars(typeof info.author === "string" ? info.author.trim() : "", 80),
        intro: truncateChars(typeof info.intro === "string" ? info.intro.trim() : "", 180),
      });
    }
    return { books };
  }

  private async wereadBestMarks(request: JsonObject): Promise<JsonObject> {
    const bookId = assertWeReadBookId(request.bookId);
    const force = Boolean(request.force);
    const now = Date.now();
    if (!force) {
      const cached = await this.store.getWeReadCache(bookId);
      if (cached && typeof cached.fetchedAt === "number" && now - cached.fetchedAt < WEREAD_CACHE_TTL_MS) {
        return cached;
      }
    }

    const url = `https://weread.qq.com/web/book/bestbookmarks?bookId=${encodeURIComponent(bookId)}`;
    const data = await wereadGet(url);
    const root = data.bestBookMarks && typeof data.bestBookMarks === "object"
      ? (data.bestBookMarks as JsonObject)
      : data;

    const chapters = Array.isArray(root.chapters)
      ? root.chapters
          .filter((item): item is JsonObject => Boolean(item && typeof item === "object"))
          .filter(item => typeof item.chapterUid === "number")
          .map(item => ({
            chapterUid: item.chapterUid as number,
            title: truncateChars(typeof item.title === "string" ? item.title.trim() : "", 120),
          }))
      : [];

    const rawItems = Array.isArray(root.items) ? root.items : [];
    const items = rawItems
      .filter((item): item is JsonObject => Boolean(item && typeof item === "object"))
      .map(item => {
        const text = typeof item.markText === "string" ? item.markText.trim() : "";
        if (!text) return null;
        return {
          bookmarkId: typeof item.bookmarkId === "string" ? item.bookmarkId : "",
          chapterUid: typeof item.chapterUid === "number" ? item.chapterUid : 0,
          range: typeof item.range === "string" ? item.range : "",
          markText: truncateChars(text, 400),
          totalCount: typeof item.totalCount === "number" ? item.totalCount : 0,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => b.totalCount - a.totalCount)
      .slice(0, 500);

    const payload: JsonObject = {
      bookId,
      fetchedAt: now,
      totalCount: typeof root.totalCount === "number" ? root.totalCount : items.length,
      chapters,
      items,
    };
    await this.store.setWeReadCache(bookId, payload);
    return payload;
  }

  private async wereadReviews(request: JsonObject): Promise<JsonObject> {
    const bookId = assertWeReadBookId(request.bookId);
    const cookie = (await this.context.secrets.get(SECRET_KEY))?.trim();
    if (!cookie) {
      return { authRequired: true, reviews: [] };
    }
    const maxIdx = typeof request.maxIdx === "number" && request.maxIdx >= 0 ? Math.floor(request.maxIdx) : 0;
    let url = `https://weread.qq.com/web/review/list?bookId=${encodeURIComponent(bookId)}&listType=8&maxIdx=${maxIdx}&count=30&listMode=2&synckey=0`;
    if (typeof request.chapterUid === "number" && request.chapterUid > 0) {
      url += `&chapterUid=${Math.floor(request.chapterUid)}`;
    }
    const data = await wereadGet(url, cookie);
    if (isWeReadAuthError(data)) {
      return { authExpired: true, reviews: [] };
    }

    const reviews: JsonObject[] = [];
    const list = Array.isArray(data.reviews) ? data.reviews : [];
    for (const entry of list.slice(0, 60)) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as JsonObject;
      const item = obj.review && typeof obj.review === "object" ? (obj.review as JsonObject) : obj;
      const content = typeof item.content === "string" ? item.content.trim() : "";
      const quote = (typeof item.abstract === "string" ? item.abstract : typeof item.markText === "string" ? item.markText : "").trim();
      if (!content && !quote) continue;
      const authorObj = (item.author && typeof item.author === "object" ? item.author : item.authorV2) as JsonObject | undefined;
      const authorName = typeof authorObj?.name === "string" && authorObj.name.trim() ? authorObj.name.trim() : "书友";
      const reviewId = typeof obj.reviewId === "string"
        ? obj.reviewId
        : typeof item.reviewId === "string"
          ? item.reviewId
          : "";
      const likedCount = typeof obj.likesCount === "number"
        ? obj.likesCount
        : typeof item.likedCount === "number"
          ? item.likedCount
          : typeof item.star === "number"
            ? item.star
            : 0;
      reviews.push({
        reviewId,
        chapterUid: typeof item.chapterUid === "number" ? item.chapterUid : 0,
        chapterTitle: truncateChars(typeof item.chapterTitle === "string" ? item.chapterTitle.trim() : "", 120),
        range: typeof item.range === "string" ? item.range : "",
        abstract: truncateChars(quote, 400),
        content: truncateChars(content, 1200),
        author: truncateChars(authorName, 40),
        createTime: typeof item.createTime === "number" ? item.createTime : 0,
        likedCount,
      });
    }

    const hasMore = Boolean(typeof data.hasMore === "number" ? data.hasMore > 0 : data.hasMore);
    const totalCount = typeof data.totalCount === "number" ? data.totalCount : reviews.length;
    return {
      authRequired: false,
      authExpired: false,
      hasMore,
      totalCount,
      reviews,
    };
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const provider = new MoYuReaderProvider(context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
    vscode.commands.registerCommand("moyu-reader.bossToggle", () => {
      provider.toggleBoss();
    }),
  );
}

export function deactivate(): void {
  // Nothing to clean up explicitly.
}
