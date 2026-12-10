// 結ぶの確定で下位領域を全て失った上位領域は、所属変更と同じく、下位領域が居ない間だけ居なくなる。
//
// 連合 F の下に国 A、A の下に州 X、X の下に郡 X1。別に国 B（郡 C・C2）がある。3200 年に郡 X1 と郡 C を結び、
// 結果を B の下に置くと、州 X は下位領域を全て失う（A・F も、それで下位領域を全て失う）。直す前は、結ぶの
// 提案が消すのは結んだ 2 件だけで、州 X は下位領域が無いまま子の並びに X1 を載せて残り、読み込みの検査が
// 「下位領域の無い集約地物」「子の並びの食い違い」と言っていた。
//
// 確定は画面と同じ道（その年の地物から提案 `buildMergeProposal` → 本物の束ね `createLiveMergeBinding`）を通す。
//
//   npx vitest run src/ui/merge/merge-emptied-parent.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import {
  CREATE_TERMINAL,
  parentCreateWithTerminal,
  parentExisting,
  parentNone,
  type ParentDecision,
} from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { applyEditProposal } from '../../domain/editing/apply-proposal';
import type { Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import {
  buildMergeProposal,
  mergeGainingParentId,
  MERGE_STATUS,
  toMergeEditProposal,
  type MergeIdPorts,
  type MergeProposal,
} from '../../domain/merge/index';
import { MERGE_LATER_ANCHORS, PROPERTY_DECISION, type MergeLaterAnchors } from '../../domain/merge/decision';
import { checkConsistency, INCONSISTENCY, type DomainProject, type Inconsistency, type FeatureHistory } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveMergeBinding } from '../consistency-binding';
import { REPARENT_STRINGS } from '../reparent/strings';
import { mergeEmptiedNotice } from './merge-emptied-notice';

/** 置き場の検出（B58）を除く。上位領域の歴史の錨の中に下位領域を書いた形を題にしたテスト（材料がその形）だけが使う。 */
const besidesPlacement = (list: readonly Inconsistency[]): readonly Inconsistency[] =>
  list.filter((i) => i.kind !== INCONSISTENCY.RecordOutsideOwnSeries);

const calendar = getCalendar('gregorian');
const Y = timePointYear;

function own(id: string, records: ReadonlyArray<readonly [number, Feature, readonly Vertex[]]>): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, feature, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, [feature], vertices), Y(start), null),
      ),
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

const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
const c = leafTile('C', 10, 0, 10, 10, 'B', [x1]);
const c2 = leafTile('C2', 20, 0, 10, 10, 'B', [c]);
const y1 = leafTile('Y1', 10, 0, 10, 10, 'Y', [x1, c2]);

/** 連合 F ＞ 国 A ＞ 州 X ＞ 郡 X1 と、国 B（郡 C・C2）。`replace` は差し替える系列、`later` は足す系列。 */
function union(replace: readonly FeatureHistory[] = [], later: readonly FeatureHistory[] = []): DomainProject {
  const base = [
    own('F', [[0, aggregate('F', ['A']), []]]),
    own('A', [[0, aggregate('A', ['X'], 'F'), []]]),
    own('X', [[0, aggregate('X', ['X1'], 'A'), []]]),
    own('X1', [[0, x1.feature, x1.vertices]]),
    own('B', [[0, aggregate('B', ['C', 'C2']), []]]),
    own('C', [[0, c.feature, c.vertices]]),
    own('C2', [[0, c2.feature, c2.vertices]]),
  ];
  return project([
    ...base.map((h) => replace.find((r) => r.featureId === h.featureId) ?? h),
    ...later,
  ]);
}

/** 連合 F ＞ 国 A ＞ 州 X ＞ 郡 X1 と、国 B（郡 C2・州 Y ＞ 郡 Y1）。 */
function unionWithProvinceY(): DomainProject {
  return project([
    own('F', [[0, aggregate('F', ['A']), []]]),
    own('A', [[0, aggregate('A', ['X'], 'F'), []]]),
    own('X', [[0, aggregate('X', ['X1'], 'A'), []]]),
    own('X1', [[0, x1.feature, x1.vertices]]),
    own('B', [[0, aggregate('B', ['C2', 'Y']), []]]),
    own('Y', [[0, aggregate('Y', ['Y1'], 'B'), []]]),
    own('Y1', [[0, y1.feature, y1.vertices]]),
    own('C2', [[0, c2.feature, c2.vertices]]),
  ]);
}

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

/**
 * 3200 年に `targetIds`（既定は郡 X1 と郡 C）を結び、結果を `decision`（既定は国 B の下）に置いて確定した記録。
 * `laterAnchors` は結合で消える地物の後の年の錨の扱い（省略時は既定の「結合した年で終わらせる」）。
 */
function mergeAt3200(
  root: DomainProject,
  decision: ParentDecision = parentExisting(fid('B')),
  targetIds: readonly FeatureId[] = [fid('X1'), fid('C')],
  laterAnchors?: MergeLaterAnchors,
): DomainProject {
  return mergeAt(root, 3200, decision, targetIds, '', laterAnchors);
}

/** `year` 年に `targetIds` を結び、結果を `decision` に置いて確定した記録。作る id は `idPrefix` で始める。 */
function mergeAt(
  root: DomainProject,
  year: number,
  decision: ParentDecision,
  targetIds: readonly FeatureId[],
  idPrefix = '',
  laterAnchors?: MergeLaterAnchors,
): DomainProject {
  const { proposal, ids } = proposeAt(root, year, decision, targetIds, idPrefix, laterAnchors);
  const result = createLiveMergeBinding({
    getRoot: () => root,
    nextVertexId: ids.nextVertexId,
    nextRingId: ids.nextRingId,
  }).startProcess(toMergeEditProposal(proposal, Y(year)));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result)}`);
  return result.state;
}

/** `year` 年の結ぶの提案（画面と同じく、その年の地物から作る）。 */
function proposeAt(
  root: DomainProject,
  year: number,
  decision: ParentDecision,
  targetIds: readonly FeatureId[],
  idPrefix = '',
  laterAnchors?: MergeLaterAnchors,
): { readonly proposal: MergeProposal; readonly ids: MergeIdPorts } {
  let n = 0;
  const ids: MergeIdPorts = {
    nextFeatureId: () => asFeatureId(`${idPrefix}R${String((n += 1))}`),
    nextVertexId: () => asVertexId(`${idPrefix}mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`${idPrefix}mr-${String((n += 1))}`),
  };
  const merge = buildMergeProposal({
    features: featuresAt(root, year),
    vertices: createVertexStore(verticesAt(root, year)),
    targetIds,
    parentDecision: decision,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('R', 0, 1), color: x1.feature.color },
    },
    ids,
    ...(laterAnchors === undefined ? {} : { laterAnchors }),
  });
  if (merge.status !== MERGE_STATUS.Proposal) throw new Error(`結ぶの提案が断られた: ${JSON.stringify(merge)}`);
  return { proposal: merge.proposal, ids };
}

