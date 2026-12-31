// 「その時刻に効いている全系列の束」で掃除する削除の検査（所有者の裁定 2026-09-07「直す」）。
//
// 固定すること:
//   1. 集約地物 P から外の集約地物 Q へ移した子は、P を全部の年から消しても Q の子のまま残る
//      （以前は Q の錨に子が居ないので「下位領域を全部失った」と読まれ、Q ごと消えていた）。
//   2. 連邦化で作った集約地物 F でも同じ形になる。
//   3. 関係の無い地物を消しても、子が自分の系列を持つ集約地物は消えない。
//   4. 消える親を指していた「自分の系列を持つ子」の parentId も同じ操作で外れる
//      （教訓 5.21。以前は子の錨に親が居ないので掃除されず、保存前検査で止まった）。
//   5. 子を本当に全部失った集約地物は、連鎖して消える（FR-35）。

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../anchor-series';
import { parentCreate, parentExisting, parentNone } from '../affiliation/decision';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../editing/apply-affiliation-proposal';
import { createLeafFeature, FEATURE_KIND, type Feature } from '../feature';
import { existenceIndexOf, existenceIntervals } from '../hierarchy/existence';
import { createIdGeneratorState } from '../id-generator';
import type { FeatureId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import { checkBeforeSave } from '../persistence/pre-save';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';

import { deleteFeatureFromHistories, existingSlicesAtStarts } from './bundle';
import { deletionCascadeBetween, REMAINING_SIDE, type DeletionCascade } from './cascade';
import { DELETE_VERDICT, type DeleteVerdict } from './eligibility';
import { describeDeletionImpact } from './impact';
import { aggregate, anchorOf, eachInOwnSeries, fid, history, leafTile } from './fixtures';
import { childIdsIn } from '../hierarchy/fixtures-existence';

const calendar = getCalendar('gregorian');
const MOVE_YEAR = 1200;

/**
 * 集約地物 P とその子 a・b・c が、いずれも 1000 年・1200 年に自身の歴史の錨を持つ（ファイルを読み込んだ後の
 * 状態。B58）。ほかに最上位の末端地物 Q と、無関係な末端地物 Z を配置する。
 */
function nestedRoot(): DomainProject {
  const entries = [1000, MOVE_YEAR].map((year) => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const b = leafTile('b', 10, 0, 10, 10, 'P', [a]);
    const c = leafTile('c', 20, 0, 10, 10, 'P', [b]);
    return {
      anchor: anchorOf(
        `anchor-P-${String(year)}`,
        [aggregate('P'), a.feature, b.feature, c.feature],
        [...a.vertices, ...b.vertices, ...c.vertices],
      ),
      start: timePointYear(year),
      end: null,
    };
  });
  const q = leafTile('Q', 100, 0, 10, 10);
  const z = leafTile('Z', 200, 0, 10, 10);
  const histories: FeatureHistory[] = [
    { featureId: fid('P'), series: { entries } },
    {
      featureId: fid('Q'),
      series: {
        entries: [
          { anchor: anchorOf('anchor-Q', [q.feature], q.vertices), start: timePointYear(1000), end: null },
        ],
      },
    },
    {
      featureId: fid('Z'),
      series: {
        entries: [
          { anchor: anchorOf('anchor-Z', [z.feature], z.vertices), start: timePointYear(1000), end: null },
        ],
      },
    },
  ];
  return { histories: eachInOwnSeries(histories, calendar), settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

/** その時刻に効いている地物と頂点（全系列の束）。 */
function effectiveAt(
  histories: readonly FeatureHistory[],
  at: TimePoint,
): { features: Feature[]; store: VertexStore } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of histories) {
    const r = resolveAt(h.series, at, calendar);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, store: createVertexStore(vertices) };
}

/** 実際の所属変更の流れ（案を組む → 系列へ当てる）で a・b を動かす。 */
function moveAB(root: DomainProject, decision: Parameters<typeof buildAffiliationProposalForTargets>[2]): DomainProject {
  const at = timePointYear(MOVE_YEAR);
  const { features, store } = effectiveAt(root.histories, at);
  const result = buildAffiliationProposalForTargets(features, [fid('a'), fid('b')], decision, {
    idState: createIdGeneratorState(),
    now: () => 1,
    vertexStore: store,
  });
  if (result.status !== 'proposal') throw new Error(JSON.stringify(result));
  return applyAffiliationProposal(root, toAffiliationEditProposal(result.proposal, at), calendar);
}

