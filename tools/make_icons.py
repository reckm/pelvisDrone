# Erzeugt die App-Icons im Portal-Stil. Aufruf: python3 tools/make_icons.py
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(__file__).resolve().parent.parent / "icons"
S = 1024
BG = (42, 30, 36)
SKY = [(143, 169, 196), (223, 166, 136), (198, 90, 58)]
APRICOT = (223, 166, 136)

img = Image.new("RGB", (S, S), BG)

# Halo
halo = Image.new("L", (S, S), 0)
ImageDraw.Draw(halo).ellipse((S * .2, S * .14, S * .8, S * .86), fill=70)
halo = halo.filter(ImageFilter.GaussianBlur(S * .08))
img.paste((198, 90, 58), (0, 0), halo)

# Portal mit Morgenverlauf
rx, ry = S * .2, S * .26
cx, cy = S / 2, S / 2
grad = Image.new("RGB", (S, S))
gd = ImageDraw.Draw(grad)
for y in range(S):
    t = min(1, max(0, (y - (cy - ry)) / (2 * ry)))
    a, b, u = (SKY[0], SKY[1], t / .55) if t < .55 else (SKY[1], SKY[2], (t - .55) / .45)
    gd.line([(0, y), (S, y)], fill=tuple(int(a[i] + (b[i] - a[i]) * u) for i in range(3)))
mask = Image.new("L", (S, S), 0)
ImageDraw.Draw(mask).ellipse((cx - rx, cy - ry, cx + rx, cy + ry), fill=255)
img.paste(grad, (0, 0), mask)

d = ImageDraw.Draw(img)
# Lissajous 3:2 im Portal
pts = []
for i in range(721):
    t = i / 720 * 2 * math.pi
    pts.append((cx + rx * .62 * math.sin(3 * t + math.pi / 4), cy + ry * .7 * math.sin(2 * t)))
d.line(pts, fill=BG, width=int(S * .009), joint="curve")
# Punktkranz
for i in range(36):
    t = i / 36 * 2 * math.pi
    x, y = cx + (rx + S * .045) * math.cos(t), cy + (ry + S * .05) * math.sin(t)
    r = S * .007
    d.ellipse((x - r, y - r, x + r, y + r), fill=APRICOT)

for size, name in [(512, "icon-512.png"), (192, "icon-192.png"), (180, "apple-touch-icon.png")]:
    img.resize((size, size), Image.LANCZOS).save(OUT / name)
    print("wrote", name)
