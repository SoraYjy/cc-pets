#!/usr/bin/env python3
"""Generate the three test pets under src/regress/fixtures/pets/ (run once, 2026-12).

Kept for the record: the fixtures are committed, and this script writes them
again byte for byte. It needs Pillow with WebP support. It checks its own
output before it exits 0.

    python3 -I scripts/make_pet_fixtures.py

Each fixture is a Codex pet pack on one of the three grids:

    fixture-v1   V1   1536x1872   spritesheet.png    (no spriteVersionNumber)
    fixture-v2   V2   1536x2288   spritesheet.webp   spriteVersionNumber 2
    fixture-v3   V3   1536x3536   spritesheet.webp   spriteVersionNumber 3

Every cell a state may use holds one 64x64 block, set on the floor in the
middle of the cell (x 64-128, y 144-208). The idle content is therefore 64px
tall and the pet is drawn at scale 1. The colour comes from the grid version,
the row and the column and differs for every cell; everything else is fully
transparent.
"""

from __future__ import annotations

import json
import os
import sys

from PIL import Image, features

CW, CH, COLS = 192, 208, 8
BLOCK = (64, 144, 128, 208)  # x0, y0, x1, y1 inside a cell

# grid version -> frames per row, row 0 first (Codex's own frame counts)
FRAMES = {
    1: [6, 8, 8, 4, 5, 8, 6, 6, 6],
    2: [6, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8],
    3: [4] * 9 + [8, 8] + [4] * 6,
}

SHEET = {1: ("spritesheet.png", "PNG"), 2: ("spritesheet.webp", "WEBP"), 3: ("spritesheet.webp", "WEBP")}

FIXTURES = [
    {
        "id": "fixture-v1",
        "displayName": "Fixture V1",
        "description": "Test pet on the Codex V1 grid (9 rows): one coloured block in every cell Codex may play.",
        "spritesheetPath": "spritesheet.png",
    },
    {
        "id": "fixture-v2",
        "displayName": "Fixture V2",
        "description": "Test pet on the Codex V2 grid (11 rows): one coloured block in every cell Codex may play.",
        "spriteVersionNumber": 2,
        "spritesheetPath": "spritesheet.webp",
    },
    {
        "id": "fixture-v3",
        "displayName": "Fixture V3",
        "description": "Test pet on the Codex V3 grid (17 rows): one coloured block in every cell Codex may play.",
        "spriteVersionNumber": 3,
        "spritesheetPath": "spritesheet.webp",
    },
]


def fail(message: str) -> None:
    print(f"make_pet_fixtures: {message}", file=sys.stderr)
    raise SystemExit(1)


def colour(version: int, row: int, col: int) -> tuple[int, int, int]:
    """One channel per input, so no two cells of any grid share a colour."""
    return (24 + row * 13, 24 + col * 26, 96 + version * 60)


def compose(version: int) -> Image.Image:
    img = Image.new("RGBA", (COLS * CW, len(FRAMES[version]) * CH), (0, 0, 0, 0))
    for row, frames in enumerate(FRAMES[version]):
        for col in range(frames):
            img.paste(colour(version, row, col) + (255,),
                      (col * CW + BLOCK[0], row * CH + BLOCK[1], col * CW + BLOCK[2], row * CH + BLOCK[3]))
    return img


def check(img: Image.Image, version: int, path: str) -> None:
    rows = len(FRAMES[version])
    if img.size != (COLS * CW, rows * CH):
        fail(f"{path}: sheet is {img.size}, expected {(COLS * CW, rows * CH)}")
    blank = bytes(CW * CH * 4)
    seen = set()
    for row in range(rows):
        for col in range(COLS):
            cell = img.crop((col * CW, row * CH, (col + 1) * CW, (row + 1) * CH))
            got = cell.tobytes()
            if col >= FRAMES[version][row]:
                if got != blank:
                    fail(f"{path}: unused cell row {row} col {col} is not fully transparent")
                continue
            want = Image.new("RGBA", cell.size, (0, 0, 0, 0))
            want.paste(colour(version, row, col) + (255,), BLOCK)
            if got != want.tobytes():
                fail(f"{path}: cell row {row} col {col} is not its block on a transparent cell")
            seen.add(colour(version, row, col))
    if len(seen) != sum(FRAMES[version]):
        fail(f"{path}: {len(seen)} distinct colours for {sum(FRAMES[version])} used cells")


def main() -> None:
    if not features.check("webp"):
        fail("this Pillow has no WebP support")
    repo = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    out_root = os.path.join(repo, "src", "regress", "fixtures", "pets")
    for version, manifest in zip((1, 2, 3), FIXTURES):
        pack = os.path.join(out_root, manifest["id"])
        os.makedirs(pack, exist_ok=True)
        sheet_name, fmt = SHEET[version]
        sheet_path = os.path.join(pack, sheet_name)
        compose(version).save(sheet_path, fmt, **({"lossless": True, "exact": True} if fmt == "WEBP" else {}))
        with open(os.path.join(pack, "pet.json"), "w", encoding="utf-8") as fh:
            fh.write(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        with Image.open(sheet_path) as img:
            check(img.convert("RGBA"), version, sheet_path)
        print(f"{manifest['id']}: wrote {os.path.relpath(pack, repo)} "
              f"({COLS * CW}x{len(FRAMES[version]) * CH}, self-check passed)")


if __name__ == "__main__":
    main()
