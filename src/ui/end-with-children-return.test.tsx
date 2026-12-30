// 上位領域と一緒に終わったままだった州（B730）が、終了の取りやめなどで再び存在するとき。州と隣の形はどちらも変えず、食い違う
// 頂点だけを分け、重なりは競合の解決で聞く。画面と同じ確定の束ねで見る。

import { describe, expect, it } from 'vitest';

import { endsWithChildren, setEndWithChildren } from '../domain/anchor-series';
import { createEditProposal, PROCESS_STATUS, type Conflict, type Resolution } from '../domain/consistency/index';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { asRingId, asVertexId } from '../domain/ids';
import { applyToEnd } from '../test-support/apply-to-end';

import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { createDeleteFeatureCommandForRoot } from './delete-feature-command';
import { shapesAt } from './fixtures-edit-rig';
import { calendar, existing, F, Y, aggOf, hist, issues, leafOf, project, reopen, starts, verts } from './fixtures-vanish-shape';
import { featuresAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, type AnchorIntervalEditIntent } from './property/contracts';
import { UI_COMMAND_LABEL } from './shell/command-result';

type Pt = readonly [string, number, number];
const RINGS: Readonly<Record<string, readonly Pt[]>> = {
  P: [['a', 0, 0], ['b', 10, 0], ['m', 10, 5], ['c', 10, 10], ['d', 0, 10]],
  Q: [['d', 0, 10], ['c', 10, 10], ['g', 10, 20], ['h', 0, 20]],
  X: [['b', 10, 0], ['e', 20, 0], ['f', 20, 10], ['c', 10, 10], ['m', 10, 5]],
  Z: [['c', 10, 10], ['f', 20, 10], ['i', 20, 20], ['g', 10, 20]],
};

/** 国 N（1200〜1500 年、`back` 年から再び）の下に州 P・Q、東の隣に X・Z。N は下位領域ごと終わる。 */
function world(back?: number): DomainRoot {
  const n = hist('N', [
    { year: 1200, end: 1500, features: [aggOf('N')], vertices: [] },
    ...(back === undefined ? [] : [{ year: back, features: [aggOf('N')], vertices: [] }]),
  ]);
  const face = (id: string, year: number, parent?: string) =>
    hist(id, [{ year, features: [leafOf(id, RINGS[id]!.map(([v]) => v), parent === undefined ? {} : { parent })], vertices: verts(RINGS[id]!) }]);
  return project([
    { ...n, series: setEndWithChildren(n.series, Y(1500), true, calendar) },
    face('P', 1200, 'N'), face('Q', 1200, 'N'), face('X', 1000), face('Z', 1000),
  ]);
}

let serial = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`w-${String((serial += 1))}`),
  nextRingId: () => asRingId(`w-${String((serial += 1))}`),
});
function move(root: DomainRoot, id: string, year: number, to: readonly Pt[]): DomainRoot | null {
  const feature = featuresAt(root, Y(year)).find((f) => f.id === F(id))!;
  const result = createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.Edit)
    .startProcess(createEditProposal(F(id), Y(year), buildSnapshot({ feature, vertices: verts(to) })));
  return result.status === PROCESS_STATUS.Committed ? result.state : null;
}
const keeping = ({ id, a, b }: Conflict, keepsA: boolean): Resolution => ({
  conflictId: id, priorityFeatureId: (keepsA ? a : b).featureId, adjustFeatureId: (keepsA ? b : a).featureId,
});
const entriesOf = (root: DomainRoot, id: string) => root.histories.find((h) => h.featureId === F(id))!.series.entries;
const anchorOf = (root: DomainRoot, id: string, year: number) => entriesOf(root, id).find((e) => e.start.year === year)!.anchor.id;
const setEnd = (root: DomainRoot, year: number | null, withChildren?: boolean): AnchorIntervalEditIntent => ({
  featureId: F('N'), anchorId: anchorOf(root, 'N', 1200), op: ANCHOR_INTERVAL_OP.SetEnd, newEnd: year === null ? null : Y(year),
  ...(withChildren === undefined ? {} : { endsWithChildren: withChildren }),
});
function run(root: DomainRoot, intent: AnchorIntervalEditIntent) {
  const started = createLiveIntervalBinding(access(root)).start(intent);
  if (!started.ok) throw new Error(JSON.stringify(started.reason));
  return started.result;
}
function commit(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const result = run(root, intent);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
  return result.state;
}
const cornersOf = (root: DomainRoot, id: string, year: number) => shapesAt(root, Y(year)).get(id)![0]!;
const idAt = (root: DomainRoot, id: string, year: number, lon: number, lat: number): string | undefined =>
  cornersOf(root, id, year).find((v) => v.lon === lon && v.lat === lat)?.id;
