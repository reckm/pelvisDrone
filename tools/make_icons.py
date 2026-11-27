# Erzeugt die App-Icons. Aufruf: python3 tools/make_icons.py
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "icons"
S = 1024

img = Image.new("RGB", (S, S), (24, 19, 16))
# sanfter radialer Schein
glow = Image.new("L", (S, S), 0)
ImageDraw.Draw(glow).ellipse((S * 0.12, S * 0.12, S * 0.88, S * 0.88), fill=90)
glow = glow.filter(ImageFilter.GaussianBlur(S * 0.12))
img.paste((120, 72, 36), (0, 0), glow)

d = ImageDraw.Draw(img)
# zwei stehende Töne: zwei waagrechte Linien
w = int(S * 0.075)
d.rounded_rectangle((S * 0.22, S * 0.36 - w / 2, S * 0.78, S * 0.36 + w / 2), radius=w // 2, fill=(246, 222, 186))
d.rounded_rectangle((S * 0.22, S * 0.62 - w / 2, S * 0.78, S * 0.62 + w / 2), radius=w // 2, fill=(232, 160, 92))

for size, name in [(512, "icon-512.png"), (192, "icon-192.png"), (180, "apple-touch-icon.png")]:
    img.resize((size, size), Image.LANCZOS).save(OUT / name)
    print("wrote", name)
