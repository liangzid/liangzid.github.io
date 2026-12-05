/*
======================================================================
READER

1. Application controller for docs/novels/reader.html: loads books.json,
   book vector glyph dictionary, and per-chapter NVGC chunks; manages
   appearance preferences, TOC drawer, reading progress persistence,
   next-chapter prefetching, and anti-copy interaction guards.
2. Calling chain:
   initReader()
     -> loadPreferences() / applyPreferences()
     -> installProtectionGuards()
     -> bindControls()
     -> loadBookAndChapter()
       -> fetchGlyphDictionary()
       -> openChapter()
         -> fetchChapterBlocks()
         -> renderCurrentChapter()
         -> prefetchChapter()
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

  const DEFAULT_PREFS = {
    theme: "paper",
    fontSize: 19,
    lineHeight: 1.9,
    width: 720,
  };

  const state = {
    prefs: { ...DEFAULT_PREFS },
    book: null,
    glyphDict: null,
    chapterIndex: 0,
    chapterBlocks: null,
    chapterCache: new Map(),
    resizeTimer: null,
    lastScrollY: 0,
  };

  const els = {};

  function cacheElements() {
    els.header = document.getElementById("reader-header");
    els.headerTitle = document.getElementById("header-chapter-title");
    els.progressBar = document.getElementById("reading-progress-bar");
    els.volumeLabel = document.getElementById("chapter-volume-label");
    els.chapterTitle = document.getElementById("chapter-title");
    els.chapterMeta = document.getElementById("chapter-meta-line");
    els.stage = document.getElementById("reader-stage");
    els.prevBtn = document.getElementById("btn-prev-chapter");
    els.nextBtn = document.getElementById("btn-next-chapter");
    els.tocToggle = document.getElementById("btn-toc-toggle");
    els.tocBottom = document.getElementById("btn-toc-bottom");
    els.tocClose = document.getElementById("btn-toc-close");
    els.tocDrawer = document.getElementById("toc-drawer");
    els.tocTitle = document.getElementById("toc-book-title");
    els.tocSub = document.getElementById("toc-book-sub");
    els.tocList = document.getElementById("toc-list");
    els.settingsToggle = document.getElementById("btn-settings-toggle");
    els.settingsPopover = document.getElementById("settings-popover");
    els.backdrop = document.getElementById("overlay-backdrop");
    els.fontSizeVal = document.getElementById("val-font-size");
    els.lineHeightVal = document.getElementById("val-line-height");
    els.copyright = document.getElementById("copyright-note");
  }

  function loadPreferences() {
    try {
      const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || "{}");
      state.prefs = { ...DEFAULT_PREFS, ...saved };
    } catch (_) {
      state.prefs = { ...DEFAULT_PREFS };
    }
  }

  function savePreferences() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
    } catch (_) {
      // Ignore private browsing storage quota errors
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
          volumeTitle: ch.volumeTitle,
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

    els.fontSizeVal.textContent = `${p.fontSize} px`;
    els.lineHeightVal.textContent = p.lineHeight.toFixed(2);

    document.querySelectorAll("[data-set-theme]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.dataset.setTheme === p.theme);
    });
    document.querySelectorAll("[data-set-width]").forEach((btn) => {
      btn.classList.toggle("is-active", Number(btn.dataset.setWidth) === p.width);
    });

    if (shouldRerender && state.chapterBlocks && state.glyphDict) {
      renderCurrentChapter();
    }
  }

  /**
   * Block casual copying, context menus, dragging, and print/save shortcuts.
   *
   * REVIEW KEYPOINT:
   *   These DOM guards complement the underlying zero-plaintext Canvas
   *   architecture (even if bypassed, there is no text in the DOM).
   */
  function installProtectionGuards() {
    const prevent = (evt) => evt.preventDefault();
    ["contextmenu", "copy", "cut", "dragstart", "selectstart"].forEach((name) => {
      document.addEventListener(name, prevent);
    });

    document.addEventListener("keydown", (evt) => {
      const mod = evt.ctrlKey || evt.metaKey;
      const key = evt.key.toLowerCase();
      if (mod && (key === "c" || key === "s" || key === "p" || key === "a" || key === "u")) {
        evt.preventDefault();
        return;
      }
      if (evt.key === "Escape") {
        closeOverlays();
      } else if (evt.key === "ArrowLeft" && !mod) {
        if (state.chapterIndex > 0) openChapter(state.chapterIndex - 1, true);
      } else if (evt.key === "ArrowRight" && !mod) {
        if (state.book && state.chapterIndex < state.book.chapters.length - 1) {
          openChapter(state.chapterIndex + 1, true);
        }
      } else if (key === "t" && !mod && !evt.altKey) {
        toggleTocDrawer();
      }
    });
  }

  function closeOverlays() {
    els.tocDrawer.classList.remove("is-open");
    els.settingsPopover.classList.remove("is-open");
    els.backdrop.classList.remove("is-open");
    els.settingsToggle.classList.remove("is-active");
    els.tocToggle.classList.remove("is-active");
  }

  function toggleTocDrawer() {
    const opening = !els.tocDrawer.classList.contains("is-open");
    closeOverlays();
    if (opening) {
      els.tocDrawer.classList.add("is-open");
      els.backdrop.classList.add("is-open");
      els.tocToggle.classList.add("is-active");
      const activeItem = els.tocList.querySelector(".toc-item.is-current");
      if (activeItem) {
        activeItem.scrollIntoView({ block: "center", behavior: "instant" });
      }
    }
  }

  function toggleSettingsPopover() {
    const opening = !els.settingsPopover.classList.contains("is-open");
    closeOverlays();
    if (opening) {
      els.settingsPopover.classList.add("is-open");
      els.settingsToggle.classList.add("is-active");
    }
  }

  function bindControls() {
    els.tocToggle.addEventListener("click", toggleTocDrawer);
    els.tocBottom.addEventListener("click", toggleTocDrawer);
    els.tocClose.addEventListener("click", closeOverlays);
    els.backdrop.addEventListener("click", closeOverlays);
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
        closeOverlays();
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
      state.prefs.fontSize = Math.min(26, state.prefs.fontSize + 1);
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
        2.3,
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

    // Responsive re-typeset on viewport width changes / phone rotation
    window.addEventListener("resize", () => {
      clearTimeout(state.resizeTimer);
      state.resizeTimer = setTimeout(() => {
        if (state.chapterBlocks && state.glyphDict) {
          renderCurrentChapter();
        }
      }, 140);
    });

    // Auto-hide top bar on scroll down + update reading progress bar
    let progressSaveTimer = null;
    window.addEventListener(
      "scroll",
      () => {
        const y = window.scrollY;
        const maxScroll = Math.max(
          1,
          document.documentElement.scrollHeight - window.innerHeight
        );
        const ratio = Math.max(0, Math.min(1, y / maxScroll));
        els.progressBar.style.width = `${(ratio * 100).toFixed(1)}%`;

        if (y > 90 && y > state.lastScrollY + 8) {
          els.header.classList.add("is-hidden");
        } else if (y < state.lastScrollY - 8 || y < 60) {
          els.header.classList.remove("is-hidden");
        }
        state.lastScrollY = y;

        clearTimeout(progressSaveTimer);
        progressSaveTimer = setTimeout(() => saveProgress(ratio), 300);
      },
      { passive: true }
    );
  }

  function renderTocDrawer() {
    const book = state.book;
    els.tocTitle.textContent = book.title;
    els.tocSub.textContent = `${book.chapters.length} 节 · ${(book.totalChars / 10000).toFixed(1)} 万字`;

    const frag = document.createDocumentFragment();
    book.volumes.forEach((vol) => {
      const volHeader = document.createElement("div");
      volHeader.className = "toc-volume-heading";
      volHeader.textContent = vol.title;
      frag.appendChild(volHeader);

      const slice = book.chapters.slice(
        vol.startChapter,
        vol.startChapter + vol.chapterCount
      );
      slice.forEach((ch) => {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "toc-item";
        item.dataset.chIndex = String(ch.index);
        item.innerHTML =
          `<span>${ch.title}</span>` +
          `<span class="toc-item-chars">${ch.chars.toLocaleString()} 字</span>`;
        item.addEventListener("click", () => {
          closeOverlays();
          openChapter(ch.index, true);
        });
        frag.appendChild(item);
      });
    });

    els.tocList.innerHTML = "";
    els.tocList.appendChild(frag);
  }

  function highlightCurrentTocItem() {
    els.tocList.querySelectorAll(".toc-item").forEach((el) => {
      el.classList.toggle(
        "is-current",
        Number(el.dataset.chIndex) === state.chapterIndex
      );
    });
  }

  function renderCurrentChapter() {
    const styles = getComputedStyle(document.documentElement);
    const inkColor = styles.getPropertyValue("--canvas-ink").trim() || "#29231d";
    const watermarkColor =
      styles.getPropertyValue("--canvas-watermark").trim() ||
      "rgba(68,52,34,0.036)";
    const stageWidth = Math.floor(els.stage.getBoundingClientRect().width);
    if (stageWidth < 120) return;

    window.NovelCanvasTypesetter.renderChapterToStage(
      els.stage,
      state.chapterBlocks,
      state.glyphDict,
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

  async function fetchOrCacheChapter(chapterIdx) {
    if (state.chapterCache.has(chapterIdx)) {
      return state.chapterCache.get(chapterIdx);
    }
    const ch = state.book.chapters[chapterIdx];
    const url = `./data/${state.book.slug}/${ch.file}`;
    const blocks = await window.NovelVectorDecoder.fetchChapterBlocks(url);
    state.chapterCache.set(chapterIdx, blocks);
    return blocks;
  }

  function prefetchChapter(chapterIdx) {
    if (!state.book) return;
    if (chapterIdx < 0 || chapterIdx >= state.book.chapters.length) return;
    if (state.chapterCache.has(chapterIdx)) return;
    fetchOrCacheChapter(chapterIdx).catch(() => {});
  }

  async function openChapter(index, scrollToTop, restoreRatio) {
    const book = state.book;
    const clamped = Math.max(0, Math.min(book.chapters.length - 1, index));
    state.chapterIndex = clamped;
    const ch = book.chapters[clamped];

    document.title = `${ch.title} · ${book.title}`;
    els.headerTitle.textContent = `${book.title} · ${ch.title}`;
    els.volumeLabel.textContent = ch.volumeTitle;
    els.chapterTitle.textContent = ch.title;
    els.chapterMeta.textContent = `${book.author}  ·  本节约 ${ch.chars.toLocaleString()} 字  ·  ${clamped + 1} / ${book.chapters.length}`;
    els.copyright.textContent = `${book.watermark || "© Zi Liang"} · 原创文学作品，保留所有权利`;

    els.prevBtn.disabled = clamped === 0;
    els.nextBtn.disabled = clamped >= book.chapters.length - 1;
    els.prevBtn.querySelector("span").textContent =
      clamped > 0 ? `上一章：${book.chapters[clamped - 1].title}` : "已是首章";
    els.nextBtn.querySelector("span").textContent =
      clamped < book.chapters.length - 1
        ? `下一章：${book.chapters[clamped + 1].title}`
        : "已是终章";

    highlightCurrentTocItem();

    // Update URL cleanly without reloading
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set("book", book.slug);
    nextUrl.searchParams.set("ch", String(clamped));
    window.history.replaceState(null, "", nextUrl.toString());

    if (scrollToTop) {
      window.scrollTo({ top: 0, behavior: "instant" });
      els.header.classList.remove("is-hidden");
      els.progressBar.style.width = "0%";
    }

    els.stage.innerHTML =
      '<div class="reader-status"><span class="loading-dot"></span>正在排版渲染…</div>';

    try {
      state.chapterBlocks = await fetchOrCacheChapter(clamped);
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

      // Silently prefetch next chapter for zero-latency turning
      prefetchChapter(clamped + 1);
    } catch (err) {
      els.stage.innerHTML = `<div class="reader-status">加载失败：${err.message}</div>`;
    }
  }

  async function initReader() {
    cacheElements();
    loadPreferences();
    applyPreferences(false);
    installProtectionGuards();
    bindControls();

    const params = new URLSearchParams(window.location.search);
    const requestedSlug = params.get("book") || "paomian";
    const explicitCh = params.get("ch");

    els.stage.innerHTML =
      '<div class="reader-status"><span class="loading-dot"></span>正在载入字形与章节…</div>';

    try {
      const res = await fetch("./data/books.json");
      if (!res.ok) throw new Error(`书目加载失败 (${res.status})`);
      const catalog = await res.json();
      const book =
        catalog.books.find((b) => b.slug === requestedSlug) || catalog.books[0];
      if (!book) throw new Error("未找到小说目录");

      state.book = book;
      renderTocDrawer();

      state.glyphDict = await window.NovelVectorDecoder.fetchGlyphDictionary(
        `./data/${book.slug}/${book.glyphFile}`
      );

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
    } catch (err) {
      els.stage.innerHTML = `<div class="reader-status">初始化失败：${err.message}</div>`;
    }
  }

  document.addEventListener("DOMContentLoaded", initReader);
})();
