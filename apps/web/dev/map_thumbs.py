# SPDX-FileCopyrightText: 2026 The Untraded Authors
# SPDX-License-Identifier: AGPL-3.0-only
"""Makes the small models of the maps for the lists of matches, from their pictures.

    uv run --with pillow python apps/web/dev/map_thumbs.py

Reads `public/relief/stills/*.webp` (`src/components/relief/bake/README.md`) and writes
`public/relief/thumbs/*.webp`: the model cut to its edges, whole, in a box of the same size for
every map (`MapThumb` shows it at half that size). Run it again when the pictures change.
"""

from pathlib import Path

from PIL import Image, ImageChops, ImageFilter

BOX = (136, 92)
FADE = 26
RELIEF = Path(__file__).parents[1] / "public" / "relief"


def thumb(source: Path) -> Image.Image:
    picture = Image.open(source).convert("RGBA")
    # The largest models run out of their picture: they fade out there rather than end in a cut.
    edge = Image.new("L", picture.size, 0)
    edge.paste(255, (FADE, FADE, picture.width - FADE, picture.height - FADE))
    alpha = ImageChops.multiply(
        picture.getchannel("A"), edge.filter(ImageFilter.GaussianBlur(FADE / 2))
    )
    picture.putalpha(alpha)
    picture = picture.crop(alpha.point(lambda a: 255 if a > 60 else 0).getbbox())
    picture.thumbnail(BOX, Image.Resampling.LANCZOS)
    box = Image.new("RGBA", BOX)
    box.paste(picture, ((BOX[0] - picture.width) // 2, (BOX[1] - picture.height) // 2))
    return box


def main() -> None:
    out = RELIEF / "thumbs"
    out.mkdir(exist_ok=True)
    for source in sorted((RELIEF / "stills").glob("*.webp")):
        thumb(source).save(out / source.name, quality=72, alpha_quality=80, method=6)
        print(source.stem, (out / source.name).stat().st_size)


if __name__ == "__main__":
    main()
