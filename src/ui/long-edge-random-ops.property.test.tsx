// でたらめな操作の列（頂点のドラッグ・複数の頂点のドラッグ・別の地物の頂点への吸着・面の移動・辺からの頂点の追加・
// 頂点の削除）を、
// 幅の広い地物に当てる。確定した形には、経度の差が 180 度以上の辺が 1 つもできない（B625・B626。技術方針 §6.8）。
//
// 判定は確定の関門とは別の測り方にする。関門は操作の前の形と比べるが、ここは世界の置き場を決めておく:
// 全部の頂点を、経度 `center` を中心とする幅 350 度の窓の中から出さない（操作の行き先を窓の中に限る）。すると、
// どの頂点も窓の中の経度が 1 つに決まるので、確定した座標を窓の経度へ置き直して、隣り合う頂点の差を測ればよい。
// 180 度以上の辺は保存の座標では反対回りの短い辺に見えるが、窓の経度で測れば 180 度以上のままである。

import { describe, expect, it } from 'vitest';
import { createEditRig, describeShapes, lineOf, shapesAt, type At, type EditRig } from './fixtures-edit-rig';
import { Y, aggOf, hist, leafOf, verts } from './fixtures-vanish-shape';
import { TOOL_ID } from './shell/tools';
import type { FeatureHistory } from '../domain/persistence/serialize';

/** 種から決まる乱数（0 以上 1 未満）。 */
function randomOf(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const fold = (lon: number): number => ((((lon + 180) % 360) + 360) % 360) - 180;
const HALF_WINDOW = 175;
const YEARS = [-500, 0, 1000, 1500] as const;

/**
 * 横 3 × 縦 2 の面情報（1 つの幅は 100 度。隣どうしは頂点を共有する）と、頂点を 1 つ共有する線情報 2 本。
 * `later` なら、東の端の列は 1000 年から 20 度東にある（より新しい年の歴史の錨だけ形が違う）。`aggregate` なら
 * 西の 2 列を集約地物 P の下位領域にする。
 */
function wideWorld(center: number, random: () => number, later: boolean, aggregate: boolean): FeatureHistory[] {
  const jitter = (): number => Math.round((random() - 0.5) * 80) / 10;
  type P = readonly [string, number, number];
  const grid = new Map<string, P>();
  const east = new Map<string, P>();
  for (let i = 0; i <= 3; i += 1) {
    for (let j = 0; j <= 2; j += 1) {
      const id = `g${String(i)}${String(j)}`;
      const lon = center - 150 + i * 100 + (i === 0 || i === 3 ? 0 : jitter());
      const lat = -20 + j * 20 + jitter() / 4;
      grid.set(id, [id, fold(lon), lat]);
      east.set(id, [id, fold(i === 3 ? lon + 20 : lon), lat]);
    }
  }
  const histories: FeatureHistory[] = [];
  const children: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    for (let j = 0; j < 2; j += 1) {
      const name = `F${String(i)}${String(j)}`;
      const ids = [`g${String(i)}${String(j)}`, `g${String(i + 1)}${String(j)}`, `g${String(i + 1)}${String(j + 1)}`, `g${String(i)}${String(j + 1)}`];
      const inAggregate = aggregate && i < 2;
      if (inAggregate) children.push(name);
      const leaf = leafOf(name, ids, inAggregate ? { parent: 'P' } : {});
      histories.push(
        hist(name, [
          { year: -500, features: [leaf], vertices: verts(ids.map((id) => grid.get(id)!)) },
          ...(later && i === 2 ? [{ year: 1000, features: [leaf], vertices: verts(ids.map((id) => east.get(id)!)) }] : []),
        ]),
      );
    }
  }
  if (aggregate) histories.push(hist('P', [{ year: -500, features: [aggOf('P', children)], vertices: [] }]));
  const l: P[] = [['l0', fold(center - 140), 35], ['l1', fold(center - 20), 30], ['l2', fold(center + 130), 33]];
  const m: P[] = [l[1]!, ['m1', fold(center - 10), 45], ['m2', fold(center + 150), 48]];
  histories.push(hist('L', [{ year: -500, features: [lineOf('L', l.map((p) => p[0]))], vertices: verts(l) }]));
  histories.push(hist('M', [{ year: -500, features: [lineOf('M', m.map((p) => p[0]))], vertices: verts(m) }]));
  return histories;
}

