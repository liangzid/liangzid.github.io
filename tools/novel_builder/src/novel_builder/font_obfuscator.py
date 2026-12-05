"""
======================================================================
FONT_OBFUSCATOR

1. Subset Noto Serif CJK SC to the exact characters used by a book,
   preserve native OpenType hinting for razor-sharp Canvas fillText()
   rendering, and remap every glyph onto a CSPRNG-shuffled Private Use
   Area (PUA U+E000..U+F8FF) WOFF2 font so zero Unicode plaintext or
   standard codepoint mappings exist in published assets.
2. Calling chain:
   build_obfuscated_font_bundle()
     -> _open_source_font()
     -> _subset_source_font()
     -> _remap_cmap_to_shuffled_pua()
     -> _classify_char_flags()
     -> _export_woff2_bytes()
3. Initial creation (2026-12-04) replacing raw Path2D glyph extraction
   to achieve 100% native OS font-hinted sharpness on 1x and Retina
   displays while maintaining zero-plaintext Canvas rendering.

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
"""

from __future__ import annotations

from dataclasses import dataclass
import io
from pathlib import Path
import random
import secrets

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTCollection, TTFont
from fontTools.ttLib.tables._c_m_a_p import CmapSubtable

# Glyph typography flag bitmasks (shared with canvas_typesetter.js)
FLAG_NO_LINE_START = 0x01
FLAG_NO_LINE_END = 0x02
FLAG_WHITESPACE = 0x04
FLAG_FULLWIDTH = 0x08
FLAG_ASCII_WORD = 0x10

# Start of Unicode Basic Multilingual Plane Private Use Area (6,400 slots)
PUA_BASE = 0xE000
SPACE_GLYPH_ID = 0xFFFF

# Chinese + ASCII Kinsoku line-break punctuation rules
_NO_LINE_START_CHARS = frozenset(
    "，。！？、；：）》」』】〉》〕〗〙〛…—～·"
    "”’,.!?;:)]}%‰°"
)
_NO_LINE_END_CHARS = frozenset(
    "（《「『【〈《〔〖〘〚“‘([{"
)


@dataclass(slots=True)
class GlyphMetric:
    """Advance width and Kinsoku flags for one shuffled PUA glyph ID."""

    advance: int
    flags: int


@dataclass(slots=True)
class ObfuscatedFontBundle:
    """Shuffled PUA WOFF2 font bytes plus metrics and build-time lookup."""

    units_per_em: int
    ascender: int
    descender: int
    space_advance: int
    pua_base: int
    metrics: list[GlyphMetric]
    woff2_bytes: bytes
    char_to_id: dict[str, int]


def _open_source_font(font_path: Path, font_index: int) -> TTFont:
    """Open a fresh TTFont instance from a .ttc collection or .ttf/.otf file."""
    if font_path.suffix.lower() in {".ttc", ".otc"}:
        return TTCollection(str(font_path)).fonts[font_index]
    return TTFont(str(font_path))


def _classify_char_flags(ch: str, advance_em: int) -> int:
    """Compute typography bitflags without exposing the underlying character."""
    flags = 0
    if ch in _NO_LINE_START_CHARS:
        flags |= FLAG_NO_LINE_START
    if ch in _NO_LINE_END_CHARS:
        flags |= FLAG_NO_LINE_END
    if ch.isspace():
        flags |= FLAG_WHITESPACE
    if advance_em >= 900:
        flags |= FLAG_FULLWIDTH
    if ch.isascii() and (ch.isalnum() or ch in {"'", "-", "_"}):
        flags |= FLAG_ASCII_WORD
    return flags


def _subset_source_font(font: TTFont, codepoints: list[int]) -> None:
    """Subset font in-place while preserving native hinting for sharp text.

    REVIEW KEYPOINT:
      `hinting = True` preserves authentic font stem hints so Canvas
      fillText() matches native OS text sharpness on both 1x and Retina
      screens, while stripping OpenType layout tables and name metadata.
    """
    opts = Options()
    opts.layout_features = []
    opts.hinting = True
    opts.desubroutinize = False
    opts.notdef_outline = True
    opts.name_IDs = []
    opts.name_languages = []
    opts.glyph_names = False

    subsetter = Subsetter(options=opts)
    subsetter.populate(unicodes=codepoints)
    subsetter.subset(font)


