"""アイコン生成: 黒地に白い円（ガラス風の縁）とチェック。python tools/make_icons.py"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

OUT = Path(sys.argv[1] if len(sys.argv) > 1 else '.')

def icon(n):
    s = 4  # 4倍で描いて縮小（アンチエイリアス）
    W = n * s
    im = Image.new('RGB', (W, W), (0, 0, 0))
    glow = Image.new('L', (W, W), 0)
    ImageDraw.Draw(glow).ellipse([W*.2, W*.2, W*.8, W*.8], fill=60)
    im.paste((60, 60, 64), (0, 0), glow.filter(ImageFilter.GaussianBlur(W*.08)))
    d = ImageDraw.Draw(im)
    d.ellipse([W*.24, W*.24, W*.76, W*.76], outline=(235, 235, 240), width=int(W*.035))
    d.line([(W*.38, W*.51), (W*.47, W*.60), (W*.63, W*.42)], fill=(255, 255, 255), width=int(W*.045), joint='curve')
    return im.resize((n, n), Image.LANCZOS)

for n, name in [(192, 'icon-192.png'), (512, 'icon-512.png'), (180, 'apple-touch-icon.png')]:
    icon(n).save(OUT / name)
print('ok')
