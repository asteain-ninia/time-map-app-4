// 自分で置いた頂点が隣の面情報の境の途中（頂点の無い所）に来たら、隣にも同じ頂点を入れて共有頂点にする（B198 の (オ)・B690）。
// 隣に入れるのは、編集した年から。
//
//   npx vitest run src/ui/consistency-binding.share-on-border.test.tsx

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { ANCHOR_EDIT_ITEM } from '../domain/editing/anchor-edit';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { withLeafShape } from '../domain/feature';
import { asAnchorId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/index';
import { tJunctionSlices } from '../domain/persistence/consistency-seams';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';

import { createLiveAddBinding, createLiveAnchorEditBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createEditRig, shapesAt, type At, type EditRig, type EditRigOptions } from './fixtures-edit-rig';
import { F, Y, aggOf, calendar, hist, issues, leafOf, project, reopen, starts, verts, type EntrySpec } from './fixtures-vanish-shape';
import { N, S, box, circle, face, oneYear, type LonLat } from './fixtures-world-circling';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { TOOL_ID } from './shell/tools';

type Pt = readonly [string, number, number];
const rec = (id: string, year: number, ring: readonly Pt[], opts: Parameters<typeof leafOf>[2] = {}, end?: number): EntrySpec =>
  ({ year, features: [leafOf(id, ring.map(([v]) => v), opts)], vertices: verts(ring), ...(end === undefined ? {} : { end }) });

/** 西の面 A と、x=12 に西の境がある東の面 B。 */
const A: readonly Pt[] = [['a1', 0, 0], ['a2', 10, 0], ['a3', 8, 10], ['a4', 0, 10]];
const B: readonly Pt[] = [['b1', 12, -5], ['b2', 20, -5], ['b3', 20, 15], ['b4', 12, 15]];
const NO_SNAP: EditRigOptions = { centerLon: 10, centerLat: 5, zoom: 20, snapDistancePx: 0 };

const ringOf = (root: DomainRoot, id: string, year: number, ring = 0) => shapesAt(root, Y(year)).get(id)![ring]!;
const idAt = (root: DomainRoot, id: string, year: number, [lon, lat]: LonLat, ring = 0): string | undefined =>
  ringOf(root, id, year, ring).find((v) => Math.hypot(v.lon - lon, v.lat - lat) < 1e-6)?.id;
const seriesOf = (root: DomainRoot, id: string) => root.histories.find((h) => h.featureId === F(id))!.series.entries;
const seams = (root: DomainRoot): readonly unknown[] => checkConsistency(root, calendar).notices ?? [];

const rigOf = (histories: readonly FeatureHistory[], options: EditRigOptions = NO_SNAP): EditRig => createEditRig(histories, options);
const drag = (rig: EditRig, year: number, owner: string, from: At, to: At, tool = TOOL_ID.EditVertex): void => {
  rig.use(Y(year), tool, owner);
  expect(rig.drag(from, to)).toBe('committed');
};
/** 開き直しても同じ記録で、食い違いと、つながっていない境が無い。 */
const sound = (root: DomainRoot): void => {
  expect(issues(root)).toEqual([]);
  expect(seams(root)).toEqual([]);
  const again = reopen(root);
  expect(again.histories).toEqual(root.histories);
  expect(seams(again)).toEqual([]);
};

describe('歴史の錨の多い面を、隣の境に付ける', () => {
  afterEach(() => vi.restoreAllMocks());

  it('隣が前から持つ頂点を入れる計算を、面の歴史の錨ごとに区切る。結果は区切らないときと同じ', async () => {
    const years = Array.from({ length: 30 }, (_, i) => 1000 + i);
    const wide = B.map(([id, lon, lat]): Pt => [id, lon, lat < 0 ? 4 : lat]);
    const root = project([hist('A', years.map((year) => rec('A', year, A))), hist('B', [rec('B', 0, wide)])]);
    const moved = A.map(([id, lon, lat]): Pt => [id, lon === 0 ? 0 : 12, lat]);
    const proposal = createEditProposal(F('A'), Y(1000), buildSnapshot({ feature: leafOf('A', A.map(([id]) => id)), vertices: verts(moved) }));
    const binding = () => {
      let n = 0;
      return createLiveShapeEditBinding({ getRoot: () => root, nextVertexId: () => asVertexId(`v${String((n += 1))}`), nextRingId: () => asRingId(`r${String((n += 1))}`) }, UI_COMMAND_LABEL.Edit);
    };
    const recordOf = (result: ProcessResult<DomainRoot> | undefined): DomainRoot => {
      if (result?.status !== PROCESS_STATUS.Committed) throw new Error('確定しない');
      return result.command.execute(root).state;
    };
    const whole = recordOf(binding().startProcess(proposal));
    expect(years.every((year) => idAt(whole, 'A', year, [12, 4]) === 'b1')).toBe(true);
    // 区切るたびに画面へ譲るように、時計を大きく進める。
    let time = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => (time += 1000));
    let pauses = 0;
    const stepped = await new Promise<ProcessResult<DomainRoot> | undefined>((resolve) => {
      binding().startProcessWithProgress(proposal, { isCurrent: () => true, onProgress: ({ stage }) => { if (stage === 'final-check') pauses += 1; }, onFinished: resolve });
    });
    expect(recordOf(stepped).histories).toEqual(whole.histories);
    expect(pauses).toBeGreaterThan(years.length);
  });
});

