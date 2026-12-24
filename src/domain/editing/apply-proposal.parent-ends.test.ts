// 親が後の年に終わるときの所属変更・結ぶ（B135 の直しの審査で出た指摘）。
//
// A の錨は [3000, 無期限)、既存の子を持つ親候補 P の錨は [3400, 3600)。3500 年に A を P の下へ
// 移す（または A と B を結んで上位領域に P を選ぶ）と、3500 年の切り口には両方居るので受理
// される。ところが親の参照を書き込む `applyPastEdit` は A 自身の終わり（無期限）を引き継ぐので、
// 3600 年以降に「A.parentId = P」だけが残り、読み込みの検査が「上位領域が居ない」
// （dangling-parent）と言っていた。
//
// 決めた動き: **親が居ない年は最上位と読む**（集約地物を「○年に終わったことにする」と下位領域はその年から
// 最上位になる B139 と同じ見え方）。所有者の答え（2026-12-10。B191）で、記録の所属は P のまま書き、所属を外す
// 歴史の錨は書かない。その年は読む側（`hierarchy/effective-parent.ts`）が最上位と読み、読み込みの検査も
// 食い違いと言わない。下の `parentAt` は、その年の実効の上位領域を読む。

import { describe, expect, it } from 'vitest';

import { effectiveParentId } from '../hierarchy/effective-parent';
import { existenceIndexOf, existenceIntervals, existingSliceAt } from '../hierarchy/existence';
import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { parentExisting, parentNone } from '../affiliation/decision';
import { parentAbsenceWithin, upcomingParentAbsence } from '../affiliation/parent-carry';
import { buildAffiliationProposal } from '../affiliation/proposal';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { propertyInherit } from '../merge/decision';
import {
  createAggregateFeature,
  createLeafFeature,
  type Feature,
  type LeafFeature,
} from '../feature';
import { eachInOwnSeries, shareCorners } from '../deletion/fixtures';
import { createIdGeneratorState } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { applyMergeProposal } from './apply-merge-proposal';
import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');
const AT = 3500;
const PARENT_END = 3600;
const REAPPEAR = 3700;

/** `shareWith` の四角と同じ座標の角は、その頂点を使う（隣と共有頂点でつなぐ）。 */
function square(
  id: string,
  ox: number,
  parentId?: string,
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [ox, 0],
    [ox + 10, 0],
    [ox + 10, 10],
    [ox, 10],
  ];
  const vertices = shareCorners(
    corners.map((c, i) => createVertex(asVertexId(`${id}-v${i}`), { lon: c[0]!, lat: c[1]! })),
    shareWith,
  );
  const ring = createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    color,
    createShape([ring]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices };
}

function history(
  id: string,
  features: readonly Feature[],
  vertices: readonly Vertex[],
  start: number,
  end: number | null,
): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`${id}-anc`), createAnchorSnapshot(features, createVertexStore(vertices))),
          timePointYear(start),
          end === null ? null : timePointYear(end),
        ),
      ],
    },
  };
}

