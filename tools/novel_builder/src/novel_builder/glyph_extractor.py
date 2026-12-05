"""
======================================================================
GLYPH_EXTRACTOR

1. Extract vector glyph outlines from local serif fonts via fontTools,
   apply subtle imperceptible coordinate micro-jitter, classify Chinese
   Kinsoku line-breaking flags, and assign cryptographically shuffled
   glyph IDs so zero Unicode plaintext enters published bundles.
2. Calling chain:
   build_glyph_table()
     -> load_font_chain()
     -> _extract_single_glyph()
       -> DeltaJitterPen (BasePen)
       -> _classify_char_flags()
3. Initial creation (2026-12-04).

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
import random
import secrets

from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTCollection, TTFont

# Glyph typography flag bitmasks (shared with canvas_typesetter.js)
FLAG_NO_LINE_START = 0x01
FLAG_NO_LINE_END = 0x02
FLAG_WHITESPACE = 0x04
FLAG_FULLWIDTH = 0x08
FLAG_ASCII_WORD = 0x10

# Path opcode constants (shared with binary_packer.py and vector_decoder.js)
OP_MOVE_TO = 0
OP_LINE_TO = 1
OP_QUAD_TO = 2
OP_CURVE_TO = 3
OP_CLOSE = 4
OP_END_GLYPH = 255

# Chinese + ASCII Kinsoku line-break punctuation rules
_NO_LINE_START_CHARS = frozenset(
    "，。！？、；：）》」』】〉》〕〗〙〛…—～·"
    "”’,.!?;:)]}%‰°"
)
_NO_LINE_END_CHARS = frozenset(
    "（《「『【〈《〔〖〘〚“‘([{"
)


@dataclass(slots=True)
class GlyphRecord:
    """Compiled vector outline and metrics for a single obfuscated glyph."""

    advance: int
    flags: int
    ops: bytes
    coords: bytes


@dataclass(slots=True)
class GlyphTable:
    """Shuffled glyph dictionary plus build-time char->id lookup (never saved)."""

    units_per_em: int
    quant: int
    ascender: int
    descender: int
    glyphs: list[GlyphRecord]
    char_to_id: dict[str, int]


def encode_zigzag_varint(buf: bytearray, value: int) -> None:
    """Append a signed integer as zigzag-encoded unsigned LEB128."""
    encoded = (value << 1) ^ (value >> 31)
    while encoded >= 0x80:
        buf.append((encoded & 0x7F) | 0x80)
        encoded >>= 7
    buf.append(encoded)


class DeltaJitterPen(BasePen):
    """fontTools pen emitting delta-encoded path ops with micro-jitter.

    REVIEW KEYPOINT:
      Every glyph coordinate is quantized to `quant` font units and perturbed
      by +/- `jitter` quantized units (default +/-2 of 1000 em = 0.2% em).
      This is visually invisible on screens while preventing exact outline
      hash matching against the source Noto Serif CJK font.
    """

    def __init__(
        self,
        glyph_set: object,
        scale_to_em: float,
        quant: int,
        jitter: int,
        rng: random.Random,
    ) -> None:
        super().__init__(glyph_set)
        self._scale = scale_to_em
        self._quant = quant
        self._jitter = jitter
        self._rng = rng
        self.ops = bytearray()
        self.coords = bytearray()
        self._cx = 0
        self._cy = 0

    def _emit_point(self, pt: tuple[float, float], allow_jitter: bool) -> None:
        qx = round((pt[0] * self._scale) / self._quant)
        qy = round((pt[1] * self._scale) / self._quant)
        if allow_jitter and self._jitter > 0:
            qx += self._rng.randint(-self._jitter, self._jitter)
            qy += self._rng.randint(-self._jitter, self._jitter)
        encode_zigzag_varint(self.coords, qx - self._cx)
        encode_zigzag_varint(self.coords, qy - self._cy)
        self._cx = qx
        self._cy = qy

    def _moveTo(self, pt: tuple[float, float]) -> None:
        self.ops.append(OP_MOVE_TO)
        self._emit_point(pt, allow_jitter=True)

    def _lineTo(self, pt: tuple[float, float]) -> None:
        self.ops.append(OP_LINE_TO)
        self._emit_point(pt, allow_jitter=True)

    def _qCurveToOne(
        self,
        pt1: tuple[float, float],
        pt2: tuple[float, float],
    ) -> None:
        self.ops.append(OP_QUAD_TO)
        self._emit_point(pt1, allow_jitter=True)
        self._emit_point(pt2, allow_jitter=True)

    def _curveToOne(
        self,
        pt1: tuple[float, float],
        pt2: tuple[float, float],
        pt3: tuple[float, float],
    ) -> None:
        self.ops.append(OP_CURVE_TO)
        self._emit_point(pt1, allow_jitter=True)
        self._emit_point(pt2, allow_jitter=True)
        self._emit_point(pt3, allow_jitter=True)

    def _closePath(self) -> None:
        self.ops.append(OP_CLOSE)


def _open_ttfont(font_path: Path, font_index: int = 0) -> TTFont:
    """Open either a .ttc font collection or standalone .ttf/.otf file."""
    if font_path.suffix.lower() in {".ttc", ".otc"}:
        collection = TTCollection(str(font_path))
        return collection.fonts[font_index]
    return TTFont(str(font_path))


def load_font_chain(
    primary_path: Path,
    primary_index: int,
    fallback_paths: list[Path],
) -> list[TTFont]:
    """Load the primary CJK font followed by any available fallback fonts."""
    fonts = [_open_ttfont(primary_path, primary_index)]
    for fb_path in fallback_paths:
        if fb_path.exists():
            fonts.append(_open_ttfont(fb_path, 0))
    return fonts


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


def _extract_single_glyph(
    ch: str,
    font_entries: list[tuple[TTFont, dict[int, str], object]],
    target_em: int,
    quant: int,
    jitter: int,
    rng: random.Random,
) -> GlyphRecord:
    """Extract normalized outline & advance width for one Unicode codepoint."""
    codepoint = ord(ch)
    for font, cmap, glyph_set in font_entries:
        glyph_name = cmap.get(codepoint)
        if glyph_name is None:
            continue
        src_em = font["head"].unitsPerEm
        scale = target_em / float(src_em)
        raw_advance, _ = font["hmtx"][glyph_name]
        advance_em = max(0, round(raw_advance * scale))

        pen = DeltaJitterPen(
            glyph_set=glyph_set,
            scale_to_em=scale,
            quant=quant,
            jitter=jitter,
            rng=rng,
        )
        if not ch.isspace():
            glyph_set[glyph_name].draw(pen)
        pen.ops.append(OP_END_GLYPH)

        flags = _classify_char_flags(ch, advance_em)
        return GlyphRecord(
            advance=advance_em,
            flags=flags,
            ops=bytes(pen.ops),
            coords=bytes(pen.coords),
        )

    # Graceful tofu fallback (empty half-em box) if an exotic glyph is missing
    fallback_adv = target_em // 2
    return GlyphRecord(
        advance=fallback_adv,
        flags=_classify_char_flags(ch, fallback_adv),
        ops=bytes([OP_END_GLYPH]),
        coords=b"",
    )


def build_glyph_table(
    unique_chars: set[str],
    fonts: list[TTFont],
    quant: int = 2,
    jitter: int = 1,
) -> GlyphTable:
    """Build a cryptographically shuffled vector glyph table for a book.

    REVIEW KEYPOINT:
      Glyph IDs are assigned via a fresh CSPRNG shuffle on every build,
      breaking any stable mapping between glyph ID and Unicode codepoint.
    """
    primary = fonts[0]
    target_em = primary["head"].unitsPerEm
    ascender = int(primary["hhea"].ascent)
    descender = int(primary["hhea"].descent)

    font_entries = [
        (font, font.getBestCmap() or {}, font.getGlyphSet())
        for font in fonts
    ]

    # Always include regular space so canvas layout has a clean fallback glyph
    char_list = sorted(unique_chars | {" "})
    shuffle_rng = random.Random(secrets.randbits(128))
    shuffle_rng.shuffle(char_list)

    jitter_rng = random.Random(secrets.randbits(128))
    glyphs: list[GlyphRecord] = []
    char_to_id: dict[str, int] = {}

    for glyph_id, ch in enumerate(char_list):
        record = _extract_single_glyph(
            ch=ch,
            font_entries=font_entries,
            target_em=target_em,
            quant=quant,
            jitter=jitter,
            rng=jitter_rng,
        )
        glyphs.append(record)
        char_to_id[ch] = glyph_id

    return GlyphTable(
        units_per_em=target_em,
        quant=quant,
        ascender=ascender,
        descender=descender,
        glyphs=glyphs,
        char_to_id=char_to_id,
    )