function byIdAt(root: DomainProject, year: number): Map<string, Feature> {
  return new Map(featuresAt(root, year).map((f) => [String(f.id), f]));
}

function presentAt(root: DomainProject, year: number, ids: readonly string[]): string[] {
  const at = byIdAt(root, year);
  return ids.filter((id) => at.has(id));
}

describe('結ぶ: 下位領域を全て失った上位領域は、下位領域が居ない間だけ居なくなる', () => {
  it('3200 年に郡 X1 と郡 C を結んで国 B の下に置くと、州 X・国 A・連合 F はその年から居なくなる', () => {
    const root = union();
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3200, ['X', 'A', 'F'])).toEqual([]);
    expect(presentAt(next, 3199, ['X', 'A', 'F'])).toEqual(['X', 'A', 'F']);
    // 3200 年より前の記録は元のまま（州 X の下に郡 X1）。
    expect(byIdAt(next, 3199).get('X1')?.parentId).toBe(fid('X'));
  });

  it('3400 年に別の郡 D が州 X の下に入る記録があれば、州 X・国 A・連合 F は 3400 年に戻る', () => {
    // 郡 D は 3400 年に現れて州 X の下に入る。州 X の 3400 年の記録は、X1 と D を下位領域に持つ。
    const d = leafTile('D', 0, 20, 10, 10, 'X');
    const root = union(
      [
        own('X', [
          [0, aggregate('X', ['X1'], 'A'), []],
          [3400, aggregate('X', ['D', 'X1'], 'A'), []],
        ]),
      ],
      [own('D', [[3400, d.feature, d.vertices]])],
    );
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root);
    // 州 X の 3400 年の記録は、結合で消える郡 X1 の元の上位領域の後の記録。X1 が居ない年の分を子の並びから外す（B243）。
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(childIdsAt(next, 'X', 3400)).toEqual(['D']);
    expect(presentAt(next, 3399, ['X', 'A', 'F'])).toEqual([]);
    const at3400 = byIdAt(next, 3400);
    expect(at3400.get('F')?.parentId).toBeUndefined();
    expect(at3400.get('A')?.parentId).toBe(fid('F'));
    expect(at3400.get('X')?.parentId).toBe(fid('A'));
    expect(at3400.get('D')?.parentId).toBe(fid('X'));
    expect(at3400.has('X1')).toBe(false);
  });

  it('結果を連合 F の下に置くと、F は結果を下位領域に持つので残り、州 X・国 A だけが居なくなる', () => {
    const next = mergeAt3200(union(), parentExisting(fid('F')));
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3200, ['X', 'A', 'F'])).toEqual(['F']);
    expect(byIdAt(next, 3200).get('R1')?.parentId).toBe(fid('F'));
  });

  it('郡 X1 に 3500 年の記録があっても、結合した年で終わらせるなら、州 X・国 A・連合 F は戻らない', () => {
    // 既定の「結合した年で終わらせる」（B218）では、X1 の 3500 年の記録も無くなる。
    // 3500 年の X1 は離れた所にあり、頂点も別（結果の地物と重ならない）。
    const elsewhere = leafTile('X1b', 0, 40, 10, 10, 'X');
    const x1Later: Feature = { ...elsewhere.feature, id: fid('X1') };
    const root = union([
      own('X1', [
        [0, x1.feature, x1.vertices],
        [3500, x1Later, elsewhere.vertices],
      ]),
    ]);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3500, ['X1', 'X', 'A', 'F'])).toEqual([]);
    expect(laterRecordsOf(next, 'X1', 3200)).toEqual([]);
  });

  it('郡 X1 に 3500 年の記録があり、後の年の錨の年から再び現れるなら、X1 はその年に州 X の下へ戻り、州 X・国 A・連合 F も戻る', () => {
    // 3500 年の X1 は離れた所にあり、頂点も別（結果の地物と重ならない）。
    const elsewhere = leafTile('X1b', 0, 40, 10, 10, 'X');
    const x1Later: Feature = { ...elsewhere.feature, id: fid('X1') };
    const root = union([
      own('X1', [
        [0, x1.feature, x1.vertices],
        [3500, x1Later, elsewhere.vertices],
      ]),
    ]);
    const next = mergeAt3200(root, parentExisting(fid('B')), [fid('X1'), fid('C')], MERGE_LATER_ANCHORS.Reappear);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3499, ['X1', 'X', 'A', 'F'])).toEqual([]);
    const at3500 = byIdAt(next, 3500);
    expect(at3500.get('X1')?.parentId).toBe(fid('X'));
    expect(at3500.get('X')?.parentId).toBe(fid('A'));
    expect(at3500.get('A')?.parentId).toBe(fid('F'));
    expect(at3500.has('F')).toBe(true);
  });

  it('郡 X1 が州 X の記録の中にある（自分の系列を持たない）形でも、3200 年より前の X と X1 は元のまま残る', () => {
    const xWithX1: FeatureHistory = {
      featureId: fid('X'),
      series: {
        entries: [
          createAnchorEntry(
            anchorOf('anc-X-0', [aggregate('X', ['X1'], 'A'), x1.feature], x1.vertices),
            Y(0),
            null,
          ),
        ],
      },
    };
    const root = project(union([xWithX1]).histories.filter((h) => h.featureId !== fid('X1')));
    expect(besidesPlacement(checkConsistency(root, calendar).inconsistencies)).toEqual([]);
    const next = mergeAt3200(root);
    expect(besidesPlacement(checkConsistency(next, calendar).inconsistencies)).toEqual([]);
    expect(presentAt(next, 3200, ['X', 'A', 'F', 'X1'])).toEqual([]);
    const at3199 = byIdAt(next, 3199);
    expect(at3199.get('X1')?.parentId).toBe(fid('X'));
    expect(at3199.get('X')?.parentId).toBe(fid('A'));
    expect(at3199.get('A')?.parentId).toBe(fid('F'));
  });

  it('集約地物どうしを結ぶ: 国 A のただ 1 つの下位領域の州 X と、国 B の州 Y を結ぶと、国 A と連合 F が居なくなる', () => {
    const root = unionWithProvinceY();
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentExisting(fid('B')), [fid('X'), fid('Y')]);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3200, ['X', 'Y', 'A', 'F'])).toEqual([]);
    const at3200 = byIdAt(next, 3200);
    expect(at3200.get('X1')?.parentId).toBe(at3200.get('Y1')?.parentId);
  });

  it('末端と集約地物を結ぶ: 州 X のただ 1 つの下位領域の郡 X1 と、国 B の州 Y を結ぶと、州 X・国 A・連合 F が居なくなる', () => {
    const next = mergeAt3200(unionWithProvinceY(), parentExisting(fid('B')), [fid('X1'), fid('Y')]);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3200, ['X', 'Y', 'A', 'F'])).toEqual([]);
    const at3200 = byIdAt(next, 3200);
    expect(at3200.get('X1')?.parentId).toBe(at3200.get('Y1')?.parentId);
  });
});