describe('頂点を動かして隣の境の途中に付ける', () => {
  const start = () => rigOf([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, B)])]);

  it('編集した年から隣にも同じ頂点が入り、古い年の隣は変わらず、取り消しは 1 回', () => {
    const rig = start();
    const before = rig.root;
    drag(rig, 1000, 'A', [10, 0], [14, 2]);
    const id = idAt(rig.root, 'A', 1000, [12, 2])!;
    expect(id).toBeDefined();
    expect(idAt(rig.root, 'B', 1000, [12, 2])).toBe(id);
    expect(starts(rig.root, 'B')).toEqual(['0', '1000']);
    expect(ringOf(rig.root, 'B', 999)).toEqual(ringOf(before, 'B', 999));
    sound(rig.root);
    expect(rig.commands).toHaveLength(1);
    expect(rig.commands[0]!.undo(rig.root).state).toBe(before);
  });

  it('その後に頂点を動かすと、両方の境が一緒に動く', () => {
    const rig = start();
    drag(rig, 1000, 'A', [10, 0], [14, 2]);
    drag(rig, 1000, 'A', [12, 2], [11, 3]);
    expect(idAt(rig.root, 'A', 1000, [11, 3])).toBeDefined();
    expect(idAt(rig.root, 'B', 1000, [11, 3])).toBe(idAt(rig.root, 'A', 1000, [11, 3]));
    sound(rig.root);
  });

  it('見ている年に隣の歴史の錨があれば、歴史の錨は増えない', () => {
    const rig = rigOf([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, B), rec('B', 1000, B)])]);
    const old = seriesOf(rig.root, 'B')[0]!.anchor.snapshot;
    drag(rig, 1000, 'A', [10, 0], [14, 2]);
    expect(starts(rig.root, 'B')).toEqual(['0', '1000']);
    expect(seriesOf(rig.root, 'B')[0]!.anchor.snapshot).toBe(old);
    sound(rig.root);
  });

  it('地図で同じ角を新しい年から順に動かして境に付けても、離れる年まで共有する', () => {
    const rig = start();
    drag(rig, 1500, 'A', [10, 0], [6, 0]);
    drag(rig, 1000, 'A', [10, 0], [14, 2]);
    expect(starts(rig.root, 'B')).toEqual(['0', '1000', '1500']);
    expect(idAt(rig.root, 'B', 1000, [12, 2])).toBe(idAt(rig.root, 'A', 1000, [12, 2]));
    expect(ringOf(rig.root, 'B', 1500)).toEqual(ringOf(rig.root, 'B', 0));
    sound(rig.root);
  });

  it('より新しい年の隣には、動かした頂点が残っている年だけ入れ、ほかの錨は変えない', () => {
    const moved: readonly Pt[] = [['a1', 0, 0], ['a2', 6, 0], ['a3', 8, 10], ['a4', 0, 10]];
    const wide: readonly Pt[] = [['b1', 12, -5], ['b2', 24, -5], ['b3', 20, 15], ['b4', 12, 15]];
    const rig = rigOf([
      hist('A', [rec('A', 0, A), rec('A', 1400, moved)]),
      hist('B', [rec('B', 0, B), rec('B', 1300, wide), rec('B', 1500, B)]),
    ]);
    const last = seriesOf(rig.root, 'B')[2]!.anchor.snapshot;
    drag(rig, 1000, 'A', [10, 0], [14, 2]);
    const id = idAt(rig.root, 'A', 1300, [12, 2])!;
    expect(idAt(rig.root, 'B', 1300, [12, 2])).toBe(id);
    expect(starts(rig.root, 'B')).toEqual(['0', '1000', '1300', '1400', '1500']);
    expect(seriesOf(rig.root, 'B')[3]!.anchor.snapshot).toEqual(hist('B', [rec('B', 1300, wide)]).series.entries[0]!.anchor.snapshot);
    expect(seriesOf(rig.root, 'B').at(-1)!.anchor.snapshot).toBe(last);
    expect(ringOf(rig.root, 'A', 1400).map((v) => v.lon)).toEqual([0, 6, 8, 0]);
    sound(rig.root);
  });

  it('より新しい年に始まる隣の境の途中に来るときも、その隣に入れる', () => {
    const rig = rigOf([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 1300, B)])]);
    drag(rig, 1000, 'A', [10, 0], [12, 2]);
    expect(idAt(rig.root, 'B', 1300, [12, 2])).toBe(idAt(rig.root, 'A', 1300, [12, 2]));
    expect(starts(rig.root, 'B')).toEqual(['1300']);
    sound(rig.root);
  });

  it.each([1, 2, 3, 4, 5, 6])('斜めの境で目盛りに丸めても、重なりも隙間も残らない（%i）', (n) => {
    const slanted: readonly Pt[] = [['b1', 12.1234567, -5], ['b2', 20, -5], ['b3', 20, 15], ['b4', 14.7654321, 15]];
    const rig = rigOf([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, slanted)])]);
    drag(rig, 1000, 'A', [10, 0], [16, n * 0.7]);
    const v = ringOf(rig.root, 'A', 1000)[1]!;
    expect(ringOf(rig.root, 'B', 1000)).toContainEqual(v);
    sound(rig.root);
  });

  it('位置を変えずに別の頂点へ付け替えた角は、置いた頂点に数えない', () => {
    const rig = rigOf([
      hist('A', [rec('A', 0, [['a1', 0, 0], ['a2', 12, 2], ['a4', 0, 10]])]), hist('B', [rec('B', 0, B)]),
    ]);
    const root = rig.root;
    const result = createLiveShapeEditBinding({
      getRoot: () => root, nextVertexId: () => asVertexId('x'), nextRingId: () => asRingId('x'),
    }, UI_COMMAND_LABEL.VertexMove).startProcess(createEditProposal(F('A'), Y(1000), buildSnapshot({
      feature: leafOf('A', ['a1', 'n2', 'a4']), vertices: verts([['n2', 12, 2]]),
    })));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status === PROCESS_STATUS.Committed) expect(starts(result.state, 'B')).toEqual(['0']);
  });

  it('隣に触れなければ、隣の記録は同じ物のまま', () => {
    const rig = start();
    const b = rig.root.histories[1];
    drag(rig, 1000, 'A', [10, 0], [11, 2]);
    expect(rig.root.histories[1]).toBe(b);
  });
});

