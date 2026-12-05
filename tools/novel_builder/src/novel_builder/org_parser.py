"""
======================================================================
ORG_PARSER

1. Parse private Org-mode novel manuscripts into structured Volume,
   Chapter, and Block records while stripping Org internal markers
   (TODO keywords, comment lines, :noexport: sections).
2. Calling chain:
   parse_org_volume()
     -> _parse_heading_line()
     -> _strip_org_todo_keywords()
     -> _flush_paragraph_buffer()
     -> _classify_body_line()
3. Initial creation (2026-12-04) tailored for paomian.org / paomian2.org
   and general Org-mode fiction manuscripts.

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
import re

# Block type constants shared with binary_packer.py and canvas_typesetter.js
BLOCK_PARAGRAPH = 0
BLOCK_SUBHEADING = 1
BLOCK_LIST_ITEM = 2
BLOCK_DIVIDER = 4

# REVIEW KEYPOINT: Org TODO states automatically stripped from chapter/volume titles
ORG_TODO_KEYWORDS = frozenset({
    "TODO",
    "DONE",
    "REVIEW",
    "WAITING",
    "INPROGRESS",
    "IN-PROGRESS",
    "DRAFT",
    "WIP",
    "CANCELLED",
    "CANCELED",
    "HOLD",
})

_HEADING_RE = re.compile(r"^(\*+)\s+(.*)$")
_TAG_SUFFIX_RE = re.compile(r"\s+(:[A-Za-z0-9_@#%:]+:)\s*$")
_LIST_ITEM_RE = re.compile(r"^(\+ |- |\d+\. )(.*)$")
_DIVIDER_RE = re.compile(r"^-{5,}$")


@dataclass(slots=True)
class Block:
    """Single renderable text unit inside a chapter."""

    block_type: int
    text: str


@dataclass(slots=True)
class Chapter:
    """Single chapter belonging to a volume."""

    title: str
    volume_title: str
    blocks: list[Block] = field(default_factory=list)

    @property
    def char_count(self) -> int:
        """Count non-whitespace characters in this chapter."""
        return sum(len(re.sub(r"\s+", "", b.text)) for b in self.blocks)


@dataclass(slots=True)
class Volume:
    """Single Org file parsed as a volume containing one or more chapters."""

    title: str
    source_name: str
    chapters: list[Chapter] = field(default_factory=list)


def _strip_org_todo_keywords(raw_heading: str) -> tuple[str, set[str]]:
    """Strip Org TODO keywords and trailing :tag: metadata from a heading."""
    tags: set[str] = set()
    heading = raw_heading.strip()

    tag_match = _TAG_SUFFIX_RE.search(heading)
    if tag_match:
        raw_tags = tag_match.group(1).strip(":").split(":")
        tags = {t.lower() for t in raw_tags if t}
        heading = heading[: tag_match.start()].strip()

    parts = heading.split(None, 1)
    if len(parts) == 2 and parts[0].upper() in ORG_TODO_KEYWORDS:
        heading = parts[1].strip()
    return heading, tags


def _parse_heading_line(line: str) -> tuple[int, str, set[str]] | None:
    """Return (level, clean_title, tags) if line is an Org heading, else None."""
    match = _HEADING_RE.match(line)
    if not match:
        return None
    level = len(match.group(1))
    clean_title, tags = _strip_org_todo_keywords(match.group(2))
    return level, clean_title, tags


def _flush_paragraph_buffer(
    buffer: list[str],
    chapter: Chapter | None,
) -> None:
    """Emit accumulated non-empty prose lines as individual paragraph blocks."""
    if not buffer or chapter is None:
        buffer.clear()
        return
    for line in buffer:
        chapter.blocks.append(Block(BLOCK_PARAGRAPH, line))
    buffer.clear()


def _normalize_inline_text(text: str) -> str:
    """Lightly normalize raw text without altering literary wording."""
    # Convert accidental tabs to spaces while preserving author text verbatim.
    return text.replace("\t", "  ").strip()


def _classify_body_line(raw_line: str) -> Block | None:
    """Classify a single non-heading, non-empty line into a Block."""
    stripped = _normalize_inline_text(raw_line)
    if not stripped:
        return None
    # Skip Org metadata keywords (#+title:, #+OPTIONS:, etc.) and # comments
    if stripped.startswith("#+") or stripped.startswith("# ") or stripped == "#":
        return None
    if _DIVIDER_RE.match(stripped):
        return Block(BLOCK_DIVIDER, "")
    if _LIST_ITEM_RE.match(stripped):
        return Block(BLOCK_LIST_ITEM, stripped)
    return Block(BLOCK_PARAGRAPH, stripped)


def _extract_org_title(lines: list[str], fallback: str) -> str:
    """Read #+title: metadata from the top of an Org file as fallback title."""
    for line in lines[:30]:
        if line.lower().startswith("#+title:"):
            val = line.split(":", 1)[1].strip()
            if val:
                return val
    return fallback


def parse_org_volume(path: Path) -> Volume:
    """Parse an Org-mode manuscript into a Volume with Chapter and Block items.

    Heading mapping:
      *   -> Volume title (level 1)
      **  -> Chapter boundary (level 2)
      *** -> Subheading rendered inside the current chapter (level >= 3)

    Any heading carrying the :noexport: tag (and its subtree) is skipped.
    """
    raw_lines = path.read_text(encoding="utf-8").splitlines()
    fallback_title = _extract_org_title(raw_lines, path.stem)

    volume_title = fallback_title
    chapters: list[Chapter] = []
    current_chapter: Chapter | None = None
    skip_until_level: int | None = None
    paragraph_buf: list[str] = []

    for line in raw_lines:
        heading = _parse_heading_line(line)
        if heading is not None:
            level, clean_title, tags = heading
            _flush_paragraph_buffer(paragraph_buf, current_chapter)

            # Respect Org :noexport: subtrees for future private notes
            if skip_until_level is not None and level <= skip_until_level:
                skip_until_level = None
            if "noexport" in tags:
                skip_until_level = level
                continue
            if skip_until_level is not None:
                continue

            if level == 1:
                volume_title = clean_title or volume_title
            elif level == 2:
                current_chapter = Chapter(
                    title=clean_title or "无题",
                    volume_title=volume_title,
                )
                chapters.append(current_chapter)
            else:
                if current_chapter is None:
                    current_chapter = Chapter(
                        title=volume_title,
                        volume_title=volume_title,
                    )
                    chapters.append(current_chapter)
                current_chapter.blocks.append(
                    Block(BLOCK_SUBHEADING, clean_title)
                )
            continue

        if skip_until_level is not None:
            continue

        block = _classify_body_line(line)
        if block is None:
            _flush_paragraph_buffer(paragraph_buf, current_chapter)
            continue

        if current_chapter is None:
            current_chapter = Chapter(
                title=volume_title,
                volume_title=volume_title,
            )
            chapters.append(current_chapter)

        if block.block_type == BLOCK_PARAGRAPH:
            paragraph_buf.append(block.text)
        else:
            _flush_paragraph_buffer(paragraph_buf, current_chapter)
            current_chapter.blocks.append(block)

    _flush_paragraph_buffer(paragraph_buf, current_chapter)

    # Filter out completely empty chapters (if any)
    non_empty = [ch for ch in chapters if ch.blocks]
    return Volume(
        title=volume_title,
        source_name=path.name,
        chapters=non_empty,
    )
