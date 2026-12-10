/*
======================================================================
READER

1. Application controller for docs/novels/reader.html: manages the
   persistent desktop chapter outline sidebar (with nested subheading
   anchors and book switcher), Light/Dark theme, NVGF PUA font loading,
   razor-sharp Canvas chapter rendering, next-chapter prefetching, and
   anti-copy guards.
2. Calling chain:
   initReader()
     -> loadPreferences() / applyPreferences()
     -> installProtectionGuards()
     -> bindControls()
     -> loadCatalogAndOpenBook()
       -> renderOutlineSidebar()
       -> fetchObfuscatedFont()
       -> openChapter()
         -> fetchChapterBlocks()
         -> renderCurrentChapter()
         -> prefetchChapter()
3. Modification history:
   - 2026-12-04 v1: Drawer-only TOC with paper/light/night themes.
   - 2026-12-04 v2: Persistent desktop outline sidebar, nested
     subheading jumps, multi-book switcher, Light/Dark only, and
     NVGF PUA-font rendering.
   - 2026-12-10 v3: Display incomplete manuscripts as 残稿 in switcher,
     sidebar, and chapter metadata.

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
*/

(function () {
  "use strict";

  const PREFS_KEY = "zl_novel_prefs_v2";
  const PROGRESS_PREFIX = "zl_novel_progress_v2_";
  const DESKTOP_BP = 1024;

  const DEFAULT_PREFS = {
    theme: "light",
    fontSize: 19,
    lineHeight: 1.9,
    width: 720,
  };

  const state = {
    prefs: { ...DEFAULT_PREFS },
    catalog: [],
    book: null,
    fontInfo: null,
    fontCache: new Map(),
    chapterIndex: 0,
    chapterBlocks: null,
    chapterCache: new Map(),
    resizeTimer: null,
  };

  const els = {};

  function cacheElements() {
    els.app = document.getElementById("reader-app");
    els.sidebar = document.getElementById("outline-sidebar");
    els.bookSwitcher = document.getElementById("book-switcher");
    els.sidebarStats = document.getElementById("sidebar-book-stats");
    els.sidebarStatus = document.getElementById("sidebar-book-status");
    els.outlineScroll = document.getElementById("outline-scroll");
    els.outlineToggle = document.getElementById("btn-outline-toggle");
    els.closeMobile = document.getElementById("btn-sidebar-close-mobile");
    els.breadcrumb = document.getElementById("topbar-breadcrumb");
    els.themeToggle = document.getElementById("btn-theme-toggle");
    els.themeIcon = document.getElementById("reader-theme-icon");
    els.settingsToggle = document.getElementById("btn-settings-toggle");
    els.settingsPopover = document.getElementById("settings-popover");
    els.backdrop = document.getElementById("overlay-backdrop");
    els.progressBar = document.getElementById("reading-progress-bar");
    els.groupLabel = document.getElementById("chapter-group-label");
    els.chapterTitle = document.getElementById("chapter-title");
    els.chapterMeta = document.getElementById("chapter-meta");
    els.stage = document.getElementById("reader-stage");
    els.prevBtn = document.getElementById("btn-prev-chapter");
    els.nextBtn = document.getElementById("btn-next-chapter");
    els.prevLabel = document.getElementById("prev-chapter-label");
    els.nextLabel = document.getElementById("next-chapter-label");
    els.fontSizeVal = document.getElementById("val-font-size");
    els.lineHeightVal = document.getElementById("val-line-height");
    els.copyright = document.getElementById("copyright-note");
  }

  function loadPreferences() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      state.prefs = {
        ...DEFAULT_PREFS,
        ...saved,
        theme: saved.theme === "dark" ? "dark" : "light",
      };
    } catch (_) {
      state.prefs = { ...DEFAULT_PREFS };
    }
  }

  function savePreferences() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
    } catch (_) {
      // Ignore storage errors
    }
  }

  function saveProgress(scrollRatio) {
    if (!state.book) return;
    const ch = state.book.chapters[state.chapterIndex];
    if (!ch) return;
    try {
      localStorage.setItem(
        PROGRESS_PREFIX + state.book.slug,
        JSON.stringify({
          chapterIndex: state.chapterIndex,
          chapterTitle: ch.title,
          scrollRatio: Math.max(0, Math.min(1, scrollRatio || 0)),
          updatedAt: Date.now(),
        })
      );
    } catch (_) {
      // Ignore storage errors
    }
  }

  function loadProgress(slug) {
    try {
      return JSON.parse(localStorage.getItem(PROGRESS_PREFIX + slug) || "null");
    } catch (_) {
      return null;
    }
  }

  function applyPreferences(shouldRerender) {
    const p = state.prefs;
    document.documentElement.setAttribute("data-theme", p.theme);
    document.documentElement.style.setProperty("--reader-width", `${p.width}px`);

    els.themeIcon.textContent = p.theme === "dark" ? "☀" : "☾";
    els.fontSizeVal.textContent = `${p.fontSize} px`;
    els.lineHeightVal.textContent = p.lineHeight.toFixed(2);

    document.querySelectorAll("[data-set-theme]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.setTheme === p.theme);
    });
    document.querySelectorAll("[data-set-width]").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.setWidth) === p.width);
    });

    if (shouldRerender && state.chapterBlocks && state.fontInfo) {
      renderCurrentChapter();
    }
  }

  function isDesktopViewport() {
    return window.innerWidth >= DESKTOP_BP;
  }

  function closeMobileOverlays() {
    els.sidebar.classList.remove("is-mobile-open");
    els.settingsPopover.classList.remove("is-open");
    els.backdrop.classList.remove("is-open");
    els.settingsToggle.classList.remove("is-active");
  }

  function toggleOutline() {
    if (isDesktopViewport()) {
      els.app.classList.toggle("is-sidebar-collapsed");
      clearTimeout(state.resizeTimer);
      state.resizeTimer = setTimeout(() => {
        if (state.chapterBlocks && state.fontInfo) renderCurrentChapter();
      }, 260);
    } else {
      const opening = !els.sidebar.classList.contains("is-mobile-open");
      closeMobileOverlays();
      if (opening) {
        els.sidebar.classList.add("is-mobile-open");
        els.backdrop.classList.add("is-open");
        scrollActiveOutlineIntoView();
      }
    }
  }

  function toggleSettingsPopover() {
    const opening = !els.settingsPopover.classList.contains("is-open");
    els.settingsPopover.classList.toggle("is-open", opening);
    els.settingsToggle.classList.toggle("is-active", opening);
  }

  function installProtectionGuards() {
    const prevent = (evt) => evt.preventDefault();
    ["contextmenu", "copy", "cut", "dragstart", "selectstart"].forEach((name) => {
      document.addEventListener(name, prevent);
    });

    document.addEventListener("keydown", (evt) => {
      if (evt.target && evt.target.tagName === "SELECT") return;
      const mod = evt.ctrlKey || evt.metaKey;
      const key = evt.key.toLowerCase();
      if (mod && (key === "c" || key === "s" || key === "p" || key === "a" || key === "u")) {
        evt.preventDefault();
        return;
      }
      if (evt.key === "Escape") {
        closeMobileOverlays();
      } else if (evt.key === "ArrowLeft" && !mod) {
        if (state.chapterIndex > 0) openChapter(state.chapterIndex - 1, true);
      } else if (evt.key === "ArrowRight" && !mod) {
        if (state.book && state.chapterIndex < state.book.chapters.length - 1) {
          openChapter(state.chapterIndex + 1, true);
        }
      } else if (key === "t" && !mod && !evt.altKey) {
        toggleOutline();
      }
    });
  }

  function bindControls() {
    els.outlineToggle.addEventListener("click", toggleOutline);
    els.closeMobile.addEventListener("click", closeMobileOverlays);
    els.backdrop.addEventListener("click", closeMobileOverlays);

    els.themeToggle.addEventListener("click", () => {
      state.prefs.theme = state.prefs.theme === "dark" ? "light" : "dark";
      savePreferences();
      applyPreferences(true);
    });

    els.settingsToggle.addEventListener("click", (evt) => {
      evt.stopPropagation();
      toggleSettingsPopover();
    });

    document.addEventListener("click", (evt) => {
      if (
        els.settingsPopover.classList.contains("is-open") &&
        !els.settingsPopover.contains(evt.target) &&
        !els.settingsToggle.contains(evt.target)
      ) {
        els.settingsPopover.classList.remove("is-open");
        els.settingsToggle.classList.remove("is-active");
      }
    });

    els.bookSwitcher.addEventListener("change", () => {
      const nextSlug = els.bookSwitcher.value;
      if (nextSlug && (!state.book || nextSlug !== state.book.slug)) {
        closeMobileOverlays();
        openBookBySlug(nextSlug, null);
      }
    });

    els.prevBtn.addEventListener("click", () => {
      if (state.chapterIndex > 0) openChapter(state.chapterIndex - 1, true);
    });
    els.nextBtn.addEventListener("click", () => {
      if (state.book && state.chapterIndex < state.book.chapters.length - 1) {
        openChapter(state.chapterIndex + 1, true);
      }
    });

    document.querySelectorAll("[data-set-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.prefs.theme = btn.dataset.setTheme;
        savePreferences();
        applyPreferences(true);
      });
    });

    document.getElementById("btn-font-dec").addEventListener("click", () => {
      state.prefs.fontSize = Math.max(15, state.prefs.fontSize - 1);
      savePreferences();
      applyPreferences(true);
    });
    document.getElementById("btn-font-inc").addEventListener("click", () => {
      state.prefs.fontSize = Math.min(25, state.prefs.fontSize + 1);
      savePreferences();
      applyPreferences(true);
    });
    document.getElementById("btn-lh-dec").addEventListener("click", () => {
      state.prefs.lineHeight = Math.max(
        1.6,
        Math.round((state.prefs.lineHeight - 0.1) * 10) / 10
      );
      savePreferences();
      applyPreferences(true);
    });
    document.getElementById("btn-lh-inc").addEventListener("click", () => {
      state.prefs.lineHeight = Math.min(
        2.2,
        Math.round((state.prefs.lineHeight + 0.1) * 10) / 10
      );
      savePreferences();
      applyPreferences(true);
    });

    document.querySelectorAll("[data-set-width]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.prefs.width = Number(btn.dataset.setWidth);
        savePreferences();
        applyPreferences(true);
      });
    });

    window.addEventListener("resize", () => {
      clearTimeout(state.resizeTimer);
      state.resizeTimer = setTimeout(() => {
        if (state.chapterBlocks && state.fontInfo) {
          renderCurrentChapter();
        }
      }, 150);
    });

    let progressTimer = null;
    window.addEventListener(
      "scroll",
      () => {
        const maxScroll = Math.max(
          1,
          document.documentElement.scrollHeight - window.innerHeight
        );
        const ratio = Math.max(0, Math.min(1, window.scrollY / maxScroll));
        els.progressBar.style.width = `${(ratio * 100).toFixed(1)}%`;

        clearTimeout(progressTimer);
        progressTimer = setTimeout(() => saveProgress(ratio), 300);
      },
      { passive: true }
    );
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

  function populateBookSwitcher() {
    els.bookSwitcher.innerHTML = "";
    state.catalog.forEach((b) => {
      const opt = document.createElement("option");
      opt.value = b.slug;
      const suffix =
        b.status === "ongoing"
          ? "（连载中）"
          : b.status === "incomplete"
            ? "（残稿）"
            : "";
      opt.textContent = `${b.title}${suffix}`;
      els.bookSwitcher.appendChild(opt);
    });
  }

  function scrollActiveOutlineIntoView() {
    const active = els.outlineScroll.querySelector(".outline-item.is-current");
    if (active) {
      active.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  }

  /**
   * Render the persistent chapter outline sidebar with group headings and
   * clickable nested subheading anchors for the active chapter.
   */
  function renderOutlineSidebar() {
    const book = state.book;
    els.bookSwitcher.value = book.slug;

    const words =
      book.totalChars >= 10000
        ? `${(book.totalChars / 10000).toFixed(1)} 万字`
        : `${book.totalChars.toLocaleString()} 字`;
    els.sidebarStats.textContent = `${book.chapters.length} 节 · ${words}`;
    els.sidebarStatus.innerHTML = statusBadgeHtml(book.status);

    const frag = document.createDocumentFragment();
    const groups = book.groups && book.groups.length > 0
      ? book.groups
      : [{ title: "", startChapter: 0, chapterCount: book.chapters.length }];

    groups.forEach((grp) => {
      if (grp.title) {
        const label = document.createElement("div");
        label.className = "outline-section-label";
        label.textContent = grp.title;
        frag.appendChild(label);
      }

      const slice = book.chapters.slice(
        grp.startChapter,
        grp.startChapter + grp.chapterCount
      );

      slice.forEach((ch) => {
        const isCurrent = ch.index === state.chapterIndex;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `outline-item${isCurrent ? " is-current" : ""}`;
        btn.dataset.chIndex = String(ch.index);
        btn.innerHTML =
          `<span class="outline-item-title">${ch.title}</span>` +
          `<span class="outline-item-chars">${ch.chars.toLocaleString()}</span>`;
        btn.addEventListener("click", () => {
          if (!isDesktopViewport()) closeMobileOverlays();
          openChapter(ch.index, true);
        });
        frag.appendChild(btn);

        if (isCurrent && ch.subheadings && ch.subheadings.length > 0) {
          const subWrap = document.createElement("div");
          subWrap.className = "outline-sublist";
          ch.subheadings.forEach((sub) => {
            const subBtn = document.createElement("button");
            subBtn.type = "button";
            subBtn.className = "outline-subitem";
            subBtn.textContent = sub.title;
            subBtn.addEventListener("click", () => {
              if (!isDesktopViewport()) closeMobileOverlays();
              const target = els.stage.querySelector(
                `[data-block-index="${sub.blockIndex}"]`
              );
              if (target) {
                target.scrollIntoView({ behavior: "smooth", block: "start" });
              }
            });
            subWrap.appendChild(subBtn);
          });
          frag.appendChild(subWrap);
        }
      });
    });

    els.outlineScroll.innerHTML = "";
    els.outlineScroll.appendChild(frag);
    scrollActiveOutlineIntoView();
  }

  function renderCurrentChapter() {
    const styles = getComputedStyle(document.documentElement);
    const inkColor = styles.getPropertyValue("--canvas-ink").trim() || "#16181d";
    const watermarkColor =
      styles.getPropertyValue("--canvas-watermark").trim() ||
      "rgba(20,24,31,0.024)";
    const stageWidth = Math.floor(els.stage.getBoundingClientRect().width);
    if (stageWidth < 120) return;

    window.NovelCanvasTypesetter.renderChapterToStage(
      els.stage,
      state.chapterBlocks,
      state.fontInfo,
      {
        width: stageWidth,
        fontSize: state.prefs.fontSize,
        lineHeight: state.prefs.lineHeight,
        inkColor,
        watermark: state.book.watermark || "© Zi Liang",
        watermarkColor,
      }
    );
  }

  async function fetchOrCacheChapter(bookSlug, chapterIdx) {
    const cacheKey = `${bookSlug}:${chapterIdx}`;
    if (state.chapterCache.has(cacheKey)) {
      return state.chapterCache.get(cacheKey);
    }
    const ch = state.book.chapters[chapterIdx];
    const url = `./data/${bookSlug}/${ch.file}`;
    const blocks = await window.NovelVectorDecoder.fetchChapterBlocks(url);
    state.chapterCache.set(cacheKey, blocks);
    return blocks;
  }

  function prefetchChapter(bookSlug, chapterIdx) {
    if (!state.book) return;
    if (chapterIdx < 0 || chapterIdx >= state.book.chapters.length) return;
    fetchOrCacheChapter(bookSlug, chapterIdx).catch(() => {});
  }

  async function openChapter(index, scrollToTop, restoreRatio) {
    const book = state.book;
    const clamped = Math.max(0, Math.min(book.chapters.length - 1, index));
    state.chapterIndex = clamped;
    const ch = book.chapters[clamped];

    document.title = `${ch.title} · ${book.title}`;
    els.breadcrumb.textContent = `${book.title} / ${ch.title}`;
    els.groupLabel.textContent = ch.groupTitle || "";
    els.chapterTitle.textContent = ch.title;

    const statusTag = statusBadgeHtml(book.status);
    els.chapterMeta.innerHTML =
      `${statusTag}` +
      `<span>${book.author}</span>` +
      `<span>本节约 ${ch.chars.toLocaleString()} 字</span>` +
      `<span>第 ${clamped + 1} / ${book.chapters.length} 节</span>`;
    els.copyright.textContent = `${book.watermark || "© Zi Liang"} · 原创文学作品，保留所有权利`;

    els.prevBtn.disabled = clamped === 0;
    els.nextBtn.disabled = clamped >= book.chapters.length - 1;
    els.prevLabel.textContent =
      clamped > 0 ? book.chapters[clamped - 1].title : "已是首章";
    els.nextLabel.textContent =
      clamped < book.chapters.length - 1
        ? book.chapters[clamped + 1].title
        : "已是终章";

    renderOutlineSidebar();

    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("book", book.slug);
    nextUrl.searchParams.set("ch", String(clamped));
    window.history.replaceState(null, "", nextUrl.toString());

    if (scrollToTop) {
      window.scrollTo({ top: 0, behavior: "instant" });
      els.progressBar.style.width = "0%";
    }

    els.stage.innerHTML =
      '<div class="reader-status"><span class="loading-dot"></span>正在排版渲染…</div>';

    try {
      state.chapterBlocks = await fetchOrCacheChapter(book.slug, clamped);
      renderCurrentChapter();
      saveProgress(restoreRatio || 0);

      if (typeof restoreRatio === "number" && restoreRatio > 0.02) {
        requestAnimationFrame(() => {
          const maxScroll = Math.max(
            0,
            document.documentElement.scrollHeight - window.innerHeight
          );
          window.scrollTo({
            top: Math.round(maxScroll * restoreRatio),
            behavior: "instant",
          });
        });
      }

      prefetchChapter(book.slug, clamped + 1);
    } catch (err) {
      els.stage.innerHTML = `<div class="reader-status">加载失败：${err.message}</div>`;
    }
  }

  async function openBookBySlug(slug, explicitCh) {
    const book =
      state.catalog.find((b) => b.slug === slug) || state.catalog[0];
    if (!book) throw new Error("未找到小说目录");

    state.book = book;
    state.chapterIndex = 0;
    renderOutlineSidebar();

    els.stage.innerHTML =
      '<div class="reader-status"><span class="loading-dot"></span>正在载入字形与章节…</div>';

    if (state.fontCache.has(book.slug)) {
      state.fontInfo = state.fontCache.get(book.slug);
    } else {
      const fontInfo = await window.NovelVectorDecoder.fetchObfuscatedFont(
        `./data/${book.slug}/${book.fontFile}`
      );
      state.fontCache.set(book.slug, fontInfo);
      state.fontInfo = fontInfo;
    }

    let startIdx = 0;
    let restoreRatio = 0;
    if (explicitCh !== null && !Number.isNaN(Number(explicitCh))) {
      startIdx = Number(explicitCh);
    } else {
      const saved = loadProgress(book.slug);
      if (saved && typeof saved.chapterIndex === "number") {
        startIdx = saved.chapterIndex;
        restoreRatio = saved.scrollRatio || 0;
      }
    }

    await openChapter(startIdx, restoreRatio === 0, restoreRatio);
  }

  async function initReader() {
    cacheElements();
    loadPreferences();
    applyPreferences(false);
    installProtectionGuards();
    bindControls();

    const params = new URLSearchParams(window.location.search);
    const requestedSlug = params.get("book") || "cursed-knight-1";
    const explicitCh = params.get("ch");

    els.stage.innerHTML =
      '<div class="reader-status"><span class="loading-dot"></span>正在打开书阁…</div>';

    try {
      const res = await fetch("./data/books.json");
      if (!res.ok) throw new Error(`书目加载失败 (${res.status})`);
      const catalog = await res.json();
      state.catalog = catalog.books || [];
      populateBookSwitcher();
      await openBookBySlug(requestedSlug, explicitCh);
    } catch (err) {
      els.stage.innerHTML = `<div class="reader-status">初始化失败：${err.message}</div>`;
    }
  }

  document.addEventListener("DOMContentLoaded", initReader);
})();