/** 終わりを書いた記録の並び（`end` が null なら次の記録の手前まで、最後なら無期限）。 */
function ownWithEnds(
  id: string,
  records: ReadonlyArray<readonly [number, number | null, Feature, readonly Vertex[]]>,
): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, end, feature, vertices]) =>
        createAnchorEntry(
          anchorOf(`anc-${id}-${String(start)}`, [feature], vertices),
          Y(start),
          end === null ? null : Y(end),
        ),
      ),
    },
  };
}

/**
 * 国 A（州 X・郡 A2）と国 Y（郡 D）。州 X の下に郡 X1 が居る。郡 D は 3400 年に終わり、同じ年に州 X が国 Y の
 * ただ 1 つの下位領域になる（州 X の 3400 年の記録は Y を指す）。`withX2` なら州 X の下に郡 X2 が 3300 年まで居る。
 */
function provinceMovesToY(withX2: boolean): DomainProject {
  const a2 = leafTile('A2', 0, 20, 10, 10, 'A');
  const x2 = leafTile('X2', 10, 20, 10, 10, 'X', [a2]);
  const d = leafTile('D', 10, 0, 10, 10, 'Y', [x1]);
  const xRecords: Array<readonly [number, number | null, Feature, readonly Vertex[]]> = withX2
    ? [
        [0, null, aggregate('X', ['X1', 'X2'], 'A'), []],
        [3300, null, aggregate('X', ['X1'], 'A'), []],
        [3400, null, aggregate('X', ['X1'], 'Y'), []],
      ]
    : [
        [0, null, aggregate('X', ['X1'], 'A'), []],
        [3400, null, aggregate('X', ['X1'], 'Y'), []],
      ];
  return project([
    ownWithEnds('A', [
      [0, null, aggregate('A', ['A2', 'X']), []],
      [3400, null, aggregate('A', ['A2']), []],
    ]),
    ownWithEnds('A2', [[0, null, a2.feature, a2.vertices]]),
    ownWithEnds('X', xRecords),
    ownWithEnds('X1', [[0, null, x1.feature, x1.vertices]]),
    ...(withX2 ? [ownWithEnds('X2', [[0, 3300, x2.feature, x2.vertices]])] : []),
    ownWithEnds('Y', [
      [0, null, aggregate('Y', ['D']), []],
      [3400, null, aggregate('Y', ['X']), []],
    ]),
    ownWithEnds('D', [[0, 3400, d.feature, d.vertices]]),
  ]);
}

/** `id` の系列の、`year` 年以降に始まる記録。 */
function laterRecordsOf(root: DomainProject, id: string, year: number) {
  const h = root.histories.find((x) => x.featureId === fid(id));
  return (h?.series.entries ?? []).filter((e) => e.start.year >= year);
}

/** 国 Y の、`year` 年以降に始まる記録。 */
function laterRecordsOfY(root: DomainProject, year: number) {
  return laterRecordsOf(root, 'Y', year);
}

describe('結合: 結合で消える集約地物の、下位領域の出入りだけで割られた後の錨は、後の年の錨に数えず一緒に終わる（B218・B246）', () => {
  // 国 Y の 3400 年の錨は、州 X が Y の下へ入ったので子の並びだけが変わった錨（中身は前の錨と同じ）。
  it('州 X に郡 X2 が 3300 年まで居る形: 郡 X1 と国 Y を結合すると、国 Y は 3200 年で終わり、州 X の 3400 年の記録は最上位になる', () => {
    const root = provinceMovesToY(true);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('Y')]);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(laterRecordsOfY(next, 3200)).toEqual([]);
    expect(presentAt(next, 3400, ['Y'])).toEqual([]);
  });

  it('州 X の下位領域が郡 X1 だけの形: 郡 X1 と国 Y を結合すると、国 Y は 3200 年で終わり、下位領域の無い州 X も居なくなる', () => {
    const root = provinceMovesToY(false);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('Y')]);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(laterRecordsOfY(next, 3200)).toEqual([]);
    expect(presentAt(next, 3400, ['Y', 'X'])).toEqual([]);
  });
});

/**
 * 国 P（州 X・郡 C・郡 E）。州 X のただ 1 つの下位領域は郡 X1 で、`dYear` 年（既定 3300 年）に郡 D が州 X の下に入る
 * （州 X のその年の記録は X1 と D を持つ）。国 P は 3400 年にも同じ下位領域の記録を持つ。X1 と C は隣り合い、E と D は
 * 離れている。
 */
