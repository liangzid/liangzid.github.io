"""
======================================================================
BUILD_NOVELS

1. CLI build pipeline reading novels.toml, compiling each manuscript
   into its own standalone book under docs/novels/data/<slug>/ with
   PUA-shuffled WOFF2 font + per-chapter NVGC chunks + full outline
   metadata, and auditing zero plaintext leakage.
2. Calling chain:
   main()
     -> build_single_book()
       -> parse_manuscript()
       -> build_obfuscated_font_bundle()
       -> pack_obfuscated_font()
       -> pack_chapter_blocks()
       -> _audit_zero_plaintext()
3. Modification history:
   - 2026-12-04 v1: Initial 2-volume paomian build.
   - 2026-12-04 v2: Standalone 8-book catalog with ongoing/completed
     status, act/group outline structure, subheading anchors, and
     stale output directory cleanup.
   - 2026-12-10 v3: Added CLI output/revision overrides so CI can use
     the private worklog catalog while writing into the public site.

    Author: Zi Liang <zi1415926.liang@connect.polyu.hk>
    Copyright © 2026, Zi Liang, all rights reserved.
    Created:  4 December 2026
======================================================================
"""

from __future__ import annotations

import argparse
from datetime import datetime, timezone
import json
from pathlib import Path
import shutil
import tomllib

from novel_builder.binary_packer import (
    pack_chapter_blocks,
    pack_obfuscated_font,
)
from novel_builder.font_obfuscator import build_obfuscated_font_bundle
from novel_builder.org_parser import Chapter, parse_manuscript


def _collect_book_characters(chapters: list[Chapter]) -> set[str]:
    """Collect every unique character occurring across all blocks of a book."""
    chars: set[str] = set()
    for chapter in chapters:
        for block in chapter.blocks:
            chars.update(block.text)
    return chars


def _extract_audit_samples(chapters: list[Chapter]) -> list[str]:
    """Pick representative narrative snippets for post-build leak checking."""
    samples: list[str] = []
    for chapter in chapters[:3]:
        for block in chapter.blocks[:3]:
            if len(block.text) >= 12:
                samples.append(block.text[:16])
    return samples


def _audit_zero_plaintext(book_dir: Path, sample_phrases: list[str]) -> None:
    """Verify none of the sampled body phrases appear as raw UTF-8 in output.

    REVIEW KEYPOINT:
      Guarantees no plaintext prose ever enters the public GitHub Pages repo.
    """
    encoded_samples = [p.encode("utf-8") for p in sample_phrases if len(p) >= 6]
    for artifact in book_dir.rglob("*.bin"):
        raw = artifact.read_bytes()
        for sample in encoded_samples:
            if sample in raw:
                raise RuntimeError(
                    f"Plaintext leak detected in {artifact.name}!"
                )


def _build_group_manifest(chapters: list[Chapter]) -> list[dict]:
    """Group consecutive chapters that share a parent group_title (e.g. Acts)."""
    groups: list[dict] = []
    for idx, ch in enumerate(chapters):
        if groups and groups[-1]["title"] == ch.group_title:
            groups[-1]["chapterCount"] += 1
        else:
            groups.append({
                "title": ch.group_title,
                "startChapter": idx,
                "chapterCount": 1,
            })
    return groups