/** 番号によらない形。 */
const outline = (root: DomainRoot, id: string, year: number): string =>
  cornersOf(root, id, year).map((v) => `${String(v.lon)},${String(v.lat)}`).join(' ');

describe('終了の選択だけを変える', () => {
  it('同じ終了年のまま付け外しでき、外して付け直すと元の記録に戻る', () => {
    const root = world(1700);
    const off = commit(root, setEnd(root, 1500, false));
    expect(existing(off, 1600)).toEqual(['P', 'Q', 'X', 'Z']);
    expect(endsWithChildren(entriesOf(off, 'N')[0]!.end)).toBe(false);
    expect(commit(off, setEnd(off, 1500, true)).histories).toEqual(root.histories);
    const same = createLiveIntervalBinding(access(root)).start(setEnd(root, 1500, true));
    expect(same).toMatchObject({ ok: false, reason: { code: 'noChange' } });
  });
  it('終了年を外すと、一緒に終わらせなかったときと同じ記録になる', () => {
    const root = world();
    const plain = commit(root, setEnd(root, 1500, false));
    expect(commit(root, setEnd(root, null)).histories).toEqual(commit(plain, setEnd(plain, null)).histories);
  });
});

describe('隣が共有頂点を動かした後に州が戻る', () => {
  it('食い違う年だけ、州の側の頂点を分ける。同じ位置の頂点と年は共有のまま', () => {
    const away = move(world(), 'X', 1600, [['c', 13, 10]])!;
    const root = move(away, 'X', 1800, [['c', 10, 10]])!;
    for (const intent of [setEnd(root, 1500, false), setEnd(root, null)]) {
      const after = commit(root, intent);
      expect(issues(after)).toEqual([]);
      expect([1550, 1650, 1850].map((y) => idAt(after, 'P', y, 10, 10) === 'c')).toEqual([true, false, true]);
      // 州どうしは同じ頂点を共有したまま。
      expect(idAt(after, 'Q', 1650, 10, 10)).toBe(idAt(after, 'P', 1650, 10, 10));
      expect(idAt(after, 'P', 1650, 10, 5)).toBe('m');
      expect(starts(after, 'P')).toEqual(['1200', '1600', '1800']);
      for (const id of ['X', 'Z']) expect(entriesOf(after, id)).toEqual(entriesOf(root, id));
      expect(reopen(after).histories).toEqual(after.histories);
    }
  });

  it('国をすべての年から削除して州が最上位で戻るときも、同じように分ける', () => {
    const root = move(world(), 'X', 1600, [['c', 13, 10]])!;
    const after = createDeleteFeatureCommandForRoot(root, F('N'))!.execute(root).state;
    expect(existing(after, 1600)).toEqual(['P', 'Q', 'X', 'Z']);
    expect(issues(after)).toEqual([]);
    expect(outline(after, 'P', 1600)).toBe(outline(root, 'P', 1400));
    expect(entriesOf(after, 'X')).toEqual(entriesOf(root, 'X'));
  });

  it('国が戻る年を古くしたときは、古くした年の分だけを分ける', () => {
    const root = move(world(1700), 'X', 1550, [['c', 13, 10]])!;
    const after = commit(root, {
      featureId: F('N'), anchorId: anchorOf(root, 'N', 1700), op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(1600),
    });
    expect(issues(after)).toEqual([]);
    expect(existing(after, 1599)).toEqual(['X', 'Z']);
    expect(outline(after, 'P', 1600)).toBe(outline(root, 'P', 1400));
    expect(outline(after, 'P', 1700)).toBe(outline(root, 'P', 1700));
    expect(idAt(after, 'P', 1700, 13, 10)).toBe(idAt(after, 'X', 1700, 13, 10));
  });

  it('隣が州の土地へ入っていれば、競合の解決で聞く', () => {
    const root = move(world(), 'X', 1600, [['c', 8, 8]])!;
    const binding = createLiveIntervalBinding(access(root));
    const started = binding.start(setEnd(root, 1500, false));
    if (!started.ok || started.result.status !== PROCESS_STATUS.ConflictsPending) throw new Error(JSON.stringify(started));
    const { conflicts } = started.result;
    expect(conflicts.length).toBeGreaterThan(0);
    expect(conflicts.every((c) => JSON.stringify(c.time).includes('1600'))).toBe(true);
    const done = applyToEnd(binding, started.proposal)(
      conflicts.map((c) => keeping(c, c.a.featureId === F('X'))),
    );
    if (done.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(done));
    expect(issues(done.state)).toEqual([]);
    expect(idAt(done.state, 'P', 1550, 10, 10)).toBe('c');
    expect(outline(done.state, 'P', 1650)).not.toBe(outline(done.state, 'P', 1550));
    expect(outline(done.state, 'X', 1650)).toContain('8,8');
  });
});

