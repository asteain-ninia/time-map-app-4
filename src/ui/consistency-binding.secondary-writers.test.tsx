// アプリが隣との境のために足す記録は二次錨、ユーザーが編集した記録は歴史の錨（B1520。要件定義書 §4.7 の原則 3）。
//
// 見本は原則 3 の例: ハルナ君主国（H）とデーレ共和国（D）が国境（頂点 q・p）を共有し、ハルナ君主国だけに
// 1600 年の歴史の錨がある。確定は画面と同じ束ね（`createLiveEditBinding`）を通す。
//
// いまの版は、動かした頂点を、同じ位置に持つより新しい記録にも入れる（次の歴史の錨の手前で止めない）。
// だから、国境が元へ戻る 1600 年の二次錨はまだ作られない。ここで見るのは、いまの版で作られる記録の印だけ。

import { describe, expect, it } from 'vitest';

import { withName } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { withAttributes, type Feature, type LeafFeature } from '../domain/feature';
import { asRingId, asVertexId } from '../domain/ids';
import { projectsEqual } from '../domain/persistence/serialize';
import { getVertex } from '../domain/vertex';
import { createLiveAnchorEditBinding, createLiveEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { F, Y, hist, issues, leafOf, preSave, project, reopen, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';

const V = verts([
  ['h0', 0, 0], ['q', 10, 0], ['p', 10, 10], ['h3', 0, 10],
  ['d1', 20, 0], ['d2', 20, 10],
]);
const RINGS = { H: ['h0', 'q', 'p', 'h3'], D: ['q', 'd1', 'd2', 'p'] } as const;
const state = (id: 'H' | 'D', name: string) => {
  const leaf = leafOf(id, RINGS[id]);
  return {
    features: [withAttributes(leaf, withName(leaf.attributes, name))],
    vertices: V.filter((v) => (RINGS[id] as readonly string[]).includes(String(v.id))),
  };
};

/** ハルナ君主国は 1000 年と 1600 年、デーレ共和国は 1000 年だけに歴史の錨を持つ。 */
const world = (): DomainRoot => project([
  hist('H', [{ year: 1000, ...state('H', 'ハルナ君主国') }, { year: 1600, ...state('H', 'ハルナ帝国') }]),
  hist('D', [{ year: 1000, ...state('D', 'デーレ共和国') }]),
]);

let n = 0;
const accessOf = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
  nextRingId: () => asRingId(`nr${String((n += 1))}`),
});
const leafAt = (root: DomainRoot, id: string, year: number): LeafFeature =>
  featuresAt(root, Y(year)).find((f): f is LeafFeature => f.id === F(id) && f.kind === 'leaf')!;

