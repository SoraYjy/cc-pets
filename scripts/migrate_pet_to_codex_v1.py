#!/usr/bin/env python3
"""Re-derive the two built-in pet packs from the old 4-row sheets (one-off, 2026-12).

Kept for the record: both packs under ``pets/`` come out of this script, and it
checks its own output before it exits 0. It needs Pillow.

    python3 -I scripts/migrate_pet_to_codex_v1.py --cat <old pixel-cat sheet> \
        --lynn <old lynn sheet> --out pets --avatar-out src/assets/chat-avatar.png \
        [--compare-out regress-artifacts/pet-migration-compare]

Input sheets are the 4-row format (1536x832, cells of 192x208):
    row 0: 4 cells  idle still, tail swish x2, blink
    row 1: 8 cells  working
    row 2: 4 cells  done
    row 3: 4 cells  wave

Output is the Codex V1 grid (1536x1872, 9 rows). Codex fixes the number of
frames it plays per row and ignores the rest, so every row it may play needs
content; rows we have no art for get stand-ins rather than staying blank:

    row  state           content
    0    idle            cells 0-3 as they were, cells 4-5 repeat the still
    1    running-right   the 8 working frames
    2    running-left    the 8 working frames (not mirrored)
    3    waving          the 4 wave frames
    4    jumping         the 4 done frames + the last one again
    5    failed          8 x the blink frame
    6    waiting         6 x the still frame
    7    running         working frames 0-5   (the row has six cells only)
    8    review          working frames 0-5

Cells are copied whole: no scaling, no repositioning. Unused cells are left
fully transparent and the RGB of transparent pixels is zeroed, which is what
Codex's own authoring validator asks for.
"""

from __future__ import annotations

import argparse
import json
import os
import sys

from PIL import Image

CW, CH, COLS = 192, 208, 8
OLD_ROWS, NEW_ROWS = 4, 9

ANIMATIONS = [
    {"name": "idle", "row": 0, "startCol": 0, "frames": 1, "fps": 1, "loop": True},
    {"name": "swish", "row": 0, "startCol": 1, "frames": 2, "fps": 3, "loop": False, "micro": True},
    {"name": "blink", "row": 0, "startCol": 3, "frames": 1, "fps": 2, "loop": False, "micro": True},
    # 8 frames at 6 fps and 6 frames at 4.5 fps are both a 1.33s cycle
    {"name": "working", "row": 7, "startCol": 0, "frames": 6, "fps": 4.5, "loop": True},
    {"name": "done", "row": 4, "startCol": 0, "frames": 4, "fps": 4, "loop": False},
    {"name": "wave", "row": 3, "startCol": 0, "frames": 4, "fps": 5, "loop": False},
    {"name": "failed", "row": 5, "startCol": 0, "frames": 1, "frameMs": [1200], "loop": False},
    {"name": "waiting", "row": 6, "startCol": 0, "frames": 6,
     "frameMs": [150, 150, 150, 150, 150, 260], "loop": True},
]

# new row -> source cells (source row, source column) for each used cell, left to right
ROW_MAP = {
    0: [(0, 0), (0, 1), (0, 2), (0, 3), (0, 0), (0, 0)],
    1: [(1, c) for c in range(8)],
    2: [(1, c) for c in range(8)],
    3: [(3, c) for c in range(4)],
    4: [(2, 0), (2, 1), (2, 2), (2, 3), (2, 3)],
    5: [(0, 3)] * 8,
    6: [(0, 0)] * 6,
    7: [(1, c) for c in range(6)],
    8: [(1, c) for c in range(6)],
}

PETS = {
    "default": {
        "displayName": "像素猫",
        "description": "像素猫。2026-12 由 4 行网格迁到 Codex V1 网格（scripts/migrate_pet_to_codex_v1.py）。",
    },
    "lynn": {
        "displayName": "lynn",
        "description": "lynn 官方立绘，最初由大模型生成的网格图导入；2026-12 由 4 行网格迁到 Codex V1 网格（scripts/migrate_pet_to_codex_v1.py）。",
    },
}

# The chat bubble's avatar: the top-left crop of the old pixel-cat sheet that
# chat.css used to take with background-size 236x128 and position 0 -4px.
AVATAR_BOX = (0, 26, 234, 260)


def fail(message: str) -> None:
    print(f"migrate_pet_to_codex_v1: {message}", file=sys.stderr)
    raise SystemExit(1)


def cell(img: Image.Image, row: int, col: int) -> Image.Image:
    return img.crop((col * CW, row * CH, (col + 1) * CW, (row + 1) * CH))


def zero_hidden_rgb(img: Image.Image) -> Image.Image:
    """Set RGB to 0 wherever alpha is 0 (leaves visible pixels untouched)."""
    out = img.copy()
    r, g, b, a = out.split()
    hidden = a.point(lambda v: 255 if v == 0 else 0)
    for channel in (r, g, b):
        channel.paste(0, mask=hidden)
    out = Image.merge("RGBA", (r, g, b, a))
    return out


def load_old_sheet(path: str) -> Image.Image:
    img = Image.open(path).convert("RGBA")
    if img.size != (COLS * CW, OLD_ROWS * CH):
        fail(f"{path} is {img.size[0]}x{img.size[1]}, expected a 4-row sheet of "
             f"{COLS * CW}x{OLD_ROWS * CH}")
    return img


