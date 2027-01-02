// 上位領域を下位領域ごと終了させた記録（B730）を編集したときに、終了したままの年に地物が現れないこと、重なりと
// 共有頂点の食い違いをそのまま確定しないこと。最後に、入れ子の連合・再登場・所属の移動を混ぜたランダムな操作で、
// 確定の後に新しい不整合が発生しないこと。

import { describe, expect, it } from 'vitest';

import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../domain/affiliation/decision';
import { setEndWithChildren } from '../domain/anchor-series';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { fid } from '../domain/deletion/fixtures';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { FEATURE_KIND, referencedVertexIds, type LeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { getVertex } from '../domain/vertex';
import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { aggOf, calendar, existing, hist, issues, leafOf, project, verts, Y } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, type AnchorIntervalEditIntent } from './property/contracts';
import { startMove } from './reparent/fixtures-commit-move';
import { UI_COMMAND_LABEL } from './shell/command-result';

/** 歴史の錨 1 本: 始まり・終わり・上位領域・終わりで下位領域ごと終わるか。 */
type Entry = readonly [start: number, end?: number | undefined, parent?: string | undefined, withChildren?: boolean];

function nation(id: string, ...entries: readonly Entry[]): FeatureHistory {
  const h = hist(id, entries.map(([year, end, parent]) =>
    ({ year, ...(end === undefined ? {} : { end }), features: [aggOf(id, parent)], vertices: [] })));
  return { ...h, series: entries.reduce((series, [, end, , marked]) =>
    (end !== undefined && marked === true ? setEndWithChildren(series, Y(end), true, calendar) : series), h.series) };
}
/** 経度 `x` から幅 10 度の面。隣り合う面は境の頂点を共有する。 */
function land(id: string, x: number, directDomain: boolean, ...entries: readonly Entry[]): FeatureHistory {
  const ring: [string, number, number][] = [
    [`v${String(x)}_0`, x, 0], [`v${String(x + 10)}_0`, x + 10, 0], [`v${String(x + 10)}_10`, x + 10, 10], [`v${String(x)}_10`, x, 10],
  ];
  return hist(id, entries.map(([year, end, parent]) => ({
    year, ...(end === undefined ? {} : { end }), vertices: verts(ring),
    features: [leafOf(id, ring.map((r) => r[0]), { ...(parent === undefined ? {} : { parent }), ...(directDomain ? { directDomain } : {}) })],
  })));
}
let minted = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`w${String((minted += 1))}`), nextRingId: () => asRingId(`w${String((minted += 1))}`),
});
const anchorOf = (root: DomainRoot, id: string, year: number) =>
  root.histories.find((h) => h.featureId === fid(id))!.series.entries.find((e) => e.start.year === year)!.anchor.id;
type Edit = AnchorIntervalEditIntent extends infer I ? (I extends unknown ? Omit<I, 'featureId' | 'anchorId'> : never) : never;
/** 存続期間の編集。確定すれば記録を返し、しなければ理由（拒否の `code` か、確定処理の状態）を返す。 */
function edit(root: DomainRoot, id: string, year: number, intent: Edit): DomainRoot | string {
  const started = createLiveIntervalBinding(access(root)).start(
    { featureId: fid(id), anchorId: anchorOf(root, id, year), ...intent } as AnchorIntervalEditIntent);
  return started.ok ? stateOf(started.result) : started.reason.code;
}
const stateOf = (result: ProcessResult<DomainRoot>): DomainRoot | string =>
  (result.status === PROCESS_STATUS.Committed ? result.state : result.status);
const setEnd = (root: DomainRoot, id: string, year: number, end: number | null, endsWithChildren?: boolean) => edit(root, id, year, {
  op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: end === null ? null : Y(end), ...(endsWithChildren === undefined ? {} : { endsWithChildren }),
} as Edit);
const changeStart = (root: DomainRoot, id: string, year: number, start: number) =>
  edit(root, id, year, { op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(start) } as Edit);