/** 確定した形の、窓の経度で測って 180 度以上の辺（「年 地物 番号-番号 差」）。 */
function longEdges(rig: EditRig, center: number): string[] {
  const inWindow = (lon: number): number => center + fold(lon - center);
  const out: string[] = [];
  for (const year of YEARS) {
    for (const [id, rings] of shapesAt(rig.root, Y(year))) {
      const closed = !/^[LM]$/.test(id);
      for (const ring of rings) {
        const edges = closed ? ring.length : ring.length - 1;
        for (let i = 0; i < edges; i += 1) {
          const a = ring[i]!;
          const b = ring[(i + 1) % ring.length]!;
          const span = Math.abs(inWindow(b.lon) - inWindow(a.lon));
          if (span >= 180 - 1e-9) out.push(`${String(year)}年 ${id} ${a.id}-${b.id} ${span.toFixed(4)}度`);
        }
      }
    }
  }
  return out;
}

interface Step {
  readonly text: string;
  readonly outcome: string;
}

/** 操作を 1 つ選んで当てる。行き先は窓の中に限る。当てるものが無ければ null。 */
function step(rig: EditRig, random: () => number, center: number): Step | null {
  const inWindow = (lon: number): number => center + fold(lon - center);
  const year = YEARS[Math.floor(random() * YEARS.length)]!;
  const shapes = [...shapesAt(rig.root, Y(year))].filter(([, rings]) => rings.length > 0 && rings[0]!.length >= 2);
  if (shapes.length === 0) return null;
  const [id, rings] = shapes[Math.floor(random() * shapes.length)]!;
  const ring = rings[Math.floor(random() * rings.length)]!;
  const k = Math.floor(random() * ring.length);
  const v = ring[k]!;
  const next = ring[(k + 1) % ring.length]!;
  const at: At = [inWindow(v.lon), v.lat];
  /** 窓から出ない移動量。`lons` は一緒に動く頂点の窓の経度。 */
  const shift = (reach: number, lons: readonly number[]): readonly [number, number] => {
    const lo = center - HALF_WINDOW - Math.min(...lons);
    const hi = center + HALF_WINDOW - Math.max(...lons);
    const dx = Math.round((random() - 0.5) * 2 * reach * 10) / 10;
    return [Math.min(hi, Math.max(lo, dx)), Math.round((random() - 0.5) * 160) / 10];
  };
  const pick = random();
  const prefix = `${String(year)}年 ${id}`;
  if (pick < 0.4) {
    const [dx, dy] = shift(70, [at[0]]);
    rig.use(Y(year), TOOL_ID.EditVertex, id);
    return { text: `${prefix} 頂点 ${v.id} を (${String(dx)},${String(dy)}) 動かす`, outcome: rig.drag(at, [at[0] + dx, at[1] + dy], 1 + Math.floor(random() * 3)) };
  }
  if (pick < 0.5) {
    const chosen = ring.filter((p) => p.id === v.id || random() < 0.5);
    const [dx, dy] = shift(70, chosen.map((p) => inWindow(p.lon)));
    rig.use(Y(year), TOOL_ID.EditVertex, id);
    rig.selectVertices(id, chosen.map((p) => p.id));
    return { text: `${prefix} 頂点 ${chosen.map((p) => p.id).join(',')} を (${String(dx)},${String(dy)}) 動かす`, outcome: rig.drag(at, [at[0] + dx, at[1] + dy]) };
  }
  if (pick < 0.65) {
    const mid: At = [(inWindow(v.lon) + inWindow(next.lon)) / 2, (v.lat + next.lat) / 2];
    rig.use(Y(year), TOOL_ID.EditVertex, id);
    if (random() < 0.4) return { text: `${prefix} 辺 ${v.id}-${next.id} の中点をクリックする`, outcome: rig.click(mid) };
    const [dx, dy] = shift(110, [mid[0]]);
    return { text: `${prefix} 辺 ${v.id}-${next.id} から頂点を (${String(dx)},${String(dy)}) 引き出す`, outcome: rig.drag(mid, [mid[0] + dx, mid[1] + dy]) };
  }
  if (pick < 0.85) {
    return { text: `${prefix} 頂点 ${v.id} を削除する`, outcome: rig.deleteVertices(id, Y(year), [v.id]) };
  }
  const target = /^F[01]/.test(id) && shapes.some(([name]) => name === 'P') && random() < 0.4 ? 'P' : id;
  const moving = target === 'P' ? shapes.filter(([name]) => /^F[01]/.test(name)).flatMap(([, r]) => r.flat()) : rings.flat();
  const lons = moving.map((p) => inWindow(p.lon));
  const inside: At = [ring.reduce((sum, p) => sum + inWindow(p.lon), 0) / ring.length, ring.reduce((sum, p) => sum + p.lat, 0) / ring.length];
  const [dx, dy] = shift(40, lons);
  rig.use(Y(year), TOOL_ID.EditMove, target);
  return { text: `${prefix} ${target} を (${String(dx)},${String(dy)}) 動かす`, outcome: rig.drag(inside, [inside[0] + dx, inside[1] + dy / 4]) };
}