/** A・B は 3000 年から無期限。P は既存の子 C を持ち、3400 年から 3600 年で終わる（P・C はそれぞれ自分の歴史の錨を持つ）。 */
function project(): DomainProject {
  const a = square('A', 0);
  const b = square('B', 10, undefined, [a]); // A と辺を接する（結ぶ用）
  const c = square('C', 40, 'P');
  const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color, [c.feature.id]);
  return {
    histories: [
      history('A', [a.feature], a.vertices, 3000, null),
      history('B', [b.feature], b.vertices, 3000, null),
      history('P', [p], [], 3400, PARENT_END),
      history('C', [c.feature], c.vertices, 3400, PARENT_END),
    ],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/**
 * 親 P が自分の系列を持たず、祖父 G の錨の中に子 C と一緒に居る形（実データの州の形）。
 * G（と中の P・C）は [3400, 3600) と [3700, 無期限) の 2 区間 ―― 3600 年で終わり 3700 年に再び現れる。
 * A・B は 3000 年から無期限。
 */
function projectWithNestedParent(): DomainProject {
  const a = square('A', 0);
  const b = square('B', 10, undefined, [a]);
  const c = square('C', 40, 'P');
  const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color, [c.feature.id], {
    parentId: asFeatureId('G'),
  });
  const g = createAggregateFeature(asFeatureId('G'), createBasicAttributes('G', 0, 9999), color, [p.id]);
  const snapshot = (tag: string) =>
    createAnchor(asAnchorId(`G-anc-${tag}`), createAnchorSnapshot([g, p, c.feature], createVertexStore(c.vertices)));
  return {
    // G の錨に P・C を並べて書き、どの地物も自分の歴史の錨を持つ形（ファイルを開いた後の形。B58）へ写す。
    histories: eachInOwnSeries(
      [
        history('A', [a.feature], a.vertices, 3000, null),
        history('B', [b.feature], b.vertices, 3000, null),
        {
          featureId: asFeatureId('G'),
          series: {
            entries: [
              createAnchorEntry(snapshot('1'), timePointYear(3400), timePointYear(PARENT_END)),
              createAnchorEntry(snapshot('2'), timePointYear(REAPPEAR), null),
            ],
          },
        },
      ],
      calendar,
    ),
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

function childIdsAt(root: DomainProject, id: FeatureId, year: number): readonly FeatureId[] | 'absent' {
  const f = featuresAtYear(root, year).find((x) => x.id === id);
  if (f === undefined) return 'absent';
  return f.kind === 'aggregate' ? f.childIds : [];
}

/** `year` の切り口（錨を引いて、その年に居る地物）。 */
function featuresAtYear(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAtYear(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

// その年の実効の上位領域で読む（上位領域がその年に存在しなければ最上位。B191。記録の所属は書き換えない）。
function parentAt(root: DomainProject, id: FeatureId, year: number): FeatureId | undefined | 'absent' {
  const slice = featuresAtYear(root, year);
  const f = slice.find((x) => x.id === id);
  return f === undefined ? 'absent' : effectiveParentId(f, new Set(slice.map((x) => x.id)));
}

/** 地物の自分の歴史の錨の始まりの年（所属を外す錨が増えていないかを見る）。 */
function startsOf(root: DomainProject, id: FeatureId): readonly number[] {
  return root.histories.find((h) => h.featureId === id)?.series.entries.map((e) => e.start.year) ?? [];
}

describe('親が後の年に終わる相手への所属変更・結ぶ', () => {
  it('所属変更: 親が居る年は親の下、親が終わった年からは最上位になり、読み込みの検査が通る', () => {
    const root = project();
    const features = featuresAtYear(root, AT);
    const r = buildAffiliationProposal(features, asFeatureId('A'), parentExisting(asFeatureId('P')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAtYear(root, AT)),
    });
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    const next = applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(AT)), calendar);

    expect(parentAt(next, asFeatureId('A'), AT)).toBe(asFeatureId('P'));
    expect(parentAt(next, asFeatureId('A'), PARENT_END - 1)).toBe(asFeatureId('P'));
    // 親が終わった年から、A は最上位（居なくなった親を指したままにしない）。
    expect(parentAt(next, asFeatureId('A'), PARENT_END)).toBeUndefined();
    expect(parentAt(next, asFeatureId('A'), 3700)).toBeUndefined();
    // 親の子の並びにも A が載る（親が居る年だけ）。
    const p = featuresAtYear(next, AT).find((f) => f.id === asFeatureId('P'));
    expect(p?.kind === 'aggregate' && p.childIds.includes(asFeatureId('A'))).toBe(true);
    // 3000〜3500 年の所属（最上位）は変わらない。
    expect(parentAt(next, asFeatureId('A'), 3200)).toBeUndefined();
    // 親が終わる年に、所属を外す歴史の錨はできない（B191-3）。
    expect(startsOf(next, asFeatureId('A'))).not.toContain(PARENT_END);

    const report = checkConsistency(next, calendar);
    expect(report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });

  it('結ぶ: 上位領域に後で終わる親を選ぶと、結んだ地物は親が終わった年から最上位になる', () => {
    const root = project();
    const features = featuresAtYear(root, AT);
    let n = 0;
    const ids = {
      nextFeatureId: () => asFeatureId(`nf-${n++}`),
      nextVertexId: () => asVertexId(`nv-${n++}`),
      nextRingId: () => asRingId(`nr-${n++}`),
    };
    const r = buildMergeProposal({
      features,
      vertices: createVertexStore(verticesAtYear(root, AT)),
      targetIds: [asFeatureId('A'), asFeatureId('B')],
      parentDecision: parentExisting(asFeatureId('P')),
      propertyDecision: propertyInherit(asFeatureId('A')),
      ids,
    });
    expect(r.status).toBe(MERGE_STATUS.Proposal);
    if (r.status !== MERGE_STATUS.Proposal) return;
    const resultId = r.proposal.resultFeatureId;
    const next = applyMergeProposal(root, toMergeEditProposal(r.proposal, timePointYear(AT)), calendar);

    expect(parentAt(next, resultId, AT)).toBe(asFeatureId('P'));
    expect(parentAt(next, resultId, PARENT_END)).toBeUndefined();
    expect(parentAt(next, resultId, 3700)).toBeUndefined();
    expect(startsOf(next, resultId)).not.toContain(PARENT_END);
    const report = checkConsistency(next, calendar);
    expect(report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });
});

// 親が途切れて再び現れる形（審査の 2 回目の指摘）。「○年に終わったことにする」の既存の動きは
// 「再び現れた年からは下位領域は元の所属に戻る（子の居ない殻を作らない）」なので、ここも
// 居ない区間 [3600, 3700) だけ最上位にし、3700 年からは親へ戻る。親が祖父の下に居ても、再び現れた年の
// 親の子の並びに移した地物が載っていなければならない（載らないと読み込みの検査が「子の並びの食い違い」と言う）。
describe('親が途切れて再び現れ、しかも親が祖父の下に居る', () => {
  it('所属変更: 居ない区間だけ最上位、再び現れた年からは親へ戻り、親の子の並びにも載る', () => {
    const root = projectWithNestedParent();
    const features = featuresAtYear(root, AT);
    const r = buildAffiliationProposal(features, asFeatureId('A'), parentExisting(asFeatureId('P')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAtYear(root, AT)),
    });
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    const next = applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(AT)), calendar);

    expect(parentAt(next, asFeatureId('A'), AT)).toBe(asFeatureId('P'));
    expect(parentAt(next, asFeatureId('A'), PARENT_END)).toBeUndefined();
    expect(parentAt(next, asFeatureId('A'), REAPPEAR)).toBe(asFeatureId('P'));
    expect(startsOf(next, asFeatureId('A')).filter((y) => y === PARENT_END || y === REAPPEAR)).toEqual([]);
    expect(childIdsAt(next, asFeatureId('P'), AT)).toContain(asFeatureId('A'));
    expect(childIdsAt(next, asFeatureId('P'), REAPPEAR)).toContain(asFeatureId('A'));
    expect(childIdsAt(next, asFeatureId('P'), REAPPEAR)).toContain(asFeatureId('C'));
    // 祖父の子の並びは変わらない。
    expect(childIdsAt(next, asFeatureId('G'), REAPPEAR)).toEqual([asFeatureId('P')]);

    const report = checkConsistency(next, calendar);
    expect(report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });

  it('結ぶ: 結んだ地物も、居ない区間だけ最上位で、再び現れた年の親の子の並びに載る', () => {
    const root = projectWithNestedParent();
    const features = featuresAtYear(root, AT);
    let n = 0;
    const ids = {
      nextFeatureId: () => asFeatureId(`nf-${n++}`),
      nextVertexId: () => asVertexId(`nv-${n++}`),
      nextRingId: () => asRingId(`nr-${n++}`),
    };
    const r = buildMergeProposal({
      features,
      vertices: createVertexStore(verticesAtYear(root, AT)),
      targetIds: [asFeatureId('A'), asFeatureId('B')],
      parentDecision: parentExisting(asFeatureId('P')),
      propertyDecision: propertyInherit(asFeatureId('A')),
      ids,
    });
    expect(r.status).toBe(MERGE_STATUS.Proposal);
    if (r.status !== MERGE_STATUS.Proposal) return;
    const resultId = r.proposal.resultFeatureId;
    const next = applyMergeProposal(root, toMergeEditProposal(r.proposal, timePointYear(AT)), calendar);

    expect(parentAt(next, resultId, AT)).toBe(asFeatureId('P'));
    expect(parentAt(next, resultId, PARENT_END)).toBeUndefined();
    expect(parentAt(next, resultId, REAPPEAR)).toBe(asFeatureId('P'));
    expect(startsOf(next, resultId).filter((y) => y === PARENT_END || y === REAPPEAR)).toEqual([]);
    expect(childIdsAt(next, asFeatureId('P'), REAPPEAR)).toContain(resultId);
    const report = checkConsistency(next, calendar);
    expect(report.inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });
});

// 上位領域が存在しない年に、その下位領域どうしを結ぶ（B191 の計画の段階 3 の単体 6。B243 と同じ型の食い違いが
// 新しく届かないかの見張り）。P は [3400, 3600) と [3700, 無期限)、下位領域 X・Y・C は 3400 年から無期限で P を指す。
// P の居ない 3650 年に X と Y を結ぶ（上位領域なし）。
describe('上位領域が存在しない年に、その下位領域どうしを結ぶ（B191）', () => {
  it('P が戻る年の下位領域の一覧には結んで消えた X・Y が載らず、C だけが載る。検査は何も言わない', () => {
    const x = square('X', 0, 'P');
    const y = square('Y', 10, 'P', [x]);
    const c = square('C', 40, 'P');
    const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color, [
      asFeatureId('X'),
      asFeatureId('Y'),
      asFeatureId('C'),
    ]);
    const base = project();
    const root: DomainProject = {
      ...base,
      histories: [
        {
          featureId: asFeatureId('P'),
          series: {
            entries: [
              createAnchorEntry(createAnchor(asAnchorId('P-a'), createAnchorSnapshot([p], createVertexStore([]))), timePointYear(3400), timePointYear(PARENT_END)),
              createAnchorEntry(createAnchor(asAnchorId('P-b'), createAnchorSnapshot([p], createVertexStore([]))), timePointYear(REAPPEAR), null),
            ],
          },
        },
        history('X', [x.feature], x.vertices, 3400, null),
        history('Y', [y.feature], y.vertices, 3400, null),
        history('C', [c.feature], c.vertices, 3400, null),
      ],
    };
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const at = 3650;
    let n = 0;
    const r = buildMergeProposal({
      features: featuresAtYear(root, at),
      vertices: createVertexStore(verticesAtYear(root, at)),
      targetIds: [asFeatureId('X'), asFeatureId('Y')],
      parentDecision: parentNone,
      propertyDecision: propertyInherit(asFeatureId('X')),
      ids: {
        nextFeatureId: () => asFeatureId(`nf-${n++}`),
        nextVertexId: () => asVertexId(`nv-${n++}`),
        nextRingId: () => asRingId(`nr-${n++}`),
      },
    });
    expect(r.status).toBe(MERGE_STATUS.Proposal);
    if (r.status !== MERGE_STATUS.Proposal) return;
    const next = applyMergeProposal(root, toMergeEditProposal(r.proposal, timePointYear(at)), calendar);
    expect(childIdsAt(next, asFeatureId('P'), REAPPEAR)).toEqual([asFeatureId('C')]);
    expect(childIdsAt(next, asFeatureId('P'), 3500)).toEqual([asFeatureId('X'), asFeatureId('Y'), asFeatureId('C')]);
    expect(parentAt(next, r.proposal.resultFeatureId, REAPPEAR)).toBeUndefined();
    expect(checkConsistency(next, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });
});

// 押す前の板の予告（B146）。予告の年は確定と同じ計算から取り、確定した結果と食い違わない。
describe('親が後の年に居なくなる予告（B146）', () => {
  it('所属変更: 予告の年は、確定後に A が最上位になる最初の年と同じ（再び現れなければ null）', () => {
    const root = project();
    const absence = upcomingParentAbsence(
      root.histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar,
    );
    expect(absence?.from.year).toBe(PARENT_END);
    expect(absence?.reappearsAt).toBeNull();
  });

  it('結ぶ: 結果地物がその後も続くなら、同じ年を言う', () => {
    const root = project();
    const absence = parentAbsenceWithin(existenceIndexOf(root.histories, calendar), asFeatureId('P'), [
      { start: timePointYear(AT), end: null },
    ]);
    expect(absence?.from.year).toBe(PARENT_END);
  });

  it('途切れて再び現れる親は、居ない区間の始まりと再び現れる年を言う', () => {
    const root = projectWithNestedParent();
    const absence = upcomingParentAbsence(
      root.histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar,
    );
    expect(absence?.from.year).toBe(PARENT_END);
    expect(absence?.reappearsAt?.year).toBe(REAPPEAR);
  });

  it('移される側が親より先に終わるなら、親が居なくなっても予告しない', () => {
    const root = project();
    const a = square('A', 0);
    const ended: DomainProject = {
      ...root,
      histories: root.histories.map((h) =>
        h.featureId === asFeatureId('A') ? history('A', [a.feature], a.vertices, 3000, 3550) : h,
      ),
    };
    expect(
      upcomingParentAbsence(ended.histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar),
    ).toBeNull();
  });

  it('移される側が親より後に終わり、親が再び現れないなら、再び現れるとは言わない（対象の終わりを親の再登場にしない）', () => {
    const root = project();
    const a = square('A', 0);
    const histories = root.histories.map((h) =>
      h.featureId === asFeatureId('A') ? history('A', [a.feature], a.vertices, 3000, 3700) : h,
    );
    const absence = upcomingParentAbsence(histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar);
    expect(absence?.from.year).toBe(PARENT_END);
    expect(absence?.reappearsAt).toBeNull();
  });

  it('移される側に次の記録（別の親 Q）があるなら、今回の変更が効く区間（その記録まで）だけで数える', () => {
    const root = project();
    const a = square('A', 0);
    const aQ = square('A', 0, 'Q');
    const first = history('A', [a.feature], a.vertices, 3000, null).series.entries[0]!;
    const later = createAnchorEntry(
      createAnchor(asAnchorId('A-anc-later'), createAnchorSnapshot([aQ.feature], createVertexStore(aQ.vertices))),
      timePointYear(3550),
      null,
    );
    const histories = root.histories.map((h) =>
      h.featureId === asFeatureId('A') ? { featureId: h.featureId, series: { entries: [first, later] } } : h,
    );
    // 3500 年の変更は 3550 年の記録までしか効かない。P が居なくなる 3600 年には届かない。
    expect(
      upcomingParentAbsence(histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar),
    ).toBeNull();
    // 3550 年より後の記録の無い所（3560 年の変更）なら 3600 年の予告が出る。
    expect(
      upcomingParentAbsence(histories, asFeatureId('P'), timePointYear(3560), [asFeatureId('A')], calendar)?.from.year,
    ).toBe(PARENT_END);
  });

  it('引き継ぎが止まった後の記録が行き先を指していても、その記録の年から親が居ないとは言わない（B438）', () => {
    const root = project();
    const a = square('A', 0);
    const aQ = square('A', 0, 'Q');
    const aP = square('A', 0, 'P');
    const entryOf = (tag: string, made: ReturnType<typeof square>, year: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(tag), createAnchorSnapshot([made.feature], createVertexStore(made.vertices))),
        timePointYear(year),
        null,
      );
    const histories = root.histories.map((h) =>
      h.featureId === asFeatureId('A')
        ? {
            featureId: h.featureId,
            series: {
              entries: [
                entryOf('A-anc-first', a, 3000),
                // 3550 年の記録で所属が Q に変わるので、3500 年の変更の引き継ぎはここで止まる。
                entryOf('A-anc-q', aQ, 3550),
                // 3650 年の記録は元から P を指すが、P は 3600 年で終わっている。
                // この記録は今回の確定で触らないので、3650 年から最上位になるとは言わない。
                entryOf('A-anc-p', aP, 3650),
              ],
            },
          }
        : h,
    );
    expect(
      upcomingParentAbsence(histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar),
    ).toBeNull();
  });

  it('親が居ない区間が引き継ぎの止まる年より前に始まるなら、再び現れる年は止まった後でも言う（B438）', () => {
    const root = projectWithNestedParent();
    const a = square('A', 0);
    const aP = square('A', 0, 'P');
    const entryOf = (tag: string, made: ReturnType<typeof square>, year: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(tag), createAnchorSnapshot([made.feature], createVertexStore(made.vertices))),
        timePointYear(year),
        null,
      );
    const histories = root.histories.map((h) =>
      h.featureId === asFeatureId('A')
        ? {
            featureId: h.featureId,
            series: {
              entries: [
                entryOf('A-anc-first', a, 3000),
                // 3650 年の記録は元から P を指す。3500 年の変更の引き継ぎはここで止まるが、
                // P が居ない区間（3600〜3700 年）は止まる年より前に始まっている。
                entryOf('A-anc-p', aP, 3650),
              ],
            },
          }
        : h,
    );
    const absence = upcomingParentAbsence(
      histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar,
    );
    expect(absence?.from.year).toBe(PARENT_END);
    expect(absence?.reappearsAt?.year).toBe(REAPPEAR);
  });

  it('親が居ない区間が引き継ぎの止まる年ちょうどに始まるなら言わない（B438）', () => {
    const root = project();
    const a = square('A', 0);
    const aP = square('A', 0, 'P');
    const entryOf = (tag: string, made: ReturnType<typeof square>, year: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(tag), createAnchorSnapshot([made.feature], createVertexStore(made.vertices))),
        timePointYear(year),
        null,
      );
    const histories = root.histories.map((h) =>
      h.featureId === asFeatureId('A')
        ? {
            featureId: h.featureId,
            series: {
              entries: [
                entryOf('A-anc-first', a, 3000),
                // P が終わる 3600 年の記録が元から P を指す。3500 年の変更の
                // 引き継ぎはこの記録で止まるので、3600 年から最上位になるとは言わない。
                entryOf('A-anc-p', aP, PARENT_END),
              ],
            },
          }
        : h,
    );
    expect(
      upcomingParentAbsence(histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar),
    ).toBeNull();
  });

  it('止まった後の記録で始まる居ない区間の終わりを、再び現れる年とは言わない（B438）', () => {
    const root = projectWithNestedParent();
    const a = square('A', 0);
    const aQ = square('A', 0, 'Q');
    const aP = square('A', 0, 'P');
    const b = square('B', 10);
    const entryOf = (tag: string, made: ReturnType<typeof square>, year: number) =>
      createAnchorEntry(
        createAnchor(asAnchorId(tag), createAnchorSnapshot([made.feature], createVertexStore(made.vertices))),
        timePointYear(year),
        null,
      );
    const histories = root.histories.map((h) => {
      if (h.featureId === asFeatureId('A')) {
        return {
          featureId: h.featureId,
          series: {
            entries: [
              entryOf('A-anc-first', a, 3000),
              // 3550 年の記録で引き継ぎが止まり、3650 年の記録が元から P を指す。
              // P は 3600〜3700 年に居ないので、A は 3650〜3700 年に最上位と読むが、
              // その区間は確定で触らない記録のものである。
              entryOf('A-anc-q', aQ, 3550),
              entryOf('A-anc-p', aP, 3650),
            ],
          },
        };
      }
      // B は 3650 年で終わる。3500 年に A・B を P の下へ移すと、B の側で
      // 「P は 3600 年から居なくなる」だけが出て、再び現れる年は出ない。
      if (h.featureId === asFeatureId('B')) return history('B', [b.feature], b.vertices, 3000, 3650);
      return h;
    });
    const absence = upcomingParentAbsence(
      histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A'), asFeatureId('B')], calendar,
    );
    expect(absence?.from.year).toBe(PARENT_END);
    expect(absence?.reappearsAt).toBeNull();
  });

  it('親がずっと居るなら null', () => {
    const root = project();
    expect(
      upcomingParentAbsence(root.histories, asFeatureId('B'), timePointYear(AT), [asFeatureId('A')], calendar),
    ).toBeNull();
  });
});

