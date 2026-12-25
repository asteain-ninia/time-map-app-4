// 所属変更の後の年の記録（B160。2026-11-08 の 2 回目のバグ狩り 1-1）。
//
// 材料は、国（集約地物）と州（末端）がそれぞれ自分の歴史の錨を持つ形（ファイルを開いた後の形。B58）。
// 正統ノル王国 N を 3400 年で終わらせたあと、3200 年にペレッサ P をデーレ共和国 D へ移すと、
// 確定は 3200 年の記録だけを書き換えていたので、P の次の記録（3400 年の「終わったことにする」で
// 最上位になった記録）から P は最上位へ戻るのに、D の子の並びには 3400 年以降も P が残り、
// 保存の前の確認と開き直しの検査が「子の並びの食い違い」と言っていた。
//
// 決めた動き（素性の欄の引き継ぎ §5.55 と同じ考え方）: 移す地物の後の記録の所属が
// **移す前の所属のまま**なら新しい所属へ引き継ぎ、**本当に変わっている記録**で止める。
// 移す前の上位領域がその年に居ないので最上位になっていた記録（「○年に終わったことにする」の
// 結果）は、本当の変更ではなく続きとみなして引き継ぐ。止まった先では、行き先の子の並びから外す。
// 新しく作った上位領域が後の年に下位領域を全部失うなら、その年で終わる。

import { describe, expect, it } from 'vitest';

import { effectiveParentId } from '../hierarchy/effective-parent';
import { createAnchorEntry, resolveAt, setEnd, type AnchorSeries } from '../anchor-series';
import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../affiliation/decision';
import { planEmptiedParents } from '../affiliation/emptied-parents';
import { aggregatesAbsentAfterMove } from '../affiliation/preview';
import { editFeatureInterval } from '../affiliation/interval-edit';
import { endRunAt } from '../affiliation/series-intervals';
import {
  CARRY_DESTINATION,
  carryDestinationOfDecision,
  createdAggregateEndsAt,
  planParentCarry,
  upcomingParentAbsence,
} from '../affiliation/parent-carry';
import { AffiliationDirectDomainError } from '../affiliation/direct-domain-refusal';
import { AffiliationParentCycleError } from '../affiliation/parent-cycle-refusal';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { propertyInherit } from '../merge/decision';
import { MERGE_STATUS, buildMergeProposal, toMergeEditProposal } from '../merge/proposal';
import { aggregate, anchorOf, eachInOwnSeries, fid, leafTile } from '../deletion/fixtures';
import { createLeafFeature, isTopLevelByUser, withKindLabel, type Feature } from '../feature';
import { existingSliceAt } from '../hierarchy/existence';
import { validateHierarchy } from '../hierarchy/validate';
import { createIdGeneratorState } from '../id-generator';
import { asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { parseManifest, PARSE_OUTCOME } from '../persistence';
import { projectsEqual, serialize, type DomainProject, type FeatureHistory } from '../persistence/serialize';
// deserialize は persistence の内側専用（R8）。このテストが自分で書き出した保存形を読むときだけ使う
// （persistence/round-trip.test.ts と同じ使い方）。
// eslint-disable-next-line no-restricted-imports
import { deserialize } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertexStore, type Vertex } from '../vertex';

import { applyMergeProposal } from './apply-merge-proposal';
import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';

const calendar = getCalendar('gregorian');
const y = timePointYear;
/**
 * 材料を、どの地物も自分の歴史の錨を持つ形（ファイルを開いた後の形。B58）にする。材料は国の歴史の錨に州を並べて
 * 書き、ここで州ごとの歴史の錨へ写す（錨の区切りはそのまま）。
 */
function aligned(root: DomainProject): DomainProject {
  return { ...root, histories: eachInOwnSeries(root.histories, calendar) };
}

/** 行き先が既にある上位領域（引き継ぎの計画に渡す形）。 */
const toExisting = (id: string) => ({ kind: CARRY_DESTINATION.Existing, parentId: fid(id) }) as const;

interface Tile {
  feature: Feature;
  vertices: Vertex[];
}

/** 国 N（州 P・Q・E・G）、国 D（州 D1）、国 R（州 R1）。どれも 0 年から無期限。 */
function tiles(): Record<string, Tile> {
  const P = leafTile('P', 0, 0, 10, 10, 'N');
  const Q = leafTile('Q', 10, 0, 10, 10, 'N', [P]);
  const E = leafTile('E', 20, 0, 10, 10, 'N', [Q]);
  return {
    P,
    Q,
    E,
    G: leafTile('G', 30, 0, 10, 10, 'N', [E]),
    D1: leafTile('D1', 0, 40, 10, 10, 'D'),
    R1: leafTile('R1', 0, 80, 10, 10, 'R'),
  };
}

function nationSeries(
  id: string,
  kids: readonly string[],
  t: Record<string, Tile>,
  starts: readonly number[],
): FeatureHistory {
  const features = [aggregate(id, kids), ...kids.map((k) => t[k]!.feature)];
  const vertices = kids.flatMap((k) => t[k]!.vertices);
  return {
    featureId: fid(id),
    series: {
      entries: starts.map((s) => createAnchorEntry(anchorOf(`anc-${id}-${s}`, features, vertices), y(s), null)),
    },
  };
}

/**
 * 国の歴史の錨に州を並べて書いた材料（{@link aligned} を通す前）。`nStarts`: N の錨の始まり（3500 を足すと、州にも
 * 3500 年の錨ができる。「ペレッサに 3500 年の記録を作った」形）。
 */
