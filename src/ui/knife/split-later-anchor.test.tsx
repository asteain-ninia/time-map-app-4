// B278: 元の地物が分けた年より後に歴史の錨を持つと、分割で新しくできた地物と隣の面の共有が、その歴史の錨の年から
// 切れていた。画面の［分割］と同じ確定の束ね（競合解決のダイアログで新しくできた地物を優先して解く）で確かめる。
// ドメインの検査は `src/domain/editing/apply-proposal.split-carry.test.ts` の「B278」。
//
// 形: 面 P（(0,0)-(20,20)）と、P の東の辺の 2 角を共有する隣の面 N。P は 1400 年に歴史の錨を持つ（名前だけ変えた錨、
// または西の角を動かした錨）。1200 年に P を y=10 で横に分ける（切り口が共有の辺を渡る）。
// 名前だけ変えた錨は分ける前の形と幾何同一なので、B77 の裁定（2026-12-22）で質問は出ず、新しくできた地物は
// 1400 年で終わり、1400 年の錨は書き換えない。終わる前は N との共有が切れないことを見る。
// 西の角を動かした錨は形が違うので、1400 年の P と新しい地物が重なって競合解決のダイアログが出る。
// 新しくできた地物を優先して解き、1450 年も共有が切れないことを見る。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { createCoordinate } from '../../domain/coordinate';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, type LeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { createVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { applyToEnd } from '../../test-support/apply-to-end';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const v = (id: string, lon: number, lat: number): Vertex => createVertex(asVertexId(id), createCoordinate(lon, lat));
const leaf = (id: string, name: string, ids: readonly string[]): LeafFeature =>
  createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), ids.map((x) => asVertexId(x)))]),
  );
