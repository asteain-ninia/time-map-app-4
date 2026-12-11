// 問 2 の段 Q2-12a（問 1 の聞き直しの答え「国を作り替える」。`docs/ui-redesign/README.md` の裁定一覧 A の 2026-12-11）:
// 存続期間の編集で、ある地物の記録が、その年に末端地物（1 枚の面）である上位領域を指すことになるなら、その上位領域の
// その年の記録を集約地物 ＋ 直轄領に作り替える（B252・B253 の形を確定が作らない）。
//
// 画面と同じ道（存続期間の編集の束ね `createLiveIntervalBinding`）で、確定の後・保存の前の確認・開き直しのどれも何も
// 言わないことと、その期間の上位領域が集約地物で、直轄領がその年の画面に出ることを固定する。見本も画面と同じ道で作る
// （所属変更は `createLiveAffiliationBinding`、面を描くのは `createLiveAddBinding`）。
//
//   npx vitest run src/ui/consistency-binding.q2-12a-leaf-parent.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { parentExisting, parentNone } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-proposal';
import { FEATURE_KIND, createLeafFeature, isDirectDomainLeaf, type Feature } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { asFeatureId, asRingId, asVertexId, type AnchorId, type FeatureId } from '../domain/ids';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkConsistency, checkHierarchyOverTime } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';
import {
  createLiveAddBinding,
  createLiveAffiliationBinding,
  createLiveIntervalBinding,
  previewAnchorIntervalForRoot,
  type DomainRoot,
} from './consistency-binding';
import { featuresAt, leafAtPoint, verticesAt } from './live-lookup';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  intervalRejectionMessage,
  type AnchorIntervalEditIntent,
} from './property/index';
import { ANCHOR_INTERVAL_OP } from './property/contracts';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

function hist(id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[], end: number | null = null): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: [createAnchorEntry(anchorOf(`anc-${id}-${String(year)}`, features, vertices), Y(year), end === null ? null : Y(end))],
    },
  };
}

function shell(histories: readonly FeatureHistory[]): DomainRoot {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/** 0 年から最上位の面情報 `ids`（一辺 10 の四角を横に並べ、隣と共有頂点でつなぐ）。`ends` は終わりの年。 */
function tiles(ids: readonly string[], ends: Readonly<Record<string, number>> = {}): DomainRoot {
  const made: { feature: Feature; vertices: Vertex[] }[] = [];
  const histories: FeatureHistory[] = [];
  ids.forEach((id, i) => {
    const t = leafTile(id, i * 10, 0, 10, 10, undefined, made);
    made.push(t);
    histories.push(hist(id, 0, [t.feature], t.vertices, ends[id] ?? null));
  });
  return shell(histories);
}

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`q-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`q-r-${String((n += 1))}`),
  };
}

/** 所属変更（画面の束ね）。`to` が undefined なら最上位へ。 */
function reparent(root: DomainRoot, target: string, to: string | undefined, year: number): DomainRoot {
  const t = Y(year);
  const built = buildAffiliationProposalForTargets(
    featuresAt(root, t),
    [fid(target)],
    to === undefined ? parentNone : parentExisting(fid(to)),
    { idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: verticesAt(root, t), reservedIds: collectRawIds(root) },
  );
  if (built.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  const moved = createLiveAffiliationBinding(access(root)).startProcess(toAffiliationEditProposal(built.proposal, t));
  if (moved.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更が確定しなかった: ${JSON.stringify(moved)}`);
  return moved.state;
}

/** 画面で描いた四角の面を、`year` 年に `parent` の下へ足す（追加の束ね。板が出たら失敗）。 */
function addInside(root: DomainRoot, id: string, west: number, south: number, size: number, year: number, parent: FeatureId): DomainRoot {
  const corners = [
    [west, south],
    [west + size, south],
    [west + size, south + size],
    [west, south + size],
  ] as const;
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${id}-v${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, year, year),
    COLOR,
    createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
    { parentId: parent },
  );
  const result = createLiveAddBinding(access(root)).startProcess(
    createEditProposal(feature.id, Y(year), { feature, vertices, sharedCandidateIds: new Map<never, never>() }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`追加が確定しなかった: ${result.status}`);
  return result.state;
}

