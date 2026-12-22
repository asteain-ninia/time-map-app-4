// 結合（合体）で消える地物に後の年の錨があるときの扱い（B218・B243・B244。所有者の答え 2026-11-23・2026-12-10）。
//
// 例は所有者に見せた質問の例と同じ: 国 N（州 P・Q）に 3500 年からの錨がある。3200 年に国 N と国 R（州 S）を結合し、
// 結果地物「国 NR」（ここでは RES1）を作る。直す前は、3500 年から国 N が州 P・Q と一緒にまた現れ、国 NR も州 P・Q を
// 下位領域に持ったままで、開き直すとデータ整合性チェックが上位領域と下位領域の食い違いを言っていた。
//
// どの例も、確定 → 読み込みの検査（`checkConsistency`）が何も言わない、まで確かめる。確定は画面と同じ道（その年の
// 地物から提案 `buildMergeProposal` → 本物の束ね `createLiveMergeBinding`）を通す。
//
//   npx vitest run src/ui/merge/merge-later-anchors.test.tsx

import { describe, expect, it } from 'vitest';

import { effectiveParentId } from '../../domain/hierarchy/effective-parent';
import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { createBasicAttributes } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { Feature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId, type ShapeToolIdPorts } from '../../domain/ids';
import {
  buildMergeProposal,
  MERGE_LATER_ANCHORS,
  MERGE_STATUS,
  mergeEndingTargets,
  planMergeTargetFates,
  toMergeEditProposal,
  type MergeLaterAnchors,
} from '../../domain/merge/index';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { checkConsistency, projectsEqual, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveMergeBinding } from '../consistency-binding';
import { mergeLaterAnchorLines } from './merge-later-anchors-notice';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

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
  };
}

