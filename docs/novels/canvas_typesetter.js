/*
======================================================================
CANVAS_TYPESETTER

1. Publication-grade Chinese & bilingual Canvas typesetting engine:
   Kinsoku line-breaking, full justification, 2-em paragraph indents,
   Retina high-DPI rendering, subtle diagonal copyright watermark, and
   IntersectionObserver lazy painting per paragraph canvas.
2. Calling chain:
   renderChapterToStage()
     -> layoutBlockLines()
       -> _tokenizeGlyphRuns()
       -> _applyKinsokuBreak()
     -> _createLazyBlockElement()
       -> _paintBlockCanvas()
         -> _drawSubtleWatermark()
         -> _drawJustifiedLine()
3. Initial creation (2026-12-04).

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

  const { FLAGS } = global.NovelVectorDecoder;

  /**
   * Group consecutive ASCII word glyph IDs so English words/numbers
   * do not split awkwardly mid-word across line boundaries.
   */
  function tokenizeGlyphRuns(glyphIds, dict, scale) {
    const runs = [];
    const n = glyphIds.length;
    let i = 0;

    while (i < n) {
      const id = glyphIds[i];
      const fl = dict.flags[id];

      if ((fl & FLAGS.ASCII_WORD) !== 0) {
        const start = i;
        let width = 0;
        while (i < n && (dict.flags[glyphIds[i]] & FLAGS.ASCII_WORD) !== 0) {
          width += dict.advances[glyphIds[i]] * scale;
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
          width: dict.advances[id] * scale,
          flags: fl,
        });
        i++;
      }
    }
    return runs;
  }

  /**
   * Compute wrapped lines for a single block with Chinese Kinsoku rules.
   *
   * REVIEW KEYPOINT:
   *   Lines obey both line-start forbidden punctuation (，。！？》」…)
   *   and line-end forbidden opening brackets (（《「“…). Non-final lines
   *   in normal paragraphs are flagged for full justification.
   */
  function layoutBlockLines(block, dict, maxWidth, fontSize) {
    const isSubheading = block.blockType === BLOCK_SUBHEADING;
    const isList = block.blockType === BLOCK_LIST_ITEM;
    const effectiveSize = isSubheading ? fontSize * 1.18 : fontSize;
    const scale = effectiveSize / dict.unitsPerEm;

    if (block.blockType === BLOCK_DIVIDER) {
      return { lines: [], effectiveSize, scale, isDivider: true };
    }

    const firstIndent =
      block.blockType === BLOCK_PARAGRAPH
        ? effectiveSize * 2.0
        : isList
          ? effectiveSize * 1.1
          : 0;
    const restIndent = isList ? effectiveSize * 1.1 : 0;

    const runs = tokenizeGlyphRuns(block.glyphIds, dict, scale);
    const lines = [];

    let currentRuns = [];
    let currentWidth = 0;
    let lineIndent = firstIndent;

    function pushLine(isLast) {
      // Trim trailing whitespace run for clean right-edge alignment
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

      // Skip leading whitespace on wrapped continuation lines
      if (currentRuns.length === 0 && (run.flags & FLAGS.WHITESPACE) !== 0) {
        if (lines.length > 0) continue;
      }

      const fits = currentWidth + run.width <= avail + 0.5;
      if (fits || currentRuns.length === 0) {
        currentRuns.push(run);
        currentWidth += run.width;
        continue;
      }

      // Kinsoku: avoid starting the next line with forbidden punctuation
      if ((run.flags & FLAGS.NO_LINE_START) !== 0) {
        // Allow slight hanging overflow (up to 0.55em) OR pull previous char down
        if (currentWidth + run.width <= avail + effectiveSize * 0.55) {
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

      // Kinsoku: avoid stranding an opening bracket at the end of current line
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
   * Draw an ultra-subtle diagonal author watermark inside tall paragraph canvases.
   */
  function drawSubtleWatermark(ctx, width, height, text, color) {
    if (!text || height < 52) return;
    ctx.save();
    ctx.fillStyle = color;
    ctx.font = '12px "Noto Serif SC", Georgia, serif';
    ctx.textBaseline = "middle";
    const stepX = 240;
    const stepY = 120;
    for (let y = 36; y < height + 40; y += stepY) {
      for (let x = 24; x < width + 60; x += stepX) {
        ctx.save();
        ctx.translate(x + ((y / stepY) % 2) * 80, y);
        ctx.rotate(-0.24);
        ctx.fillText(text, 0, 0);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  /**
   * Paint a single wrapped line of vector glyphs onto the Canvas 2D context.
   */
  function drawLine(ctx, line, baselineY, dict, scale, maxWidth, isSubheading) {
    const glyphIds = [];
    for (let r = 0; r < line.runs.length; r++) {
      const ids = line.runs[r].ids;
      for (let k = 0; k < ids.length; k++) {
        glyphIds.push(ids[k]);
      }
    }
    const count = glyphIds.length;
    if (count === 0) return;

    // Distribute sub-pixel residual space evenly for clean full justification
    let extraGap = 0;
    if (line.justify && count > 1) {
      const targetWidth = maxWidth - line.indent;
      const deficit = targetWidth - line.width;
      const maxAllowable = (count - 1) * (dict.unitsPerEm * scale * 0.24);
      if (deficit > 0 && deficit <= maxAllowable) {
        extraGap = deficit / (count - 1);
      }
    }

    let x = line.indent;
    for (let i = 0; i < count; i++) {
      const gid = glyphIds[i];
      const adv = dict.advances[gid] * scale;
      if ((dict.flags[gid] & FLAGS.WHITESPACE) === 0) {
        const path = dict.getPath(gid);
        ctx.save();
        ctx.translate(x, baselineY);
        ctx.scale(scale, -scale);
        ctx.fill(path);
        if (isSubheading) {
          ctx.lineWidth = 22;
          ctx.lineJoin = "round";
          ctx.stroke(path);
        }
        ctx.restore();
      }
      x += adv + extraGap;
    }
  }

  /**
   * Paint a single block's canvas at full devicePixelRatio sharpness.
   */
  function paintBlockCanvas(canvas, layout, block, dict, options) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const width = options.width;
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
    canvas.width = Math.ceil(width * dpr);
    canvas.height = Math.ceil(totalHeight * dpr);

    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, totalHeight);

    if (layout.isDivider) {
      ctx.fillStyle = options.inkColor;
      ctx.globalAlpha = 0.4;
      const cy = totalHeight / 2;
      const cx = width / 2;
      [-24, 0, 24].forEach((dx) => {
        ctx.beginPath();
        ctx.arc(cx + dx, cy, 1.8, 0, Math.PI * 2);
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

    ctx.fillStyle = options.inkColor;
    ctx.strokeStyle = options.inkColor;
    const ascentPx = (dict.ascender / dict.unitsPerEm) * layout.effectiveSize;
    const leadingTop = (lineHeightPx - layout.effectiveSize) / 2;
    const isSubheading = block.blockType === BLOCK_SUBHEADING;

    for (let i = 0; i < layout.lines.length; i++) {
      const baselineY = padTop + i * lineHeightPx + leadingTop + ascentPx;
      drawLine(
        ctx,
        layout.lines[i],
        baselineY,
        dict,
        layout.scale,
        width,
        isSubheading
      );
    }
  }

  /**
   * Render all chapter blocks into the stage element using IntersectionObserver
   * so only near-viewport canvases allocate GPU memory and paint.
   */
  function renderChapterToStage(stageEl, blocks, dict, options) {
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
            paintBlockCanvas(job.canvas, job.layout, job.block, dict, options);
            observer.unobserve(entry.target);
          }
        }
      },
      { rootMargin: "700px 0px" }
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
        dict,
        options.width,
        options.fontSize
      );
      const lineHeightPx = Math.round(layout.effectiveSize * options.lineHeight);
      const estHeight = layout.isDivider
        ? 28
        : Math.max(lineHeightPx, layout.lines.length * lineHeightPx) + 6;

      const wrapper = document.createElement("div");
      wrapper.className = `canvas-block ${typeClassMap[block.blockType] || "canvas-block--p"}`;
      wrapper.style.minHeight = `${estHeight}px`;

      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      canvas.style.width = `${options.width}px`;
      canvas.style.height = `${estHeight}px`;
      wrapper.appendChild(canvas);
      fragment.appendChild(wrapper);

      // Paint first 12 blocks synchronously so initial viewport is instantaneous
      if (i < 12) {
        paintBlockCanvas(canvas, layout, block, dict, options);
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
