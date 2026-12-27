"""How wide each letter of B612 is, for the pictures the site draws (src/picture.ts).

The Worker has to break and shorten text itself before it draws a picture, so it
needs the widths. Run this again only when the font files change:

    pip install fonttools brotli
    python brand/letter-widths.py
"""
import json
import pathlib

from fontTools.ttLib import TTFont

root = pathlib.Path(__file__).resolve().parent.parent
lines = [
    "// Written by brand/letter-widths.py from the fonts in public/fonts. Do not edit by hand.",
    "// Width of each letter in thousandths of the letter size. A letter that is not listed is not in the font.",
]
for name, file in {"REGULAR": "b612-latin-400-normal", "BOLD": "b612-latin-700-normal", "MONO": "b612-mono-latin-400-normal"}.items():
    font = TTFont(root / "public" / "fonts" / f"{file}.woff2")
    per_em = font["head"].unitsPerEm
    widths = {
        chr(code): round(font["hmtx"][glyph][0] * 1000 / per_em)
        for code, glyph in sorted(font.getBestCmap().items())
        if code >= 0x20 and code != 0xAD
    }
    lines.append(f"export const {name}: Record<string, number> = {json.dumps(widths, ensure_ascii=False, separators=(',', ':'))};")
(root / "src" / "letter-widths.ts").write_text("\n".join(lines) + "\n", encoding="utf-8")