const remove = (root: DomainRoot, id: string, year: number) => edit(root, id, year, { op: ANCHOR_INTERVAL_OP.Delete } as Edit);
/** 面の `index` 番目の角を、経度で `by` 度動かす。共有する隣も動く。 */
function moveCorner(root: DomainRoot, id: string, year: number, index: number, by: number): DomainRoot | string {
  const feature = featuresAt(root, Y(year)).find((f): f is LeafFeature => f.id === fid(id) && f.kind === FEATURE_KIND.Leaf);
  if (feature === undefined) return '居ない';
  const ids = referencedVertexIds(feature);
  const vertex = getVertex(verticesAt(root, Y(year)), ids[index % ids.length]!)!;
  const { lon, lat } = vertex.coordinate;
  return stateOf(createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.Edit).startProcess(
    createEditProposal(feature.id, Y(year), buildSnapshot({ feature, vertices: [{ ...vertex, coordinate: { lon: lon + by, lat } }] }))));
}
function committed(result: DomainRoot | string): DomainRoot {
  if (typeof result === 'string') throw new Error(`確定しない: ${result}`);
  return result;
}
const entriesOf = (root: DomainRoot, id: string): readonly string[] =>
  (root.histories.find((h) => h.featureId === fid(id))?.series.entries ?? []).map(({ start, end, anchor }) =>
    `${String(start.year)}-${end === null ? '' : String(end.year)}${anchor.snapshot.features[0]!.kind === FEATURE_KIND.Leaf ? '面' : '国'}`);

describe('終わったままの国の、ただ 1 つの州の開始年を動かす（B730）', () => {
  /** 連合 L は 1500 年に下位領域ごと終わる。国 N に州 P と直轄領 D。 */
  const union = (marked: boolean) => project([
    nation('L', [1000, 1500, undefined, marked]), land('K', 60, false, [1000, undefined, 'L']), nation('N', [1000, undefined, 'L']),
    land('P', 0, false, [1000, undefined, 'N']), land('D', 10, true, [1000, undefined, 'N']),
  ]);

  it('国は戻らず、連合の終わりを外すと、国は州が戻る年から州と直轄領に分かれる', () => {
    const edited = committed(changeStart(union(true), 'P', 1000, 1950));
    expect([1100, 1500, 1900, 1950].map((y) => existing(edited, y))).toEqual([['K', 'L', 'N'], [], [], ['P']]);
    expect(issues(edited)).toEqual([]);
    for (const [name, end, marked] of [['終わりを外す', null, undefined], ['解散に戻す', 1500, false]] as const) {
      const back = committed(setEnd(edited, 'L', 1000, end, marked));
      const plain = committed(changeStart(union(false), 'P', 1000, 1950));
      const control = end === null ? committed(setEnd(plain, 'L', 1000, null)) : plain;
      expect(entriesOf(back, 'N'), name).toEqual(entriesOf(control, 'N'));
      for (const y of [1100, 1500, 1900, 1950]) expect(existing(back, y).length, `${name} ${String(y)}`).toBe(existing(control, y).length);
      expect(issues(back), name).toEqual([]);
    }
  });

  it.each([['最上位', parentNone], ['別の国', parentExisting(fid('M'))]] as const)(
    '州の開始年を動かした後に国を%sへ移すと、国は終わらなくなり、州が戻る年から州と直轄領に分かれる', (_name, to) => {
      const world = union(true);
      const edited = committed(changeStart(
        { ...world, histories: [...world.histories, nation('M', [1000]), land('W', 80, false, [1000, undefined, 'M'])] }, 'P', 1000, 1950));
      const after = committed(stateOf(startMove(edited, Y(1400), [fid('N')], to)));
      expect(entriesOf(after, 'N')).toEqual(['1000-面', '1400-面', '1950-国']);
      expect([1500, 1949].map((y) => existing(after, y))).toEqual([['M', 'N', 'W'], ['M', 'N', 'W']]);
      expect(existing(after, 1950)).toHaveLength(5);
      expect(issues(after)).toEqual([]);
    });

  it('州の古い歴史の錨を消しても、下位領域を持つ 1 枚の面を残さない', () => {
    const edited = committed(remove(project([
      nation('L', [1000, 1100, undefined, true]), land('K', 60, false, [1000, undefined, 'L']), nation('N', [1000, undefined, 'L']),
      land('P', 0, false, [1000, undefined, 'N'], [1200, undefined, 'N']), land('D', 10, true, [1000, undefined, 'N']),
    ]), 'P', 1000));
    expect([1100, 1200].map((y) => existing(edited, y))).toEqual([[], ['P']]);
    expect(issues(edited)).toEqual([]);
  });

  it.each([1500, 1950])('一緒に終わっていた直轄領は、州の開始年を %i 年へ動かしても現れない', (start) => {
    const edited = committed(changeStart(project([
      nation('N', [1000, 1500, undefined, true]), land('P', 0, false, [1000, undefined, 'N']), land('D', 10, true, [1000, undefined, 'N']),
      // 終わった後の土地に描いた面。直轄領が現れると重なる。
      land('Z', 10, false, [1600]),
    ]), 'P', 1000, start));
    expect([1100, 1550, 1700].map((y) => existing(edited, y).filter((id) => id !== 'P'))).toEqual([['N'], [], ['Z']]);
    expect(issues(edited)).toEqual([]);
  });
});