interface Done { readonly state: DomainRoot; readonly undone: DomainRoot; readonly redone: DomainRoot }
/** 画面と同じ束ねで確定し、取り消した記録とやり直した記録も返す。 */
function commit(root: DomainRoot, id: string, year: number, feature: Feature, moved: ReadonlyArray<readonly [string, number, number]> = []): Done {
  const proposal = createEditProposal(F(id), Y(year), { feature, vertices: verts(moved) });
  const result = createLiveEditBinding(accessOf(root)).startProcess(proposal);
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result).slice(0, 300)}`);
  const undone = result.command.undo(result.state).state;
  return { state: result.state, undone, redone: result.command.execute(undone).state };
}
/** `year` に、地物 `id` の側から国境の角 p を動かす。 */
const moveBorder = (root: DomainRoot, id: string, year: number): Done => commit(root, id, year, leafAt(root, id, year), [['p', 11, 11]]);
/** `year` に、地物 `id` の名前を変える。 */
const rename = (root: DomainRoot, id: string, year: number, name: string): Done => {
  const leaf = leafAt(root, id, year);
  return commit(root, id, year, withAttributes(leaf, withName(leaf.attributes, name)));
};

/** 地物 `id` の記録を「始まる年＋歴（歴史の錨）か二（二次錨）」で並べる。 */
const marksOf = (root: DomainRoot, id: string): string =>
  root.histories.find((h) => h.featureId === F(id))!.series.entries
    .map((e) => `${String(e.start.year)}${e.secondary ? '二' : '歴'}`).join(' ');
const nameAt = (root: DomainRoot, id: string, year: number): string => leafAt(root, id, year).attributes.name;
const lonOfP = (root: DomainRoot, year: number): number | undefined => getVertex(verticesAt(root, Y(year)), asVertexId('p'))?.coordinate.lon;

describe('国境を動かすと、編集した国の記録は歴史の錨、隣の国に足す記録は二次錨', () => {
  it('ハルナ君主国の側から動かす: デーレ共和国の 1200 年の記録は二次錨', () => {
    const done = moveBorder(world(), 'H', 1200).state;
    expect(marksOf(done, 'H')).toBe('1000歴 1200歴 1600歴');
    expect(marksOf(done, 'D')).toBe('1000歴 1200二');
    // 形は、印を付ける前と同じ（動かした角は、両方の国の 1200 年の記録に入る）。
    expect([1100, 1300].map((year) => lonOfP(done, year))).toEqual([10, 11]);
    expect(issues(done)).toEqual([]);
    expect(preSave(done)).toEqual([]);
  });

  it('デーレ共和国の側から動かす: ハルナ君主国の 1200 年の記録が二次錨', () => {
    const done = moveBorder(world(), 'D', 1200).state;
    expect(marksOf(done, 'D')).toBe('1000歴 1200歴');
    expect(marksOf(done, 'H')).toBe('1000歴 1200二 1600歴');
  });

  it('保存して開き直しても、印は残る', () => {
    const done = moveBorder(world(), 'H', 1200).state;
    const opened = reopen(done);
    expect(['H', 'D'].map((id) => marksOf(opened, id))).toEqual(['1000歴 1200歴 1600歴', '1000歴 1200二']);
    expect(projectsEqual(opened, done)).toBe(true);
  });

  it('取り消しで二次錨ごと消え、やり直しで印も戻る', () => {
    const root = world();
    const { state, undone, redone } = moveBorder(root, 'H', 1200);
    expect(projectsEqual(undone, root)).toBe(true);
    expect(marksOf(undone, 'D')).toBe('1000歴');
    expect(projectsEqual(redone, state)).toBe(true);
    expect(marksOf(redone, 'D')).toBe('1000歴 1200二');
  });
});

describe('二次錨は、ユーザーがその年にその地物を編集すると、歴史の錨に変わる（FR-57）', () => {
  const moved = (): DomainRoot => moveBorder(world(), 'H', 1200).state;

  it('二次錨の年に名前を変えると、歴史の錨になる。取り消すと二次錨に戻る', () => {
    const before = moved();
    const { state, undone, redone } = rename(before, 'D', 1200, 'デーレ連邦');
    expect(marksOf(state, 'D')).toBe('1000歴 1200歴');
    expect(nameAt(state, 'D', 1300)).toBe('デーレ連邦');
    expect(marksOf(undone, 'D')).toBe('1000歴 1200二');
    expect(projectsEqual(undone, before)).toBe(true);
    expect(projectsEqual(redone, state)).toBe(true);
    // 編集していない隣の印は変わらない。
    expect(marksOf(state, 'H')).toBe('1000歴 1200歴 1600歴');
  });

  it('二次錨の年に、二次錨の側から国境を動かすと、歴史の錨になる', () => {
    const { state } = commit(moved(), 'D', 1200, leafAt(moved(), 'D', 1200), [['p', 12, 12]]);
    expect(marksOf(state, 'D')).toBe('1000歴 1200歴');
    expect(marksOf(state, 'H')).toBe('1000歴 1200歴 1600歴');
  });

  it('中身を変えずにその年の記録を歴史の錨にする確定（この年に歴史の錨を作成と同じ案）は、変更なしとして捨てられない', () => {
    const before = moved();
    // 画面の［この年に歴史の錨を作成］は、表示している年の状態をそのまま確定する。
    const { state, undone } = commit(before, 'D', 1200, leafAt(before, 'D', 1200));
    expect(marksOf(state, 'D')).toBe('1000歴 1200歴');
    expect(projectsEqual(state, before)).toBe(false);
    // 印のほかは何も変わらない。
    const unmarked = (root: DomainRoot): string[] =>
      root.histories.map((h) => JSON.stringify(h.series.entries.map((e) => [e.start, e.end, e.anchor.snapshot.features])));
    expect(unmarked(state)).toEqual(unmarked(before));
    expect(marksOf(undone, 'D')).toBe('1000歴 1200二');
  });

  it('二次錨の年より古い年の編集は、二次錨の中身にも入り、印は二次錨のまま', () => {
    const { state } = rename(moved(), 'D', 1100, 'デーレ連邦');
    expect(marksOf(state, 'D')).toBe('1000歴 1100歴 1200二');
    expect([1050, 1150, 1300].map((year) => nameAt(state, 'D', year))).toEqual(['デーレ共和国', 'デーレ連邦', 'デーレ連邦']);
  });

  it('錨編集で選んだ二次錨は、歴史の錨になる', () => {
    // デーレ共和国に、名前の違う 1500 年の歴史の錨を足した見本。1200 年の二次錨へ、1 つ新しい錨の名前を写す。
    const root = project([
      hist('H', [{ year: 1000, ...state('H', 'ハルナ君主国') }, { year: 1600, ...state('H', 'ハルナ帝国') }]),
      hist('D', [{ year: 1000, ...state('D', 'デーレ共和国') }, { year: 1500, ...state('D', 'デーレ連邦') }]),
    ]);
    const before = moveBorder(root, 'H', 1200).state;
    expect(marksOf(before, 'D')).toBe('1000歴 1200二 1500歴');
    const anchorId = before.histories.find((h) => h.featureId === F('D'))!.series.entries[1]!.anchor.id;
    const result = createLiveAnchorEditBinding(accessOf(before)).startProcess(
      createEditProposal(F('D'), Y(1200), { anchorId, choices: { name: 'newer' }, mintTime: 1 }),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result).slice(0, 300)}`);
    expect(marksOf(result.state, 'D')).toBe('1000歴 1200歴 1500歴');
    expect([1100, 1300].map((year) => nameAt(result.state, 'D', year))).toEqual(['デーレ共和国', 'デーレ連邦']);
    expect(marksOf(result.command.undo(result.state).state, 'D')).toBe('1000歴 1200二 1500歴');
  });

  it('歴史の錨の年に隣が国境を動かしても、歴史の錨のまま', () => {
    // ハルナ君主国の 1600 年の歴史の錨の年に、デーレ共和国の側から動かす。
    const done = moveBorder(world(), 'D', 1600).state;
    expect(marksOf(done, 'H')).toBe('1000歴 1600歴');
    expect(marksOf(done, 'D')).toBe('1000歴 1600歴');
  });
});