function history(id: string, anchors: readonly (readonly [number, LeafFeature, readonly Vertex[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: normalizeSeries(
      anchors.map(([year, feature, vertices], i) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-${String(year)}`), createAnchorSnapshot([feature], createVertexStore(vertices))),
          timePointYear(year),
          i + 1 < anchors.length ? timePointYear(anchors[i + 1]![0]) : null,
        ),
      ),
      CAL,
    ),
  };
}

const P_V = [v('p0', 0, 0), v('p1', 20, 0), v('p2', 20, 20), v('p3', 0, 20)];
const N_V = [v('p1', 20, 0), v('n1', 40, 0), v('n2', 40, 20), v('p2', 20, 20)];
const P_RING = ['p0', 'p1', 'p2', 'p3'];

/** P の 1400 年の錨: 名前だけ変えた錨（形は分ける前と同一）と、西の角 p0 を (-2,0) へ動かした錨（形が違う）。 */
const LATER = [
  ['名前だけ変えた錨', leaf('P', '新P', P_RING), P_V, true],
  ['西の角を動かした錨', leaf('P', 'P', P_RING), [v('p0', -2, 0), ...P_V.slice(1)], false],
] as const;

function rootWith(later: LeafFeature, laterVertices: readonly Vertex[]): DomainRoot {
  return {
    histories: [
      history('P', [
        [1000, leaf('P', 'P', P_RING), P_V],
        [1400, later, laterVertices],
      ]),
      history('N', [[1000, leaf('N', 'N', ['p1', 'n1', 'n2', 'p2']), N_V]]),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 1200 年に P を y=10 で分け、競合解決のダイアログが出たら新しくできた地物を優先して解く（画面と同じ束ね）。 */
function splitP(root: DomainRoot): { state: DomainRoot; piece: string; conflicted: boolean } {
  const t = timePointYear(1200);
  const target = featuresAt(root, t).find((f) => f.id === asFeatureId('P'));
  if (target === undefined || target.kind !== FEATURE_KIND.Leaf) throw new Error('P が居ない');
  const store = verticesAt(root, t);
  const result = executeSplit(target, store, createOpenKnifeLine([createCoordinate(-5, 10), createCoordinate(21, 10)]));
  if (result === undefined) throw new Error('分けられない線');
  let n = 0;
  const ids = {
    nextFeatureId: () => asFeatureId(`piece-${String((n += 1))}`),
    nextVertexId: () => asVertexId(`cut-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`cut-r-${String((n += 1))}`),
  };
  const proposal = assembleSplitProposal({
    target,
    store: store.byId,
    result,
    // 南の片が P を継ぎ、北の片（北東の角 (20,20) を持つ）が新しくできた地物になる。
    choice: createInheritanceChoiceAt(
      (result.pieces ?? []).findIndex((p) => p.area.flat(2).every((q) => q.lat <= 10)),
    ),
    nonInherited: { attributes: createBasicAttributes('新しい片', 0, 9999), color: COLOR },
    ids,
    // 画面と同じく、後ろの錨に出てくる頂点は新しい片に使い回さない（`useKnifeTool`）。
    reusable: createVertexReuseCheck(root.histories, t, CAL),
  });
  const piece = String(proposal.newFeature.id);
  const edit = toEditProposal(proposal, t);
  const binding = createLiveKnifeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  let res = binding.startProcess(edit);
  const conflicted = res.status === PROCESS_STATUS.ConflictsPending;
  if (res.status === PROCESS_STATUS.ConflictsPending) {
    res = applyToEnd(binding, edit)(
      res.conflicts.map((c) => ({
        conflictId: c.id,
        priorityFeatureId: proposal.newFeature.id,
        adjustFeatureId: String(c.a.featureId) === piece ? c.b.featureId : c.a.featureId,
      })),
    );
  }
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${res.status}`);
  return { state: res.state, piece, conflicted };
}

/** その年の末端の地物の頂点を座標ごとに集め、同じ座標を別の id で引いている所を挙げる（id での共有が切れている所）。 */
function sameSpotDifferentIds(root: DomainRoot, year: number): string[] {
  const t = timePointYear(year);
  const store = verticesAt(root, t);
  const byCoord = new Map<string, Set<string>>();
  for (const f of featuresAt(root, t)) {
    if (f.kind !== FEATURE_KIND.Leaf) continue;
    for (const id of referencedVertexIds(f)) {
      const body = getVertex(store, id);
      if (body === undefined) throw new Error(`体の無い頂点 ${String(id)}`);
      const key = `${String(body.coordinate.lon)},${String(body.coordinate.lat)}`;
      const set = byCoord.get(key) ?? new Set<string>();
      set.add(`${String(f.id)}:${String(id)}`);
      byCoord.set(key, set);
    }
  }
  const out: string[] = [];
  for (const [key, set] of byCoord) {
    const ids = new Set([...set].map((s) => s.split(':')[1]));
    if (ids.size > 1) out.push(`${key}: ${[...set].join(' / ')}`);
  }
  return out;
}

/** その年の地物 `id` が座標 (lon,lat) で引く頂点の id。 */
function idAt(root: DomainRoot, id: string, year: number, lon: number, lat: number): string | undefined {
  const t = timePointYear(year);
  const store = verticesAt(root, t);
  const f = featuresAt(root, t).find((x) => x.id === asFeatureId(id));
  if (f === undefined) throw new Error(`${id} は ${String(year)} 年に居ない`);
  const hit = referencedVertexIds(f).find((vid) => {
    const c = getVertex(store, vid)?.coordinate;
    return c?.lon === lon && c.lat === lat;
  });
  return hit === undefined ? undefined : String(hit);
}

describe('元の地物が後の年に歴史の錨を持っても、分割で新しくできた地物と隣の面の共有は切れない（B278。分けるの束ね）', () => {
  for (const [label, later, laterVertices, identical] of LATER) {
    if (identical) {
      it(`${label}: 質問は出ず、新しくできた地物は 1400 年で終わる。終わる前は N と北東の角と切り口を同じ頂点で引き、1400 年の錨はそのまま`, () => {
        const { state, piece, conflicted } = splitP(rootWith(later, laterVertices));
        expect(conflicted).toBe(false);
        for (const year of [1200, 1350]) {
          expect(sameSpotDifferentIds(state, year), `${String(year)} 年`).toEqual([]);
          // 北東の角 (20,20) と切り口 (20,10) を、新しくできた地物と N が同じ id で引く。
          expect(idAt(state, 'N', year, 20, 20), `${String(year)} 年`).toBe(idAt(state, piece, year, 20, 20));
          expect(idAt(state, 'N', year, 20, 10), `${String(year)} 年`).toBeDefined();
          expect(idAt(state, 'N', year, 20, 10), `${String(year)} 年`).toBe(idAt(state, piece, year, 20, 10));
        }
        // 1400 年から新しい地物は居ない。P は記録どおりの名前と形で戻る（切り口が東の辺に一直線に入るだけ）。
        for (const year of [1400, 1450]) {
          const ids = featuresAt(state, timePointYear(year)).map((f) => String(f.id));
          expect(ids, `${String(year)} 年`).not.toContain(piece);
          expect(sameSpotDifferentIds(state, year), `${String(year)} 年`).toEqual([]);
        }
        const p1450 = featuresAt(state, timePointYear(1450)).find((f) => f.id === asFeatureId('P'));
        expect(p1450?.attributes.name).toBe('新P');
        const store1450 = verticesAt(state, timePointYear(1450));
        expect(
          p1450?.kind === FEATURE_KIND.Leaf
            ? referencedVertexIds(p1450).map((id) => {
                const at = getVertex(store1450, id)?.coordinate;
                return [at?.lon, at?.lat];
              })
            : [],
        ).toEqual([
          [0, 0],
          [20, 0],
          [20, 10],
          [20, 20],
          [0, 20],
        ]);
        expect(idAt(state, 'P', 1450, 20, 20)).toBe(idAt(state, 'N', 1450, 20, 20));
      });
    } else {
      it(`${label}: 1450 年も、新しくできた地物と N は北東の角と切り口を同じ頂点で引く`, () => {
        const { state, piece, conflicted } = splitP(rootWith(later, laterVertices));
        expect(conflicted).toBe(true);
        for (const year of [1200, 1450]) {
          expect(sameSpotDifferentIds(state, year), `${String(year)} 年`).toEqual([]);
          // 北東の角 (20,20) と切り口 (20,10) を、新しくできた地物と N が同じ id で引く。
          expect(idAt(state, 'N', year, 20, 20), `${String(year)} 年`).toBe(idAt(state, piece, year, 20, 20));
          expect(idAt(state, 'N', year, 20, 10), `${String(year)} 年`).toBeDefined();
          expect(idAt(state, 'N', year, 20, 10), `${String(year)} 年`).toBe(idAt(state, piece, year, 20, 10));
        }
      });
    }
  }
});
