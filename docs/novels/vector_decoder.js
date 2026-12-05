/*
======================================================================
VECTOR_DECODER

1. Decode XOR-stream-masked, gzip-compressed NVGD (vector glyph
   dictionary) and NVGC (chapter glyph-ID block) binary bundles in
   the browser with lazy Path2D caching.
2. Calling chain:
   fetchGlyphDictionary()
     -> _unwrapMaskedEnvelope()
       -> _applyXorshift32Mask()
       -> _gunzipBytes()
     -> _parseGlyphDictionary()
       -> _decodeZigzagVarint()
   fetchChapterBlocks()
     -> _unwrapMaskedEnvelope()
     -> _parseChapterBlocks()
3. Initial creation (2026-12-04).

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
*/

(function (global) {
  "use strict";

  const XOR_SALT = 0xa5c391e7;
  const XOR_FALLBACK = 0x6d2b79f5;

  const OP_MOVE_TO = 0;
  const OP_LINE_TO = 1;
  const OP_QUAD_TO = 2;
  const OP_CURVE_TO = 3;
  const OP_CLOSE = 4;
  const OP_END_GLYPH = 255;

  // Glyph flag masks matching glyph_extractor.py
  const FLAGS = {
    NO_LINE_START: 0x01,
    NO_LINE_END: 0x02,
    WHITESPACE: 0x04,
    FULLWIDTH: 0x08,
    ASCII_WORD: 0x10,
  };

  /**
   * Symmetric xorshift32 stream unmasker (bit-identical to binary_packer.py).
   */
  function applyXorshift32Mask(bytes, seed) {
    let state = (seed ^ XOR_SALT) >>> 0;
    if (state === 0) state = XOR_FALLBACK;

    const out = new Uint8Array(bytes.length);
    const len = bytes.length;
    for (let i = 0; i < len; i += 4) {
      state = (state ^ ((state << 13) >>> 0)) >>> 0;
      state = (state ^ (state >>> 17)) >>> 0;
      state = (state ^ ((state << 5) >>> 0)) >>> 0;
      out[i] = bytes[i] ^ (state & 0xff);
      if (i + 1 < len) out[i + 1] = bytes[i + 1] ^ ((state >>> 8) & 0xff);
      if (i + 2 < len) out[i + 2] = bytes[i + 2] ^ ((state >>> 16) & 0xff);
      if (i + 3 < len) out[i + 3] = bytes[i + 3] ^ ((state >>> 24) & 0xff);
    }
    return out;
  }

  /**
   * Decompress a gzip byte array using the standard Web DecompressionStream API.
   */
  async function gunzipBytes(compressedBytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error(
        "当前浏览器版本过旧，不支持 DecompressionStream，请升级至现代浏览器阅读。"
      );
    }
    const stream = new Blob([compressedBytes])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  /**
   * Verify envelope magic, unmask XOR stream, and gunzip raw payload.
   */
  async function unwrapMaskedEnvelope(arrayBuffer, expectedMagic) {
    const view = new DataView(arrayBuffer);
    const magic =
      String.fromCharCode(view.getUint8(0)) +
      String.fromCharCode(view.getUint8(1)) +
      String.fromCharCode(view.getUint8(2)) +
      String.fromCharCode(view.getUint8(3));
    if (magic !== expectedMagic) {
      throw new Error(`无效的数据包格式: ${magic}`);
    }
    const seed = view.getUint32(4, true);
    const payloadLen = view.getUint32(8, true);
    const masked = new Uint8Array(arrayBuffer, 12, payloadLen);
    const compressed = applyXorshift32Mask(masked, seed);
    return gunzipBytes(compressed);
  }

  /**
   * Decode a zigzag-encoded unsigned LEB128 signed integer from a byte cursor.
   */
  function readZigzagVarint(bytes, cursor) {
    let result = 0;
    let shift = 0;
    while (true) {
      const b = bytes[cursor.pos++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    return (result >>> 1) ^ -(result & 1);
  }

  /**
   * Parse decompressed NVGD payload into an indexed glyph dictionary
   * with on-demand Path2D compilation and caching.
   *
   * REVIEW KEYPOINT:
   *   Path2D objects are built lazily per glyph ID on first draw, so
   *   initial chapter load parses metadata in <5ms with minimal memory.
   */
  function parseGlyphDictionary(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;

    const version = view.getUint8(offset);
    offset += 1;
    if (version !== 1) {
      throw new Error(`不支持的字形字典版本: ${version}`);
    }

    const unitsPerEm = view.getUint16(offset, true);
    offset += 2;
    const quant = view.getUint8(offset);
    offset += 1;
    const ascender = view.getInt16(offset, true);
    offset += 2;
    const descender = view.getInt16(offset, true);
    offset += 2;
    const glyphCount = view.getUint16(offset, true);
    offset += 2;

    const advances = new Uint16Array(glyphCount);
    const flags = new Uint8Array(glyphCount);
    for (let i = 0; i < glyphCount; i++) {
      advances[i] = view.getUint16(offset, true);
      flags[i] = view.getUint8(offset + 2);
      offset += 3;
    }

    const opsLen = view.getUint32(offset, true);
    offset += 4;
    const opsBytes = bytes.subarray(offset, offset + opsLen);
    offset += opsLen;

    const coordsLen = view.getUint32(offset, true);
    offset += 4;
    const coordsBytes = bytes.subarray(offset, offset + coordsLen);

    // Pre-index each glyph's slice start in opsBytes and coordsBytes
    const opsOffsets = new Uint32Array(glyphCount);
    const coordOffsets = new Uint32Array(glyphCount);
    let opPos = 0;
    const coordCursor = { pos: 0 };

    for (let g = 0; g < glyphCount; g++) {
      opsOffsets[g] = opPos;
      coordOffsets[g] = coordCursor.pos;
      while (opPos < opsLen) {
        const op = opsBytes[opPos++];
        if (op === OP_END_GLYPH) break;
        let pairCount = 0;
        if (op === OP_MOVE_TO || op === OP_LINE_TO) pairCount = 1;
        else if (op === OP_QUAD_TO) pairCount = 2;
        else if (op === OP_CURVE_TO) pairCount = 3;
        for (let p = 0; p < pairCount * 2; p++) {
          readZigzagVarint(coordsBytes, coordCursor);
        }
      }
    }

    const pathCache = new Array(glyphCount);

    function getPath(glyphId) {
      const cached = pathCache[glyphId];
      if (cached !== undefined) return cached;

      const path = new Path2D();
      let pos = opsOffsets[glyphId];
      const cc = { pos: coordOffsets[glyphId] };
      let cx = 0;
      let cy = 0;

      while (pos < opsLen) {
        const op = opsBytes[pos++];
        if (op === OP_END_GLYPH) break;
        if (op === OP_CLOSE) {
          path.closePath();
          continue;
        }
        if (op === OP_MOVE_TO) {
          cx += readZigzagVarint(coordsBytes, cc);
          cy += readZigzagVarint(coordsBytes, cc);
          path.moveTo(cx * quant, cy * quant);
        } else if (op === OP_LINE_TO) {
          cx += readZigzagVarint(coordsBytes, cc);
          cy += readZigzagVarint(coordsBytes, cc);
          path.lineTo(cx * quant, cy * quant);
        } else if (op === OP_QUAD_TO) {
          cx += readZigzagVarint(coordsBytes, cc);
          cy += readZigzagVarint(coordsBytes, cc);
          const x1 = cx * quant;
          const y1 = cy * quant;
          cx += readZigzagVarint(coordsBytes, cc);
          cy += readZigzagVarint(coordsBytes, cc);
          path.quadraticCurveTo(x1, y1, cx * quant, cy * quant);
        } else if (op === OP_CURVE_TO) {
          cx += readZigzagVarint(coordsBytes, cc);
          cy += readZigzagVarint(coordsBytes, cc);
          const x1 = cx * quant;
          const y1 = cy * quant;
          cx += readZigzagVarint(coordsBytes, cc);
          cy += readZigzagVarint(coordsBytes, cc);
          const x2 = cx * quant;
          const y2 = cy * quant;
          cx += readZigzagVarint(coordsBytes, cc);
          cy += readZigzagVarint(coordsBytes, cc);
          path.bezierCurveTo(x1, y1, x2, y2, cx * quant, cy * quant);
        }
      }

      pathCache[glyphId] = path;
      return path;
    }

    return {
      unitsPerEm,
      ascender,
      descender,
      glyphCount,
      advances,
      flags,
      getPath,
    };
  }

  /**
   * Parse decompressed NVGC payload into chapter block objects.
   */
  function parseChapterBlocks(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;

    const version = view.getUint8(offset);
    offset += 1;
    if (version !== 1) {
      throw new Error(`不支持的章节格式版本: ${version}`);
    }

    const blockCount = view.getUint32(offset, true);
    offset += 4;
    const blocks = new Array(blockCount);

    for (let i = 0; i < blockCount; i++) {
      const blockType = view.getUint8(offset);
      offset += 1;
      const glyphCount = view.getUint32(offset, true);
      offset += 4;

      const glyphIds = new Uint16Array(glyphCount);
      for (let j = 0; j < glyphCount; j++) {
        glyphIds[j] = view.getUint16(offset, true);
        offset += 2;
      }
      blocks[i] = { blockType, glyphIds };
    }
    return blocks;
  }

  async function fetchGlyphDictionary(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`字形包加载失败 (${res.status})`);
    const raw = await unwrapMaskedEnvelope(await res.arrayBuffer(), "NVGD");
    return parseGlyphDictionary(raw);
  }

  async function fetchChapterBlocks(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`章节内容加载失败 (${res.status})`);
    const raw = await unwrapMaskedEnvelope(await res.arrayBuffer(), "NVGC");
    return parseChapterBlocks(raw);
  }

  global.NovelVectorDecoder = {
    FLAGS,
    fetchGlyphDictionary,
    fetchChapterBlocks,
  };
})(window);