interface SnapStep extends Step {
  readonly year: number;
  /** 掴んだ頂点のある地物・輪の添字・輪の中の添字。確定した後に、その場所の頂点（吸着先）を引く。 */
  readonly owner: string;
  readonly ringIndex: number;
  readonly slot: number;
}

/** 頂点を 1 つ選び、別の地物の頂点のすぐ横で離す（吸着）。当てるものが無ければ null。 */
function snapStep(rig: EditRig, random: () => number, center: number): SnapStep | null {
  const inWindow = (lon: number): number => center + fold(lon - center);
  const year = YEARS[Math.floor(random() * YEARS.length)]!;
  const all = [...shapesAt(rig.root, Y(year))];
  const shapes = all.filter(([, rings]) => rings.length > 0 && rings[0]!.length >= 2);
  if (shapes.length === 0) return null;
  const [owner, rings] = shapes[Math.floor(random() * shapes.length)]!;
  const ringIndex = Math.floor(random() * rings.length);
  const ring = rings[ringIndex]!;
  const slot = Math.floor(random() * ring.length);
  const v = ring[slot]!;
  const others = all
    .filter(([name]) => name !== owner)
    .flatMap(([, r]) => r.flat())
    .filter((p) => !ring.some((q) => q.id === p.id));
  if (others.length === 0) return null;
  const t = others[Math.floor(random() * others.length)]!;
  rig.use(Y(year), TOOL_ID.EditVertex, owner);
  const outcome = rig.drag([inWindow(v.lon), v.lat], [inWindow(t.lon) + 0.05, t.lat], 2);
  return { text: `${String(year)}年 ${owner} 頂点 ${v.id} を ${t.id} へ重ねる`, outcome, year, owner, ringIndex, slot };
}