def compose(old: Image.Image) -> Image.Image:
    new = Image.new("RGBA", (COLS * CW, NEW_ROWS * CH), (0, 0, 0, 0))
    for row, sources in ROW_MAP.items():
        for col, (src_row, src_col) in enumerate(sources):
            new.paste(cell(old, src_row, src_col), (col * CW, row * CH))
    return zero_hidden_rgb(new)


def check(new: Image.Image, old: Image.Image, name: str) -> None:
    if new.size != (COLS * CW, NEW_ROWS * CH):
        fail(f"{name}: sheet is {new.size}, expected {(COLS * CW, NEW_ROWS * CH)}")
    used = {(row, col) for row, sources in ROW_MAP.items() for col in range(len(sources))}
    blank = bytes(CW * CH * 4)
    for row in range(NEW_ROWS):
        for col in range(COLS):
            got = cell(new, row, col).tobytes()
            if (row, col) not in used:
                if got != blank:
                    fail(f"{name}: unused cell row {row} col {col} is not fully transparent")
                continue
            src_row, src_col = ROW_MAP[row][col]
            want = zero_hidden_rgb(cell(old, src_row, src_col)).tobytes()
            if got != want:
                fail(f"{name}: cell row {row} col {col} differs from its source "
                     f"(row {src_row} col {src_col})")
    hidden = new.getchannel("A").point(lambda v: 255 if v == 0 else 0)
    for channel in new.split()[:3]:
        if channel.point(lambda v: 255 if v else 0).getbbox() and \
                Image.composite(channel, Image.new("L", channel.size, 0), hidden).getbbox():
            fail(f"{name}: a fully transparent pixel still carries a colour")


def write_pack(new: Image.Image, out_root: str, pet_id: str) -> None:
    pack = os.path.join(out_root, pet_id)
    os.makedirs(pack, exist_ok=True)
    new.save(os.path.join(pack, "spritesheet.png"), "PNG", optimize=True)
    manifest = {
        "id": pet_id,
        "displayName": PETS[pet_id]["displayName"],
        "description": PETS[pet_id]["description"],
        "spritesheetPath": "spritesheet.png",
        "animations": ANIMATIONS,
    }
    with open(os.path.join(pack, "pet.json"), "w", encoding="utf-8") as fh:
        fh.write(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")


def on_dark(img: Image.Image) -> Image.Image:
    bg = Image.new("RGBA", img.size, (46, 46, 46, 255))
    bg.alpha_composite(img)
    return bg


def compare(old: Image.Image, new: Image.Image, pet_id: str, out_dir: str) -> None:
    """Old working loop next to the new one on one timeline, plus a still sheet."""
    os.makedirs(out_dir, exist_ok=True)
    gap, step_ms, frames = 12, 40, 70
    canvas_w = CW * 2 + gap
    frames_out = []
    for i in range(frames):
        t = i * step_ms
        old_idx = int(t // (1000 / 6)) % 8
        new_idx = int(t // (1000 / 4.5)) % 6
        frame = Image.new("RGBA", (canvas_w, CH), (46, 46, 46, 255))
        frame.alpha_composite(cell(old, 1, old_idx), (0, 0))
        frame.alpha_composite(cell(new, 7, new_idx), (CW + gap, 0))
        frames_out.append(frame.convert("RGB").convert("P", palette=Image.ADAPTIVE))
    frames_out[0].save(
        os.path.join(out_dir, f"compare-{pet_id}.gif"), save_all=True,
        append_images=frames_out[1:], duration=step_ms, loop=0,
    )
    # stills: each old row above its new home
    pairs = [(0, 0), (2, 4), (3, 3), (1, 7)]
    sheet = Image.new("RGBA", (COLS * CW, CH * len(pairs) * 2), (46, 46, 46, 255))
    for n, (old_row, new_row) in enumerate(pairs):
        sheet.alpha_composite(old.crop((0, old_row * CH, COLS * CW, (old_row + 1) * CH)),
                              (0, (2 * n) * CH))
        sheet.alpha_composite(new.crop((0, new_row * CH, COLS * CW, (new_row + 1) * CH)),
                              (0, (2 * n + 1) * CH))
    on_dark(sheet).convert("RGB").save(os.path.join(out_dir, f"compare-{pet_id}.png"))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cat", required=True, help="old 4-row pixel-cat sheet")
    parser.add_argument("--lynn", required=True, help="old 4-row lynn sheet")
    parser.add_argument("--out", required=True, help="directory that receives pets/<id>/")
    parser.add_argument("--avatar-out", required=True, help="PNG path of the chat avatar crop")
    parser.add_argument("--compare-out", help="directory for the before/after pictures")
    args = parser.parse_args()

    for path, pet_id in ((args.cat, "default"), (args.lynn, "lynn")):
        old = load_old_sheet(path)
        new = compose(old)
        check(new, old, pet_id)
        write_pack(new, args.out, pet_id)
        if args.compare_out:
            compare(old, new, pet_id, args.compare_out)
        print(f"{pet_id}: wrote {os.path.join(args.out, pet_id)} "
              f"({new.size[0]}x{new.size[1]}, self-check passed)")

    avatar_dir = os.path.dirname(args.avatar_out)
    if avatar_dir:
        os.makedirs(avatar_dir, exist_ok=True)
    load_old_sheet(args.cat).crop(AVATAR_BOX).save(args.avatar_out, "PNG", optimize=True)
    print(f"avatar: wrote {args.avatar_out}")


if __name__ == "__main__":
    main()