function provinceReturnsUnderP(dYear = 3300): DomainProject {
  const cP = leafTile('C', 10, 0, 10, 10, 'P', [x1]);
  const e = leafTile('E', 0, 20, 10, 10, 'P');
  const d = leafTile('D', 0, 40, 10, 10, 'X');
  return project([
    ownWithEnds('P', [
      [0, null, aggregate('P', ['X', 'C', 'E']), []],
      [3400, null, aggregate('P', ['X', 'C', 'E']), []],
    ]),
    ownWithEnds('X', [
      [0, null, aggregate('X', ['X1'], 'P'), []],
      [dYear, null, aggregate('X', ['X1', 'D'], 'P'), []],
    ]),
    ownWithEnds('X1', [[0, null, x1.feature, x1.vertices]]),
    ownWithEnds('C', [[0, null, cP.feature, cP.vertices]]),
    ownWithEnds('E', [[0, null, e.feature, e.vertices]]),
    ownWithEnds('D', [[dYear, null, d.feature, d.vertices]]),
  ]);
}

/** `root` の `year` 年の、集約地物 `id` の子の並び（並びの順は問わないので並べ替える）。 */
function childIdsAt(root: DomainProject, id: string, year: number): string[] {
  const f = byIdAt(root, year).get(id);
  return f?.kind === 'aggregate' ? f.childIds.map(String).sort() : [];
}

describe('結ぶ: 居ない区間を切った上位領域の上位領域は、その区間の分だけ子の並びを揃える', () => {
  it('3200 年に郡 X1 と郡 C を結んで最上位に置くと、州 X は 3300 年まで居なくなり、国 P の 3400 年の記録は元のまま', () => {
    const root = provinceReturnsUnderP();
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('C')]);
    expect(presentAt(next, 3200, ['X'])).toEqual([]);
    expect(presentAt(next, 3299, ['X'])).toEqual([]);
    expect(byIdAt(next, 3300).get('X')?.parentId).toBe(fid('P'));
    // 州 X が居ない間は国 P の子の並びに載らず、戻った 3300 年から載る。
    expect(childIdsAt(next, 'P', 3200)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3300)).toEqual(['E', 'X']);
    // 国 P の 3400 年の記録は、結合で消える郡 C の元の上位領域の後の記録なので、C を外す（B243）。
    expect(childIdsAt(next, 'P', 3400)).toEqual(['E', 'X']);
    // 州 X の 3300 年の記録も、結合で消える郡 X1 の元の上位領域の後の記録なので、X1 を外す。
    expect(childIdsAt(next, 'X', 3300)).toEqual(['D']);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
  });

  it('郡 D が 3500 年に入るなら、国 P の 3400 年の記録からは郡 C も州 X も外れ、州 X は 3500 年に戻る', () => {
    const root = provinceReturnsUnderP(3500);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('C')]);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3499, ['X'])).toEqual([]);
    expect(childIdsAt(next, 'P', 3300)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3400)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3500)).toEqual(['E', 'X']);
  });

  it('上位領域自身も切られて先に戻るとき: 国 A が 3300 年に郡 G で戻り、州 X は 3400 年まで居ないなら、A の 3300 年の子の並びに X は載らない', () => {
    // 国 A ＞ 州 X ＞ 郡 X1 と、最上位の郡 C（X1 と隣り合う）。郡 G が 3300 年に A の下に入り、郡 D が 3400 年に X の
    // 下に入る。
    const cTop = leafTile('C', 10, 0, 10, 10, undefined, [x1]);
    const g = leafTile('G', 0, 20, 10, 10, 'A');
    const d = leafTile('D', 0, 40, 10, 10, 'X');
    const root = project([
      ownWithEnds('A', [
        [0, null, aggregate('A', ['X']), []],
        [3300, null, aggregate('A', ['X', 'G']), []],
      ]),
      ownWithEnds('X', [
        [0, null, aggregate('X', ['X1'], 'A'), []],
        [3400, null, aggregate('X', ['X1', 'D'], 'A'), []],
      ]),
      ownWithEnds('X1', [[0, null, x1.feature, x1.vertices]]),
      ownWithEnds('C', [[0, null, cTop.feature, cTop.vertices]]),
      ownWithEnds('G', [[3300, null, g.feature, g.vertices]]),
      ownWithEnds('D', [[3400, null, d.feature, d.vertices]]),
    ]);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('C')]);
    expect(presentAt(next, 3299, ['A', 'X'])).toEqual([]);
    expect(presentAt(next, 3300, ['A', 'X'])).toEqual(['A']);
    expect(childIdsAt(next, 'A', 3300)).toEqual(['G']);
    expect(childIdsAt(next, 'A', 3400)).toEqual(['G', 'X']);
    expect(byIdAt(next, 3400).get('X')?.parentId).toBe(fid('A'));
  });
});

