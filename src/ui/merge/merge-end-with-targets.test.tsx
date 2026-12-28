// B77 の合体（結合）の分 — 合体の結果地物は、結合の主体のうち最も遅い終わりで終わる（所有者の答え 2026-12-10）。
//
// 主体の終わりは、合体の確定の前の記録で、確定の年から途切れずに存在し続ける期間の終わりで数える（分割・穴あけと
// 同じ。主体の記録が自分の歴史にあっても、上位領域の歴史の錨の中にあっても同じ）。主体のどれか 1 つでも終わりが
// 無ければ、結果地物にも終わりは無い。直す前は、結果地物は終わりの無い 1 本の錨で作られ、主体が全部終わった後も
// ずっと存在した。
//
// 時間的飛び地の後に主体が戻る年に、結果地物と重なる所は、競合解決のダイアログで決める。
//
// 確定は画面と同じ道（その年の地物から提案 `buildMergeProposal` → 本物の束ね `createLiveMergeBinding`）を通し、確定の
// あと、データ整合性チェック・保存の前の検査・取り消しとやり直し・保存して開き直した後の姿を確かめる。
//
//   npx vitest run src/ui/merge/merge-end-with-targets.test.tsx

import { describe, expect, it } from 'vitest';

import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import {
  CREATE_TERMINAL,
  parentCreateWithTerminal,
  parentExisting,
  parentNone,
  type ParentDecision,
} from '../../domain/affiliation/decision';
import { existenceIndexOf, existenceIntervals } from '../../domain/hierarchy/existence';
import { createBasicAttributes } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, eachInOwnSeries, fid, leafTile } from '../../domain/deletion/fixtures';
import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type AnchorId, type ShapeToolIdPorts } from '../../domain/ids';
import {
  MERGE_STATUS,
  toMergeEditProposal,
} from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import {
  checkConsistency,
  manifestToProject,
  parseManifest,
  PARSE_OUTCOME,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';

import { createLiveMergeBinding } from '../consistency-binding';
import { previewAnchorIntervalForRoot } from '../consistency-interval-binding';
import { featuresAt, verticesAt } from '../live-lookup';
import { buildEndHereIntent, buildSetEndIntent, type AnchorIntervalEditIntent } from '../property/index';
import { childIdsIn } from '../../domain/hierarchy/fixtures-existence';
import { mergeOnScreen } from '../../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;
const RESULT = 'RES1';

// --- 世界を組む部品 ---------------------------------------------------------------------------

/** 錨の並び `[始まり, 終わり（null は次の錨の手前まで）, 地物, 頂点]`。 */
type Rec = readonly [number, number | null, readonly Feature[], readonly Vertex[]];

function hist(id: string, records: readonly Rec[]): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([start, end, features, vertices]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, features, vertices), Y(start), end === null ? null : Y(end)),
      ),
    },
  };
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 名前だけを変えた写し（利用者がその年に書いた錨を作る）。 */
function renamed(feature: Feature, name: string): Feature {
  return { ...feature, attributes: { ...feature.attributes, name } };
}

/** 帯の縦の境 `x` 度の 2 頂点（下・上）。10 度角は左右の境の頂点をここから参照するので、隣と共有頂点でつながる。 */
function seamAt(x: number): { vertices: Vertex[] } {
  return {
    vertices: [
      createVertex(asVertexId(`v-x${String(x)}-0`), createCoordinate(x, 0)),
      createVertex(asVertexId(`v-x${String(x)}-10`), createCoordinate(x, 10)),
    ],
  };
}

/** 自分の歴史を持つ末端地物 `id`（10 度角。`x` 度から）。 */
function leafHist(id: string, x: number, records: readonly (readonly [number, number | null])[], parentId?: string): FeatureHistory {
  const t = leafTile(id, x, 0, 10, 10, parentId, [seamAt(x), seamAt(x + 10)]);
  return hist(
    id,
    records.map(([start, end]) => [start, end, [t.feature], t.vertices] as const),
  );
}

// --- 存続期間の欄の操作（画面と同じ組み立てと確定の手続き） -----------------------------------------------

