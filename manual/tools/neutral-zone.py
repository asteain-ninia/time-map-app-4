"""見本 17（サウジアラビアとクウェートの中立地帯）の元データを作る。

使い方: python -I manual/tools/neutral-zone.py <ne_10m_admin_0_countries.geojson（v5.1.2）> <Commons の SVG> <出力のリポジトリの manual フォルダ>

元にする物（どちらも SHA-256 を照合し、違えば止まる。記録は manual/元データ.md）:
- Natural Earth v5.1.2 の 10m の国の単位のクウェート（今の形。1970 年に中立地帯の北半分を加えた後の形）。
- Wikimedia Commons の「Former Saudi-Kuwaiti Neutral Zone en.svg」（パブリックドメイン）の中立地帯の面
  （path4021-3）。地図に経度・緯度の情報が無いので、同じ地図のクウェートの外周（path47 のいちばん大きな輪）を
  Natural Earth のクウェートの外周へ重ねるアフィン変換（メルカトルの縦軸で、最寄りの点との差の二乗和を
  最小にする繰り返し）で写す。これが「出典の地図をなぞった」部分になる。

書く物:
- manual/data/kuwait-neutral-zone-1922.geojson: 地物 2 つ。
  - name「kuwait-1922」: 今のクウェートから中立地帯の北半分を除いた形（島はそのまま）。
  - name「neutral-zone」: 中立地帯。北半分は今のクウェートのうち、写した中立地帯の北の境（クウェートの町を
    中心とする半円）より南。南半分は、写した中立地帯のうち、Natural Earth のクウェートの南の境より南。
  2 つの地物の境（北の境）は同じ点の列を引く。
- manual/samples/17-neutral-zone/clicks.json: 1970 年の分割の線の点。2019 年の補足協定の附属書 1 の
  分割線の点（ITRF 2008 の値）を、東の海の中から西の面の外まで並べたもの。
"""

import hashlib
import json
import math
import re
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import numpy as np
from shapely.geometry import LineString, MultiPolygon, Point, Polygon, box, mapping
from shapely.geometry import shape as to_shape
from shapely.ops import nearest_points, split, unary_union

NE_SHA256 = "239eec57ac17f100a11e2536cffc56752c318b50ae765b0918ff7aab4ce8f255"
SVG_SHA256 = "13b5c7f60ba82631f2a99b2ef4ccf13550328be685da7559bcdce202c15e38c1"
# 写した中立地帯の外周のうち、クウェートの外周からこの度数より内側の点を「北の境」とみなす。
INNER_TOL = 0.01