describe('ほかの置き方', () => {
  it('辺から引き出した頂点も入る', () => {
    const rig = rigOf([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, B)])]);
    drag(rig, 1000, 'A', [9, 5], [14, 6]);
    const id = idAt(rig.root, 'A', 1000, [12, 6])!;
    expect(id).toBeDefined();
    expect(idAt(rig.root, 'B', 1000, [12, 6])).toBe(id);
    expect(starts(rig.root, 'B')).toEqual(['0', '1000']);
    sound(rig.root);
  });

  it('面を動かして境に沿わせると、沿った角が 2 つとも入る', () => {
    const rig = rigOf([hist('A', [rec('A', 0, box(0, 0, 8, 10).at.map(([x, y], i) => [`a${String(i)}`, x, y] as const))]), hist('B', [rec('B', 0, B)])]);
    drag(rig, 1000, 'A', [2, 2], [6, 2], TOOL_ID.EditMove);
    for (const p of [[12, 0], [12, 10]] as const) {
      expect(idAt(rig.root, 'A', 1000, p)).toBeDefined();
      expect(idAt(rig.root, 'B', 1000, p)).toBe(idAt(rig.root, 'A', 1000, p));
    }
    expect(starts(rig.root, 'B')).toEqual(['0', '1000']);
    sound(rig.root);
  });

  it('選んだ 2 つの頂点を一緒に動かしても、2 つとも入る', () => {
    const rig = rigOf([hist('A', [rec('A', 0, box(0, 0, 8, 10).at.map(([x, y], i) => [`a${String(i)}`, x, y] as const))]), hist('B', [rec('B', 0, B)])]);
    rig.use(Y(1000), TOOL_ID.EditVertex, 'A');
    rig.selectVertices('A', ['a1', 'a2']);
    expect(rig.drag([8, 0], [14, 0])).toBe('committed');
    for (const p of [[12, 0], [12, 10]] as const) expect(idAt(rig.root, 'B', 1000, p)).toBe(idAt(rig.root, 'A', 1000, p));
    sound(rig.root);
  });

  /** A に輪を 1 本足す確定。 */
  const addRing = (root: DomainRoot, ring: readonly Pt[], kind: 'hole' | 'enclave') => {
    const leaf = leafOf('A', A.map(([v]) => v));
    const ids = ring.map(([v]) => asVertexId(v));
    const added = kind === 'hole' ? createHoleRing(asRingId('n'), ids, asRingId('r-A')) : createTerritoryRing(asRingId('n'), ids);
    const result = createLiveShapeEditBinding({
      getRoot: () => root, nextVertexId: () => asVertexId('x'), nextRingId: () => asRingId('x'),
    }, UI_COMMAND_LABEL.RingAdd, true).startProcess(createEditProposal(F('A'), Y(1000), buildSnapshot({
      feature: withLeafShape(leaf, createShape([...leaf.shape.rings, added])), vertices: verts(ring),
    })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    return result.state;
  };

  it('飛び地の頂点を隣の境に置くと入る', () => {
    const after = addRing(project([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, B)])]), [['n1', 20, 3], ['n2', 25, 2], ['n3', 25, 6]], 'enclave');
    expect(idAt(after, 'B', 1000, [20, 3])).toBe('n1');
    expect(starts(after, 'B')).toEqual(['0', '1000']);
    sound(after);
  });

  it('穴の頂点を、隣と共有する外周に置くと、外周と隣の両方に入る', () => {
    const west: readonly Pt[] = [['a4', 0, 10], ['w', -8, 5], ['a1', 0, 0]];
    const after = addRing(project([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, west)])]), [['n1', 0, 4], ['n2', 3, 3], ['n3', 3, 6]], 'hole');
    expect(idAt(after, 'B', 1000, [0, 4])).toBe('n1');
    expect(idAt(after, 'A', 1000, [0, 4])).toBe('n1');
    sound(after);
  });

  it('外周と隣が同じ境を別の頂点で持つときも、両方に入る', () => {
    const west: readonly Pt[] = [['w1', 0, -5], ['w2', 0, 15], ['w3', -8, 5]];
    const after = addRing(project([hist('A', [rec('A', 0, A)]), hist('B', [rec('B', 0, west)])]), [['n1', 0, 4], ['n2', 3, 3], ['n3', 3, 6]], 'hole');
    expect(idAt(after, 'B', 1000, [0, 4])).toBe('n1');
    expect(idAt(after, 'A', 1000, [0, 4])).toBe('n1');
    expect(issues(after)).toEqual([]);
  });

  it('隣の無い外周に穴の頂点が乗っても、外周には足さない', () => {
    const after = addRing(project([hist('A', [rec('A', 0, A)])]), [['n1', 0, 4], ['n2', 3, 3], ['n3', 3, 6]], 'hole');
    expect(ringOf(after, 'A', 1000)).toHaveLength(4);
  });
});