function ownAnchorAt(root: DomainProject, id: string, year: number): AnchorId {
  const own = root.histories.find((h) => h.featureId === fid(id));
  if (own === undefined) throw new Error(`no own history ${id}`);
  const r = resolveAt(own.series, Y(year), calendar);
  if (r.kind !== 'present') throw new Error(`absent ${id}@${String(year)}`);
  return r.entry.anchor.id;
}

function editInterval(root: DomainProject, intent: AnchorIntervalEditIntent): DomainProject {
  const built = previewAnchorIntervalForRoot(root, intent);
  if (!built.ok) throw new Error(`interval:${JSON.stringify(built.reason)}`);
  return built.finalState;
}

/** 「この年で終了する」。 */
const endHere = (root: DomainProject, id: string, year: number): DomainProject =>
  editInterval(root, buildEndHereIntent(fid(id), ownAnchorAt(root, id, year), Y(year)));

/** 存続期間の欄で、`anchorYear` 年に効いている錨に終わりを入れる。 */
const setEnd = (root: DomainProject, id: string, anchorYear: number, end: number): DomainProject =>
  editInterval(root, buildSetEndIntent(fid(id), ownAnchorAt(root, id, anchorYear), Y(end)));

// --- 見る部品 ---------------------------------------------------------------------------------

const yearOf = (t: unknown): number => (t as { year: number }).year;

/** 地物 `id` の居る区間（`開始-終わり`。終わりが無ければ `開始-`）。全部の歴史を見る。 */
function spans(root: DomainProject, id: string): string[] {
  return existenceIntervals(existenceIndexOf(root.histories, calendar), fid(id)).map(
    (iv) => `${String(yearOf(iv.start))}-${iv.end === null ? '' : String(yearOf(iv.end))}`,
  );
}

function featureAt(root: DomainProject, id: string, year: number): Feature | undefined {
  return featuresAt(root, Y(year)).find((f) => f.id === fid(id));
}

// その年の実効の上位領域を取得する（上位領域がその年に存在しなければ最上位。B191。記録の所属は書き
// 換えない）。
function parentAt(root: DomainProject, id: string, year: number): string | undefined {
  const slice = featuresAt(root, Y(year));
  const f = slice.find((x) => x.id === fid(id));
  const p = f === undefined ? undefined : effectiveParentId(f, new Set(slice.map((x) => x.id)));
  return p === undefined ? undefined : String(p);
}

/** その年の記録に書かれた所属（読む側の読み替えをしない）。 */
function rawParentAt(root: DomainProject, id: string, year: number): string | undefined {
  const p = featureAt(root, id, year)?.parentId;
  return p === undefined ? undefined : String(p);
}

/** その年の集約地物 `id` の下位領域（集約地物でなければ undefined）。 */
function childrenOf(root: DomainProject, id: string, year: number): string[] | undefined {
  if (featureAt(root, id, year)?.kind !== FEATURE_KIND.Aggregate) return undefined;
  return childIdsIn(featuresAt(root, Y(year)), fid(id)).map(String).sort();
}

function incons(root: DomainProject): string[] {
  return checkConsistency(root, calendar).inconsistencies.map(
    (i) => `${i.detail}:${i.featureIds.map(String).join(',')}@${i.atTime === undefined || i.atTime === null ? '-' : String(yearOf(i.atTime))}`,
  );
}

function pic(root: DomainProject, year: number): string {
  const features = featuresAt(root, Y(year));
  return features
    .map((f) => {
      const p = f.parentId === undefined ? '' : `<${String(f.parentId)}`;
      const c = f.kind === FEATURE_KIND.Aggregate ? `[${childIdsIn(features, f.id).map(String).join(',')}]` : '';
      return `${String(f.id)}${c}${p}`;
    })
    .sort()
    .join(' ');
}

