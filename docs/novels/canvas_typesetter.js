/*
======================================================================
CANVAS_TYPESETTER

1. Razor-sharp Canvas Chinese typesetting engine powered by native
   browser font rasterization (FontFace PUA-shuffled WOFF2 + pixel-
   snapped ctx.fillText), Chinese Kinsoku line-breaking, full
   justification, subheading anchors, subtle watermark, and
   IntersectionObserver lazy painting.
2. Calling chain:
   renderChapterToStage()
     -> layoutBlockLines()
       -> _tokenizeGlyphRuns()
     -> paintBlockCanvas()
       -> _drawSubtleWatermark()
       -> _drawLine()
3. Modification history:
   - 2026-12-04 v1: Path2D outline renderer (soft on 1x displays).
   - 2026-12-04 v2: Switched to native hinted ctx.fillText() with
     physical pixel snapping for crystal-clear typography on both 1x
     and high-DPI displays.

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
*/

(function (global) {
  "use strict";

  const BLOCK_PARAGRAPH = 0;
  const BLOCK_SUBHEADING = 1;
  const BLOCK_LIST_ITEM = 2;
  const BLOCK_DIVIDER = 4;

  const { FLAGS, SPACE_GLYPH_ID } = global.NovelVectorDecoder;

  function glyphAdvance(gid, fontInfo) {
    return gid === SPACE_GLYPH_ID
      ? fontInfo.spaceAdvance
      : fontInfo.advances[gid];
  }

  function glyphFlags(gid, fontInfo) {
    return gid === SPACE_GLYPH_ID ? FLAGS.WHITESPACE : fontInfo.flags[gid];
  }

  /**
   * Group consecutive ASCII word glyphs so English/numbers wrap cleanly.
   */
  function tokenizeGlyphRuns(glyphIds, fontInfo, scale) {
    const runs = [];
    const n = glyphIds.length;
    let i = 0;

    while (i < n) {
      const id = glyphIds[i];
      const fl = glyphFlags(id, fontInfo);

      if ((fl & FLAGS.ASCII_WORD) !== 0) {
        const start = i;
        let width = 0;
        while (
          i < n &&
          (glyphFlags(glyphIds[i], fontInfo) & FLAGS.ASCII_WORD) !== 0
        ) {
          width += glyphAdvance(glyphIds[i], fontInfo) * scale;
          i++;
        }
        runs.push({
          ids: glyphIds.subarray(start, i),
          width,
          flags: FLAGS.ASCII_WORD,
        });
      } else {
        runs.push({
          ids: glyphIds.subarray(i, i + 1),
          width: glyphAdvance(id, fontInfo) * scale,
          flags: fl,
        });
        i++;
      }
    }
    return runs;
  }

  /**
   * Wrap a single block into lines obeying Chinese Kinsoku rules.
   */
  function layoutBlockLines(block, fontInfo, maxWidth, fontSize) {
    const isSubheading = block.blockType === BLOCK_SUBHEADING;
    const isList = block.blockType === BLOCK_LIST_ITEM;
    const effectiveSize = isSubheading ? Math.round(fontSize * 1.2) : fontSize;
    const scale = effectiveSize / fontInfo.unitsPerEm;

    if (block.blockType === BLOCK_DIVIDER) {
      return { lines: [], effectiveSize, scale, isDivider: true };
    }

    const firstIndent =
      block.blockType === BLOCK_PARAGRAPH
        ? effectiveSize * 2.0
        : isList
          ? effectiveSize * 1.0
          : 0;
    const restIndent = isList ? effectiveSize * 1.0 : 0;

    const runs = tokenizeGlyphRuns(block.glyphIds, fontInfo, scale);
    const lines = [];

    let currentRuns = [];
    let currentWidth = 0;
    let lineIndent = firstIndent;

    function pushLine(isLast) {
      while (
        currentRuns.length > 0 &&
        (currentRuns[currentRuns.length - 1].flags & FLAGS.WHITESPACE) !== 0
      ) {
        const dropped = currentRuns.pop();
        currentWidth -= dropped.width;
      }
      lines.push({
        runs: currentRuns,
        width: currentWidth,
        indent: lineIndent,
        justify: !isLast && block.blockType === BLOCK_PARAGRAPH,
      });
      currentRuns = [];
      currentWidth = 0;
      lineIndent = restIndent;
    }

    for (let idx = 0; idx < runs.length; idx++) {
      const run = runs[idx];
      const avail = maxWidth - lineIndent;

      if (currentRuns.length === 0 && (run.flags & FLAGS.WHITESPACE) !== 0) {
        if (lines.length > 0) continue;
      }

      const fits = currentWidth + run.width <= avail + 0.5;
      if (fits || currentRuns.length === 0) {
        currentRuns.push(run);
        currentWidth += run.width;
        continue;
      }

      if ((run.flags & FLAGS.NO_LINE_START) !== 0) {
        if (currentWidth + run.width <= avail + effectiveSize * 0.52) {
          currentRuns.push(run);
          currentWidth += run.width;
          pushLine(false);
          continue;
        }
        if (currentRuns.length > 1) {
          const moved = currentRuns.pop();
          currentWidth -= moved.width;
          pushLine(false);
          currentRuns.push(moved, run);
          currentWidth = moved.width + run.width;
          continue;
        }
      }

      const lastRun = currentRuns[currentRuns.length - 1];
      if (currentRuns.length > 1 && (lastRun.flags & FLAGS.NO_LINE_END) !== 0) {
        const moved = currentRuns.pop();
        currentWidth -= moved.width;
        pushLine(false);
        currentRuns.push(moved, run);
        currentWidth = moved.width + run.width;
        continue;
      }

      pushLine(false);
      if ((run.flags & FLAGS.WHITESPACE) === 0) {
        currentRuns.push(run);
        currentWidth = run.width;
      }
    }

    if (currentRuns.length > 0) {
      pushLine(true);
    }

    return { lines, effectiveSize, scale, isDivider: false };
  }

  /**
   * Draw an ultra-subtle diagonal copyright watermark behind tall paragraphs.
   */
  function drawSubtleWatermark(ctx, width, height, text, color) {
    if (!text || height < 64) return;
    ctx.save();
    ctx.fillStyle = color;
    ctx.font = '12px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.textBaseline = "middle";
    const stepX = 260;
    const stepY = 130;
    for (let y = 40; y < height + 40; y += stepY) {
      for (let x = 30; x < width + 60; x += stepX) {
        ctx.save();
        ctx.translate(x + ((y / stepY) % 2) * 90, y);
        ctx.rotate(-0.24);
        ctx.fillText(text, 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  /**
   * Snap a logical CSS coordinate onto the exact physical pixel grid.
   */
  function snapPx(val, dpr) {
    return Math.round(val * dpr) / dpr;
  }

  /**
   * Paint one justified line using native hinted ctx.fillText() on PUA glyphs.
   *
   * REVIEW KEYPOINT:
   *   Using ctx.fillText() with our in-memory PUA-shuffled WOFF2 font and
   *   physical pixel snapping produces 100% native OS text crispness while
   *   keeping DOM plaintext completely empty.
   */
  function drawLine(
    ctx,
    line,
    baselineY,
    fontInfo,
    scale,
    maxWidth,
    dpr,
    isSubheading
  ) {
    const glyphIds = [];
    for (let r = 0; r < line.runs.length; r++) {
      const ids = line.runs[r].ids;
      for (let k = 0; k < ids.length; k++) {
        glyphIds.push(ids[k]);
      }
    }
    const count = glyphIds.length;
    if (count === 0) return;

    let extraGap = 0;
    if (line.justify && count > 1) {
      const targetWidth = maxWidth - line.indent;
      const deficit = targetWidth - line.width;
      const maxAllowable = (count - 1) * (fontInfo.unitsPerEm * scale * 0.24);
      if (deficit > 0 && deficit <= maxAllowable) {
        extraGap = deficit / (count - 1);
      }
    }

    const snappedY = snapPx(baselineY, dpr);
    let x = line.indent;

    for (let i = 0; i < count; i++) {
      const gid = glyphIds[i];
      const adv = glyphAdvance(gid, fontInfo) * scale;
      if (gid !== SPACE_GLYPH_ID) {
        const ch = String.fromCharCode(fontInfo.puaBase + gid);
        const sx = snapPx(x, dpr);
        ctx.fillText(ch, sx, snappedY);
        if (isSubheading) {
          ctx.fillText(ch, sx + 0.45, snappedY);
        }
      }
      x += adv + extraGap;
    }
  }

  /**
   * Paint a single paragraph block onto its dedicated crisp <canvas>.
   */
  function paintBlockCanvas(canvas, layout, block, fontInfo, options) {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.floor(options.width);
    const lineHeightPx = Math.round(layout.effectiveSize * options.lineHeight);
    const padTop = 2;
    const padBottom = 4;

    const totalHeight = layout.isDivider
      ? 28
      : Math.max(lineHeightPx, layout.lines.length * lineHeightPx) +
        padTop +
        padBottom;

    canvas.style.width = `${width}px`;
    canvas.style.height = `${totalHeight}px`;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(totalHeight * dpr);

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, totalHeight);

    if (layout.isDivider) {
      ctx.fillStyle = options.inkColor;
      ctx.globalAlpha = 0.35;
      const cy = totalHeight / 2;
      const cx = width / 2;
      [-22, 0, 22].forEach((dx) => {
        ctx.beginPath();
        ctx.arc(cx + dx, cy, 1.6, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
      return;
    }

    if (options.watermark) {
      drawSubtleWatermark(
        ctx,
        width,
        totalHeight,
        options.watermark,
        options.watermarkColor
      );
    }

    const isSubheading = block.blockType === BLOCK_SUBHEADING;
    ctx.fillStyle = options.inkColor;
    ctx.textBaseline = "alphabetic";
    ctx.font = `${isSubheading ? "600 " : ""}${layout.effectiveSize}px "${fontInfo.familyName}"`;

    const ascentPx = (fontInfo.ascender / fontInfo.unitsPerEm) * layout.effectiveSize;
    const leadingTop = (lineHeightPx - layout.effectiveSize) / 2;

    for (let i = 0; i < layout.lines.length; i++) {
      const baselineY = padTop + i * lineHeightPx + leadingTop + ascentPx;
      drawLine(
        ctx,
        layout.lines[i],
        baselineY,
        fontInfo,
        layout.scale,
        width,
        dpr,
        isSubheading
      );
    }
  }

  /**
   * Render all blocks of a chapter into stageEl using lazy IntersectionObserver.
   */
  function renderChapterToStage(stageEl, blocks, fontInfo, options) {
    if (stageEl._observer) {
      stageEl._observer.disconnect();
      stageEl._observer = null;
    }
    stageEl.innerHTML = "";

    const fragment = document.createDocumentFragment();
    const pendingJobs = new WeakMap();

    const observer = new IntersectionObserver(
      (entries) => {
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i];
          if (!entry.isIntersecting) continue;
          const job = pendingJobs.get(entry.target);
          if (job && !job.painted) {
            job.painted = true;
            paintBlockCanvas(job.canvas, job.layout, job.block, fontInfo, options);
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "800px 0px" }
    );

    const typeClassMap = {
      [BLOCK_PARAGRAPH]: "canvas-block--p",
      [BLOCK_SUBHEADING]: "canvas-block--h3",
      [BLOCK_LIST_ITEM]: "canvas-block--li",
      [BLOCK_DIVIDER]: "canvas-block--divider",
    };

    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      const layout = layoutBlockLines(
        block,
        fontInfo,
        options.width,
        options.fontSize
      );
      const lineHeightPx = Math.round(layout.effectiveSize * options.lineHeight);
      const estHeight = layout.isDivider
        ? 28
        : Math.max(lineHeightPx, layout.lines.length * lineHeightPx) + 6;

      const wrapper = document.createElement("div");
      wrapper.className = `canvas-block ${typeClassMap[block.blockType] || "canvas-block--p"}`;
      wrapper.dataset.blockIndex = String(i);
      wrapper.style.minHeight = `${estHeight}px`;

      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.style.width = `${Math.floor(options.width)}px`;
      canvas.style.height = `${estHeight}px`;
      wrapper.appendChild(canvas);
      fragment.appendChild(wrapper);

      if (i < 16) {
        paintBlockCanvas(canvas, layout, block, fontInfo, options);
      } else {
        pendingJobs.set(wrapper, { canvas, layout, block, painted: false });
        observer.observe(wrapper);
      }
    }

    stageEl.appendChild(fragment);
    stageEl._observer = observer;
  }

  global.NovelCanvasTypesetter = {
    renderChapterToStage,
  };
})(window);
