"""マニュアルの見本の下絵（manual/basemap/derle-style-etopo2022-8192x4096.png）を作り直す。

様式: 所有者の出界図と同じ、標高の段ごとに 1 色で平たく塗る様式。段・高さ・色は manual/basemap/style.json が正本で、
      このスクリプトはそれを読んで塗る（値を写さない）。
元:   標高は NOAA NCEI の ETOPO 2022（60 秒角、surface。氷床は表面の高さ）。
      陸か水かは Natural Earth v5.1.2 の 10m の陸地（ne_10m_land）と湖（ne_10m_lakes）の面で決める。
      どれも下の EXPECTED_SHA256 と照合し、違えば止まる。取り寄せ先と利用条件の記録は manual/元データ.md。

作り方:
  1. ETOPO の格子（21600x10800、画素の中心が半分ずれた格子）と同じ大きさで、陸の面を塗り、湖の面を除く。
     面の中は輪の偶奇で穴を抜き（カスピ海は陸の面の穴、湖の中の島は湖の面の穴）、面どうしは重ねて足す
     （ne_10m_lakes ではヒューロン湖とジョージア湾などの面が重なっていて、偶奇でまとめると湖が陸に戻る）。
  2. 8192x4096 へ縮める。陸か水かは、出力の 1 画素が覆う元の範囲の半分以上が陸なら陸（多数決）。
  3. 陸の標高を、陸の割合で重みを付けて平均し、ガウス関数でならす（幅 SMOOTH_SIGMA_PX）。海の深さや海面の
     0 m を混ぜないので、岸の陸と小さな島が低い段へ寄らない。出界図の分高面は手で描いたなめらかな帯なので、
     ならさずに段に分けると山地が細かい斑点になり、様式が揃わない。ならすのは段に分ける前の標高だけで、
     絵の色はぼかさない。陸と水の境もならさない（Natural Earth の岸のまま）。
  4. 陸の画素を、ならした標高で段に分ける（style.json の boundaryRule: minMeters 以上 maxMeters 未満）。
     海面より低い陸は第一分高面。陸の面の外は、標高が正でも海。色を混ぜないので、出力は style.json の 6 色だけになる。
  5. 6 色のパレットの PNG で書く。

下絵は追跡している。作り直しに Python（numpy・Pillow・netCDF4・scipy）が要るので、生成器（cli.ts）は追跡した物を読むだけにした。
使い方: python -I make-basemap.py <ETOPO_2022_v1_60s_N90W180_surface.nc> <ne_10m_land.geojson> <ne_10m_lakes.geojson> <出力先.png>
"""

import hashlib
import json
import sys
from pathlib import Path

EXPECTED_SHA256 = {
    "etopo": "74bbc5c23e85188d93f0beba8116babf69e1a8f160e8dc9f053bf8df01b197b6",
    "land": "1ac90796408bc6ad6911d69448485d3c4dbf2190370080368a09976e1c9f7416",
    "lakes": "2d036f53dedec578001c5c30c2959ee7d4eebc1306900fa4367c49929ec8f2d9",
}
STYLE_PATH = Path(__file__).resolve().parent.parent / "basemap" / "style.json"
WIDTH, HEIGHT = 8192, 4096
SEA_CODE = 0
# 段に分ける前に、縮めた標高をならすガウス関数の幅（出力の画素。1 画素は赤道で約 4.9 km）。
SMOOTH_SIGMA_PX = 1.5


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 22), b""):
            h.update(chunk)
    return h.hexdigest()


def hex_rgb(color: str) -> tuple[int, int, int]:
    return int(color[1:3], 16), int(color[3:5], 16), int(color[5:7], 16)


def polygons(path: str):
    """GeoJSON の Polygon と MultiPolygon の面を、輪（外周と穴）の並びで返す。"""
    with open(path, encoding="utf-8") as f:
        data = json.load(f)
    for feature in data["features"]:
        geom = feature["geometry"]
        yield from [geom["coordinates"]] if geom["type"] == "Polygon" else geom["coordinates"]


def area_mask(path: str, width: int, height: int):
    """層の面を塗った物。面の中は輪の偶奇（穴を抜く）、面どうしは重ねて足す（同じ層の面が重なっても打ち消さない）。
    画素 (i, j) の中心は経度 -180+(i+0.5)*dx、緯度 90-(j+0.5)*dy。"""
    import numpy as np
    from PIL import Image, ImageDraw

    mask = np.zeros((height, width), dtype=bool)
    sx, sy = width / 360.0, height / 180.0
    for poly in polygons(path):
        # Pillow の多角形は整数の座標を画素の中心として塗るので、半画素ずらす。
        rings = [[((lon + 180.0) * sx - 0.5, (90.0 - lat) * sy - 0.5) for lon, lat in ring] for ring in poly]
        xs = [x for ring in rings for x, _ in ring]
        ys = [y for ring in rings for _, y in ring]
        x0, x1 = max(0, int(np.floor(min(xs)))), min(width - 1, int(np.ceil(max(xs))))
        y0, y1 = max(0, int(np.floor(min(ys)))), min(height - 1, int(np.ceil(max(ys))))
        if x1 < x0 or y1 < y0:
            continue
        inside = np.zeros((y1 - y0 + 1, x1 - x0 + 1), dtype=bool)
        for ring in rings:
            tile = Image.new("1", (x1 - x0 + 1, y1 - y0 + 1), 0)
            ImageDraw.Draw(tile).polygon([(x - x0, y - y0) for x, y in ring], fill=1)
            inside ^= np.asarray(tile, dtype=bool)
        mask[y0 : y1 + 1, x0 : x1 + 1] |= inside
    return mask