describe('形ごと', () => {
  it('隣の穴の縁', () => {
    const outer = face('B', box(-20, -20, 40, 40), [box(-2, -5, 12, 15)]);
    const rig = rigOf([hist('A', [rec('A', 0, A)]), hist('B', [{ year: 0, features: [outer.feature], vertices: outer.vertices }])]);
    drag(rig, 1000, 'A', [10, 0], [14, 2]);
    expect(idAt(rig.root, 'B', 1000, [12, 2], 1)).toBe(idAt(rig.root, 'A', 1000, [12, 2]));
    sound(rig.root);
  });

  it('国の穴の縁の角を滑らせて、穴の中の別の国の境で止めても、つながる', () => {
    const west = box(147, 61, 161, 70);
    const east = { at: [[176, 61], [-168, 61], [-168, 70], [176, 70]] } as const;
    const rig = rigOf([oneYear(face('A', box(140, 55, -160, 75), [west, east])), oneYear(face('B', west)), oneYear(face('C', east))],
      { ...NO_SNAP, centerLon: 170, centerLat: 65, zoom: 10 });
    drag(rig, 1100, 'C', [176, 61], [150, 64]);
    const v = ringOf(rig.root, 'C', 1100).find((p) => p.lon === 161)!;
    expect(v).toBeDefined();
    expect(ringOf(rig.root, 'B', 1100).map((p) => p.id)).toContain(v.id);
    expect(starts(rig.root, 'B')).toEqual(['1000', '1100']);
    // A の穴の縁は同じ点で 2 つの穴が触れる。その点を引かないほうの穴の縁にも入る。
    expect(shapesAt(rig.root, Y(1100)).get('A')!.slice(1).every((ring) => ring.some((p) => p.id === v.id))).toBe(true);
    sound(rig.root);
  });

  it('自分の飛び地の頂点', () => {
    const a = face('A', box(-20, 0, -10, 10), [], [box(0, 0, 8, 10)]);
    const rig = rigOf([hist('A', [{ year: 0, features: [a.feature], vertices: a.vertices }]), hist('B', [rec('B', 0, B)])]);
    drag(rig, 1000, 'A', [8, 0], [14, 2]);
    expect(idAt(rig.root, 'B', 1000, [12, 2])).toBe(idAt(rig.root, 'A', 1000, [12, 2], 1));
    sound(rig.root);
  });

  it.each([['境が経度 180 度の線', 180], ['境が 180 度の手前', 178], ['境が 180 度の向こう', 182]])('日付変更線: %s', (_, x) => {
    const w = (lon: number): number => (lon >= 180 ? lon - 360 : lon);
    const at = (ring: readonly Pt[]): Pt[] => ring.map(([v, lon, lat]) => [v, w(lon - 12 + x), lat]);
    const rig = rigOf([hist('A', [rec('A', 0, at(A))]), hist('B', [rec('B', 0, at(B))])], { ...NO_SNAP, centerLon: x - 2 });
    drag(rig, 1000, 'A', [x - 2, 0], [x + 2, 2]);
    const v = ringOf(rig.root, 'A', 1000)[1]!;
    expect(v.lon).toBeCloseTo(w(x), 6);
    expect(ringOf(rig.root, 'B', 1000).map((p) => p.id)).toContain(v.id);
    sound(rig.root);
  });

  it.each([
    ['3 点', circle(40, N)],
    ['2 点', { at: [[-90, 40], [90, 40]] as const, side: N } as const],
    ['1 点', { at: [[-90, 40]] as const, side: N } as const],
  ])('世界を一周する隣（%s の輪）', (_, ring) => {
    const rig = rigOf([oneYear(face('A', { at: [[20, 20], [40, 20], [30, 35]] })), oneYear(face('B', ring))], { ...NO_SNAP, centerLon: 30, centerLat: 35 });
    drag(rig, 1100, 'A', [30, 35], [31, 44]);
    const id = idAt(rig.root, 'A', 1100, [31, 40])!;
    expect(id).toBeDefined();
    expect(idAt(rig.root, 'B', 1100, [31, 40])).toBe(id);
    expect(starts(rig.root, 'B')).toEqual(['1000', '1100']);
    expect(ringOf(rig.root, 'B', 1000)).toHaveLength(ring.at.length);
    sound(rig.root);
  });

  it('一周する隣の輪を割った点は、同じ境を持つ反対側の面にも入る', () => {
    const rig = rigOf([
      oneYear(face('A', { at: [[20, 20], [40, 20], [30, 35]] })),
      oneYear(face('B', { at: [[-90, 40], [90, 40]], side: N })),
      oneYear(face('C', { at: [[-140, 40], [-150, 30], [160, 30], [150, 40]] })),
    ], { ...NO_SNAP, centerLon: 30, centerLat: 35 });
    drag(rig, 1100, 'A', [30, 35], [31, 44]);
    expect(idAt(rig.root, 'B', 1100, [31, 40])).toBe(idAt(rig.root, 'A', 1100, [31, 40]));
    const before = new Set(ringOf(rig.root, 'B', 1000).map((v) => v.id));
    const between = ringOf(rig.root, 'B', 1100).filter((v) => Math.abs(v.lon) > 150 && !before.has(v.id)).map((v) => v.id);
    expect(between).toHaveLength(1);
    expect(ringOf(rig.root, 'C', 1100).map((v) => v.id)).toEqual(expect.arrayContaining(between));
    expect(issues(rig.root)).toEqual([]);
  });

  it('自分が世界を一周する面でも入る', () => {
    const rig = rigOf([oneYear(face('A', circle(40, S))), oneYear(face('B', box(-10, 50, 10, 60)))], { ...NO_SNAP, centerLon: 0, centerLat: 45, zoom: 12 });
    drag(rig, 1100, 'A', [0, 40], [2, 54]);
    const v = ringOf(rig.root, 'A', 1100).find((p) => p.lat === 50)!;
    expect(ringOf(rig.root, 'B', 1100).map((p) => p.id)).toContain(v.id);
    expect(starts(rig.root, 'B')).toEqual(['1000', '1100']);
    sound(rig.root);
  });

  it('北極に届く隣の東の境でも入り、極の線には入れない', () => {
    const rig = rigOf([oneYear(face('A', { at: [[30, 70], [40, 70], [40, 80]] })), oneYear(face('B', box(0, 60, 20, 90)))], { ...NO_SNAP, centerLon: 25, centerLat: 75 });
    drag(rig, 1100, 'A', [30, 70], [16, 72]);
    const id = idAt(rig.root, 'A', 1100, [20, 72])!;
    expect(id).toBeDefined();
    expect(idAt(rig.root, 'B', 1100, [20, 72])).toBe(id);
    sound(rig.root);
  });

  it('州の頂点を、国の直轄領と外の国が共有する境に付けると、両方に入る', () => {
    // 国 P は直轄領 D と州 S。D の中の空いた所（穴）に S があり、S の東の辺が外の国 N との境に届いていない。
    const P: Parameters<typeof leafOf>[2] = { parent: 'P' };
    const D: readonly Pt[] = [['p1', 0, 0], ['p2', 20, 0], ['p3', 20, 4], ['s2', 14, 4], ['s1', 4, 4], ['s4', 4, 16], ['s3', 14, 16], ['p5', 20, 16], ['p6', 20, 20], ['p7', 0, 20]];
    const S0: readonly Pt[] = [['s1', 4, 4], ['s2', 14, 4], ['s5', 14, 10], ['s3', 14, 16], ['s4', 4, 16]];
    const N0: readonly Pt[] = [['p2', 20, 0], ['n1', 30, 0], ['n2', 30, 20], ['p6', 20, 20], ['p5', 20, 16], ['p3', 20, 4]];
    const rig = rigOf([
      hist('P', [{ year: 0, features: [aggOf('P')], vertices: [] }]),
      hist('D', [rec('D', 0, D, { ...P, directDomain: true })]),
      hist('S', [rec('S', 0, S0, P)]),
      hist('N', [rec('N', 0, N0)]),
    ], { ...NO_SNAP, centerLat: 10 });
    drag(rig, 1000, 'S', [14, 10], [24, 10]);
    const id = idAt(rig.root, 'S', 1000, [20, 10])!;
    expect(id).toBeDefined();
    expect(idAt(rig.root, 'N', 1000, [20, 10])).toBe(id);
    expect(starts(rig.root, 'N')).toEqual(['0', '1000']);
    sound(rig.root);
  });

  it('国を動かすと、州の角が外の国の境に入る', () => {
    const P: Parameters<typeof leafOf>[2] = { parent: 'P' };
    const rig = rigOf([
      hist('P', [{ year: 0, features: [aggOf('P')], vertices: [] }]),
      hist('S', [rec('S', 0, box(0, 0, 8, 5).at.map(([x, y], i) => [`s${String(i)}`, x, y] as const), P)]),
      hist('T', [rec('T', 0, [['s3', 0, 5], ['s2', 8, 5], ['t2', 8, 10], ['t3', 0, 10]], P)]),
      hist('B', [rec('B', 0, B)]),
    ]);
    rig.use(Y(1000), TOOL_ID.EditMove, 'P');
    expect(rig.drag([2, 2], [6, 2])).toBe('committed');
    expect(ringOf(rig.root, 'B', 1000)).toHaveLength(7);
    expect(starts(rig.root, 'B')).toEqual(['0', '1000']);
    sound(rig.root);
  });
});