function rawProject(nStarts: readonly number[] = [0]): DomainProject {
  const t = tiles();
  return {
    histories: [
      nationSeries('N', ['P', 'Q', 'E', 'G'], t, nStarts),
      nationSeries('D', ['D1'], t, [0]),
      nationSeries('R', ['R1'], t, [0]),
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

/** {@link rawProject} を、どの地物も自分の歴史の錨を持つ形にしたもの。 */
function project(nStarts: readonly number[] = [0]): DomainProject {
  return aligned(rawProject(nStarts));
}

/** 「○年に終わったことにする」と同じ（その年から先の途切れずに続く記録をまとめて終わらせる）。 */
function endHere(root: DomainProject, id: string, year: number): DomainProject {
  const own = root.histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(own.series, y(year), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  const result = editFeatureInterval(
    root.histories,
    fid(id),
    (s: AnchorSeries) => endRunAt(s, fid(id), anchorId, y(year), calendar),
    calendar,
  );
  if (!result.ok) throw new Error('end failed');
  return { ...root, histories: result.histories };
}

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

/** その年に存在する地物（下位領域の居ない集約地物は、記録があっても存在しない。問 2）。 */
function standingAt(root: DomainProject, year: number): readonly Feature[] {
  return existingSliceAt(root.histories, y(year), calendar).features;
}

/** その年の親（最上位なら null、その年に存在しなければ 'absent'）。 */
// その年の実効の上位領域で読む（上位領域がその年に存在しなければ最上位。B191。記録の所属は書き換えない）。
function parentAt(root: DomainProject, id: string | FeatureId, year: number): string | null {
  const slice = standingAt(root, year);
  const f = slice.find((x) => x.id === (typeof id === 'string' ? fid(id) : id));
  if (f === undefined) return 'absent';
  const p = effectiveParentId(f, new Set(slice.map((x) => x.id)));
  return p === undefined ? null : String(p);
}

/** その年の記録に書かれた所属（読む側の読み替えをしない。最上位なら null、居なければ 'absent'）。 */
function rawParentAt(root: DomainProject, id: string, year: number): string | null {
  const f = featuresAt(root, year).find((x) => x.id === fid(id));
  if (f === undefined) return 'absent';
  return f.parentId === undefined ? null : String(f.parentId);
}

/** その年に存在する地物の種類（存在しなければ undefined。下位領域の居ない集約地物は、記録があっても存在しない）。 */
function kindAt(root: DomainProject, id: string, year: number): string | undefined {
  return existingSliceAt(root.histories, y(year), calendar).features.find((x) => x.id === fid(id))?.kind;
}

/**
 * その年に存在する上位領域の、存在する下位領域（その年に存在しなければ 'absent'）。記録に書かれた下位領域の一覧が所属と
 * 合うことは、読み込みの検査（`issues`）で見る。
 */
function childIdsAt(root: DomainProject, id: string | FeatureId, year: number): string[] | 'absent' {
  const slice = standingAt(root, year);
  const self = typeof id === 'string' ? fid(id) : id;
  if (!slice.some((x) => x.id === self)) return 'absent';
  return slice.filter((x) => x.parentId === self).map((x) => String(x.id)).sort();
}

/** その年の記録に書かれた下位領域の一覧（記録が無ければ 'absent'）。 */
function listedChildIdsAt(root: DomainProject, id: string, year: number): string[] | 'absent' {
  const f = featuresAt(root, year).find((x) => x.id === fid(id));
  if (f === undefined) return 'absent';
  return f.kind === 'aggregate' ? f.childIds.map(String).sort() : [];
}

/** 確定の前 `before` はその年に存在し、後 `after` は存在しない集約地物（並べ替え済み）。 */
function goneAt(before: DomainProject, after: DomainProject, year: number): string[] {
  const now = new Set(standingAt(after, year).map((f) => f.id));
  return standingAt(before, year).flatMap((f) => (f.kind === 'aggregate' && !now.has(f.id) ? [String(f.id)] : [])).sort();
}

function reparent(root: DomainProject, ids: readonly string[], decision: ParentDecision, year: number) {
  const r = buildAffiliationProposalForTargets(featuresAt(root, year), ids.map(fid), decision, {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(verticesAt(root, year)),
  });
  if (r.status !== 'proposal') throw new Error(`proposal rejected: ${JSON.stringify(r)}`);
  const next = applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, y(year)), calendar);
  return { next, proposal: r.proposal };
}

/** 読み込みの検査が言うこと。 */
function issues(root: DomainProject): string[] {
  return checkConsistency(root, calendar)
    .inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}:${i.featureIds.map(String).join(',')}`);
}

/** 保存して開き直した写し。 */
function reopened(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(`parse:${parsed.outcome}`);
  return deserialize(parsed.manifest);
}

/** 保存して開き直した写しにも、読み込みの検査が何も言わない。 */
function issuesAfterReopen(root: DomainProject): string[] {
  return issues(reopened(root));
}

describe('B160: 所属を変えたあと、移す地物の後の年の記録', () => {
  it('(1) 終わった親: N を 3400 年で終わらせてから 3200 年に P を D へ移すと、3400 年以降も D の下', () => {
    const before = endHere(project(), 'N', 3400);
    expect(parentAt(before, 'P', 3400)).toBeNull(); // 終わらせた結果、3400 年から最上位
    const { next } = reparent(before, ['P'], parentExisting(fid('D')), 3200);

    expect(parentAt(next, 'P', 3199)).toBe('N');
    expect(parentAt(next, 'P', 3200)).toBe('D');
    expect(parentAt(next, 'P', 3400)).toBe('D');
    expect(parentAt(next, 'P', 5000)).toBe('D');
    expect(childIdsAt(next, 'D', 3400)).toEqual(['D1', 'P']);
    expect(childIdsAt(next, 'N', 3200)).toEqual(['E', 'G', 'Q']);
    // ほかの州は 3400 年から最上位のまま（触らない）。
    expect(parentAt(next, 'Q', 3400)).toBeNull();
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
    // 確定は入力を書き換えない（取り消しは確定の前の根へ戻すだけで済む）。
    expect(parentAt(before, 'P', 3200)).toBe('N');
  });

  it('(2) 後の記録だけ: P に 3500 年の記録がある（N の錨が 3500 年にもある）と、3500 年以降も D の下', () => {
    const before = project([0, 3500]);
    const { next } = reparent(before, ['P'], parentExisting(fid('D')), 3200);

    expect(parentAt(next, 'P', 3200)).toBe('D');
    expect(parentAt(next, 'P', 3500)).toBe('D');
    expect(childIdsAt(next, 'D', 3500)).toEqual(['D1', 'P']);
    expect(childIdsAt(next, 'N', 3500)).toEqual(['E', 'G', 'Q']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('(3) 同君王国への割譲: N を 3400 年で終わらせてから 3200 年に E を R へ移すと、3400 年以降も R の下', () => {
    const before = endHere(project(), 'N', 3400);
    const { next } = reparent(before, ['E'], parentExisting(fid('R')), 3200);

    expect(parentAt(next, 'E', 3400)).toBe('R');
    expect(childIdsAt(next, 'R', 3400)).toEqual(['E', 'R1']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('(4) 2 州の自治化: N を 3400 年で終わらせてから 3200 年に E・G で新しい上位領域を作ると、3400 年以降も空にならない', () => {
    const before = endHere(project(), 'N', 3400);
    const { next, proposal } = reparent(before, ['E', 'G'], parentCreate({ name: '南部州' }, parentNone), 3200);
    const created = proposal.createdIds[0]!;

    expect(parentAt(next, 'E', 3400)).toBe(String(created));
    expect(parentAt(next, 'G', 3400)).toBe(String(created));
    expect(childIdsAt(next, created, 3400)).toEqual(['E', 'G']);
    expect(childIdsAt(next, created, 5000)).toEqual(['E', 'G']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('止まる: 後の記録で所属が本当に変わっていれば（3500 年に R へ移っていた）、そこから先は変えず、行き先の子の並びからも外す', () => {
    const moved = reparent(project(), ['P'], parentExisting(fid('R')), 3500).next;
    expect(parentAt(moved, 'P', 3500)).toBe('R');
    const { next } = reparent(moved, ['P'], parentExisting(fid('D')), 3200);

    expect(parentAt(next, 'P', 3200)).toBe('D');
    expect(parentAt(next, 'P', 3499)).toBe('D');
    expect(parentAt(next, 'P', 3500)).toBe('R');
    expect(childIdsAt(next, 'D', 3500)).toEqual(['D1']);
    expect(childIdsAt(next, 'R', 3500)).toEqual(['P', 'R1']);
    expect(issues(next)).toEqual([]);
  });

  it('止まる: 移す前の上位領域が居るのに最上位になっている後の記録（3500 年に独立）は本当の変更なので変えない', () => {
    const freed = reparent(project(), ['P'], parentNone, 3500).next;
    const { next } = reparent(freed, ['P'], parentExisting(fid('D')), 3200);

    expect(parentAt(next, 'P', 3499)).toBe('D');
    expect(parentAt(next, 'P', 3500)).toBeNull();
    expect(childIdsAt(next, 'D', 3500)).toEqual(['D1']);
    expect(issues(next)).toEqual([]);
  });

  it('止まる: 自治化した 2 州が後の記録で両方とも別の所へ移っていれば、新しい上位領域はその年で終わる（空の殻を残さない）', () => {
    let root = reparent(project(), ['E'], parentExisting(fid('R')), 3600).next;
    root = reparent(root, ['G'], parentExisting(fid('R')), 3600).next;
    const { next, proposal } = reparent(root, ['E', 'G'], parentCreate({ name: '南部州' }, parentNone), 3200);
    const created = proposal.createdIds[0]!;

    expect(childIdsAt(next, created, 3599)).toEqual(['E', 'G']);
    expect(childIdsAt(next, created, 3600)).toBe('absent');
    expect(parentAt(next, 'E', 3600)).toBe('R');
    expect(issues(next)).toEqual([]);
  });

  it('最上位へ（独立）も同じ: P に 3500 年の記録があっても 3500 年から N へ戻らない', () => {
    const { next } = reparent(project([0, 3500]), ['P'], parentNone, 3200);
    expect(parentAt(next, 'P', 3500)).toBeNull();
    expect(childIdsAt(next, 'N', 3500)).toEqual(['E', 'G', 'Q']);
    expect(issues(next)).toEqual([]);
  });

  it('行き先が後の年に終わる形（B135）と組み合わせても食い違わない: D が 3600 年で終わるなら P はその年から最上位', () => {
    let root = endHere(project([0, 3500]), 'D', 3600);
    root = endHere(root, 'N', 3400);
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);

    expect(parentAt(next, 'P', 3400)).toBe('D');
    expect(parentAt(next, 'P', 3599)).toBe('D');
    expect(parentAt(next, 'P', 3600)).toBeNull();
    // 上位領域が存在しない年も、記録はその上位領域を指したまま（所属を外す歴史の錨を書かない。B191-3）。
    expect(rawParentAt(next, 'P', 3600)).toBe('D');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });
});

describe('B160: 引き継ぎの止まり方と、押す前の予告', () => {
  it('元の上位領域の下位領域を全部移すと、元の上位領域は後ろの記録の年でも消える（空の殻を残さない）', () => {
    const { next } = reparent(project([0, 3500]), ['P', 'Q', 'E', 'G'], parentExisting(fid('D')), 3200);
    expect(childIdsAt(next, 'N', 3200)).toBe('absent');
    expect(childIdsAt(next, 'N', 3500)).toBe('absent');
    expect(childIdsAt(next, 'D', 3500)).toEqual(['D1', 'E', 'G', 'P', 'Q']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('途切れの後の記録（利用者がわざと作った復活）では止まる', () => {
    // N を 3400 年で終わらせ、3600 年に再び現れる記録を足す（途切れ [3400, 3600)）。
    const t = tiles();
    const revived = nationSeries('N', ['P', 'Q', 'E', 'G'], t, [0]).series.entries[0]!;
    let root = rawProject();
    root = aligned({
      ...root,
      histories: root.histories.map((h) =>
        h.featureId === fid('N')
          ? {
              featureId: h.featureId,
              series: {
                entries: [
                  { ...h.series.entries[0]!, end: y(3400) },
                  createAnchorEntry(revived.anchor, y(3600), null),
                ],
              },
            }
          : h,
      ),
    });
    // 途切れの後では P は N の下に戻る。復活は利用者の記録なので変えない。
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'P', 3399)).toBe('D');
    expect(parentAt(next, 'P', 3500)).toBe('absent');
    expect(parentAt(next, 'P', 3600)).toBe('N');
    expect(childIdsAt(next, 'D', 3600)).toEqual(['D1']);
    expect(issues(next)).toEqual([]);
  });

  it('押す前の予告と確定が同じ年を数える（引き継ぐ記録・止まる記録・新しい上位領域の終わる年）', () => {
    let root = reparent(project([0, 3500]), ['E'], parentExisting(fid('R')), 3700).next;
    root = reparent(root, ['G'], parentExisting(fid('R')), 3800).next;
    const plans = planParentCarry(root.histories, [fid('E'), fid('G')], { kind: CARRY_DESTINATION.Created }, y(3200), calendar);
    expect(plans.map((p) => [String(p.targetId), p.carried.map((t) => t.year), p.stopsAt?.year ?? null])).toEqual([
      ['E', [3500], 3700],
      // N の子の並びを揃えて N の錨が 3700 年で割られても、G の自分の歴史の錨は割られない。
      ['G', [3500], 3800],
    ]);
    expect(createdAggregateEndsAt(plans, calendar)?.year).toBe(3800);

    const { next, proposal } = reparent(root, ['E', 'G'], parentCreate({ name: '南部州' }, parentNone), 3200);
    const created = proposal.createdIds[0]!;
    expect(parentAt(next, 'E', 3500)).toBe(String(created));
    expect(parentAt(next, 'E', 3700)).toBe('R');
    expect(childIdsAt(next, created, 3700)).toEqual(['G']);
    expect(childIdsAt(next, created, 3799)).toEqual(['G']);
    expect(childIdsAt(next, created, 3800)).toBe('absent');
    expect(issues(next)).toEqual([]);
  });

  it('行き先が後の年に居なくなる予告（B146）は、引き継ぐ範囲で数える: 後ろの記録が元の所属のままなら、その先の終わりも言う', () => {
    const root = endHere(project([0, 3500]), 'D', 3600);
    // P の次の記録（3500 年）は元の所属のままなので、3200 年の割譲は 3600 年まで届く。
    const absence = upcomingParentAbsence(root.histories, fid('D'), y(3200), [fid('P')], calendar);
    expect(absence?.from.year).toBe(3600);
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'P', 3599)).toBe('D');
    expect(parentAt(next, 'P', 3600)).toBeNull();
    expect(rawParentAt(next, 'P', 3600)).toBe('D');
  });

});

describe('行き先が後の年に居なくなる予告: 再び現れる年', () => {
  /** D は 3600 年に終わり、3800 年に再び現れる。 */
  function withGapInD(root: DomainProject): DomainProject {
    const t = tiles();
    const d1 = t.D1!;
    const anchor = (s: number) => anchorOf(`anc-D-${s}`, [aggregate('D', ['D1']), d1.feature], d1.vertices);
    const series: FeatureHistory = {
      featureId: fid('D'),
      series: { entries: [createAnchorEntry(anchor(0), y(0), y(3600)), createAnchorEntry(anchor(3800), y(3800), null)] },
    };
    return aligned({ ...root, histories: root.histories.filter((h) => h.featureId !== fid('D1')).map((h) => (h.featureId === fid('D') ? series : h)) });
  }

  it('引き継ぎが続いていれば、再び現れる年を言う', () => {
    const root = withGapInD(project([0, 3500]));
    const absence = upcomingParentAbsence(root.histories, fid('D'), y(3200), [fid('P')], calendar);
    expect(absence?.from.year).toBe(3600);
    expect(absence?.reappearsAt?.year).toBe(3800);
  });

  it('再び現れる年にちょうど引き継ぎが止まる（その年に P は R へ移っている）なら、再び現れる年は言わない', () => {
    const root = withGapInD(reparent(project([0, 3500]), ['P'], parentExisting(fid('R')), 3800).next);
    const absence = upcomingParentAbsence(root.histories, fid('D'), y(3200), [fid('P')], calendar);
    expect(absence?.from.year).toBe(3600);
    expect(absence?.reappearsAt).toBeNull();
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'P', 3599)).toBe('D');
    expect(parentAt(next, 'P', 3600)).toBeNull();
    expect(rawParentAt(next, 'P', 3600)).toBe('D');
    expect(parentAt(next, 'P', 3800)).toBe('R');
    expect(issues(next)).toEqual([]);
  });
});

/** 国 D と州 D1 が、どちらも `starts` の年に錨を持つ。`d1At` の年は D1 の形を差し替える。 */
function withNationD(root: DomainProject, starts: readonly number[], d1At: Record<number, Tile> = {}): DomainProject {
  const t = tiles();
  const entries = starts.map((s) => {
    const d1 = d1At[s] ?? t.D1!;
    return createAnchorEntry(anchorOf(`anc-D-${s}`, [aggregate('D', ['D1']), d1.feature], d1.vertices), y(s), null);
  });
  const series: FeatureHistory = { featureId: fid('D'), series: { entries } };
  return aligned({ ...root, histories: root.histories.filter((h) => h.featureId !== fid('D1')).map((h) => (h.featureId === fid('D') ? series : h)) });
}

/** その年の D1 の直轄領の形（外周の経度・緯度の範囲）。無ければ null。 */
function directDomainBoxAt(root: DomainProject, parentId: string, year: number): string | null {
  const dd = featuresAt(root, year).find((f) => f.kind === 'leaf' && f.directDomain === true && f.parentId === fid(parentId));
  if (dd === undefined || dd.kind !== 'leaf') return null;
  const store = createVertexStore(verticesAt(root, year));
  const cs = dd.shape.rings.flatMap((r) => r.vertexIds.map((id) => store.byId.get(id)!.coordinate));
  const lons = cs.map((c) => c.lon);
  const lats = cs.map((c) => c.lat);
  return `${Math.min(...lons)}..${Math.max(...lons)} x ${Math.min(...lats)}..${Math.max(...lats)}`;
}

// 行き先が確定の年に形を持つ末端（州を持たない国へ割譲する形。確定で集約地物 ＋ 直轄領になる）でも、引き継ぎは
// 行き先が集約地物のときと同じ所まで届く（所有者の答え 2026-11-22「具体的な例で使いやすい方を確かめて決める」）。
// 行き先の後の記録で止めていた間は、行き先に後の記録が 1 つあるかどうか（上位領域の錨に写っただけの記録でも）で、
// 移す地物の後の記録が元の所属へ戻るかどうかが変わっていた。
describe('所属変更の引き継ぎ: 行き先が形を持つ末端', () => {
  it('行き先に後の記録（3400 年）があっても、移す地物の後の記録（3500 年）へ引き継ぐ', () => {
    const root = withNationD(project([0, 3500]), [0, 3400]);
    const plans = planParentCarry(root.histories, [fid('P')], toExisting('D1'), y(3200), calendar);
    expect(plans[0]?.carried.map((t) => t.year)).toEqual([3500]);
    expect(plans[0]?.stopsAt).toBeNull();
    const { next } = reparent(root, ['P'], parentExisting(fid('D1')), 3200);
    expect(parentAt(next, 'P', 3200)).toBe('D1');
    expect(parentAt(next, 'P', 3500)).toBe('D1');
    expect(childIdsAt(next, 'N', 3500)).toEqual(['E', 'G', 'Q']);
    // 行き先の D1 は、子を持つ全部の年で集約地物 ＋ 直轄領に作り替わる（所属変更の手順 3c。B199）。
    for (const year of [3200, 3400, 3500, 3600]) {
      expect(kindAt(next, 'D1', year)).toBe('aggregate');
      expect(directDomainBoxAt(next, 'D1', year)).toBe('0..10 x 40..50');
    }
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('行き先に後の記録があるかどうかで、移す地物の後の年の所属は変わらない', () => {
    const without = reparent(project([0, 3500]), ['P'], parentExisting(fid('D1')), 3200).next;
    const withLater = reparent(withNationD(project([0, 3500]), [0, 3400]), ['P'], parentExisting(fid('D1')), 3200).next;
    for (const year of [3200, 3400, 3500, 3600]) {
      expect(parentAt(without, 'P', year)).toBe('D1');
      expect(parentAt(withLater, 'P', year)).toBe('D1');
    }
  });

  it('行き先の後の記録（3400 年）の前後にある後の記録（3300 年・3500 年）を、どちらも引き継ぐ', () => {
    const root = withNationD(project([0, 3300, 3500]), [0, 3400]);
    const plans = planParentCarry(root.histories, [fid('P')], toExisting('D1'), y(3200), calendar);
    expect(plans[0]?.carried.map((t) => t.year)).toEqual([3300, 3500]);
    expect(plans[0]?.stopsAt).toBeNull();
    const { next } = reparent(root, ['P'], parentExisting(fid('D1')), 3200);
    expect(parentAt(next, 'P', 3300)).toBe('D1');
    expect(parentAt(next, 'P', 3500)).toBe('D1');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('行き先が後の記録（3400 年）で形を広げていれば、その年から先の直轄領は広げた形になる', () => {
    const root = withNationD(project([0, 3500]), [0, 3400], { 3400: leafTile('D1', 0, 40, 30, 10, 'D') });
    const { next } = reparent(root, ['P'], parentExisting(fid('D1')), 3200);
    expect(directDomainBoxAt(next, 'D1', 3200)).toBe('0..10 x 40..50');
    expect(directDomainBoxAt(next, 'D1', 3400)).toBe('0..30 x 40..50');
    expect(parentAt(next, 'P', 3500)).toBe('D1');
    expect(kindAt(next, 'D1', 3500)).toBe('aggregate');
    expect(directDomainBoxAt(next, 'D1', 3500)).toBe('0..30 x 40..50');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('後の記録で所属が本当に変わっていれば（3500 年に R へ移っていた）、行き先が末端でもそこで止まり、行き先は末端へ戻る', () => {
    let root = reparent(project([0]), ['P'], parentExisting(fid('R')), 3500).next;
    root = withNationD(root, [0, 3400]);
    const plans = planParentCarry(root.histories, [fid('P')], toExisting('D1'), y(3200), calendar);
    expect(plans[0]?.carried).toEqual([]);
    expect(plans[0]?.stopsAt?.year).toBe(3500);
    const { next } = reparent(root, ['P'], parentExisting(fid('D1')), 3200);
    expect(parentAt(next, 'P', 3499)).toBe('D1');
    expect(parentAt(next, 'P', 3500)).toBe('R');
    expect(kindAt(next, 'D1', 3400)).toBe('aggregate');
    expect(kindAt(next, 'D1', 3500)).toBe('leaf');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('行き先の後の記録（3600 年）の形が解けなければ、その年と地物を持つ断りを投げて確定しない（何も書き換えない）', () => {
    // 3600 年の D1 は、形が引く頂点を 1 つ失っている（壊れた記録。画面の操作からこうなる入力は見つかっていない）。
    const broken = leafTile('D1', 0, 40, 10, 10, 'D');
    const root = withNationD(project([0, 3500]), [0, 3600], {
      3600: { feature: broken.feature, vertices: broken.vertices.slice(0, 3) },
    });
    let thrown: unknown;
    try {
      reparent(root, ['P'], parentExisting(fid('D1')), 3200);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AffiliationDirectDomainError);
    const refusal = thrown as AffiliationDirectDomainError;
    expect(String(refusal.featureId)).toBe('D1');
    expect(refusal.featureName).toBe('leaf-D1');
    expect(refusal.at.year).toBe(3600);
    expect(refusal.stage).toBe('resolve');
    // 3600 年の形を直せば確定する。
    const { next } = reparent(withNationD(project([0, 3500]), [0, 3600]), ['P'], parentExisting(fid('D1')), 3200);
    expect(kindAt(next, 'D1', 3600)).toBe('aggregate');
    expect(issues(next)).toEqual([]);
  });
});

/** 地物 1 つの自分の系列（[年, その年の姿, 頂点, 終わりの年（無ければ続く）] の並び）。 */
function ownSeries(
  id: string,
  records: ReadonlyArray<readonly [number, Feature, readonly Vertex[], number?]>,
): FeatureHistory {
  return {
    featureId: fid(id),
    series: {
      entries: records.map(([s, feature, vertices, end]) =>
        createAnchorEntry(anchorOf(`anc-${id}-${s}`, [feature], vertices), y(s), end === undefined ? null : y(end)),
      ),
    },
  };
}

// 下位領域を全部失った上位領域は、その年から終わる（空の殻を残さない）。ただし切るのは **集約地物として居る
// 区間** だけ。同じ地物が後の年に形を持つ末端へ戻る記録（アプリ自身が作る。末端へ地物を移した後、その地物が
// 去った年から行き先は末端へ戻る）まで切ると、所有者の記録が黙って消える（2026-11-22 の GPT の審査）。
describe('上位領域が下位領域を全て失っても、後の年に末端へ戻る記録は残す', () => {
  // N は州 P・Q を持つ。3500 年に Q が終わって P だけになり、3600 年に P が R へ移って N は形を持つ末端へ戻る。
  function nationThatRevertsToLeaf(destination: readonly FeatureHistory[]): DomainProject {
    const p = leafTile('P', 0, 0, 10, 10, 'N');
    const p36 = leafTile('P', 0, 0, 10, 10, 'R');
    const q = leafTile('Q', 10, 0, 10, 10, 'N', [p]);
    const n36 = leafTile('N', 10, 0, 10, 10, undefined, [p]);
    const r1 = leafTile('R1', 0, 80, 10, 10, 'R');
    return aligned({
      ...project(),
      histories: [
        ownSeries('N', [
          [0, aggregate('N', ['P', 'Q']), []],
          [3500, aggregate('N', ['P']), []],
          [3600, n36.feature, n36.vertices],
        ]),
        ownSeries('P', [
          [0, p.feature, p.vertices],
          [3500, p.feature, p.vertices],
          [3600, p36.feature, p36.vertices],
        ]),
        ownSeries('Q', [[0, q.feature, q.vertices, 3500]]),
        ownSeries('R', [
          [0, aggregate('R', ['R1']), []],
          [3600, aggregate('R', ['P', 'R1']), []],
        ]),
        ownSeries('R1', [[0, r1.feature, r1.vertices]]),
        ...destination,
      ],
    });
  }
  const d = leafTile('D', 0, 40, 10, 10);
  const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
  const leafDestination = [
    ownSeries('D', [
      [0, d.feature, d.vertices],
      [3400, d.feature, d.vertices],
    ]),
  ];
  const aggregateDestination = [
    ownSeries('D', [[0, aggregate('D', ['D1']), []]]),
    ownSeries('D1', [[0, d1.feature, d1.vertices]]),
  ];

  for (const [label, destination] of [
    ['行き先が形を持つ末端', leafDestination],
    ['行き先が集約地物', aggregateDestination],
  ] as const) {
    it(`所属変更（${label}）: 3200 年に P を D へ移すと、N は空になる 3500〜3600 年だけ居なくなり、3600 年からの末端の記録は残る`, () => {
      const root = nationThatRevertsToLeaf(destination);
      expect(issues(root)).toEqual([]);
      const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
      expect(parentAt(next, 'P', 3500)).toBe('D');
      expect(childIdsAt(next, 'N', 3499)).toEqual(['Q']);
      expect(kindAt(next, 'N', 3500)).toBeUndefined();
      expect(kindAt(next, 'N', 3599)).toBeUndefined();
      expect(kindAt(next, 'N', 3600)).toBe('leaf');
      expect(kindAt(next, 'N', 3700)).toBe('leaf');
      expect(issues(next)).toEqual([]);
      expect(issuesAfterReopen(next)).toEqual([]);
    });
  }

  it('存続期間の編集: P を 3550 年に終わらせると、N は 3550〜3600 年だけ居なくなり、3600 年からの末端の記録は残る', () => {
    const next = endHere(nationThatRevertsToLeaf(aggregateDestination), 'P', 3550);
    expect(childIdsAt(next, 'N', 3549)).toEqual(['P']);
    expect(kindAt(next, 'N', 3550)).toBeUndefined();
    expect(kindAt(next, 'N', 3600)).toBe('leaf');
    expect(kindAt(next, 'N', 3700)).toBe('leaf');
    expect(issues(next)).toEqual([]);
  });

  it('対照（存続期間の編集）: 末端へ戻らない上位領域は、下位領域の居なくなった年から先ずっと存在しない', () => {
    // N（州は P だけ。3500 年にも記録がある）の P を 3400 年に終わらせると、N も 3400 年から先ずっと居ない。
    const p = leafTile('P', 0, 0, 10, 10, 'N');
    const root: DomainProject = aligned({
      ...project(),
      histories: [
        ownSeries('N', [
          [0, aggregate('N', ['P']), []],
          [3500, aggregate('N', ['P']), []],
        ]),
        ownSeries('P', [[0, p.feature, p.vertices]]),
      ],
    });
    const next = endHere(root, 'P', 3400);
    expect(kindAt(next, 'N', 3399)).toBe('aggregate');
    expect(kindAt(next, 'N', 3400)).toBeUndefined();
    expect(kindAt(next, 'N', 3500)).toBeUndefined();
    expect(issues(next)).toEqual([]);
  });
});


// 引き継いだ先の年に、行き先が移す地物の下位（下位領域、またはその下）に居ると、互いを上位領域にする輪ができる
// （提案の段の循環の検査は確定の年しか見ない）。その記録は「所属が本当に変わっている記録」なので、そこで止める
// （2026-11-22 の GPT の審査。行き先が集約地物のときは B160 の直しから輪を確定できていた）。
describe('所属変更の引き継ぎ: 後の年に行き先が移す地物の下に居るなら、そこで止める', () => {
  const withHistories = (histories: readonly FeatureHistory[]): DomainProject => aligned({ ...project(), histories });
  const a0 = leafTile('A', 0, 0, 10, 10);
  const a2 = leafTile('A2', 0, 0, 10, 10, 'A');

  it('行き先が集約地物: 3400 年に行き先 B が A の下位領域になっている。3200 年に A を B へ移しても、3400 年は記録どおり', () => {
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const root = withHistories([
      ownSeries('A', [
        [0, a0.feature, a0.vertices],
        [3400, aggregate('A', ['B', 'A2']), []],
      ]),
      ownSeries('A2', [[3400, a2.feature, a2.vertices]]),
      ownSeries('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'A'), []],
      ]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    const plans = planParentCarry(root.histories, [fid('A')], toExisting('B'), y(3200), calendar);
    expect(plans[0]?.carried).toEqual([]);
    expect(plans[0]?.stopsAt?.year).toBe(3400);
    const { next } = reparent(root, ['A'], parentExisting(fid('B')), 3200);
    expect(parentAt(next, 'A', 3200)).toBe('B');
    expect(parentAt(next, 'A', 3400)).toBeNull();
    expect(parentAt(next, 'B', 3400)).toBe('A');
    expect(childIdsAt(next, 'B', 3400)).toEqual(['C']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('行き先が形を持つ末端: 同じ形でも確定でき、3400 年は記録どおり（行き先は末端へ戻る）', () => {
    const b0 = leafTile('B', 20, 0, 10, 10);
    const b34 = leafTile('B', 20, 0, 10, 10, 'A');
    const root = withHistories([
      ownSeries('A', [
        [0, a0.feature, a0.vertices],
        [3400, aggregate('A', ['B', 'A2']), []],
      ]),
      ownSeries('A2', [[3400, a2.feature, a2.vertices]]),
      ownSeries('B', [
        [0, b0.feature, b0.vertices],
        [3400, b34.feature, b34.vertices],
      ]),
    ]);
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['A'], parentExisting(fid('B')), 3200);
    expect(parentAt(next, 'A', 3399)).toBe('B');
    expect(kindAt(next, 'B', 3399)).toBe('aggregate');
    expect(parentAt(next, 'A', 3400)).toBeNull();
    expect(parentAt(next, 'B', 3400)).toBe('A');
    expect(kindAt(next, 'B', 3400)).toBe('leaf');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('記録の途中で下に入る: A の 3300 年の記録が効いている 3400 年に、行き先 B が A の下位領域 X の下へ入るなら、3300 年の記録で止める', () => {
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    const root = withHistories([
      ownSeries('A', [
        [0, a0.feature, a0.vertices],
        [3300, aggregate('A', ['X']), []],
      ]),
      ownSeries('X', [
        [3300, aggregate('X', ['X1'], 'A'), []],
        [3400, aggregate('X', ['B', 'X1'], 'A'), []],
      ]),
      ownSeries('X1', [[3300, x1.feature, x1.vertices]]),
      ownSeries('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'X'), []],
      ]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    const plans = planParentCarry(root.histories, [fid('A')], toExisting('B'), y(3200), calendar);
    expect(plans[0]?.carried).toEqual([]);
    expect(plans[0]?.stopsAt?.year).toBe(3300);
    const { next } = reparent(root, ['A'], parentExisting(fid('B')), 3200);
    expect(parentAt(next, 'A', 3299)).toBe('B');
    expect(parentAt(next, 'A', 3300)).toBeNull();
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('新しく作る上位領域を既にある上位領域 B の下に置く: 3400 年に B が A の下位領域になっているなら、3400 年は記録どおり', () => {
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const root = withHistories([
      ownSeries('A', [
        [0, a0.feature, a0.vertices],
        [3400, aggregate('A', ['B', 'A2']), []],
      ]),
      ownSeries('A2', [[3400, a2.feature, a2.vertices]]),
      ownSeries('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'A'), []],
      ]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ]);
    const decision = parentCreate({ name: '新しい州' }, parentExisting(fid('B')));
    // 押す前の予告は決定から、確定は提案の結果から、同じ行き先を作る。
    const destination = carryDestinationOfDecision(decision);
    expect(destination).toEqual({ kind: CARRY_DESTINATION.Created, underId: fid('B') });
    const plans = planParentCarry(root.histories, [fid('A')], destination, y(3200), calendar);
    expect(plans[0]?.carried).toEqual([]);
    expect(plans[0]?.stopsAt?.year).toBe(3400);
    expect(createdAggregateEndsAt(plans, calendar)?.year).toBe(3400);

    const { next, proposal } = reparent(root, ['A'], decision, 3200);
    const created = proposal.createdIds[0]!;
    expect(parentAt(next, 'A', 3399)).toBe(String(created));
    expect(parentAt(next, created, 3399)).toBe('B');
    expect(parentAt(next, 'A', 3400)).toBeNull();
    expect(parentAt(next, 'B', 3400)).toBe('A');
    // A だけが下位領域だったので、新しく作った上位領域は 3400 年で終わる。
    expect(childIdsAt(next, created, 3400)).toBe('absent');
    expect(childIdsAt(next, 'B', 3400)).toEqual(['C']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('行き先の作り方: 最上位へ・既にある上位領域・新しく作る（最上位に／既にある上位領域の下に／2 段）', () => {
    expect(carryDestinationOfDecision(parentNone)).toEqual({ kind: CARRY_DESTINATION.Top });
    expect(carryDestinationOfDecision(parentExisting(fid('B')))).toEqual({
      kind: CARRY_DESTINATION.Existing,
      parentId: fid('B'),
    });
    expect(carryDestinationOfDecision(parentCreate({ name: 'K' }, parentNone))).toEqual({
      kind: CARRY_DESTINATION.Created,
    });
    expect(
      carryDestinationOfDecision(parentCreate({ name: 'K' }, parentCreate({ name: 'L' }, parentExisting(fid('B'))))),
    ).toEqual({ kind: CARRY_DESTINATION.Created, underId: fid('B') });
  });

  it('対照: 行き先が後の年も移す地物の下に居なければ、移す地物が集約地物になった後の記録にも引き継ぐ', () => {
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const root = withHistories([
      ownSeries('A', [
        [0, a0.feature, a0.vertices],
        [3400, aggregate('A', ['A2']), []],
      ]),
      ownSeries('A2', [[3400, a2.feature, a2.vertices]]),
      ownSeries('B', [[0, aggregate('B', ['C']), []]]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ]);
    const plans = planParentCarry(root.histories, [fid('A')], toExisting('B'), y(3200), calendar);
    expect(plans[0]?.carried.map((t) => t.year)).toEqual([3400]);
    const { next } = reparent(root, ['A'], parentExisting(fid('B')), 3200);
    expect(parentAt(next, 'A', 3400)).toBe('B');
    expect(issues(next)).toEqual([]);
  });
});

// 行き先が確定の年には集約地物でも、後の年に形を持つ末端へ戻る記録を持つことがある（末端へ地物を移した後、
// その地物が去った年から行き先は末端へ戻る。アプリ自身が作る形）。移した地物がその年にも行き先の下に居るなら、
// その記録も集約地物 ＋ 直轄領に作り替える（確定の年に末端だった行き先と同じ扱い。2026-11-22 の GPT の再審査。
// 直す前は「子を持つ末端」が残り、読み込みの検査が shape-preservation:leaf-with-children と言った）。
describe('所属変更: 行き先が後の年に末端へ戻る記録を持つ', () => {
  /** その年の `parentId` の直轄領の id（無ければ null）。 */
  const directDomainIdAt = (root: DomainProject, parentId: string, year: number): string | null => {
    const dd = featuresAt(root, year).find(
      (f) => f.kind === 'leaf' && f.directDomain === true && f.parentId === fid(parentId),
    );
    return dd === undefined ? null : String(dd.id);
  };

  it('B は 3200 年に州 C を持ち、3300 年に C が終わって末端へ戻る。3200 年に A を B へ移すと、3300 年からの B も集約地物 ＋ 直轄領になる', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const b33 = leafTile('B', 20, 0, 10, 10);
    const root: DomainProject = aligned({
      ...project(),
      histories: [
        ownSeries('A', [[0, a.feature, a.vertices]]),
        ownSeries('B', [
          [0, aggregate('B', ['C']), []],
          [3300, b33.feature, b33.vertices],
        ]),
        ownSeries('C', [[0, c.feature, c.vertices, 3300]]),
      ],
    });
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['A'], parentExisting(fid('B')), 3200);
    expect(childIdsAt(next, 'B', 3200)).toEqual(['A', 'C']);
    expect(parentAt(next, 'A', 3300)).toBe('B');
    expect(kindAt(next, 'B', 3300)).toBe('aggregate');
    expect(directDomainBoxAt(next, 'B', 3300)).toBe('20..30 x 0..10');
    expect(directDomainBoxAt(next, 'B', 3200)).toBeNull();
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('アプリの操作で作る形: P を D1 へ移し（3500 年に P は R へ去る）、次に 3300 年に Q を D1 へ移す。3500 年からの D1 も集約地物で、直轄領は 1 つのまま', () => {
    let root = reparent(project([0]), ['P'], parentExisting(fid('R')), 3500).next;
    root = reparent(root, ['P'], parentExisting(fid('D1')), 3200).next;
    // ここまでで、D1 は 3200〜3500 年だけ集約地物 ＋ 直轄領で、3500 年から末端へ戻っている。
    expect(kindAt(root, 'D1', 3200)).toBe('aggregate');
    expect(kindAt(root, 'D1', 3500)).toBe('leaf');
    const before = directDomainIdAt(root, 'D1', 3200);
    expect(before).not.toBeNull();

    const { next } = reparent(root, ['Q'], parentExisting(fid('D1')), 3300);
    expect(parentAt(next, 'Q', 3600)).toBe('D1');
    expect(kindAt(next, 'D1', 3500)).toBe('aggregate');
    expect(kindAt(next, 'D1', 3600)).toBe('aggregate');
    // 直轄領は前からあるものを使い回す（1 つの上位領域に直轄領は 1 つ）。
    for (const year of [3200, 3300, 3500, 3600]) expect(directDomainIdAt(next, 'D1', year)).toBe(before);
    expect(directDomainBoxAt(next, 'D1', 3600)).toBe('0..10 x 40..50');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('後の年に末端へ戻った記録の形が解けなければ、その年と地物を持つ断りを投げて確定しない', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const b33 = leafTile('B', 20, 0, 10, 10);
    const root: DomainProject = aligned({
      ...project(),
      histories: [
        ownSeries('A', [[0, a.feature, a.vertices]]),
        ownSeries('B', [
          [0, aggregate('B', ['C']), []],
          [3300, b33.feature, b33.vertices.slice(0, 3)],
        ]),
        ownSeries('C', [[0, c.feature, c.vertices, 3300]]),
      ],
    });
    let thrown: unknown;
    try {
      reparent(root, ['A'], parentExisting(fid('B')), 3200);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AffiliationDirectDomainError);
    expect((thrown as AffiliationDirectDomainError).at.year).toBe(3300);
    expect(String((thrown as AffiliationDirectDomainError).featureId)).toBe('B');
  });

  /** B は 3200 年に州 X を持ち、3300 年に X が終わって末端（20..30 x 0..10）へ戻る。 */
  function revertingB(): FeatureHistory[] {
    const x = leafTile('X', 20, 0, 10, 10, 'B');
    const b33 = leafTile('B', 20, 0, 10, 10);
    return [
      ownSeries('B', [
        [0, aggregate('B', ['X']), []],
        [3300, b33.feature, b33.vertices],
      ]),
      ownSeries('X', [[0, x.feature, x.vertices, 3300]]),
    ];
  }
  /** その年の地物の形（外周の経度・緯度の範囲）。 */
  function boxAt(root: DomainProject, id: string, year: number): string | null {
    const f = featuresAt(root, year).find((x) => x.id === fid(id));
    if (f === undefined || f.kind !== 'leaf') return null;
    const store = createVertexStore(verticesAt(root, year));
    const cs = f.shape.rings.flatMap((r) => r.vertexIds.map((v) => store.byId.get(v)!.coordinate));
    const lons = cs.map((c) => c.lon);
    const lats = cs.map((c) => c.lat);
    return `${Math.min(...lons)}..${Math.max(...lons)} x ${Math.min(...lats)}..${Math.max(...lats)}`;
  }

  it('移す地物が別の上位領域の直轄領でも、行き先の直轄領として使い回さない（移した地物の形を書き換えない）', () => {
    // C の直轄領 Dd（0..10 x 0..10。3200 年に現れる）を、その年に、後の年に末端へ戻る B へ移す。Dd のどの記録も
    // 移した後は「B を上位領域にする直轄領」に見えるので、使い回す相手に選ばれやすい形。
    const c1 = leafTile('C1', 0, 20, 10, 10, 'C');
    const dd = leafTile('Dd', 0, 0, 10, 10, 'C');
    if (dd.feature.kind !== 'leaf') throw new Error('leaf');
    const ddFeature = createLeafFeature(dd.feature.id, dd.feature.attributes, dd.feature.color, dd.feature.shape, {
      parentId: fid('C'),
      directDomain: true,
    });
    const root: DomainProject = aligned({
      ...project(),
      histories: [
        ownSeries('C', [
          [0, aggregate('C', ['C1']), []],
          [3200, aggregate('C', ['C1', 'Dd']), []],
        ]),
        ownSeries('C1', [[0, c1.feature, c1.vertices]]),
        ownSeries('Dd', [[3200, ddFeature, dd.vertices]]),
        ...revertingB(),
      ],
    });
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['Dd'], parentExisting(fid('B')), 3200);
    expect(parentAt(next, 'Dd', 3400)).toBe('B');
    expect(boxAt(next, 'Dd', 3200)).toBe('0..10 x 0..10');
    expect(boxAt(next, 'Dd', 3400)).toBe('0..10 x 0..10');
    expect(kindAt(next, 'B', 3400)).toBe('aggregate');
    // B の元の形（20..30 x 0..10）は、新しく作った別の直轄領が持つ。
    const kids = childIdsAt(next, 'B', 3400);
    expect(kids).toHaveLength(2);
    const fresh = (kids as string[]).find((k) => k !== 'Dd')!;
    expect(boxAt(next, fresh, 3400)).toBe('20..30 x 0..10');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('確定の年より前の記録には触らない（前の年に「子を持つ末端」の記録が残っていても、そのまま）', () => {
    // B は 50〜100 年、形を持つ末端のまま Z を子に持つ（読み込みで「そのまま残す」を選んだ形）。Z は B の 0 年の
    // 記録の途中（50 年）に現れるので、作り替えるなら B の 0 年の記録を 50 年で割ることになる。
    const a = leafTile('A', 0, 0, 10, 10);
    const z = leafTile('Z', 40, 0, 10, 10, 'B');
    const x = leafTile('X', 20, 0, 10, 10, 'B');
    const bLeaf = leafTile('B', 20, 0, 10, 10);
    const root: DomainProject = aligned({
      ...project(),
      histories: [
        ownSeries('A', [[0, a.feature, a.vertices]]),
        ownSeries('B', [
          [0, bLeaf.feature, bLeaf.vertices],
          [100, aggregate('B', ['X']), []],
          [3300, bLeaf.feature, bLeaf.vertices],
        ]),
        ownSeries('Z', [[50, z.feature, z.vertices, 100]]),
        ownSeries('X', [[100, x.feature, x.vertices, 3300]]),
      ],
    });
    const early = root.histories.find((h) => h.featureId === fid('B'))!.series.entries[0]!;
    const { next } = reparent(root, ['A'], parentExisting(fid('B')), 3200);
    expect(kindAt(next, 'B', 3300)).toBe('aggregate');
    expect(kindAt(next, 'B', 50)).toBe('leaf');
    expect(kindAt(next, 'B', 75)).toBe('leaf');
    // 0 年の記録は同じ参照のまま（書き換えられていない）で、50 年で割られてもいない。
    const starts = next.histories.find((h) => h.featureId === fid('B'))!.series.entries.map((e) => e.start.year);
    expect(next.histories.find((h) => h.featureId === fid('B'))!.series.entries[0]).toBe(early);
    expect(starts.filter((year) => year < 3200)).toEqual([0, 100]);
  });

  it('新しく作る上位領域が、置き場の B が末端へ戻る年より前に終わるなら、B は末端のまま（空の上位領域を子に数えない）', () => {
    // A は 3250 年に終わるので、A だけを下位領域に持つ新しい上位領域も 3250 年で終わる。B は 3300 年に末端へ戻る。
    const a = leafTile('A', 0, 0, 10, 10);
    const root: DomainProject = aligned({
      ...project(),
      histories: [ownSeries('A', [[0, a.feature, a.vertices, 3250]]), ...revertingB()],
    });
    const { next, proposal } = reparent(root, ['A'], parentCreate({ name: '新しい州' }, parentExisting(fid('B'))), 3200);
    const created = proposal.createdIds[0]!;
    expect(childIdsAt(next, 'B', 3249)).toEqual([String(created), 'X'].sort());
    expect(childIdsAt(next, created, 3250)).toBe('absent');
    expect(kindAt(next, 'B', 3300)).toBe('leaf');
    expect(directDomainBoxAt(next, 'B', 3300)).toBeNull();
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('新しく作る上位領域を B の下に置き、B が後の年に末端へ戻るときも、その記録を集約地物 ＋ 直轄領に作り替える', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const root: DomainProject = aligned({
      ...project(),
      histories: [ownSeries('A', [[0, a.feature, a.vertices]]), ...revertingB()],
    });
    const { next, proposal } = reparent(root, ['A'], parentCreate({ name: '新しい州' }, parentExisting(fid('B'))), 3200);
    const created = String(proposal.createdIds[0]!);
    expect(parentAt(next, created, 3400)).toBe('B');
    expect(kindAt(next, 'B', 3400)).toBe('aggregate');
    expect(directDomainBoxAt(next, 'B', 3400)).toBe('20..30 x 0..10');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });
});

// 結ぶにも同じ形の写しがあった（§5.44）: 結果の地物の上位領域に後の記録があると、その年から子の並びに載らない。
describe('B160 の写し: 結ぶで上位領域に既存を選ぶ', () => {
  it('上位領域に後の記録（3500 年）があっても、その年の子の並びに結果の地物が載る', () => {
    const t = tiles();
    const a = leafTile('A', 0, 20, 10, 10);
    const b = leafTile('B', 10, 20, 10, 10, undefined, [a]);
    const root = rawProject();
    const withLater: DomainProject = aligned({
      ...root,
      histories: [
        ...root.histories.map((h) => (h.featureId === fid('D') ? nationSeries('D', ['D1'], t, [0, 3500]) : h)),
        { featureId: fid('A'), series: { entries: [createAnchorEntry(anchorOf('a0', [a.feature], a.vertices), y(0), null)] } },
        { featureId: fid('B'), series: { entries: [createAnchorEntry(anchorOf('b0', [b.feature], b.vertices), y(0), null)] } },
      ],
    });
    let n = 0;
    const r = buildMergeProposal({
      features: featuresAt(withLater, 3200),
      vertices: createVertexStore(verticesAt(withLater, 3200)),
      targetIds: [fid('A'), fid('B')],
      parentDecision: parentExisting(fid('D')),
      propertyDecision: propertyInherit(fid('A')),
      ids: {
        nextFeatureId: () => asFeatureId(`nf-${String(n++)}`),
        nextVertexId: () => asVertexId(`nv-${String(n++)}`),
        nextRingId: () => asRingId(`nr-${String(n++)}`),
      },
    });
    expect(r.status).toBe(MERGE_STATUS.Proposal);
    if (r.status !== MERGE_STATUS.Proposal) return;
    const next = applyMergeProposal(withLater, toMergeEditProposal(r.proposal, y(3200)), calendar);
    const resultId = r.proposal.resultFeatureId;
    expect(parentAt(next, resultId, 3500)).toBe('D');
    expect(childIdsAt(next, 'D', 3500)).toContain(String(resultId));
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });
});


// GPT の審査（2026-11-08）で出た 3 形。
describe('B160 の審査の手直し: 途切れて再び現れる地物・上位領域の下の上位領域', () => {
  const settings = project().settings;
  const baseMap = project().baseMap;
  const entry = (id: string, year: number, features: readonly Feature[], vertices: readonly Vertex[], end: number | null = null) =>
    createAnchorEntry(anchorOf(`anc-${id}-${String(year)}`, features, vertices), y(year), end === null ? null : y(end));

  it('移す地物が途切れて再び現れる（100 年に居ない）なら、再び現れた 200 年では止まる', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'N');
    const q = leafTile('Q', 10, 0, 10, 10, 'N', [a]);
    const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
    const both = [aggregate('N', ['A', 'Q']), a.feature, q.feature];
    const root: DomainProject = aligned({
      histories: [
        {
          featureId: fid('N'),
          series: {
            entries: [
              entry('N', 0, both, [...a.vertices, ...q.vertices]),
              entry('N', 100, [aggregate('N', ['Q']), q.feature], q.vertices),
              entry('N', 200, both, [...a.vertices, ...q.vertices]),
            ],
          },
        },
        { featureId: fid('D'), series: { entries: [entry('D', 0, [aggregate('D', ['D1']), d1.feature], d1.vertices)] } },
      ],
      settings,
      baseMap,
    });
    expect(issues(root)).toEqual([]);
    const plans = planParentCarry(root.histories, [fid('A')], toExisting('D'), y(50), calendar);
    expect(plans[0]?.carried).toEqual([]);
    expect(plans[0]?.stopsAt?.year).toBe(200);
    const { next } = reparent(root, ['A'], parentExisting(fid('D')), 50);
    expect(parentAt(next, 'A', 50)).toBe('D');
    expect(parentAt(next, 'A', 150)).toBe('absent');
    expect(parentAt(next, 'A', 200)).toBe('N');
    expect(issues(next)).toEqual([]);
  });

  it('上位領域 G の下の元の上位領域 P は、最後の子を失う年（200 年）で終わる（空の殻を残さない）', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const b = leafTile('B', 10, 0, 10, 10, 'P', [a]);
    const bR = leafTile('B', 10, 0, 10, 10, 'R', [a]);
    const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
    const r1 = leafTile('R1', 0, 80, 10, 10, 'R');
    const p = (kids: string[]) => aggregate('P', kids, 'G');
    const root: DomainProject = aligned({
      histories: [
        { featureId: fid('G'), series: { entries: [entry('G', 0, [aggregate('G', ['P'])], [])] } },
        { featureId: fid('P'), series: { entries: [entry('P', 0, [p(['A', 'B'])], []), entry('P', 200, [p(['A'])], [])] } },
        { featureId: fid('A'), series: { entries: [entry('A', 0, [a.feature], a.vertices)] } },
        { featureId: fid('B'), series: { entries: [entry('B', 0, [b.feature], b.vertices), entry('B', 200, [bR.feature], bR.vertices)] } },
        { featureId: fid('D'), series: { entries: [entry('D', 0, [aggregate('D', ['D1']), d1.feature], d1.vertices)] } },
        {
          featureId: fid('R'),
          series: {
            entries: [
              entry('R', 0, [aggregate('R', ['R1']), r1.feature], r1.vertices),
              entry('R', 200, [aggregate('R', ['B', 'R1']), r1.feature], r1.vertices),
            ],
          },
        },
      ],
      settings,
      baseMap,
    });
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['A'], parentExisting(fid('D')), 100);
    expect(childIdsAt(next, 'P', 100)).toEqual(['B']);
    expect(childIdsAt(next, 'P', 200)).toBe('absent');
    expect(issues(next)).toEqual([]);
  });

  it('上位領域 H の下の G の下に新しく作った K が後の年に終わると、G の子の並びからも外れる', () => {
    // A は最上位で、200 年から R の下。G は H の下に居て、子 C だけを持つ（A の元の上位領域ではない）。
    const c = leafTile('C', 0, 0, 10, 10, 'G');
    const a = leafTile('A', 10, 0, 10, 10, undefined, [c]);
    const aR = leafTile('A', 10, 0, 10, 10, 'R', [c]);
    const r1 = leafTile('R1', 0, 80, 10, 10, 'R');
    const root: DomainProject = aligned({
      histories: [
        {
          featureId: fid('H'),
          series: { entries: [entry('H', 0, [aggregate('H', ['G']), aggregate('G', ['C'], 'H'), c.feature], c.vertices)] },
        },
        { featureId: fid('A'), series: { entries: [entry('A', 0, [a.feature], a.vertices), entry('A', 200, [aR.feature], aR.vertices)] } },
        {
          featureId: fid('R'),
          series: {
            entries: [
              entry('R', 0, [aggregate('R', ['R1']), r1.feature], r1.vertices),
              entry('R', 200, [aggregate('R', ['A', 'R1']), r1.feature], r1.vertices),
            ],
          },
        },
      ],
      settings,
      baseMap,
    });
    expect(issues(root)).toEqual([]);
    const { next, proposal } = reparent(root, ['A'], parentCreate({ name: 'K' }, parentExisting(fid('G'))), 100);
    const created = proposal.createdIds[0]!;
    expect(childIdsAt(next, 'G', 100)).toEqual(['C', String(created)].sort());
    expect(childIdsAt(next, created, 200)).toBe('absent');
    expect(childIdsAt(next, 'G', 200)).toEqual(['C']);
    expect(issues(next)).toEqual([]);
  });
});

// --- B184: 「利用者が所属変更で最上位にした」記録を印で見分ける（所有者の答え 2026-11-08「よくある」） -------------
//
// 終わらせたときに最上位になった記録（帳簿）と、利用者が所属変更で「最上位へ」にした記録は、どちらも親が無い形で
// 同じだった。所属変更の確定と後の記録への引き継ぎが `topLevelByUser` の印を書き、(1) 上位領域の終わりを外す・
// 後ろへ延ばしたときに戻す判定と、(2) B160 の引き継ぎの「元の上位領域が居ないので最上位の記録は続きとみなす」の
// 2 か所がこの印で見分ける。

/** その年の記録に「利用者が最上位にした」印があるか（居なければ 'absent'）。 */
function markedAt(root: DomainProject, id: string, year: number): boolean | 'absent' {
  const f = featuresAt(root, year).find((x) => x.id === fid(id));
  return f === undefined ? 'absent' : isTopLevelByUser(f);
}

/** 集約地物 `id` の、その年に効いている錨の終わりを置き直す（null = 継続中にする）。 */
function setEndHere(root: DomainProject, id: string, year: number, newEnd: number | null) {
  const own = root.histories.find((h) => h.featureId === fid(id))!;
  const r = resolveAt(own.series, y(year), calendar);
  if (r.kind !== 'present') throw new Error('absent');
  const anchorId = r.entry.anchor.id;
  const result = editFeatureInterval(
    root.histories,
    fid(id),
    (s: AnchorSeries) => setEnd(s, anchorId, newEnd === null ? null : y(newEnd), calendar),
    calendar,
  );
  if (!result.ok) throw new Error(`end edit failed: ${JSON.stringify(result.reason)}`);
  return { root: { ...root, histories: result.histories }, restored: result.restored.map((x) => String(x.featureId)).sort() };
}

describe('B184: 利用者が所属変更で最上位にした記録は印で見分ける', () => {
  it('所属変更「最上位へ」は、確定の年の記録と引き継いだ後の記録に印を書く。終わらせたときに最上位になった記録には無い', () => {
    const before = endHere(project(), 'N', 3400);
    const { next } = reparent(before, ['P'], parentNone, 3200);
    expect(parentAt(next, 'P', 3200)).toBeNull();
    expect(markedAt(next, 'P', 3200)).toBe(true);
    // 3400 年の記録は N が居ないので最上位だった（帳簿）。引き継いだので利用者の独立の続きになり、印が付く。
    expect(parentAt(next, 'P', 3400)).toBeNull();
    expect(markedAt(next, 'P', 3400)).toBe(true);
    // 終わらせたときに最上位になった Q には印が無い。
    expect(markedAt(next, 'Q', 3400)).toBe(false);
    expect(childIdsAt(next, 'N', 3200)).toEqual(['E', 'G', 'Q']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('症状の出る入力: N の終わりを外すと Q・E・G は N の下へ戻るが、利用者が最上位にした P は戻らない', () => {
    const before = endHere(project(), 'N', 3400);
    const independent = reparent(before, ['P'], parentNone, 3200).next;
    // 所属変更で N の記録は 3200 年で割れている（子の並びが変わる）ので、終わりを持つのは 3200 年からの片。
    const { root: after, restored } = setEndHere(independent, 'N', 3300, null);
    expect(restored).toEqual(['E', 'G', 'Q']);
    expect(parentAt(after, 'P', 3500)).toBeNull();
    expect(markedAt(after, 'P', 3500)).toBe(true);
    expect(parentAt(after, 'Q', 3500)).toBe('N');
    expect(childIdsAt(after, 'N', 3500)).toEqual(['E', 'G', 'Q']);
    expect(issues(after)).toEqual([]);
    expect(issuesAfterReopen(after)).toEqual([]);
  });

  it('保存して開き直しても印は残り（往復で同じ）、開き直した写しで N の終わりを外しても P は戻らない（GPT の審査）', () => {
    const before = endHere(project(), 'N', 3400);
    const independent = reparent(before, ['P'], parentNone, 3200).next;
    const copy = reopened(independent);
    expect(projectsEqual(copy, independent)).toBe(true);
    expect(markedAt(copy, 'P', 3200)).toBe(true);
    expect(markedAt(copy, 'P', 3400)).toBe(true);
    expect(markedAt(copy, 'Q', 3400)).toBe(false);
    const { root: after, restored } = setEndHere(copy, 'N', 3300, null);
    expect(restored).toEqual(['E', 'G', 'Q']);
    expect(parentAt(after, 'P', 3500)).toBeNull();
    expect(markedAt(after, 'P', 3500)).toBe(true);
    expect(issues(after)).toEqual([]);
    expect(projectsEqual(reopened(after), after)).toBe(true);
  });

  it('症状の出ない入力: 所属変更していなければ、4 州とも N の下へ戻る（今までどおり）', () => {
    const before = endHere(project(), 'N', 3400);
    const { root: after, restored } = setEndHere(before, 'N', 3300, null);
    expect(restored).toEqual(['E', 'G', 'P', 'Q']);
    expect(parentAt(after, 'P', 3500)).toBe('N');
    expect(issues(after)).toEqual([]);
  });

  it('B160 の引き継ぎも印で止まる: 元の上位領域が居ない年の最上位の記録でも、利用者が最上位にした印があれば止める', () => {
    const before = endHere(project(), 'N', 3400);
    // 3500 年に P を「最上位へ」（3400 年から最上位だが、利用者の明示として 3500 年の記録に印が付く）。
    const independent = reparent(before, ['P'], parentNone, 3500).next;
    expect(markedAt(independent, 'P', 3500)).toBe(true);
    expect(markedAt(independent, 'P', 3400)).toBe(false);
    expect(issues(independent)).toEqual([]);

    const { next } = reparent(independent, ['P'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'P', 3200)).toBe('D');
    expect(parentAt(next, 'P', 3400)).toBe('D'); // 印の無い帳簿の最上位は続きとみなして引き継ぐ
    expect(parentAt(next, 'P', 3500)).toBeNull(); // 印のある記録で止まる
    expect(markedAt(next, 'P', 3500)).toBe(true);
    expect(childIdsAt(next, 'D', 3400)).toEqual(['D1', 'P']);
    expect(childIdsAt(next, 'D', 3500)).toEqual(['D1']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('上位領域を選ぶ所属変更で印は落ちる（確定の年も、引き継いだ後の記録も）', () => {
    const before = endHere(project(), 'N', 3400);
    const independent = reparent(before, ['P'], parentNone, 3200).next;
    const { next } = reparent(independent, ['P'], parentExisting(fid('D')), 3300);
    expect(parentAt(next, 'P', 3300)).toBe('D');
    expect(markedAt(next, 'P', 3300)).toBe(false);
    expect(parentAt(next, 'P', 3400)).toBe('D');
    expect(markedAt(next, 'P', 3400)).toBe(false);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });
});

// 所属変更は選んだ地物そのものを移す（FR-48）。集約地物の歴史の錨は孫の出入りでは割れないので、確定の年の記録が効いて
// いる間に行き先がその下へ入る年があると、互いを上位領域にする記録（読み込みの検査は tree-topology:cycle と言う）になる。
// 止める所が無いので、確定は断る（`affiliation/parent-cycle-refusal.ts`）。
describe('所属変更の確定は、後の年に行き先が移す地物の下へ入る記録があり、止める歴史の錨が無ければ断る', () => {
  const withHistories = (histories: readonly FeatureHistory[]): DomainProject => aligned({ ...project(), histories });
  /** 連合 F（国 A ＞ 州 X ＞ 郡 X1）と国 B（郡 C）。3400 年に B が州 X の下へ入る。どれも無期限。 */
  function union(): DomainProject {
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    return withHistories([
      ownSeries('F', [[0, aggregate('F', ['A']), []]]),
      ownSeries('A', [[0, aggregate('A', ['X'], 'F'), []]]),
      ownSeries('X', [
        [0, aggregate('X', ['X1'], 'A'), []],
        [3400, aggregate('X', ['B', 'X1'], 'A'), []],
      ]),
      ownSeries('X1', [[0, x1.feature, x1.vertices]]),
      ownSeries('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'X'), []],
      ]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ]);
  }

  it.each(['F', 'A'])('3200 年に %s を B の下へ移すと 3400 年に輪ができるので、年と名前を持たせて断る', (target) => {
    const root = union();
    expect(issues(root)).toEqual([]);
    const r = buildAffiliationProposalForTargets(featuresAt(root, 3200), [fid(target)], parentExisting(fid('B')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAt(root, 3200)),
    });
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    expect(r.proposal.targetIds).toEqual([fid(target)]);
    let thrown: unknown;
    try {
      applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, y(3200)), calendar);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AffiliationParentCycleError);
    const nameOf = (id: string): string => featuresAt(root, 3200).find((f) => f.id === fid(id))!.attributes.name;
    expect(thrown).toMatchObject({ targetName: nameOf(target), destinationName: nameOf('B'), at: y(3400) });
  });

  it('確定の年に名前が無く、輪になる年に名前がある行き先は id で言う（後の年の名前へ進まない）', () => {
    const base = union();
    const nameless = (f: Feature): Feature => ({ ...f, attributes: { ...f.attributes, name: '' } });
    const root = withHistories(
      base.histories.map((h) =>
        h.featureId !== fid('B')
          ? h
          : ownSeries('B', [
              [0, nameless(aggregate('B', ['C'])), []],
              [3400, aggregate('B', ['C'], 'X'), []],
            ]),
      ),
    );
    const r = buildAffiliationProposalForTargets(featuresAt(root, 3200), [fid('F')], parentExisting(fid('B')), {
      idState: createIdGeneratorState(0, 0),
      now: () => 1,
      vertexStore: createVertexStore(verticesAt(root, 3200)),
    });
    expect(r.status).toBe('proposal');
    if (r.status !== 'proposal') return;
    let thrown: unknown;
    try {
      applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, y(3200)), calendar);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AffiliationParentCycleError);
    expect(thrown).toMatchObject({ destinationName: 'B', at: y(3400) });
  });

  it('郡 X1 だけを移すなら、同じ形でも輪はできない', () => {
    const root = union();
    const { next } = reparent(root, ['X1'], parentExisting(fid('B')), 3200);
    expect(parentAt(next, 'X1', 3200)).toBe('B');
    expect(parentAt(next, 'B', 3400)).toBe('X');
    expect(issues(next).filter((i) => i.startsWith('tree-topology:cycle'))).toEqual([]);
  });
});


// 下位領域を全て失って自動で消える上位領域は、確定の年から、その年に効いていた記録が続く間だけ消える。
// その下に居た地物（一緒に消える集約地物も）が後の年に記録を持つと、その年から再び現れ、消えた上位領域を
// 指す（B229）。所有者の答え（2026-11-22）「下位領域が戻る年に、消えた上位領域も戻す」: 上位領域の側に
// 後の記録があるかどうかで、つながりが残るかどうかを変えない。戻した上位領域の姿（名前・色・種別ラベル）は、
// 編集の前にその年に効いていた記録のもの。
describe('所属変更で空になって消えた上位領域は、下位領域が戻る年に戻る（B229）', () => {
  const withHistories = (histories: readonly FeatureHistory[]): DomainProject => aligned({ ...project(), histories });
  /** 3400 年から州 X の下へ入る国 B（郡 C）。 */
  function nationB(): FeatureHistory[] {
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    return [
      ownSeries('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'X'), []],
      ]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ];
  }
  /** 州 X（郡 X1）。3400 年から B も下位領域に持つ。 */
  function stateX(): FeatureHistory[] {
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    return [
      ownSeries('X', [
        [0, aggregate('X', ['X1'], 'A'), []],
        [3400, aggregate('X', ['B', 'X1'], 'A'), []],
      ]),
      ownSeries('X1', [[0, x1.feature, x1.vertices]]),
    ];
  }
  /**
   * 連合 F（国 A ＞ 州 X ＞ 郡 X1）と国 B（郡 C）。3400 年に B が州 X の下へ入る。どれも無期限。
   * `aRecordAt`: 国 A にその年の記録も置く（種別ラベルを「王国」に変える記録）。
   */
  function union(aRecordAt?: number): DomainProject {
    const a = aggregate('A', ['X'], 'F');
    return withHistories([
      ownSeries('F', [[0, aggregate('F', ['A']), []]]),
      ownSeries(
        'A',
        aRecordAt === undefined
          ? [[0, a, []]]
          : [
              [0, a, []],
              [aRecordAt, withKindLabel(a, '王国'), []],
            ],
      ),
      ...stateX(),
      ...nationB(),
    ]);
  }
  const moveX1 = (root: DomainProject): DomainProject => reparent(root, ['X1'], parentExisting(fid('B')), 3200).next;
  const kindLabelAt = (root: DomainProject, id: string, year: number): string | undefined =>
    featuresAt(root, year).find((f) => f.id === fid(id))?.kindLabel;
  /** 3200 年から 3400 年の手前まで X・A・F は居らず、3400 年から 連合 F ＞ 国 A ＞ 州 X ＞ 国 B のつながりで戻る。 */
  function expectChainBackAt3400(next: DomainProject): void {
    for (const id of ['X', 'A', 'F']) {
      expect(parentAt(next, id, 3199)).not.toBe('absent');
      expect(parentAt(next, id, 3200)).toBe('absent');
      expect(parentAt(next, id, 3399)).toBe('absent');
    }
    for (const year of [3400, 5000]) {
      expect(parentAt(next, 'F', year)).toBeNull();
      expect(parentAt(next, 'A', year)).toBe('F');
      expect(parentAt(next, 'X', year)).toBe('A');
      expect(parentAt(next, 'B', year)).toBe('X');
      expect(parentAt(next, 'X1', year)).toBe('B');
      expect(childIdsAt(next, 'F', year)).toEqual(['A']);
      expect(childIdsAt(next, 'A', year)).toEqual(['X']);
      expect(childIdsAt(next, 'X', year)).toEqual(['B']);
    }
    // 確定の年より前の記録は触らない。
    expect(parentAt(next, 'X', 3199)).toBe('A');
    expect(childIdsAt(next, 'X', 3199)).toEqual(['X1']);
    // 戻した記録に、利用者が最上位にした印（B184）は付かない。
    expect(isTopLevelByUser(featuresAt(next, 3400).find((f) => f.id === fid('F'))!)).toBe(false);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  }

  it('3200 年に郡 X1 を B へ移す。空になった州 X・国 A・連合 F は消え、X が再び現れる 3400 年に A・F も戻る', () => {
    const root = union();
    expect(issues(root)).toEqual([]);
    const next = moveX1(root);
    expectChainBackAt3400(next);
    // 戻した A・F の姿は、消える前に効いていた記録のもの。
    const a = (year: number) => featuresAt(next, year).find((f) => f.id === fid('A'))!;
    expect(a(3400).attributes).toEqual(a(3199).attributes);
    expect(a(3400).color).toEqual(a(3199).color);
    expect(kindLabelAt(next, 'A', 3400)).toBeUndefined();
  });

  it('対照: 国 A にも 3400 年の記録があっても、結果は同じ（A・F が 3400 年に戻る）。A の姿は 3400 年の記録のもの', () => {
    const root = union(3400);
    expect(issues(root)).toEqual([]);
    const next = moveX1(root);
    expectChainBackAt3400(next);
    expect(kindLabelAt(next, 'A', 3400)).toBe('王国');
  });

  it('押す前の予告: その年から存在しなくなる集約地物は確定の後と同じで、計画はどれも 3400 年に戻ると言う', () => {
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    const a = aggregate('A', ['X'], 'F');
    const root = withHistories([
      ownSeries('F', [[0, aggregate('F', ['A']), []]]),
      {
        featureId: fid('A'),
        series: {
          entries: [
            createAnchorEntry(anchorOf('anc-A-0', [a, aggregate('X', ['X1'], 'A'), x1.feature], x1.vertices), y(0), null),
            createAnchorEntry(
              anchorOf('anc-A-3400', [a, aggregate('X', ['B', 'X1'], 'A'), x1.feature], x1.vertices),
              y(3400),
              null,
            ),
          ],
        },
      },
      ...nationB(),
    ]);
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['X1'], parentExisting(fid('B')), 3200);
    expectChainBackAt3400(next);

    // 押す前の予告: その年から存在しなくなる集約地物は確定の後と同じで、どれも 3400 年に戻る。
    const emptied = aggregatesAbsentAfterMove(featuresAt(root, 3200), [fid('X1')], fid('B'));
    expect(emptied.map(String).sort()).toEqual(goneAt(root, next, 3200));
    // 並びは下から順（確認の画面が、この順で名前を並べる）。
    expect(emptied.map(String)).toEqual(['X', 'A', 'F']);
    const plans = planEmptiedParents(
      root.histories,
      planParentCarry(root.histories, [fid('X1')], toExisting('B'), y(3200), calendar),
      toExisting('B'),
      y(3200),
      calendar,
    );
    expect(plans.map((p) => [String(p.featureId), p.returns])).toEqual([
      ['X', [y(3400)]],
      ['A', [y(3400)]],
      ['F', [y(3400)]],
    ]);
  });

  it('国 A に 3300 年の記録（下位領域の居ない年）があっても、A が戻るのは下位領域が戻る 3400 年。姿は 3300 年の記録のもの', () => {
    const root = union(3300);
    expect(issues(root)).toEqual([]);
    const next = moveX1(root);
    expect(parentAt(next, 'A', 3300)).toBe('absent');
    expectChainBackAt3400(next);
    expect(kindLabelAt(next, 'A', 3400)).toBe('王国');
  });

  it('戻った下位領域がまた居なくなる年に、戻した上位領域も終わる（B が 3500 年に X を離れる）', () => {
    const a = aggregate('A', ['X'], 'F');
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    const root = withHistories([
      ownSeries('F', [[0, aggregate('F', ['A']), []]]),
      ownSeries('A', [[0, a, []]]),
      ownSeries('X', [
        [0, aggregate('X', ['X1'], 'A'), []],
        [3400, aggregate('X', ['B', 'X1'], 'A'), []],
        [3500, aggregate('X', ['X1'], 'A'), []],
      ]),
      ownSeries('X1', [[0, x1.feature, x1.vertices]]),
      ownSeries('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'X'), []],
        [3500, aggregate('B', ['C']), []],
      ]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    const next = moveX1(root);
    for (const id of ['X', 'A', 'F']) {
      expect(parentAt(next, id, 3399)).toBe('absent');
      expect(parentAt(next, id, 3400)).not.toBe('absent');
      expect(parentAt(next, id, 3499)).not.toBe('absent');
      expect(parentAt(next, id, 3500)).toBe('absent');
    }
    expect(parentAt(next, 'X', 3400)).toBe('A');
    expect(parentAt(next, 'A', 3400)).toBe('F');
    expect(parentAt(next, 'B', 3500)).toBeNull();
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('消えない上位領域の下へ戻る: 連合 F にほかの国 K が居れば F は消えず、A は 3400 年に F の下へ戻る。F の子の並びも年ごとに合う', () => {
    const a = aggregate('A', ['X'], 'F');
    const k1 = leafTile('K1', 40, 0, 10, 10, 'K');
    const f = aggregate('F', ['A', 'K']);
    const root = withHistories([
      ownSeries('F', [
        [0, f, []],
        [3300, withKindLabel(f, '連合'), []],
      ]),
      ownSeries('A', [[0, a, []]]),
      ownSeries('K', [[0, aggregate('K', ['K1'], 'F'), []]]),
      ownSeries('K1', [[0, k1.feature, k1.vertices]]),
      ...stateX(),
      ...nationB(),
    ]);
    expect(issues(root)).toEqual([]);
    const next = reparent(root, ['X1'], parentExisting(fid('B')), 3200).next;
    expect(childIdsAt(next, 'F', 3199)).toEqual(['A', 'K']);
    expect(childIdsAt(next, 'F', 3200)).toEqual(['K']);
    expect(childIdsAt(next, 'F', 3300)).toEqual(['K']);
    expect(parentAt(next, 'A', 3399)).toBe('absent');
    expect(parentAt(next, 'A', 3400)).toBe('F');
    expect(parentAt(next, 'X', 3400)).toBe('A');
    expect(childIdsAt(next, 'F', 3400)).toEqual(['A', 'K']);
    expect(kindLabelAt(next, 'F', 3400)).toBe('連合');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('消えない連合 F のほかの国 K が 3300 年に終わるなら、F は下位領域の居ない 3300〜3400 年だけ居ない', () => {
    const k1 = leafTile('K1', 40, 0, 10, 10, 'K');
    const root = withHistories([
      ownSeries('F', [
        [0, aggregate('F', ['A', 'K']), []],
        [3300, aggregate('F', ['A']), []],
      ]),
      ownSeries('A', [[0, aggregate('A', ['X'], 'F'), []]]),
      ownSeries('K', [[0, aggregate('K', ['K1'], 'F'), [], 3300]]),
      ownSeries('K1', [[0, k1.feature, k1.vertices, 3300]]),
      ...stateX(),
      ...nationB(),
    ]);
    expect(issues(root)).toEqual([]);
    const next = reparent(root, ['X1'], parentExisting(fid('B')), 3200).next;
    expect(childIdsAt(next, 'F', 3200)).toEqual(['K']);
    expect(parentAt(next, 'F', 3299)).toBeNull();
    expect(parentAt(next, 'F', 3300)).toBe('absent');
    expect(parentAt(next, 'F', 3399)).toBe('absent');
    expect(childIdsAt(next, 'F', 3400)).toEqual(['A']);
    expect(parentAt(next, 'A', 3400)).toBe('F');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('行き先が、消える上位領域のそのまた上位領域（郡 X1 を連合 F の直下へ）なら、F は移した郡を下位領域に持つので居続ける', () => {
    const root = union();
    const next = reparent(root, ['X1'], parentExisting(fid('F')), 3200).next;
    expect(parentAt(next, 'X1', 3200)).toBe('F');
    expect(parentAt(next, 'X', 3200)).toBe('absent');
    expect(parentAt(next, 'A', 3399)).toBe('absent');
    expect(childIdsAt(next, 'F', 3200)).toEqual(['X1']);
    expect(childIdsAt(next, 'F', 3400)).toEqual(['A', 'X1']);
    expect(parentAt(next, 'X', 3400)).toBe('A');
    expect(childIdsAt(next, 'X', 3400)).toEqual(['B']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('押す前の予告が数える「その年から存在しなくなる集約地物」は、行き先がどれでも確定の後と同じ', () => {
    const root = union();
    const cases: ReadonlyArray<readonly [ParentDecision, FeatureId | undefined]> = [
      [parentNone, undefined],
      [parentExisting(fid('B')), fid('B')],
      [parentExisting(fid('F')), fid('F')],
      [parentCreate({ name: '新しい州' }, parentExisting(fid('A'))), fid('A')],
      [parentCreate({ name: '新しい国' }, parentNone), undefined],
    ];
    for (const [decision, gaining] of cases) {
      const { next } = reparent(root, ['X1'], decision, 3200);
      const emptied = aggregatesAbsentAfterMove(featuresAt(root, 3200), [fid('X1')], gaining);
      expect(emptied.map(String).sort()).toEqual(goneAt(root, next, 3200));
    }
  });

  it('後の年に末端へ戻る記録が残る形: 国 N（州 P）が連合 F の下に居て、3600 年に N は末端へ戻る。3200 年に P を D へ移すと、N が再び現れる 3600 年に F も戻る', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'N');
    const p36 = leafTile('P', 0, 0, 10, 10, 'R');
    const n36 = leafTile('N', 10, 0, 10, 10, 'F', [p]);
    const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
    const r1 = leafTile('R1', 0, 80, 10, 10, 'R');
    const root = withHistories([
      ownSeries('F', [[0, aggregate('F', ['N']), []]]),
      ownSeries('N', [
        [0, aggregate('N', ['P'], 'F'), []],
        [3600, n36.feature, n36.vertices],
      ]),
      ownSeries('P', [
        [0, p.feature, p.vertices],
        [3600, p36.feature, p36.vertices],
      ]),
      ownSeries('D', [[0, aggregate('D', ['D1']), []]]),
      ownSeries('D1', [[0, d1.feature, d1.vertices]]),
      ownSeries('R', [
        [0, aggregate('R', ['R1']), []],
        [3600, aggregate('R', ['P', 'R1']), []],
      ]),
      ownSeries('R1', [[0, r1.feature, r1.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'P', 3200)).toBe('D');
    expect(parentAt(next, 'P', 3600)).toBe('R'); // 本当に変わっている記録で引き継ぎは止まる。
    expect(parentAt(next, 'N', 3200)).toBe('absent');
    expect(parentAt(next, 'F', 3200)).toBe('absent');
    expect(parentAt(next, 'F', 3599)).toBe('absent');
    expect(kindAt(next, 'N', 3600)).toBe('leaf');
    expect(parentAt(next, 'N', 3600)).toBe('F');
    expect(parentAt(next, 'F', 3600)).toBeNull();
    expect(childIdsAt(next, 'F', 3600)).toEqual(['N']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('下位領域が戻らない上位領域は、消えたまま', () => {
    // 3200 年に N の州を全部 D へ移すと N は消える。
    const root = project();
    const { next } = reparent(root, ['P', 'Q', 'E', 'G'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'N', 3200)).toBe('absent');
    expect(parentAt(next, 'N', 5000)).toBe('absent');
    const plans = planEmptiedParents(
      root.histories,
      planParentCarry(root.histories, ['P', 'Q', 'E', 'G'].map(fid), toExisting('D'), y(3200), calendar),
      toExisting('D'),
      y(3200),
      calendar,
    );
    expect(plans).toEqual([
      { featureId: fid('N'), emptiedAtStart: true, lost: [{ start: y(3200), end: null }], returns: [] },
    ]);
    expect(issues(next)).toEqual([]);
  });
});

// GPT の静的審査（2026-11-22、枝 fix-empty-parent-later）の指摘 3・4 と、足したいと言われた形。
describe('B229 の審査の手直し: 子の並びを揃える相手と、自動で消える地物の数え方', () => {
  const withHistories = (histories: readonly FeatureHistory[]): DomainProject => aligned({ ...project(), histories });
  /** 何件かの地物が同じ錨に居る系列（[年, その年の地物, 頂点, 終わりの年] の並び）。 */
  function sharedSeries(
    id: string,
    records: ReadonlyArray<readonly [number, readonly Feature[], readonly Vertex[], number?]>,
  ): FeatureHistory {
    return {
      featureId: fid(id),
      series: {
        entries: records.map(([s, features, vertices, end]) =>
          createAnchorEntry(anchorOf(`anc-${id}-${s}`, features, vertices), y(s), end === undefined ? null : y(end)),
        ),
      },
    };
  }
  /** 行き先の国 D（州 D1）。 */
  function nationD(): FeatureHistory[] {
    const d1 = leafTile('D1', 0, 40, 10, 10, 'D');
    return [ownSeries('D', [[0, aggregate('D', ['D1']), []]]), ownSeries('D1', [[0, d1.feature, d1.vertices]])];
  }
  /** ほかの国 K（州 K1）。`parent` の下。 */
  function nationK(parent: string): FeatureHistory[] {
    const k1 = leafTile('K1', 20, 0, 10, 10, 'K');
    return [ownSeries('K', [[0, aggregate('K', ['K1'], parent), []]]), ownSeries('K1', [[0, k1.feature, k1.vertices]])];
  }
  const plansFor = (root: DomainProject, ids: readonly string[], dest: string, year: number) => {
    return planEmptiedParents(
      root.histories,
      planParentCarry(root.histories, ids.map(fid), toExisting(dest), y(year), calendar),
      toExisting(dest),
      y(year),
      calendar,
    );
  };

  it('指摘 3: 国 A が 3000 年までだけ属していた連合 F は、3200 年に A が消えても子の並びが変わらない', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'A');
    const g = aggregate('G', ['F']);
    const root = withHistories([
      sharedSeries('G', [
        [0, [g, aggregate('F', ['A', 'K'], 'G')], []],
        [3000, [g, aggregate('F', ['K'], 'G')], []],
      ]),
      ownSeries('A', [
        [0, aggregate('A', ['P'], 'F'), []],
        [3000, aggregate('A', ['P']), []],
      ]),
      ownSeries('P', [[0, p.feature, p.vertices]]),
      ...nationK('F'),
      ...nationD(),
    ]);
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'A', 3199)).toBeNull();
    expect(parentAt(next, 'A', 3200)).toBe('absent');
    expect(childIdsAt(next, 'F', 2999)).toEqual(['A', 'K']);
    expect(childIdsAt(next, 'F', 3200)).toEqual(['K']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('Q2-4: 移す地物が、下位領域の途切れで存在しない年の記録にも、新しい所属を書く（下位領域が戻ったとき、その年だけ元の国の下に現れない）', () => {
    // A は 3300 年に州 P を持つ国になり、P は 3500 年に終わる（A の 3500 年からの記録は空のまま残っている）。
    const leafA = leafTile('A', 0, 0, 10, 10, 'F');
    const p = leafTile('P', 0, 0, 10, 10, 'A', [leafA]);
    const root = withHistories([
      ownSeries('F', [[0, aggregate('F', ['A']), []]]),
      ownSeries('A', [
        [0, leafA.feature, leafA.vertices],
        [3300, aggregate('A', ['P'], 'F'), []],
        [3500, aggregate('A', [], 'F'), []],
      ]),
      ownSeries('P', [[3300, p.feature, p.vertices, 3500]]),
      ...nationD(),
    ]);
    expect(issues(root)).toEqual([]);
    const plans = planParentCarry(root.histories, [fid('A')], toExisting('D'), y(3200), calendar);
    expect(plans.map((plan) => [plan.carried, plan.window])).toEqual([[[y(3300), y(3500)], [{ start: y(3200), end: y(3500) }]]]);
    const { next } = reparent(root, ['A'], parentExisting(fid('D')), 3200);
    for (const year of [3200, 3300, 3500]) {
      expect(rawParentAt(next, 'A', year)).toBe('D');
      expect(listedChildIdsAt(next, 'D', year)).toEqual(['A', 'D1']);
      expect(childIdsAt(next, 'F', year)).toBe('absent');
    }
    // 3500 年からの A は下位領域が居ないので存在しない。その年の記録も D を指している。
    expect(parentAt(next, 'A', 3499)).toBe('D');
    expect(parentAt(next, 'A', 3500)).toBe('absent');
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('指摘 3 の対照: 切った区間に上位領域だった連合 F は、子の並びを揃える', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'A');
    const g = aggregate('G', ['F']);
    const root = withHistories([
      sharedSeries('G', [[0, [g, aggregate('F', ['A', 'K'], 'G')], []]]),
      ownSeries('A', [[0, aggregate('A', ['P'], 'F'), []]]),
      ownSeries('P', [[0, p.feature, p.vertices]]),
      ...nationK('F'),
      ...nationD(),
    ]);
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(childIdsAt(next, 'F', 3199)).toEqual(['A', 'K']);
    expect(childIdsAt(next, 'F', 3200)).toEqual(['K']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('指摘 4: 記録の断面で作った提案も、もとから下位領域の無い Z の記録を触らない', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'A');
    const q = leafTile('Q', 10, 0, 10, 10, 'A');
    const z = aggregate('Z', []);
    const root = withHistories([
      ownSeries('A', [[0, aggregate('A', ['P', 'Q']), []]]),
      ownSeries('P', [[0, p.feature, p.vertices]]),
      ownSeries('Q', [[0, q.feature, q.vertices]]),
      ownSeries('Z', [
        [0, z, []],
        [3500, withKindLabel(z, '空の国'), []],
      ]),
      ...nationD(),
    ]);
    // 記録の断面には、下位領域の無い集約地物 Z が居る。提案は、その年に存在する地物だけを階層の検査に通す（Z は
    // その年に存在しない）ので、Z の記録があっても関係の無い所属変更を断らない。Z の記録は、前からどの年にも存在しない
    // 記録なので、確定は触らない（読み込みの検査が言う記録のまま）。
    expect(validateHierarchy(featuresAt(root, 3200)).ok).toBe(false);
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(aggregatesAbsentAfterMove(featuresAt(root, 3200), [fid('P')], fid('D'))).toEqual([]);
    expect(plansFor(root, ['P'], 'D', 3200)).toEqual([]);
    expect(next.histories.find((h) => h.featureId === fid('Z'))).toBe(root.histories.find((h) => h.featureId === fid('Z')));
    expect(parentAt(next, 'P', 3200)).toBe('D');
    // 行き先に選んだ下位領域の無い集約地物は、下位領域を得るので、その年から存在する。
    const into = reparent(root, ['P'], parentExisting(fid('Z')), 3200);
    expect(aggregatesAbsentAfterMove(featuresAt(root, 3200), [fid('P')], fid('Z'))).toEqual([]);
    expect(parentAt(into.next, 'Z', 3199)).toBe('absent');
    expect(childIdsAt(into.next, 'Z', 3200)).toEqual(['P']);
  });

  it('唯一の州 P が 3300 年に第三の国 R へ移り、3500 年に元の国 A へ戻る記録を持つ。3200 年に P を D へ移すと、引き継ぎは 3300 年で止まり、A は 3500 年に戻る', () => {
    const p = leafTile('P', 0, 0, 10, 10, 'A');
    const pR = leafTile('P', 0, 0, 10, 10, 'R');
    const r1 = leafTile('R1', 0, 80, 10, 10, 'R');
    const a = aggregate('A', ['P']);
    const root = withHistories([
      ownSeries('A', [
        [0, a, [], 3300],
        [3500, a, []],
      ]),
      ownSeries('P', [
        [0, p.feature, p.vertices],
        [3300, pR.feature, pR.vertices],
        [3500, p.feature, p.vertices],
      ]),
      ownSeries('R', [
        [0, aggregate('R', ['R1']), []],
        [3300, aggregate('R', ['P', 'R1']), []],
        [3500, aggregate('R', ['R1']), []],
      ]),
      ownSeries('R1', [[0, r1.feature, r1.vertices]]),
      ...nationD(),
    ]);
    expect(issues(root)).toEqual([]);
    const carry = planParentCarry(root.histories, [fid('P')], toExisting('D'), y(3200), calendar);
    expect(carry.map((c) => [c.carried, c.stopsAt])).toEqual([[[], y(3300)]]);
    expect(plansFor(root, ['P'], 'D', 3200).map((pl) => [String(pl.featureId), pl.lost, pl.returns])).toEqual([
      ['A', [{ start: y(3200), end: y(3300) }], [y(3500)]],
    ]);
    const { next } = reparent(root, ['P'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'P', 3200)).toBe('D');
    expect(childIdsAt(next, 'D', 3299)).toEqual(['D1', 'P']);
    expect(parentAt(next, 'P', 3300)).toBe('R');
    expect(childIdsAt(next, 'D', 3300)).toEqual(['D1']);
    expect(childIdsAt(next, 'R', 3300)).toEqual(['P', 'R1']);
    expect(parentAt(next, 'A', 3200)).toBe('absent');
    expect(parentAt(next, 'A', 3499)).toBe('absent');
    expect(parentAt(next, 'P', 3500)).toBe('A');
    expect(childIdsAt(next, 'A', 3500)).toEqual(['P']);
    expect(childIdsAt(next, 'R', 3500)).toEqual(['R1']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('移す地物 P が後の年に集約地物になり、消える国 A を下位領域に持つ。P が下位領域の居ない年だけ居なくなって戻る年にも、P は行き先 D の下', () => {
    // 3200 年に、最上位の P と、国 A の唯一の州 R を D へ移す。P は 3400 年から集約地物で A を下位領域に持ち、
    // 3500 年に州 S が A に入る。A は 3200〜3500 年に居ないので、P も 3400〜3500 年は下位領域が居ない。
    const p = leafTile('P', 0, 0, 10, 10);
    const r = leafTile('R', 20, 0, 10, 10, 'A');
    const s = leafTile('S', 40, 0, 10, 10);
    const s35 = leafTile('S', 40, 0, 10, 10, 'A');
    const root = withHistories([
      ownSeries('P', [
        [0, p.feature, p.vertices],
        [3400, aggregate('P', ['A']), []],
      ]),
      ownSeries('A', [
        [0, aggregate('A', ['R']), []],
        [3400, aggregate('A', ['R'], 'P'), []],
        [3500, aggregate('A', ['R', 'S'], 'P'), []],
      ]),
      ownSeries('R', [[0, r.feature, r.vertices]]),
      ownSeries('S', [
        [0, s.feature, s.vertices],
        [3500, s35.feature, s35.vertices],
      ]),
      ...nationD(),
    ]);
    expect(issues(root)).toEqual([]);
    const { next } = reparent(root, ['P', 'R'], parentExisting(fid('D')), 3200);
    expect(parentAt(next, 'P', 3200)).toBe('D');
    expect(parentAt(next, 'P', 3399)).toBe('D');
    expect(parentAt(next, 'P', 3400)).toBe('absent');
    expect(parentAt(next, 'A', 3499)).toBe('absent');
    // 戻った年にも、新しい所属のまま（直す前は最上位へ戻っていた）。
    expect(parentAt(next, 'P', 3500)).toBe('D');
    expect(childIdsAt(next, 'D', 3500)).toEqual(['D1', 'P', 'R']);
    expect(parentAt(next, 'A', 3500)).toBe('P');
    expect(childIdsAt(next, 'P', 3500)).toEqual(['A']);
    expect(childIdsAt(next, 'A', 3500)).toEqual(['S']);
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });

  it('既にある国 A の下に新しい上位領域を作って郡 X1 を入れる。A は居続け、空になった州 X は 3400 年に A の下へ戻り、A の子の並びは年ごとに合う', () => {
    const x1 = leafTile('X1', 0, 0, 10, 10, 'X');
    const c = leafTile('C', 20, 0, 10, 10, 'B');
    const root = withHistories([
      ownSeries('F', [[0, aggregate('F', ['A']), []]]),
      ownSeries('A', [[0, aggregate('A', ['X'], 'F'), []]]),
      ownSeries('X', [
        [0, aggregate('X', ['X1'], 'A'), []],
        [3400, aggregate('X', ['B', 'X1'], 'A'), []],
      ]),
      ownSeries('X1', [[0, x1.feature, x1.vertices]]),
      ownSeries('B', [
        [0, aggregate('B', ['C']), []],
        [3400, aggregate('B', ['C'], 'X'), []],
      ]),
      ownSeries('C', [[0, c.feature, c.vertices]]),
    ]);
    expect(issues(root)).toEqual([]);
    const decision = parentCreate({ name: '新しい州' }, parentExisting(fid('A')));
    const { next, proposal } = reparent(root, ['X1'], decision, 3200);
    expect(aggregatesAbsentAfterMove(featuresAt(root, 3200), [fid('X1')], fid('A')).map(String)).toEqual(['X']);
    expect(goneAt(root, next, 3200)).toEqual(['X']);
    const created = proposal.createdIds[0]!;
    for (const year of [3200, 3399, 3400, 5000]) {
      expect(parentAt(next, 'F', year)).toBeNull();
      expect(parentAt(next, 'A', year)).toBe('F');
      expect(childIdsAt(next, 'F', year)).toEqual(['A']);
      expect(parentAt(next, created, year)).toBe('A');
      expect(parentAt(next, 'X1', year)).toBe(String(created));
      expect(childIdsAt(next, created, year)).toEqual(['X1']);
    }
    expect(parentAt(next, 'X', 3200)).toBe('absent');
    expect(parentAt(next, 'X', 3399)).toBe('absent');
    expect(childIdsAt(next, 'A', 3200)).toEqual([String(created)]);
    expect(childIdsAt(next, 'A', 3399)).toEqual([String(created)]);
    expect(parentAt(next, 'X', 3400)).toBe('A');
    expect(childIdsAt(next, 'X', 3400)).toEqual(['B']);
    expect(childIdsAt(next, 'A', 3400)).toEqual(['X', String(created)].sort());
    expect(issues(next)).toEqual([]);
    expect(issuesAfterReopen(next)).toEqual([]);
  });
});

describe('所属変更: 前から食い違いのある記録の一覧は、確定の年より前の年では揃え直さない（B359）', () => {
  it('B359: 行き先の一覧の食い違いは、移した年より前の年では直さない', () => {
    // 連合 U（一覧は空）の下に州 C が居る食い違い。別の地物 X を 3200 年に U の下へ移す。
    const c = leafTile('C', 0, 0, 10, 10, 'U');
    const x = leafTile('X', 20, 0, 10, 10, undefined, [c]);
    const root: DomainProject = {
      histories: [
        {
          featureId: fid('U'),
          series: { entries: [createAnchorEntry(anchorOf('anc-U-1000', [aggregate('U', [])], []), y(1000), null)] },
        },
        {
          featureId: fid('C'),
          series: { entries: [createAnchorEntry(anchorOf('anc-C-1000', [c.feature], c.vertices), y(1000), null)] },
        },
        {
          featureId: fid('X'),
          series: { entries: [createAnchorEntry(anchorOf('anc-X-1000', [x.feature], x.vertices), y(1000), null)] },
        },
      ],
      settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
      baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    };
    expect(issues(root)).not.toEqual([]);
    expect(listedChildIdsAt(root, 'U', 3100)).toEqual([]);
    const { next } = reparent(root, ['X'], parentExisting(fid('U')), 3200);
    // 移した年より前は書かれたまま。確定の年以後は全部の子を揃える。
    expect(listedChildIdsAt(next, 'U', 3100)).toEqual([]);
    expect(listedChildIdsAt(next, 'U', 3199)).toEqual([]);
    expect(listedChildIdsAt(next, 'U', 3200)).toEqual(['C', 'X']);
    expect(parentAt(next, 'X', 3200)).toBe('U');
    // 前の年の食い違いは残る（直していない）。
    expect(issues(next)).not.toEqual([]);
  });
});
