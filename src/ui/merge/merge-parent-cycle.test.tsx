// 結合の結果地物を既にある上位領域の下に置くと、後の年に所属が輪になる置き場への確定を断る（B217。所有者の答え: 案 A）。
//
// 連合 A（国 X ＞ 州 Y ＞ 郡 Y1）と連合 G（国 G1）を 3200 年に結合し、結果地物 R を国 D（郡 D1）の下に置く。D は
// 3400 年から州 Y の下位領域になる記録を持つので、確定すると 3400 年に D → Y → X → R → D の輪になる。直す前は、
// この輪のまま確定できていた。所属変更フローは、行き先が移す地物の下に居る年を含む記録で引き継ぎを止める
// （`affiliation/parent-carry.ts`）が、結合の結果地物は確定の年から果てまで続く新しい系列なので、止める所が無い。
//
// 確定は画面と同じ道（その年の地物から提案 `buildMergeProposal` → 本物の束ね `createLiveMergeBinding`）を通す。
//
//   npx vitest run src/ui/merge/merge-parent-cycle.test.tsx

import { describe, expect, it, vi } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { CREATE_TERMINAL, parentCreateWithTerminal, parentExisting, type ParentDecision } from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS, REJECTION_KIND, type ProcessResult } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../../domain/ids';
import {
  allowedMergeParentCandidates,
  buildMergeProposal,
  MERGE_STATUS,
  msgMergeParentCycle,
  toMergeEditProposal,
} from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { MSG_AFFILIATION_CYCLE } from '../../domain/affiliation/messages';
import { checkConsistency, serialize, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import * as materialization from '../../domain/promotion/materialize-over-time';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../../domain/time/time-point';
import { type Vertex } from '../../domain/vertex';
import { createLiveMergeBinding } from '../consistency-binding';
import { featuresAt, recordedFeaturesAt, verticesAt } from '../live-lookup';
import { formatTimePoint } from '../timeline/time-display';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

type Record = readonly [number, Feature, readonly Vertex[]];

function own(id: string, records: readonly Record[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, feature, vertices], i) => {
        const next = records[i + 1];
        return createAnchorEntry(
          anchorOf(`anc-${id}-${String(start)}`, [feature], vertices),
          Y(start),
          next === undefined ? null : Y(next[0]),
        );
      }),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

const y1 = leafTile('Y1', 0, 0, 10, 10, 'Y');
const g1 = leafTile('G1', 10, 0, 10, 10, 'G', [y1]);
const d1 = leafTile('D1', 30, 0, 10, 10, 'D');
const h1 = leafTile('H1', 50, 0, 10, 10, 'H');

/**
 * 連合 A ＞ 国 X ＞ 州 Y ＞ 郡 Y1、連合 G ＞ 国 G1、国 D ＞ 郡 D1、連合 H ＞ 郡 H1。`dUnder` の年から、D は
 * `dParent` の下位領域になる（`dLeaves` があれば、その年から D は最上位に戻る）。
 */
function world(dUnder: number, dParent: 'Y' | 'H', dLeaves?: number): DomainProject {
  const dRecords: Record[] = [
    [0, aggregate('D', ['D1']), []],
    [dUnder, aggregate('D', ['D1'], dParent), []],
    ...(dLeaves === undefined ? [] : ([[dLeaves, aggregate('D', ['D1']), []]] as const)),
  ];
  const parentRecords = (id: 'Y' | 'H', children: readonly string[], parent?: string): Record[] => [
    [0, aggregate(id, children, parent), []],
    [dUnder, aggregate(id, [...children, 'D'], parent), []],
    ...(dLeaves === undefined ? [] : ([[dLeaves, aggregate(id, children, parent), []]] as const)),
  ];
  return project([
    own('A', [[0, aggregate('A', ['X']), []]]),
    own('X', [[0, aggregate('X', ['Y'], 'A'), []]]),
    dParent === 'Y' ? own('Y', parentRecords('Y', ['Y1'], 'X')) : own('Y', [[0, aggregate('Y', ['Y1'], 'X'), []]]),
    own('Y1', [[0, y1.feature, y1.vertices]]),
    own('G', [[0, aggregate('G', ['G1']), []]]),
    own('G1', [[0, g1.feature, g1.vertices]]),
    own('D', dRecords),
    own('D1', [[0, d1.feature, d1.vertices]]),
    dParent === 'H' ? own('H', parentRecords('H', ['H1'])) : own('H', [[0, aggregate('H', ['H1']), []]]),
    own('H1', [[0, h1.feature, h1.vertices]]),
  ]);
}

