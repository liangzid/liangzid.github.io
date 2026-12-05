/*
======================================================================
SHELF

1. Bookshelf controller for docs/novels/index.html: loads books.json,
   renders literary cover cards, volume/chapter quick lists, saved
   reading progress ("继续阅读"), and shared theme switching.
2. Calling chain:
   initShelf()
     -> applySavedTheme()
     -> bindThemePills()
     -> renderBookshelf()
       -> _createBookCard()
3. Initial creation (2026-12-04).

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
*/

(function () {
  "use strict";

  const PREFS_KEY = "zl_novel_prefs_v1";
  const PROGRESS_PREFIX = "zl_novel_progress_v1_";

  function loadTheme() {
    try {
      const prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      return prefs.theme || "paper";
    } catch (_) {
      return "paper";
    }
  }

  function saveTheme(theme) {
    try {
      const prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      prefs.theme = theme;
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
    } catch (_) {
      // Ignore storage errors
    }
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute("data-theme", theme);
    document.querySelectorAll("[data-shelf-theme]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.shelfTheme === theme);
    });
  }

  function loadBookProgress(slug) {
    try {
      return JSON.parse(localStorage.getItem(PROGRESS_PREFIX + slug) || "null");
    } catch (_) {
      return null;
    }
  }

  function createVolumePreview(book) {
    const wrap = document.createElement("div");
    wrap.className = "book-volumes-preview";
    wrap.hidden = true;

    book.volumes.forEach((vol) => {
      const volEl = document.createElement("div");
      volEl.className = "volume-block";

      const titleEl = document.createElement("h3");
      titleEl.className = "volume-block-title";
      titleEl.textContent = `${vol.title}（${vol.chapterCount} 节）`;
      volEl.appendChild(titleEl);

      const grid = document.createElement("div");
      grid.className = "chapter-grid";

      const chapters = book.chapters.slice(
        vol.startChapter,
        vol.startChapter + vol.chapterCount
      );
      chapters.forEach((ch) => {
        const a = document.createElement("a");
        a.className = "chapter-chip";
        a.href = `./reader.html?book=${encodeURIComponent(book.slug)}&ch=${ch.index}`;
        a.textContent = ch.title;
        grid.appendChild(a);
      });

      volEl.appendChild(grid);
      wrap.appendChild(volEl);
    });

    return wrap;
  }

  function createBookCard(book) {
    const progress = loadBookProgress(book.slug);
    const startHref = progress
      ? `./reader.html?book=${encodeURIComponent(book.slug)}`
      : `./reader.html?book=${encodeURIComponent(book.slug)}&ch=0`;

    const card = document.createElement("article");
    card.className = "book-card";

    // Left typographic bookbinding cover
    const coverLink = document.createElement("a");
    coverLink.className = "book-cover";
    coverLink.href = startHref;
    coverLink.setAttribute("aria-label", `阅读《${book.title}》`);
    coverLink.innerHTML =
      `<div class="cover-vertical-wrap">` +
      `<div class="cover-subtitle-vertical">${book.subtitle || ""}</div>` +
      `<div class="cover-title-vertical">${book.title}</div>` +
      `</div>` +
      `<div class="cover-footer">` +
      `<span class="cover-author">${book.author}</span>` +
      `<span class="cover-seal" aria-hidden="true">梁</span>` +
      `</div>`;

    // Right metadata and actions
    const info = document.createElement("div");
    info.className = "book-info";

    const header = document.createElement("div");
    header.className = "book-header";
    header.innerHTML =
      `<h2><a href="${startHref}">${book.title}</a></h2>` +
      `<p class="book-subtitle">${book.subtitle || ""}</p>` +
      (book.tagline ? `<blockquote class="book-tagline">${book.tagline}</blockquote>` : "") +
      `<div class="book-meta">` +
      `<span>作者：${book.author}</span>` +
      (book.years ? `<span>年份：${book.years}</span>` : "") +
      `<span>${book.volumes.length} 卷 · ${book.chapters.length} 节</span>` +
      `<span>约 ${(book.totalChars / 10000).toFixed(1)} 万字</span>` +
      `</div>`;

    const actions = document.createElement("div");
    actions.className = "book-actions";

    const primaryBtn = document.createElement("a");
    primaryBtn.className = "btn-primary";
    primaryBtn.href = startHref;
    primaryBtn.textContent = progress
      ? `继续阅读 · ${progress.chapterTitle}`
      : "开始阅读";
    actions.appendChild(primaryBtn);

    if (progress && progress.chapterIndex > 0) {
      const fromStart = document.createElement("a");
      fromStart.className = "btn-secondary";
      fromStart.href = `./reader.html?book=${encodeURIComponent(book.slug)}&ch=0`;
      fromStart.textContent = "从头开始";
      actions.appendChild(fromStart);
    }

    const preview = createVolumePreview(book);
    const toggleDirBtn = document.createElement("button");
    toggleDirBtn.type = "button";
    toggleDirBtn.className = "btn-secondary";
    toggleDirBtn.textContent = "展开目录";
    toggleDirBtn.addEventListener("click", () => {
      const nextHidden = !preview.hidden;
      preview.hidden = nextHidden;
      toggleDirBtn.textContent = nextHidden ? "展开目录" : "收起目录";
    });
    actions.appendChild(toggleDirBtn);

    info.appendChild(header);
    info.appendChild(actions);
    info.appendChild(preview);

    card.appendChild(coverLink);
    card.appendChild(info);
    return card;
  }

  async function initShelf() {
    applyTheme(loadTheme());
    document.querySelectorAll("[data-shelf-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const theme = btn.dataset.shelfTheme;
        saveTheme(theme);
        applyTheme(theme);
      });
    });

    const listEl = document.getElementById("book-list");
    try {
      const res = await fetch("./data/books.json");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const catalog = await res.json();
      listEl.innerHTML = "";
      catalog.books.forEach((book) => {
        listEl.appendChild(createBookCard(book));
      });
    } catch (err) {
      listEl.innerHTML = `<div class="reader-status">书架加载失败：${err.message}</div>`;
    }
  }

  document.addEventListener("DOMContentLoaded", initShelf);
})();