def _remap_cmap_to_shuffled_pua(
    font: TTFont,
    shuffled_chars: list[str],
) -> tuple[list[GlyphMetric], dict[str, int]]:
    """Replace all font cmap tables with a randomized PUA-only mapping.

    REVIEW KEYPOINT:
      Every character in the book receives a fresh CSPRNG-shuffled PUA
      codepoint (U+E000 + glyph_id). The original Unicode cmap is wiped,
      preventing direct text extraction from chapter data or font tables.
    """
    orig_cmap = font.getBestCmap() or {}
    hmtx = font["hmtx"]
    pua_cmap: dict[int, str] = {}
    metrics: list[GlyphMetric] = []
    char_to_id: dict[str, int] = {}

    for ch in shuffled_chars:
        gname = orig_cmap.get(ord(ch))
        if gname is None:
            continue
        glyph_id = len(metrics)
        pua_codepoint = PUA_BASE + glyph_id
        pua_cmap[pua_codepoint] = gname
        adv_em = max(0, int(hmtx[gname][0]))
        metrics.append(
            GlyphMetric(
                advance=adv_em,
                flags=_classify_char_flags(ch, adv_em),
            )
        )
        char_to_id[ch] = glyph_id

    sub_uni = CmapSubtable.newSubtable(4)
    sub_uni.platformID = 0
    sub_uni.platEncID = 3
    sub_uni.language = 0
    sub_uni.cmap = pua_cmap

    sub_win4 = CmapSubtable.newSubtable(4)
    sub_win4.platformID = 3
    sub_win4.platEncID = 1
    sub_win4.language = 0
    sub_win4.cmap = pua_cmap

    sub_win12 = CmapSubtable.newSubtable(12)
    sub_win12.platformID = 3
    sub_win12.platEncID = 10
    sub_win12.language = 0
    sub_win12.cmap = pua_cmap

    font["cmap"].tables = [sub_uni, sub_win4, sub_win12]
    return metrics, char_to_id


def _export_woff2_bytes(font: TTFont) -> bytes:
    """Serialize subsetted PUA TTFont into Brotli-compressed WOFF2 bytes."""
    buf = io.BytesIO()
    font.flavor = "woff2"
    font.save(buf)
    return buf.getvalue()


def build_obfuscated_font_bundle(
    unique_chars: set[str],
    font_path: Path,
    font_index: int,
) -> ObfuscatedFontBundle:
    """Build a standalone PUA-shuffled WOFF2 bundle for one novel."""
    font = _open_source_font(font_path, font_index)
    full_cmap = font.getBestCmap() or {}

    non_space = sorted(
        ch for ch in unique_chars if not ch.isspace() and ord(ch) in full_cmap
    )
    if len(non_space) > 6300:
        raise ValueError(
            f"Book has {len(non_space)} unique glyphs, exceeding BMP PUA limit"
        )

    units_per_em = int(font["head"].unitsPerEm)
    ascender = int(font["hhea"].ascent)
    descender = int(font["hhea"].descent)
    space_gname = full_cmap.get(ord(" "))
    space_advance = (
        int(font["hmtx"][space_gname][0]) if space_gname else units_per_em // 3
    )

    _subset_source_font(font, [ord(ch) for ch in non_space])

    shuffled = list(non_space)
    random.Random(secrets.randbits(128)).shuffle(shuffled)
    metrics, char_to_id = _remap_cmap_to_shuffled_pua(font, shuffled)
    woff2_bytes = _export_woff2_bytes(font)

    return ObfuscatedFontBundle(
        units_per_em=units_per_em,
        ascender=ascender,
        descender=descender,
        space_advance=space_advance,
        pua_base=PUA_BASE,
        metrics=metrics,
        woff2_bytes=woff2_bytes,
        char_to_id=char_to_id,
    )