/** `year` 年に連合 A と連合 G を結合し、結果地物を `decision` に置く確定を、画面と同じ道で走らせる。 */
/** 3200 年に連合 A と連合 G を結合する提案（`decision` に置く）。 */
function proposeAG(root: DomainProject, year: number, decision: ParentDecision, ids: ShapeToolIdPorts) {
  return buildMergeProposal({
    features: featuresAt(root, Y(year)),
    vertices: verticesAt(root, Y(year)),
    targetIds: [fid('A'), fid('G')],
    parentDecision: decision,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('R', 0, 1), color: y1.feature.color },
    },
    ids,
  });
}

function mergeAG(root: DomainProject, year: number, decision: ParentDecision): ProcessResult<DomainProject> {
  let n = 0;
  const ids: ShapeToolIdPorts = {
    nextFeatureId: () => asFeatureId(`R${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
  const merge = proposeAG(root, year, decision, ids);
  if (merge.status !== MERGE_STATUS.Proposal) throw new Error(`結合の提案が断られた: ${JSON.stringify(merge)}`);
  return createLiveMergeBinding({
    getRoot: () => root,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  }).startProcess(toMergeEditProposal(merge.proposal, Y(year)));
}

/** `year` 年に `id` から上位領域を辿った列（輪になれば、2 度目に出た所で止める）。 */
function chainAt(root: DomainProject, id: string, year: number): string[] {
  const byId = new Map(featuresAt(root, Y(year)).map((f) => [String(f.id), f]));
  const out = [id];
  let parent = byId.get(id)?.parentId;
  while (parent !== undefined) {
    out.push(String(parent));
    if (out.indexOf(String(parent)) !== out.length - 1) break;
    parent = byId.get(String(parent))?.parentId;
  }
  return out;
}

function expectCycleRefusal(result: ProcessResult<DomainProject>, year: number, parentName: string): void {
  expect(result.status).toBe(PROCESS_STATUS.Rejected);
  if (result.status !== PROCESS_STATUS.Rejected) return;
  expect(result.kind).toBe(REJECTION_KIND.ConstraintViolation);
  expect(result.message).toBe(msgMergeParentCycle(formatTimePoint(Y(year)), parentName));
}

describe('結合: 結果地物を置くと後の年に所属が輪になる上位領域への確定を断る（B217）', () => {
  it('3200 年に連合 A と連合 G を結合して国 D の下に置くと、3400 年に D → Y → X → R → D の輪になるので断る', () => {
    const base = world(3400, 'Y');
    const direct = leafTile('J1', 70, 0, 10, 10, 'J');
    const member = leafTile('J2', 90, 0, 10, 10, 'J');
    // 3500 年までは J が存在しないので、J1 の記録はあっても地物と頂点は提案に入らない。
    const root = project([
      ...base.histories,
      own('J', [[3500, aggregate('J', ['J1', 'J2']), []]]),
      own('J1', [[0, { ...direct.feature, directDomain: true }, direct.vertices]]),
      own('J2', [[3500, member.feature, member.vertices]]),
    ]);
    const viewed = Y(3200);
    expect(recordedFeaturesAt(root, viewed).map((f) => f.id)).toContain(fid('J1'));
    expect(featuresAt(root, viewed).map((f) => f.id)).not.toContain(fid('J1'));
    expect(verticesAt(root, viewed).byId.has(direct.vertices[0]!.id)).toBe(false);
    expect(featuresAt(root, Y(3500)).map((f) => f.id)).toContain(fid('J1'));
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    // 確定の年には D は A の下に居ないので、置き場の候補には出る（候補を絞るのは確定の年の切り口だけ）。
    expect(allowedMergeParentCandidates(featuresAt(root, Y(3200)), [fid('A'), fid('G')]).map((c) => String(c.featureId))).toContain('D');
    // D は 3400 年から、結合する連合 A の下（州 Y の下位領域）に入る。
    expect(chainAt(root, 'D', 3200)).toEqual(['D']);
    expect(chainAt(root, 'D', 3400)).toEqual(['D', 'Y', 'X', 'A']);
    // 直す前は確定して、3400 年に D → Y → X → R1 → D の輪になっていた。
    const result = mergeAG(root, 3200, parentExisting(fid('D')));
    expectCycleRefusal(result, 3400, 'agg-D');
    // 画面の文は用語集の語だけで言う（「輪」「循環参照」は使わない）。
    expect(result.status === PROCESS_STATUS.Rejected ? result.message : null).toBe(
      '結合後の地物を「agg-D」の下位領域にすると、3400年に「agg-D」が結合後の地物の下位領域の下に入るため設定できません。別の上位領域を選んでください。',
    );
  });

  it('確定の年に名前が無く、輪になる年に名前がある置き場は id で言う（後の年の名前へ進まない。B432）', () => {
    const base = world(3400, 'Y');
    const nameless = (f: Feature): Feature => ({ ...f, attributes: { ...f.attributes, name: '' } });
    const root = project(
      base.histories.map((h) =>
        h.featureId !== fid('D')
          ? h
          : own('D', [
              [0, nameless(aggregate('D', ['D1'])), []],
              [3400, aggregate('D', ['D1'], 'Y'), []],
            ]),
      ),
    );
    expectCycleRefusal(mergeAG(root, 3200, parentExisting(fid('D'))), 3400, 'D');
  });

  it('新しい上位領域を作って国 D の下に置いても、3400 年に輪になるので断る', () => {
    const root = world(3400, 'Y');
    const decision = parentCreateWithTerminal({ name: '新連合' }, { kind: CREATE_TERMINAL.ExistingTop, topId: fid('D') });
    expectCycleRefusal(mergeAG(root, 3200, decision), 3400, 'agg-D');
  });

  it('輪になる年が確定の年そのもの（D が 3200 年から Y の下）なら、置き場の候補に出ず、直接渡しても提案の段で断る', () => {
    const root = world(3200, 'Y');
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    expect(allowedMergeParentCandidates(featuresAt(root, Y(3200)), [fid('A'), fid('G')]).map((c) => String(c.featureId))).not.toContain('D');
    // 候補と同じ述語（所属変更の候補の述語。B249）で、提案の組み立てが断る。
    const ids: ShapeToolIdPorts = {
      nextFeatureId: () => asFeatureId('R1'),
      nextVertexId: () => asVertexId('mv-1'),
      nextRingId: () => asRingId('mr-1'),
    };
    const merge = proposeAG(root, 3200, parentExisting(fid('D')), ids);
    expect(merge.status).toBe(MERGE_STATUS.Rejected);
    expect(merge.status === MERGE_STATUS.Rejected ? [merge.kind, merge.message] : null).toEqual([
      'parent',
      MSG_AFFILIATION_CYCLE,
    ]);
  });

  it('D が Y の下に居たのが確定の年より前だけなら、断らない', () => {
    const root = world(2000, 'Y', 3100);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const result = mergeAG(root, 3200, parentExisting(fid('D')));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
  });

  it('D の後の年の記録が R の下に入らない上位領域（連合 H）を指すなら、断らない', () => {
    const root = world(3400, 'H');
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const result = mergeAG(root, 3200, parentExisting(fid('D')));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
    const r = featuresAt(result.state, Y(3400)).find((f) => String(f.parentId) === 'D' && String(f.id).startsWith('R'));
    expect(r).toBeDefined();
    expect(chainAt(result.state, String(r!.id), 3400)).toEqual([String(r!.id), 'D', 'H']);
  });
});

describe('B301: 末端地物を行き先にする結合', () => {
  const exact = timePointYearMonthDay(3400, 6, 17);
  function terminalWorld(parent: 'Y' | 'H', earlierFailure = false): DomainProject {
    const normal = world(3400, parent);
    const dBefore = leafTile('D', 30, 0, 10, 10);
    const dAfter = leafTile('D', 30, 0, 10, 10, parent);
    const histories = normal.histories.flatMap((h) => h.featureId === fid('D1') ? [] : h.featureId === fid('D')
      ? [own('D', [
        [0, dBefore.feature, dBefore.vertices],
        // 以前の形で止まった場合を検査する、頂点を失った防御用の入力。
        ...(earlierFailure ? [[3300, dBefore.feature, dBefore.vertices.slice(0, 3)] as const] : []),
        [3400, dAfter.feature, dAfter.vertices],
      ])] : [h]);
    return project(histories.map((h) => ({ ...h, series: { entries: h.series.entries.map((e) => ({
      ...e,
      start: e.start.year === 3400 ? exact : e.start,
      end: e.end?.year === 3400 ? exact : e.end,
    })) } })));
  }

  it('置き場が結果地物の下に入る日を言い、記録を変えない', () => {
    const root = terminalWorld('Y');
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    expect(allowedMergeParentCandidates(featuresAt(root, Y(3200)), [fid('A'), fid('G')]).map((c) => c.featureId)).toContain(fid('D'));
    const before = serialize(root);
    const result = mergeAG(root, 3200, parentExisting(fid('D')));
    expect(result).toMatchObject({
      status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation,
      message: msgMergeParentCycle(formatTimePoint(exact), 'leaf-D'),
    });
    expect(serialize(root)).toEqual(before);
  });

  it('末端の作り替えで止まった日より先に、集約地物として輪に入った最初の年を言う', () => {
    const changesBack = timePointYearMonthDay(3300, 6, 17);
    const before = leafTile('D', 30, 0, 10, 10);
    const after = leafTile('D', 30, 0, 10, 10, 'X');
    const baseline = world(3250, 'Y', 3300);
    const histories = baseline.histories.map((h) => {
      if (h.featureId === fid('D')) return own('D', [
        [0, before.feature, before.vertices],
        [3250, aggregate('D', ['D1'], 'Y'), []],
        [3300, after.feature, after.vertices],
      ]);
      if (h.featureId === fid('D1')) {
        const original = own('D1', [[3250, d1.feature, d1.vertices]]);
        const entry = original.series.entries[0]!;
        return { ...original, series: { entries: [{ ...entry, end: Y(3300) }] } };
      }
      if (h.featureId === fid('X')) return own('X', [
        [0, aggregate('X', ['Y'], 'A'), []],
        [3300, aggregate('X', ['Y', 'D'], 'A'), []],
      ]);
      return h;
    });
    const root = project(histories.map((h) => ({ ...h, series: { entries: h.series.entries.map((e) => ({
      ...e,
      start: e.start.year === 3300 ? changesBack : e.start,
      end: e.end?.year === 3300 ? changesBack : e.end,
    })) } })));
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    expect(chainAt(root, 'D', 3250)).toEqual(['D', 'Y', 'X', 'A']);
    expect(chainAt(root, 'D', 3301)).toEqual(['D', 'X', 'A']);
    const original = serialize(root);
    const watched = vi.spyOn(materialization, 'tryMaterializeDirectDomainOverTime');
    try {
      expectCycleRefusal(mergeAG(root, 3200, parentExisting(fid('D'))), 3250, 'leaf-D');
      expect(watched.mock.results).toContainEqual({
        type: 'return',
        value: expect.objectContaining({
          kind: 'failed', failure: expect.objectContaining({ at: changesBack, stage: 'area-mismatch' }),
        }),
      });
      expect(serialize(root)).toEqual(original);
    } finally {
      watched.mockRestore();
    }
  });

  it('同じ日に輪が無い面積の断りを、後の年の輪で言い換えない', () => {
    function stopAtAreaMismatch(root: DomainProject): ProcessResult<DomainProject> {
      // 面積の検算だけを差し替える。実際の結合が作った時系列・所属に対して、止まった日の判断をする。
      const leaf = leafTile('D', 30, 0, 10, 10).feature;
      if (!('shape' in leaf)) throw new Error('末端地物が必要');
      const stop = vi.spyOn(materialization, 'tryMaterializeDirectDomainOverTime')
        .mockReturnValueOnce({
          kind: 'failed',
          failure: { at: Y(3300), leaf, stage: 'area-mismatch' },
        });
      try {
        expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
        const original = serialize(root);
        const result = mergeAG(root, 3200, parentExisting(fid('D')));
        expect(stop.mock.calls[0]?.[1]).toBe(fid('D'));
        expect(serialize(root)).toEqual(original);
        return result;
      } finally {
        stop.mockRestore();
      }
    }
    const onlyGeometry = stopAtAreaMismatch(terminalWorld('H'));
    const withFutureCycle = stopAtAreaMismatch(terminalWorld('Y'));
    expect(onlyGeometry).toMatchObject({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation });
    if (onlyGeometry.status !== PROCESS_STATUS.Rejected) return;
    expect(onlyGeometry.message).toContain('3300年の「leaf-D」から下位領域の分を除いた直轄領を作成できなかった');
    expect(withFutureCycle).toEqual(onlyGeometry);
  });

  it('同じ末端地物でも後の所属が結果地物の下でなければ確定できる', () => {
    const root = terminalWorld('H');
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    expect(mergeAG(root, 3200, parentExisting(fid('D'))).status).toBe(PROCESS_STATUS.Committed);
  });

  it('B301: 結果地物の作り替え（手順 7b\'）で止まっても、置き場が結果地物の下に入る年があれば輪の案内を出す', () => {
    // B は 1000 年まで N の下、1000 年から C の下。0 年に C と D（末端どうし）を結合し、結果地物を B の下に置く。
    // 1000 年から B は結果地物の下へ移るので、結果地物 → B → 結果地物の輪になる。
    // 結果地物は 1000 年に下位領域 B を得るため集約地物へ作り替える段で止まるが、案内は形ではなく輪を言う。
    const bInN = leafTile('B', 30, 0, 10, 10, 'N');
    const bInC = leafTile('B', 30, 0, 10, 10, 'C');
    const cLeaf = leafTile('C', 0, 0, 10, 10);
    const cd = leafTile('CD', 0, 0, 10, 10, 'C');
    const dLeaf = leafTile('D', 10, 0, 10, 10, undefined, [cLeaf]);
    const root = project([
      own('N', [[0, aggregate('N', ['B']), []]]),
      own('B', [[0, bInN.feature, bInN.vertices], [1000, bInC.feature, bInC.vertices]]),
      own('C', [[0, cLeaf.feature, cLeaf.vertices], [1000, aggregate('C', ['CD', 'B']), []]]),
      own('CD', [[1000, { ...cd.feature, directDomain: true as const }, cd.vertices]]),
      own('D', [[0, dLeaf.feature, dLeaf.vertices]]),
    ]);
    // N は B が離れる 1000 年で終わる形にしておく（下位領域の居ない集約地物を残さない）。
    const nEntry = root.histories.find((h) => h.featureId === fid('N'))!.series.entries[0]!;
    const histories = root.histories.map((h) =>
      h.featureId === fid('N') ? { ...h, series: { entries: [{ ...nEntry, end: Y(1000) }] } } : h,
    );
    const before = project(histories);
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    let n = 0;
    const ids: ShapeToolIdPorts = {
      nextFeatureId: () => asFeatureId(`R${String((n += 1))}`),
      nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
      nextRingId: () => asRingId(`mr-${String((n += 1))}`),
    };
    const at = timePointYearMonthDay(0, 1, 2);
    const merge = buildMergeProposal({
      features: featuresAt(before, at),
      vertices: verticesAt(before, at),
      targetIds: [fid('C'), fid('D')],
      parentDecision: parentExisting(fid('B')),
      propertyDecision: {
        kind: PROPERTY_DECISION.New,
        properties: { attributes: createBasicAttributes('R', 0, 1), color: cLeaf.feature.color },
      },
      ids,
    });
    if (merge.status !== MERGE_STATUS.Proposal) throw new Error(`結合の提案が断られた: ${JSON.stringify(merge)}`);
    const original = serialize(before);
    const result = createLiveMergeBinding({
      getRoot: () => before,
      nextVertexId: ids.nextVertexId,
      nextRingId: ids.nextRingId,
    }).startProcess(toMergeEditProposal(merge.proposal, at));
    expect(result).toMatchObject({
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: msgMergeParentCycle(formatTimePoint(Y(1000)), 'leaf-B'),
    });
    expect(serialize(before)).toEqual(original);
  });

  it('別の日の形の問題は、その後に輪になる場合も形の断りを保つ', () => {
    const geometry = mergeAG(terminalWorld('H', true), 3200, parentExisting(fid('D')));
    const laterCycle = mergeAG(terminalWorld('Y', true), 3200, parentExisting(fid('D')));
    expect(geometry).toMatchObject({ status: PROCESS_STATUS.Rejected, kind: REJECTION_KIND.ConstraintViolation });
    if (geometry.status !== PROCESS_STATUS.Rejected) return;
    expect(geometry.message).toContain('3300年の「leaf-D」から下位領域の分を除いた直轄領を作成できなかった');
    expect(laterCycle).toEqual(geometry);
  });
});
