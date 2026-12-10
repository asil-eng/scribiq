"""Builds Scribiq's icons and logos in public/ from the source art in logo/.

Run from the project root:  python3 scripts/brand-assets.py   (needs Pillow)

  logo/Scribiq_ Playful Purple Pen Logo.png   square logo, transparent
  logo/Scribiq Purple Creative Splash.png     wide banner (social preview)
"""

from pathlib import Path

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
SRC_LOGO = ROOT / "logo" / "Scribiq_ Playful Purple Pen Logo.png"
SRC_SPLASH = ROOT / "logo" / "Scribiq Purple Creative Splash.png"
OUT = ROOT / "public"

ICON_BG = (255, 255, 255, 255)


def trim(im: Image.Image) -> Image.Image:
    return im.crop(im.getchannel("A").point(lambda v: 255 if v > 8 else 0).getbbox())


def mark_only(logo: Image.Image) -> Image.Image:
    """The tablet-and-pen mark without the wordmark under it. The dots of
    the "i"s poke up beside the tablet's shadow, so clear them first."""
    im = logo.copy()
    ImageDraw.Draw(im).rectangle((560, 700, im.width, im.height), fill=(0, 0, 0, 0))
    return trim(im.crop((0, 0, im.width, 728)))


def for_dark_ui(im: Image.Image) -> Image.Image:
    """Navy outlines and lettering turn near-white; the purple stays."""
    px = im.copy()
    data = [
        (244, 242, 255, a) if a and max(r, g, b) < 110 and b < 120 else (r, g, b, a)
        for (r, g, b, a) in (px.get_flattened_data() if hasattr(px, "get_flattened_data") else px.getdata())
    ]
    px.putdata(data)
    return px


def fit(im: Image.Image, size: int, pad: float) -> Image.Image:
    """Scale `im` to fit a size x size square with `pad` of it left empty."""
    box = round(size * (1 - 2 * pad))
    s = min(box / im.width, box / im.height)
    small = im.resize((max(1, round(im.width * s)), max(1, round(im.height * s))), Image.LANCZOS)
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    canvas.alpha_composite(small, ((size - small.width) // 2, (size - small.height) // 2))
    return canvas


def icon(mark: Image.Image, size: int, pad: float, radius: float) -> Image.Image:
    """The mark on a white tile. radius 0 = full square (iOS / maskable
    icons are rounded by the system)."""
    tile = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(tile).rounded_rectangle((0, 0, size - 1, size - 1), radius=round(size * radius), fill=ICON_BG)
    tile.alpha_composite(fit(mark, size, pad))
    return tile


def main() -> None:
    logo = Image.open(SRC_LOGO).convert("RGBA")
    mark = mark_only(logo)
    full = trim(logo)

    # App icons and favicons
    icon(mark, 32, 0.06, 0.22).save(OUT / "scribiq-favicon.png", optimize=True)
    icon(mark, 192, 0.09, 0.22).save(OUT / "scribiq-icon-192.png", optimize=True)
    icon(mark, 512, 0.09, 0.22).save(OUT / "scribiq-icon.png", optimize=True)
    icon(mark, 512, 0.2, 0).save(OUT / "scribiq-icon-maskable.png", optimize=True)
    icon(mark, 180, 0.11, 0).convert("RGB").save(OUT / "scribiq-apple-icon.png", optimize=True)

    # Logos for the app's own screens, light and dark
    def save_logo(im: Image.Image, name: str, height: int) -> None:
        im.resize((round(im.width * height / im.height), height), Image.LANCZOS).save(OUT / name, optimize=True)

    save_logo(mark, "scribiq-mark.png", 128)
    save_logo(for_dark_ui(mark), "scribiq-mark-dark.png", 128)
    save_logo(full, "scribiq-logo.png", 400)
    save_logo(for_dark_ui(full), "scribiq-logo-dark.png", 400)

    # Social preview (Open Graph): 1200 x 630 crop of the splash
    splash = Image.open(SRC_SPLASH).convert("RGB")
    w = splash.width
    h = round(w * 630 / 1200)
    top = (splash.height - h) // 2
    splash.crop((0, top, w, top + h)).resize((1200, 630), Image.LANCZOS).save(
        OUT / "scribiq-og.jpg", quality=85, optimize=True, progressive=True
    )


if __name__ == "__main__":
    main()
