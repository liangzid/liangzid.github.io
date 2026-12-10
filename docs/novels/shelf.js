/*
======================================================================
SHELF

1. Bookshelf controller for docs/novels/index.html: renders the
   modern editorial gallery with status badges (连载中 / 残稿 / 完本), status
   filtering, reading progress bars, and Light/Dark theme toggle.
2. Calling chain:
   initShelf()
     -> loadTheme() / applyTheme()
     -> bindEvents()
     -> renderGrid()
       -> createBookCard()
3. Modification history:
   - 2026-12-04 v1: Single-book vertical card shelf with Xuan paper.
   - 2026-12-04 v2: Multi-book modern gallery with status filters,
     ongoing/completed pills, progress indicators, and Light/Dark only.
   - 2026-12-10 v3: Added incomplete manuscript status and archive filtering.

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
*/

(function () {
  "use strict";

  const PREFS_KEY = "zl_novel_prefs_v2";
  const PROGRESS_PREFIX = "zl_novel_progress_v2_";

  let allBooks = [];
  let activeFilter = "all";

  function loadTheme() {
    try {
      const prefs = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      return prefs.theme === "dark" ? "dark" : "light";
    } catch (_) {
      return "light";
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
    const icon = document.getElementById("shelf-theme-icon");
    if (icon) icon.textContent = theme === "dark" ? "☀" : "☾";
  }

  function loadBookProgress(slug) {
    try {
      return JSON.parse(localStorage.getItem(PROGRESS_PREFIX + slug) || "null");
    } catch (_) {
      return null;
    }
  }

  function formatWordCount(chars) {
    if (chars >= 10000) {
      return `${(chars / 10000).toFixed(1)} 万字`;
    }
    return `${chars.toLocaleString()} 字`;
  }

  function statusBadgeHtml(status) {
    if (status === "ongoing") {
      return '<span class="status-badge status-badge--ongoing">连载中</span>';
    }
    if (status === "incomplete") {
      return '<span class="status-badge status-badge--incomplete">残稿</span>';
    }
    return '<span class="status-badge status-badge--completed">完本</span>';
  }

  function createBookCard(book) {
    const progress = loadBookProgress(book.slug);
    const readerUrl = `./reader.html?book=${encodeURIComponent(book.slug)}`;
    const startHref = progress ? readerUrl : `${readerUrl}&ch=0`;

    const card = document.createElement("article");
    card.className = "book-card";

    const cover = document.createElement("a");
    cover.className = `book-cover book-cover--${book.coverTone || "slate"}`;
    cover.href = startHref;
    cover.setAttribute("aria-label", `阅读《${book.title}》`);
    cover.innerHTML =
      `<div class="cover-top">${book.genre || "小说"}</div>` +
      `<div class="cover-title">${book.title}</div>` +
      `<div class="cover-bottom">` +
      `<span>${book.author}</span>` +
      `<span>${book.years || ""}</span>` +
      `</div>`;

    const body = document.createElement("div");
    body.className = "book-body";

    const statusBadge = statusBadgeHtml(book.status);

    let progressHtml = "";
    if (progress && typeof progress.chapterIndex === "number" && book.chapters.length > 0) {
      const pct = Math.min(
        100,
        Math.max(4, Math.round(((progress.chapterIndex + 1) / book.chapters.length) * 100))
      );
      progressHtml =
        `<div class="book-progress-bar" title="已读至第 ${progress.chapterIndex + 1} / ${book.chapters.length} 节">` +
        `<div class="book-progress-fill" style="width:${pct}%"></div>` +
        `</div>`;
    }

    body.innerHTML =
      `<div class="book-top-row">` +
      `<span class="book-genre">${book.genre || "小说"}</span>` +
      statusBadge +
      `</div>` +
      `<h2 class="book-title"><a href="${startHref}">${book.title}</a></h2>` +
      (book.subtitle ? `<p class="book-subtitle">${book.subtitle}</p>` : "") +
      (book.tagline ? `<p class="book-tagline">${book.tagline}</p>` : "") +
      `<div class="book-stats">` +
      `<span>${book.chapters.length} 节</span>` +
      `<span>${formatWordCount(book.totalChars)}</span>` +
      (book.years ? `<span>${book.years}</span>` : "") +
      `</div>` +
      progressHtml;

    const actions = document.createElement("div");
    actions.className = "book-actions";

    const readBtn = document.createElement("a");
    readBtn.className = "btn-read";
    readBtn.href = startHref;
    const label =
      progress && progress.chapterTitle
        ? `继续阅读 · ${progress.chapterTitle}`
        : "开始阅读";
    readBtn.innerHTML = `<span>${label}</span>`;
    actions.appendChild(readBtn);

    if (progress && progress.chapterIndex > 0) {
      const restartBtn = document.createElement("a");
      restartBtn.className = "btn-ghost";
      restartBtn.href = `${readerUrl}&ch=0`;
      restartBtn.textContent = "从头开始";
      actions.appendChild(restartBtn);
    }

    body.appendChild(actions);
    card.appendChild(cover);
    card.appendChild(body);
    return card;
  }

  function renderGrid() {
    const grid = document.getElementById("book-grid");
    const filtered =
      activeFilter === "all"
        ? allBooks
        : allBooks.filter((b) => b.status === activeFilter);

    grid.innerHTML = "";
    if (filtered.length === 0) {
      grid.innerHTML = '<div class="reader-status">该分类暂无作品</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    filtered.forEach((book) => frag.appendChild(createBookCard(book)));
    grid.appendChild(frag);
  }

  function bindEvents() {
    const themeBtn = document.getElementById("btn-shelf-theme");
    themeBtn.addEventListener("click", () => {
      const next =
        document.documentElement.getAttribute("data-theme") === "dark"
          ? "light"
          : "dark";
      saveTheme(next);
      applyTheme(next);
    });

    document.querySelectorAll("[data-filter]").forEach((tab) => {
      tab.addEventListener("click", () => {
        activeFilter = tab.dataset.filter;
        document.querySelectorAll("[data-filter]").forEach((t) => {
          t.classList.toggle("is-active", t === tab);
        });
        renderGrid();
      });
    });
  }

  async function initShelf() {
    applyTheme(loadTheme());
    bindEvents();

    const grid = document.getElementById("book-grid");
    try {
      const res = await fetch("./data/books.json");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const catalog = await res.json();
      allBooks = catalog.books || [];

      const totalChars = allBooks.reduce((sum, b) => sum + (b.totalChars || 0), 0);
      const ongoingCount = allBooks.filter((b) => b.status === "ongoing").length;
      const incompleteCount = allBooks.filter((b) => b.status === "incomplete").length;
      const doneCount = allBooks.filter((b) => b.status === "completed").length;

      const summaryEl = document.getElementById("shelf-summary");
      if (summaryEl) {
        summaryEl.textContent = `收录 ${allBooks.length} 部作品，共 ${formatWordCount(totalChars)} · 矢量画布保护渲染`;
      }
      document.querySelector('[data-filter="all"]').textContent = `全部 (${allBooks.length})`;
      document.querySelector('[data-filter="ongoing"]').textContent = `连载中 (${ongoingCount})`;
      document.querySelector('[data-filter="incomplete"]').textContent = `残稿 (${incompleteCount})`;
      document.querySelector('[data-filter="completed"]').textContent = `完本 (${doneCount})`;

      renderGrid();
    } catch (err) {
      grid.innerHTML = `<div class="reader-status">书目加载失败：${err.message}</div>`;
    }
  }

  document.addEventListener("DOMContentLoaded", initShelf);
})();
