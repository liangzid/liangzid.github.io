"""
======================================================================
ORG_PARSER

1. Parse Org-mode and plain-text novel manuscripts into structured
   Group, Chapter, Subheading, and Block records with configurable
   chapter heading depth (supporting level-1/2/3 outlines, 4-act plays,
   and single-piece essays).
2. Calling chain:
   parse_manuscript()
     -> _parse_heading_line()
     -> _strip_org_todo_keywords()
     -> _classify_body_line()
     -> _flush_paragraph_buffer()
3. Modification history:
   - 2026-12-04 v1: Initial parser for paomian.org / paomian2.org.
   - 2026-12-04 v2: Generalized chapter_level (1/2/3), act/group
     outlines (zhuogui.org), .txt manuscripts (薯神), single-chapter
     essays (mongkok_store.org), and nested subheading block anchors.
   - 2026-12-10 v3: Recognize standalone Chinese chapter/act/scene
     markers in archived plain-text manuscripts without editing sources.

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

# REVIEW KEYPOINT: Org TODO states automatically stripped from chapter/section titles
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

# Plain-text manuscripts often use standalone Chinese chapter lines instead
# of Org asterisk headings. The length cap prevents prose lines from matching.
_CN_NUMERAL = r"零一二三四五六七八九十百千万两0-9"
_PLAIN_ACT_END_RE = re.compile(rf"^第[{_CN_NUMERAL}]+幕\s*完$")
_PLAIN_ACT_RE = re.compile(rf"^第[{_CN_NUMERAL}]+幕(?:\s+.+)?$")
_PLAIN_SCENE_RE = re.compile(rf"^第[{_CN_NUMERAL}]+场(?:\s+.+)?$")
_PLAIN_CHAPTER_RE = re.compile(
    rf"^(?:\S+\s+)?(?:第[{_CN_NUMERAL}]+[章节回]|章节[{_CN_NUMERAL}]+).*$"
)
_PLAIN_PROLOGUE_RE = re.compile(r"^(序|序章\s+.+|楔子)$")
_PLAIN_SEQUENCE_RE = re.compile(r"^[零一二三四五六七八九十]{1,3}$")
_PLAIN_STRUCTURE_MAX_LEN = 80


@dataclass(slots=True)
class Block:
    """Single renderable text unit inside a chapter."""

    block_type: int
    text: str


@dataclass(slots=True)
class SubheadingRef:
    """Anchor metadata for an in-chapter subheading shown in the sidebar outline."""

    title: str
    block_index: int


@dataclass(slots=True)
class Chapter:
    """Single chapter with optional parent group title and nested subheadings."""

    title: str
    group_title: str
    blocks: list[Block] = field(default_factory=list)
    subheadings: list[SubheadingRef] = field(default_factory=list)

    @property
    def char_count(self) -> int:
        """Count non-whitespace characters in this chapter."""
        return sum(len(re.sub(r"\s+", "", b.text)) for b in self.blocks)


@dataclass(slots=True)
class ParsedManuscript:
    """Parsed manuscript containing ordered chapters ready for compilation."""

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


def _classify_body_line(raw_line: str) -> Block | None:
    """Classify a single non-heading, non-empty line into a renderable Block."""
    stripped = raw_line.replace("\t", "  ").strip()
    if not stripped:
        return None
    if stripped.startswith("#+") or stripped.startswith("# ") or stripped == "#":
        return None
    if _DIVIDER_RE.match(stripped):
        return Block(BLOCK_DIVIDER, "")
    if _LIST_ITEM_RE.match(stripped):
        return Block(BLOCK_LIST_ITEM, stripped)
    return Block(BLOCK_PARAGRAPH, stripped)


def _flush_paragraph_buffer(
    buffer: list[str],
    chapter: Chapter | None,
) -> None:
    """Emit accumulated prose lines as individual paragraph blocks."""
    if not buffer or chapter is None:
        buffer.clear()
        return
    for line in buffer:
        chapter.blocks.append(Block(BLOCK_PARAGRAPH, line))
    buffer.clear()


def _has_any_heading(lines: list[str]) -> bool:
    """Check whether a manuscript contains any Org-style asterisk headings."""
    return any(_HEADING_RE.match(line) for line in lines)


def _parse_plain_structure_line(raw_line: str) -> tuple[str, str] | None:
    """Classify standalone Chinese act/scene/chapter lines in plain text.

    REVIEW KEYPOINT:
      This keeps archived manuscripts unchanged while still producing a
      navigable chapter outline. It activates only in files without Org
      headings, so existing Org manuscripts keep their explicit structure.
    """
    line = raw_line.strip()
    if not line or len(line) > _PLAIN_STRUCTURE_MAX_LEN:
        return None
    if _PLAIN_ACT_END_RE.match(line):
        return ("act_end", line)
    if _PLAIN_ACT_RE.match(line):
        return ("act", line)
    if _PLAIN_SCENE_RE.match(line):
        return ("chapter", line)
    if (
        _PLAIN_CHAPTER_RE.match(line)
        or _PLAIN_PROLOGUE_RE.match(line)
        or _PLAIN_SEQUENCE_RE.match(line)
    ):
        return ("chapter", line)
    return None


def parse_manuscript(
    path: Path,
    chapter_level: int = 2,
    fallback_chapter_title: str = "正文",
) -> ParsedManuscript:
    """Parse an Org-mode or plain-text manuscript into ordered Chapters.

    Heading rules for a given `chapter_level`:
      - level < chapter_level : Section/Act group heading. If it directly
        contains body paragraphs without child chapters (e.g., `* 附录` in
        `zhuogui.org`), it automatically becomes its own chapter.
      - level == chapter_level : Chapter boundary.
      - level > chapter_level  : Subheading inside the current chapter,
        recorded as a clickable anchor in the sidebar outline.
      - Manuscripts with zero headings (e.g., `mongkok_store.org`) become
        a single chapter titled `fallback_chapter_title`.
    """
    raw_lines = path.read_text(encoding="utf-8").splitlines()
    has_headings = _has_any_heading(raw_lines)
    has_plain_structure = (
        not has_headings
        and any(_parse_plain_structure_line(line) is not None for line in raw_lines)
    )

    chapters: list[Chapter] = []
    current_group = ""
    current_chapter: Chapter | None = None
    pending_group_heading: str | None = None
    skip_until_level: int | None = None
    paragraph_buf: list[str] = []

    if not has_headings and not has_plain_structure:
        current_chapter = Chapter(
            title=fallback_chapter_title,
            group_title="",
        )
        chapters.append(current_chapter)

    for line in raw_lines:
        heading = _parse_heading_line(line)
        if heading is not None:
            level, clean_title, tags = heading
            _flush_paragraph_buffer(paragraph_buf, current_chapter)

            if skip_until_level is not None and level <= skip_until_level:
                skip_until_level = None
            if "noexport" in tags:
                skip_until_level = level
                continue
            if skip_until_level is not None:
                continue

            if level < chapter_level:
                current_group = clean_title
                pending_group_heading = clean_title
                current_chapter = None
            elif level == chapter_level:
                pending_group_heading = None
                current_chapter = Chapter(
                    title=clean_title or "无题",
                    group_title=current_group,
                )
                chapters.append(current_chapter)
            else:
                if current_chapter is None:
                    title = pending_group_heading or fallback_chapter_title
                    current_chapter = Chapter(title=title, group_title="")
                    chapters.append(current_chapter)
                    pending_group_heading = None
                sub_title = clean_title or "小节"
                current_chapter.subheadings.append(
                    SubheadingRef(
                        title=sub_title,
                        block_index=len(current_chapter.blocks),
                    )
                )
                current_chapter.blocks.append(Block(BLOCK_SUBHEADING, sub_title))
            continue

        plain_structure = (
            None if has_headings else _parse_plain_structure_line(line)
        )
        if plain_structure is not None:
            kind, plain_title = plain_structure
            _flush_paragraph_buffer(paragraph_buf, current_chapter)
            if kind == "act":
                current_group = plain_title
                pending_group_heading = plain_title
                current_chapter = None
            elif kind == "chapter":
                pending_group_heading = None
                current_chapter = Chapter(
                    title=plain_title,
                    group_title=current_group,
                )
                chapters.append(current_chapter)
            continue

        if skip_until_level is not None:
            continue

        block = _classify_body_line(line)
        if block is None:
            _flush_paragraph_buffer(paragraph_buf, current_chapter)
            continue

        # Ignore plain title/author header lines that appear before the first heading
        if (
            (has_headings or has_plain_structure)
            and current_chapter is None
            and pending_group_heading is None
        ):
            continue

        # Promote a group heading with direct body prose (e.g., `* 附录`) to a chapter
        if current_chapter is None and pending_group_heading is not None:
            current_chapter = Chapter(
                title=pending_group_heading,
                group_title="",
            )
            chapters.append(current_chapter)
            pending_group_heading = None

        if block.block_type == BLOCK_PARAGRAPH:
            paragraph_buf.append(block.text)
        else:
            _flush_paragraph_buffer(paragraph_buf, current_chapter)
            if current_chapter is not None:
                current_chapter.blocks.append(block)

    _flush_paragraph_buffer(paragraph_buf, current_chapter)

    non_empty = [ch for ch in chapters if ch.blocks]
    return ParsedManuscript(source_name=path.name, chapters=non_empty)
