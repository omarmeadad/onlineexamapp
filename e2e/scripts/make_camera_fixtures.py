"""
Builds the fake-camera fixtures used by the end-to-end tests:

  fixtures/camera/face.png   a drawn (not real) student at a desk
  fixtures/camera/phone.png  the same student holding a smartphone

The camera images go through the real AI models in the browser (BlazeFace for the face,
YOLOv8n for the phone), so the tests exercise actual detection, not a stub.
Run: python3 scripts/make_camera_fixtures.py
"""

import sys, math
from PIL import Image, ImageDraw, ImageFilter

W, H = 640, 480

def radial(img, box, inner, outer):
    x0, y0, x1, y1 = box
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    rx, ry = (x1 - x0) / 2, (y1 - y0) / 2
    px = img.load()
    for y in range(int(y0), int(y1)):
        for x in range(int(x0), int(x1)):
            d = ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2
            if d <= 1:
                t = d ** 1.5
                px[x, y] = tuple(int(inner[i] * (1 - t) + outer[i] * t) for i in range(3))

def person(dx=0, dy=0, yaw=0.0):
    img = Image.new("RGB", (W, H))
    d = ImageDraw.Draw(img)
    for y in range(H):  # wall gradient
        c = int(205 - y * 0.08)
        d.line([(0, y), (W, y)], fill=(c, c - 6, c - 16))
    d.rectangle([0, 400, W, H], fill=(120, 90, 60))  # desk
    cx, cy = 320 + dx, 200 + dy
    # shoulders / shirt
    d.ellipse([cx - 190, cy + 120, cx + 190, cy + 420], fill=(40, 70, 120))
    d.rectangle([cx - 35, cy + 70, cx + 35, cy + 140], fill=(214, 168, 135))  # neck
    # hair back
    d.ellipse([cx - 92, cy - 125, cx + 92, cy + 60], fill=(45, 30, 20))
    # face
    radial(img, (cx - 80, cy - 105, cx + 80, cy + 105), (236, 192, 160), (196, 146, 112))
    d = ImageDraw.Draw(img)
    # hair fringe
    d.chord([cx - 88, cy - 128, cx + 88, cy - 10], 180, 360, fill=(45, 30, 20))
    # ears
    d.ellipse([cx - 92, cy - 20, cx - 70, cy + 25], fill=(214, 165, 130))
    d.ellipse([cx + 70, cy - 20, cx + 92, cy + 25], fill=(214, 165, 130))
    off = int(yaw * 30)
    for sx in (-1, 1):
        ex = cx + sx * 33 + off
        ey = cy - 15
        d.line([(ex - 22, ey - 22), (ex, ey - 27), (ex + 22, ey - 21)], fill=(50, 32, 22), width=6)  # brow
        d.ellipse([ex - 20, ey - 9, ex + 20, ey + 9], fill=(250, 250, 248))  # eye white
        d.ellipse([ex - 9, ey - 9, ex + 9, ey + 9], fill=(90, 60, 35))  # iris
        d.ellipse([ex - 4, ey - 4, ex + 4, ey + 4], fill=(10, 10, 10))  # pupil
        d.ellipse([ex + 1, ey - 5, ex + 4, ey - 2], fill=(255, 255, 255))
        d.arc([ex - 21, ey - 11, ex + 21, ey + 11], 190, 350, fill=(60, 40, 30), width=3)  # lid
    # nose
    d.line([(cx + off, cy - 10), (cx + off - 6, cy + 28)], fill=(180, 125, 95), width=3)
    d.ellipse([cx + off - 14, cy + 26, cx + off - 6, cy + 33], fill=(140, 90, 70))
    d.ellipse([cx + off + 6, cy + 26, cx + off + 14, cy + 33], fill=(140, 90, 70))
    # mouth
    d.chord([cx + off - 28, cy + 45, cx + off + 28, cy + 72], 0, 180, fill=(180, 80, 80))
    d.line([(cx + off - 28, cy + 55), (cx + off + 28, cy + 55)], fill=(120, 50, 50), width=2)
    return img

def phone(img, x, y, w=90, h=180, angle=0):
    ph = Image.new("RGBA", (w + 20, h + 20), (0, 0, 0, 0))
    p = ImageDraw.Draw(ph)
    p.rounded_rectangle([10, 10, 10 + w, 10 + h], radius=14, fill=(20, 20, 22), outline=(120, 120, 125), width=2)
    sx0, sy0, sx1, sy1 = 16, 24, 4 + w, h - 2
    for yy in range(sy0, sy1):  # screen wallpaper
        t = (yy - sy0) / (sy1 - sy0)
        p.line([(sx0, yy), (sx1, yy)], fill=(int(40 + 60 * t), int(90 + 40 * t), int(200 - 80 * t)))
    cols = 4 if w < h else 6
    gw = (sx1 - sx0) / cols
    rows = max(1, int((sy1 - sy0 - 14) // (gw * 1.15)))
    for r in range(rows):
        for c in range(cols):
            ix = sx0 + c * gw + gw * 0.18
            iy = sy0 + 10 + r * gw * 1.15
            col = [(240, 80, 70), (80, 200, 120), (250, 200, 60), (90, 160, 250), (230, 230, 240), (180, 90, 220)][(r * cols + c) % 6]
            p.rounded_rectangle([ix, iy, ix + gw * 0.64, iy + gw * 0.64], radius=4, fill=col)
    p.ellipse([10 + w / 2 - 4, 14, 10 + w / 2 + 4, 20], fill=(60, 60, 70))  # camera
    ph = ph.rotate(angle, expand=True, resample=Image.BICUBIC)
    img.paste(ph, (x, y), ph)
    # fingers around the phone
    d = ImageDraw.Draw(img)
    for i in range(3):
        fy = y + int(h * 0.3) + i * 26
        d.rounded_rectangle([x + 2, fy, x + 22, fy + 20], radius=8, fill=(214, 165, 130))
    d.rounded_rectangle([x + w - 4, y + int(h * 0.35), x + w + 18, y + int(h * 0.35) + 60], radius=10, fill=(214, 165, 130))

def tablet(img, x, y, w=230, h=170):
    phone(img, x, y, w, h)

def laptop(img, x, y, w=260, h=160):
    d = ImageDraw.Draw(img)
    d.polygon([(x - 20, y + h), (x + w + 20, y + h), (x + w, y + h - 18), (x, y + h - 18)], fill=(170, 170, 175))
    d.rounded_rectangle([x, y, x + w, y + h - 20], radius=6, fill=(30, 30, 35))
    d.rectangle([x + 8, y + 8, x + w - 8, y + h - 28], fill=(235, 238, 245))
    for i in range(6):
        d.rectangle([x + 20, y + 20 + i * 16, x + w - 30 - (i % 3) * 40, y + 28 + i * 16], fill=(90, 110, 150))

if __name__ == "__main__":
    import os
    here = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(here, "..", "fixtures")
    os.makedirs(os.path.join(out, "camera"), exist_ok=True)
    person().filter(ImageFilter.GaussianBlur(0.8)).save(os.path.join(out, "camera", "face.png"))
    img = person()
    phone(img, 430, 250, angle=-8)
    img.filter(ImageFilter.GaussianBlur(0.8)).save(os.path.join(out, "camera", "phone.png"))
    print("fixtures written to", os.path.abspath(out))