# 2019 年 12 月 24 日の補足協定の附属書 1 の分割線（ITRF 2008、度・分・秒）。海岸の G から西へ D-1〜D-48、
# その次の名前の無い点（1969 年の協定の H と同じ点）まで。1969 年の協定（IBS 103 の写し）の値は Clarke 1880 の楕円体。
DIVIDING_LINE_ITRF = [
    ("G", (28, 32, 3.59843), (48, 25, 50.04914)),
    ("D-1", (28, 32, 3.09406), (48, 25, 3.97975)),
    ("D-2", (28, 32, 2.39096), (48, 24, 0.56612)),
    ("D-3", (28, 32, 1.97945), (48, 23, 23.81277)),
    ("D-4", (28, 32, 1.48164), (48, 22, 39.95158)),
    ("D-5", (28, 32, 0.76715), (48, 21, 37.71162)),
    ("D-6", (28, 32, 0.32666), (48, 20, 59.55686)),
    ("D-7", (28, 31, 59.66288), (48, 20, 2.45395)),
    ("D-8", (28, 31, 59.10093), (48, 19, 14.45308)),
    ("D-9", (28, 31, 58.60681), (48, 18, 32.60156)),
    ("D-10", (28, 31, 58.12200), (48, 17, 52.01136)),
    ("D-11", (28, 31, 57.72784), (48, 17, 19.39506)),
    ("D-12", (28, 31, 57.10199), (48, 16, 27.10937)),
    ("D-13", (28, 31, 56.54922), (48, 15, 41.60341)),
    ("D-14", (28, 31, 56.00886), (48, 14, 57.38512)),
    ("D-15", (28, 31, 55.41554), (48, 14, 9.75389)),
    ("D-16", (28, 31, 54.76826), (48, 13, 17.26428)),
    ("D-17", (28, 31, 53.99690), (48, 12, 16.08774)),
    ("D-18", (28, 31, 53.12181), (48, 11, 7.02689)),
    ("D-19", (28, 31, 52.45586), (48, 10, 14.73077)),
    ("D-20", (28, 31, 51.67305), (48, 9, 14.09975)),
    ("D-21", (28, 31, 50.82126), (48, 8, 8.57819)),
    ("D-22", (28, 31, 49.94956), (48, 7, 2.21069)),
    ("D-23", (28, 31, 49.08891), (48, 5, 58.01425)),
    ("D-24", (28, 31, 48.55868), (48, 5, 17.72805)),
    ("D-25", (28, 31, 47.82970), (48, 4, 23.57301)),
    ("D-26", (28, 31, 46.88087), (48, 3, 13.93208)),
    ("D-27", (28, 31, 45.87201), (48, 2, 0.53199)),
    ("D-28", (28, 31, 45.39883), (48, 1, 26.40041)),
    ("D-29", (28, 31, 44.47376), (48, 0, 20.05755)),
    ("D-30", (28, 31, 43.51053), (47, 59, 11.70523)),
    ("D-31", (28, 31, 42.56322), (47, 58, 5.21002)),
    ("D-32", (28, 31, 41.54172), (47, 56, 51.84817)),
    ("D-33", (28, 31, 40.49066), (47, 55, 41.73267)),
    ("D-34", (28, 31, 39.59270), (47, 54, 40.31500)),
    ("D-35", (28, 31, 38.83160), (47, 53, 48.85809)),
    ("D-36", (28, 31, 38.39974), (47, 53, 19.79360)),
    ("D-37", (28, 31, 37.60414), (47, 52, 26.48096)),
    ("D-38", (28, 31, 36.88357), (47, 51, 39.84654)),
    ("D-39", (28, 31, 36.19471), (47, 50, 52.94876)),
    ("D-40", (28, 31, 35.40095), (47, 50, 0.68421)),
    ("D-41", (28, 31, 34.63595), (47, 49, 10.83216)),
    ("D-42", (28, 31, 33.83548), (47, 48, 18.60608)),
    ("D-43", (28, 31, 32.88260), (47, 47, 17.11880)),
    ("D-44", (28, 31, 31.99475), (47, 46, 20.22771)),
    ("D-45", (28, 31, 31.39252), (47, 45, 42.09758)),
    ("D-46", (28, 31, 30.51382), (47, 44, 45.97415)),
    ("D-47", (28, 31, 29.42761), (47, 43, 50.32304)),
    ("D-48", (28, 31, 28.12034), (47, 42, 43.86482)),
    ("西の端（1969 年の H）", (28, 31, 27.57203), (47, 42, 16.04710)),
]
# 1969 年の協定と 2019 年の附属書の「29°00′N・47°28′05.683″E」（Clarke 1880）。旧中立地帯の北西の角。照合に使う。
POINT_2_ITRF = (29 + 0 / 60 + 0.93831 / 3600, 47 + 27 / 60 + 56.51032 / 3600)
# 線の両端を面の外へ延ばす長さ（度）。
EXTEND = 0.05


def dms(t):
    d, m, s = t
    return d + m / 60 + s / 3600


def check_sha(path, want):
    got = hashlib.sha256(Path(path).read_bytes()).hexdigest()
    if got != want:
        sys.exit(f"{path} の SHA-256 が記録と違う（記録 {want}、実物 {got}）")