function parentAt(histories: readonly FeatureHistory[], id: FeatureId, year: number): FeatureId | undefined | null {
  const f = effectiveAt(histories, timePointYear(year)).features.find((x) => x.id === id);
  return f === undefined ? null : f.parentId;
}

function deleteOrThrow(root: DomainProject, id: FeatureId): DomainProject {
  const out = deleteFeatureFromHistories(root.histories, id, calendar);
  if (out === null) throw new Error('no-op deletion');
  return { ...root, histories: out.histories };
}

/** 確定と同じ 1 本で削除した結果で数えた、削除の判定（画面の予告と同じ呼び方）。 */
function verdictOfDeleting(histories: readonly FeatureHistory[], id: FeatureId): DeleteVerdict {
  const out = deleteFeatureFromHistories(histories, id, calendar);
  if (out === null) throw new Error('no-op deletion');
  return describeDeletionImpact(histories, out.histories, id, calendar).verdict;
}

/** `id` が存在する年の区間（「開始-終了」。終わりなしは終了が空）。 */
function existsIn(histories: readonly FeatureHistory[], id: string): string[] {
  return existenceIntervals(existenceIndexOf(histories, calendar), fid(id)).map(
    (iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`,
  );
}

/** 確定と同じ 1 本で削除した結果から数えた、対象のほかに居なくなる集約地物。 */
function cascadeOfDeleting(histories: readonly FeatureHistory[], id: FeatureId): DeletionCascade {
  const out = deleteFeatureFromHistories(histories, id, calendar);
  if (out === null) throw new Error('no-op deletion');
  return deletionCascadeBetween(histories, out.histories, id, calendar);
}

describe('削除は「その時刻の全系列の束」で掃除する', () => {
  it('1500 年に存在しない国 C を連合の記録が指していても、連合に別の子が残る削除を許す', () => {
    const s = leafTile('s', 0, 0, 10, 10, 'C');
    const x = leafTile('X', 20, 0, 10, 10, 'U');
    const y = leafTile('Y', 40, 0, 10, 10, 'U');
    const u = aggregate('U');
    const histories = [
      history('U', [{ year: 1000, features: [u], vertices: [] }, { year: 1500, features: [u], vertices: [] }]),
      history('C', [{ year: 1000, features: [aggregate('C', 'U')], vertices: [] },
        { year: 1500, features: [aggregate('C', 'U')], vertices: [] }]),
      history('s', [{ year: 1000, end: 1500, features: [s.feature], vertices: s.vertices }]),
      history('X', [{ year: 1000, features: [x.feature], vertices: x.vertices }]),
      history('Y', [{ year: 1000, features: [y.feature], vertices: y.vertices }]),
    ];
    expect(verdictOfDeleting(histories, fid('X')).kind).toBe(DELETE_VERDICT.Allowed);
    expect(cascadeOfDeleting(histories, fid('X'))).toEqual({ autoRemovedIds: [], droppedDirectDomains: [], partlyRemoved: [] });
  });

  it('最後の下位領域を削除すると、国が存在しない年の記録も残さない', () => {
    const p = leafTile('p', 0, 0, 10, 10, 'A');
    const x = leafTile('X', 20, 0, 10, 10);
    const histories = [
      history('A', [{ year: 1000, features: [aggregate('A')], vertices: [] }, { year: 1500, features: [aggregate('A')], vertices: [] }]),
      history('p', [{ year: 1000, end: 1500, features: [p.feature], vertices: p.vertices }]),
      history('X', [{ year: 1000, features: [x.feature], vertices: x.vertices }]),
    ];
    expect(cascadeOfDeleting(histories, fid('p'))).toEqual({ autoRemovedIds: [fid('A')], droppedDirectDomains: [], partlyRemoved: [] });
    const after = deleteFeatureFromHistories(histories, fid('p'), calendar);
    expect(after?.histories.map((h) => h.featureId)).toEqual([fid('X')]);
  });

  it('始まりの年には空で、後の年から下位領域を持つ連合があっても、関係の無い面の削除は断らない', () => {
    const q = leafTile('q', 0, 0, 10, 10, 'M');
    const x = leafTile('X', 20, 0, 10, 10);
    const histories = [
      history('W', [{ year: 1000, features: [aggregate('W')], vertices: [] }]),
      history('M', [{ year: 1200, features: [aggregate('M', 'W')], vertices: [] }]),
      history('q', [{ year: 1200, features: [q.feature], vertices: q.vertices }]),
      history('X', [{ year: 1000, features: [x.feature], vertices: x.vertices }]),
    ];
    expect(verdictOfDeleting(histories, fid('X')).kind).toBe(DELETE_VERDICT.Allowed);
  });

  it('消える連合を指す直轄領の、存在しなかった年の記録は、連合の記録と一緒に消える', () => {
    const tile = leafTile('D', 0, 0, 10, 10, 'U');
    if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('直轄領の形がない');
    const d = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
      parentId: fid('U'), directDomain: true,
    });
    const x = leafTile('X', 20, 0, 10, 10, 'U');
    const histories = [
      history('D', [{ year: 1000, end: 1400, features: [d], vertices: tile.vertices }]),
      history('U', [{ year: 1500, features: [aggregate('U')], vertices: [] }]),
      history('X', [{ year: 1500, features: [x.feature], vertices: x.vertices }]),
    ];
    // 前提: U の居ない 1000 年には、直轄領 D は存在しない。
    expect(existsIn(histories, 'D')).toEqual([]);
    const after = deleteFeatureFromHistories(histories, fid('X'), calendar);
    expect(after?.histories).toEqual([]);
    expect([...(after?.deleted ?? [])].sort()).toEqual(['D', 'U', 'X']);
    // 確認の画面には、連合の記録と一緒に消える直轄領の記録の年を出す。
    expect(cascadeOfDeleting(histories, fid('X'))).toEqual({
      autoRemovedIds: [fid('U')],
      droppedDirectDomains: [{ featureId: fid('U'), years: [{ start: timePointYear(1000), end: timePointYear(1400) }] }],
      partlyRemoved: [],
    });
  });

  it('直轄領そのものを削除して国が無くなるとき、削除した直轄領の記録は「一緒に消える直轄領の記録」に数えない', () => {
    const tile = leafTile('D', 0, 0, 10, 10, 'U');
    if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('直轄領の形がない');
    const d = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
      parentId: fid('U'), directDomain: true,
    });
    const other = leafTile('E', 20, 0, 10, 10, 'U');
    if (other.feature.kind !== FEATURE_KIND.Leaf) throw new Error('直轄領の形がない');
    const e = createLeafFeature(other.feature.id, other.feature.attributes, other.feature.color, other.feature.shape, {
      parentId: fid('U'), directDomain: true,
    });
    const histories = [
      history('D', [{ year: 1000, features: [d], vertices: tile.vertices }]),
      history('U', [{ year: 1000, features: [aggregate('U')], vertices: [] }]),
    ];
    expect(deleteFeatureFromHistories(histories, fid('D'), calendar)?.histories).toEqual([]);
    expect(cascadeOfDeleting(histories, fid('D'))).toEqual({ autoRemovedIds: [fid('U')], droppedDirectDomains: [], partlyRemoved: [] });
    // 国の記録より古い年にだけ記録のある、別の直轄領の記録は、一緒に消えるので数える。
    const withHidden = [...histories, history('E', [{ year: 900, end: 950, features: [e], vertices: other.vertices }])];
    expect(cascadeOfDeleting(withHidden, fid('D'))).toEqual({
      autoRemovedIds: [fid('U')],
      droppedDirectDomains: [{ featureId: fid('U'), years: [{ start: timePointYear(900), end: timePointYear(950) }] }],
      partlyRemoved: [],
    });
  });

  it('外の集約地物へ移した子は、元の集約地物を消しても行き先の子のまま残る', () => {
    const moved = moveAB(nestedRoot(), parentExisting(fid('Q')));
    // 前提: 移した子は自分の系列を持ち、Q の錨には居ない（Q は錨 1 枚だけ見ると空に見える形）。
    expect(moved.histories.some((h) => h.featureId === fid('a'))).toBe(true);
    expect(parentAt(moved.histories, fid('a'), MOVE_YEAR)).toBe(fid('Q'));

    const after = deleteOrThrow(moved, fid('P'));

    // Q は消えていない（系列が残り、1200 年に集約として居る）。
    expect(after.histories.some((h) => h.featureId === fid('Q'))).toBe(true);
    const q = effectiveAt(after.histories, timePointYear(MOVE_YEAR)).features.find(
      (f) => f.id === fid('Q'),
    );
    expect(q?.kind).toBe('aggregate');
    // 移した子の上位領域は Q のまま。
    expect(parentAt(after.histories, fid('a'), MOVE_YEAR)).toBe(fid('Q'));
    expect(parentAt(after.histories, fid('b'), MOVE_YEAR)).toBe(fid('Q'));
    // P は全部の年から居ない。
    expect(after.histories.some((h) => h.featureId === fid('P'))).toBe(false);
    // 残っていた子 c は最上位として生き残る（消える親を指したままにしない）。
    expect(parentAt(after.histories, fid('c'), 1000)).toBeUndefined();
    expect(parentAt(after.histories, fid('c'), MOVE_YEAR)).toBeUndefined();
    // 1000 年（移す前）の a も、消えた P を指したままにしない。
    expect(parentAt(after.histories, fid('a'), 1000)).toBeUndefined();

    // 読み込みの整合検査も保存前検査も通る。
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after, calendar)).toEqual([]);
  });

  it('連邦化で作った集約地物でも同じ（元の集約地物を消しても連邦は残る）', () => {
    const federated = moveAB(nestedRoot(), parentCreate({ name: '連邦' }, parentNone));
    const fedId = parentAt(federated.histories, fid('a'), MOVE_YEAR);
    expect(fedId).not.toBeNull();
    expect(fedId).not.toBeUndefined();
    const federationId = fedId as FeatureId;
    expect(federationId).not.toBe(fid('P'));

    const after = deleteOrThrow(federated, fid('P'));

    expect(after.histories.some((h) => h.featureId === federationId)).toBe(true);
    expect(parentAt(after.histories, fid('a'), MOVE_YEAR)).toBe(federationId);
    expect(parentAt(after.histories, fid('b'), MOVE_YEAR)).toBe(federationId);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(after, calendar)).toEqual([]);
  });

  it('関係の無い地物を消しても、子が自分の系列を持つ集約地物は消えない', () => {
    const moved = moveAB(nestedRoot(), parentExisting(fid('Q')));
    const after = deleteOrThrow(moved, fid('Z'));
    expect(after.histories.some((h) => h.featureId === fid('Q'))).toBe(true);
    const q = effectiveAt(after.histories, timePointYear(MOVE_YEAR)).features.find(
      (f) => f.id === fid('Q'),
    );
    expect(q?.kind).toBe('aggregate');
    expect(parentAt(after.histories, fid('a'), MOVE_YEAR)).toBe(fid('Q'));
    expect(after.histories.some((h) => h.featureId === fid('Z'))).toBe(false);
  });

  it('子を本当に全部失った集約地物は連鎖して消える（FR-35 はそのまま）', () => {
    const moved = moveAB(nestedRoot(), parentCreate({ name: '連邦' }, parentNone));
    const federationId = parentAt(moved.histories, fid('a'), MOVE_YEAR) as FeatureId;
    // 連邦の子 a を消しても b が居るので連邦は残る。
    const afterA = deleteOrThrow(moved, fid('a'));
    expect(afterA.histories.some((h) => h.featureId === federationId)).toBe(true);
    // b も消すと連邦は下位領域を全部失って消える。
    const afterB = deleteOrThrow(afterA, fid('b'));
    expect(afterB.histories.some((h) => h.featureId === federationId)).toBe(false);
  });

  it('影響の一覧と判定も束で数える（行き先の集約地物を「自動で消える」と言わない）', () => {
    const moved = moveAB(nestedRoot(), parentExisting(fid('Q')));
    expect(cascadeOfDeleting(moved.histories, fid('P')).autoRemovedIds).not.toContain(fid('Q'));
    // 束で見れば Q は子を持つので、「再編できない」の警告にもならない。
    expect(verdictOfDeleting(moved.histories, fid('P')).kind).toBe(DELETE_VERDICT.Allowed);
  });
});

describe('集約地物の記録を落とすのは、どの年にも子が居ないときだけ', () => {
  /**
   * 連邦 F の歴史の錨は 1100 年から始まる（開始年をより古い年へ変更した状態）。子 a・b は 1200
   * 年から F の子となる（独立した系列）。無関係な Z と W を配置する。F の錨の開始時点（1100 年）
   * には子が存在しない。
   */
  function federationStartedEarly(): DomainProject {
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
    const z = leafTile('Z', 200, 0, 10, 10);
    const own = (id: string, feature: Feature, vertices: Vertex[]): FeatureHistory => ({
      featureId: fid(id),
      series: {
        entries: [
          { anchor: anchorOf(`anchor-${id}-1000`, [feature], vertices), start: timePointYear(1000), end: null },
          {
            anchor: anchorOf(`anchor-${id}-1200`, [{ ...feature, parentId: fid('F') } as Feature], vertices),
            start: timePointYear(1200),
            end: null,
          },
        ],
      },
    });
    const histories: FeatureHistory[] = [
      {
        featureId: fid('F'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-F-1100', [aggregate('F')], []), start: timePointYear(1100), end: null },
          ],
        },
      },
      own('a', a.feature, a.vertices),
      own('b', b.feature, b.vertices),
      {
        featureId: fid('Z'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-Z', [z.feature], z.vertices), start: timePointYear(1000), end: null },
          ],
        },
      },
    ];
    return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
  }

  it('区間の途中から子が居る連邦は、関係の無い地物を消しても消えない（反証 #3 H1b）', () => {
    const root = federationStartedEarly();
    const after = deleteOrThrow(root, fid('Z'));
    expect(after.histories.some((h) => h.featureId === fid('F'))).toBe(true);
    expect(parentAt(after.histories, fid('a'), 1200)).toBe(fid('F'));
    expect(parentAt(after.histories, fid('b'), 1300)).toBe(fid('F'));
    // 影響一覧でも「自動で消える」とは判定せず、チェックも通過する（削除前から存在する状態を削除が
    // 原因とみなさない）。
    expect(cascadeOfDeleting(root.histories, fid('Z')).autoRemovedIds).not.toContain(fid('F'));
    expect(verdictOfDeleting(root.histories, fid('Z')).kind).toBe(DELETE_VERDICT.Allowed);
  });

  it('区間の途中から子が居る連邦の、途中から入った子を消すと、もう子の居ない連邦は消える', () => {
    const afterA = deleteOrThrow(federationStartedEarly(), fid('a'));
    expect(afterA.histories.some((h) => h.featureId === fid('F'))).toBe(true);
    const afterB = deleteOrThrow(afterA, fid('b'));
    expect(afterB.histories.some((h) => h.featureId === fid('F'))).toBe(false);
  });
});

describe('削除の影響: 一部の年からだけ消える集約地物を「自動で消える」と数えない（手直し 3 回目 / 再検証 #3）', () => {
  it('連邦の州 a を 1400 年で終わらせてから州 b を消すと、連邦は 1400 年からだけ消え、前の年は残る', () => {
    // 連邦 F（1200 年から）。a は [1200, 1400)、b は 1200 年からずっと。F の記録は 1400 年で割られている。
    const a = leafTile('a', 0, 0, 10, 10, 'F');
    const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
    const histories: FeatureHistory[] = [
      {
        featureId: fid('F'),
        series: {
          entries: [
            { anchor: anchorOf('anchor-F-1200', [aggregate('F')], []), start: timePointYear(1200), end: null },
            { anchor: anchorOf('anchor-F-1400', [aggregate('F')], []), start: timePointYear(1400), end: null },
          ],
        },
      },
      { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('anchor-a', [a.feature], a.vertices), start: timePointYear(1200), end: timePointYear(1400) }] } },
      { featureId: fid('b'), series: { entries: [{ anchor: anchorOf('anchor-b', [b.feature], b.vertices), start: timePointYear(1200), end: null }] } },
    ];
    const cascade = cascadeOfDeleting(histories, fid('b'));
    expect(cascade.autoRemovedIds).not.toContain(fid('F'));
    expect(cascade.partlyRemoved).toEqual([{ featureId: fid('F'), remains: REMAINING_SIDE.Older }]);
    const out = deleteFeatureFromHistories(histories, fid('b'), calendar)!;
    expect(parentAt(out.histories, fid('a'), 1300)).toBe(fid('F'));
    // F の記録は切らない。1400 年から存在しないことは、読む側が決める。
    expect(existsIn(out.histories, 'F')).toEqual(['1200-1400']);
    expect(effectiveAt(out.histories, timePointYear(1500)).features.map((f) => f.id)).toEqual([fid('F')]);
  });
});

it('一部の年から居なくなる集約地物は、上位領域を指したまま、その年は存在する下位領域に数えない', () => {
  const a = leafTile('a', 0, 0, 10, 10, 'F');
  const b = leafTile('b', 10, 0, 10, 10, 'F', [a]);
  const c = leafTile('c', 20, 0, 10, 10, 'U', [b]);
  const root: DomainProject = {
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    histories: [
      history('U', [{ year: 1000, features: [aggregate('U')], vertices: [] }]),
      history('F', [
        { year: 1000, features: [aggregate('F', 'U')], vertices: [] },
        { year: 1400, features: [aggregate('F', 'U')], vertices: [] },
      ]),
      history('a', [{ year: 1000, end: 1400, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
      history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
    ],
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  const after = deleteOrThrow(root, fid('b'));
  const idsAt = (year: number) => childIdsIn(effectiveAt(after.histories, timePointYear(year)).features, fid('U'));
  expect(idsAt(1300)).toEqual([fid('F'), fid('c')]);
  expect(idsAt(1500)).toEqual([fid('F'), fid('c')]);
  expect(existsIn(after.histories, 'F')).toEqual(['1000-1400']);
  const existingAt1400 = existingSlicesAtStarts(after.histories, calendar)[1];
  expect(existingAt1400?.features.map((f) => f.id)).toEqual([fid('U'), fid('c')]);
  expect([...(existingAt1400?.absentIds ?? [])]).toEqual([fid('F')]);
  expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
});

describe('B308: 持ち主と錨の id に区切りの文字が入っても別の錨と取り違えない', () => {
  it('集約地物 P（錨「y\\u0000z」）と地物「P\\u0000y」（錨「z」）があっても、消えていない P の上位領域を切らない', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'P');
    const other = leafTile('P\u0000y', 20, 0, 10, 10);
    const target = leafTile('T', 40, 0, 10, 10);
    const entry = (anchorId: string, features: Parameters<typeof anchorOf>[1], vertices: Parameters<typeof anchorOf>[2]) => ({
      anchor: anchorOf(anchorId, features, vertices),
      start: timePointYear(1000),
      end: null,
    });
    const histories: FeatureHistory[] = [
      { featureId: fid('U'), series: { entries: [entry('anchor-U', [aggregate('U')], [])] } },
      {
        featureId: fid('P'),
        series: { entries: [entry('y\u0000z', [aggregate('P', 'U')], [])] },
      },
      { featureId: fid('A'), series: { entries: [entry('anchor-A', [a.feature], a.vertices)] } },
      {
        featureId: fid('P\u0000y'),
        series: { entries: [entry('z', [other.feature], other.vertices)] },
      },
      { featureId: fid('T'), series: { entries: [entry('anchor-T', [target.feature], target.vertices)] } },
    ];
    const out = deleteOrThrow({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS }, fid('T')).histories;
    const u = out
      .flatMap((h) => h.series.entries)
      .flatMap((e) => e.anchor.snapshot.features)
      .find((f) => f.id === fid('U'));
    expect(u?.kind).toBe(FEATURE_KIND.Aggregate);
    expect(out).toEqual(histories.filter((h) => h.featureId !== fid('T')));
  });
});

describe('B294: 年によって別の上位領域の唯一の下位領域である地物を消しても、空の上位領域は残らない', () => {
  it('P・Q のどちらも途中の年だけ下位領域を全て失う形で、連合 U はその間だけ居なくなり戻る', () => {
    const tP = leafTile('T', 0, 0, 10, 10, 'P');
    const tQ = leafTile('T', 0, 0, 10, 10, 'Q');
    const a = leafTile('A', 20, 0, 10, 10, 'P');
    const b = leafTile('B', 40, 0, 10, 10, 'Q');
    const histories = [
      history('U', [
        { year: 1000, features: [aggregate('U')], vertices: [] },
        { year: 2000, features: [aggregate('U')], vertices: [] },
      ]),
      history('P', [
        { year: 1000, features: [aggregate('P', 'U')], vertices: [] },
        { year: 2000, features: [aggregate('P', 'U')], vertices: [] },
        { year: 3000, features: [aggregate('P', 'U')], vertices: [] },
      ]),
      history('Q', [
        { year: 2000, features: [aggregate('Q', 'U')], vertices: [] },
        { year: 3000, features: [aggregate('Q', 'U')], vertices: [] },
      ]),
      history('T', [
        { year: 1000, end: 2000, features: [tP.feature], vertices: tP.vertices },
        { year: 2000, end: 3000, features: [tQ.feature], vertices: tQ.vertices },
      ]),
      history('A', [{ year: 3000, features: [a.feature], vertices: a.vertices }]),
      history('B', [{ year: 3000, features: [b.feature], vertices: b.vertices }]),
    ];
    const root: DomainProject = { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);

    const after = deleteOrThrow(root, fid('T'));

    // どの年にも下位領域の無い集約地物が残っていない（読み込みの整合検査が何も言わない）。
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    // P・Q が戻る年には、U の下位領域にも両方が戻っている。
    expect(childIdsIn(effectiveAt(after.histories, timePointYear(3500)).features, fid('U'))).toEqual([fid('P'), fid('Q')]);
  });
});

describe('B361: 同じ持ち主の系列が 2 本あるとき、削除の判定は先の系列だけを読む', () => {
  it('2 本目にだけ居る下位領域は、集約地物を存在させる材料にならない', () => {
    const cFirst = leafTile('c', 0, 0, 10, 10);
    const cSecond = leafTile('c', 20, 0, 10, 10, 'P');
    const z = leafTile('Z', 40, 0, 10, 10);
    const histories = [
      history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
      history('c', [{ year: 1000, features: [cFirst.feature], vertices: cFirst.vertices }]),
      history('c', [{ year: 1000, features: [cSecond.feature], vertices: cSecond.vertices }]),
      history('Z', [{ year: 1000, features: [z.feature], vertices: z.vertices }]),
    ];
    const [slice] = existingSlicesAtStarts(histories, calendar);
    // 判定の世界は先の系列だけ（P は数えられる下位領域が居ないので存在しない）。
    expect(slice?.features.map((f) => f.id)).toEqual([fid('c'), fid('Z')]);
    expect([...(slice?.absentIds ?? [])]).toEqual([fid('P')]);
  });

  it('重複した id そのものを消すと 2 本とも消え、2 本目の参照も掃除される', () => {
    const dupFirst = leafTile('dup', 0, 0, 10, 10);
    const dupSecond = leafTile('dup', 20, 0, 10, 10, 'Z');
    const z = leafTile('Z', 40, 0, 10, 10);
    const histories = [
      history('dup', [{ year: 1000, features: [dupFirst.feature], vertices: dupFirst.vertices }]),
      history('dup', [{ year: 1000, features: [dupSecond.feature], vertices: dupSecond.vertices }]),
      history('Z', [{ year: 1000, features: [z.feature], vertices: z.vertices }]),
    ];
    const root: DomainProject = { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
    const afterDup = deleteOrThrow(root, fid('dup'));
    expect(afterDup.histories.map((h) => h.featureId)).toEqual([fid('Z')]);
    const afterZ = deleteOrThrow(root, fid('Z'));
    const second = afterZ.histories.filter((h) => h.featureId === fid('dup'))[1]!;
    expect(second.series.entries[0]!.anchor.snapshot.features[0]!.parentId).toBeUndefined();
  });
});
