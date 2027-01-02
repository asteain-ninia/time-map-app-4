// 錨編集の束ね（歴史の錨の項目を、1 つ古い錨か 1 つ新しい錨から写す）。
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry, type AnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { ANCHOR_EDIT_CELL, ANCHOR_EDIT_ITEMS, anchorEditTable, type AnchorEditChoices } from '../domain/editing/anchor-edit';
import { createAggregateFeature, createLeafFeature, createLineFeature, createPointFeature, FEATURE_KIND, referencedVertexIds, type Feature, type OptionalAreaFields } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { checkConsistency, manifestToProject, parseManifest, PARSE_OUTCOME, serialize } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing, type PoleSide } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as y } from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';

import { maybeComposeAutoRecolor } from './coloring/recolor-binding';
import { createLiveAnchorEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { alignOpenedProject } from './file-ops/align-opened-project';
import { committed } from './fixtures-commit';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(false, '#101010', '#202020', '#303030');
const red = createColorInfo(false, '#ff0000', '#202020', '#303030');

type Corner = readonly [string, number, number];
interface Rec extends OptionalAreaFields {
  readonly year: number;
  readonly end?: number;
  readonly name?: string;
  readonly color?: typeof color;
  readonly corners?: readonly Corner[];
  readonly aggregate?: true;
  /** 外周の中の穴。 */
  readonly hole?: readonly Corner[];
  /** 世界を一周する外周なら、土地のある側。 */
  readonly side?: PoleSide;
}

function history(id: string, records: readonly Rec[]): DomainRoot['histories'][number] {
  const entries: AnchorEntry[] = records.map((r) => {
    const { year, end, name = id, color: c = color, corners = [], hole, side, aggregate, ...optional } = r;
    const attrs = createBasicAttributes(name, 0, 9999);
    const feature: Feature = aggregate === true
      ? createAggregateFeature(asFeatureId(id), attrs, c, optional)
      : createLeafFeature(asFeatureId(id), attrs, c, createShape([
          createTerritoryRing(asRingId(`${id}-r`), corners.map(([v]) => asVertexId(v)), undefined, side),
          ...(hole === undefined ? [] : [createHoleRing(asRingId(`${id}-h`), hole.map(([v]) => asVertexId(v)), asRingId(`${id}-r`))]),
        ]), optional);
    const vertices = createVertexStore([...corners, ...(hole ?? [])].map(([v, lon, lat]) => createVertex(asVertexId(v), createCoordinate(lon, lat))));
    return createAnchorEntry(
      createAnchor(asAnchorId(`${id}@${String(year)}`), createAnchorSnapshot([feature], vertices)),
      y(year), end === undefined ? null : y(end),
    );
  });
  return { featureId: asFeatureId(id), series: { entries } };
}

const rootOf = (...histories: DomainRoot['histories']): DomainRoot => ({
  histories,
  settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: false },
  baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  uiSettings: DEFAULT_UI_SETTINGS,
});

