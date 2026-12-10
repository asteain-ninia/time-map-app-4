"""マニュアルの見本の下絵（manual/basemap/ne1-50m-sr-w-8192x4096.jpg）を作り直す。

元: Natural Earth I with Shaded Relief and Water（1:50m）。地形の陰影と水だけで、国境を含まない。
    https://naciscdn.org/naturalearth/50m/raster/NE1_50M_SR_W.zip
    （SHA-256 は下の EXPECTED_SHA256。記録は manual/元データ.md）

作り方: zip の中の TIFF（10800x5400、無圧縮の RGB）を 8192x4096 へ縮め（LANCZOS）、JPEG の品質 80 で書く。

下絵は追跡している。作り直しに Pillow（Python の外の道具）が要るので、生成器（cli.ts）は追跡した物を読むだけにした。
使い方: python -I make-basemap.py <NE1_50M_SR_W.zip> <出力先.jpg>
"""

import hashlib
import io
import sys
import zipfile

EXPECTED_SHA256 = "9e85417223414bbed425aea5dca0f0b4c5661fc94d4f14494140a21a08dfa450"
WIDTH, HEIGHT, QUALITY = 8192, 4096, 80


def main() -> int:
    try:
        from PIL import Image
    except ImportError:
        print("Pillow が無い（pip install pillow）", file=sys.stderr)
        return 1
    zpath, out = sys.argv[1], sys.argv[2]
    with open(zpath, "rb") as f:
        data = f.read()
    got = hashlib.sha256(data).hexdigest()
    if got != EXPECTED_SHA256:
        print(f"zip の SHA-256 が記録と違う（{got}）", file=sys.stderr)
        return 1
    Image.MAX_IMAGE_PIXELS = None
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        tif = z.read("NE1_50M_SR_W/NE1_50M_SR_W.tif")
    img = Image.open(io.BytesIO(tif)).convert("RGB").resize((WIDTH, HEIGHT), Image.LANCZOS)
    img.save(out, "JPEG", quality=QUALITY, optimize=True)
    print(f"{out}: {WIDTH}x{HEIGHT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
