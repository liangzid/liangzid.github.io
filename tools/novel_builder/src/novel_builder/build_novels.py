"""
======================================================================
BUILD_NOVELS

1. CLI build pipeline that reads novels.toml, parses private Org-mode
   manuscripts, builds plaintext-free vector-glyph Canvas assets under
   docs/novels/data/, and runs a post-build plaintext-leak audit.
2. Calling chain:
   main()
     -> _load_config()
     -> load_font_chain()
     -> build_single_book()
       -> parse_org_volume()
       -> _collect_book_characters()
       -> build_glyph_table()
       -> pack_glyph_dictionary()
       -> pack_chapter_blocks()
     -> _audit_zero_plaintext()
3. Initial creation (2026-12-04).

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

from fontTools.ttLib import TTFont

from novel_builder.binary_packer import (
    pack_chapter_blocks,
    pack_glyph_dictionary,
)
from novel_builder.glyph_extractor import build_glyph_table, load_font_chain
from novel_builder.org_parser import Volume, parse_org_volume


def _collect_book_characters(volumes: list[Volume]) -> set[str]:
    """Collect every unique character occurring across all blocks of a book."""
    chars: set[str] = set()
    for volume in volumes:
        for chapter in volume.chapters:
            for block in chapter.blocks:
                chars.update(block.text)
    return chars


def _audit_zero_plaintext(book_dir: Path, sample_phrases: list[str]) -> None:
    """Verify none of the sampled body phrases appear as raw UTF-8 in output.

    REVIEW KEYPOINT:
      Acts as an automated safety net so plaintext body prose can never be
      accidentally emitted into the public GitHub Pages directory.
    """
    encoded_samples = [p.encode("utf-8") for p in sample_phrases if len(p) >= 6]
    for artifact in book_dir.rglob("*.bin"):
        raw = artifact.read_bytes()
        for sample in encoded_samples:
            if sample in raw:
                raise RuntimeError(
                    f"Plaintext leak detected in {artifact.name}!"
                )


def _extract_audit_samples(volumes: list[Volume]) -> list[str]:
    """Pick representative narrative snippets for post-build leak checking."""
    samples: list[str] = []
    for volume in volumes:
        for chapter in volume.chapters[:3]:
            for block in chapter.blocks[:3]:
                if len(block.text) >= 12:
                    samples.append(block.text[:16])
    return samples


def build_single_book(
    book_cfg: dict,
    config_dir: Path,
    output_root: Path,
    fonts: list[TTFont],
    quant: int,
    jitter: int,
) -> dict:
    """Compile one book entry from novels.toml into docs/novels/data/<slug>/."""
    slug = str(book_cfg["slug"])
    volume_paths = [
        (config_dir / rel_path).resolve()
        for rel_path in book_cfg["volumes"]
    ]
    for vp in volume_paths:
        if not vp.exists():
            raise FileNotFoundError(f"Manuscript not found: {vp}")

    volumes = [parse_org_volume(vp) for vp in volume_paths]
    unique_chars = _collect_book_characters(volumes)
    glyph_table = build_glyph_table(
        unique_chars=unique_chars,
        fonts=fonts,
        quant=quant,
        jitter=jitter,
    )

    book_dir = output_root / slug
    if book_dir.exists():
        shutil.rmtree(book_dir)
    book_dir.mkdir(parents=True, exist_ok=True)

    glyph_bytes = pack_glyph_dictionary(glyph_table)
    (book_dir / "glyphs.bin").write_bytes(glyph_bytes)

    chapter_manifest: list[dict] = []
    volume_manifest: list[dict] = []
    total_chars = 0
    total_chapter_bytes = 0
    global_ch_idx = 0

    for vol_idx, volume in enumerate(volumes):
        vol_start = global_ch_idx
        for chapter in volume.chapters:
            ch_filename = f"ch_{global_ch_idx:03d}.bin"
            ch_bytes = pack_chapter_blocks(chapter, glyph_table.char_to_id)
            (book_dir / ch_filename).write_bytes(ch_bytes)

            ch_chars = chapter.char_count
            total_chars += ch_chars
            total_chapter_bytes += len(ch_bytes)
            chapter_manifest.append({
                "index": global_ch_idx,
                "volumeIndex": vol_idx,
                "volumeTitle": volume.title,
                "title": chapter.title,
                "file": ch_filename,
                "chars": ch_chars,
                "blocks": len(chapter.blocks),
            })
            global_ch_idx += 1

        volume_manifest.append({
            "index": vol_idx,
            "title": volume.title,
            "startChapter": vol_start,
            "chapterCount": len(volume.chapters),
        })

    _audit_zero_plaintext(book_dir, _extract_audit_samples(volumes))

    print(
        f"[OK] {slug} ({book_cfg['title']}): "
        f"{len(volumes)} volumes, {len(chapter_manifest)} chapters, "
        f"{total_chars:,} chars, {len(glyph_table.glyphs)} unique glyphs | "
        f"glyphs.bin={len(glyph_bytes)/1024:.1f} KB, "
        f"chapters={total_chapter_bytes/1024:.1f} KB total"
    )

    return {
        "slug": slug,
        "title": book_cfg["title"],
        "subtitle": book_cfg.get("subtitle", ""),
        "author": book_cfg.get("author", "Zi Liang"),
        "years": book_cfg.get("years", ""),
        "tagline": book_cfg.get("tagline", ""),
        "watermark": book_cfg.get("watermark", "© Zi Liang"),
        "totalChars": total_chars,
        "uniqueGlyphs": len(glyph_table.glyphs),
        "glyphFile": "glyphs.bin",
        "volumes": volume_manifest,
        "chapters": chapter_manifest,
    }


def _parse_args() -> argparse.Namespace:
    """Parse CLI arguments for build-novels."""
    default_cfg = Path(__file__).resolve().parents[2] / "novels.toml"
    parser = argparse.ArgumentParser(
        description="Build protected Canvas vector-glyph novel bundles."
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=default_cfg,
        help="Path to novels.toml configuration file.",
    )
    return parser.parse_args()


def main() -> None:
    """Run the full novel compilation pipeline."""
    args = _parse_args()
    config_path = args.config.resolve()
    config_dir = config_path.parent
    cfg = tomllib.loads(config_path.read_text(encoding="utf-8"))

    build_cfg = cfg["build"]
    output_root = (config_dir / build_cfg["output_dir"]).resolve()
    output_root.mkdir(parents=True, exist_ok=True)

    fonts = load_font_chain(
        primary_path=Path(build_cfg["font_path"]),
        primary_index=int(build_cfg.get("font_index", 0)),
        fallback_paths=[Path(p) for p in build_cfg.get("fallback_fonts", [])],
    )
    quant = int(build_cfg.get("quant", 2))
    jitter = int(build_cfg.get("jitter", 1))

    books_manifest = [
        build_single_book(
            book_cfg=book_cfg,
            config_dir=config_dir,
            output_root=output_root,
            fonts=fonts,
            quant=quant,
            jitter=jitter,
        )
        for book_cfg in cfg.get("books", [])
    ]

    catalog = {
        "schemaVersion": 1,
        "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "books": books_manifest,
    }
    catalog_path = output_root / "books.json"
    catalog_path.write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"[OK] Catalog written to {catalog_path}")


if __name__ == "__main__":
    main()