describe('結ぶ: 結ぶ対象の元の上位領域は、確定の前にその年に効いていた記録の範囲だけ、結ぶ対象の出入りを揃える', () => {
  it('連合 F が 3400 年に戻るとき、F の記録に結んだ郡 C が載り直さない', () => {
    // 連合 F（国 A・郡 C）。国 A の下位領域は郡 G で、3300 年に最上位の州 X が A の下へ移り、G は 3300 年に終わる。
    // 州 X（郡 X1）には 3400 年に郡 D が入る。3200 年に X1 と C を結んで最上位に置くと、州 X は 3200〜3400 年、
    // 国 A と連合 F は 3300〜3400 年に居なくなる。F の 3400 年からの記録は、確定の前に 3200 年に効いていた記録
    // （A と C を下位領域に持つ）を区間で切った残りなので、C を外す。
    const cF = leafTile('C', 10, 0, 10, 10, 'F', [x1]);
    const g = leafTile('G', 0, 20, 10, 10, 'A');
    const d = leafTile('D', 0, 40, 10, 10, 'X');
    const x1Top = leafTile('X1', 0, 0, 10, 10, 'X');
    const root = project([
      ownWithEnds('F', [[0, null, aggregate('F', ['A', 'C']), []]]),
      ownWithEnds('A', [
        [0, null, aggregate('A', ['G'], 'F'), []],
        [3300, null, aggregate('A', ['X'], 'F'), []],
      ]),
      ownWithEnds('G', [[0, 3300, g.feature, g.vertices]]),
      ownWithEnds('X', [
        [0, null, aggregate('X', ['X1']), []],
        [3300, null, aggregate('X', ['X1'], 'A'), []],
        [3400, null, aggregate('X', ['X1', 'D'], 'A'), []],
      ]),
      ownWithEnds('X1', [[0, null, x1Top.feature, x1Top.vertices]]),
      ownWithEnds('C', [[0, null, cF.feature, cF.vertices]]),
      ownWithEnds('D', [[3400, null, d.feature, d.vertices]]),
    ]);
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('C')]);
    expect(presentAt(next, 3399, ['F', 'A', 'X'])).toEqual([]);
    expect(presentAt(next, 3400, ['F', 'A', 'X'])).toEqual(['F', 'A', 'X']);
    expect(childIdsAt(next, 'F', 3400)).toEqual(['A']);
    const mismatchOfF = checkConsistency(next, calendar).inconsistencies.filter((i) => i.featureIds[0] === fid('F'));
    expect(mismatchOfF).toEqual([]);
  });

  it('郡 C に 3250 年からの記録があっても、結合した年で終わらせるなら、C は戻らず国 P の子の並びにも載らない', () => {
    // 3250 年に郡 C の頂点を動かした記録（所属は P のまま、形は結ぶ範囲の外）。既定の「結合した年で終わらせる」
    // （B218）なので、この記録も無くなる。
    const cLater = leafTile('Cb', 20, 60, 10, 10, 'P');
    const base = provinceReturnsUnderP();
    const cHistory = base.histories.find((h) => h.featureId === fid('C'))!;
    const root = project(
      base.histories.map((h) =>
        h.featureId !== fid('C')
          ? h
          : ownWithEnds('C', [
              [0, null, cHistory.series.entries[0]!.anchor.snapshot.features[0]!, [...cHistory.series.entries[0]!.anchor.snapshot.vertices.byId.values()]],
              [3250, null, { ...cLater.feature, id: fid('C') }, cLater.vertices],
            ]),
      ),
    );
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('C')]);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3250, ['C'])).toEqual([]);
    expect(childIdsAt(next, 'P', 3200)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3250)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3300)).toEqual(['E', 'X']);
    expect(childIdsAt(next, 'P', 3400)).toEqual(['E', 'X']);
  });
});

describe('結合: 後の年の錨の年から再び現れる地物は、元の上位領域の子の並びにその年から戻る', () => {
  it('郡 C に 3250 年からの記録があれば、C はその年に国 P の下へ戻り、P の子の並びにも載る', () => {
    // 3250 年に郡 C の頂点を動かした記録（所属は P のまま、形は結ぶ範囲の外）。結んだ郡 C は 3200〜3250 年だけ居ない。
    const cLater = leafTile('Cb', 20, 60, 10, 10, 'P');
    const base = provinceReturnsUnderP();
    const cHistory = base.histories.find((h) => h.featureId === fid('C'))!;
    const root = project(
      base.histories.map((h) =>
        h.featureId !== fid('C')
          ? h
          : ownWithEnds('C', [
              [0, null, cHistory.series.entries[0]!.anchor.snapshot.features[0]!, [...cHistory.series.entries[0]!.anchor.snapshot.vertices.byId.values()]],
              [3250, null, { ...cLater.feature, id: fid('C') }, cLater.vertices],
            ]),
      ),
    );
    const next = mergeAt3200(root, parentNone, [fid('X1'), fid('C')], MERGE_LATER_ANCHORS.Reappear);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
    expect(presentAt(next, 3200, ['C'])).toEqual([]);
    expect(byIdAt(next, 3250).get('C')?.parentId).toBe(fid('P'));
    expect(childIdsAt(next, 'P', 3200)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3250)).toEqual(['C', 'E']);
    expect(childIdsAt(next, 'P', 3300)).toEqual(['C', 'E', 'X']);
    expect(childIdsAt(next, 'P', 3400)).toEqual(['C', 'E', 'X']);
  });
});