TOKEN = re.compile(r"[MmLlHhVvCcSsZz]|-?\d*\.?\d+(?:[eE][-+]?\d+)?")


def svg_path(d, steps=6):
    """SVG の path の d（M・L・H・V・C・S・Z。相対・絶対）を点の列（サブパスごと）にする。曲線は steps 個に刻む。"""
    toks = TOKEN.findall(d)
    i, cmd, x, y, start, subs, cur, last = 0, None, 0.0, 0.0, (0.0, 0.0), [], [], None

    def num():
        nonlocal i
        i += 1
        return float(toks[i - 1])

    def bez(p0, p1, p2, p3):
        return [tuple((1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * e for a, b, c, e in zip(p0, p1, p2, p3)) for t in (k / steps for k in range(1, steps + 1))]

    while i < len(toks):
        if re.match(r"[A-Za-z]", toks[i]):
            cmd = toks[i]
            i += 1
            if cmd in "Zz":
                if cur:
                    subs.append(cur)
                cur, (x, y) = [], start
                continue
        rel, c = cmd.islower(), cmd.lower()
        if c == "m":
            nx, ny = num(), num()
            x, y = (nx + x, ny + y) if rel else (nx, ny)
            if cur:
                subs.append(cur)
            cur, start, cmd = [(x, y)], (x, y), ("l" if rel else "L")
        elif c == "l":
            nx, ny = num(), num()
            x, y = (nx + x, ny + y) if rel else (nx, ny)
            cur.append((x, y))
        elif c == "h":
            x = num() + (x if rel else 0)
            cur.append((x, y))
        elif c == "v":
            y = num() + (y if rel else 0)
            cur.append((x, y))
        elif c in "cs":
            n = 6 if c == "c" else 4
            v = [num() for _ in range(n)]
            if rel:
                v = [a + (x if k % 2 == 0 else y) for k, a in enumerate(v)]
            if c == "c":
                p1, p2, p3 = (v[0], v[1]), (v[2], v[3]), (v[4], v[5])
            else:
                p1 = (2 * x - last[0], 2 * y - last[1]) if last else (x, y)
                p2, p3 = (v[0], v[1]), (v[2], v[3])
            cur.extend(bez((x, y), p1, p2, p3))
            (x, y), last = p3, p2
        else:
            sys.exit(f"SVG の path の未対応の命令 {cmd}")
    if cur:
        subs.append(cur)
    return subs


def merc(lat):
    return math.degrees(math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


def inv_merc(y):
    return math.degrees(2 * math.atan(math.exp(math.radians(y))) - math.pi / 2)


def georeference(svg_kuwait, ne_ring):
    """SVG のクウェートの外周を Natural Earth の外周（メルカトルの縦軸）へ重ねるアフィン変換と、残差（度）。"""
    ring_xy = LineString([(lon, merc(lat)) for lon, lat in ne_ring.coords])
    S = np.array(svg_kuwait)
    sx0, sy0, sx1, sy1 = S[:, 0].min(), S[:, 1].min(), S[:, 0].max(), S[:, 1].max()
    bx0, by0, bx1, by1 = ring_xy.bounds
    a, e = (bx1 - bx0) / (sx1 - sx0), -(by1 - by0) / (sy1 - sy0)
    A = np.array([[a, 0, bx0 - a * sx0], [0, e, by1 - e * sy0]])
    H = np.c_[S, np.ones(len(S))]
    for _ in range(60):
        P = H @ A.T
        T = np.array([[q.x, q.y] for q in (nearest_points(ring_xy, Point(p))[0] for p in P)])
        A = np.linalg.lstsq(H, T, rcond=None)[0].T
    res = np.array([Point(p).distance(ring_xy) for p in H @ A.T])
    return A, res


def longest_inner_run(ring_pts, poly):
    inner = [poly.contains(Point(p)) and poly.exterior.distance(Point(p)) > INNER_TOL for p in ring_pts]
    n, best = len(ring_pts), (0, 0)
    for s in range(n):
        if inner[s] and not inner[s - 1]:
            k = 0
            while inner[(s + k) % n]:
                k += 1
            if k > best[1]:
                best = (s, k)
    s, k = best
    return [ring_pts[(s + i) % n] for i in range(k)]


def extend_out(poly, pts):
    """点の列の両端を、端の辺の向きに面の外まで延ばす。"""
    def out(a, b):
        dx, dy = a[0] - b[0], a[1] - b[1]
        d = math.hypot(dx, dy)
        for ext in (EXTEND, 0.1, 0.2, 0.4):
            p = (a[0] + dx / d * ext, a[1] + dy / d * ext)
            if not poly.buffer(1e-9).contains(Point(p)):
                return p
        sys.exit(f"線の端 {a} を面の外へ延ばせない")
    return [out(pts[0], pts[1]), *pts, out(pts[-1], pts[-2])]


def r7(p):
    return (round(p[0], 7), round(p[1], 7))


def main():
    ne_path, svg_file, manual_dir = sys.argv[1], sys.argv[2], Path(sys.argv[3])
    check_sha(ne_path, NE_SHA256)
    check_sha(svg_file, SVG_SHA256)

    ne = json.loads(Path(ne_path).read_text(encoding="utf-8"))
    kw = to_shape([f for f in ne["features"] if f["properties"]["ADM0_A3"] == "KWT"][0]["geometry"])
    parts = sorted(kw.geoms, key=lambda g: -g.area)
    main_poly, islands = parts[0], parts[1:]

    svg = {el.get("id"): el.get("d") for el in ET.parse(svg_file).getroot().iter() if el.get("d")}
    A, res = georeference(max(svg_path(svg["path47"]), key=len), main_poly.exterior)

    def tf(p):
        x, y = A @ np.array([p[0], p[1], 1.0])
        return (float(x), inv_merc(float(y)))

    traced = Polygon([tf(p) for p in svg_path(svg["path4021-3"])[0]])
    if not traced.is_valid:
        sys.exit("写した中立地帯の輪が自分と交わる")

    # 北の境: 写した中立地帯の外周のうち、今のクウェートの内側を通る連なり。両端を外へ延ばして、今のクウェートを切る。
    arc = [r7(p) for p in longest_inner_run(list(traced.exterior.coords)[:-1], main_poly)]
    cut = extend_out(main_poly, arc)
    pieces = list(split(main_poly, LineString(cut)).geoms)
    if len(pieces) != 2:
        sys.exit(f"北の境で今のクウェートが 2 つに分かれない（{len(pieces)} 片）")
    kuwait_main, nz_north = sorted(pieces, key=lambda g: -g.centroid.y)

    # 南半分: 写した中立地帯のうち、今のクウェートの南の境より南。南の境の点の列は、今のクウェートの外周の
    # 北の境より南の部分（海岸から西の角まで）。
    ring = list(main_poly.exterior.coords)[:-1]
    south_edge = [p for p in ring if p[1] < nz_north.bounds[3] and not kuwait_main.buffer(1e-9).contains(Point(p))]
    south_of = Polygon([(41.0, 20.0), (55.0, 20.0), (55.0, 28.5404), *sorted([p for p in south_edge if p[1] < 28.541], key=lambda p: -p[0]), (41.0, 28.5335)])
    nz_south = traced.intersection(south_of)
    if isinstance(nz_south, MultiPolygon):
        nz_south = max(nz_south.geoms, key=lambda g: g.area)
    nz = unary_union([nz_north, nz_south])
    if not isinstance(nz, Polygon) or len(nz.interiors) != 0:
        sys.exit(f"中立地帯が穴の無い 1 つの面にならない（{nz.geom_type}）")

    kuwait = MultiPolygon([kuwait_main, *islands])
    if not kuwait.is_valid or not nz.is_valid:
        sys.exit("組んだクウェートか中立地帯の形が正しくない")
    overlap = kuwait.intersection(nz).area
    if overlap > 1e-9:
        sys.exit(f"クウェートと中立地帯が重なる（{overlap}）")

    km2 = lambda g: g.area * 111.32 * 110.574 * math.cos(math.radians(28.6))
    line = [(dms(lon), dms(lat)) for _, lat, lon in DIVIDING_LINE_ITRF]
    knife = extend_out(nz, line)
    halves = list(split(nz, LineString(knife)).geoms)
    if len(halves) != 2:
        sys.exit(f"分割の線で中立地帯が 2 つに分かれない（{len(halves)} 片）")
    north_half, south_half = sorted(halves, key=lambda g: -g.centroid.y)

    out_data = manual_dir / "data" / "kuwait-neutral-zone-1922.geojson"
    fc = {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"name": "kuwait-1922"}, "geometry": mapping(kuwait)},
            {"type": "Feature", "properties": {"name": "neutral-zone"}, "geometry": mapping(nz)},
        ],
    }

    def rounded(g):
        if isinstance(g, (list, tuple)) and g and isinstance(g[0], (int, float)):
            return [round(g[0], 7), round(g[1], 7)]
        if isinstance(g, (list, tuple)):
            return [rounded(x) for x in g]
        if isinstance(g, dict):
            return {k: rounded(v) if k == "coordinates" else v for k, v in g.items()}
        return g

    for f in fc["features"]:
        f["geometry"] = rounded(f["geometry"])
    out_data.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")

    p2 = Point(POINT_2_ITRF[1], POINT_2_ITRF[0])
    g_pt, h_pt = Point(line[0]), Point(line[-1])
    clicks = {
        "note": "経度・緯度（度）。分割の線は points を順に押す。最初の点は東の海の中、最後の点は面の西の外。中の点は 2019 年の補足協定の附属書 1 の分割線の点（ITRF 2008）を十進の度に直したもの",
        "source": "Supplementary Agreement ... on the Partition of the Neutral Zone（2019-12-24）の附属書 1。国連の海洋法の部の写し https://www.un.org/Depts/los/LEGISLATIONANDTREATIES/PDFFILES/TREATIES/KuwaitSaudiArabiaTreaty_English.pdf",
        "names": ["（海の中）", *[n for n, _, _ in DIVIDING_LINE_ITRF], "（面の外）"],
        "points": [[round(x, 6), round(y, 6)] for x, y in knife],
        "northHalfAt": [round(c, 4) for c in north_half.representative_point().coords[0]],
        "southHalfAt": [round(c, 4) for c in south_half.representative_point().coords[0]],
        "areaKm2Approx": {"neutralZone": round(km2(nz)), "northHalf": round(km2(north_half)), "southHalf": round(km2(south_half))},
    }
    out_clicks = manual_dir / "samples" / "17-neutral-zone" / "clicks.json"
    out_clicks.parent.mkdir(parents=True, exist_ok=True)
    out_clicks.write_text(json.dumps(clicks, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")

    print("重ね合わせの残差（度）: 平均", round(float(res.mean()), 4), "中央", round(float(np.median(res)), 4), "最大", round(float(res.max()), 4))
    print("アフィン変換", A.tolist())
    print("写した中立地帯の面積（km2 の目安）", round(km2(traced)), "／組んだ中立地帯", round(km2(nz)), "／北半分", round(km2(north_half)), "／南半分", round(km2(south_half)))
    print("北の境の点", len(arc), "／中立地帯の外周の点", len(nz.exterior.coords) - 1)
    print("点 2（北西の角）から中立地帯の外周まで（度）", round(nz.exterior.distance(p2), 4), "／写した形の外周まで", round(traced.exterior.distance(p2), 4))
    print("G から写した形の外周まで（度）", round(traced.exterior.distance(g_pt), 4), "／西の端（H）まで", round(traced.exterior.distance(h_pt), 4))
    print("data sha256", hashlib.sha256(out_data.read_bytes()).hexdigest(), out_data.stat().st_size)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
