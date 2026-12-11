"use strict";

(() => {
  const maxFile = 64 * 1024 * 1024;
  const maxSelection = 64 * 1024 * 1024;
  const parser = new DOMParser();
  const chapterHeading = /^[ \t\u3000]*(?:第[0-9０-９零〇一二两三四五六七八九十百千万]+[章节回卷篇部]|序章|楔子|卷首语|尾声|后记|番外|Chapter[ \t]+[0-9IVXLCDM]+)(?:[ \t　：:、.．—-].{0,70})?[ \t\u3000]*$/iu;
  const allowed = new Set("p div span section article header footer main aside h1 h2 h3 h4 h5 h6 blockquote br hr b i em strong u s small sup sub pre code ul ol li dl dt dd figure figcaption table caption thead tbody tfoot tr th td ruby rt rp bdi bdo".split(" "));
  const discarded = new Set("script style template noscript head title meta link iframe object embed form input button select textarea audio video canvas".split(" "));
  const imageTypes = new Map(Object.entries({
    png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
    webp: "image/webp", avif: "image/avif", bmp: "image/bmp",
  }));

  function decode(bytes, plainText = false) {
    if (bytes[0] === 255 && bytes[1] === 254) return new TextDecoder("utf-16le").decode(bytes);
    if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder("utf-16be").decode(bytes);
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      if (plainText) return new TextDecoder("gb18030").decode(bytes);
      throw new Error("EPUB 中有无法解码的 UTF-8 文档。", { cause: error });
    }
  }

  const elements = (doc, name) => Array.from(doc.getElementsByTagNameNS("*", name));
  const first = (doc, name) => elements(doc, name)[0];
  const cleanTitle = (name, fallback) => name?.replace(/\s+/g, " ").trim() || fallback;

  function xml(source, name) {
    const doc = parser.parseFromString(source, "application/xml");
    if (doc.documentElement?.localName === "parsererror") {
      throw new Error("EPUB 中的 XML 无法解析：" + name);
    }
    return doc;
  }

  function archivePath(base, reference) {
    if (!reference || /^\s*(?:[a-z][\w+.-]*:|\/\/)/i.test(reference)) return null;
    const [url, rawFragment] = reference.trim().split("#", 2);
    try {
      if (!url && base) {
        return { path: base, fragment: rawFragment ? decodeURIComponent(rawFragment) : "" };
      }
      const parts = url.startsWith("/") || !base ? [] : base.split("/").slice(0, -1);
      for (const encoded of url.split("?")[0].split("/")) {
        const part = decodeURIComponent(encoded);
        if (!part || part === ".") continue;
        if (part === "..") {
          if (!parts.length) return null;
          parts.pop();
        } else {
          if (/[\\/\0]/.test(part)) return null;
          parts.push(part);
        }
      }
      return { path: parts.join("/"), fragment: rawFragment ? decodeURIComponent(rawFragment) : "" };
    } catch { return null; }
  }

  function zipArchive(bytes) {
    function extract(names) {
      let total = 0;
      return fflate.unzipSync(bytes, { filter(entry) {
        if (!names.has(entry.name)) return false;
        total += entry.originalSize;
        if (total > maxSelection) throw new Error("EPUB 当前章节及资源解压后超过 64 MiB。");
        return true;
      } });
    }
    return {
      extract,
      read(name) {
        const item = extract(new Set([name]))[name];
        if (!item) throw new Error("EPUB 缺少文件：" + name);
        return decode(item);
      },
    };
  }

  function txtBook(name, bytes) {
    const source = decode(bytes, true).replace(/\r\n?/g, "\n");
    if (!source.trim()) throw new Error("TXT 没有可阅读的内容。");
    const chapters = [];
    let start = 0;
    let title = "正文";
    for (const line of source.matchAll(/^[^\n]+/gm)) {
      if (!chapterHeading.test(line[0])) continue;
      if (line.index > start && source.slice(start, line.index).trim()) {
        chapters.push({ title, start, end: line.index });
      }
      start = line.index;
      title = line[0].trim();
    }
    chapters.push({ title, start, end: source.length });
    let totalChars = 0;
    const chapterStarts = [];
    for (const chapter of chapters) {
      chapterStarts.push(totalChars);
      chapter.charCount = chapter.end - chapter.start;
      totalChars += chapter.charCount;
    }
    return { title: name, kind: "txt", chapters, totalChars, chapterStarts, render(chapter, interactive = true) {
      const text = source.slice(chapter.start, chapter.end);
      return interactive ? numberedNotes(text) : document.createTextNode(text);
    } };
  }

  function numberedNotes(text) {
    const marks = [...text.matchAll(/\[([0-9０-９]{1,6})\]/gu)];
    const definitions = new Map();
    const seen = new Set();
    // A definition starts its own line and follows an earlier reference.
    for (const mark of marks) {
      const number = mark[1].normalize("NFKC");
      const indent = text.slice(text.lastIndexOf("\n", mark.index - 1) + 1, mark.index);
      const after = mark.index + mark[0].length;
      const newline = text.indexOf("\n", after);
      if (!definitions.has(number) && seen.has(number) && /^\s*$/u.test(indent) &&
          text.slice(after, newline === -1 ? text.length : newline).trim()) {
        definitions.set(number, mark.index);
      }
      seen.add(number);
    }
    if (!definitions.size) return document.createTextNode(text);
    const body = document.createDocumentFragment();
    let start = 0;
    for (const mark of marks) {
      const number = mark[1].normalize("NFKC");
      const definition = definitions.get(number);
      if (definition === undefined || mark.index > definition) continue;
      body.append(text.slice(start, mark.index));
      const element = document.createElement(mark.index === definition ? "span" : "a");
      element.textContent = mark[0];
      if (mark.index === definition) {
        element.className = "footnote-target";
        element.dataset.noteTarget = number;
      } else {
        element.href = "#";
        element.className = "footnote-ref";
        element.dataset.noteRef = number;
      }
      body.append(element);
      start = mark.index + mark[0].length;
    }
    body.append(text.slice(start));
    return body;
  }

  function chapterDocument(source, path) {
    // The fallback parses into an inert template. Only fresh allowlisted nodes
    // created by renderContent are ever attached to the reader document.
    const doc = parser.parseFromString(source, "application/xhtml+xml");
    if (doc.documentElement?.localName !== "parsererror") {
      const body = first(doc, "body");
      if (body) return { body, title: first(doc, "title")?.textContent };
    }
    const template = document.createElement("template");
    template.innerHTML = source;
    if (!template.content.childNodes.length) throw new Error("无法读取章节：" + path);
    return { body: template.content, title: template.content.querySelector("title")?.textContent };
  }

  function tocEntries(archive, nav, ncx) {
    if (nav) {
      const source = chapterDocument(archive.read(nav.path), nav.path);
      const navigation = [...source.body.querySelectorAll("nav")].find(node =>
        (node.getAttribute("epub:type") || node.getAttributeNS("http://www.idpf.org/2007/ops", "type") || "").split(/\s+/).includes("toc")
      );
      if (navigation) return [...navigation.querySelectorAll("a[href]")].map(link => ({
        target: archivePath(nav.path, link.getAttribute("href")),
        title: link.textContent,
      }));
    }
    if (!ncx) return [];
    return elements(xml(archive.read(ncx.path), ncx.path), "navPoint").map(point => ({
      target: archivePath(ncx.path, first(point, "content")?.getAttribute("src")),
      title: first(point, "text")?.textContent,
    }));
  }

  function findId(body, id) {
    if (!id) return null;
    return Array.from(body.querySelectorAll("[id],a[name]")).find(
      node => node.id === id || (node.localName === "a" && node.getAttribute("name") === id),
    ) || null;
  }

  function imagePath(node, chapterPath) {
    const ext = name => name.split(".").pop().toLowerCase();
    const href = node.getAttribute("src") || node.getAttribute("href") ||
      node.getAttributeNS("http://www.w3.org/1999/xlink", "href");
    const target = archivePath(chapterPath, href);
    if (!href || !target || !imageTypes.has(ext(target.path))) return null;
    return { path: target.path, type: imageTypes.get(ext(target.path)) };
  }

  function imageData(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
  }

  function renderContent(archive, body, chapterPath, includeImages) {
    const imageNames = new Set();
    for (const node of body.querySelectorAll("img,image")) {
      const image = imagePath(node, chapterPath);
      if (image) imageNames.add(image.path);
    }
    const images = includeImages && imageNames.size ? archive.extract(imageNames) : {};
    const imageUrls = new Map();
    const output = document.createDocumentFragment();

    function copy(source, parent) {
      for (const child of source.childNodes) {
        if (child.nodeType === Node.TEXT_NODE || child.nodeType === Node.CDATA_SECTION_NODE) {
          parent.append(document.createTextNode(child.nodeValue));
          continue;
        }
        if (child.nodeType !== Node.ELEMENT_NODE) continue;
        const tag = child.localName.toLowerCase();
        if (discarded.has(tag)) continue;
        if (tag === "img" || tag === "image") {
          const image = imagePath(child, chapterPath);
          const alt = child.getAttribute("alt") || "";
          if (image && includeImages) {
            const img = document.createElement("img");
            img.alt = alt;
            if (Object.hasOwn(images, image.path)) {
              if (!imageUrls.has(image.path)) imageUrls.set(image.path, "data:" + image.type + ";base64," + imageData(images[image.path]));
              img.src = imageUrls.get(image.path);
            }
            parent.append(img);
          } else if (!image && alt) { parent.append(document.createTextNode(alt)); }
          continue;
        }
        const target = child.getAttribute("id") || (tag === "a" ? child.getAttribute("name") : null);
        const link = tag === "a" ? archivePath(chapterPath, child.getAttribute("href")) : null;
        if (!allowed.has(tag) && !target && !(link?.fragment)) { copy(child, parent); continue; }
        const element = document.createElement(link?.fragment ? "a" : allowed.has(tag) ? tag : "span");
        if (target) {
          element.dataset.noteTarget = target;
          element.classList.add("footnote-target");
        }
        if (link?.fragment) {
          element.href = "#";
          element.classList.add("footnote-ref");
          element.dataset.noteRef = link.fragment;
          element.dataset.notePath = link.path;
        }
        for (const key of ["lang", "dir", "colspan", "rowspan", "start", "value"]) {
          if (child.hasAttribute(key)) element.setAttribute(key, child.getAttribute(key));
        }
        copy(child, element);
        parent.append(element);
      }
    }

    copy(body, output);
    return output;
  }

  function epubBook(name, bytes) {
    const archive = zipArchive(bytes);
    const container = xml(archive.read("META-INF/container.xml"), "container.xml");
    const packagePath = first(container, "rootfile")?.getAttribute("full-path");
    if (!packagePath) throw new Error("EPUB 缺少书籍清单路径。");
    const book = xml(archive.read(packagePath), packagePath);
    const manifest = new Map();
    for (const item of elements(book, "item")) {
      const resolved = archivePath(packagePath, item.getAttribute("href"));
      if (!resolved) continue;
      manifest.set(item.getAttribute("id"), {
        path: resolved.path,
        media: item.getAttribute("media-type"),
        nav: (item.getAttribute("properties") || "").split(/\s+/).includes("nav"),
      });
    }
    const spine = first(book, "spine");
    if (!spine) throw new Error("EPUB 缺少阅读顺序。");
    const files = elements(spine, "itemref").map(item => manifest.get(item.getAttribute("idref")))
      .filter(item => item && ["application/xhtml+xml", "text/html"].includes(item.media));
    const entries = tocEntries(archive, [...manifest.values()].find(item => item.nav), manifest.get(spine.getAttribute("toc")));
    const chapters = [];
    for (const file of files) {
      const matching = entries.filter(entry => entry.target?.path === file.path);
      const anchors = [...new Set(matching.map(entry => entry.target.fragment).filter(Boolean))];
      // Most EPUBs have one XHTML file per chapter. For shared files, the
      // physical order of ToC anchors determines where each chapter ends.
      if (anchors.length > 1 || (anchors.length && matching.some(entry => !entry.target.fragment))) {
        const { body } = chapterDocument(archive.read(file.path), file.path);
        const targets = anchors.map(id => ({ id, node: findId(body, id) })).filter(item => item.node);
        targets.sort((a, b) => a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
        const wholeFile = matching.find(entry => !entry.target.fragment);
        if (wholeFile && targets.length) {
          chapters.push({ path: file.path, title: cleanTitle(wholeFile.title, "第 " + (chapters.length + 1) + " 章"), end: targets[0].id });
        }
        targets.forEach(({ id }, index) => {
          chapters.push({
            path: file.path,
            title: cleanTitle(matching.find(entry => entry.target.fragment === id)?.title, "第 " + (chapters.length + 1) + " 章"),
            start: index || wholeFile ? id : undefined,
            end: targets[index + 1]?.id,
          });
        });
        if (targets.length) continue;
      }
      chapters.push({ path: file.path, title: cleanTitle(matching[0]?.title, "第 " + (chapters.length + 1) + " 章") });
    }
    if (!chapters.length) throw new Error("EPUB 里没有可阅读的 XHTML 章节。");
    return { title: cleanTitle(first(book, "title")?.textContent, name), kind: "epub", chapters, render(chapter, includeImages = true) {
      const { body } = chapterDocument(archive.read(chapter.path), chapter.path);
      if (!chapter.start && !chapter.end) return renderContent(archive, body, chapter.path, includeImages);
      const range = body.ownerDocument.createRange();
      range.selectNodeContents(body);
      if (chapter.start) range.setStartBefore(findId(body, chapter.start));
      if (chapter.end) range.setEndBefore(findId(body, chapter.end));
      return renderContent(archive, range.cloneContents(), chapter.path, includeImages);
    } };
  }

  window.ChapterBooks = {
    open(name, bytes) {
      if (bytes.length > maxFile) throw new Error("试用版支持 64 MiB 以内的电子书。");
      if (/\.epub$/i.test(name)) return epubBook(name, bytes);
      if (/\.txt$/i.test(name)) return txtBook(name, bytes);
      throw new Error("请选择 TXT 或 EPUB 文件。");
    },
  };
})();
