"""
======================================================================
BINARY_PACKER

1. Serialize ObfuscatedFontBundle (NVGF) and Chapter blocks (NVGC)
   into XOR-stream-masked binary bundles with zero plaintext leakage.
2. Calling chain:
   pack_obfuscated_font()
     -> _serialize_font_payload()
     -> _wrap_masked_envelope(compress=False)
       -> _apply_xorshift32_mask()
   pack_chapter_blocks()
     -> _serialize_chapter_payload()
     -> _wrap_masked_envelope(compress=True)
       -> _apply_xorshift32_mask()
3. Modification history:
   - 2026-12-04 v1: NVGD vector path dictionary + NVGC chapter packer.
   - 2026-12-04 v2: Switched to NVGF (uncompressed masked WOFF2 + glyph
     metrics) for instant browser decoding and razor-sharp hinted text.

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
"""

from __future__ import annotations

import gzip
import secrets
import struct

from novel_builder.font_obfuscator import (
    ObfuscatedFontBundle,
    SPACE_GLYPH_ID,
)
from novel_builder.org_parser import Chapter

MAGIC_FONT_BUNDLE = b"NVGF"
MAGIC_CHAPTER = b"NVGC"
FORMAT_VERSION = 2

# Shared constants with docs/novels/vector_decoder.js
_XOR_SALT = 0xA5C391E7
_XOR_FALLBACK_STATE = 0x6D2B79F5


def _apply_xorshift32_mask(data: bytes, seed: int) -> bytes:
    """XOR-mask bytes with a deterministic xorshift32 stream (symmetric)."""
    state = (seed ^ _XOR_SALT) & 0xFFFFFFFF
    if state == 0:
        state = _XOR_FALLBACK_STATE

    out = bytearray(data)
    length = len(out)
    idx = 0
    while idx < length:
        state ^= (state << 13) & 0xFFFFFFFF
        state ^= (state >> 17) & 0xFFFFFFFF
        state ^= (state << 5) & 0xFFFFFFFF
        out[idx] ^= state & 0xFF
        if idx + 1 < length:
            out[idx + 1] ^= (state >> 8) & 0xFF
        if idx + 2 < length:
            out[idx + 2] ^= (state >> 16) & 0xFF
        if idx + 3 < length:
            out[idx + 3] ^= (state >> 24) & 0xFF
        idx += 4
    return bytes(out)


def _wrap_masked_envelope(
    magic: bytes,
    raw_payload: bytes,
    compress: bool,
) -> bytes:
    """Optionally gzip payload and wrap in a 12-byte XOR-masked header."""
    body = (
        gzip.compress(raw_payload, compresslevel=9, mtime=0)
        if compress
        else raw_payload
    )
    seed = secrets.randbits(32)
    masked = _apply_xorshift32_mask(body, seed)
    header = struct.pack("<4sII", magic, seed, len(body))
    return header + masked


def _serialize_font_payload(bundle: ObfuscatedFontBundle) -> bytes:
    """Encode glyph metrics + shuffled PUA WOFF2 bytes into NVGF payload.

    Binary layout (little-endian):
      uint8   version (2)
      uint16  units_per_em
      int16   ascender
      int16   descender
      uint16  space_advance
      uint16  pua_base (0xE000)
      uint16  glyph_count
      repeat glyph_count:
        uint16 advance
        uint8  flags
      uint32  woff2_len
      bytes   woff2_bytes
    """
    buf = bytearray()
    buf += struct.pack(
        "<BHhhHHH",
        FORMAT_VERSION,
        bundle.units_per_em,
        bundle.ascender,
        bundle.descender,
        bundle.space_advance,
        bundle.pua_base,
        len(bundle.metrics),
    )
    for metric in bundle.metrics:
        buf += struct.pack("<HB", metric.advance, metric.flags)
    buf += struct.pack("<I", len(bundle.woff2_bytes))
    buf += bundle.woff2_bytes
    return bytes(buf)


def _serialize_chapter_payload(
    chapter: Chapter,
    char_to_id: dict[str, int],
) -> bytes:
    """Encode chapter blocks strictly as shuffled uint16 glyph IDs.

    REVIEW KEYPOINT:
      Zero UTF-8 characters or Unicode codepoints appear in chapter files;
      whitespace uses SPACE_GLYPH_ID (0xFFFF) and all visible characters use
      randomized book-specific glyph IDs.
    """
    buf = bytearray()
    buf += struct.pack("<BI", FORMAT_VERSION, len(chapter.blocks))

    for block in chapter.blocks:
        ids = [
            SPACE_GLYPH_ID if ch.isspace() else char_to_id.get(ch, SPACE_GLYPH_ID)
            for ch in block.text
        ]
        buf += struct.pack("<BI", block.block_type, len(ids))
        if ids:
            buf += struct.pack(f"<{len(ids)}H", *ids)
    return bytes(buf)


def pack_obfuscated_font(bundle: ObfuscatedFontBundle) -> bytes:
    """Pack an ObfuscatedFontBundle into an NVGF masked binary artifact."""
    payload = _serialize_font_payload(bundle)
    # WOFF2 is already Brotli-compressed; skip redundant gzip for instant load
    return _wrap_masked_envelope(MAGIC_FONT_BUNDLE, payload, compress=False)


def pack_chapter_blocks(
    chapter: Chapter,
    char_to_id: dict[str, int],
) -> bytes:
    """Pack a Chapter into a gzipped + masked NVGC binary artifact."""
    payload = _serialize_chapter_payload(chapter, char_to_id)
    return _wrap_masked_envelope(MAGIC_CHAPTER, payload, compress=True)
