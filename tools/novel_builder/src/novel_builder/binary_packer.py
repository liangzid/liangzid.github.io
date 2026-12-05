"""
======================================================================
BINARY_PACKER

1. Serialize GlyphTable and Chapter structures into compact, gzip-
   compressed, XOR-stream-masked binary bundles (NVGD / NVGC) with zero
   plaintext leakage.
2. Calling chain:
   pack_glyph_dictionary()
     -> _serialize_glyph_payload()
     -> _wrap_masked_envelope()
       -> _apply_xorshift32_mask()
   pack_chapter_blocks()
     -> _serialize_chapter_payload()
     -> _wrap_masked_envelope()
       -> _apply_xorshift32_mask()
3. Initial creation (2026-12-04).

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
"""

from __future__ import annotations

import gzip
import secrets
import struct

from novel_builder.glyph_extractor import GlyphTable
from novel_builder.org_parser import Chapter

MAGIC_GLYPH_DICT = b"NVGD"
MAGIC_CHAPTER = b"NVGC"
FORMAT_VERSION = 1

# Shared constant with docs/novels/vector_decoder.js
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


def _wrap_masked_envelope(magic: bytes, raw_payload: bytes) -> bytes:
    """Compress payload with gzip and wrap in a 12-byte masked header."""
    # mtime=0 makes compression output clean without leaking build timestamps
    compressed = gzip.compress(raw_payload, compresslevel=9, mtime=0)
    seed = secrets.randbits(32)
    masked = _apply_xorshift32_mask(compressed, seed)
    header = struct.pack("<4sII", magic, seed, len(compressed))
    return header + masked


def _serialize_glyph_payload(table: GlyphTable) -> bytes:
    """Encode GlyphTable into raw binary before gzip + XOR envelope.

    Binary layout (little-endian):
      uint8   version (1)
      uint16  units_per_em
      uint8   quant
      int16   ascender
      int16   descender
      uint16  glyph_count
      repeat glyph_count:
        uint16 advance
        uint8  flags
      uint32  ops_stream_len
      bytes   ops_stream
      uint32  coords_stream_len
      bytes   coords_stream
    """
    buf = bytearray()
    buf += struct.pack(
        "<BHBhhH",
        FORMAT_VERSION,
        table.units_per_em,
        table.quant,
        table.ascender,
        table.descender,
        len(table.glyphs),
    )

    ops_stream = bytearray()
    coords_stream = bytearray()
    for glyph in table.glyphs:
        buf += struct.pack("<HB", glyph.advance, glyph.flags)
        ops_stream += glyph.ops
        coords_stream += glyph.coords

    buf += struct.pack("<I", len(ops_stream))
    buf += ops_stream
    buf += struct.pack("<I", len(coords_stream))
    buf += coords_stream
    return bytes(buf)


def _serialize_chapter_payload(
    chapter: Chapter,
    char_to_id: dict[str, int],
) -> bytes:
    """Encode chapter blocks strictly as shuffled uint16 glyph IDs.

    REVIEW KEYPOINT:
      No UTF-8 strings or Unicode codepoints are ever written here; only
      indices into the randomized book-level GlyphTable are emitted.
    """
    space_id = char_to_id[" "]
    buf = bytearray()
    buf += struct.pack("<BI", FORMAT_VERSION, len(chapter.blocks))

    for block in chapter.blocks:
        ids = [char_to_id.get(ch, space_id) for ch in block.text]
        buf += struct.pack("<BI", block.block_type, len(ids))
        if ids:
            buf += struct.pack(f"<{len(ids)}H", *ids)
    return bytes(buf)


def pack_glyph_dictionary(table: GlyphTable) -> bytes:
    """Pack a shuffled GlyphTable into an NVGD masked binary artifact."""
    payload = _serialize_glyph_payload(table)
    return _wrap_masked_envelope(MAGIC_GLYPH_DICT, payload)


def pack_chapter_blocks(
    chapter: Chapter,
    char_to_id: dict[str, int],
) -> bytes:
    """Pack a Chapter into an NVGC masked binary artifact."""
    payload = _serialize_chapter_payload(chapter, char_to_id)
    return _wrap_masked_envelope(MAGIC_CHAPTER, payload)