function startInterval(root: DomainRoot, intent: AnchorIntervalEditIntent) {
  return createLiveIntervalBinding(access(root)).start(intent);
}

/** 存続期間の編集を画面と同じ道で確定する。押す前の空打ちは確定と同じ記録を返す。 */
function commitInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const started = startInterval(root, intent);
  if (!started.ok) throw new Error(`組み立てが断った: ${JSON.stringify(started.reason)}`);
  if (started.result.status !== PROCESS_STATUS.Committed) {
    throw new Error(`確定しなかった: ${started.result.status} ${JSON.stringify((started.result as { message?: string }).message ?? '')}`);
  }
  const preview = previewAnchorIntervalForRoot(root, intent);
  expect(preview.ok).toBe(true);
  return started.result.state;
}

function anchorIdOf(root: DomainRoot, id: string | FeatureId, year: number): AnchorId {
  const entry = root.histories.find((h) => h.featureId === fid(String(id)))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${String(id)} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}

function reopened(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** 読み込みの検査・年をまたぐ検査・保存の前の確認・開き直した後の検査が言うこと（全部空のはず）。 */
function complaints(root: DomainRoot): unknown[] {
  const again = reopened(root);
  return [
    ...checkConsistency(root, calendar).inconsistencies.map((i) => ['load', i.detail ?? i.kind, i.featureIds.map(String), i.atTime?.year]),
    ...checkHierarchyOverTime(root.histories, calendar).map((i) => ['over-time', i.detail ?? i.kind, i.featureIds.map(String)]),
    ...checkBeforeSave(root, calendar).map((p) => ['pre-save', p.kind, String(p.featureId), p.atTime?.year]),
    ...checkConsistency(again, calendar).inconsistencies.map((i) => ['reopen', i.detail ?? i.kind, i.featureIds.map(String)]),
  ];
}

/** `year` 年の画面（存在する地物の断面）で、`id` の種類と、`id` を指す直轄領の id。 */
function lookAt(root: DomainRoot, id: string, year: number): { kind: string | undefined; directDomains: string[]; children: string[] } {
  const features = featuresAt(root, Y(year));
  const self = features.find((f) => f.id === fid(id));
  return {
    kind: self?.kind,
    directDomains: features.filter((f) => f.parentId === fid(id) && isDirectDomainLeaf(f)).map((f) => String(f.id)),
    children: features
      .filter((f) => f.parentId === fid(id) && !isDirectDomainLeaf(f))
      .map((f) => String(f.id))
      .sort(),
  };
}

function directDomainOf(root: DomainRoot, parent: string, year: number): FeatureId {
  const found = featuresAt(root, Y(year)).find((f) => f.parentId === fid(parent) && isDirectDomainLeaf(f));
  if (found === undefined) throw new Error(`${String(year)} 年に ${parent} の直轄領が居ない`);
  return found.id;
}

describe('問 2 の段 Q2-12a: 上位領域が末端地物の年に下位領域を持つ記録を、存続期間の編集が作らない', () => {
  it('B253（開始年）: 下位領域の開始年を、上位領域が末端地物の年へ前へ動かすと、その期間の上位領域が集約地物 ＋ 直轄領になる', () => {
    const moved = reparent(tiles(['A', 'B', 'C']), 'A', 'B', 1500);
    const after = commitInterval(moved, buildChangeStartIntent(fid('A'), anchorIdOf(moved, 'A', 1500), Y(1000)));
    const look = lookAt(after, 'B', 1200);
    expect(look.kind).toBe(FEATURE_KIND.Aggregate);
    expect(look.children).toEqual(['A']);
    expect(look.directDomains).toHaveLength(1);
    // 直轄領は 1500 年からのものを使い回す（直轄領を 1 つに保つ）。
    expect(look.directDomains[0]).toBe(String(directDomainOf(after, 'B', 1600)));
    // 1000 年より前の B は 1 枚の面のまま。
    expect(lookAt(after, 'B', 500).kind).toBe(FEATURE_KIND.Leaf);
    // 当たり判定: B の元の土地は直轄領として当たる。
    expect(String(leafAtPoint(after, Y(1200), { lon: 15, lat: 5 }))).toBe(look.directDomains[0]);
    expect(complaints(after)).toEqual([]);
  });

  it('B253（直轄領の開始年）: 直轄領だけを、上位領域が末端地物の年へ前へ動かす編集は、年と上位領域の名前を言って断る', () => {
    const moved = reparent(tiles(['A', 'B', 'C']), 'A', 'B', 1500);
    const dd = directDomainOf(moved, 'B', 1500);
    const started = startInterval(moved, buildChangeStartIntent(dd, anchorIdOf(moved, dd, 1500), Y(1000)));
    expect(started.ok).toBe(false);
    if (started.ok) return;
    expect(started.reason.code).toBe('parentLeafWithChildren');
    const message = intervalRejectionMessage(started.reason);
    expect(message).toContain('1000');
    expect(message).toContain('leaf-B');
  });

  it('B253（終わりを外す）: 終わりを外して、上位領域が末端地物に戻った年へ入ると、その期間の上位領域が集約地物 ＋ 直轄領になる', () => {
    const moved = reparent(tiles(['A', 'B', 'C'], { A: 3000 }), 'A', 'B', 1500);
    expect(lookAt(moved, 'B', 3500).kind).toBe(FEATURE_KIND.Leaf);
    const intent: AnchorIntervalEditIntent = {
      featureId: fid('A'),
      anchorId: anchorIdOf(moved, 'A', 1500),
      op: ANCHOR_INTERVAL_OP.SetEnd,
      newEnd: null,
    };
    const after = commitInterval(moved, intent);
    const look = lookAt(after, 'B', 3500);
    expect(look.kind).toBe(FEATURE_KIND.Aggregate);
    expect(look.children).toEqual(['A']);
    expect(look.directDomains).toEqual([String(directDomainOf(after, 'B', 2000))]);
    expect(complaints(after)).toEqual([]);
  });

  it('B252 の例 1: 上位領域の、集約地物に変わった年の歴史の錨を削除しても、上位領域が下位領域を持つ末端地物にならない', () => {
    const moved = reparent(tiles(['A', 'B', 'C']), 'A', 'B', 1500);
    const after = commitInterval(moved, buildDeleteAnchorIntent(fid('B'), anchorIdOf(moved, 'B', 1500)));
    // 作り替えると、消す前と同じ姿に戻る（違うのは、作り直した直轄領の外周の id だけ）。
    const look = lookAt(after, 'B', 1600);
    expect(look.kind).toBe(FEATURE_KIND.Aggregate);
    expect(look.children).toEqual(['A']);
    expect(look.directDomains).toEqual([String(directDomainOf(moved, 'B', 1600))]);
    const shapeOf = (root: DomainRoot, id: FeatureId) =>
      featuresAt(root, Y(1600))
        .filter((f) => f.id === id && f.kind === FEATURE_KIND.Leaf)
        .map((f) => (f.kind === FEATURE_KIND.Leaf ? f.shape.rings.map((r) => r.vertexIds) : []));
    const dd = directDomainOf(moved, 'B', 1600);
    expect(shapeOf(after, dd)).toEqual(shapeOf(moved, dd));
    expect(complaints(after)).toEqual([]);
  });

  it('B252 の例 1（開始年を後ろへ）: 集約地物に変わった年の歴史の錨の開始年を後ろへ動かしても、その期間は集約地物 ＋ 直轄領のまま', () => {
    const moved = reparent(tiles(['A', 'B', 'C']), 'A', 'B', 1500);
    const after = commitInterval(moved, buildChangeStartIntent(fid('B'), anchorIdOf(moved, 'B', 1500), Y(2000)));
    for (const year of [1500, 1700, 2500]) {
      const look = lookAt(after, 'B', year);
      expect(look.kind).toBe(FEATURE_KIND.Aggregate);
      expect(look.children).toEqual(['A']);
      expect(look.directDomains).toHaveLength(1);
    }
    expect(complaints(after)).toEqual([]);
  });

  it('B252 の例 2・B253: 面情報の中に描いた州の開始年を前へ動かすと、その期間の国が「州 ＋ 国の直轄領」を束ねる', () => {
    const p = leafTile('P', 0, 0, 40, 40);
    const drawn = addInside(shell([hist('P', 1000, [p.feature], p.vertices)]), 'C', 10, 10, 10, 1200, fid('P'));
    expect(lookAt(drawn, 'P', 1200).kind).toBe(FEATURE_KIND.Aggregate);
    const after = commitInterval(drawn, buildChangeStartIntent(fid('C'), anchorIdOf(drawn, 'C', 1200), Y(1100)));
    const look = lookAt(after, 'P', 1150);
    expect(look.kind).toBe(FEATURE_KIND.Aggregate);
    expect(look.children).toEqual(['C']);
    expect(look.directDomains).toEqual([String(directDomainOf(after, 'P', 1300))]);
    // 地図では、その期間の P の土地が C と P 直轄領に分かれる。
    expect(String(leafAtPoint(after, Y(1150), { lon: 15, lat: 15 }))).toBe('C');
    expect(String(leafAtPoint(after, Y(1150), { lon: 35, lat: 35 }))).toBe(look.directDomains[0]);
    expect(lookAt(after, 'P', 1050).kind).toBe(FEATURE_KIND.Leaf);
    expect(complaints(after)).toEqual([]);
  });

  it('B253（集約地物の開始年を 2 回前へ動かす）: 末端地物にした期間へ下位領域を延ばすと、その期間の上位領域を作り替える', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'G');
    const q = leafTile('Q', 10, 0, 10, 10, 'G', [p]);
    const root = shell([
      hist('G', 1000, [aggregate('G', ['P', 'Q'])], []),
      hist('P', 1000, [p.feature], p.vertices),
      hist('Q', 1000, [q.feature], q.vertices),
    ]);
    const widened = commitInterval(root, buildChangeStartIntent(fid('G'), anchorIdOf(root, 'G', 1000), Y(800)));
    expect(lookAt(widened, 'G', 900).kind).toBe(FEATURE_KIND.Leaf);
    const after = commitInterval(widened, buildChangeStartIntent(fid('P'), anchorIdOf(widened, 'P', 1000), Y(900)));
    const look = lookAt(after, 'G', 950);
    expect(look.kind).toBe(FEATURE_KIND.Aggregate);
    expect(look.children).toEqual(['P']);
    expect(look.directDomains).toHaveLength(1);
    expect(String(leafAtPoint(after, Y(950), { lon: 15, lat: 5 }))).toBe(look.directDomains[0]);
    expect(complaints(after)).toEqual([]);
  });

  it('B252 の続き: 作り替えた後の記録から所属変更しても、内部エラーで断らない', () => {
    // 2500 年に B を E の下へ、1500 年に F を B の下へ移す → B の 1500 年の歴史の錨の開始年を 2500 年へ動かす
    // → 3000 年に F を D の下へ、1500 年に F を C の下へ移す。
    let root = tiles(['A', 'B', 'C', 'D', 'E', 'F']);
    root = reparent(root, 'B', 'E', 2500);
    root = reparent(root, 'F', 'B', 1500);
    root = commitInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 1500), Y(2500)));
    expect(complaints(root)).toEqual([]);
    root = reparent(root, 'F', 'D', 3000);
    root = reparent(root, 'F', 'C', 1500);
    expect(complaints(root)).toEqual([]);
  });
});

