// 問 2 の段 Q2-7 と土地を返す段 Q2-12b の組み合わせ: 連合＞国＞州の 3 段で、州の開始年を後ろへ動かして国がその年に
// 存在しなくなったら、連合のその年を 1 枚の面に戻す（ほかの国が残る年は、連合の直轄領へ土地を返す）。
// 「上位領域の下に居る年」を、集約地物の下位領域では記録でなく存在する年で数える（開発ガイド §5.114）。
// 1 枚の面に戻した年は、その面を指す国の記録（その年に存在しない）を切る。1 枚の面は下位領域に指されない。
//
// 画面と同じ道（存続期間の編集の束ね `createLiveIntervalBinding`）で確定し、押す前の空打ちが確定と同じ記録を返すこと、
// 確定の後・保存の前の確認・開き直しのどれも何も言わないことを見る。
//
//   npx vitest run src/ui/consistency-binding.q2-7-nested-return-land.test.tsx

import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../domain/consistency/index';
import { aggregate, fid, history, leafTile, type EntrySpec } from '../domain/deletion/fixtures';
import { FEATURE_KIND, createLeafFeature, isDirectDomainLeaf, type Feature } from '../domain/feature';
import { resolveLeafShape } from '../domain/hierarchy/resolve-shape';
import { asRingId, asVertexId, type AnchorId } from '../domain/ids';
import { PARSE_OUTCOME, parseManifest } from '../domain/persistence/boundary';
import { checkConsistency, checkHierarchyOverTime } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, projectsEqual, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import type { Vertex } from '../domain/vertex';
import { createLiveIntervalBinding, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { buildEmptyProject } from './file-ops/save-context';
import { featuresAt, verticesAt } from './live-lookup';
import {
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  buildEndHereIntent,
  buildSetEndIntent,
  type AnchorIntervalEditIntent,
} from './property/index';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

interface Tile {
  readonly feature: Feature;
  readonly vertices: Vertex[];
}
type Spec = Omit<EntrySpec, 'year' | 'end'>;

const of = (tile: Tile): Spec => ({ features: [tile.feature], vertices: tile.vertices });
const agg = (id: string, kids: readonly string[], parent?: string): Spec => ({ features: [aggregate(id, kids, parent)], vertices: [] });
/** 横 `x`〜`x + w`・縦 0〜8 の面。同じ位置の角は `shareWith` の頂点を使う。 */
const tile = (id: string, x: number, w: number, parent?: string, shareWith: readonly Tile[] = []): Tile =>
  leafTile(id, x, 0, w, 8, parent, shareWith);
/** `parent` の直轄領の印を付けた面。 */
function directDomain(id: string, x: number, w: number, parent: string, shareWith: readonly Tile[]): Tile {
  const made = tile(id, x, w, undefined, shareWith);
  if (made.feature.kind !== FEATURE_KIND.Leaf) throw new Error('末端地物でない');
  const { attributes, color, shape } = made.feature;
  return { feature: createLeafFeature(made.feature.id, attributes, color, shape, { parentId: fid(parent), directDomain: true }), vertices: made.vertices };
}
const world = (...histories: readonly FeatureHistory[]): DomainRoot => ({ ...buildEmptyProject(), histories });

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`n-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`n-r-${String((n += 1))}`),
  };
}

/** 存続期間の編集を画面と同じ道で確定する。押す前の空打ちは確定と同じ記録を返す。 */
function commit(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const started = createLiveIntervalBinding(access(root)).start(intent);
  if (!started.ok) throw new Error(`組み立てが断った: ${JSON.stringify(started.reason)}`);
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${started.result.status}`);
  const preview = previewAnchorIntervalForRoot(root, intent);
  expect(preview.ok && projectsEqual(preview.finalState, started.result.state)).toBe(true);
  return started.result.state;
}