describe('終わったままの地物が現れる編集で、確定してはいけないものを通さない（B730）', () => {
  it.each([1100, 1200])('連合の終わりを %i 年へ縮めて国と州が一緒に終わらなくなるとき、重なりを聞く', (end) => {
    const root = project([
      nation('L', [1000, 1300, undefined, true]), nation('N', [1200, undefined, 'L']), land('Q', 10, false, [1200, undefined, 'N']),
      land('Z', 10, false, [1300]),
    ]);
    expect(setEnd(root, 'L', 1000, end)).toBe(PROCESS_STATUS.ConflictsPending);
  });

  it('国の再登場で、隣が動かした共有頂点と食い違う州を確定しない', () => {
    const deleted = committed(moveCorner(project([
      nation('L', [1000, 1300, undefined, true]), nation('N', [1000, undefined, 'L'], [1800]), nation('M', [1000]),
      land('Q', 10, false, [1000, undefined, 'N'], [1600, undefined, 'M']), land('X', 20, false, [1000]),
    ]), 'X', 1500, 3, 3));
    expect(remove(deleted, 'Q', 1600)).toBe(PROCESS_STATUS.Rejected);
    // 断りの文のとおり、食い違う年に隣の共有頂点を戻せば確定する。
    expect(issues(committed(remove(committed(moveCorner(deleted, 'X', 1800, 3, -3)), 'Q', 1600)))).toEqual([]);
    const extended = committed(moveCorner(project([
      nation('L', [1000, 1100, undefined, true], [1600]), land('Q', 10, false, [1000, 1100, 'L']), land('P', 0, false, [1000, undefined, 'L']),
      land('X', 20, false, [1000]),
    ]), 'X', 1450, 3, 3));
    for (const end of [1650, null]) {
      expect(setEnd(extended, 'Q', 1000, end)).toBe(PROCESS_STATUS.Rejected);
      expect(issues(committed(setEnd(committed(moveCorner(extended, 'X', 1600, 3, -3)), 'Q', 1000, end)))).toEqual([]);
    }
  });
});