describe('結ぶの板の予告: 自動で消える上位領域と再び現れる年を、確定と同じ数え方で言う', () => {
  const targets = [fid('X1'), fid('C')];
  const cases: ReadonlyArray<readonly [string, ParentDecision]> = [
    ['最上位', parentNone],
    ['国 B の下', parentExisting(fid('B'))],
    ['連合 F の下', parentExisting(fid('F'))],
    ['元の上位領域の州 X の下', parentExisting(fid('X'))],
    ['連合 F の下に新しく作る上位領域の下', parentCreateWithTerminal({ name: '新' }, { kind: CREATE_TERMINAL.ExistingTop, topId: fid('F') })],
    ['最上位に新しく作る上位領域の下', parentCreateWithTerminal({ name: '新' }, { kind: CREATE_TERMINAL.NewTop })],
  ];
  for (const [label, decision] of cases) {
    it(`${label}: 予告が言う地物と、確定でその年から居なくなる上位領域が同じ`, () => {
      const root = union();
      const { proposal } = proposeAt(root, 3200, decision, targets);
      const lines = mergeEmptiedNotice(
        root.histories,
        featuresAt(root, 3200),
        targets,
        mergeGainingParentId(decision),
        MERGE_LATER_ANCHORS.EndAtMerge,
        Y(3200),
        calendar,
      );
      const names = proposal.emptiedIds.map((id) => `agg-${String(id)}`);
      expect(lines).toEqual(names.length === 0 ? [] : [REPARENT_STRINGS.previewAutoRemoved(names.join('・'))]);
      const next = mergeAt3200(root, decision, targets);
      expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
      const gone = ['X', 'A', 'F', 'B'].filter((id) => !byIdAt(next, 3200).has(id));
      expect(gone).toEqual(proposal.emptiedIds.map(String));
    });
  }

  it('下位領域が 3400 年に戻るなら、その年から再び現れることも言う', () => {
    const d = leafTile('D', 0, 20, 10, 10, 'X');
    const root = union(
      [
        own('X', [
          [0, aggregate('X', ['X1'], 'A'), []],
          [3400, aggregate('X', ['D', 'X1'], 'A'), []],
        ]),
      ],
      [own('D', [[3400, d.feature, d.vertices]])],
    );
    expect(mergeEmptiedNotice(root.histories, featuresAt(root, 3200), targets, fid('B'), MERGE_LATER_ANCHORS.EndAtMerge, Y(3200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('agg-X・agg-A・agg-F'),
      REPARENT_STRINGS.previewEmptiedReturns('agg-X・agg-A・agg-F', '3400年'),
    ]);
  });

  it('結合で消える郡 X1 に 3500 年の記録があるとき、「再び現れる」を選んだときだけ、州 X・国 A・連合 F が 3500 年から再び現れると言う', () => {
    const elsewhere = leafTile('X1b', 0, 40, 10, 10, 'X');
    const root = union([
      own('X1', [
        [0, x1.feature, x1.vertices],
        [3500, { ...elsewhere.feature, id: fid('X1') }, elsewhere.vertices],
      ]),
    ]);
    const noticeOf = (laterAnchors: MergeLaterAnchors): readonly string[] =>
      mergeEmptiedNotice(root.histories, featuresAt(root, 3200), targets, fid('B'), laterAnchors, Y(3200), calendar);
    expect(noticeOf(MERGE_LATER_ANCHORS.EndAtMerge)).toEqual([REPARENT_STRINGS.previewAutoRemoved('agg-X・agg-A・agg-F')]);
    expect(noticeOf(MERGE_LATER_ANCHORS.Reappear)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('agg-X・agg-A・agg-F'),
      REPARENT_STRINGS.previewEmptiedReturns('agg-X・agg-A・agg-F', '3500年'),
    ]);
    // 確定も同じ年に戻す。
    const next = mergeAt3200(root, parentExisting(fid('B')), targets, MERGE_LATER_ANCHORS.Reappear);
    expect(presentAt(next, 3499, ['X', 'A', 'F'])).toEqual([]);
    expect(presentAt(next, 3500, ['X', 'A', 'F'])).toEqual(['X', 'A', 'F']);
  });

  it('もともと下位領域を持たない集約地物は、所属変更の板と同じく別の文で言い、確定でも一緒に消える', () => {
    // 集約地物 H は下位領域を 1 件も持たない（読み込みの検査が「下位領域の無い集約地物」と言う、壊れた記録）。
    // 結ぶの提案は所属変更と同じ数え方なので、H もその年から消す。
    const root = union([], [own('H', [[0, aggregate('H', []), []]])]);
    const { proposal } = proposeAt(root, 3200, parentExisting(fid('B')), targets);
    expect(proposal.emptiedIds.map(String)).toEqual(['H', 'X', 'A', 'F']);
    expect(mergeEmptiedNotice(root.histories, featuresAt(root, 3200), targets, fid('B'), MERGE_LATER_ANCHORS.EndAtMerge, Y(3200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('agg-X・agg-A・agg-F'),
      REPARENT_STRINGS.previewAlreadyEmptyRemoved('agg-H'),
    ]);
    const next = mergeAt3200(root);
    expect(presentAt(next, 3200, ['H', 'X', 'A', 'F'])).toEqual([]);
    expect(presentAt(next, 3199, ['H'])).toEqual(['H']);
  });
});

/**
 * 連合 F の記録に、国 P（郡 C・E）と F 直下の郡 H が同居する形（P・C・E・H は自分の系列を持たない。読み込んだ
 * 実データの形）。最上位の郡 D は郡 C と隣り合う。3400 年に郡 C の形を離れた所へ描き直して（画面の形の編集と
 * 同じ確定 `applyEditProposal`。頂点は新しく作る）、F に 3400 年からの記録を作る。
 */
function unionSharingPWithMovedC(): DomainProject {
  const cP = leafTile('C', 10, 0, 10, 10, 'P');
  const e = leafTile('E', 0, 20, 10, 10, 'P');
  const h = leafTile('H', 0, 40, 10, 10, 'F');
  const d = leafTile('D', 20, 0, 10, 10, undefined, [cP]);
  const shared: FeatureHistory = {
    featureId: fid('F'),
    series: {
      entries: [
        createAnchorEntry(
          anchorOf(
            'anc-F-0',
            [aggregate('F', ['P', 'H']), aggregate('P', ['C', 'E'], 'F'), cP.feature, e.feature, h.feature],
            [...cP.vertices, ...e.vertices, ...h.vertices],
          ),
          Y(0),
          null,
        ),
      ],
    },
  };
  const root = project([shared, own('D', [[0, d.feature, d.vertices]])]);
  const movedC = leafTile('Cb', 10, 60, 10, 10, 'P');
  return applyEditProposal(
    root,
    createEditProposal(fid('C'), Y(3400), { feature: { ...movedC.feature, id: fid('C') }, vertices: movedC.vertices }),
    calendar,
  );
}

/** `owner` の系列の、`year` 年に効いている記録に載っている地物。 */
function featuresOfRecordAt(root: DomainProject, owner: string, year: number): string[] {
  const h = root.histories.find((x) => x.featureId === fid(owner));
  const r = h === undefined ? undefined : resolveAt(h.series, Y(year), calendar);
  return r?.kind === 'present' ? r.entry.anchor.snapshot.features.map((f) => String(f.id)) : [];
}

/**
 * `besidesPlacement`: 置き場の検出（B58）を除く。上位領域の歴史の錨の中に下位領域を書いた形を題にした
 * テスト（材料がその形）だけが渡す。
 */
function inconsistenciesOf(root: DomainProject, options: { readonly besidesPlacement?: boolean } = {}): unknown[] {
  return checkConsistency(root, calendar)
    .inconsistencies.filter((i) => options.besidesPlacement !== true || i.kind !== INCONSISTENCY.RecordOutsideOwnSeries)
    .map((i) => [i.detail, i.featureIds.map(String), i.atTime]);
}

describe('結ぶ: 別の地物の記録に同居する結ぶ対象の元の上位領域は、子の並びが変わるときだけ自分の系列へ起こす', () => {
  it('3200 年に郡 C と郡 D を結合して最上位に置くと、結合した年で終わらせるので C の 3400 年の記録も無くなり、国 P の子の並びは E だけ', () => {
    const root = unionSharingPWithMovedC();
    expect(inconsistenciesOf(root, { besidesPlacement: true })).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('C'), fid('D')]);
    expect(inconsistenciesOf(next, { besidesPlacement: true })).toEqual([]);
    expect(childIdsAt(next, 'P', 3200)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3400)).toEqual(['E']);
    expect(presentAt(next, 3400, ['C'])).toEqual([]);
  });

  it('郡 C が自分の系列で 3250 年の記録を持つ形でも、結合した年で終わらせるなら、同居する P の子の並びは E だけ', () => {
    const cP = leafTile('C', 10, 0, 10, 10, 'P');
    const cLater = leafTile('Cb', 20, 60, 10, 10, 'P');
    const e = leafTile('E', 0, 20, 10, 10, 'P');
    const h = leafTile('H', 0, 40, 10, 10, 'F');
    const d = leafTile('D', 20, 0, 10, 10, undefined, [cP]);
    const shared: FeatureHistory = {
      featureId: fid('F'),
      series: {
        entries: [
          createAnchorEntry(
            anchorOf(
              'anc-F-0',
              [aggregate('F', ['P', 'H']), aggregate('P', ['C', 'E'], 'F'), e.feature, h.feature],
              [...e.vertices, ...h.vertices],
            ),
            Y(0),
            null,
          ),
        ],
      },
    };
    const root = project([
      shared,
      own('C', [
        [0, cP.feature, cP.vertices],
        [3250, { ...cLater.feature, id: fid('C') }, cLater.vertices],
      ]),
      own('D', [[0, d.feature, d.vertices]]),
    ]);
    expect(inconsistenciesOf(root, { besidesPlacement: true })).toEqual([]);
    const next = mergeAt3200(root, parentNone, [fid('C'), fid('D')]);
    expect(inconsistenciesOf(next, { besidesPlacement: true })).toEqual([]);
    expect(childIdsAt(next, 'P', 3200)).toEqual(['E']);
    // 結合した年で終わらせるので、C の 3250 年の記録も無くなる（B218）。
    expect(childIdsAt(next, 'P', 3250)).toEqual(['E']);
  });

  it('同居先の F を先に揃える形: 結合した年で終わらせると、C・X1 の後の記録は無くなり、検査が空', () => {
    // 連合 F の記録に国 P と郡 E が同居し、P のもう 1 つの子の郡 C は自分の系列を持つ。F の直下に州 X（自分の系列）と、
    // その唯一の子の郡 X1。形の編集で C に 3250 年、X1 に 3350 年の記録を作り、どちらも離れた所へ描き直す。3200 年に
    // 隣り合う C と X1 を結んで最上位に置くと、州 X は 3200〜3350 年に居なくなり、F の子の並びを揃えると F に
    // 3350 年の錨ができる。P はそのあとで起こすと、その錨まで写して 3350 年の錨を持ち、3300 年に C と最上位の郡 D を
    // 結ぶと、P の揃える範囲がその錨の手前で終わり、3350 年から child-parent-mismatch P,C と言っていた（GPT の
    // 5 回目の審査の指摘 1）。
    const cP = leafTile('C', 10, 0, 10, 10, 'P', [x1]);
    const cLater = leafTile('Cb', 20, 60, 10, 10, 'P');
    const e = leafTile('E', 0, 20, 10, 10, 'P');
    const x1Later = leafTile('X1b', 0, 80, 10, 10, 'X');
    const d = leafTile('D', 30, 60, 10, 10, undefined, [cLater]);
    const shared: FeatureHistory = {
      featureId: fid('F'),
      series: {
        entries: [
          createAnchorEntry(
            anchorOf('anc-F-0', [aggregate('F', ['P', 'X']), aggregate('P', ['C', 'E'], 'F'), e.feature], e.vertices),
            Y(0),
            null,
          ),
        ],
      },
    };
    const drawn = project([
      shared,
      own('X', [[0, aggregate('X', ['X1'], 'F'), []]]),
      own('X1', [[0, x1.feature, x1.vertices]]),
      own('C', [[0, cP.feature, cP.vertices]]),
      own('D', [[0, d.feature, d.vertices]]),
    ]);
    const withC = applyEditProposal(
      drawn,
      createEditProposal(fid('C'), Y(3250), { feature: { ...cLater.feature, id: fid('C') }, vertices: cLater.vertices }),
      calendar,
    );
    const root = applyEditProposal(
      withC,
      createEditProposal(fid('X1'), Y(3350), { feature: { ...x1Later.feature, id: fid('X1') }, vertices: x1Later.vertices }),
      calendar,
    );
    expect(inconsistenciesOf(root, { besidesPlacement: true })).toEqual([]);
    const first = mergeAt(root, 3200, parentNone, [fid('C'), fid('X1')]);
    expect(inconsistenciesOf(first, { besidesPlacement: true })).toEqual([]);
    // 結合した年で終わらせるので、C の 3250 年・X1 の 3350 年の記録も無くなり、州 X も戻らない（B218）。
    expect(childIdsAt(first, 'P', 3250)).toEqual(['E']);
    expect(presentAt(first, 3350, ['C', 'X1', 'X'])).toEqual([]);
  });
});

