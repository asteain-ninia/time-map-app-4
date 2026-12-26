"""見本 24（ビル・タウィールとハラーイブ・トライアングル）の元データを、Natural Earth の 2 つの層から組む。

使い方: python -I manual/tools/egypt-sudan.py <ne_10m_admin_0_countries.geojson> <ne_10m_admin_0_disputed_areas.geojson> <リポジトリの manual フォルダ>

元にする物（SHA-256 を照合し、違えば止まる。記録は manual/元データ.md）: Natural Earth v5.1.2 の国の層と係争地の層。

国の層をそのまま使えない理由:
- エジプトの面がハラーイブを含む。見本では、ハラーイブを別の面にする。
- エジプトの面とハラーイブの北西の縁、スーダンの面とビル・タウィールの縁は、頂点が 1 つずつ足りず、細い隙間がある。

組み方: 国と土地の和を取り、和の中に残った細い隙間を埋めてから、土地を引く。こうすると、国の縁は土地の縁と
同じ頂点を引く。土地の形（係争地の層）は変えない。
- 「egypt」: エジプトからハラーイブを除いた物。
- 「sudan」: 今のスーダンと南スーダンを合わせ、ビル・タウィールを除いた物（1899〜2011 年は 1 つの国だった）。
- 「halaib」「bir-tawil」: 係争地の層のまま（ハラーイブは沖の 4 つの島を含む）。
"""

import hashlib
import json
import sys
from pathlib import Path

from shapely.geometry import MultiPolygon, Polygon, shape
from shapely.ops import unary_union

COUNTRIES_SHA256 = "239eec57ac17f100a11e2536cffc56752c318b50ae765b0918ff7aab4ce8f255"
DISPUTED_SHA256 = "9cafef8b7dfb6b164dc58f218f981f4ace9f716f6c03795d4c62d1ac9f3d50f5"
# 埋めてよい隙間の大きさ（平方度。0.01 はおよそ 110 km²）。これより大きい穴は、隙間ではないので止まる。
MAX_GAP_DEG2 = 0.01


def load(path, sha256, key):
    data = Path(path).read_bytes()
    got = hashlib.sha256(data).hexdigest()
    if got != sha256:
        sys.exit(f"{path} の SHA-256 が記録と違う（記録 {sha256}、実物 {got}）")
    return {f["properties"][key]: shape(f["geometry"]) for f in json.loads(data.decode("utf-8"))["features"]}


def polygons(g):
    return list(g.geoms) if hasattr(g, "geoms") else [g]


def fill_gaps(g, label):
    out = []
    for p in polygons(g):
        for ring in p.interiors:
            area = Polygon(ring).area
            if area > MAX_GAP_DEG2:
                sys.exit(f"{label}: 隙間にしては大きい穴がある（{area} 平方度）")
            print(f"{label}: 隙間を埋めた（{area:.6f} 平方度）")
        out.append(Polygon(p.exterior))
    return MultiPolygon(out)


def without(countries, land, label):
    """国の面の集まりから土地を除く。国と土地の間の細い隙間は国に入れる。"""
    return fill_gaps(unary_union([*countries, land]), label).difference(land)


def vertices(g):
    return {tuple(c) for p in polygons(g) for r in [p.exterior, *p.interiors] for c in r.coords}


def main():
    countries = load(sys.argv[1], COUNTRIES_SHA256, "ADM0_A3")
    disputed = load(sys.argv[2], DISPUTED_SHA256, "BRK_A3")
    halaib, bir_tawil = disputed["B93"], disputed["B94"]
    faces = {
        "egypt": without([countries["EGY"]], halaib, "egypt"),
        "sudan": without([countries["SDN"], countries["SDS"]], bir_tawil, "sudan"),
        "halaib": halaib,
        "bir-tawil": bir_tawil,
    }

    names = list(faces)
    for i, a in enumerate(names):
        if not faces[a].is_valid:
            sys.exit(f"{a} の形が正しくない")
        for b in names[i + 1 :]:
            if faces[a].intersection(faces[b]).area > 0:
                sys.exit(f"{a} と {b} が重なる")
    for p in polygons(unary_union(list(faces.values()))):
        if len(p.interiors) != 0:
            sys.exit(f"4 つの面の間に隙間が残る（{[list(r.coords)[0] for r in p.interiors]}）")
    # 国と国、国と土地の境の頂点は、両側の面が引く。
    for a, b in [("egypt", "sudan"), ("egypt", "halaib"), ("egypt", "bir-tawil"), ("sudan", "halaib"), ("sudan", "bir-tawil")]:
        shared = faces[a].boundary.intersection(faces[b].boundary)
        va, vb = vertices(faces[a]), vertices(faces[b])
        on_border = {c for g in polygons(shared) for c in g.coords}
        if on_border - (va & vb):
            sys.exit(f"{a} と {b} の境に、片側だけの頂点がある: {sorted(on_border - (va & vb))[:5]}")
        print(f"{a} と {b} の共有頂点: {len(va & vb)}")

    features = []
    for name, g in faces.items():
        rings = [[[list(c) for c in r.coords] for r in [p.exterior, *p.interiors]] for p in polygons(g)]
        features.append({"type": "Feature", "properties": {"name": name}, "geometry": {"type": "MultiPolygon", "coordinates": rings}})
    out = Path(sys.argv[3]) / "data" / "egypt-sudan-1899.geojson"
    text = json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":")) + "\n"
    out.write_bytes(text.encode("utf-8"))
    print(f"{out}: {len(text)} バイト、SHA-256 {hashlib.sha256(text.encode('utf-8')).hexdigest()}")


main()