def main() -> int:
    try:
        import netCDF4
        import numpy as np
        from PIL import Image
        from scipy import ndimage
    except ImportError as error:
        print(f"Python のモジュールが無い（{error.name}。pip install numpy pillow netCDF4 scipy）", file=sys.stderr)
        return 1
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    if len(sys.argv) != 5:
        print(__doc__, file=sys.stderr)
        return 1
    etopo_path, land_path, lakes_path, out = sys.argv[1:5]
    for key, path in (("etopo", etopo_path), ("land", land_path), ("lakes", lakes_path)):
        got = sha256_file(path)
        if got != EXPECTED_SHA256[key]:
            print(f"{path} の SHA-256 が記録と違う（{got}）", file=sys.stderr)
            return 1

    with open(STYLE_PATH, encoding="utf-8") as f:
        style = json.load(f)
    bands = sorted(style["bands"], key=lambda b: b["code"])
    codes = [SEA_CODE] + [b["code"] for b in bands]
    if codes != list(range(len(codes))):
        print("style.json の段の code は 1 から連番にする", file=sys.stderr)
        return 1
    # 段の下端（第一分高面は下端なし）。高さ h の段は「下端 <= h」を満たす最も高い段。
    lower_edges = np.array([b["minMeters"] for b in bands[1:]], dtype=np.float32)

    ds = netCDF4.Dataset(etopo_path)
    lat = ds.variables["lat"][:].astype(np.float64)
    lon = ds.variables["lon"][:].astype(np.float64)
    z = ds.variables["z"]
    src_h, src_w = len(lat), len(lon)
    dx, dy = 360.0 / src_w, 180.0 / src_h
    # 画素の中心の格子（-180+dx/2 から）で、緯度は南から北へ並ぶことを確かめる。
    if not (abs(lon[0] - (-180 + dx / 2)) < 1e-6 and abs(lat[0] - (-90 + dy / 2)) < 1e-6 and lat[-1] > lat[0]):
        print(f"ETOPO の格子が想定と違う（lon[0]={lon[0]}、lat[0]={lat[0]}、lat[-1]={lat[-1]}）", file=sys.stderr)
        return 1
    out_rows = 256  # 出力をこの行数ずつの帯に分けて縮める
    if src_w * HEIGHT != src_h * WIDTH or (src_h * out_rows) % HEIGHT:
        print(f"ETOPO の格子（{src_w}x{src_h}）が、帯ごとに {WIDTH}x{HEIGHT} へ縮められる大きさでない", file=sys.stderr)
        return 1

    print("陸と湖の面を塗る…", flush=True)
    land = area_mask(land_path, src_w, src_h)
    land &= ~area_mask(lakes_path, src_w, src_h)

    print("縮めてなめらかにし、段に分ける…", flush=True)
    src_rows = src_h * out_rows // HEIGHT
    land_frac = np.zeros((HEIGHT, WIDTH), dtype=np.float32)  # 出力の画素のうち陸の割合
    land_height = np.zeros((HEIGHT, WIDTH), dtype=np.float32)  # 陸の標高 x 陸の割合（海は 0）

    def shrink(a):
        return np.asarray(Image.fromarray(a.astype(np.float32)).resize((WIDTH, out_rows), Image.BOX))

    for k in range(HEIGHT // out_rows):
        top = k * src_rows  # 北から数えた行
        # netCDF の行は南から北。北から top 行目の帯は、南から数えて lo 行目から始まる。
        lo = src_h - top - src_rows
        heights = np.asarray(z[lo : lo + src_rows, :], dtype=np.float32)[::-1]
        rows = slice(k * out_rows, (k + 1) * out_rows)
        strip_land = land[top : top + src_rows]
        land_frac[rows] = shrink(strip_land)
        land_height[rows] = shrink(np.where(strip_land, heights, 0.0))
    ds.close()
    land_out = land_frac >= 0.5
    # 陸の割合で重みを付けてならす（陸の標高だけの平均。海の深さも海の 0 m も、岸の陸を低く引っぱらない）。
    def blur(a):
        return ndimage.gaussian_filter(a, SMOOTH_SIGMA_PX, mode=("nearest", "wrap"))

    weight = blur(land_frac)
    smooth = np.where(weight > 0, blur(land_height) / np.maximum(weight, 1e-6), 0.0)
    band = (np.searchsorted(lower_edges, smooth, side="right") + 1).astype(np.uint8)
    result = np.where(land_out, band, np.uint8(SEA_CODE))
    counts = np.bincount(result.ravel(), minlength=len(codes))

    palette = [hex_rgb(style["sea"]["color"])] + [hex_rgb(b["color"]) for b in bands]
    img = Image.frombytes("P", (WIDTH, HEIGHT), result.tobytes())
    img.putpalette([c for rgb in palette for c in rgb])
    img.save(out, "PNG", optimize=True)
    share = "、".join(f"{name} {n / result.size:.1%}" for name, n in zip(["海"] + [b["name"] for b in bands], counts))
    print(f"{out}: {WIDTH}x{HEIGHT}（{share}）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