describe('結合: 後の年の錨の年から再び現れる地物の、別の地物の記録に同居する元の上位領域は、子の並びが変わるときだけ自分の系列へ起こす', () => {
  const REAPPEAR = MERGE_LATER_ANCHORS.Reappear;

  it('3200 年に郡 C と郡 D を結合して最上位に置いても、C が 3400 年に戻るなら子の並びが変わらない国 P は F の記録に同居したまま', () => {
    const root = unionSharingPWithMovedC();
    const next = mergeAt(root, 3200, parentNone, [fid('C'), fid('D')], '', REAPPEAR);
    expect(inconsistenciesOf(next, { besidesPlacement: true })).toEqual([]);
    expect(childIdsAt(next, 'P', 3200)).toEqual(['E']);
    expect(childIdsAt(next, 'P', 3400)).toEqual(['C', 'E']);
    expect(byIdAt(next, 3400).get('C')?.parentId).toBe(fid('P'));
    // P は自分の系列を持たず、3500 年にも F の記録に載っている（起こすと、F に同居したままの C・E を
    // 「この年に終わったことにする」が子として数えず、P を終わらせた年から C・E が消えた P を指していた）。
    expect(next.histories.some((h) => h.featureId === fid('P'))).toBe(false);
    expect(featuresOfRecordAt(next, 'F', 3500)).toContain('P');
  });

  it('同居先の F を先に揃えて F に錨ができても、後から起こす国 P はその錨を引き継がず、3300 年にもう一度結合しても検査が空', () => {
    // 連合 F の記録に国 P と郡 E が同居し、P のもう 1 つの子の郡 C は自分の系列を持つ。F の直下に州 X（自分の系列）と、
    // その唯一の子の郡 X1。形の編集で C に 3250 年、X1 に 3350 年の記録を作り、どちらも離れた所へ描き直す。3200 年に
    // 隣り合う C と X1 を結合して最上位に置き、どちらも後の年の錨の年から再び現れるとすると、州 X は 3200〜3350 年に
    // 居なくなり、F の子の並びを揃えると F に 3350 年の錨ができる。P がその錨まで写して持つと、3300 年に C と最上位の
    // 郡 D を結合したとき P の揃える範囲がその錨の手前で終わり、3350 年から child-parent-mismatch P,C と言っていた
    // （GPT の 5 回目の審査の指摘 1）。
    const cP = leafTile('C', 10, 0, 10, 10, 'P', [x1]);
    const cLater = leafTile('Cb', 20, 60, 10, 10, 'P');
    const e = leafTile('E', 0, 20, 10, 10, 'P');
    const x1Later = leafTile('X1b', 0, 80, 10, 10, 'X');
    const d = leafTile('D', 30, 60, 10, 10, undefined, [cLater]);
    const shared: FeatureHistory = {
      featureId: fid('F'),
      series: {
        entries: [
          createAnchorEntry(
            anchorOf('anc-F-0', [aggregate('F', ['P', 'X']), aggregate('P', ['C', 'E'], 'F'), e.feature], e.vertices),
            Y(0),
            null,
          ),
        ],
      },
    };
    const drawn = project([
      shared,
      own('X', [[0, aggregate('X', ['X1'], 'F'), []]]),
      own('X1', [[0, x1.feature, x1.vertices]]),
      own('C', [[0, cP.feature, cP.vertices]]),
      own('D', [[0, d.feature, d.vertices]]),
    ]);
    const withC = applyEditProposal(
      drawn,
      createEditProposal(fid('C'), Y(3250), { feature: { ...cLater.feature, id: fid('C') }, vertices: cLater.vertices }),
      calendar,
    );
    const root = applyEditProposal(
      withC,
      createEditProposal(fid('X1'), Y(3350), { feature: { ...x1Later.feature, id: fid('X1') }, vertices: x1Later.vertices }),
      calendar,
    );
    expect(inconsistenciesOf(root, { besidesPlacement: true })).toEqual([]);
    const first = mergeAt(root, 3200, parentNone, [fid('C'), fid('X1')], '', REAPPEAR);
    expect(inconsistenciesOf(first, { besidesPlacement: true })).toEqual([]);
    expect(childIdsAt(first, 'P', 3250)).toEqual(['C', 'E']);
    expect(laterRecordsOf(first, 'P', 3350)).toEqual([]);
    const second = mergeAt(first, 3300, parentNone, [fid('C'), fid('D')], 'S', REAPPEAR);
    expect(inconsistenciesOf(second, { besidesPlacement: true })).toEqual([]);
    expect(childIdsAt(second, 'P', 3300)).toEqual(['E']);
    expect(childIdsAt(second, 'P', 3350)).toEqual(['E']);
  });
});