function reopen(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse: ${parsed.outcome}`);
  return manifestToProject(parsed.manifest);
}

const text = (root: DomainProject): string => JSON.stringify(serialize(root));

// --- 合体（画面と同じ提案 → 本物の束ね） ----------------------------------------------------------

interface Done {
  readonly before: DomainProject;
  readonly state: DomainProject;
  readonly undo: DomainProject;
  readonly redo: DomainProject;
  /** 結果地物の id。 */
  readonly resultId: string;
}

function idPorts(): ShapeToolIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
}

interface MergeOptions {
  readonly decision?: ParentDecision;
}

/** `year` 年に `targetIds` を合体し、結果地物（`RES1`）を作って確定する（確定しなければ投げる）。 */
function merge(root: DomainProject, year: number, targetIds: readonly string[], options: MergeOptions = {}): Done {
  const t = Y(year);
  const ids = idPorts();
  const proposal = mergeOnScreen(root, t, {
    features: featuresAt(root, t),
    vertices: createVertexStore([...verticesAt(root, t).byId.values()]),
    targetIds: targetIds.map(fid),
    parentDecision: options.decision ?? parentNone,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('結果', 0, 1), color: leafTile('z', 0, 0, 1, 1).feature.color },
    },
    ids,
  });
  if (proposal.status !== MERGE_STATUS.Proposal) throw new Error(`提案が断られた: ${JSON.stringify(proposal)}`);
  const edit = toMergeEditProposal(proposal.proposal, t);
  const binding = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
  const res = binding.startProcess(edit);
  if (res.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${res.status}`);
  const undo = res.command.undo(res.state).state;
  const redo = res.command.redo(undo).state;
  return { before: root, state: res.state, undo, redo, resultId: String(proposal.proposal.resultFeatureId) };
}

/** 確定の後の共通の確かめ（検査・保存の前の検査・取り消し・やり直し・開き直し）。 */
function expectSettled(done: Done, years: readonly number[]): void {
  expect(incons(done.state)).toEqual([]);
  expect(checkBeforeSave(done.state, calendar)).toEqual([]);
  expect(text(done.undo)).toBe(text(done.before));
  expect(text(done.redo)).toBe(text(done.state));
  const re = reopen(done.state);
  expect(incons(re)).toEqual([]);
  for (const y of years) expect(pic(re, y)).toBe(pic(done.state, y));
}

// --- 単体 -------------------------------------------------------------------------------------