// 問 2 の段 Q2-2: 予告は「移した後に親が存在するか」で数える。確定の前の記録の「親が存在する区間」をそのまま引くと、
// 下位領域が 1 つも存在しない年の集約地物（歴史の錨は続いている）へ移すとき、移した地物が支えて存在するようになる年を
// 「居なくなる」と言ってしまう。確定した後の記録を、地図と同じ読み取りで読んで突き合わせる。
describe('親が後の年に居なくなる予告は、移した後の親の存在で数える（問 2 の段 Q2-2）', () => {
  /** 地図と同じ読み取り（存在する地物の断面）で、その年の実効の上位領域を読む。 */
  function shownParentAt(root: DomainProject, id: FeatureId, year: number): FeatureId | undefined | 'absent' {
    const slice = existingSliceAt(root.histories, timePointYear(year), calendar).features;
    const f = slice.find((x) => x.id === id);
    return f === undefined ? 'absent' : effectiveParentId(f, new Set(slice.map((x) => x.id)));
  }
  const existsText = (root: DomainProject, id: string): string =>
    existenceIntervals(existenceIndexOf(root.histories, calendar), asFeatureId(id))
      .map((iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`)
      .join(',');

  function moveAUnderP(root: DomainProject): DomainProject {
    const r = buildAffiliationProposal(featuresAtYear(root, AT), asFeatureId('A'), parentExisting(asFeatureId('P')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAtYear(root, AT)),
    });
    if (r.status !== 'proposal') throw new Error(`rejected: ${r.status}`);
    return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(AT)), calendar);
  }

  /** P の歴史の錨は 3400 年から終わりなし。ただ 1 つの下位領域 C は `cEnd` で終わる（P の歴史の錨は切っていない）。 */
  function uncutParent(cEnd: number | null): DomainProject {
    const root = project();
    const c = square('C', 40, 'P');
    const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color, [c.feature.id]);
    return {
      ...root,
      histories: root.histories.map((h) =>
        h.featureId === asFeatureId('P')
          ? history('P', [p], [], 3400, null)
          : h.featureId === asFeatureId('C')
            ? history('C', [c.feature], c.vertices, 3400, cEnd)
            : h,
      ),
    };
  }

  it('下位領域が 3600 年に全部終わる親（歴史の錨は続く）へ移すと、移した地物が親を支えるので、予告しない', () => {
    const root = uncutParent(PARENT_END);
    // 確定の前、P は 3600 年から存在しない（下位領域が無い）。
    expect(existsText(root, 'P')).toBe(`3400-${String(PARENT_END)}`);
    expect(upcomingParentAbsence(root.histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar)).toBeNull();
    expect(
      parentAbsenceWithin(existenceIndexOf(root.histories, calendar), asFeatureId('P'), [
        { start: timePointYear(AT), end: null },
      ]),
    ).toBeNull();
    // 確定した後の記録: P は存在し続け、A は 3600 年より後も P の下。
    const next = moveAUnderP(root);
    expect(existsText(next, 'P')).toBe('3400-');
    expect(shownParentAt(next, asFeatureId('A'), PARENT_END)).toBe(asFeatureId('P'));
    expect(shownParentAt(next, asFeatureId('A'), 3700)).toBe(asFeatureId('P'));
  });

  it('親の歴史の錨が 3600 年で終わるなら、今までどおり 3600 年を言い、確定した後も A はその年から最上位', () => {
    const root = project();
    expect(
      upcomingParentAbsence(root.histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar)?.from.year,
    ).toBe(PARENT_END);
    const next = moveAUnderP(root);
    expect(shownParentAt(next, asFeatureId('A'), PARENT_END - 1)).toBe(asFeatureId('P'));
    expect(shownParentAt(next, asFeatureId('A'), PARENT_END)).toBeUndefined();
  });

  it('移す地物が先に終わり、その後は親に下位領域が無くても、予告しない（最上位になる相手が居ない）', () => {
    const root = uncutParent(PARENT_END);
    const a = square('A', 0);
    const histories = root.histories.map((h) =>
      h.featureId === asFeatureId('A') ? history('A', [a.feature], a.vertices, 3000, 3550) : h,
    );
    expect(upcomingParentAbsence(histories, asFeatureId('P'), timePointYear(AT), [asFeatureId('A')], calendar)).toBeNull();
  });
});