describe('結合: B246 の例 1（前の結合が割った錨を、次の結合が後の年の錨として扱わない）', () => {
  // 連合 F の記録の中に国 P（郡 C・E・Y）が居て、C と Y は自分の系列を持つ。C を 3400 年に描き直す。3200 年に C と
  // 隣の最上位の郡 D1 を結合して最上位に置き、3300 年に Y と隣の最上位の郡 D2 を結合して最上位に置く。直す前は、
  // 1 回目の結合が P の子の並びを揃えるために割った 3400 年の錨で 2 回目の結合の範囲が区切られ、3400 年から P の
  // 子の並びに、もう P の下に居ない Y が残っていた（child-parent-mismatch P,Y）。
  function b246Example1(): DomainProject {
    const cP = leafTile('C', 10, 0, 10, 10, 'P');
    const e = leafTile('E', 0, 20, 10, 10, 'P');
    const yP = leafTile('Y', 20, 40, 10, 10, 'P');
    const d1 = leafTile('D1', 20, 0, 10, 10, undefined, [cP]);
    const d2 = leafTile('D2', 30, 40, 10, 10, undefined, [yP]);
    const shared: FeatureHistory = {
      featureId: fid('F'),
      series: {
        entries: [
          createAnchorEntry(
            anchorOf('anc-F-0', [aggregate('F', ['P']), aggregate('P', ['C', 'E', 'Y'], 'F'), e.feature], e.vertices),
            Y(0),
            null,
          ),
        ],
      },
    };
    const drawn = project([
      shared,
      own('C', [[0, cP.feature, cP.vertices]]),
      own('Y', [[0, yP.feature, yP.vertices]]),
      own('D1', [[0, d1.feature, d1.vertices]]),
      own('D2', [[0, d2.feature, d2.vertices]]),
    ]);
    const movedC = leafTile('Cb', 10, 80, 10, 10, 'P');
    return applyEditProposal(
      drawn,
      createEditProposal(fid('C'), Y(3400), { feature: { ...movedC.feature, id: fid('C') }, vertices: movedC.vertices }),
      calendar,
    );
  }

  for (const [label, laterAnchors] of [
    ['結合した年で終わらせる', MERGE_LATER_ANCHORS.EndAtMerge],
    ['後の年の錨の年から再び現れる', MERGE_LATER_ANCHORS.Reappear],
  ] as const) {
    it(`${label}: 2 回目の結合の後も読み込みの検査が空で、Y は 3300 年から P の子の並びに載らない`, () => {
      const root = b246Example1();
      expect(inconsistenciesOf(root, { besidesPlacement: true })).toEqual([]);
      const first = mergeAt(root, 3200, parentNone, [fid('C'), fid('D1')], '', laterAnchors);
      expect(inconsistenciesOf(first, { besidesPlacement: true })).toEqual([]);
      const second = mergeAt(first, 3300, parentNone, [fid('Y'), fid('D2')], 'S', laterAnchors);
      expect(inconsistenciesOf(second, { besidesPlacement: true })).toEqual([]);
      expect(childIdsAt(second, 'P', 3300)).toEqual(['E']);
      expect(childIdsAt(second, 'P', 3400)).toEqual(
        laterAnchors === MERGE_LATER_ANCHORS.Reappear ? ['C', 'E'] : ['E'],
      );
    });
  }
});
