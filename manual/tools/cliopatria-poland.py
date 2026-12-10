"""見本 14（ポーランドの分割）の元データを Cliopatria から作る。

使い方: python -I manual/tools/cliopatria-poland.py <cliopatria-v0.2.2 の geojson の zip> <出力のリポジトリの manual フォルダ>

1. zip の SHA-256 を照合し、違えば止まる（版の固定。記録は manual/元データ.md）。
2. 「Polish-Lithuanian Commonwealth」の 1769〜1771 年の行を、始まりのファイルの面の元として
   manual/data/cliopatria-v0.2.2-plc-1771.geojson に書く（属性は出典の行のまま。座標も変えない）。
3. 録画で押す分断線の点を、後の年の行の境から作り、manual/samples/14-poland-partitions/clicks.json に書く。
   - 1772 年: 1771 年の面から、1772 年の行に無い所（3 つの塊）を切り離す線。塊ごとに 1 本。
   - 1793 年: 残りの面から、1792〜1793 年の行に無い所（2 つの塊）を切り離す線。
     Cliopatria は第 2 次分割を 1792 年の行に入れているが、条約は 1793 年（見本の定義の references）。
   - 1795 年: 残りの面を、1796 年のプロイセン・ハプスブルク君主国の行と重なる所で切る線（2 本。残りがロシアへ）。
   線は、切り離す塊の外周のうち面の内側を通る部分（後の年の行の境の頂点）を順に並べ、両端を面の外へ延ばしたもの。
   切った後の形は shapely の split で写し、次の年の線はその形に対して作る（アプリで切った後の形に近づける）。

取り寄せた物は信頼しないデータとして扱う: zip を読むだけで、中の物を実行しない。
"""

import hashlib
import json
import math
import sys
import zipfile
from pathlib import Path

from shapely.geometry import LineString, Point, mapping, shape
from shapely.ops import split, unary_union

ZIP_SHA256 = "20d8e38baf8ea958d149883bc9b8e10f72c703bfdc79cb655b4fe16534c2f003"
PLC = "Polish-Lithuanian Commonwealth"
# 面の外周からこの度数より離れた頂点を「面の内側を通る線」とみなす（Cliopatria は約 0.07 度に平滑化してある）。
INNER_TOL = 0.02
# 線の両端を面の外へ延ばす長さ（度）。
EXTEND = 0.15


def load(zip_path: Path):
    data = zip_path.read_bytes()
    got = hashlib.sha256(data).hexdigest()
    if got != ZIP_SHA256:
        sys.exit(f"{zip_path} の SHA-256 が記録と違う（記録 {ZIP_SHA256}、実物 {got}）")
    with zipfile.ZipFile(zip_path) as z:
        return json.loads(z.read("cliopatria.geojson").decode("utf-8"))


def row(features, name, year):
    hits = [f for f in features if f["properties"]["Name"] == name and f["properties"]["FromYear"] <= year <= f["properties"]["ToYear"]]
    if len(hits) != 1:
        sys.exit(f"{name} の {year} 年の行が 1 つでない（{len(hits)}）")
    return hits[0]


def main_polygon(geom):
    return max(geom.geoms, key=lambda g: g.area) if hasattr(geom, "geoms") else geom


def cut_line(face, target):
    """target（face の一部）を切り離す線。target の外周のうち face の内側を通る最長の連なりを、両端で face の外へ延ばす。"""
    ring = list(target.exterior.coords)[:-1]
    inner = [face.contains(Point(p)) and face.boundary.distance(Point(p)) > INNER_TOL for p in ring]
    n = len(ring)
    if all(inner) or not any(inner):
        sys.exit("切り離す塊の外周が面の外周に触れていない、または全部が外周の上")
    best = (0, 0)
    for s in range(n):
        if inner[s] and not inner[s - 1]:
            k = 0
            while inner[(s + k) % n]:
                k += 1
            if k > best[1]:
                best = (s, k)
    s, k = best
    run = [ring[(s + i) % n] for i in range(k)]
    before, after = ring[(s - 1) % n], ring[(s + k) % n]

    def outward(inner_pt, neighbor_pt, edge_pt):
        """連なりの端から面の外へ出る経路の候補（点の列）。外周の隣の頂点を通って延ばす・近い外周の点の先へ・連なりの向きの先へ。"""
        q = face.exterior.interpolate(face.exterior.project(Point(inner_pt)))
        ways = [
            ([edge_pt], edge_pt, (edge_pt[0] - inner_pt[0], edge_pt[1] - inner_pt[1])),
            ([], (q.x, q.y), (q.x - inner_pt[0], q.y - inner_pt[1])),
            ([], inner_pt, (inner_pt[0] - neighbor_pt[0], inner_pt[1] - neighbor_pt[1])),
        ]
        out = []
        for via, base, (dx, dy) in ways:
            d = math.hypot(dx, dy)
            if d == 0:
                continue
            for ext in (EXTEND, 0.3, 0.6, 1.0):
                p = (base[0] + dx / d * ext, base[1] + dy / d * ext)
                if not face.buffer(1e-9).contains(Point(p)):
                    out.append([*via, p])
        return out

    first_next = run[1] if len(run) > 1 else after
    last_prev = run[-2] if len(run) > 1 else before
    for a in outward(run[0], first_next, before):
        for b in outward(run[-1], last_prev, after):
            # 書き出す値（小数 6 桁）で確かめる。
            line = [(round(x, 6), round(y, 6)) for x, y in [*reversed(a), *run, *b]]
            pieces = list(split(face, LineString(line)).geoms)
            if len(pieces) == 2 and min(g.area for g in pieces) > 1e-3:
                return line
    sys.exit(f"面をちょうど 2 つに切る線を作れない（連なりの始まり {run[0]}）")