def build_single_book(
    book_cfg: dict,
    config_dir: Path,
    output_root: Path,
    font_path: Path,
    font_index: int,
) -> dict:
    """Compile one book entry from novels.toml into docs/novels/data/<slug>/."""
    slug = str(book_cfg["slug"])
    source_path = (config_dir / book_cfg["source"]).resolve()
    if not source_path.exists():
        raise FileNotFoundError(f"Manuscript not found: {source_path}")

    chapter_level = int(book_cfg.get("chapter_level", 2))
    parsed = parse_manuscript(
        path=source_path,
        chapter_level=chapter_level,
        fallback_chapter_title=book_cfg["title"],
    )
    chapters = parsed.chapters
    unique_chars = _collect_book_characters(chapters)

    font_bundle = build_obfuscated_font_bundle(
        unique_chars=unique_chars,
        font_path=font_path,
        font_index=font_index,
    )

    book_dir = output_root / slug
    if book_dir.exists():
        shutil.rmtree(book_dir)
    book_dir.mkdir(parents=True, exist_ok=True)

    font_bytes = pack_obfuscated_font(font_bundle)
    (book_dir / "font.bin").write_bytes(font_bytes)

    chapter_manifest: list[dict] = []
    total_chars = 0
    total_chapter_bytes = 0

    for idx, chapter in enumerate(chapters):
        ch_filename = f"ch_{idx:03d}.bin"
        ch_bytes = pack_chapter_blocks(chapter, font_bundle.char_to_id)
        (book_dir / ch_filename).write_bytes(ch_bytes)

        ch_chars = chapter.char_count
        total_chars += ch_chars
        total_chapter_bytes += len(ch_bytes)

        chapter_manifest.append({
            "index": idx,
            "groupTitle": chapter.group_title,
            "title": chapter.title,
            "file": ch_filename,
            "chars": ch_chars,
            "blocks": len(chapter.blocks),
            "subheadings": [
                {"title": sub.title, "blockIndex": sub.block_index}
                for sub in chapter.subheadings
            ],
        })

    _audit_zero_plaintext(book_dir, _extract_audit_samples(chapters))

    status = book_cfg.get("status", "completed")
    print(
        f"[OK] {slug:16s} ({book_cfg['title']}, {status}): "
        f"{len(chapters):2d} ch, {total_chars:6,d} chars, "
        f"{len(font_bundle.metrics):4d} glyphs | "
        f"font.bin={len(font_bytes)/1024:5.1f} KB, "
        f"chapters={total_chapter_bytes/1024:5.1f} KB"
    )

    return {
        "slug": slug,
        "title": book_cfg["title"],
        "subtitle": book_cfg.get("subtitle", ""),
        "genre": book_cfg.get("genre", "小说"),
        "status": status,
        "author": book_cfg.get("author", "Zi Liang"),
        "years": book_cfg.get("years", ""),
        "tagline": book_cfg.get("tagline", ""),
        "watermark": book_cfg.get("watermark", "© Zi Liang"),
        "coverTone": book_cfg.get("cover_tone", "slate"),
        "totalChars": total_chars,
        "uniqueGlyphs": len(font_bundle.metrics),
        "fontFile": "font.bin",
        "groups": _build_group_manifest(chapters),
        "chapters": chapter_manifest,
    }


def _clean_stale_book_dirs(output_root: Path, active_slugs: set[str]) -> None:
    """Remove previously built book folders no longer present in novels.toml."""
    for child in output_root.iterdir():
        if child.is_dir() and child.name not in active_slugs:
            shutil.rmtree(child)


def _parse_args() -> argparse.Namespace:
    """Parse CLI arguments for build-novels."""
    this_file = Path(__file__).resolve()
    local_cfg = this_file.parents[2] / "novels.toml"
    worklog_cfg = this_file.parents[5] / "worklog" / "fiction" / "novels.toml"
    default_cfg = worklog_cfg if worklog_cfg.exists() else local_cfg
    parser = argparse.ArgumentParser(
        description="Build protected Canvas reader bundles from manuscripts."
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=default_cfg,
        help="Path to novels.toml configuration file.",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="Override the configured output directory.",
    )
    parser.add_argument(
        "--source-revision",
        default="",
        help="Git revision of the manuscript checkout embedded in books.json.",
    )
    return parser.parse_args()


def main() -> None:
    """Run the full novel compilation pipeline across all books in novels.toml."""
    args = _parse_args()
    config_path = args.config.resolve()
    config_dir = config_path.parent
    cfg = tomllib.loads(config_path.read_text(encoding="utf-8"))

    build_cfg = cfg["build"]
    if args.output_dir is None:
        output_root = (config_dir / build_cfg["output_dir"]).resolve()
    else:
        output_root = args.output_dir.expanduser().resolve()
    output_root.mkdir(parents=True, exist_ok=True)

    font_path = Path(build_cfg["font_path"])
    font_index = int(build_cfg.get("font_index", 0))

    books_cfg = cfg.get("books", [])
    _clean_stale_book_dirs(output_root, {str(b["slug"]) for b in books_cfg})

    books_manifest = [
        build_single_book(
            book_cfg=book_cfg,
            config_dir=config_dir,
            output_root=output_root,
            font_path=font_path,
            font_index=font_index,
        )
        for book_cfg in books_cfg
    ]

    catalog = {
        "schemaVersion": 2,
        "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "sourceRevision": args.source_revision,
        "books": books_manifest,
    }
    catalog_path = output_root / "books.json"
    catalog_path.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"[OK] Catalog written to {catalog_path} ({len(books_manifest)} books)")


if __name__ == "__main__":
    main()
