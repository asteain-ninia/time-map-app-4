"""見本 15（西ベルリンとドイツの再統一）の元データを、ベルリン州の地理情報（ベルリンの壁の 1989 年の位置）から作る。

使い方: python -I manual/tools/berlin-wall.py <a_grenzmauer.geojson> <c_politischegrenze.geojson> <出力のリポジトリの manual フォルダ>

元にする物（SHA-256 を照合し、違えば止まる。記録は manual/元データ.md）: ベルリン州の WFS「berlinermauer」の層
「a_grenzmauer」（境の壁＝西ベルリンに向いた壁）と「c_politischegrenze」（壁と離れた所の政治上の境）。
どちらも EPSG:4326 の GeoJSON で取り寄せた物。

1. 2 つの層の線を合わせ、50 m 太らせて輪にする（線の切れ目を閉じる）。太らせた形の内側の穴のうち、いちばん
   大きな物が西ベルリンの本体（飛び地は入らない）。これを 50 m 太らせ戻して、西ベルリンの外周とする。
2. manual/data/berlin-wall-1989.geojson（追跡）: 外周を 10 m の許容で間引いた線（1 か所で開いた線。
   アプリの線情報は同じ点を 2 回通れない）。
3. manual/samples/15-berlin/clicks.json: 外周を 150 m の許容で間引いた点。録画の穴あけで順に押す。
"""

import hashlib
import json
import math
import sys
from pathlib import Path

from shapely.geometry import Polygon, shape
from shapely.ops import transform, unary_union

SHA256 = {
    "a_grenzmauer": "5327278951d39e88dc604431eaf37f4dd15c509ca4ec0f5f2b6ee19cfa500015",
    "c_politischegrenze": "c8ffb775d5b20c4554e2c04ea42678177d8d970f6f94a1cac2c059265e530565",
}
CLOSE_GAP_M = 50.0
WALL_TOL_M = 10.0
CLICK_TOL_M = 150.0
LAT0 = 52.5
MX = 111320.0 * math.cos(math.radians(LAT0))
MY = 110570.0


def to_m(x, y, z=None):
    return (x * MX, y * MY)


def to_deg(x, y, z=None):
    return (x / MX, y / MY)


def load(path, key):
    data = Path(path).read_bytes()
    got = hashlib.sha256(data).hexdigest()
    if got != SHA256[key]:
        sys.exit(f"{path} の SHA-256 が記録と違う（記録 {SHA256[key]}、実物 {got}）")
    out = []
    for f in json.loads(data.decode("utf-8"))["features"]:
        g = shape(f["geometry"])
        out.extend(g.geoms if g.geom_type.startswith("Multi") else [g])
    return out


def west_berlin(lines):
    grown = unary_union([transform(to_m, g) for g in lines]).buffer(CLOSE_GAP_M)
    geoms = grown.geoms if hasattr(grown, "geoms") else [grown]
    holes = sorted((Polygon(r) for g in geoms for r in g.interiors), key=lambda p: -p.area)
    if not holes:
        sys.exit("壁の線で囲まれた所が無い")
    poly = holes[0].buffer(CLOSE_GAP_M, join_style="mitre")
    if poly.geom_type != "Polygon":
        sys.exit("西ベルリンの外周が 1 つの輪にならない")
    return Polygon(poly.exterior)


def ring_points(poly_m, tol):
    simple = poly_m.simplify(tol, preserve_topology=True)
    pts = [to_deg(*p) for p in list(simple.exterior.coords)[:-1]]
    # 北のいちばん端の点から、時計の逆回りに並べる（押す順を決めておく）。
    if Polygon(pts).exterior.is_ccw is False:
        pts.reverse()
    start = max(range(len(pts)), key=lambda i: pts[i][1])
    pts = pts[start:] + pts[:start]
    return [[round(x, 6), round(y, 6)] for x, y in pts]


def main():
    a_path, c_path, manual_dir = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    lines = load(a_path, "a_grenzmauer") + load(c_path, "c_politischegrenze")
    wb = west_berlin(lines)
    area_km2 = wb.area / 1e6

    wall = ring_points(wb, WALL_TOL_M)
    clicks = ring_points(wb, CLICK_TOL_M)

    out_data = manual_dir / "data" / "berlin-wall-1989.geojson"
    fc = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": {"name": "berlin-wall"}, "geometry": {"type": "LineString", "coordinates": wall}}]}
    out_data.write_text(json.dumps(fc, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")

    out_clicks = manual_dir / "samples" / "15-berlin" / "clicks.json"
    out_clicks.parent.mkdir(parents=True, exist_ok=True)
    clicks_poly_km2 = transform(to_m, Polygon(clicks)).area / 1e6
    out_clicks.write_text(json.dumps({
        "note": "経度・緯度（度）。西ベルリンの外周を、北の端の点から時計の逆回りに並べた。穴あけで points を順に押す。外周は、ベルリン州の WFS「berlinermauer」の境の壁と政治上の境の線から作り、150 m の許容で間引いた（作り方は manual/tools/berlin-wall.py）",
        "source": "Geoportal Berlin / Verlauf der Berliner Mauer 1989（Datenlizenz Deutschland – Zero – Version 2.0）",
        "count": len(clicks),
        "areaKm2": round(clicks_poly_km2, 1),
        "points": clicks,
    }, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")

    print("西ベルリンの外周の面積 km2", round(area_km2, 1), "／周の長さ km", round(wb.exterior.length / 1000, 1))
    print("壁の線の点", len(wall), "／穴あけの点", len(clicks), "（面積 km2", round(clicks_poly_km2, 1), "）")
    print("data sha256", hashlib.sha256(out_data.read_bytes()).hexdigest(), out_data.stat().st_size)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