function anchorIdOf(root: DomainRoot, id: string, year: number): AnchorId {
  const entry = root.histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い`);
  return entry.anchor.id;
}
const startAt = (root: DomainRoot, id: string, year: number, to: number): DomainRoot =>
  commit(root, buildChangeStartIntent(fid(id), anchorIdOf(root, id, year), Y(to)));
const endAt = (root: DomainRoot, id: string, anchorYear: number, end: number | null): DomainRoot =>
  commit(root, buildSetEndIntent(fid(id), anchorIdOf(root, id, anchorYear), end === null ? null : Y(end)));
const endHere = (root: DomainRoot, id: string, anchorYear: number, at: number): DomainRoot =>
  commit(root, buildEndHereIntent(fid(id), anchorIdOf(root, id, anchorYear), Y(at)));

function reopened(root: DomainRoot): DomainRoot {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

/** 読み込みの検査・年をまたぐ検査・保存の前の確認・開き直した後の検査が言うこと（全部空のはず）。 */
function complaints(root: DomainRoot): unknown[] {
  const again = reopened(root);
  return [
    ...checkConsistency(root, calendar).inconsistencies.map((i) => ['load', i.detail ?? i.kind, i.featureIds.map(String), i.atTime?.year]),
    ...checkHierarchyOverTime(root.histories, calendar).map((i) => ['over-time', i.detail ?? i.kind, i.featureIds.map(String)]),
    ...checkBeforeSave(root, calendar).map((p) => ['pre-save', p.kind, String(p.featureId), p.atTime?.year]),
    ...checkConsistency(again, calendar).inconsistencies.map((i) => ['reopen', i.detail ?? i.kind, i.featureIds.map(String)]),
  ];
}

/** `year` 年の画面（存在する地物の断面）: 地物ごとの「種類^効いている上位領域」。直轄領は種類の後ろに `*`。 */
function screenAt(root: DomainRoot, year: number): Record<string, string> {
  const features = featuresAt(root, Y(year));
  const ids = new Set(features.map((f) => f.id));
  return Object.fromEntries(
    features.map((f) => [
      String(f.id),
      `${String(f.kind)}${isDirectDomainLeaf(f) ? '*' : ''}^${f.parentId !== undefined && ids.has(f.parentId) ? String(f.parentId) : '-'}`,
    ]),
  );
}

/** `year` 年の画面の、末端地物 `id` の面積（度²）。 */
function areaAt(root: DomainRoot, id: string, year: number): number {
  const f = featuresAt(root, Y(year)).find((x) => x.id === fid(id));
  if (f?.kind !== FEATURE_KIND.Leaf) throw new Error(`${String(year)} 年の ${id} が 1 枚の面でない`);
  const land = resolveLeafShape(f.shape, verticesAt(root, Y(year)));
  if (land === undefined) throw new Error('形が解けない');
  return netLonLatArea(land);
}

/** 地物 `id` の記録: 歴史の錨ごとの「始まりの年→終わりの年 種類{下位領域}」。 */
function recordsOf(root: DomainRoot, id: string): string[] {
  return (root.histories.find((h) => h.featureId === fid(id))?.series.entries ?? []).map((e) => {
    const self = e.anchor.snapshot.features.find((f) => f.id === fid(id));
    const body = self === undefined ? '空' : self.kind === FEATURE_KIND.Aggregate ? `{${[...self.childIds].sort().join(',')}}` : String(self.kind);
    return `${String(e.start.year)}→${e.end === null ? '' : String(e.end.year)} ${body}`;
  });
}

/** 全部の年の画面（歴史の錨の境目の年ごとの {@link screenAt} と面の面積）。往復の前後を比べる。 */
function allScreens(root: DomainRoot): unknown[] {
  return [850, 950, 1050, 1150, 1250, 1350].map((year) => [
    year,
    screenAt(root, year),
    featuresAt(root, Y(year)).filter((f) => f.kind === FEATURE_KIND.Leaf).map((f) => [String(f.id), areaAt(root, String(f.id), year)]),
  ]);
}

describe('連合＞国＞州で、州の開始年を後ろへ動かして国が存在しなくなった年は、連合を 1 枚の面に戻す', () => {
  /** 連合 U は 900 年から 1 枚の面（横 0〜20）。1000 年から国 Q を束ね、Q のただ 1 つの州 b が U の全域を覆う。 */
  function union(bEntries?: (b: Tile, u: Tile) => readonly EntrySpec[]): DomainRoot {
    const u = tile('U', 0, 20);
    const b = tile('b', 0, 20, 'Q', [u]);
    return world(
      history('b', bEntries?.(b, u) ?? [{ year: 1000, ...of(b) }]),
      history('Q', [{ year: 1000, ...agg('Q', ['b'], 'U') }]),
      history('U', [{ year: 900, ...of(u) }, { year: 1000, ...agg('U', ['Q']) }]),
    );
  }

  it('州の開始年を 1000 → 1200 にすると、1000〜1200 年の連合は 1 枚の面で存在し、その年の国の記録は無くなる', () => {
    const start = union();
    const after = startAt(start, 'b', 1000, 1200);
    expect(screenAt(after, 1100)).toEqual({ U: 'leaf^-' });
    expect(areaAt(after, 'U', 1100)).toBe(160);
    expect(screenAt(after, 1250)).toEqual({ U: 'aggregate^-', Q: 'aggregate^U', b: 'leaf^Q' });
    expect(recordsOf(after, 'U').map((r) => r.replace(/^(\d+)→\d* /, '$1 '))).toEqual(['900 leaf', '1000 leaf', '1200 {Q}']);
    // 1 枚の面の連合を、存在しない国の記録が指したまま残らない（最初から 1200 年に描いたのと同じ記録）。
    expect(recordsOf(after, 'Q')).toEqual(['1200→ {b}']);
    expect(complaints(after)).toEqual([]);
  });

  it('存在しなくなる国が、途中の年だけ別の国の下に居る形でも、どの年の国の記録も連合の 1 枚の面を指して残らない', () => {
    // Q は 1000 年に連合 U の直下、1100〜1300 年は国 M の下、1300 年からまた U の直下。M の下位領域は Q だけ。
    const u = tile('U', 0, 20);
    const start = world(
      history('b', [{ year: 1000, ...of(tile('b', 0, 20, 'Q', [u])) }]),
      history('Q', [{ year: 1000, ...agg('Q', ['b'], 'U') }, { year: 1100, ...agg('Q', ['b'], 'M') }, { year: 1300, ...agg('Q', ['b'], 'U') }]),
      history('M', [{ year: 1100, end: 1300, ...agg('M', ['Q'], 'U') }]),
      history('U', [{ year: 900, ...of(u) }, { year: 1000, ...agg('U', ['Q']) }, { year: 1100, ...agg('U', ['M']) }, { year: 1300, ...agg('U', ['Q']) }]),
    );
    expect(complaints(start)).toEqual([]);
    const after = startAt(start, 'b', 1000, 1200);
    expect(screenAt(after, 1050)).toEqual({ U: 'leaf^-' });
    expect(screenAt(after, 1150)).toEqual({ U: 'leaf^-' });
    expect(recordsOf(after, 'Q')).toEqual(['1200→ {b}', '1300→ {b}']);
    expect(recordsOf(after, 'M')).toEqual(['1200→1300 {Q}']);
    expect(complaints(after)).toEqual([]);
  });

  it('州の最初の歴史の錨の削除でも、その年の連合は 1 枚の面で存在する', () => {
    const start = union((b, u) => [{ year: 1000, ...of(b) }, { year: 1200, ...of(tile('b', 0, 16, 'Q', [u])) }]);
    const after = commit(start, buildDeleteAnchorIntent(fid('b'), anchorIdOf(start, 'b', 1000)));
    expect(screenAt(after, 1100)).toEqual({ U: 'leaf^-' });
    expect(areaAt(after, 'U', 1100)).toBe(160);
    expect(screenAt(after, 1250)).toEqual({ U: 'aggregate^-', Q: 'aggregate^U', b: 'leaf^Q' });
    expect(complaints(after)).toEqual([]);
  });

  it('連合に直轄領があっても、国が存在しなくなった年の連合は、直轄領と州の土地を合わせた 1 枚の面に戻る', () => {
    const u = tile('U', 0, 20);
    const b = tile('b', 0, 8, 'Q', [u]);
    const f = directDomain('f', 8, 12, 'U', [u, b]);
    const start = world(
      history('b', [{ year: 1000, ...of(b) }]),
      history('Q', [{ year: 1000, ...agg('Q', ['b'], 'U') }]),
      history('f', [{ year: 1000, ...of(f) }]),
      history('U', [{ year: 900, ...of(u) }, { year: 1000, ...agg('U', ['f', 'Q']) }]),
    );
    const after = startAt(start, 'b', 1000, 1200);
    expect(screenAt(after, 1100)).toEqual({ U: 'leaf^-' });
    expect(areaAt(after, 'U', 1100)).toBe(160);
    expect(recordsOf(after, 'f')).toEqual(['1200→ leaf']);
    expect(recordsOf(after, 'Q')).toEqual(['1200→ {b}']);
    expect(screenAt(after, 1250)).toEqual({ U: 'aggregate^-', Q: 'aggregate^U', b: 'leaf^Q', f: 'leaf*^U' });
    expect(complaints(after)).toEqual([]);
  });

  it('ほかの国が残る年は、連合は集約地物のまま、直轄領が州の土地の分だけ広がる', () => {
    const u = tile('U', 0, 20);
    const b = tile('b', 0, 8, 'Q', [u]);
    const g = tile('g', 8, 4, 'R', [u, b]);
    const f = directDomain('f', 12, 8, 'U', [u, g]);
    const start = world(
      history('b', [{ year: 1000, ...of(b) }]),
      history('g', [{ year: 1000, ...of(g) }]),
      history('Q', [{ year: 1000, ...agg('Q', ['b'], 'U') }]),
      history('R', [{ year: 1000, ...agg('R', ['g'], 'U') }]),
      history('f', [{ year: 1000, ...of(f) }]),
      history('U', [{ year: 900, ...of(u) }, { year: 1000, ...agg('U', ['f', 'Q', 'R']) }]),
    );
    const after = startAt(start, 'b', 1000, 1200);
    expect(screenAt(after, 1100)).toEqual({ U: 'aggregate^-', R: 'aggregate^U', g: 'leaf^R', f: 'leaf*^U' });
    expect(areaAt(after, 'f', 1100)).toBe(128);
    expect(areaAt(after, 'f', 1250)).toBe(64);
    // 連合は集約地物のままなので、国の記録は切らない（その年に存在しないことは読む側が決める）。
    expect(recordsOf(after, 'Q')).toEqual(['1000→ {}', '1200→ {b}']);
    expect(complaints(after)).toEqual([]);
    // 戻すと国も戻り、延びてきた州の所を連合の直轄領から引く（重なりを聞かない）。
    const back = startAt(after, 'b', 1200, 1000);
    expect(allScreens(back)).toEqual(allScreens(start));
    expect(complaints(back)).toEqual([]);
  });

  it('4 段（連邦＞連合＞国＞州）でも、いちばん上の連邦が 1 枚の面に戻る', () => {
    const w = tile('W', 0, 20);
    const b = tile('b', 0, 20, 'Q', [w]);
    const start = world(
      history('b', [{ year: 1000, ...of(b) }]),
      history('Q', [{ year: 1000, ...agg('Q', ['b'], 'U') }]),
      history('U', [{ year: 1000, ...agg('U', ['Q'], 'W') }]),
      history('W', [{ year: 900, ...of(w) }, { year: 1000, ...agg('W', ['U']) }]),
    );
    const after = startAt(start, 'b', 1000, 1200);
    expect(screenAt(after, 1100)).toEqual({ W: 'leaf^-' });
    expect(areaAt(after, 'W', 1100)).toBe(160);
    // 連邦を指す連合の記録と、その連合を指す国の記録を、存在しない年の分だけ切る。
    expect(recordsOf(after, 'U')).toEqual(['1200→ {Q}']);
    expect(recordsOf(after, 'Q')).toEqual(['1200→ {b}']);
    expect(screenAt(after, 1250)).toEqual({ W: 'aggregate^-', U: 'aggregate^W', Q: 'aggregate^U', b: 'leaf^Q' });
    expect(complaints(after)).toEqual([]);
  });

  it('国が 1 枚の面に戻る年は、国は存在するので、連合はその国を束ねたまま', () => {
    // 連合 U は 800 年から 1 枚の面、900 年から国 Q（1 枚の面）を束ねる。Q は 1000 年から州 b を束ねる。
    const u = tile('U', 0, 20);
    const q = tile('Q', 0, 20, 'U', [u]);
    const b = tile('b', 0, 20, 'Q', [u]);
    const start = world(
      history('b', [{ year: 1000, ...of(b) }]),
      history('Q', [{ year: 900, ...of(q) }, { year: 1000, ...agg('Q', ['b'], 'U') }]),
      history('U', [{ year: 800, ...of(u) }, { year: 900, ...agg('U', ['Q']) }]),
    );
    const after = startAt(start, 'b', 1000, 1200);
    expect(screenAt(after, 1100)).toEqual({ U: 'aggregate^-', Q: 'leaf^U' });
    expect(areaAt(after, 'Q', 1100)).toBe(160);
    expect(recordsOf(after, 'U')).toEqual(['800→ leaf', '900→ {Q}']);
    expect(complaints(after)).toEqual([]);
  });

  it('州を終わらせる向き（後ろの側）では連合を 1 枚の面にせず、州の終了年を消すと国と連合が戻る', () => {
    const start = union();
    const ended = endHere(start, 'b', 1000, 1200);
    expect(screenAt(ended, 1250)).toEqual({});
    expect(recordsOf(ended, 'U')).toEqual(['900→ leaf', '1000→ {Q}']);
    const back = endAt(ended, 'b', 1000, null);
    expect(allScreens(back)).toEqual(allScreens(start));
    expect(complaints(back)).toEqual([]);
  });
});

describe('上位領域が終わった後の年に、ふつうの面として残る直轄領は、土地を返す段が触らない', () => {
  /** 国 Q（横 0〜20）は直轄領 d（横 8〜20）と州 e（横 0〜8）を 1000 年から束ねる。`withLeaf` なら 900 年から 1 枚の面。 */
  function country(withLeaf: boolean): DomainRoot {
    const q = tile('Q', 0, 20);
    const e = tile('e', 0, 8, 'Q', [q]);
    const d = directDomain('d', 8, 12, 'Q', [q, e]);
    return world(
      history('e', [{ year: 1000, ...of(e) }]),
      history('d', [{ year: 1000, ...of(d) }]),
      history('Q', [...(withLeaf ? [{ year: 900, ...of(q) }] : []), { year: 1000, ...agg('Q', ['d', 'e']) }]),
    );
  }

  it('国を 1100 年に終わらせてから州の開始年を後ろへ動かしても、直轄領だった面は 1100 年から残り、国はまた現れない（B656）', () => {
    const ended = endHere(country(true), 'Q', 1000, 1100);
    expect(screenAt(ended, 1150)).toEqual({ d: 'leaf^-', e: 'leaf^-' });
    const after = startAt(ended, 'e', 1000, 1200);
    // 1000〜1100 年の国は、州を描かなかったのと同じ 1 枚の面。
    expect(screenAt(after, 1050)).toEqual({ Q: 'leaf^-' });
    expect(areaAt(after, 'Q', 1050)).toBe(160);
    // 国が終わった後の年は、直轄領だった面がそのまま残り、終わらせた国は現れない。
    expect(screenAt(after, 1150)).toEqual({ d: 'leaf^-' });
    expect(areaAt(after, 'd', 1150)).toBe(96);
    expect(screenAt(after, 1250)).toEqual({ d: 'leaf^-', e: 'leaf^-' });
    expect(complaints(after)).toEqual([]);
  });

  it('前の年に 1 枚の面の記録が無い国でも、直轄領だった面は 1100 年から残る（B656）', () => {
    const ended = endHere(country(false), 'Q', 1000, 1100);
    const after = startAt(ended, 'e', 1000, 1200);
    expect(screenAt(after, 1150)).toEqual({ d: 'leaf^-' });
    expect(screenAt(after, 1250)).toEqual({ d: 'leaf^-', e: 'leaf^-' });
    expect(complaints(after)).toEqual([]);
  });

  /** どの年かの記録で `id` を上位領域に書いている地物。 */
  const pointingAt = (root: DomainRoot, id: string): string[] =>
    root.histories.flatMap((h) => h.series.entries.flatMap((e) =>
      e.anchor.snapshot.features.filter((f) => f.parentId === fid(id)).map((f) => String(f.id))));

  it.each([
    ['州の開始年を 1300 年へ', [[1000, 1300]]],
    ['州の開始年を国の終了年と同じ 1200 年へ', [[1000, 1200]]],
    ['州の開始年を 1100 年へ動かしてから、もう一度 1300 年へ', [[1000, 1100], [1100, 1300]]],
  ] as const)('終わらせた国がどの年にも存在しなくなったら、終わった後の年の直轄領だった面に指されていても、国の記録は無くなる: %s', (_name, moves) => {
    // 国 Q を 1200 年で終わらせ、直轄領 d の開始年を 1250 年にする。d は 1250 年から、ふつうの最上位の面として存在する。
    const ended = startAt(endHere(country(false), 'Q', 1000, 1200), 'd', 1000, 1250);
    expect(screenAt(ended, 1150)).toEqual({ Q: 'aggregate^-', e: 'leaf^Q' });
    expect(screenAt(ended, 1275)).toEqual({ d: 'leaf^-', e: 'leaf^-' });
    const after = moves.reduce((root, [from, to]) => startAt(root, 'e', from, to), ended);
    const last = moves.at(-1)![1];
    expect(recordsOf(after, 'Q')).toEqual([]);
    expect(pointingAt(after, 'Q')).toEqual([]);
    expect(screenAt(after, 1150)).toEqual({});
    expect(screenAt(after, 1275)).toEqual(last === 1200 ? { d: 'leaf^-', e: 'leaf^-' } : { d: 'leaf^-' });
    expect(screenAt(after, 1350)).toEqual({ d: 'leaf^-', e: 'leaf^-' });
    expect(areaAt(after, 'd', 1275)).toBe(96);
    expect(complaints(after)).toEqual([]);
  });

  it('国の記録が途切れている年に残る直轄領は、ほかの州の開始年を前へ動かして戻しても無くならない', () => {
    // 国 Q は 1000〜1100 年に州 g と直轄領 d を束ね、1200 年からまた州 e と d を束ねる。1100〜1200 年の d は、ふつうの面として残る。
    const g = tile('g', 0, 8, 'Q');
    const e = tile('e', 0, 8, 'Q', [g]);
    const d = directDomain('d', 8, 12, 'Q', [g]);
    const c = tile('c', 40, 8, 'Q');
    const start = world(
      history('c', [{ year: 1400, ...of(c) }]),
      history('e', [{ year: 1200, ...of(e) }]),
      history('g', [{ year: 1000, end: 1100, ...of(g) }]),
      history('Q', [{ year: 1000, end: 1100, ...agg('Q', ['g', 'd']) }, { year: 1200, ...agg('Q', ['e', 'd']) }, { year: 1400, ...agg('Q', ['e', 'd', 'c']) }]),
      history('d', [{ year: 1000, ...of(d) }]),
    );
    expect(screenAt(start, 1150)).toEqual({ d: 'leaf^-' });
    expect(complaints(start)).toEqual([]);
    const moved = startAt(start, 'c', 1400, 1000);
    const back = startAt(moved, 'c', 1000, 1400);
    expect(screenAt(back, 1150)).toEqual({ d: 'leaf^-' });
    expect(allScreens(back)).toEqual(allScreens(start));
    expect(complaints(back)).toEqual([]);
  });
});

describe('この編集が触っていない集約地物の記録が連合を指している年は、連合を 1 枚の面に戻さず、その記録を切らない', () => {
  /** 連合 U（横 0〜40）は 900 年から 1 枚の面。1000 年から国 P（州 a）と国 Q を束ねる。Q は 1300 年から州 c を持つ。 */
  function union(qShell: EntrySpec, uEntries: readonly EntrySpec[]): DomainRoot {
    const u = tile('U', 0, 40);
    const a = tile('a', 0, 20, 'P', [u]);
    const c = tile('c', 20, 20, 'Q', [u, a]);
    return world(
      history('U', [{ year: 900, ...of(u) }, ...uEntries]),
      history('P', [{ year: 1000, ...agg('P', ['a'], 'U') }]),
      history('Q', [qShell, { year: 1300, ...agg('Q', ['c'], 'U') }]),
      history('a', [{ year: 1000, ...of(a) }]),
      history('c', [{ year: 1300, ...of(c) }]),
    );
  }

  it('国 Q の州の無い記録が 1000〜1300 年に連合を指す: 州 a の開始年を 1200 年にしても Q の記録は変わらず、その年の連合は存在しない。開始年を戻すと元に戻る', () => {
    const start = union({ year: 1000, ...agg('Q', [], 'U') }, [{ year: 1000, ...agg('U', ['P', 'Q']) }]);
    expect(complaints(start)).toEqual([]);
    const after = startAt(start, 'a', 1000, 1200);
    expect(recordsOf(after, 'Q')).toEqual(recordsOf(start, 'Q'));
    expect(recordsOf(after, 'U')).toEqual(recordsOf(start, 'U'));
    // 国 P の記録も切らない（下位領域の一覧だけが、州の居る年に合わせて分かれる）。
    expect(recordsOf(after, 'P')).toEqual(['1000→ {}', '1200→ {a}']);
    expect(screenAt(after, 950)).toEqual({ U: 'leaf^-' });
    expect(screenAt(after, 1100)).toEqual({});
    expect(screenAt(after, 1250)).toEqual({ U: 'aggregate^-', P: 'aggregate^U', a: 'leaf^P' });
    expect(complaints(after)).toEqual([]);
    const back = startAt(after, 'a', 1200, 1000);
    expect(allScreens(back)).toEqual(allScreens(start));
    expect(back.histories.map((h) => [String(h.featureId), recordsOf(back, String(h.featureId))]))
      .toEqual(start.histories.map((h) => [String(h.featureId), recordsOf(start, String(h.featureId))]));
    expect(complaints(back)).toEqual([]);
  });

  it('国 Q の州の無い記録が 1000〜1150 年だけ連合を指す: 1000〜1150 年の連合は存在せず、どの記録も指していない 1150〜1200 年だけ 1 枚の面に戻る', () => {
    const start = union(
      { year: 1000, end: 1150, ...agg('Q', [], 'U') },
      [{ year: 1000, ...agg('U', ['P', 'Q']) }, { year: 1150, ...agg('U', ['P']) }, { year: 1300, ...agg('U', ['P', 'Q']) }],
    );
    expect(complaints(start)).toEqual([]);
    const after = startAt(start, 'a', 1000, 1200);
    expect(recordsOf(after, 'Q')).toEqual(['1000→1150 {}', '1300→ {c}']);
    expect(screenAt(after, 1100)).toEqual({});
    expect(screenAt(after, 1175)).toEqual({ U: 'leaf^-' });
    expect(areaAt(after, 'U', 1175)).toBe(320);
    // 1 枚の面に戻した年だけ、この編集で存在しなくなった国 P の記録を切る。
    expect(recordsOf(after, 'P')).toEqual(['1000→1150 {}', '1200→ {a}']);
    expect(complaints(after)).toEqual([]);
  });

  it('連合に直轄領がある形: 国 Q の記録が指す年は、連合は集約地物のまま直轄領が州の土地の分だけ広がり、指していない年は 1 枚の面に戻る', () => {
    const u = tile('U', 0, 60);
    const a = tile('a', 0, 20, 'P', [u]);
    const c = tile('c', 20, 20, 'Q', [u, a]);
    const start = world(
      history('U', [{ year: 900, ...of(u) }, { year: 1000, ...agg('U', ['P', 'Q', 'dU']) }, { year: 1150, ...agg('U', ['P', 'dU']) }, { year: 1300, ...agg('U', ['P', 'Q', 'dU']) }]),
      history('P', [{ year: 1000, ...agg('P', ['a'], 'U') }]),
      history('Q', [{ year: 1000, end: 1150, ...agg('Q', [], 'U') }, { year: 1300, ...agg('Q', ['c'], 'U') }]),
      history('a', [{ year: 1000, ...of(a) }]),
      history('dU', [{ year: 1000, ...of(directDomain('dU', 20, 40, 'U', [u, a])) }, { year: 1300, ...of(directDomain('dU', 40, 20, 'U', [u, c])) }]),
      history('c', [{ year: 1300, ...of(c) }]),
    );
    expect(complaints(start)).toEqual([]);
    const after = startAt(start, 'a', 1000, 1200);
    expect(recordsOf(after, 'Q')).toEqual(['1000→1150 {}', '1300→ {c}']);
    expect(screenAt(after, 1100)).toEqual({ U: 'aggregate^-', dU: 'leaf*^U' });
    expect(areaAt(after, 'dU', 1100)).toBe(480);
    expect(screenAt(after, 1175)).toEqual({ U: 'leaf^-' });
    expect(areaAt(after, 'U', 1175)).toBe(480);
    expect(complaints(after)).toEqual([]);
  });

  it('州 a が後の年に移る先の国 M の、州の無い記録が連合を指す形でも、M の記録は切らない。開始年を戻すと元に戻る', () => {
    const u = tile('U', 0, 40);
    const start = world(
      history('U', [{ year: 900, ...of(u) }, { year: 1000, ...agg('U', ['P', 'M']) }, { year: 1300, ...agg('U', ['M']) }]),
      history('P', [{ year: 1000, end: 1300, ...agg('P', ['a'], 'U') }]),
      history('M', [{ year: 1000, ...agg('M', [], 'U') }, { year: 1300, ...agg('M', ['a'], 'U') }]),
      history('a', [{ year: 1000, ...of(tile('a', 0, 40, 'P', [u])) }, { year: 1300, ...of(tile('a', 0, 40, 'M', [u])) }]),
    );
    expect(complaints(start)).toEqual([]);
    const after = startAt(start, 'a', 1000, 1200);
    expect(recordsOf(after, 'M')).toEqual(recordsOf(start, 'M'));
    expect(screenAt(after, 1100)).toEqual({});
    expect(complaints(after)).toEqual([]);
    const back = startAt(after, 'a', 1200, 1000);
    expect(allScreens(back)).toEqual(allScreens(start));
    expect(complaints(back)).toEqual([]);
  });

  it('存在しなくなる国 P の下にある、触っていない郡 R の州の無い記録は切らない。連合は 1 枚の面に戻り、P のその年の記録だけが無くなる', () => {
    const u = tile('U', 0, 40);
    const a = tile('a', 0, 20, 'P', [u]);
    const start = world(
      history('U', [{ year: 900, ...of(u) }, { year: 1000, ...agg('U', ['P']) }]),
      history('P', [{ year: 1000, ...agg('P', ['a', 'R'], 'U') }]),
      history('R', [{ year: 1000, ...agg('R', [], 'P') }, { year: 1300, ...agg('R', ['r'], 'P') }]),
      history('a', [{ year: 1000, ...of(tile('a', 0, 40, 'P', [u])) }, { year: 1300, ...of(a) }]),
      history('r', [{ year: 1300, ...of(tile('r', 20, 20, 'R', [u, a])) }]),
    );
    expect(complaints(start)).toEqual([]);
    const after = startAt(start, 'a', 1000, 1200);
    expect(screenAt(after, 1100)).toEqual({ U: 'leaf^-' });
    expect(recordsOf(after, 'P')).toEqual(['1200→ {R,a}']);
    expect(recordsOf(after, 'R')).toEqual(recordsOf(start, 'R'));
    expect(complaints(after)).toEqual([]);
  });
});