function random(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

it('隣をどう動かした後でも、州が戻った記録に食い違いが無く、どの面の形も変わらない', () => {
  const seen = { committed: 0, asked: 0, resolved: 0, separated: 0 };
  for (let seed = 1; seed <= 400; seed += 1) {
    const next = random(seed);
    const pick = <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]!;
    const back = next() < 0.5 ? 1900 : undefined;
    let root = world(back);
    for (let k = 0; k < 3; k += 1) {
      const id = pick(['X', 'Z']);
      const year = pick([1500, 1550, 1600, 1700, 1800]);
      const shared = pick(id === 'X' ? ['b', 'm', 'c'] : ['c', 'g']);
      const at = cornersOf(root, id, year).find((v) => v.id === shared);
      if (at === undefined) continue;
      const base = RINGS[id]!.find(([v]) => v === shared)!;
      const to: Pt = next() < 0.25 ? base : [shared, base[1] + pick([-3, 2, 3]), base[2] + pick([0, 0, 1])];
      root = move(root, id, year, [to]) ?? root;
    }
    const intent = pick<() => AnchorIntervalEditIntent>([
      () => setEnd(root, 1500, false),
      () => setEnd(root, null),
      () => setEnd(root, 1650),
      () => back === undefined ? setEnd(root, 1500, false) : {
        featureId: F('N'), anchorId: anchorOf(root, 'N', back), op: ANCHOR_INTERVAL_OP.ChangeStart, newStart: Y(1575),
      },
    ])();
    const binding = createLiveIntervalBinding(access(root));
    const started = binding.start(intent);
    if (!started.ok) throw new Error(`${String(seed)} ${JSON.stringify(started.reason)}`);
    let after: DomainRoot;
    if (started.result.status === PROCESS_STATUS.Committed) {
      seen.committed += 1;
      after = started.result.state;
      for (const year of [1400, 1500, 1550, 1575, 1600, 1650, 1700, 1800, 1900]) {
        const [was, now] = [shapesAt(root, Y(year)), shapesAt(after, Y(year))];
        for (const map of [was, now]) map.delete('N');
        for (const id of was.keys()) expect(outline(after, id, year), `${String(seed)} ${id}@${String(year)}`).toBe(outline(root, id, year));
        // 戻った州は、終わる前の形のまま。
        for (const id of now.keys()) if (!was.has(id)) expect(outline(after, id, year), `${String(seed)} ${id}@${String(year)}`).toBe(outline(root, id, 1400));
      }
      if (entriesOf(after, 'P').length > entriesOf(root, 'P').length) seen.separated += 1;
    } else if (started.result.status === PROCESS_STATUS.ConflictsPending) {
      seen.asked += 1;
      const apply = applyToEnd(binding, started.proposal);
      let result = started.result as ReturnType<typeof apply>;
      for (let round = 0; round < 6 && result.status === PROCESS_STATUS.ConflictsPending; round += 1) {
        result = apply(result.conflicts.map((c) => keeping(c, next() < 0.5)));
      }
      if (result.status !== PROCESS_STATUS.Committed) throw new Error(`${String(seed)} ${JSON.stringify(result).slice(0, 600)}`);
      seen.resolved += 1;
      after = result.state;
    } else {
      throw new Error(`${String(seed)} ${JSON.stringify(started.result)}`);
    }
    expect(issues(after), String(seed)).toEqual([]);
    // 続けて終了年を外しても同じ。
    if (entriesOf(after, 'N')[0]!.end !== null) {
      const again = run(after, setEnd(after, null));
      if (again.status === PROCESS_STATUS.Rejected) throw new Error(`${String(seed)} ${JSON.stringify(again)}`);
      if (again.status === PROCESS_STATUS.Committed) expect(issues(again.state), `${String(seed)} 続けて`).toEqual([]);
    }
  }
  expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(5);
});