describe('でたらめな操作の列で、確定した形に経度の差が 180 度以上の辺ができない', () => {
  it('幅の広い面情報・線情報への、頂点の移動・面の移動・辺からの頂点の追加・頂点の削除', () => {
    const tally = { committed: 0, refusedAtRelease: 0, rejectedLongEdge: 0, other: 0 };
    for (let seed = 0; seed < 60; seed += 1) {
      const random = randomOf(seed * 7919 + 13);
      const center = [0, 170, -150, 95][seed % 4]!;
      const rig = createEditRig(wideWorld(center, random, seed % 2 === 0, seed % 3 === 0), { centerLon: center, centerLat: 10, zoom: 3 });
      expect(longEdges(rig, center)).toEqual([]);
      const log: string[] = [];
      for (let i = 0; i < 25; i += 1) {
        const before = rig.root;
        const shapesBefore = describeShapes(before, Y(0));
        const s = step(rig, random, center);
        if (s === null) break;
        log.push(`${s.text} → ${s.outcome.slice(0, 40)}`);
        if (s.outcome === 'committed') tally.committed += 1;
        else if (s.outcome === 'refused:long-drag') tally.refusedAtRelease += 1;
        else if (s.outcome.includes('経度の差が 180 度以上の辺ができる')) tally.rejectedLongEdge += 1;
        else tally.other += 1;
        if (s.outcome !== 'committed' && rig.root !== before) {
          throw new Error(`確定していないのに記録が変わった（種 ${String(seed)}）\n${log.join('\n')}`);
        }
        const long = longEdges(rig, center);
        if (long.length > 0) {
          throw new Error(
            `180 度以上の辺ができた（種 ${String(seed)}）: ${long.join(' / ')}\n${log.join('\n')}\n前（0 年）:\n${shapesBefore}\n後（0 年）:\n${describeShapes(rig.root, Y(0))}`,
          );
        }
      }
    }
    // 空回りしていないこと: 確定も、長い辺の断りも、十分な回数起きている。
    expect(tally.committed).toBeGreaterThan(300);
    expect(tally.rejectedLongEdge).toBeGreaterThan(10);
    expect(tally.refusedAtRelease).toBeGreaterThan(5);
  });

  it('別の地物の頂点への吸着を混ぜても、吸着先が離した座標にある年の形に 180 度以上の辺ができない（B650）', () => {
    const tally = { snapped: 0, rejectedLongEdge: 0, endedByLaterYear: 0 };
    for (let seed = 0; seed < 60; seed += 1) {
      const random = randomOf(seed * 104729 + 7);
      const center = [0, 170, -150, 95][seed % 4]!;
      const rig = createEditRig(wideWorld(center, random, seed % 2 === 0, seed % 3 === 0), { centerLon: center, centerLat: 10, zoom: 3 });
      const log: string[] = [];
      for (let i = 0; i < 25; i += 1) {
        const before = rig.root;
        const snap = random() < 0.4 ? snapStep(rig, random, center) : null;
        const s = snap ?? step(rig, random, center);
        if (s === null) break;
        log.push(`${s.text} → ${s.outcome.slice(0, 40)}`);
        if (s.outcome !== 'committed' && rig.root !== before) {
          throw new Error(`確定していないのに記録が変わった（種 ${String(seed)}）\n${log.join('\n')}`);
        }
        if (snap !== null && s.outcome === 'committed') tally.snapped += 1;
        if (snap !== null && s.outcome.includes('経度の差が 180 度以上の辺ができる')) tally.rejectedLongEdge += 1;
        const long = longEdges(rig, center);
        if (long.length === 0) continue;
        // 吸着した頂点は、吸着先がより新しい年に別の位置にあれば、その年から吸着先と一緒にそこへ移る。その年の形には
        // 利用者が見た並びが無く、関門は保存の座標を短いほうでつないで読む（技術方針 §6.8）。窓の経度の測り方とは
        // 合わないので、長い辺がその年の形だけなら、この種はここで終える。吸着先が離した座標にある年の形は断る。
        const landed =
          snap === null || s.outcome !== 'committed'
            ? undefined
            : shapesAt(rig.root, Y(snap.year)).get(snap.owner)?.[snap.ringIndex]?.[snap.slot];
        const staysAt = (year: number): boolean =>
          landed === undefined ||
          [...shapesAt(rig.root, Y(year)).values()].some((rings) =>
            rings.some((ring) => ring.some((p) => p.id === landed.id && p.lon === landed.lon && p.lat === landed.lat)),
          );
        const broken = long.filter((text) => staysAt(Number(text.split('年')[0])));
        if (broken.length > 0) {
          throw new Error(`180 度以上の辺ができた（種 ${String(seed)}）: ${broken.join(' / ')}\n${log.join('\n')}`);
        }
        tally.endedByLaterYear += 1;
        break;
      }
    }
    // 空回りしていないこと: 吸着しての確定も、吸着での長い辺の断りも、十分な回数起きている。途中で終えた種は少ない。
    expect(tally.snapped).toBeGreaterThan(80);
    expect(tally.rejectedLongEdge).toBeGreaterThan(20);
    expect(tally.endedByLaterYear).toBeLessThan(5);
  });
});