/** 名前だけを変えた写し（利用者がその年に書いた錨を作る）。 */
function renamed(feature: Feature, name: string): Feature {
  return { ...feature, attributes: { ...feature.attributes, name } };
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

function byIdAt(root: DomainProject, year: number): Map<string, Feature> {
  return new Map(featuresAt(root, year).map((f) => [String(f.id), f]));
}

function presentAt(root: DomainProject, year: number, ids: readonly string[]): string[] {
  const at = byIdAt(root, year);
  return ids.filter((id) => at.has(id));
}

// その年の実効の上位領域で読む（上位領域がその年に存在しなければ最上位。B191。記録の所属は書き換えない）。
function parentAt(root: DomainProject, year: number, id: string): string | undefined {
  const byId = byIdAt(root, year);
  const f = byId.get(id);
  const p = f === undefined ? undefined : effectiveParentId(f, { has: (x) => byId.has(String(x)) });
  return p === undefined ? undefined : String(p);
}

/** その年の記録に書かれた所属（読む側の読み替えをしない）。 */
function rawParentAt(root: DomainProject, year: number, id: string): string | undefined {
  const p = byIdAt(root, year).get(id)?.parentId;
  return p === undefined ? undefined : String(p);
}

function childIdsAt(root: DomainProject, id: string, year: number): string[] {
  const f = byIdAt(root, year).get(id);
  return f?.kind === 'aggregate' ? f.childIds.map(String).sort() : [];
}

function inconsistenciesOf(root: DomainProject): unknown[] {
  return checkConsistency(root, calendar)
    .inconsistencies.map((i) => [i.detail, i.featureIds.map(String), i.atTime?.year]);
}

function idPorts(): ShapeToolIdPorts {
  let n = 0;
  return {
    nextFeatureId: () => asFeatureId(`RES${String((n += 1))}`),
    nextVertexId: () => asVertexId(`mv-${String((n += 1))}`),
    nextRingId: () => asRingId(`mr-${String((n += 1))}`),
  };
}

/** `year` 年に `targetIds` を結合し、結果地物を `decision` に置いて確定した結果（確定しなければ投げる）。 */
function commitMerge(
  root: DomainProject,
  year: number,
  targetIds: readonly string[],
  laterAnchors?: MergeLaterAnchors,
  decision: ParentDecision = parentNone,
) {
  const ids = idPorts();
  const merge = buildMergeProposal({
    features: featuresAt(root, year),
    vertices: createVertexStore(verticesAt(root, year)),
    targetIds: targetIds.map(fid),
    parentDecision: decision,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('NR', 0, 1), color: leafTile('z', 0, 0, 1, 1).feature.color },
    },
    ids,
    ...(laterAnchors === undefined ? {} : { laterAnchors }),
  });
  if (merge.status !== MERGE_STATUS.Proposal) throw new Error(`提案が断られた: ${JSON.stringify(merge)}`);
  const result = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId }).startProcess(
    toMergeEditProposal(merge.proposal, Y(year)),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result.status)}`);
  return result;
}

function mergeAt(root: DomainProject, year: number, targetIds: readonly string[], laterAnchors?: MergeLaterAnchors): DomainProject {
  return commitMerge(root, year, targetIds, laterAnchors).state;
}

/** ダイアログの一覧に出す、結合で消える地物ごとの後の年の錨の年。 */
function listedLaterAnchors(root: DomainProject, year: number, targetIds: readonly string[]): Record<string, number[]> {
  const ending = mergeEndingTargets(featuresAt(root, year), targetIds.map(fid));
  const fates = planMergeTargetFates(root.histories, ending, Y(year), MERGE_LATER_ANCHORS.EndAtMerge, calendar);
  return Object.fromEntries(
    fates.filter((f) => f.laterAnchorStarts.length > 0).map((f) => [String(f.featureId), f.laterAnchorStarts.map((t) => t.year)]),
  );
}

const p = leafTile('P', 0, 0, 10, 10, 'N');
const q = leafTile('Q', 10, 0, 10, 10, 'N', [p]);
const s = leafTile('S', 20, 0, 10, 10, 'R', [q]);
const nAgg = aggregate('N', ['P', 'Q']);
const nLater = renamed(nAgg, '後の N');
const r0 = hist('R', [[0, null, [aggregate('R', ['S'])], []]]);
const s0 = hist('S', [[0, null, [s.feature], s.vertices]]);

/** 国 N（州 P・Q）が 3500 年からの錨（名前を変えた）を持ち、州 P・Q もそれぞれ 3500 年からの錨（名前を変えた）を持つ。 */
function nWithLaterAnchors(): DomainProject {
  return project([
    hist('N', [[0, null, [nAgg], []], [3500, null, [nLater], []]]),
    hist('P', [[0, null, [p.feature], p.vertices], [3500, null, [renamed(p.feature, '後の P')], p.vertices]]),
    hist('Q', [[0, null, [q.feature], q.vertices], [3500, null, [renamed(q.feature, '後の Q')], q.vertices]]),
    r0,
    s0,
  ]);
}

describe('結合した年で終わらせる（既定）: 消える地物の後の年の錨は無くなり、下位領域の後の年の錨は結果地物の下へ移る', () => {
  it('国 N・州 P・Q がそれぞれ 3500 年からの錨を持つ形', () => {
    const root = nWithLaterAnchors();
    expect(inconsistenciesOf(root)).toEqual([]);
    expect(listedLaterAnchors(root, 3200, ['N', 'R'])).toEqual({ N: [3500] });
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3500, ['N', 'R'])).toEqual([]);
    expect(parentAt(next, 3500, 'P')).toBe('RES1');
    expect(parentAt(next, 3500, 'Q')).toBe('RES1');
    expect(byIdAt(next, 3500).get('P')?.attributes.name).toBe('後の P');
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['P', 'Q', 'S']);
    // 結合した年より前の記録は元のまま。
    expect(parentAt(next, 3199, 'P')).toBe('N');
  });

  it('国 N だけが 3500 年からの錨を持ち、州 P・Q には無い形', () => {
    const root = project([
      hist('N', [[0, null, [nAgg], []], [3500, null, [nLater], []]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3500, ['N'])).toEqual([]);
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['P', 'Q', 'S']);
  });

  it('国 N に後の年の錨が無く、州 P だけに 3500 年からの錨がある形: P の 3500 年からの錨の上位領域も結果地物になる', () => {
    const root = project([
      hist('N', [[0, null, [nAgg], []]]),
      hist('P', [[0, null, [p.feature], p.vertices], [3500, null, [renamed(p.feature, '後の P')], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    expect(listedLaterAnchors(root, 3200, ['N', 'R'])).toEqual({});
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(parentAt(next, 3500, 'P')).toBe('RES1');
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['P', 'Q', 'S']);
  });

  it('時間的飛び地を挟んで後に戻る錨は残す: 国 N が 3300 年に終わり 3500 年に再び現れるなら、3500 年から N と州 P・Q が戻る', () => {
    const root = project([
      hist('N', [[0, 3300, [nAgg], []], [3500, null, [nAgg], []]]),
      hist('P', [[0, 3300, [p.feature], p.vertices], [3500, null, [p.feature], p.vertices]]),
      hist('Q', [[0, 3300, [q.feature], q.vertices], [3500, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    expect(listedLaterAnchors(root, 3200, ['N', 'R'])).toEqual({});
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    // 3300 年に州 P・Q が終わるので、結果地物の下位領域はその年から州 S だけ（B244）。
    expect(childIdsAt(next, 'RES1', 3299)).toEqual(['P', 'Q', 'S']);
    expect(childIdsAt(next, 'RES1', 3300)).toEqual(['S']);
    expect(parentAt(next, 3500, 'P')).toBe('N');
    expect(childIdsAt(next, 'N', 3500)).toEqual(['P', 'Q']);
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['S']);
  });

  it('国 N が連合 U の下に居た形: U のほかの下位領域が 3300 年に終わると、U はその年から自動で消える（B243）', () => {
    const v = leafTile('V', 0, 40, 10, 10, 'U');
    const root = project([
      hist('U', [[0, null, [aggregate('U', ['N', 'V'])], []], [3300, null, [aggregate('U', ['N'])], []]]),
      hist('N', [[0, null, [aggregate('N', ['P', 'Q'], 'U')], []], [3500, null, [renamed(aggregate('N', ['P', 'Q'], 'U'), '後の N')], []]]),
      hist('V', [[0, 3300, [v.feature], v.vertices]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(childIdsAt(next, 'U', 3200)).toEqual(['V']);
    expect(presentAt(next, 3299, ['U'])).toEqual(['U']);
    expect(presentAt(next, 3300, ['U', 'N'])).toEqual([]);
    expect(presentAt(next, 3500, ['U', 'N'])).toEqual([]);
  });

  it('結果地物の下位領域が全部終わると、結果地物もその年から自動で消える（B244）', () => {
    const root = project([
      hist('N', [[0, 3400, [aggregate('N', ['P'])], []]]),
      hist('P', [[0, 3400, [p.feature], p.vertices]]),
      hist('R', [[0, 3400, [aggregate('R', ['S'])], []]]),
      hist('S', [[0, 3400, [s.feature], s.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3399, ['RES1'])).toEqual(['RES1']);
    expect(presentAt(next, 3400, ['RES1', 'N', 'R'])).toEqual([]);
  });

  it('下位領域が後の年に終わる形: 結果地物の下位領域から、その年に外れる（B244 の国 Y の例）', () => {
    // 国 Y（郡 D・D2）の D が 3400 年に終わる（Y の 3400 年の錨は、D を終わらせたときにアプリが割った錨）。
    const d = leafTile('D', 0, 0, 10, 10, 'Y');
    const d2 = leafTile('D2', 10, 0, 10, 10, 'Y', [d]);
    const e = leafTile('E', 20, 0, 10, 10, 'B', [d2]);
    const root = project([
      hist('Y', [[0, null, [aggregate('Y', ['D', 'D2'])], []], [3400, null, [aggregate('Y', ['D2'])], []]]),
      hist('D', [[0, 3400, [d.feature], d.vertices]]),
      hist('D2', [[0, null, [d2.feature], d2.vertices]]),
      hist('B', [[0, null, [aggregate('B', ['E'])], []]]),
      hist('E', [[0, null, [e.feature], e.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    // Y の 3400 年の錨は子の並びだけが違う（中身は前と同じ）ので、後の年の錨として一覧に出さない（B246）。
    expect(listedLaterAnchors(root, 3200, ['Y', 'B'])).toEqual({});
    const next = mergeAt(root, 3200, ['Y', 'B']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(childIdsAt(next, 'RES1', 3399)).toEqual(['D', 'D2', 'E']);
    expect(childIdsAt(next, 'RES1', 3400)).toEqual(['D2', 'E']);
    expect(presentAt(next, 3400, ['Y'])).toEqual([]);
  });

  it('郡どうし（末端地物どうし）: 郡 L の 3500 年からの錨も無くなるので、結果地物と重ならず、競合解決のダイアログも出ない', () => {
    const l = leafTile('L', 0, 0, 10, 10);
    const m = leafTile('M', 10, 0, 10, 10, undefined, [l]);
    const root = project([
      hist('L', [[0, null, [l.feature], l.vertices], [3500, null, [renamed(l.feature, '後の L')], l.vertices]]),
      hist('M', [[0, null, [m.feature], m.vertices]]),
    ]);
    expect(listedLaterAnchors(root, 3200, ['L', 'M'])).toEqual({ L: [3500] });
    const next = mergeAt(root, 3200, ['L', 'M']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3500, ['L', 'M'])).toEqual([]);
    expect(presentAt(next, 3500, ['RES1'])).toEqual(['RES1']);
  });

  it('結合のダイアログの一覧の行: 消える地物ごとに、後の年の錨の年を言う', () => {
    const root = nWithLaterAnchors();
    expect(mergeLaterAnchorLines(root.histories, featuresAt(root, 3200), [fid('N'), fid('R')], Y(3200), calendar)).toEqual([
      '「agg-N」には、3500年からの錨があります。',
    ]);
    expect(mergeLaterAnchorLines(root.histories, featuresAt(root, 3600), [fid('N'), fid('R')], Y(3600), calendar)).toEqual([]);
  });

  it('結合した年より後に国 N へ加わる州 Z は、その年から結果地物の下に入る（B262。N の錨は子の並びだけが違うので後の年の錨に数えない）', () => {
    const z = leafTile('Z', 0, 20, 10, 10, 'N');
    const root = project([
      hist('N', [[0, null, [nAgg], []], [3500, null, [aggregate('N', ['P', 'Q', 'Z'])], []]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      hist('Z', [[3500, null, [z.feature], z.vertices]]),
      r0,
      s0,
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    expect(listedLaterAnchors(root, 3200, ['N', 'R'])).toEqual({});
    for (const laterAnchors of [MERGE_LATER_ANCHORS.EndAtMerge, MERGE_LATER_ANCHORS.Reappear]) {
      const next = mergeAt(root, 3200, ['N', 'R'], laterAnchors);
      expect(inconsistenciesOf(next)).toEqual([]);
      expect(presentAt(next, 3500, ['N'])).toEqual([]);
      expect(rawParentAt(next, 3500, 'Z')).toBe('RES1');
      expect(childIdsAt(next, 'RES1', 3499)).toEqual(['P', 'Q', 'S']);
      expect(childIdsAt(next, 'RES1', 3500)).toEqual(['P', 'Q', 'S', 'Z']);
    }
  });

  it('最上位だった郡 Z が 3500 年に国 N の下へ入る形: 3500 年より前は最上位のまま、3500 年から結果地物の下（B262）', () => {
    const zTop = leafTile('Z', 0, 20, 10, 10);
    const zInN = leafTile('Z', 0, 20, 10, 10, 'N');
    const root = project([
      hist('N', [[0, null, [nAgg], []], [3500, null, [aggregate('N', ['P', 'Q', 'Z'])], []]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      hist('Z', [[0, null, [zTop.feature], zTop.vertices], [3500, null, [zInN.feature], zInN.vertices]]),
      r0,
      s0,
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(rawParentAt(next, 3499, 'Z')).toBeUndefined();
    expect(rawParentAt(next, 3500, 'Z')).toBe('RES1');
    expect(childIdsAt(next, 'RES1', 3200)).toEqual(['P', 'Q', 'S']);
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['P', 'Q', 'S', 'Z']);
  });

  it('州 P が 3300 年に別の国 M の下へ移り、3400 年に国 N の下へ戻る形: 戻る年からまた結果地物の下（B262）', () => {
    const w = leafTile('W', 0, 40, 10, 10, 'M');
    const pInM = { ...p.feature, parentId: fid('M') };
    const root = project([
      hist('N', [
        [0, null, [nAgg], []],
        [3300, null, [aggregate('N', ['Q'])], []],
        [3400, null, [nAgg], []],
      ]),
      hist('M', [
        [0, null, [aggregate('M', ['W'])], []],
        [3300, null, [aggregate('M', ['W', 'P'])], []],
        [3400, null, [aggregate('M', ['W'])], []],
      ]),
      hist('W', [[0, null, [w.feature], w.vertices]]),
      hist('P', [
        [0, null, [p.feature], p.vertices],
        [3300, null, [pInM], p.vertices],
        [3400, null, [p.feature], p.vertices],
      ]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(rawParentAt(next, 3200, 'P')).toBe('RES1');
    expect(rawParentAt(next, 3300, 'P')).toBe('M');
    expect(rawParentAt(next, 3400, 'P')).toBe('RES1');
    expect(childIdsAt(next, 'RES1', 3300)).toEqual(['Q', 'S']);
    expect(childIdsAt(next, 'RES1', 3400)).toEqual(['P', 'Q', 'S']);
    expect(childIdsAt(next, 'M', 3300)).toEqual(['P', 'W']);
  });

  it('再び現れる: 3400 年に国 N へ加わる州 Z は、N が戻る 3500 年まで結果地物の下に居て、3500 年から N の下（B262）', () => {
    const zTop = leafTile('Z', 0, 20, 10, 10);
    const zInN = leafTile('Z', 0, 20, 10, 10, 'N');
    const nWithZ = aggregate('N', ['P', 'Q', 'Z']);
    const root = project([
      hist('N', [
        [0, null, [nAgg], []],
        [3400, null, [nWithZ], []],
        [3500, null, [renamed(nWithZ, '後の N')], []],
      ]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      hist('Z', [[0, null, [zTop.feature], zTop.vertices], [3400, null, [zInN.feature], zInN.vertices]]),
      r0,
      s0,
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    expect(listedLaterAnchors(root, 3200, ['N', 'R'])).toEqual({ N: [3500] });
    const next = mergeAt(root, 3200, ['N', 'R'], MERGE_LATER_ANCHORS.Reappear);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(rawParentAt(next, 3399, 'Z')).toBeUndefined();
    expect(rawParentAt(next, 3400, 'Z')).toBe('RES1');
    expect(childIdsAt(next, 'RES1', 3400)).toEqual(['P', 'Q', 'S', 'Z']);
    expect(rawParentAt(next, 3500, 'Z')).toBe('N');
    expect(childIdsAt(next, 'N', 3500)).toEqual(['P', 'Q', 'Z']);
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['S']);
  });

  it('郡どうし（末端地物どうし）: 3500 年に郡 L の下へ入る郡 D は、その年から結果地物の下に入り、結果地物はその年から集約地物と直轄領になる（B262）', () => {
    // 郡 L は 3500 年に郡 D を下位領域に得て、集約地物と直轄領（LD）になる。3200 年に L と M を合体する。
    const l = leafTile('L', 0, 0, 10, 10);
    const m = leafTile('M', 10, 0, 10, 10, undefined, [l]);
    const dTop = leafTile('D', 0, 20, 10, 10);
    const dInL = leafTile('D', 0, 20, 10, 10, 'L');
    const ld = leafTile('LD', 0, 0, 10, 10, 'L', [l]);
    const root = project([
      hist('L', [[0, null, [l.feature], l.vertices], [3500, null, [aggregate('L', ['LD', 'D'])], []]]),
      hist('LD', [[3500, null, [{ ...ld.feature, directDomain: true as const }], ld.vertices]]),
      hist('M', [[0, null, [m.feature], m.vertices]]),
      hist('D', [[0, null, [dTop.feature], dTop.vertices], [3500, null, [dInL.feature], dInL.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['L', 'M']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3500, ['L', 'LD'])).toEqual([]);
    expect(byIdAt(next, 3499).get('RES1')?.kind).toBe('leaf');
    expect(rawParentAt(next, 3499, 'D')).toBeUndefined();
    expect(byIdAt(next, 3500).get('RES1')?.kind).toBe('aggregate');
    expect(rawParentAt(next, 3500, 'D')).toBe('RES1');
    const kids = childIdsAt(next, 'RES1', 3500);
    expect(kids).toHaveLength(2);
    expect(kids).toContain('D');
    const directDomain = byIdAt(next, 3500).get(kids.find((id) => id !== 'D') ?? '');
    expect(directDomain?.kind === 'leaf' && directDomain.directDomain === true).toBe(true);
  });

  it('消える地物が途中の年だけ末端地物に戻る形: 結果地物は、下位領域が 1 つも居ない間だけ居なくなり、下位領域が加わる年に戻る（B262）', () => {
    // 郡 L は 3100 年に郡 D を下位領域に得て集約地物と直轄領（LD）になり、3300 年に D が離れて末端地物に戻り、3500 年に
    // 郡 D2 を得てまた集約地物と直轄領になる。国 R（州 S）は 3250 年に終わる。3200 年に L と R を合体する。
    const l = leafTile('L', 0, 0, 10, 10);
    const ld = { ...leafTile('LD', 0, 0, 10, 10, 'L', [l]).feature, directDomain: true as const };
    const dTop = leafTile('D', 0, 20, 10, 10);
    const dInL = leafTile('D', 0, 20, 10, 10, 'L');
    const d2Top = leafTile('D2', 20, 20, 10, 10);
    const d2InL = leafTile('D2', 20, 20, 10, 10, 'L');
    const root = project([
      hist('L', [
        [0, null, [l.feature], l.vertices],
        [3100, null, [aggregate('L', ['LD', 'D'])], []],
        [3300, null, [l.feature], l.vertices],
        [3500, null, [aggregate('L', ['LD', 'D2'])], []],
      ]),
      hist('LD', [[3100, 3300, [ld], l.vertices], [3500, null, [ld], l.vertices]]),
      hist('D', [
        [0, null, [dTop.feature], dTop.vertices],
        [3100, null, [dInL.feature], dInL.vertices],
        [3300, null, [dTop.feature], dTop.vertices],
      ]),
      hist('D2', [[0, null, [d2Top.feature], d2Top.vertices], [3500, null, [d2InL.feature], d2InL.vertices]]),
      hist('R', [[0, 3250, [aggregate('R', ['S'])], []]]),
      hist('S', [[0, 3250, [s.feature], s.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['L', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3200, ['L', 'R'])).toEqual([]);
    expect(childIdsAt(next, 'RES1', 3200)).toEqual(['D', 'LD', 'S']);
    expect(childIdsAt(next, 'RES1', 3250)).toEqual(['D', 'LD']);
    // 3300〜3500 年は、L の下位領域が 1 つも居なかった（L は末端地物）ので、結果地物も居ない。
    expect(presentAt(next, 3300, ['RES1', 'L', 'LD'])).toEqual([]);
    expect(presentAt(next, 3499, ['RES1'])).toEqual([]);
    expect(rawParentAt(next, 3300, 'D')).toBeUndefined();
    // 3500 年に D2 が加わる年から、結果地物は D2 と直轄領を下位領域にして戻る。
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['D2', 'LD']);
    expect(rawParentAt(next, 3500, 'D2')).toBe('RES1');
  });

  it('形を無くした年の中身の無い錨（地物が載っていない）は、後の年の錨に数えない。「再び現れる」でもその年に現れない（B287）', () => {
    // 郡 L は 3000 年に形を無くした（頂点の削除・最後の外周の削除の確定が、L の載っていない 3000 年の錨を残す）。
    const l = leafTile('L', 0, 0, 10, 10);
    const m = leafTile('M', 10, 0, 10, 10, undefined, [l]);
    const root = project([
      hist('L', [[0, null, [l.feature], l.vertices], [3000, null, [], []]]),
      hist('M', [[0, null, [m.feature], m.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    expect(listedLaterAnchors(root, 2000, ['L', 'M'])).toEqual({});
    expect(mergeLaterAnchorLines(root.histories, featuresAt(root, 2000), [fid('L'), fid('M')], Y(2000), calendar)).toEqual([]);
    for (const laterAnchors of [MERGE_LATER_ANCHORS.EndAtMerge, MERGE_LATER_ANCHORS.Reappear]) {
      const next = mergeAt(root, 2000, ['L', 'M'], laterAnchors);
      expect(inconsistenciesOf(next)).toEqual([]);
      expect(presentAt(next, 2000, ['L', 'M', 'RES1'])).toEqual(['RES1']);
      expect(presentAt(next, 3000, ['L', 'M', 'RES1'])).toEqual(['RES1']);
    }
  });

  it('B264: 戻った国が新しく空になる区間の錨だけを切る', () => {
    // 3500 年に戻る R は、3600 年に S が終わると X だけになる。3700 年に Z が加わる。
    // 3200 年に R と X を結合して X が終わると、R の 3600〜3700 年だけが新しく空になる。
    const sh = leafTile('S', 0, 0, 10, 10, 'R');
    const x1 = leafTile('X1', 10, 0, 10, 10, 'X', [sh]);
    const z = leafTile('Z', 30, 0, 10, 10, 'R');
    const r = aggregate('R', ['S']);
    const returningR = (child: string): Feature => renamed(aggregate('R', [child]), '後の国 R');
    const x = aggregate('X', ['X1']);
    const root = project([
      hist('R', [
        [0, 3300, [r], []],
        [3500, 3600, [returningR('S')], []],
        [3600, 3700, [returningR('X')], []],
        [3700, null, [returningR('Z')], []],
      ]),
      hist('S', [[0, 3300, [sh.feature], sh.vertices], [3500, 3600, [sh.feature], sh.vertices]]),
      hist('X', [[0, 3600, [x], []], [3600, 3700, [{ ...x, parentId: fid('R') }], []], [3700, null, [x], []]]),
      hist('X1', [[0, null, [x1.feature], x1.vertices]]),
      hist('Z', [[3700, null, [z.feature], z.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    expect(childIdsAt(root, 'R', 3600)).toEqual(['X']);

    const done = commitMerge(root, 3200, ['R', 'X'], MERGE_LATER_ANCHORS.EndAtMerge);
    const next = done.state;
    const rSeries = next.histories.find((h) => h.featureId === fid('R'))!.series;
    // 実効の断面では空の錨が残っても R は見えない。保存する生記録の区間を直接見る。
    expect(rSeries.entries.map((entry) => [entry.start.year, entry.end?.year ?? null])).toEqual([
      [0, 3200],
      [3500, 3600],
      [3700, null],
    ]);
    expect(childIdsAt(next, 'R', 3500)).toEqual(['S']);
    expect(childIdsAt(next, 'R', 3700)).toEqual(['Z']);
    expect(inconsistenciesOf(next)).toEqual([]);

    const undone = done.command.undo(next).state;
    expect(undone).toEqual(root);
    expect(done.command.redo(undone).state).toEqual(next);
  });

  it('B302: 再び現れる国へ州が戻り、片方の国が先に終わる形では、結果地物は下位領域の居ない間だけ居なくなる', () => {
    // 郡 P は国 N のただ 1 つの下位領域、郡 S は国 R のただ 1 つの下位領域。
    // 1400 年に N・R の名前を変え、N は 1500 年、R は 1800 年に終わる（州はその年から最上位）。
    // 1300 年に N・R を結合して「再び現れる」を選ぶと、1400 年に P・S は元の国へ戻る。
    const pp = leafTile('P', 0, 0, 10, 10, 'N');
    const ppTop = leafTile('P', 0, 0, 10, 10);
    const ss = leafTile('S', 10, 0, 10, 10, 'R', [pp]);
    const ssTop = leafTile('S', 10, 0, 10, 10, undefined, [pp]);
    const root = project([
      hist('N', [[0, null, [aggregate('N', ['P'])], []], [1400, 1500, [renamed(aggregate('N', ['P']), '後の N')], []]]),
      hist('R', [[0, null, [aggregate('R', ['S'])], []], [1400, 1800, [renamed(aggregate('R', ['S']), '後の R')], []]]),
      hist('P', [[0, null, [pp.feature], pp.vertices], [1500, null, [ppTop.feature], ppTop.vertices]]),
      hist('S', [[0, null, [ss.feature], ss.vertices], [1800, null, [ssTop.feature], ssTop.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 1300, ['N', 'R'], MERGE_LATER_ANCHORS.Reappear);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(childIdsAt(next, 'RES1', 1300)).toEqual(['P', 'S']);
    expect(parentAt(next, 1400, 'P')).toBe('N');
    expect(parentAt(next, 1400, 'S')).toBe('R');
    // 1400〜1500 年は P・S とも元の国の下なので、結果地物の下位領域は 1 つも居ない。
    expect(presentAt(next, 1400, ['RES1'])).toEqual([]);
    expect(presentAt(next, 1499, ['RES1'])).toEqual([]);
    // N・R が利用者の操作で終わった年からは、州は最上位のまま（所有者の答え 2026-12-11）。
    // 結果地物の下位領域は戻らないので、結果地物も 1400 年から居ないまま。
    expect(presentAt(next, 1500, ['RES1', 'N'])).toEqual([]);
    expect(parentAt(next, 1500, 'P')).toBeUndefined();
    expect(parentAt(next, 1800, 'S')).toBeUndefined();
    expect(presentAt(next, 1800, ['RES1', 'R'])).toEqual([]);
  });

  it('取り消すと結合の前の記録に戻り、やり直すと同じ結果になる', () => {
    const root = nWithLaterAnchors();
    const done = commitMerge(root, 3200, ['N', 'R']);
    if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status);
    const undone = done.command.undo(done.state).state;
    expect(projectsEqual(undone, root)).toBe(true);
    const redone = done.command.execute(undone).state;
    expect(projectsEqual(redone, done.state)).toBe(true);
    expect(inconsistenciesOf(redone)).toEqual([]);
  });
});

describe('後の年の錨の年から、同じ地物として再び現れる: 結合した年から後の年の錨の年までは時間的飛び地', () => {
  const REAPPEAR = MERGE_LATER_ANCHORS.Reappear;

  it('国 N・州 P・Q がそれぞれ 3500 年からの錨を持つ形: 3500 年から N が戻り、P・Q も N の下に戻る', () => {
    const root = nWithLaterAnchors();
    const next = mergeAt(root, 3200, ['N', 'R'], REAPPEAR);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3200, ['N'])).toEqual([]);
    expect(presentAt(next, 3499, ['N'])).toEqual([]);
    expect(parentAt(next, 3499, 'P')).toBe('RES1');
    expect(byIdAt(next, 3500).get('N')?.attributes.name).toBe('後の N');
    expect(parentAt(next, 3500, 'P')).toBe('N');
    expect(parentAt(next, 3500, 'Q')).toBe('N');
    expect(childIdsAt(next, 'N', 3500)).toEqual(['P', 'Q']);
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['S']);
    // 国 R は後の年の錨を持たないので、結合した年で終わる。
    expect(presentAt(next, 3500, ['R'])).toEqual([]);
  });

  it('国 N だけが 3500 年からの錨を持ち、州 P・Q には無い形: N の 3500 年の錨に書かれた P・Q も、その年から N の下に戻る', () => {
    const root = project([
      hist('N', [[0, null, [nAgg], []], [3500, null, [nLater], []]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    const next = mergeAt(root, 3200, ['N', 'R'], REAPPEAR);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(parentAt(next, 3499, 'P')).toBe('RES1');
    expect(parentAt(next, 3500, 'P')).toBe('N');
    expect(parentAt(next, 3500, 'Q')).toBe('N');
    expect(childIdsAt(next, 'RES1', 3500)).toEqual(['S']);
  });

  it('国 N に後の年の錨が無く、州 P だけにある形: N は戻らないので、P の 3500 年からの錨の上位領域は結果地物', () => {
    const root = project([
      hist('N', [[0, null, [nAgg], []]]),
      hist('P', [[0, null, [p.feature], p.vertices], [3500, null, [renamed(p.feature, '後の P')], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    const next = mergeAt(root, 3200, ['N', 'R'], REAPPEAR);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3500, ['N'])).toEqual([]);
    expect(parentAt(next, 3500, 'P')).toBe('RES1');
  });

  it('国 N が連合 U の下に居た形: U はほかの下位領域が終わる 3300 年から居なくなり、N が戻る 3500 年に U も戻る', () => {
    const v = leafTile('V', 0, 40, 10, 10, 'U');
    const nInU = aggregate('N', ['P', 'Q'], 'U');
    const root = project([
      hist('U', [[0, null, [aggregate('U', ['N', 'V'])], []], [3300, null, [aggregate('U', ['N'])], []]]),
      hist('N', [[0, null, [nInU], []], [3500, null, [renamed(nInU, '後の N')], []]]),
      hist('V', [[0, 3300, [v.feature], v.vertices]]),
      hist('P', [[0, null, [p.feature], p.vertices]]),
      hist('Q', [[0, null, [q.feature], q.vertices]]),
      r0,
      s0,
    ]);
    const next = mergeAt(root, 3200, ['N', 'R'], REAPPEAR);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(childIdsAt(next, 'U', 3200)).toEqual(['V']);
    expect(presentAt(next, 3300, ['U'])).toEqual([]);
    expect(presentAt(next, 3500, ['U', 'N'])).toEqual(['U', 'N']);
    expect(parentAt(next, 3500, 'N')).toBe('U');
    expect(childIdsAt(next, 'U', 3500)).toEqual(['N']);
  });

  it('アプリが帳簿のために割っただけの錨（子の並びだけが違う）からは戻らない（B246）', () => {
    const d = leafTile('D', 0, 0, 10, 10, 'Y');
    const d2 = leafTile('D2', 10, 0, 10, 10, 'Y', [d]);
    const e = leafTile('E', 20, 0, 10, 10, 'B', [d2]);
    const root = project([
      hist('Y', [[0, null, [aggregate('Y', ['D', 'D2'])], []], [3400, null, [aggregate('Y', ['D2'])], []]]),
      hist('D', [[0, 3400, [d.feature], d.vertices]]),
      hist('D2', [[0, null, [d2.feature], d2.vertices]]),
      hist('B', [[0, null, [aggregate('B', ['E'])], []]]),
      hist('E', [[0, null, [e.feature], e.vertices]]),
    ]);
    const next = mergeAt(root, 3200, ['Y', 'B'], REAPPEAR);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3400, ['Y'])).toEqual([]);
    expect(childIdsAt(next, 'RES1', 3400)).toEqual(['D2', 'E']);
  });

  it('郡どうし: 郡 L が 3500 年に戻り、結果地物と重なる所は競合解決のダイアログで決める', () => {
    const l = leafTile('L', 0, 0, 10, 10);
    const m = leafTile('M', 10, 0, 10, 10, undefined, [l]);
    const root = project([
      hist('L', [[0, null, [l.feature], l.vertices], [3500, null, [renamed(l.feature, '後の L')], l.vertices]]),
      hist('M', [[0, null, [m.feature], m.vertices]]),
    ]);
    const ids = idPorts();
    const merge = buildMergeProposal({
      features: featuresAt(root, 3200),
      vertices: createVertexStore(verticesAt(root, 3200)),
      targetIds: [fid('L'), fid('M')],
      parentDecision: parentNone,
      propertyDecision: { kind: PROPERTY_DECISION.Inherit, sourceId: fid('M') },
      ids,
      laterAnchors: REAPPEAR,
    });
    if (merge.status !== MERGE_STATUS.Proposal) throw new Error('提案が断られた');
    const proposal = toMergeEditProposal(merge.proposal, Y(3200));
    const binding = createLiveMergeBinding({ getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId });
    const first = binding.startProcess(proposal);
    if (first.status !== PROCESS_STATUS.ConflictsPending) throw new Error(`競合で止まらなかった: ${first.status}`);
    expect(first.conflicts.map((c) => (c.slices ?? []).map((t) => t.year))).toEqual([[3500]]);
    const result = binding.applyResolutionsFor(proposal)(
      first.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: fid('L'), adjustFeatureId: merge.proposal.resultFeatureId })),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(inconsistenciesOf(result.state)).toEqual([]);
    expect(presentAt(result.state, 3499, ['L'])).toEqual([]);
    expect(presentAt(result.state, 3500, ['L'])).toEqual(['L']);
  });
});

describe('結合: 審査の指摘（消える地物が後の年の錨で指していた上位領域・先に戻った地物の上位領域）', () => {
  it('結合した年で終わらせる: 郡 X が 3400 年の錨で上位領域 Q の下へ移るなら、Q の 3400 年の下位領域からも X を外す', () => {
    // 郡 X・D は 3200 年には最上位で隣り合う。郡 E は上位領域 Q の下。X は 3400 年に離れた所へ形を移し、Q の下へ入る。
    const x = leafTile('X', 0, 0, 10, 10);
    const d = leafTile('D', 10, 0, 10, 10, undefined, [x]);
    const e = leafTile('E', 0, 40, 10, 10, 'Q');
    const xLater = leafTile('Xb', 20, 40, 10, 10, 'Q');
    const root = project([
      hist('Q', [[0, null, [aggregate('Q', ['E'])], []], [3400, null, [aggregate('Q', ['E', 'X'])], []]]),
      hist('E', [[0, null, [e.feature], e.vertices]]),
      hist('X', [[0, null, [x.feature], x.vertices], [3400, null, [{ ...xLater.feature, id: fid('X') }], xLater.vertices]]),
      hist('D', [[0, null, [d.feature], d.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['X', 'D']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3400, ['X'])).toEqual([]);
    expect(childIdsAt(next, 'Q', 3400)).toEqual(['E']);
  });

  it('再び現れる: 国 N が 3400 年に国 R の下へ戻り、R が戻るのは 3500 年なら、N は 3400〜3500 年だけ最上位になる', () => {
    // N（郡 P）と R（郡 S）。N は 3400 年に R の下へ移る（R の 3400 年の錨は下位領域が加わっただけ）。R は 3500 年に改名する。
    const pN = leafTile('P', 0, 0, 10, 10, 'N');
    const sR = leafTile('S', 10, 0, 10, 10, 'R', [pN]);
    const root = project([
      hist('N', [[0, null, [aggregate('N', ['P'])], []], [3400, null, [aggregate('N', ['P'], 'R')], []]]),
      hist('P', [[0, null, [pN.feature], pN.vertices]]),
      hist('R', [
        [0, null, [aggregate('R', ['S'])], []],
        [3400, null, [aggregate('R', ['S', 'N'])], []],
        [3500, null, [renamed(aggregate('R', ['S', 'N']), '後の R')], []],
      ]),
      hist('S', [[0, null, [sR.feature], sR.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['N', 'R'], MERGE_LATER_ANCHORS.Reappear);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3400, ['N', 'R'])).toEqual(['N']);
    expect(parentAt(next, 3400, 'N')).toBeUndefined();
    // 上位領域が存在しない年も、記録はその上位領域を指したまま（所属を外す歴史の錨を書かない。B191-3）。
    expect(rawParentAt(next, 3400, 'N')).toBe('R');
    expect(parentAt(next, 3500, 'N')).toBe('R');
  });
});

describe('結合: 再審査の指摘（時間的飛び地を挟んで戻る結合の主体の下位領域の一覧）', () => {
  it('結合した年で終わらせる: 国 R が 3500 年に戻り、3600 年に R の下の上位領域 Q が消えるなら、R の 3600 年の一覧からも Q を外す', () => {
    // 国 R（州 S）は 3300 年に一度終わり、3500 年に改名して S と戻る。3600 年に上位領域 Q が R の下に入り、国 X（郡 X1）が
    // Q の下へ入る。3200 年に隣り合う X と R を結合して最上位に置き、結合した年で終わらせる。
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    const sR = leafTile('S', 10, 0, 10, 10, 'R', [x1]);
    const root = project([
      hist('R', [
        [0, 3300, [aggregate('R', ['S'])], []],
        [3500, null, [renamed(aggregate('R', ['S']), '後の R')], []],
        [3600, null, [renamed(aggregate('R', ['S', 'Q']), '後の R')], []],
      ]),
      hist('S', [[0, 3300, [sR.feature], sR.vertices], [3500, null, [sR.feature], sR.vertices]]),
      hist('Q', [[3600, null, [aggregate('Q', ['X'], 'R')], []]]),
      hist('X', [[0, null, [aggregate('X', ['X1'])], []], [3600, null, [aggregate('X', ['X1'], 'Q')], []]]),
      hist('X1', [[0, null, [x1.feature], x1.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).toEqual([]);
    const next = mergeAt(root, 3200, ['X', 'R']);
    expect(inconsistenciesOf(next)).toEqual([]);
    expect(presentAt(next, 3600, ['R', 'Q', 'X'])).toEqual(['R']);
    expect(childIdsAt(next, 'R', 3600)).toEqual(['S']);
  });
});

describe('結合: 前から食い違いのある記録の一覧は、合体した年より前の年では揃え直さない（B359）', () => {
  it('B359: 置き場の一覧の食い違いは、合体した年より前の年では直さない', () => {
    const c = leafTile('C', 0, 40, 10, 10, 'U');
    const root = project([
      hist('U', [[1000, null, [aggregate('U', [])], []]]),
      hist('C', [[1000, null, [c.feature], c.vertices]]),
      hist('N', [[1000, null, [aggregate('N', ['P'])], []]]),
      hist('P', [[1000, null, [p.feature], p.vertices]]),
      hist('R', [[1000, null, [aggregate('R', ['S'])], []]]),
      hist('S', [[1000, null, [s.feature], s.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).not.toEqual([]);
    expect(childIdsAt(root, 'U', 3100)).toEqual([]);
    const next = commitMerge(root, 3200, ['N', 'R'], undefined, parentExisting(fid('U'))).state;
    // 合体した年より前は書かれたまま。確定の年以後は全部の子を揃える。
    expect(childIdsAt(next, 'U', 3100)).toEqual([]);
    expect(childIdsAt(next, 'U', 3199)).toEqual([]);
    expect(childIdsAt(next, 'U', 3200)).toEqual(['C', 'RES1']);
    expect(parentAt(next, 3200, 'RES1')).toBe('U');
    // 前の年の食い違いは残る（直していない）。
    expect(inconsistenciesOf(next)).not.toEqual([]);
  });

  it('B359: 切った上位領域の上位領域の一覧の食い違いは、合体した年より前の年では直さない', () => {
    // 連合 W の一覧に国 U が載っていない食い違い。3200 年に U のただ 1 つの下位領域 N を R と合体すると
    // U は下位領域を全部失って切られ、W の一覧は U の出入りだけを全部の年で揃える相手になる。
    const v = leafTile('V', 0, 40, 10, 10, 'W');
    const root = project([
      hist('W', [[1000, null, [aggregate('W', ['V'])], []]]),
      hist('V', [[1000, null, [v.feature], v.vertices]]),
      hist('U', [[1000, null, [aggregate('U', ['N'], 'W')], []]]),
      hist('N', [[1000, null, [aggregate('N', ['P'], 'U')], []]]),
      hist('P', [[1000, null, [p.feature], p.vertices]]),
      hist('R', [[1000, null, [aggregate('R', ['S'])], []]]),
      hist('S', [[1000, null, [s.feature], s.vertices]]),
    ]);
    expect(inconsistenciesOf(root)).not.toEqual([]);
    expect(childIdsAt(root, 'W', 3100)).toEqual(['V']);
    const next = mergeAt(root, 3200, ['N', 'R']);
    expect(childIdsAt(next, 'W', 3100)).toEqual(['V']);
    expect(childIdsAt(next, 'W', 3200)).toEqual(['V']);
    expect(childIdsAt(next, 'RES1', 3200)).toEqual(['P', 'S']);
    expect(inconsistenciesOf(next)).not.toEqual([]);
  });
});
