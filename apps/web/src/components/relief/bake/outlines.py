# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Turns our radars (`public/radars/*.svg`) into the outlines of a scale model: four terraces, and
the solids between them (what the navigation mesh does not walk on: walls, buildings).

    python outlines.py <public/radars> <outlines.json> [map...]   # numpy and opencv, then pack.mjs

Heights are ranks: the outlines say which terrace, never how many metres. A map with two storeys
gives two models in the same box: the whole building, and `<map>_lower`, its lower storey with the
upper one taken off, as the roof of a doll's house.
"""

import json
import re
import sys
from pathlib import Path

import cv2
import numpy as np

S = 4  # raster pixels per radar pixel
PAD = 20  # radar pixels around the walkable area
GAP = 2.8  # half-width of what is a crack (around a crate), not a wall
RIM = 7.5  # thickness of the walls that close the model
EPS = 0.75  # how far a simplified outline may stray
TUCK = 2.5  # how far a terrace goes under the solid beside it
NOTCH = 15  # half-width of the outer notches filled with solid
# Which file gives which terraces, the base first. Two-level maps stack both on four terraces.
STACK: dict[str, list[tuple[str, list[int]]]] = {
    "de_nuke": [("de_nuke_lower", [0, 0, 0]), ("de_nuke", [0, 1, 2, 3])],
    "de_train": [("de_train_lower", [0, 1, 1, 2]), ("de_train", [3, 3, 3, 3])],
    "de_vertigo": [("de_vertigo_lower", [0, 0, 0]), ("de_vertigo", [1, 2, 3])],
}
# The lower storeys on their own.
LOWER: dict[str, list[tuple[str, list[int]]]] = {
    "de_nuke_lower": [("de_nuke_lower", [0, 1, 2])],
    "de_train_lower": [("de_train_lower", [0, 1, 2, 3])],
    "de_vertigo_lower": [("de_vertigo_lower", [0, 1, 2])],
}
MAPS = [
    "ancient",
    "anubis",
    "cache",
    "dust2",
    "inferno",
    "mirage",
    "nuke",
    "overpass",
    "train",
    "vertigo",
]
MODELS = [f"de_{name}" for name in MAPS] + list(LOWER)


def disc(radius: float) -> np.ndarray:
    n = max(1, round(radius * S))
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * n + 1, 2 * n + 1))


def clean(mask: np.ndarray, area: float) -> np.ndarray:
    """Drops the islands and fills the holes under `area` square radar pixels."""
    out = mask.copy()
    for value in (1, 0):
        count, labels, stats, _ = cv2.connectedComponentsWithStats(
            (out == value).astype(np.uint8), connectivity=4
        )
        small = [i for i in range(1, count) if stats[i, cv2.CC_STAT_AREA] < area * S * S]
        out[np.isin(labels, small)] = 1 - value
    return out


def polygons(svg: str) -> list[list[np.ndarray]]:
    return [
        [
            np.array([float(n) for n in re.split("[L,]", part.replace("Z", ""))]).reshape(-1, 2)
            for part in d.split("M")
            if part
        ]
        for d in re.findall(r'<path[^>]*\sd="([^"]+)"', svg)
    ]


def rings(mask: np.ndarray, x0: float, y0: float) -> list[list[list[int]]]:
    """Outer rings with their holes, simplified, in eighths of a radar pixel."""
    found, tree = cv2.findContours(mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
    groups: dict[int, list[list[int]]] = {}
    if tree is None:
        return []

    def ring(i: int) -> list[int]:
        near = cv2.approxPolyDP(found[i], EPS * S, True).reshape(-1, 2)
        points = (near + 0.5) / S + [x0, y0]
        return [round(v * 8) for v in points.reshape(-1)] if len(near) > 2 else []

    for i, (_, _, _, parent) in enumerate(tree[0]):
        if parent < 0:
            groups[i] = [ring(i)]
    for i, (_, _, _, parent) in enumerate(tree[0]):
        if parent >= 0 and (hole := ring(i)):
            groups[parent].append(hole)
    return [g for g in groups.values() if g[0]]


def layers_of(files: list[tuple[str, list[int]]], radars: Path) -> list[tuple[int, np.ndarray]]:
    return [
        (level, polygon)
        for file, levels in files
        for level, band in zip(
            levels, polygons((radars / f"{file}.svg").read_text("utf-8")), strict=False
        )
        for polygon in band
    ]


def build(name: str, radars: Path) -> dict[str, object]:
    whole = name.removesuffix("_lower")
    building = layers_of(STACK.get(whole, [(whole, [0, 1, 2, 3])]), radars)
    layers = layers_of(LOWER[name], radars) if name in LOWER else building
    # Both storeys in the building's box: one frame, one camera.
    every = np.concatenate([p for _, p in building])
    x0, y0 = np.floor(every.min(0)) - PAD
    x1, y1 = np.ceil(every.max(0)) + PAD
    shape = (int((y1 - y0) * S), int((x1 - x0) * S))
    void = 255
    floor = np.full(shape, void, np.uint8)
    for level, polygon in layers:
        points = np.round((polygon - [x0, y0]) * S * 16).astype(np.int32)
        cv2.fillPoly(floor, [points], level, shift=4)

    walk = (floor != void).astype(np.uint8)
    closed = clean(cv2.morphologyEx(walk, cv2.MORPH_CLOSE, disc(GAP)), 14)
    # Door frames, pipes, sills: a model is cut simpler than the mesh.
    closed = clean((cv2.GaussianBlur(closed.astype(np.float32), (0, 0), 1.5 * S) > 0.5) * 1, 40)
    closed = closed.astype(np.uint8)
    # The crack around a crate belongs to the ground it stands on.
    low = cv2.erode(floor, disc(GAP + 2))
    level = np.where(walk == 1, floor, low)

    # Terraces: rounded where the mesh splinters on a slope, kept inside the walkable area.
    weight = cv2.GaussianBlur(closed.astype(np.float32), (0, 0), 2 * S) + 1e-6
    terraces = [closed]
    for k in (1, 2, 3):
        raw = ((level >= k) & (level != void) & (closed == 1)).astype(np.float32)
        smooth = (cv2.GaussianBlur(raw, (0, 0), 2 * S) / weight > 0.5).astype(np.uint8) & closed
        smooth = cv2.morphologyEx(smooth, cv2.MORPH_OPEN, disc(2.2)) & closed
        terraces.append(clean(smooth, 85) & closed & terraces[-1])

    # Solids: the closed courts and buildings, the notches of the outline, and a rim around it.
    _, labels = cv2.connectedComponents((closed == 0).astype(np.uint8), connectivity=4)
    outside = labels == labels[0, 0]
    filled = cv2.morphologyEx(closed, cv2.MORPH_CLOSE, disc(NOTCH))
    solid = (closed == 0) & (~outside | (filled == 1) | (cv2.dilate(closed, disc(RIM)) == 1))
    block = clean((solid | (closed == 1)).astype(np.uint8), 200)
    solid = ((block == 1) & (closed == 0)).astype(np.uint8)

    slabs = [t | (cv2.dilate(t, disc(TUCK)) & solid) for t in terraces] + [solid]
    return {
        "box": [int(x0), int(y0), int(x1), int(y1)],
        "slabs": [rings(s, x0, y0) for s in slabs],
    }


if __name__ == "__main__":
    models = {name: build(name, Path(sys.argv[1])) for name in sys.argv[3:] or MODELS}
    Path(sys.argv[2]).write_text(json.dumps(models), encoding="utf-8")
    for name, model in models.items():
        print(name, model["box"], [sum(len(r) // 2 for g in s for r in g) for s in model["slabs"]])
