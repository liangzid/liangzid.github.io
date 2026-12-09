/*
======================================================================
VECTOR_DECODER

1. Decode XOR-stream-masked NVGF (obfuscated PUA-shuffled WOFF2 font
   loaded into browser FontFace API + glyph metrics) and NVGC (gzipped
   shuffled glyph-ID chapter blocks) with zero plaintext exposure.
2. Calling chain:
   fetchObfuscatedFont()
     -> _unwrapMaskedEnvelope(compressed=false)
       -> _applyXorshift32Mask()
     -> _parseAndRegisterFont()
       -> new FontFace() -> document.fonts.add()
   fetchChapterBlocks()
     -> _unwrapMaskedEnvelope(compressed=true)
     -> _parseChapterBlocks()
3. Modification history:
   - 2026-12-04 v1: NVGD raw Path2D vector decoder.
   - 2026-12-04 v2: NVGF PUA-shuffled WOFF2 FontFace loader for 100%
     native hinted sharpness in Canvas fillText().

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
*/

(function (global) {
  "use strict";

  const XOR_SALT = 0xa5c391e7;
  const XOR_FALLBACK = 0x6d2b79f5;
  const SPACE_GLYPH_ID = 0xffff;

  // Glyph flag masks matching font_obfuscator.py
  const FLAGS = {
    NO_LINE_START: 0x01,
    NO_LINE_END: 0x02,
    WHITESPACE: 0x04,
    FULLWIDTH: 0x08,
    ASCII_WORD: 0x10,
  };

  let fontCounter = 0;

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
        "当前浏览器版本过旧，不支持 DecompressionStream，请升级浏览器后阅读。"
      );
    }
    const stream = new Blob([compressedBytes])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }

  /**
   * Verify 12-byte envelope magic, unmask XOR stream, and optionally gunzip.
   */
  async function unwrapMaskedEnvelope(arrayBuffer, expectedMagic, compressed) {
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
    const unmasked = applyXorshift32Mask(masked, seed);
    return compressed ? gunzipBytes(unmasked) : unmasked;
  }

  /**
   * Parse NVGF payload and register its PUA-shuffled WOFF2 into document.fonts.
   *
   * REVIEW KEYPOINT:
   *   The WOFF2 bytes live only in memory as a FontFace object mapped to
   *   randomized Private Use Area codepoints, enabling native OS hinting
   *   and crisp Canvas fillText() rendering without exposing plaintext.
   */
  async function parseAndRegisterFont(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;

    const version = view.getUint8(offset);
    offset += 1;
    if (version !== 2) {
      throw new Error(`不支持的字形包版本: ${version}`);
    }

    const unitsPerEm = view.getUint16(offset, true);
    offset += 2;
    const ascender = view.getInt16(offset, true);
    offset += 2;
    const descender = view.getInt16(offset, true);
    offset += 2;
    const spaceAdvance = view.getUint16(offset, true);
    offset += 2;
    const puaBase = view.getUint16(offset, true);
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

    const woff2Len = view.getUint32(offset, true);
    offset += 4;
    const woff2Bytes = bytes.slice(offset, offset + woff2Len);

    const familyName = `NvlFont_${++fontCounter}_${Date.now().toString(36)}`;
    const face = new FontFace(familyName, woff2Bytes);
    await face.load();
    document.fonts.add(face);

    return {
      familyName,
      unitsPerEm,
      ascender,
      descender,
      spaceAdvance,
      puaBase,
      glyphCount,
      advances,
      flags,
    };
  }

  /**
   * Parse decompressed NVGC v2 payload into chapter block objects.
   */
  function parseChapterBlocks(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let offset = 0;

    const version = view.getUint8(offset);
    offset += 1;
    if (version !== 2) {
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

  async function fetchObfuscatedFont(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`字形包加载失败 (${res.status})`);
    const raw = await unwrapMaskedEnvelope(
      await res.arrayBuffer(),
      "NVGF",
      false
    );
    return parseAndRegisterFont(raw);
  }

  async function fetchChapterBlocks(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`章节内容加载失败 (${res.status})`);
    const raw = await unwrapMaskedEnvelope(
      await res.arrayBuffer(),
      "NVGC",
      true
    );
    return parseChapterBlocks(raw);
  }

  global.NovelVectorDecoder = {
    FLAGS,
    SPACE_GLYPH_ID,
    fetchObfuscatedFont,
    fetchChapterBlocks,
  };
})(window);