def apply_cut(face, line, target):
    pieces = list(split(face, LineString(line)).geoms)
    cut = max(pieces, key=lambda g: g.intersection(target).area)
    rest = [g for g in pieces if g is not cut][0]
    return cut, rest


def r6(p):
    return [round(p[0], 6), round(p[1], 6)]


def main():
    zip_path, manual_dir = Path(sys.argv[1]), Path(sys.argv[2])
    features = load(zip_path)["features"]
    f1771 = row(features, PLC, 1771)
    p1771 = shape(f1771["geometry"])
    p1772 = shape(row(features, PLC, 1772)["geometry"])
    p1792 = shape(row(features, PLC, 1792)["geometry"])
    prussia1796 = shape(row(features, "Kingdom of Prussia", 1796)["geometry"])
    habsburg1796 = shape(row(features, "Habsburg Monarchy", 1796)["geometry"])

    out_data = manual_dir / "data" / "cliopatria-v0.2.2-plc-1771.geojson"
    out_data.parent.mkdir(parents=True, exist_ok=True)
    fc = {"type": "FeatureCollection", "features": [{"type": "Feature", "properties": f1771["properties"], "geometry": f1771["geometry"]}]}
    out_data.write_text(json.dumps(fc, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8", newline="\n")

    face = main_polygon(p1771)
    total = face.area
    cuts = []

    def do(year, key, label, target):
        nonlocal face
        line = cut_line(face, target)
        cut, rest = apply_cut(face, line, target)
        cuts.append({
            "year": year,
            "key": key,
            "label": label,
            "count": len(line),
            "areaShareOf1771": round(cut.area / total, 4),
            "matchWithCliopatria": round(cut.intersection(target).area / cut.union(target).area, 4),
            "cutIsLarger": cut.area > rest.area,
            "cutPieceAt": r6(cut.representative_point().coords[0]),
            "restAt": r6(rest.representative_point().coords[0]),
            "points": [r6(p) for p in line],
        })
        face = rest

    def blobs(geom):
        parts = list(geom.geoms) if hasattr(geom, "geoms") else [geom]
        return sorted([g for g in parts if g.area > 0.5], key=lambda g: g.centroid.x)

    # 1772: 西から順に プロイセン・オーストリア・ロシア（塊の重心の経度の順）。
    b1772 = blobs(face.difference(p1772))
    if len(b1772) != 3:
        sys.exit(f"1772 年の塊が 3 つでない（{len(b1772)}）")
    for key, label, t in zip(("1772-prussia", "1772-austria", "1772-russia"), ("第 1 次分割でプロイセンへ", "第 1 次分割でオーストリアへ", "第 1 次分割でロシアへ"), b1772):
        do(1772, key, label, t)
    # 1793: 西から プロイセン・ロシア。
    b1793 = blobs(face.difference(p1792))
    if len(b1793) != 2:
        sys.exit(f"1793 年の塊が 2 つでない（{len(b1793)}）")
    for key, label, t in zip(("1793-prussia", "1793-russia"), ("第 2 次分割でプロイセンへ", "第 2 次分割でロシアへ"), b1793):
        do(1793, key, label, t)
    # 1795: プロイセン、続いてオーストリアを切り、残りがロシアへ。
    do(1795, "1795-prussia", "第 3 次分割でプロイセンへ", main_polygon(face.intersection(prussia1796)))
    do(1795, "1795-austria", "第 3 次分割でオーストリアへ", main_polygon(face.intersection(habsburg1796)))
    russia_rest = face

    out = {
        "note": "経度・緯度（度、小数 6 桁に丸めた）。各線は面の外の点で始まり、面の外の点で終わる。cutPieceAt は切り離す片の中の点、restAt は残る片の中の点。cutIsLarger が true の線は、切り離す片の方が大きい（分割の道具の継承先の既定は大きい片なので、選び直す）。areaShareOf1771 は 1771 年の面（本体の多角形）に対する切り離した片の面積の比（経度・緯度の平面での比）。matchWithCliopatria は、この線で切り離した片と、Cliopatria の後の年の行から求めた塊の重なりの比（共通部分の面積 ÷ 和の面積）",
        "source": "Cliopatria v0.2.2（CC BY 4.0）の Polish-Lithuanian Commonwealth（1771・1772・1792 年の行）、Kingdom of Prussia と Habsburg Monarchy（1796 年の行）。作り方は manual/tools/cliopatria-poland.py",
        "cuts": cuts,
        "russia1795": {"areaShareOf1771": round(russia_rest.area / total, 4)},
    }
    out_clicks = manual_dir / "samples" / "14-poland-partitions" / "clicks.json"
    out_clicks.parent.mkdir(parents=True, exist_ok=True)
    out_clicks.write_text(json.dumps(out, ensure_ascii=False, indent=1) + "\n", encoding="utf-8", newline="\n")
    for c in cuts:
        print(c["key"], "点", c["count"], "面積比", c["areaShareOf1771"], "一致", c["matchWithCliopatria"], "切る片が大きい" if c["cutIsLarger"] else "")
    print("1795 russia", out["russia1795"])
    print("data sha256", hashlib.sha256(out_data.read_bytes()).hexdigest(), out_data.stat().st_size)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