describe('錨編集で写した形の頂点（B690）', () => {
  const mid: readonly Pt[] = [['a1', 0, 0], ['a2', 12, 0], ['m', 12, 5], ['a3', 12, 10], ['a4', 0, 10]];
  const small: readonly Pt[] = [['a1', 0, 0], ['c2', 6, 0], ['c3', 6, 10], ['a4', 0, 10]];
  const copy = (root: DomainRoot, year: number): DomainRoot => {
    const result = createLiveAnchorEditBinding({
      getRoot: () => root, nextVertexId: () => asVertexId('x'), nextRingId: () => asRingId('x'),
    }).startProcess(createEditProposal(F('A'), Y(year), {
      anchorId: asAnchorId(`a-A-${String(year)}`), choices: { [ANCHOR_EDIT_ITEM.Shape]: 'older' }, mintTime: 1,
    }));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    return result.state;
  };

  it('隣の境の途中に来たら、写した年から隣にも入れる。隣のより古い歴史の錨と、自分のほかの歴史の錨は変えない', () => {
    const root = project([
      hist('A', [rec('A', 1000, mid), rec('A', 1300, small), rec('A', 1600, small)]),
      hist('B', [rec('B', 1200, B), rec('B', 1400, B), rec('B', 1700, B)]),
    ]);
    // 1200〜1300 年は、写す前から A の頂点が B の境の途中に乗っている（この編集では触らない年）。
    const after = copy(root, 1300);
    expect(starts(after, 'B')).toEqual(['1200', '1300', '1400', '1700']);
    for (const year of [1300, 1400]) {
      for (const [id, y] of [['a2', 0], ['m', 5], ['a3', 10]] as const) expect(idAt(after, 'B', year, [12, y])).toBe(id);
    }
    expect(seriesOf(after, 'B')[0]!.anchor.snapshot).toBe(seriesOf(root, 'B')[0]!.anchor.snapshot);
    expect(seriesOf(after, 'B')[3]).toBe(seriesOf(root, 'B')[2]);
    expect(seriesOf(after, 'A')[0]).toBe(seriesOf(root, 'A')[0]);
    expect(seriesOf(after, 'A')[2]).toBe(seriesOf(root, 'A')[2]);
    expect(issues(after)).toEqual([]);
  });

  it('隣が写した年に始まるなら、歴史の錨は増えない', () => {
    const after = copy(project([hist('A', [rec('A', 1000, mid), rec('A', 1300, small)]), hist('B', [rec('B', 1300, B)])]), 1300);
    expect(starts(after, 'B')).toEqual(['1300']);
    expect(idAt(after, 'B', 1300, [12, 5])).toBe('m');
    sound(after);
  });

  it('写した形の角が別の位置へ動くとき、隣の境はその年まで共有する', () => {
    const later: readonly Pt[] = [['a1', 0, 0], ['a2', 8, 0], ['m', 8, 5], ['a3', 8, 10], ['a4', 0, 10]];
    const root = project([
      hist('A', [rec('A', 1000, mid), rec('A', 1300, small), rec('A', 1600, later)]),
      hist('B', [rec('B', 1300, B)]),
    ]);
    const after = copy(root, 1300);
    expect(starts(after, 'B')).toEqual(['1300', '1600']);
    expect(idAt(after, 'B', 1300, [12, 5])).toBe('m');
    expect(ringOf(after, 'B', 1600)).toEqual(ringOf(root, 'B', 1600));
    sound(after);
  });
});

