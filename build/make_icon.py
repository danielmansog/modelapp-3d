"""Genera el icono de ModelApp 3D (build/icon.png, build/icon.ico, electron/icon.ico, public/favicon.png).

Uso:  python build/make_icon.py
Dibujo: cubo isométrico blanco con la arista superior achaflanada en azul claro, sobre un
cuadrado redondeado con degradado azul. Se dibuja a 4x y se reduce para suavizar bordes.
"""
import math
import os

from PIL import Image, ImageDraw, ImageFilter

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SS = 4  # supersampling
BASE = 1024
S = BASE * SS


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))


def hex_rgb(h):
    h = h.lstrip('#')
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def background():
    # Vertical gradient clipped to a rounded square
    top, bottom = hex_rgb('#3B82F6'), hex_rgb('#1E3A8A')
    grad = Image.new('RGBA', (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        gd.line([(0, y), (S, y)], fill=lerp(top, bottom, y / (S - 1)) + (255,))
    mask = Image.new('L', (S, S), 0)
    margin = int(S * 0.04)
    ImageDraw.Draw(mask).rounded_rectangle(
        [margin, margin, S - margin, S - margin], radius=int(S * 0.215), fill=255
    )
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    img.paste(grad, (0, 0), mask)

    # Soft top highlight for depth
    hl = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(hl).ellipse([-S * 0.2, -S * 0.75, S * 1.2, S * 0.42], fill=(255, 255, 255, 34))
    hl = hl.filter(ImageFilter.GaussianBlur(S * 0.04))
    hl_masked = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    hl_masked.paste(hl, (0, 0), mask)
    return Image.alpha_composite(img, hl_masked)


def iso(x, y, z, cx, cy, s):
    c30, s30 = math.cos(math.radians(30)), math.sin(math.radians(30))
    return (cx + (x - y) * c30 * s, cy + (x + y) * s30 * s - z * s)


def cube(img):
    cx, cy, s = S * 0.5, S * 0.53, S * 0.30
    ch = 0.24  # chamfer size (fraction of the cube side)
    h = 0.5
    P = lambda x, y, z: iso(x, y, z, cx, cy, s)

    # Drop shadow
    shadow = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    floor = [P(-h, -h, -h), P(h, -h, -h), P(h, h, -h), P(-h, h, -h)]
    floor = [(px + S * 0.025, py + S * 0.035) for px, py in floor]
    sd.polygon(floor, fill=(8, 20, 60, 120))
    shadow = shadow.filter(ImageFilter.GaussianBlur(S * 0.03))
    img.alpha_composite(shadow)

    faces = [
        # top (z = +h), cut back by the chamfer along x
        ([P(-h, -h, h), P(h - ch, -h, h), P(h - ch, h, h), P(-h, h, h)], '#FFFFFF'),
        # chamfer strip between top and the +x face
        ([P(h - ch, -h, h), P(h, -h, h - ch), P(h, h, h - ch), P(h - ch, h, h)], '#93C5FD'),
        # +x face (lower right)
        ([P(h, -h, h - ch), P(h, -h, -h), P(h, h, -h), P(h, h, h - ch)], '#94A3B8'),
        # +y face (lower left) — pentagon because of the chamfer corner
        ([P(-h, h, h), P(h - ch, h, h), P(h, h, h - ch), P(h, h, -h), P(-h, h, -h)], '#DCE3EC'),
    ]
    d = ImageDraw.Draw(img)
    stroke = hex_rgb('#0F172A') + (255,)
    width = int(S * 0.011)
    for pts, color in faces:
        d.polygon(pts, fill=hex_rgb(color) + (255,))
    for pts, _ in faces:
        d.line(pts + [pts[0]], fill=stroke, width=width, joint='curve')
    # round line caps at the vertices
    r = width / 2
    for pts, _ in faces:
        for px, py in pts:
            d.ellipse([px - r, py - r, px + r, py + r], fill=stroke)


def main():
    img = background()
    cube(img)
    master = img.resize((BASE, BASE), Image.LANCZOS)

    os.makedirs(os.path.join(ROOT, 'build'), exist_ok=True)
    os.makedirs(os.path.join(ROOT, 'public'), exist_ok=True)
    master.save(os.path.join(ROOT, 'build', 'icon.png'))
    sizes = [(n, n) for n in (16, 24, 32, 48, 64, 128, 256)]
    master.save(os.path.join(ROOT, 'build', 'icon.ico'), sizes=sizes)
    master.save(os.path.join(ROOT, 'electron', 'icon.ico'), sizes=sizes)
    master.resize((64, 64), Image.LANCZOS).save(os.path.join(ROOT, 'public', 'favicon.png'))
    print('Icono generado')


if __name__ == '__main__':
    main()