describe('入れ子の連合・再登場・所属の移動を混ぜた乱数の操作（B730）', () => {
  const YEARS = [1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800];
  const NATIONS = ['L', 'M', 'N'];
  const FACES = ['P', 'Q', 'D', 'K', 'X'];

  function randomOf(seed: number): (n: number) => number {
    let s = seed;
    return (n) => {
      s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff;
      return Math.floor((s / 0x80000000) * n);
    };
  }
  function start(pick: (n: number) => number): DomainRoot {
    const end = 1200 + 100 * pick(3);
    const returns: readonly Entry[] = pick(2) === 0 ? [] : [[end + 200 + 100 * pick(2)]];
    const nReturns: readonly Entry[] = pick(2) === 0 ? [] : [[1500 + 100 * pick(3), undefined, 'L']];
    return project([
      nation('L', [1000, end, undefined, true], ...returns), nation('M', [1000]), nation('N', [1000, undefined, 'L'], ...nReturns),
      land('P', 0, false, [1000, undefined, 'N']),
      land('Q', 10, false, [1000, undefined, 'N'], ...(pick(2) === 0 ? [] : [[1600, undefined, 'M'] as const])),
      land('D', 20, true, [1000, undefined, 'N']), land('K', 30, false, [1000, undefined, 'L']), land('X', 40, false, [1000, undefined, 'M']),
    ]);
  }
  /** 1 手。確定しなければ undefined。 */
  function step(root: DomainRoot, pick: (n: number) => number): { readonly name: string; readonly run: () => DomainRoot | string } | undefined {
    const year = YEARS[pick(YEARS.length)]!;
    const present = featuresAt(root, Y(year)).map((f) => String(f.id));
    const kind = pick(5);
    if (kind === 0) {
      const id = FACES[pick(FACES.length)]!;
      const [index, by] = [pick(4), 1 + pick(3)];
      return { name: `${id} の角 ${String(index)} を ${String(year)} 年に ${String(by)} 度`, run: () => moveCorner(root, id, year, index, by) };
    }
    if (kind === 1) {
      const targets = [...NATIONS, ...FACES].filter((id) => present.includes(id));
      const id = targets[pick(targets.length)];
      if (id === undefined) return undefined;
      const to = NATIONS.filter((n) => n !== id && present.includes(n))[pick(3)];
      const decision: ParentDecision = to !== undefined ? parentExisting(fid(to)) : pick(2) === 0 ? parentNone : parentCreate({ name: '新' }, parentNone);
      return {
        name: `${id} を ${String(year)} 年に ${to ?? decision.kind} へ`,
        run: () => { try { return stateOf(startMove(root, Y(year), [fid(id)], decision)); } catch (e) {
          if (String(e).includes('提案が断られた')) return '断り';
          throw e;
        } },
      };
    }
    const id = [...NATIONS, ...FACES][pick(NATIONS.length + FACES.length)]!;
    const entries = root.histories.find((h) => h.featureId === fid(id))?.series.entries ?? [];
    const entry = entries[pick(entries.length)];
    if (entry === undefined) return undefined;
    const from = entry.start.year;
    if (kind === 2) return { name: `${id}@${String(from)} の開始を ${String(year)} へ`, run: () => changeStart(root, id, from, year) };
    if (kind === 3) return { name: `${id}@${String(from)} を消す`, run: () => remove(root, id, from) };
    const [end, marked] = [pick(3) === 0 ? null : year, NATIONS.includes(id) ? pick(2) === 0 : undefined];
    return { name: `${id}@${String(from)} の終わりを ${String(end)} ${String(marked)}`, run: () => setEnd(root, id, from, end, end === null ? undefined : marked) };
  }

  it.each(Array.from({ length: 40 }, (_, i) => i + 1))('種 %i', (seed) => {
    const pick = randomOf(seed * 7919);
    let root = start(pick);
    const log: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      const next = step(root, pick);
      const after = next?.run();
      if (next === undefined || after === undefined || typeof after === 'string') continue;
      log.push(next.name);
      expect(issues(after), log.join(' / ')).toEqual([]);
      root = after;
    }
    expect(log.length).toBeGreaterThan(0);
  });
});