describe('輪の始まりの点と、同じ中身の歴史の錨', () => {
  const rotated = (ring: readonly Pt[], from: number): readonly Pt[] => [...ring.slice(from), ...ring.slice(0, from)];
  const ids = { nextVertexId: () => asVertexId('x'), nextRingId: () => asRingId('x') };
  const move = (root: DomainRoot, ring: readonly Pt[]): DomainRoot => {
    const result = createLiveShapeEditBinding({ getRoot: () => root, ...ids }, UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(F('A'), Y(1000), buildSnapshot({ feature: leafOf('A', ring.map(([v]) => v)), vertices: verts(ring) })));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    return result.state;
  };
  const places = (root: DomainRoot, id: string, year: number): string[] =>
    ringOf(root, id, year).map((v) => `${v.id}@${String(v.lon)},${String(v.lat)}`).sort();

  it.each([0, 1, 2, 3])('番号が消える角と動く角を一緒に置いても、消えた番号を隣のより新しい年に残さない（始まり %i）', (from) => {
    const b: readonly Pt[] = [['b0', 10, 0], ['b1', 20, 0], ['b2', 20, 10], ['b3', 10, 10]];
    const after = move(project([
      hist('A', [
        rec('A', 0, rotated([['a0', 0, 0], ['a1', 5, 0], ['a2', 7, 10], ['a3', 0, 10]], from)),
        rec('A', 1600, rotated([['a0', 0, 0], ['z1', 5, 0], ['a2', 5, 10], ['a3', 0, 10]], from)),
      ]),
      hist('B', [rec('B', 0, b)]),
    ]), rotated([['a0', 0, 0], ['a1', 10, 4], ['a2', 10, 6], ['a3', 0, 10]], from));
    expect(starts(after, 'B')).toEqual(['0', '1000', '1600']);
    expect(ringOf(after, 'B', 1000).map((v) => v.id)).toEqual(expect.arrayContaining(['a1', 'a2']));
    expect(ringOf(after, 'B', 1600).map((v) => v.id)).toEqual(['b0', 'b1', 'b2', 'b3']);
    sound(after);
  });

  describe('番号が消えて、後の年に戻る角', () => {
    const west = (from: number, ...corners: readonly Pt[]) => rotated([['a0', 0, 0], ...corners, ['a4', 0, 10]], from);
    const b: readonly Pt[] = [['b0', 12, -6], ['b1', 22, -6], ['b2', 22, 16], ['b3', 12, 16]];
    const placed = (from: number) => west(from, ['p', 12, 2], ['q', 12, 5], ['r', 12, 8]);
    const start = (from: number) => project([
      hist('A', [
        rec('A', 900, west(from, ['p', 6, 2], ['q', 6, 5], ['r', 6, 8])),
        rec('A', 1100, west(from, ['zp', 8, 2], ['q', 8, 5], ['r', 12, 8])),
        rec('A', 1200, west(from, ['zp', 8, 2], ['q', 12, 5], ['r', 8, 8])),
        rec('A', 1350, placed(from)),
        rec('A', 1500, west(from, ['p', 8, 2], ['q', 8, 5], ['r', 12, 8])),
      ]),
      hist('B', [rec('B', 800, b)]),
    ]);
    const corners = (root: DomainRoot, id: string, year: number) =>
      ringOf(root, id, year).filter((v) => v.lon === 12 && 'pqr'.includes(v.id)).map((v) => v.id).sort();

    it.each([0, 1, 2, 3, 4])('置いた面が引く年にだけ、隣にも入れる（始まり %i）', (from) => {
      const before = start(from);
      const after = move(before, placed(from));
      const years = [1000, 1100, 1200, 1350, 1500];
      expect(years.map((year) => corners(after, 'B', year))).toEqual([['p', 'q', 'r'], ['r'], ['q'], ['p', 'q', 'r'], ['r']]);
      expect(years.map((year) => corners(after, 'B', year))).toEqual(years.map((year) => corners(after, 'A', year)));
      for (const year of years.slice(1)) expect(ringOf(after, 'A', year)).toEqual(ringOf(before, 'A', year));
      sound(after);
    });

    it('隣の角を間の年に動かしても、置いた面の、番号が戻る年からの土地は変わらない', () => {
      const after = move(start(2), placed(2));
      const ring = ringOf(after, 'B', 1200).map((v): Pt => [v.id, v.id === 'p' ? 13 : v.lon, v.lat]);
      const result = createLiveShapeEditBinding({ getRoot: () => after, ...ids }, UI_COMMAND_LABEL.VertexMove).startProcess(
        createEditProposal(F('B'), Y(1200), buildSnapshot({ feature: leafOf('B', ring.map(([v]) => v)), vertices: verts(ring) })));
      const moved = result.status === PROCESS_STATUS.Committed ? result.state : after;
      for (const year of [1200, 1350, 1500]) expect(ringOf(moved, 'A', year)).toEqual(ringOf(after, 'A', year));
    });
  });

  it('頂点だけを動かした歴史の錨でも、保存して開き直したときと同じ頂点を隣に入れる', () => {
    const corner = (p: Pt): readonly Pt[] => [['a0', 0, 0], p, ['q', 8, 8], ['a4', 0, 10]];
    const later = rec('A', 1100, corner(['r', 8, 2]));
    const before = project([
      // 1200 年の錨は、1100 年の面情報の体をそのまま使い、頂点 r の位置だけが違う。
      hist('A', [rec('A', 900, corner(['p', 6, 2])), later, { ...rec('A', 1200, corner(['r', 12, 2])), features: later.features }, rec('A', 1300, corner(['p', 12, 2]))]),
      hist('B', [rec('B', 800, [['b0', 12, -6], ['b1', 22, -6], ['b2', 22, 16], ['b3', 12, 16]])]),
    ]);
    const [, second, third] = seriesOf(before, 'A');
    expect(third!.anchor.snapshot.features[0]).toBe(second!.anchor.snapshot.features[0]);
    for (const root of [before, reopen(before)]) {
      const after = move(root, corner(['p', 12, 2]));
      expect([1000, 1100, 1200, 1300].map((year) => idAt(after, 'B', year, [12, 2]))).toEqual(['p', undefined, 'r', 'p']);
      sound(after);
    }
  });

  // B は北緯 40 度の 1 点で北側を一周し、C は前から B の境に角が 2 つ乗っている。
  const cap = oneYear(face('B', { at: [[0, 40]], side: N }));
  const standing = (lon: number): FeatureHistory => oneYear(face('C', box(lon, 20, lon + 20, 40)));
  const west = (left: number, right: number, from: number): readonly Pt[] =>
    rotated([['a0', -10, 10], ['a1', 60, 10], ['a2', 60, right], ['a3', -10, left]], from);

  it.each([0, 1, 2, 3])('一周する輪に前から片側だけの角があっても、置いた角を 2 つとも入れ、離れる年ごとに外す（始まり %i）', (from) => {
    for (const lon of [100, 120]) {
      const after = move(project([cap, standing(lon), hist('A', [
        rec('A', 900, west(30, 30, from)), rec('A', 1200, west(20, 30, from)), rec('A', 1400, west(20, 20, from)),
      ])]), west(40, 40, from));
      expect(starts(after, 'B')).toEqual(['1000', '1200', '1400']);
      const cornersAt = (year: number) => ringOf(after, 'B', year).map((v) => v.id).filter((id) => id.startsWith('a')).sort();
      expect([1000, 1200, 1400].map(cornersAt)).toEqual([['a2', 'a3'], ['a2'], []]);
      expect(places(after, 'C', 1000)).toEqual(expect.arrayContaining(places(project([standing(lon)]), 'C', 1000)));
      expect(issues(after)).toEqual([]);
    }
  });

  it('一周する輪の頂点の数が年によって違っても、前から乗っている角を年ごとに見つける', () => {
    // 1 点の輪（1200 年）を割る点は、3 点の輪（1000 年）の頂点と同じ位置にある。
    const at = (year: number, { feature, vertices }: ReturnType<typeof face>): EntrySpec => ({ year, features: [feature], vertices });
    const histories = [
      hist('B', [at(1000, face('B', { at: [[-60, 40], [60, 40], [-180, 40]], side: N })), at(1200, face('B', { at: [[-60, 40]], side: N }))]),
      hist('C', [at(1000, face('C', { at: [[170, 20], [-170, 20], [-180, 39]] })), at(1200, face('C', { at: [[170, 20], [-170, 20], [-180, 40]] }))]),
    ];
    const found = (...years: readonly number[]) =>
      [...tJunctionSlices(histories, years.map(Y), calendar, { point: () => true, edge: () => true }, true).values()].map((slices) => [...slices]);
    expect(found(1200)).toEqual([[0]]);
    expect(found(1000, 1200)).toEqual([[1]]);

    // その角があっても、描いた面の角は両方の年に入る。
    let n = 0;
    const added = face('D', box(50, 25, 170, 40));
    const root = project(histories);
    const result = createLiveAddBinding({ getRoot: () => root, nextVertexId: () => asVertexId(`n${String((n += 1))}`), nextRingId: () => asRingId('n') })
      .startProcess(createEditProposal(F('D'), Y(1000), { ...added, sharedCandidateIds: new Map() }));
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(JSON.stringify(result));
    for (const year of [1000, 1200]) {
      for (const lon of [50, 170]) expect(idAt(result.state, 'B', year, [lon, 40])).toBe(idAt(result.state, 'D', year, [lon, 40]));
    }
  });

  it('長い辺を割る点と同じ位置に前から角があっても、割る点の場所は、置いた面の輪の始まりによらない', () => {
    // B の 1 点の輪を 3 つに割る点は経度 120・-120 度で、C の角 (120,40) と同じ位置にある。
    const ring = (y: number, from: number): readonly Pt[] =>
      rotated([['w0', -30, 20], ['w1', 68, 20], ['a3', 33, y], ['a2', 12, y], ['a1', -6, y], ['a0', -16, y]], from);
    const placed = [0, 1, 2, 3, 4, 5].map((from) =>
      places(move(project([cap, standing(100), hist('A', [rec('A', 900, ring(30, from))])]), ring(40, from)), 'B', 1000));
    expect(placed[0]).toEqual(expect.arrayContaining(['a0@-16,40', 'a1@-6,40', 'a2@12,40', 'a3@33,40']));
    for (const other of placed) expect(other).toEqual(placed[0]);
  });

  it('つないだ隣の角の番号が替わった後に元の番号の頂点が動いても、同じ中身の歴史の錨を増やさない', () => {
    const p = (year: number, ring: readonly Pt[], end?: number) => rec('P', year, ring, {}, end);
    const after = move(project([
      hist('A', [rec('A', 0, [['w0', 0, 0], ['w1', 0, 14], ['a', 5, 5]])]),
      hist('B', [rec('B', 0, [['b0', 10, -5], ['b1', 20, -5], ['b2', 20, 15], ['b3', 10, 15]])]),
      hist('P', [
        p(500, [['p', 10, 5], ['s0', 9, 1], ['s1', 10, 2]]),
        p(1200, [['r', 4, -9], ['s0', 9, -8], ['s1', 5, -7]]),
        p(1400, [['p', 4, -9], ['s0', 9, -8], ['s1', 5, -7]]),
      ]),
      hist('Q', [rec('Q', 1200, [['q', 10, 5], ['q0', 9, 1], ['q1', 10, 2]])]),
    ]), [['w0', 0, 0], ['w1', 0, 14], ['a', 10, 5]]);
    expect(starts(after, 'A')).toEqual(['0', '1000', '1200']);
    expect(starts(after, 'B')).toEqual(['0', '1000', '1200']);
    expect(['A', 'B'].map((id) => [1000, 1200, 1400].map((year) => idAt(after, id, year, [10, 5])))).toEqual([['p', 'q', 'q'], ['p', 'q', 'q']]);
    expect(issues(after)).toEqual([]);
  });
});