function bindingFor(root: DomainRoot) {
  let n = 0;
  return createLiveAnchorEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String(++n)}`),
    nextRingId: () => asRingId(`new-r-${String(++n)}`),
  });
}

function edit(root: DomainRoot, id: string, year: number, choices: AnchorEditChoices): ProcessResult<DomainRoot> {
  return bindingFor(root).startProcess(createEditProposal(asFeatureId(id), y(year), {
    anchorId: asAnchorId(`${id}@${String(year)}`), choices, mintTime: 1,
  }));
}

const entriesOf = (root: DomainRoot, id: string): readonly AnchorEntry[] =>
  root.histories.find((h) => h.featureId === id)!.series.entries;
const featureOf = (entry: AnchorEntry): Feature => entry.anchor.snapshot.features[0]!;
const yearsOf = (root: DomainRoot, id: string): readonly unknown[] => entriesOf(root, id).map((e) => e.start.year);
const parentsOf = (root: DomainRoot, id: string) => entriesOf(root, id).map((e) => featureOf(e).parentId);
const placesOf = (entry: AnchorEntry): readonly string[] => referencedVertexIds(featureOf(entry)).map((id) => {
  const c = entry.anchor.snapshot.vertices.byId.get(id)!.coordinate;
  return `${id}@${String(c.lon)},${String(c.lat)}`;
});
const clean = (root: DomainRoot): void => expect(checkConsistency(root, calendar)).toMatchObject({ inconsistencies: [] });

const small: readonly Corner[] = [['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]];
const large: readonly Corner[] = [['a', 0, 0], ['b2', 20, 0], ['c2', 20, 10], ['d', 0, 10]];

describe('錨編集: 名前・色など', () => {
  const root = rootOf(history('x', [
    { year: 1000, name: '甲', corners: small, kindLabel: '国' },
    { year: 1300, name: '乙', corners: large, color: red, detailDocument: 'メモ' },
    { year: 1500, name: '乙', corners: large, color: red, referenceName: '資料' },
  ]));

  it('選んだ項目だけを写し、同じ値の続くより新しい錨は変えない', () => {
    const after = committed(edit(root, 'x', 1300, { name: 'older', referenceName: 'newer' }));
    const [first, target, last] = entriesOf(after, 'x');
    expect(first).toBe(entriesOf(root, 'x')[0]);
    expect(last).toBe(entriesOf(root, 'x')[2]);
    expect(target!.anchor.id).toBe('x@1300');
    expect(featureOf(target!)).toMatchObject({ attributes: { name: '甲' }, referenceName: '資料', detailDocument: 'メモ', color: red });
    expect(placesOf(target!)).toEqual(placesOf(entriesOf(root, 'x')[1]!));
  });

  it('無い値も写す（種別ラベルを写すと付き、作業メモを写すと消える）', () => {
    const after = committed(edit(root, 'x', 1300, { kindLabel: 'older', detailDocument: 'older' }));
    const target = featureOf(entriesOf(after, 'x')[1]!);
    expect(target.kindLabel).toBe('国');
    expect('detailDocument' in target).toBe(false);
  });

  it('全部の項目を写して隣の錨と同じ中身になっても、錨は残る（B580）', () => {
    const after = committed(edit(root, 'x', 1300, {
      name: 'older', kindLabel: 'older', shape: 'older', color: 'older', detailDocument: 'older',
    }));
    expect(yearsOf(after, 'x')).toEqual([1000, 1300, 1500]);
    clean(after);
  });

  it('途切れを挟んだ錨からも写し、終わりの年は変えない', () => {
    const gap = rootOf(history('x', [
      { year: 1000, end: 1100, name: '甲', corners: small }, { year: 1300, end: 1400, name: '乙', corners: large },
    ]));
    const after = committed(edit(gap, 'x', 1300, { name: 'older', shape: 'older' }));
    expect(entriesOf(after, 'x')[1]!.end).toEqual(y(1400));
    expect(placesOf(entriesOf(after, 'x')[1]!)).toEqual(['a@0,0', 'b@10,0', 'c@10,10', 'd@0,10']);
  });

  it('錨が 1 つだけなら、どの行も写せない', () => {
    const one = rootOf(history('x', [{ year: 1000, corners: small }]));
    const table = anchorEditTable(one.histories[0]!.series, asFeatureId('x'), asAnchorId('x@1000'), { histories: one.histories, calendar })!;
    expect(new Set(table.rows.flatMap((r) => Object.values(r.cells)))).toEqual(new Set([ANCHOR_EDIT_CELL.NoAnchor]));
  });

  it('上位領域の名前を写すと、直轄領の名前は選んだ錨の期間だけ付いて行く', () => {
    const withDirect = rootOf(
      history('p', [{ year: 1000, name: '甲', aggregate: true }, { year: 1300, name: '乙', aggregate: true }, { year: 1500, name: '乙', aggregate: true }]),
      history('d', [
        { year: 1000, name: '甲 直轄領', corners: small, parentId: asFeatureId('p'), directDomain: true },
        { year: 1300, name: '乙 直轄領', corners: small, parentId: asFeatureId('p'), directDomain: true },
      ]),
    );
    const after = committed(edit(withDirect, 'p', 1300, { name: 'older' }));
    expect(entriesOf(after, 'd').map((e) => [e.start.year, featureOf(e).attributes.name]))
      .toEqual([[1000, '甲 直轄領'], [1300, '甲 直轄領'], [1500, '乙 直轄領']]);
    clean(after);
  });

  it('直轄領に手動の色を写すと、選択表示色が写す年の自動配色と同じでも国の色に戻らない（B1150）', () => {
    const direct = { name: '甲 直轄領', corners: small, parentId: asFeatureId('p'), directDomain: true } as const;
    const manual = { ...color, selectedColor: '#ababab' };
    const auto = { ...red, selectedColor: manual.selectedColor, autoColorEnabled: true };
    const before = rootOf(
      history('p', [{ year: 1000, name: '甲', aggregate: true }]),
      history('d', [
        { ...direct, year: 1000, color: manual, directDomainColorByUser: true },
        { ...direct, year: 1300, color: auto, directDomainColorByUser: true },
        { ...direct, year: 1500, color: auto, directDomainColorByUser: true },
      ]),
    );
    clean(before);
    const after = committed(edit(before, 'd', 1300, { color: 'older' }));
    expect(featureOf(entriesOf(after, 'd')[1]!)).toEqual(featureOf(entriesOf(before, 'd')[0]!));
    expect(entriesOf(after, 'd')[2]).toEqual(entriesOf(before, 'd')[2]);
    clean(after);
  });

  it('直轄領の名前を写しても、ほかの錨へ名前と印を運ばない', () => {
    const p = asFeatureId('p');
    const withDirect = rootOf(
      history('p', [{ year: 1000, name: '甲', aggregate: true }]),
      history('d', [
        { year: 1000, name: '王領', corners: small, parentId: p, directDomain: true, directDomainNamedByUser: true },
        { year: 1300, name: '甲 直轄領', corners: small, parentId: p, directDomain: true },
        { year: 1500, name: '甲 直轄領', corners: small, parentId: p, directDomain: true },
      ]),
    );
    const after = committed(edit(withDirect, 'd', 1300, { name: 'older' }));
    expect(featureOf(entriesOf(after, 'd')[1]!)).toMatchObject({ attributes: { name: '王領' }, directDomainNamedByUser: true });
    expect(entriesOf(after, 'd')[2]).toBe(entriesOf(withDirect, 'd')[2]);
  });
});

describe('錨編集: 形', () => {
  it('直轄領だけの国の形を写すと、国の錨の期間だけ直轄領の形が変わる', () => {
    const domain = { parentId: asFeatureId('p'), directDomain: true, name: '王領', directDomainNamedByUser: true } as const;
    const root = rootOf(
      history('p', [1000, 1300, 1500].map(year => ({ year, aggregate: true }))),
      history('d', [
        { ...domain, year: 1000, corners: small },
        { ...domain, year: 1200, corners: small.map(([v, x, z]) => [v + 'b', x + 20, z]) },
      ]),
    );
    const after = committed(edit(root, 'p', 1300, { shape: 'older' }));
    expect(yearsOf(after, 'd')).toEqual([1000, 1200, 1300, 1500]);
    const d = entriesOf(after, 'd');
    expect(d[2]!.anchor.snapshot).toEqual(d[0]!.anchor.snapshot);
    expect(d[3]!.anchor.snapshot).toEqual(entriesOf(root, 'd')[1]!.anchor.snapshot);
    expect(entriesOf(after, 'p')).toEqual(entriesOf(root, 'p'));
    clean(after);
  });

  it('国の名前と形を同時に写しても、州が戻る年の直轄領の名前と形を保つ', () => {
    const domain = { parentId: asFeatureId('p'), directDomain: true, directDomainNamedByUser: true } as const;
    const root = rootOf(
      history('p', [
        { year: 1000, aggregate: true, name: '甲' },
        { year: 1300, aggregate: true, name: '乙' },
        { year: 1500, aggregate: true, name: '丙' },
      ]),
      history('d', [
        { ...domain, year: 1000, name: '王領', corners: small },
        { ...domain, year: 1200, name: '王領', corners: large },
        { ...domain, year: 1400, name: '離宮', corners: large },
      ]),
      history('s', [{ parentId: asFeatureId('p'), year: 1400, corners: small.map(([v, x, z]) => [v + 's', x + 30, z]) }]),
    );
    const after = committed(edit(root, 'p', 1300, { shape: 'older', name: 'newer' }));
    expect(entriesOf(after, 'p').map(e => featureOf(e).attributes.name)).toEqual(['甲', '丙', '丙']);
    expect(yearsOf(after, 'd')).toEqual([1000, 1200, 1300, 1400]);
    const d = entriesOf(after, 'd');
    expect(d[2]!.anchor.snapshot).toEqual(d[0]!.anchor.snapshot);
    expect(d[3]).toEqual(entriesOf(root, 'd')[2]);
    expect(entriesOf(after, 's')).toEqual(entriesOf(root, 's'));
    clean(after);
  });

  it('点情報は位置を、線情報は経路を写す。上位領域は持たないので表に出さない', () => {
    const attrs = createBasicAttributes('t', 0, 9999);
    const at = (year: number, feature: Feature, corners: readonly Corner[]): AnchorEntry => createAnchorEntry(
      createAnchor(asAnchorId(`t@${String(year)}`), createAnchorSnapshot([feature], createVertexStore(
        corners.map(([v, lon, lat]) => createVertex(asVertexId(v), createCoordinate(lon, lat)))))), y(year), null);
    const id = asFeatureId('t');
    const pointAt = (year: number, v: string, lon: number) => at(year, createPointFeature(id, attrs, pointLineColorOf(color), asVertexId(v)), [[v, lon, 0]]);
    const lineAt = (year: number, v: string, lon: number) =>
      at(year, createLineFeature(id, attrs, pointLineColorOf(color), [asVertexId('o'), asVertexId(v)]), [['o', 0, 0], [v, lon, 0]]);
    for (const [make, expected] of [[pointAt, ['v1@5,0']], [lineAt, ['o@0,0', 'v1@5,0']]] as const) {
      const root = rootOf({ featureId: id, series: { entries: [make(1000, 'v1', 5), make(1300, 'v2', 8)] } });
      const table = anchorEditTable(root.histories[0]!.series, id, asAnchorId('t@1300'), { histories: root.histories, calendar })!;
      expect(table.rows.map((row) => row.item)).toEqual(ANCHOR_EDIT_ITEMS.filter((item) =>
        item !== 'parent' && (make === pointAt || (item !== 'pointIcon' && item !== 'pointSize'))));
      const after = committed(edit(root, 't', 1300, { shape: 'older' }));
      expect(placesOf(entriesOf(after, 't')[1]!)).toEqual(expected);
      clean(after);
    }
  });

  it('1 つ古い錨の形を写し、名前は残す', () => {
    const root = rootOf(history('x', [{ year: 1000, name: '甲', corners: small }, { year: 1300, name: '乙', corners: large }]));
    const after = committed(edit(root, 'x', 1300, { shape: 'older' }));
    expect(featureOf(entriesOf(after, 'x')[1]!).attributes.name).toBe('乙');
    expect(placesOf(entriesOf(after, 'x')[1]!)).toEqual(['a@0,0', 'b@10,0', 'c@10,10', 'd@0,10']);
    clean(after);
  });

  it('写した形が隣の面情報と重なるなら、重なりの解決で止まる', () => {
    const root = rootOf(
      history('x', [{ year: 1000, corners: small }, { year: 1500, corners: large }]),
      history('n', [{ year: 1000, corners: [['b', 10, 0], ['e', 20, 0], ['f', 20, 10], ['c', 10, 10]], end: 1500 }]),
    );
    const result = edit(root, 'x', 1000, { shape: 'newer' });
    expect(result.status).toBe(PROCESS_STATUS.ConflictsPending);
  });

  it('共有する頂点を選んだ錨の期間の途中で隣が動かしていれば、その年から一緒に動く', () => {
    const moved: readonly Corner[] = [['b', 10, 0], ['e', 20, 0], ['f', 20, 10], ['c9', 12, 10]];
    const root: DomainRoot = {
      ...rootOf(
        history('x', [
          { year: 1000, corners: small },
          { year: 1300, corners: [['a', 0, 0], ['g', 5, 0], ['h', 5, 10], ['d', 0, 10]] },
          { year: 1500, corners: [['a', 0, 0], ['g', 5, 0], ['h', 5, 10], ['d', 0, 10]] },
        ]),
        history('n', [
          { year: 1000, corners: [['b', 10, 0], ['e', 20, 0], ['f', 20, 10], ['c', 10, 10]] },
          { year: 1400, corners: moved },
        ]),
      ),
      snapMarks: [{ at: y(1400), from: asVertexId('c'), to: asVertexId('c9'), trackedBefore: null }],
    };
    const after = committed(edit(root, 'x', 1300, { shape: 'older' }));
    expect(yearsOf(after, 'x')).toEqual([1000, 1300, 1400, 1500]);
    expect(placesOf(entriesOf(after, 'x')[1]!)).toContain('c@10,10');
    expect(placesOf(entriesOf(after, 'x')[2]!)).toContain('c9@12,10');
    expect(entriesOf(after, 'x')[3]).toBe(entriesOf(root, 'x')[2]);
    expect(entriesOf(after, 'n')).toBe(entriesOf(root, 'n'));
    clean(after);
  });

  it('隣が同じ辺の途中に持つ頂点は、写した輪にも入る', () => {
    const root = rootOf(
      history('x', [{ year: 1000, corners: small }, { year: 1300, corners: [['a', 0, 0], ['g', 5, 0], ['h', 5, 10], ['d', 0, 10]] }]),
      history('n', [{ year: 1300, corners: [['b', 10, 0], ['e', 20, 0], ['f', 20, 10], ['c', 10, 10], ['m', 10, 5]] }]),
    );
    const after = committed(edit(root, 'x', 1300, { shape: 'older' }));
    expect(placesOf(entriesOf(after, 'x')[1]!)).toContain('m@10,5');
    clean(after);
  });

  it('集約地物には形の行が無く、集約地物だった錨の形は写せない', () => {
    const root = rootOf(
      history('p', [{ year: 1000, aggregate: true }, { year: 1300, corners: large }]),
      history('k', [{ year: 1000, corners: small, parentId: asFeatureId('p'), end: 1300 }]),
    );
    const series = root.histories[0]!.series;
    const rows = (id: string) => anchorEditTable(series, asFeatureId('p'), asAnchorId(id), { histories: root.histories, calendar })!.rows;
    expect(rows('p@1000').some((r) => r.item === 'shape')).toBe(false);
    expect(rows('p@1300').find((r) => r.item === 'shape')!.cells.older).toBe(ANCHOR_EDIT_CELL.NotHeld);
    expect(featureOf(series.entries[0]!).kind).toBe(FEATURE_KIND.Aggregate);
  });
});

describe('錨編集: 写した形の角と隣の角（B841）', () => {
  // 頂点を動かして狭めた形。右の 2 つの角は、`small` と同じ番号のまま動いている。
  const narrow: readonly Corner[] = [['a', 0, 0], ['b', 5, 0], ['c', 5, 10], ['d', 0, 10]];
  const neighbour: readonly Corner[] = [['u', 10, 0], ['e', 20, 0], ['f', 20, 10], ['v', 10, 10]];
  const SHARED = ['a@0,0', 'u@10,0', 'v@10,10', 'd@0,10'];
  const APART = ['a@0,0', 'b@10,0', 'c@10,10', 'd@0,10'];

  it('直轄領だけの国に新しい錨の形を写すと、隣と共有した角が接する面にも写した年から入る', () => {
    const domain = { parentId: asFeatureId('p'), directDomain: true } as const;
    const root = rootOf(
      history('p', [1000, 1300, 1500].map(year => ({ year, aggregate: true }))),
      history('x', [
        { ...domain, year: 1000, corners: narrow },
        { ...domain, year: 1500, corners: small },
      ]),
      history('n', [{ year: 1300, end: 1500, corners: neighbour }]),
      history('m', [{ year: 1000, corners: [['m0', 0, -10], ['m1', 20, -10], ['e', 20, 0], ['a', 0, 0]] }]),
    );
    clean(root);
    const after = committed(edit(root, 'p', 1300, { shape: 'newer' }));
    expect(yearsOf(after, 'x')).toEqual([1000, 1300, 1500]);
    expect(placesOf(entriesOf(after, 'x')[1]!)).toEqual(SHARED);
    expect(placesOf(entriesOf(after, 'x')[2]!)).toEqual(APART);
    expect(placesOf(entriesOf(after, 'm')[0]!)).toEqual(placesOf(entriesOf(root, 'm')[0]!));
    expect(entriesOf(after, 'm')[1]?.start.year).toBe(1300);
    expect(placesOf(entriesOf(after, 'm')[1]!)).toContain('u@10,0');
    clean(after);
  });

  /**
   * x の 1300 年へ写し、x のほかの歴史の錨と隣が同じままで、取り消し・やり直し・開き直しで記録が変わらないことを
   * 確認する。
   */
  function copyShape(root: DomainRoot, from: 'older' | 'newer' = 'older') {
    clean(root);
    const result = edit(root, 'x', 1300, { shape: from });
    const after = committed(result);
    for (const e of entriesOf(root, 'x')) if (e.start.year !== 1300) expect(entriesOf(after, 'x')).toContain(e);
    for (const h of root.histories) if (h.featureId !== 'x') expect(after.histories).toContain(h);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    const undone = result.command.undo(after).state;
    expect(undone).toStrictEqual(root);
    expect(result.command.execute(undone).state).toStrictEqual(after);
    const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(after))) as unknown);
    if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
    const opened = alignOpenedProject(manifestToProject(parsed.manifest), calendar);
    expect({ moved: opened.moved, rewritten: opened.rewritten }).toEqual({ moved: 0, rewritten: false });
    expect(serialize(opened.project)).toEqual(serialize(after));
    const { inconsistencies, notices = [] } = checkConsistency(opened.project, calendar);
    expect(inconsistencies).toEqual([]);
    return { places: placesOf(entriesOf(after, 'x').find((e) => e.start.year === 1300)!), notices, after };
  }
  const threeOf = (shape: 'older' | 'newer', thin: readonly Corner[]) => history('x', [
    { year: 1000, corners: shape === 'older' ? small : thin },
    { year: 1300, corners: thin },
    { year: 1500, corners: shape === 'newer' ? small : thin },
  ]);

  it.each([
    ['older', 1300, 1500], ['newer', 1300, 1500], ['older', 1400, 1500], ['newer', 1400, 1500],
    ['older', 1300, undefined], ['older', 1400, undefined],
  ] as const)('%s の形を写すと、%i 年から接する面（終わり %s）と境の両端を共有する', (shape, year, end) => {
    const thins = [narrow, [['a', 0, 0], ['g', 5, 0], ['h', 5, 10], ['d', 0, 10]] as const];
    for (const thin of thins) {
      const n = history('n', [{ year, corners: neighbour, ...(end === undefined ? {} : { end }) }]);
      const { places, notices } = copyShape(rootOf(threeOf(shape, thin), n), shape);
      expect(places).toEqual(SHARED);
      expect(notices).toEqual([]);
    }
  });

  it.each(['older', 'newer'] as const)('B1338: %s の写し元が隣と同じ番号でも、今だけ解除した角は今の自分の番号を残す', (shape) => {
    const common: readonly Corner[] = [['a', 0, 0], ['u', 10, 0], ['v', 10, 10], ['d', 0, 10]];
    // 左上も変えて形の写しを可能にする。右の下角だけ解除（new-u）、上角は共有（v）を保つ。
    const separate: readonly Corner[] = [['a', 0, 0], ['new-u', 10, 0], ['v', 10, 10], ['d', -2, 10]];
    const x = history('x', [
      { year: 1000, corners: shape === 'older' ? common : separate },
      { year: 1300, corners: separate },
      { year: 1500, corners: shape === 'newer' ? common : separate },
    ]);
    const { places } = copyShape(rootOf(x, history('n', [{ year: 1000, corners: neighbour }])), shape);
    expect(places).toEqual(['a@0,0', 'new-u@10,0', 'v@10,10', 'd@0,10']);
  });

  it('B1338: 写し元も別番号の角なら、選んだ錨の自分の別番号を優先する', () => {
    const source: readonly Corner[] = [['a', 0, 0], ['source-u', 10, 0], ['v', 10, 10], ['d', 0, 10]];
    const target: readonly Corner[] = [['a', 0, 0], ['new-u', 10, 0], ['v', 10, 10], ['d', -2, 10]];
    const x = history('x', [{ year: 1000, corners: source }, { year: 1300, corners: target }, { year: 1500, corners: source }]);
    const { places } = copyShape(rootOf(x, history('n', [{ year: 1000, corners: neighbour }])));
    expect(places).toEqual(['a@0,0', 'new-u@10,0', 'v@10,10', 'd@0,10']);
  });

  it('B1338: 隣が選んだ錨の期間には存在しなければ、写し元の番号を使う従来の動きのまま', () => {
    const source: readonly Corner[] = [['a', 0, 0], ['u', 10, 0], ['v', 10, 10], ['d', 0, 10]];
    const target: readonly Corner[] = [['a', 0, 0], ['new-u', 10, 0], ['v', 10, 10], ['d', -2, 10]];
    const x = history('x', [{ year: 1000, corners: source }, { year: 1300, corners: target }, { year: 1500, corners: source }]);
    const n = history('n', [{ year: 1000, end: 1300, corners: neighbour }, { year: 1500, corners: neighbour }]);
    expect(copyShape(rootOf(x, n)).places).toEqual(SHARED);
  });

  it('隣と共有した角が 3 枚目の面の境の途中に来たら、その面にも写した年から入る。写した形が接しない境は変えない', () => {
    // m の北の辺は (10,0) を、k の西の辺は隣の角 (20,0)・(20,10) を、頂点を持たずに通る。
    const m = history('m', [{ year: 1000, corners: [['m0', 0, -10], ['m1', 20, -10], ['e', 20, 0], ['a', 0, 0]] }]);
    const k = history('k', [{ year: 1000, corners: [['k0', 20, -5], ['k1', 30, -5], ['k2', 30, 15], ['k3', 20, 15]] }]);
    const n = history('n', [{ year: 1300, corners: neighbour }]);
    const root = rootOf(threeOf('older', narrow), n, m, k);
    const result = edit(root, 'x', 1300, { shape: 'older' });
    const after = committed(result);
    expect(placesOf(entriesOf(after, 'x')[1]!)).toEqual(SHARED);
    expect(yearsOf(after, 'm')).toEqual([1000, 1300]);
    expect(placesOf(entriesOf(after, 'm')[0]!)).toEqual(placesOf(entriesOf(root, 'm')[0]!));
    expect(placesOf(entriesOf(after, 'm')[1]!)).toEqual(['m0@0,-10', 'm1@20,-10', 'e@20,0', 'u@10,0', 'a@0,0']);
    for (const id of ['n', 'k']) expect(entriesOf(after, id)).toBe(entriesOf(root, id));
    if (result.status === PROCESS_STATUS.Committed) expect(result.command.undo(after).state).toStrictEqual(root);
    clean(after);
  });

  it('写す前から同じ位置にあった角は、3 枚目の面の境の途中にあっても、その面に入れない', () => {
    // x の角 a は、写す前も後も (0,0) にあり、w の東の辺の途中に乗っている。
    const w = history('w', [{ year: 1000, corners: [['w0', -10, -5], ['w1', 0, -5], ['w2', 0, 15], ['w3', -10, 15]] }]);
    const root = rootOf(threeOf('older', narrow), history('n', [{ year: 1300, corners: neighbour }]), w);
    const after = committed(edit(root, 'x', 1300, { shape: 'older' }));
    expect(entriesOf(after, 'w')).toBe(entriesOf(root, 'w'));
  });

  it('写す前の同じ位置に別の番号の角があったなら、写して番号が替わっても、3 枚目の面に入れない', () => {
    // x の 1300 年の角 (10,0)・(10,10) は、写し元と違う番号で、写す前から m の境の途中にある。
    const renamed: readonly Corner[] = [['a', 0, 0], ['p', 10, 0], ['q', 10, 10], ['d', 0, 12]];
    const m = history('m', [{ year: 1000, corners: [['m0', 0, -10], ['m1', 20, -10], ['e', 20, 0], ['a', 0, 0]] }]);
    const root = rootOf(threeOf('older', renamed), m);
    const after = committed(edit(root, 'x', 1300, { shape: 'older' }));
    expect(placesOf(entriesOf(after, 'x')[1]!)).toEqual(APART);
    expect(entriesOf(after, 'm')).toBe(entriesOf(root, 'm'));
  });

  it('隣の頂点が、写した期間より新しい年に動いても共有する', () => {
    const n = history('n', [
      { year: 1300, corners: neighbour },
      { year: 1600, corners: [['u', 12, 0], ['e', 20, 0], ['f', 20, 10], ['v', 12, 10]] },
    ]);
    const { places, notices, after } = copyShape(rootOf(threeOf('older', narrow), n));
    expect(places).toEqual(SHARED);
    expect(notices).toEqual([]);
    expect(yearsOf(after, 'x')).toEqual([1000, 1300, 1500]);
  });

  it('隣の頂点が、写した期間の途中で動くなら共有しない', () => {
    const n = history('n', [
      { year: 1300, corners: neighbour },
      { year: 1400, corners: [['u', 12, 0], ['e', 20, 0], ['f', 20, 10], ['v', 12, 10]] },
    ]);
    expect(copyShape(rootOf(threeOf('older', narrow), n)).places).toEqual(APART);
  });

  it('隣の頂点の呼び名が、写した期間の途中で替わるなら共有しない', () => {
    const n = history('n', [
      { year: 1300, corners: neighbour },
      { year: 1400, corners: [['u2', 12, 0], ['e', 20, 0], ['f', 20, 10], ['v', 10, 10]] },
    ]);
    const root: DomainRoot = {
      ...rootOf(threeOf('older', narrow), n),
      snapMarks: [{ at: y(1400), from: asVertexId('u'), to: asVertexId('u2'), trackedBefore: null }],
    };
    expect(copyShape(root).places).toEqual(['a@0,0', 'b@10,0', 'v@10,10', 'd@0,10']);
  });

  it('写し元の年に共有を解除してある角は、写しても別々のまま', () => {
    const n = history('n', [{ year: 1000, corners: [['u', 10, 0], ['e', 20, 0], ['f', 20, 10], ['c', 10, 10]] }]);
    const thin: readonly Corner[] = [['a', 0, 0], ['g', 5, 0], ['h', 5, 10], ['d', 0, 10]];
    expect(copyShape(rootOf(threeOf('older', thin), n)).places).toEqual(APART);
  });

  it.each([
    ['番号の替わりの書き置きがある', [{ at: y(1300), from: asVertexId('u'), to: asVertexId('u2'), trackedBefore: null }]],
    ['書き置きが無い', undefined],
  ] as const)('写し元の年に共有を解除してある角は、隣の頂点の番号が新しい年に替わっていても、別々のまま（%s）', (_name, snapMarks) => {
    const n = history('n', [
      { year: 1000, corners: neighbour },
      { year: 1300, corners: [['u2', 10, 0], ['e', 20, 0], ['f', 20, 10], ['v', 10, 10]] },
    ]);
    const root: DomainRoot = { ...rootOf(threeOf('older', narrow), n), ...(snapMarks === undefined ? {} : { snapMarks }) };
    expect(copyShape(root).places).toEqual(APART);
  });

  it('写し元の年に別々だった相手がほかの地物なら、今の隣とは共有する', () => {
    const past = history('m', [{ year: 1000, end: 1300, corners: [['m1', 10, 0], ['m2', 20, 0], ['m3', 20, 10], ['m4', 10, 10]] }]);
    const n = history('n', [{ year: 1300, corners: neighbour }]);
    expect(copyShape(rootOf(threeOf('older', narrow), past, n)).places).toEqual(SHARED);
  });

  it('同じ位置に隣の頂点が 2 つある角は変えず、1 つに決まる角だけを共有する', () => {
    const upper = history('m', [{ year: 1300, corners: [['w', 10, 10], ['m1', 20, 10], ['m2', 20, 20], ['m3', 10, 20]] }]);
    const n = history('n', [{ year: 1300, corners: neighbour }]);
    expect(copyShape(rootOf(threeOf('older', narrow), n, upper)).places).toEqual(['a@0,0', 'u@10,0', 'c@10,10', 'd@0,10']);
  });

  it('穴の縁の角を、穴を埋める面と共有する', () => {
    const outer: readonly Corner[] = [['o1', 0, 0], ['o2', 30, 0], ['o3', 30, 30], ['o4', 0, 30]];
    const hole = (lo: number, hi: number): readonly Corner[] => [['i1', lo, lo], ['i2', lo, hi], ['i3', hi, hi], ['i4', hi, lo]];
    const x = history('x', [
      { year: 1000, corners: outer, hole: hole(10, 20) },
      { year: 1300, corners: outer, hole: hole(5, 25) },
      { year: 1500, corners: outer, hole: hole(5, 25) },
    ]);
    const n = history('n', [{ year: 1300, corners: [['p', 10, 10], ['q', 20, 10], ['r', 20, 20], ['s', 10, 20]], end: 1500 }]);
    const { places, notices } = copyShape(rootOf(x, n));
    expect(places).toEqual(['o1@0,0', 'o2@30,0', 'o3@30,30', 'o4@0,30', 'p@10,10', 's@10,20', 'r@20,20', 'q@20,10']);
    expect(notices).toEqual([]);
  });

  it('日付変更線の上の角を、反対側の隣と共有する', () => {
    const west = (lon: number): readonly Corner[] => [['a', 170, 0], ['b', lon, 0], ['c', lon, 10], ['d', 170, 10]];
    const x = history('x', [{ year: 1000, corners: west(-180) }, { year: 1300, corners: west(175) }, { year: 1500, corners: west(175) }]);
    const n = history('n', [{ year: 1300, corners: [['u', -180, 0], ['e', -170, 0], ['f', -170, 10], ['v', -180, 10]] }]);
    const { places, notices } = copyShape(rootOf(x, n));
    expect(places).toEqual(['a@170,0', 'u@-180,0', 'v@-180,10', 'd@170,10']);
    expect(notices).toEqual([]);
  });

  it('世界を一周する面の角を、反対側の一周する面と共有する', () => {
    const line = (lat: number, names: readonly string[]): readonly Corner[] => names.map((v, i) => [v, -120 + i * 120, lat] as const);
    const x = history('x', [60, 70, 70].map((lat, i) => (
      { year: [1000, 1300, 1500][i]!, corners: line(lat, ['a', 'b', 'c']), side: 'north' as const })));
    const n = history('n', [{ year: 1300, end: 1500, corners: line(60, ['u', 'v', 'w']), side: 'south' }]);
    const { places, notices } = copyShape(rootOf(x, n));
    expect(places).toEqual(['u@-120,60', 'v@0,60', 'w@120,60']);
    expect(notices).toEqual([]);
  });
});

describe('錨編集: 上位領域が終わった後の年の直轄領', () => {
  it('選んだ錨だけがふつうの地物になり、より新しい錨の記録は変わらない', () => {
    const p = asFeatureId('p');
    const root = rootOf(
      history('p', [{ year: 1000, end: 1200, aggregate: true }]),
      history('d', [
        { year: 1000, name: 'p 直轄領', corners: small, parentId: p, directDomain: true },
        { year: 1300, name: '乙', corners: small, parentId: p, directDomain: true, directDomainNamedByUser: true },
        { year: 1500, name: '乙', corners: small, parentId: p, directDomain: true, directDomainNamedByUser: true },
      ]),
    );
    const after = committed(edit(root, 'd', 1300, { name: 'older' }));
    expect(entriesOf(after, 'd').map((e) => featureOf(e).attributes.name)).toEqual(['p 直轄領', 'p 直轄領', '乙']);
    expect(entriesOf(after, 'd')[0]).toBe(entriesOf(root, 'd')[0]);
    expect(entriesOf(after, 'd')[2]).toBe(entriesOf(root, 'd')[2]);
    expect(checkConsistency(after, calendar)).toEqual(checkConsistency(root, calendar));
  });
});

describe('錨編集: 上位領域', () => {
  const p = asFeatureId('p');
  const q = asFeatureId('q');
  const other: readonly Corner[] = [['s', 30, 0], ['t', 40, 0], ['u', 40, 10], ['v', 30, 10]];
  const third: readonly Corner[] = [['s3', 50, 0], ['t3', 60, 0], ['u3', 60, 10], ['v3', 50, 10]];
  const base = (qRecord: Partial<Rec> = {}) => rootOf(
    history('x', [
      { year: 1000, corners: small, parentId: p },
      { year: 1300, corners: small, parentId: q },
      { year: 1500, corners: small, parentId: q },
      { year: 1700, corners: small, parentId: p },
    ]),
    history('k', [{ year: 1000, corners: other, parentId: p }]),
    history('l', [{ year: 1000, corners: third, parentId: q }]),
    history('p', [{ year: 1000, aggregate: true }, { year: 1300, aggregate: true }, { year: 1700, aggregate: true }]),
    history('q', [1000, 1300, 1700].map((year) => ({ year, aggregate: true as const, ...qRecord }))),
  );

  it('選んだ錨の期間だけ上位領域が変わり、錨は残る', () => {
    const root = base();
    clean(root);
    const after = committed(edit(root, 'x', 1300, { parent: 'older' }));
    expect(yearsOf(after, 'x')).toEqual([1000, 1300, 1500, 1700]);
    expect(parentsOf(after, 'x')).toEqual(['p', 'p', 'q', 'p']);
    [0, 2, 3].forEach((i) => expect(entriesOf(after, 'x')[i]).toBe(entriesOf(root, 'x')[i]));
    clean(after);
  });

  it('途中の錨へ写して次の錨と同じ中身になっても、次の錨は残る', () => {
    const root = base();
    const after = committed(edit(root, 'x', 1500, { parent: 'newer' }));
    expect(yearsOf(after, 'x')).toEqual([1000, 1300, 1500, 1700]);
    expect(parentsOf(after, 'x')).toEqual(['p', 'q', 'p', 'p']);
    clean(after);
  });

  it('最上位の錨から写すと独立する', () => {
    const root = rootOf(
      history('x', [{ year: 1000, corners: small }, { year: 1300, corners: small, parentId: p }]),
      history('k', [{ year: 1000, corners: other, parentId: p }]),
      history('p', [{ year: 1000, aggregate: true }, { year: 1300, aggregate: true }]),
    );
    const after = committed(edit(root, 'x', 1300, { parent: 'older', name: 'older' }));
    expect(parentsOf(after, 'x')).toEqual([undefined, undefined]);
    clean(after);
  });

  it('写す上位領域が選んだ錨の年に記録を持たなければ、断る', () => {
    const root = rootOf(
      history('x', [{ year: 1000, corners: small }, { year: 1300, corners: small, parentId: p }]),
      history('k', [{ year: 1300, corners: other, parentId: p }]),
      history('p', [{ year: 1300, aggregate: true }]),
    );
    const result = edit(root, 'x', 1000, { parent: 'newer' });
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    expect(result).toMatchObject({ message: '新しい上位領域の面情報が見つからないため、所属変更できません。' });
  });

  it('形を持つ末端が上位領域になる形では、選んだ錨の期間だけ直轄領ができる', () => {
    const small2: readonly Corner[] = [['o1', -9, 2], ['o2', -5, 2], ['o3', -5, 6], ['o4', -9, 6]];
    const inside: readonly Corner[] = [['i1', 2, 2], ['i2', 6, 2], ['i3', 6, 6], ['i4', 2, 6]];
    const root = rootOf(
      history('x', [{ year: 1000, corners: inside, parentId: p }, { year: 1300, corners: small2 }, { year: 1500, corners: small2, name: 'y' }]),
      history('p', [{ year: 1000, aggregate: true }, { year: 1300, corners: large }]),
      history('d', [{ year: 1000, end: 1300, name: 'p 直轄領', corners: [['b', 10, 0], ['b2', 20, 0], ['c2', 20, 10], ['c', 10, 10]], parentId: p, directDomain: true }]),
    );
    const after = committed(edit(root, 'x', 1300, { parent: 'older', shape: 'older' }));
    expect(parentsOf(after, 'x')).toEqual(['p', 'p', undefined]);
    expect(entriesOf(after, 'x')[2]).toBe(entriesOf(root, 'x')[2]);
    expect(entriesOf(after, 'p').map((e) => [e.start.year, featureOf(e).kind])).toEqual([[1000, 'aggregate'], [1500, 'leaf']]);
    clean(after);
  });
});

describe('錨編集: 選んだ錨のほかは変わらない（乱数の列）', () => {
  const YEARS = [1000, 1100, 1200, 1300, 1400] as const;
  const p = asFeatureId('p');
  const q = asFeatureId('q');
  const auto = createColorInfo(true, '#123456', '#202020', '#303030');
  // 地物は左から並ぶ 3 つの面情報。右の境を細くした形は、右隣の辺との間が空くだけで、重ならない。
  const cornersOf = (i: number, shape: number): readonly Corner[] => {
    const x = i * 10;
    const right = shape === 0 ? 10 : 10 - shape;
    const r = (row: string): string => (shape === 0 ? `${row}${String(i + 1)}` : `${row}${String(i)}-${String(shape)}`);
    return [[`l${String(i)}`, x, 0], [r('l'), x + right, 0], [r('h'), x + right, 10], [`h${String(i)}`, x, 10]];
  };
  const recordArb = fc.record({
    name: fc.constantFrom('甲', '乙', '丙'),
    look: fc.constantFrom(color, red, auto),
    kindLabel: fc.constantFrom(undefined, '国', '州'),
    referenceName: fc.constantFrom(undefined, '資料'),
    detailDocument: fc.constantFrom(undefined, 'メモ'),
    shape: fc.nat({ max: 2 }),
    parent: fc.constantFrom(undefined, p, q),
    gap: fc.boolean(),
  });
  const seriesArb = fc.tuple(fc.subarray([...YEARS], { minLength: 1 }), fc.array(recordArb, { minLength: 5, maxLength: 5 }));
  const choicesArb = fc.dictionary(fc.constantFrom(...ANCHOR_EDIT_ITEMS), fc.constantFrom('older' as const, 'newer' as const), { minKeys: 1 });

  it('ほかの錨の記録・錨の数・番号・始まりと終わりが変わらず、元に戻すと元の記録になる', () => {
    let applied = 0;
    fc.assert(fc.property(fc.array(seriesArb, { minLength: 3, maxLength: 3 }), fc.nat(), fc.nat(), choicesArb, (all, which, anchor, choices) => {
      const leaves = all.map(([years, records], i) => history(`x${String(i)}`, years.map((year, k) => {
        const { name, look, shape, parent, gap, kindLabel, referenceName, detailDocument } = records[k]!;
        return {
          year, name, color: look, corners: cornersOf(i, shape),
          ...(gap ? { end: year + 50 } : {}),
          ...(kindLabel === undefined ? {} : { kindLabel }),
          ...(referenceName === undefined ? {} : { referenceName }),
          ...(detailDocument === undefined ? {} : { detailDocument }),
          ...(parent === undefined ? {} : { parentId: parent }),
        };
      })));
      // 上位領域には、いつも居る下位領域を 1 つずつ持たせる。
      const fixed = [
        history('kp', [{ year: 1000, corners: [['kp1', 50, 0], ['kp2', 55, 0], ['kp3', 55, 5]], parentId: p }]),
        history('kq', [{ year: 1000, corners: [['kq1', 60, 0], ['kq2', 65, 0], ['kq3', 65, 5]], parentId: q }]),
      ];
      const parents = [p, q].map((id) => history(id, [{ year: 1000, aggregate: true }]));
      const root = rootOf(...leaves, ...fixed, ...parents);
      const target = leaves[which % leaves.length]!;
      const entry = target.series.entries[anchor % target.series.entries.length]!;
      const result = edit(root, String(target.featureId), entry.start.year, choices);
      expect(result).not.toMatchObject({ status: PROCESS_STATUS.Rejected, kind: 'internal' });
      if (result.status !== PROCESS_STATUS.Committed) return;
      const command = maybeComposeAutoRecolor(result.command, root, entry.start);
      const run = command.execute(root);
      const after = run.state;
      applied += 1;
      const own = entriesOf(after, String(target.featureId));
      for (const e of target.series.entries) {
        const now = own.find((o) => o.anchor.id === e.anchor.id)!;
        expect([now.start, now.end === null ? null : now.end]).toEqual([e.start, now === own.at(-1) || e.end !== null ? e.end : null]);
        if (e !== entry) expect(now).toBe(e);
      }
      // ほかの面情報: 選んだ錨の年から塗り直した色のほかは、錨も中身も変わらない。
      for (const h of [...leaves, ...fixed]) {
        if (h === target) continue;
        const now = entriesOf(after, String(h.featureId));
        for (const e of h.series.entries) {
          const same = now.find((o) => o.anchor.id === e.anchor.id)!;
          if (e.start.year === entry.start.year) expect(placesOf(same)).toEqual(placesOf(e));
          else expect(same.anchor).toBe(e.anchor);
        }
      }
      expect(checkConsistency(after, calendar)).toEqual(checkConsistency(root, calendar));
      expect(command.undo(after).state.histories).toEqual(root.histories);
    }), { numRuns: 300 });
    expect(applied).toBeGreaterThan(100);
  });
});
