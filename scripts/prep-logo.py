"""Переэкспорт изображения: делаем фон прозрачным и обрезаем поля в исходном разрешении (без масштабирования), сохраняем в **WebP без потерь**,
чтобы избежать размытия от увеличения и сжатия с потерями."""
import os
from PIL import Image

BASE = r"C:\Users\Administrator\Desktop\Бесконечное-поколение-N-Антигравитация\Бесконечное-поколение-N-Антигравитация\assets"
src = os.path.join(BASE, "logo-neon.png")
out = os.path.join(BASE, "logo-neon-wm.webp")

img = Image.open(src).convert("RGBA")
px = img.load()
w, h = img.size
for y in range(h):
    for x in range(w):
        r, g, b, a = px[x, y]
        if r > 235 and g > 235 and b > 235:
            px[x, y] = (r, g, b, 0)
        elif r > 200 and g > 200 and b > 200:
            px[x, y] = (r, g, b, 120)

bbox = img.getbbox()
if bbox:
    img = img.crop(bbox)

# Без масштабирования: сохраняем исходное разрешение, на экране отображается 1:1 ~ 1.03x, без размытия
img.save(out, "WEBP", lossless=True, quality=100, method=6)
print("size", img.size, "bytes", os.path.getsize(out))