describe('末端地物どうしの合体: 結果地物は、結合の主体のうち最も遅い終わりで終わる（B77）', () => {
  it('A（1500 年で終わる）と B（1800 年で終わる）を 1300 年に合体すると、結果地物は 1800 年で終わる', () => {
    const root = project([leafHist('A', 0, [[0, 1500]]), leafHist('B', 10, [[0, 1800]])]);
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1300, ['A', 'B']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expect(spans(done.state, 'A')).toEqual(['0-1300']);
    expect(spans(done.state, 'B')).toEqual(['0-1300']);
    expectSettled(done, [1300, 1500, 1799, 1800]);
  });

  it('終わりを存続期間の欄と「この年で終了する」で入れた形でも同じ', () => {
    let root = project([leafHist('A', 0, [[0, null]]), leafHist('B', 10, [[0, null]])]);
    root = setEnd(root, 'A', 0, 1500);
    root = endHere(root, 'B', 1800);
    const done = merge(root, 1300, ['A', 'B']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expectSettled(done, [1300, 1800]);
  });

  it('A・B とも終わりが無ければ、結果地物にも終わりは無い', () => {
    const root = project([leafHist('A', 0, [[0, null]]), leafHist('B', 10, [[0, null]])]);
    const done = merge(root, 1300, ['A', 'B']);
    expect(spans(done.state, RESULT)).toEqual(['1300-']);
    expectSettled(done, [1300, 9000]);
  });

  it('片方だけに終わりがあれば、結果地物に終わりは無い', () => {
    const root = project([leafHist('A', 0, [[0, 1500]]), leafHist('B', 10, [[0, null]])]);
    const done = merge(root, 1300, ['A', 'B']);
    expect(spans(done.state, RESULT)).toEqual(['1300-']);
    expectSettled(done, [1300, 1500, 9000]);
  });

  it('1400 年に名前を変えた後で 1800 年に終わらせた主体（錨が 2 本）も、最後の錨の終わりで数える', () => {
    const a = leafTile('A', 0, 0, 10, 10, undefined, [seamAt(0), seamAt(10)]);
    let root = project([
      hist('A', [
        [0, null, [a.feature], a.vertices],
        [1400, null, [renamed(a.feature, '後の A')], a.vertices],
      ]),
      leafHist('B', 10, [[0, 1500]]),
    ]);
    root = endHere(root, 'A', 1800);
    const done = merge(root, 1300, ['A', 'B']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expect(spans(done.state, 'A')).toEqual(['0-1300']);
    expectSettled(done, [1300, 1400, 1800]);
  });

  it('A が 1350 年に一度終わり、結果地物が終わる前の 1400 年に戻る形: 結果地物は 1350 年に A の部分が外れて 1500 年に B と終わり、A は 1400 年から 1800 年まで戻る（重ならず、競合解決のダイアログは出ない）', () => {
    const a = leafTile('A', 0, 0, 10, 10, undefined, [seamAt(0), seamAt(10)]);
    let root = project([
      hist('A', [
        [0, 1350, [a.feature], a.vertices],
        [1400, null, [renamed(a.feature, '後の A')], a.vertices],
      ]),
      leafHist('B', 10, [[0, 1500]]),
    ]);
    root = endHere(root, 'A', 1800);
    const done = merge(root, 1300, ['A', 'B']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1500']);
    const result = done.state.histories.find((h) => h.featureId === fid(done.resultId))!;
    expect(result.series.entries.map((e) => e.start.year)).toEqual([1300, 1350]);
    expect(spans(done.state, 'A')).toEqual(['0-1300', '1400-1800']);
    expectSettled(done, [1300, 1350, 1400, 1500, 1800]);
  });
});

describe('時間的飛び地を持つ主体の合体（B77）', () => {
  // A は 1500 年で一度終わって 1700 年に戻る。B は 1400 年で終わる。最も遅い終わりは A の 1500 年（確定の年を含む期間の終わり）。
  const withEnclave = (): DomainProject => {
    const a = leafTile('A', 0, 0, 10, 10, undefined, [seamAt(0), seamAt(10)]);
    return project([
      hist('A', [
        [0, 1500, [a.feature], a.vertices],
        [1700, null, [a.feature], a.vertices],
      ]),
      leafHist('B', 10, [[0, 1400]]),
    ]);
  };

  it('結果地物は 1500 年で終わり、1700 年に戻る A と重ならない', () => {
    const root = withEnclave();
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1300, ['A', 'B']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1500']);
    expect(spans(done.state, 'A')).toEqual(['0-1300', '1700-']);
    expectSettled(done, [1300, 1500, 1700]);
  });
});

describe('集約地物を含む合体: 結果地物の終わりと、上位領域と下位領域（B77）', () => {
  /**
   * 国 N（州 P）と国 R（州 S）。どれも自分の歴史を持つ。`nEnd`・`rEnd` 年に国を「この年で終了する」で
   * 終わらせる（州はその年から最上位で続く。B139）。
   *
   * 合体すると、州は、元の国が合体で居なくなる区間（合体した年から、国が終わる年まで）だけ結果地物の下に入る。国が
   * 終わった年からは、合体の前の記録のまま最上位で続く（所有者の答え 2026-12-11。B77 の州 P。利用者が書いた「国が
   * 終わった」を合体が書き換えない。`merge/later-anchors.ts` の先頭の決まり）。
   */
  function twoCountries(nEnd: number | null, rEnd: number | null, under?: string): DomainProject {
    const hs: FeatureHistory[] = [
      hist('N', [[0, null, [aggregate('N', under)], []]]),
      leafHist('P', 0, [[0, null]], 'N'),
      hist('R', [[0, null, [aggregate('R', under)], []]]),
      leafHist('S', 10, [[0, null]], 'R'),
    ];
    let root = project(hs);
    if (nEnd !== null) root = endHere(root, 'N', nEnd);
    if (rEnd !== null) root = endHere(root, 'R', rEnd);
    return root;
  }

  it('国 N（1500 年で終わる）と国 R（1800 年で終わる）を 1300 年に合体: 結果地物は 1800 年で終わり、州 P は N が終わった 1500 年から、州 S は R が終わった 1800 年から最上位（B77 の州 P）', () => {
    const root = twoCountries(1500, 1800);
    expect(incons(root)).toEqual([]);
    expect(parentAt(root, 'P', 1500)).toBeUndefined();
    const done = merge(root, 1300, ['N', 'R']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expect(childrenOf(done.state, RESULT, 1300)).toEqual(['P', 'S']);
    expect(childrenOf(done.state, RESULT, 1499)).toEqual(['P', 'S']);
    // 国 N は 1500 年に終わっていたので、州 P は合体の前の記録のまま 1500 年から最上位。結果地物は 1800 年まで続く。
    expect(childrenOf(done.state, RESULT, 1500)).toEqual(['S']);
    expect(rawParentAt(done.state, 'P', 1499)).toBe(RESULT);
    expect(rawParentAt(done.state, 'P', 1500)).toBe(rawParentAt(root, 'P', 1500));
    expect(parentAt(done.state, 'P', 1500)).toBeUndefined();
    expect(parentAt(done.state, 'P', 1799)).toBeUndefined();
    expect(parentAt(done.state, 'S', 1799)).toBe(RESULT);
    expect(rawParentAt(done.state, 'S', 1800)).toBe(rawParentAt(root, 'S', 1800));
    expect(parentAt(done.state, 'S', 1800)).toBeUndefined();
    expect(spans(done.state, 'P')).toEqual(['0-']);
    expect(spans(done.state, 'S')).toEqual(['0-']);
    expectSettled(done, [1300, 1500, 1800]);
  });

  it('国 N の終わりを存続期間の欄で入れた形でも、州 P は 1500 年から最上位のまま（B77 の州 P）', () => {
    let root = project([
      hist('N', [[0, null, [aggregate('N')], []]]),
      leafHist('P', 0, [[0, null]], 'N'),
      hist('R', [[0, null, [aggregate('R')], []]]),
      leafHist('S', 10, [[0, null]], 'R'),
    ]);
    root = setEnd(root, 'N', 0, 1500);
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1300, ['N', 'R']);
    expect(spans(done.state, RESULT)).toEqual(['1300-']);
    expect(parentAt(done.state, 'P', 1499)).toBe(RESULT);
    expect(parentAt(done.state, 'P', 1500)).toBeUndefined();
    expect(rawParentAt(done.state, 'P', 1500)).toBe(rawParentAt(root, 'P', 1500));
    expect(childrenOf(done.state, RESULT, 1500)).toEqual(['S']);
    expect(parentAt(done.state, 'S', 9000)).toBe(RESULT);
    expectSettled(done, [1300, 1500, 9000]);
  });

  it('1 つの決まりで両方: 国 N（1500 年で終わる）へ 1400 年に加わる州 Z は 1400〜1500 年だけ結果地物の下。前からの州 P も 1500 年から最上位（B262 と B77 の州 P）', () => {
    // 州 Z は 1400 年まで最上位で、1400 年に N の下へ入る。N は 1500 年に終わり、P と Z はその年から最上位になる。
    const z = leafTile('Z', 0, 20, 10, 10);
    let root = project([
      hist('N', [[0, null, [aggregate('N')], []], [1400, null, [aggregate('N')], []]]),
      leafHist('P', 0, [[0, null]], 'N'),
      hist('Z', [[0, null, [z.feature], z.vertices], [1400, null, [{ ...z.feature, parentId: fid('N') }], z.vertices]]),
      hist('R', [[0, null, [aggregate('R')], []]]),
      leafHist('S', 10, [[0, null]], 'R'),
    ]);
    root = endHere(root, 'N', 1500);
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1300, ['N', 'R']);
    expect(spans(done.state, RESULT)).toEqual(['1300-']);
    expect(childrenOf(done.state, RESULT, 1300)).toEqual(['P', 'S']);
    expect(childrenOf(done.state, RESULT, 1400)).toEqual(['P', 'S', 'Z']);
    expect(childrenOf(done.state, RESULT, 1500)).toEqual(['S']);
    expect(parentAt(done.state, 'Z', 1399)).toBeUndefined();
    expect(parentAt(done.state, 'Z', 1400)).toBe(RESULT);
    expect(parentAt(done.state, 'Z', 1500)).toBeUndefined();
    expect(parentAt(done.state, 'P', 1500)).toBeUndefined();
    expect(rawParentAt(done.state, 'P', 1500)).toBe(rawParentAt(root, 'P', 1500));
    expect(rawParentAt(done.state, 'Z', 1500)).toBe(rawParentAt(root, 'Z', 1500));
    expectSettled(done, [1300, 1400, 1500, 9000]);
  });

  it('国 N・R の終わりを存続期間の欄で入れ、州も国と同じ年に終わる形: 結果地物は国の終わりで終わる', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'N');
    const s = leafTile('S', 10, 0, 10, 10, 'R', [p]);
    const root = project(
      eachInOwnSeries(
        [
          hist('N', [[0, 1500, [aggregate('N'), p.feature], p.vertices]]),
          hist('R', [[0, 1800, [aggregate('R'), s.feature], s.vertices]]),
        ],
        calendar,
      ),
    );
    expect(spans(root, 'P')).toEqual(['0-1500']);
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1300, ['N', 'R']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expect(childrenOf(done.state, RESULT, 1500)).toEqual(['S']);
    expectSettled(done, [1300, 1500, 1800]);
  });

  it('混在（国 N と郡 L）: L に終わりが無ければ結果地物も終わらない。N の州は N が終わった年から最上位で、L は結果地物の下に居続ける', () => {
    let root = project([
      hist('N', [[0, null, [aggregate('N')], []]]),
      leafHist('P', 0, [[0, null]], 'N'),
      leafHist('L', 10, [[0, null]]),
    ]);
    root = endHere(root, 'N', 1500);
    const done = merge(root, 1300, ['N', 'L']);
    expect(spans(done.state, RESULT)).toEqual(['1300-']);
    expect(childrenOf(done.state, RESULT, 1499)).toEqual(['L', 'P']);
    expect(childrenOf(done.state, RESULT, 1500)).toEqual(['L']);
    expect(parentAt(done.state, 'P', 1500)).toBeUndefined();
    expect(parentAt(done.state, 'L', 9000)).toBe(RESULT);
    expectSettled(done, [1300, 1500, 9000]);
  });

  it('混在（国 N と郡 L）で L が 1800 年に終わる: 結果地物は 1800 年で終わる', () => {
    let root = project([
      hist('N', [[0, null, [aggregate('N')], []]]),
      leafHist('P', 0, [[0, null]], 'N'),
      leafHist('L', 10, [[0, null]]),
    ]);
    root = endHere(root, 'N', 1500);
    root = endHere(root, 'L', 1800);
    const done = merge(root, 1300, ['N', 'L']);
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expectSettled(done, [1300, 1500, 1800]);
  });

  it('結果地物を連合 G の下に置く（G にはほかの下位領域 C が居る）: 結果地物が終わる年から G の下位領域でなくなり、G は続く', () => {
    let root = project([
      hist('G', [[0, null, [aggregate('G')], []]]),
      leafHist('A', 0, [[0, null]], 'G'),
      leafHist('B', 10, [[0, null]], 'G'),
      leafHist('C', 20, [[0, null]], 'G'),
    ]);
    root = endHere(root, 'A', 1500);
    root = endHere(root, 'B', 1800);
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1300, ['A', 'B'], { decision: parentExisting(fid('G')) });
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expect(childrenOf(done.state, 'G', 1300)).toEqual(['C', RESULT]);
    expect(childrenOf(done.state, 'G', 1800)).toEqual(['C']);
    expect(spans(done.state, 'G')).toEqual(['0-']);
    expectSettled(done, [1300, 1500, 1800]);
  });

  it('結果地物を連合 G の下に置き、結果地物が G の最後の下位領域なら、G は結果地物と同じ年に消える（FR-35）', () => {
    let root = project([
      hist('G', [[0, null, [aggregate('G')], []]]),
      leafHist('A', 0, [[0, null]], 'G'),
      leafHist('B', 10, [[0, null]], 'G'),
    ]);
    root = endHere(root, 'A', 1500);
    root = endHere(root, 'B', 1800);
    expect(spans(root, 'G')).toEqual(['0-1800']);
    const done = merge(root, 1300, ['A', 'B'], { decision: parentExisting(fid('G')) });
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expect(childrenOf(done.state, 'G', 1300)).toEqual([RESULT]);
    expect(spans(done.state, 'G')).toEqual(['0-1800']);
    expectSettled(done, [1300, 1500, 1800]);
  });

  it('後の年に戻る国 N が、一緒に合体した国 R だけを下位領域に持つ年: N はその年から戻らず、下位領域の居ない年に 1 枚の面として現れもしない', () => {
    // N は 1500 年に州 C を持って戻り、C は 1700 年に終わる。1800 年に R が N の下へ入る。
    const rAt = (year: number, parentId?: string): Rec => [year, null, [aggregate('R', parentId)], []];
    const root = project([
      hist('N', [
        [0, 1200, [aggregate('N')], []],
        [1500, null, [aggregate('N')], []],
        [1700, null, [aggregate('N')], []],
        [1800, null, [aggregate('N')], []],
      ]),
      hist('R', [rAt(0), rAt(1800, 'N')]),
      leafHist('P', 0, [[0, 1200]], 'N'),
      leafHist('S', 10, [[0, null]], 'R'),
      leafHist('C', 40, [[1500, 1700]], 'N'),
    ]);
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1100, ['N', 'R']);
    expect(spans(done.state, 'N')).toEqual(['0-1100', '1500-1700']);
    expect(parentAt(done.state, 'S', 2000)).toBe(RESULT);
    expectSettled(done, [1099, 1100, 1500, 1700, 1750, 1800]);
  });

  it('国 N・R を連合 U の下で合体し、結果地物を U の下に置く: 結果地物が終わる年から U の下位領域でなくなる（U のほかの下位領域 V は続く）', () => {
    const v = leafTile('V', 40, 0, 10, 10, 'U');
    let root = project([
      hist('U', [[0, null, [aggregate('U')], []]]),
      hist('N', [[0, null, [aggregate('N', 'U')], []]]),
      leafHist('P', 0, [[0, null]], 'N'),
      hist('R', [[0, null, [aggregate('R', 'U')], []]]),
      leafHist('S', 10, [[0, null]], 'R'),
      hist('V', [[0, null, [v.feature], v.vertices]]),
    ]);
    root = endHere(root, 'N', 1500);
    root = endHere(root, 'R', 1800);
    expect(incons(root)).toEqual([]);
    const done = merge(root, 1300, ['N', 'R'], { decision: parentExisting(fid('U')) });
    expect(spans(done.state, RESULT)).toEqual(['1300-1800']);
    expect(childrenOf(done.state, 'U', 1300)).toEqual([RESULT, 'V']);
    expect(childrenOf(done.state, 'U', 1800)).toEqual(['V']);
    expect(parentAt(done.state, 'S', 1799)).toBe(RESULT);
    expect(parentAt(done.state, 'S', 1800)).toBeUndefined();
    // 国 R が終わっていた 1800 年からの記録は、合体の前のまま。
    expect(rawParentAt(done.state, 'S', 1800)).toBe(rawParentAt(root, 'S', 1800));
    expectSettled(done, [1300, 1500, 1800]);
  });

  for (const [label, terminal] of [
    ['最上位に新しく作る上位領域', { kind: CREATE_TERMINAL.NewTop }],
    ['連合 F の下に新しく作る上位領域', { kind: CREATE_TERMINAL.ExistingTop, topId: fid('F') }],
  ] as const) {
    it(`結果地物を${label}の下に置く: 新しい上位領域も結果地物と同じ 1800 年に消える`, () => {
      // 連合 F（郡 C だけを持つ）は合体と関係なく続く。
      let root = project([
        leafHist('A', 0, [[0, null]]),
        leafHist('B', 10, [[0, null]]),
        hist('F', [[0, null, [aggregate('F')], []]]),
        leafHist('C', 40, [[0, null]], 'F'),
      ]);
      root = endHere(root, 'A', 1500);
      root = endHere(root, 'B', 1800);
      expect(incons(root)).toEqual([]);
      const done = merge(root, 1300, ['A', 'B'], { decision: parentCreateWithTerminal({ name: '新' }, terminal) });
      const created = parentAt(done.state, done.resultId, 1300);
      if (created === undefined) throw new Error('新しい上位領域が無い');
      expect(spans(done.state, done.resultId)).toEqual(['1300-1800']);
      expect(childrenOf(done.state, created, 1300)).toEqual([done.resultId]);
      expect(spans(done.state, created)).toEqual(['1300-1800']);
      if (terminal.kind === CREATE_TERMINAL.ExistingTop) {
        expect(childrenOf(done.state, 'F', 1300)).toEqual(['C', created].sort());
        expect(childrenOf(done.state, 'F', 1800)).toEqual(['C']);
      }
      expectSettled(done, [1300, 1500, 1800]);
    });
  }
});
