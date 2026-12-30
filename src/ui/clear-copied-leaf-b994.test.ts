// B994: 終了年を解除する操作を画面の確定バインディングに通す。保存形式の印は増やさず、
// 現在の記録から復元した写しと全部一致する場合（自動配色の色の差は除く）に限って元の不在へ戻す。
import { describe, expect, it } from 'vitest';

import { createColorInfo } from '../domain/attributes';
import { DEFAULT_BASE_COLORS } from '../domain/coloring/palette';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency';
import { buildSnapshot } from '../domain/editing/edit-flow';
import { isAreaFeature, referencedVertexIds, withColor } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { manifestToProject, serialize } from '../domain/persistence/serialize';
import { createVertex, createVertexStore } from '../domain/vertex';
import { loadTmapBytes } from '../shell/io/load';
import { buildTmap } from '../shell/io/tmap';

import { maybeComposeAutoRecolor } from './coloring/recolor-binding';
import { createLiveEditBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { aggOf, existsIn, hist, issues, leafOf, preSave, project, verts, Y } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import type { PropertyEditValues } from './property/contracts';
import { valuesFromFeature } from './property/edit-intent';
import { propertySaveSteps } from './property/interval-draft';
import { buildChangeStartIntent, buildSetEndIntent } from './property/interval-edit';
import { UI_COMMAND_LABEL } from './shell/command-result';

const manual = createColorInfo(false, '#123456', '#234567', '#345678');
function fixture(end?: number, nested = false, auto = false): DomainRoot {
  const a = leafOf('A', ['a', 'b', 'c', 'd'], { parent: 'P' });
  const p = aggOf('P', nested ? 'U' : undefined);
  return project([
    hist('A', [{ year: 1000, features: [auto ? a : withColor(a, manual)],
      vertices: verts([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]]) }]),
    hist('P', [{ year: 1000, ...(end === undefined ? {} : { end }), features: [auto ? p : withColor(p, manual)], vertices: [] }]),
    ...(nested ? [hist('U', [{ year: 1000, features: [withColor(aggOf('U'), manual)], vertices: [] }])] : []),
  ]);
}

const history = (root: DomainRoot, id: string) => root.histories.find((h) => h.featureId === asFeatureId(id))!;
const feature = (root: DomainRoot, id: string, year: number) => featuresAt(root, Y(year)).find((f) => f.id === asFeatureId(id))!;
const serialized = (root: DomainRoot): string => JSON.stringify(serialize(root));
function quiet(root: DomainRoot): void {
  expect(issues(root)).toEqual([]);
  expect(preSave(root)).toEqual([]);
}
function reopen(root: DomainRoot): DomainRoot {
  const manifest = serialize(root);
  const result = loadTmapBytes('/b994.gimoza', buildTmap({ manifest, baseMapImage: new Uint8Array([1, 2, 3]) }));
  if (!result.ok) throw Error(result.reason);
  const loaded = manifestToProject(result.manifest);
  expect(serialize(loaded)).toEqual(manifest);
  quiet(loaded);
  return loaded;
}

function settle(root: DomainRoot, response: ReturnType<ReturnType<typeof createLiveIntervalBinding>['start']>): DomainRoot {
  if (!response.ok || response.result.status !== PROCESS_STATUS.Committed) throw Error(JSON.stringify(response));
  const cmd = response.recolored ? response.result.command : maybeComposeAutoRecolor(response.result.command, root, response.recolorAt);
  const after = cmd.execute(root).state;
  expect(cmd.undo(after).state).toBe(root);
  expect(cmd.redo(root).state).toBe(after);
  quiet(after);
  return after;
}

function end(root: DomainRoot, id: string, year: number, until: number | null): DomainRoot {
  const entry = history(root, id).series.entries.find((e) => e.start.year === year)!;
  const intent = buildSetEndIntent(asFeatureId(id), entry.anchor.id, until === null ? null : Y(until));
  return settle(root, createLiveIntervalBinding({ getRoot: () => root }).start(intent));
}

function edit(root: DomainRoot, year: number, values: Partial<PropertyEditValues>): DomainRoot {
  return settle(root, createLiveIntervalBinding({ getRoot: () => root }).start({
    featureId: asFeatureId('P'), editTime: Y(year), attributes: { ...valuesFromFeature(feature(root, 'P', year)), ...values },
  }));
}
function move(root: DomainRoot, id: string, year: number, from: number, to: number): DomainRoot {
  const time = Y(year);
  const own = feature(root, id, year);
  const store = verticesAt(root, time);
  const vertices = referencedVertexIds(own).map((v) => store.byId.get(v)!);
  expect(vertices.filter((v) => v.coordinate.lon === from && v.coordinate.lat === 0)).toHaveLength(1);
  const moved = vertices.map((v) => v.coordinate.lon === from && v.coordinate.lat === 0
    ? createVertex(v.id, { lon: to, lat: 0 }) : v);
  const proposal = createEditProposal(asFeatureId(id), time, buildSnapshot({ feature: own, vertices: moved }));
  let minted = 0;
  const result = createLiveShapeEditBinding({
    getRoot: () => root, nextVertexId: () => asVertexId(`nv${String(minted++)}`), nextRingId: () => asRingId(`nr${String(minted++)}`),
  }, UI_COMMAND_LABEL.VertexMove).startProcess(proposal);
  if (result.status !== PROCESS_STATUS.Committed) throw Error(JSON.stringify(result));
  const cmd = maybeComposeAutoRecolor(result.command, root, time);
  const after = cmd.execute(root).state;
  expect(cmd.undo(after).state).toBe(root);
  expect(cmd.redo(root).state).toBe(after);
  quiet(after);
  return after;
}
const extend = (root: DomainRoot): DomainRoot => end(end(root, 'A', 1000, 1500), 'P', 1000, 1800);
function ensureContinued(root: DomainRoot, anchorYear: number): DomainRoot {
  const before = reopen(root);
  const cleared = end(before, 'P', anchorYear, null);
  expect(existsIn(cleared, 'P')).toEqual(['1000']);
  expect(history(cleared, 'P').series.entries.map((e) => e.anchor)).toEqual(history(before, 'P').series.entries.map((e) => e.anchor));
  expect(history(cleared, 'A')).toEqual(history(before, 'A'));
  expect(history(cleared, 'P').series.entries.at(-1)?.end).toBeNull();
  expect(serialized(reopen(cleared))).toBe(serialized(cleared));
  return cleared;
}

describe('B994 終了年の解除', () => {
  it.each([false, true])('写しただけの期間は元に戻り、操作順で異ならない（連合=%s）', (nested) => {
    const base = fixture(undefined, nested);
    const absent = end(base, 'A', 1000, 1500);
    const copied = end(absent, 'P', 1000, 1800);
    expect(existsIn(copied, 'P')).toEqual(['1000-1800']);
    const back = end(reopen(copied), 'P', 1500, null);
    expect(existsIn(back, 'P')).toEqual(['1000-1500']);
    expect(serialized(back)).toBe(serialized(absent));
    const reverse = end(end(end(base, 'P', 1000, 1800), 'A', 1000, 1500), 'P', 1000, null);
    expect(serialized(back)).toBe(serialized(reverse));
    if (nested) expect(existsIn(back, 'U')).toEqual(['1000-1500']);
    expect(serialized(reopen(back))).toBe(serialized(back));
    expect(existsIn(end(back, 'A', 1000, null), 'P')).toEqual(['1000']);
  });

  it.each([
    ['名前', {name: '別名'}],
    ['色', {fillColor: '#fab123'}],
    ['選択の透明度', { selectedOpacity: 0.31 }],
    ['種別', {kindLabel: '王国'}],
    ['作業メモ', {detailDocument: '資料を調べた'}],
    ['参照名', {referenceName: '史料B'}],
  ] as const)('1650 年に %s を修正した期間は解除後も全記録を残す', (_, values) => {
    ensureContinued(edit(extend(fixture()), 1650, values), 1650);
  });

  it('1500 年の写し自体を名前で変えた期間も続く', () => {
    ensureContinued(edit(extend(fixture()), 1500, { name: '別名' }), 1500);
  });

  it('1650 年から形を変えた期間も続く', () => {
    ensureContinued(move(extend(fixture()), 'P', 1650, 0, -2), 1650);
  });

  it('延長の前後で改名した同一の保存記録は、両方とも続く', () => {
    const base = fixture(1700);
    const before = end(end(edit(base, 1650, { name: 'new' }), 'A', 1000, 1500), 'P', 1650, 1800);
    const after = edit(extend(base), 1650, { name: 'new' });
    expect(serialized(before)).toBe(serialized(after));
    expect(serialized(ensureContinued(before, 1650))).toBe(serialized(ensureContinued(after, 1650)));
  });

  it('古い州の形を後で変えた場合も、写した国を修正した同一の記録も、ともに続く', () => {
    const base = fixture(1700);
    const before = move(extend(base), 'A', 1000, 0, -2);
    const after = move(extend(move(base, 'A', 1000, 0, -2)), 'P', 1500, -2, 0);
    expect(serialized(before)).toBe(serialized(after));
    expect(serialized(ensureContinued(before, 1500))).toBe(serialized(ensureContinued(after, 1500)));
  });

  it('属性が変わらない同じ保存記録の色（自動配色を含む）だけを結果に使う', () => {
    const copied = extend(fixture(undefined, false, true));
    const [older, leaf] = history(copied, 'P').series.entries.map((e) => e.anchor.snapshot.features[0]!);
    expect(older!.color).toEqual(leaf!.color);
    const back = end(reopen(copied), 'P', 1500, null);
    expect(existsIn(back, 'P')).toEqual(['1000-1500']);
  });

  it('属性を1500 年の錨へ一緒に上書きしてから終了年を消すと、新しい欄が残る', () => {
    const copied = extend(fixture());
    const entry = history(copied, 'P').series.entries.at(-1)!;
    const clear = buildSetEndIntent(asFeatureId('P'), entry.anchor.id, null);
    const attrs = { featureId: asFeatureId('P'), editTime: Y(1500), attributes: { ...valuesFromFeature(feature(copied, 'P', 1500)), name: '一緒に改名' } };
    const back = settle(copied, createLiveIntervalBinding({ getRoot: () => copied }).start(...propertySaveSteps([clear], attrs, true)));
    expect(existsIn(back, 'P')).toEqual(['1000']);
    expect(feature(back, 'P', 1899).attributes.name).toBe('一緒に改名');
    expect(serialized(reopen(back))).toBe(serialized(back));
  });

  it('属性を1650 年の新しい錨へ一緒に保存して終了年を消すと、新しい欄が残る', () => {
    const copied = extend(fixture());
    const entry = history(copied, 'P').series.entries.at(-1)!;
    const clear = buildSetEndIntent(asFeatureId('P'), entry.anchor.id, null);
    const attrs = { featureId: asFeatureId('P'), editTime: Y(1650), attributes: { ...valuesFromFeature(feature(copied, 'P', 1650)), name: '一緒に改名' } };
    const back = settle(copied, createLiveIntervalBinding({ getRoot: () => copied }).start(...propertySaveSteps([clear], attrs, false)));
    expect(existsIn(back, 'P')).toEqual(['1000']);
    expect(feature(back, 'P', 1899).attributes.name).toBe('一緒に改名');
    expect(serialized(reopen(back))).toBe(serialized(back));
  });

  it('普通の面の終了年を解除しても以前のまま続く', () => {
    const a = leafOf('A', ['a', 'b', 'c', 'd']);
    const root = project([hist('A', [{ year: 1000, end: 1500, features: [withColor(a, manual)],
      vertices: verts([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]]) }])]);
    const back = end(root, 'A', 1000, null);
    expect(existsIn(back, 'A')).toEqual(['1000']);
    expect(history(back, 'A').series.entries[0]!.anchor).toEqual(history(root, 'A').series.entries[0]!.anchor);
  });

  it('開始側を延ばした期間はそのまま、終了年の編集を元へ戻さない', () => {
    const a = withColor(leafOf('A', ['a', 'b', 'c', 'd'], { parent: 'P' }), manual);
    const root = project([
      hist('A', [{ year: 1500, features: [a], vertices: verts([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]]) }]),
      hist('P', [{ year: 1500, features: [withColor(aggOf('P'), manual)], vertices: [] }]),
    ]);
    const intent = buildChangeStartIntent(asFeatureId('P'), history(root, 'P').series.entries[0]!.anchor.id, Y(1000));
    const extended = settle(root, createLiveIntervalBinding({ getRoot: () => root }).start(intent));
    expect(feature(extended, 'P', 1000).kind).toBe('leaf');
    const bounded = end(extended, 'P', 1000, 1300);
    const back = end(reopen(bounded), 'P', 1000, null);
    expect(serialized(back)).toBe(serialized(extended));
  });

  it('後ろに別に始まる歴史の錨は書き換えない', () => {
    const a = withColor(leafOf('A', ['a', 'b', 'c', 'd'], { parent: 'P' }), manual);
    const other = withColor(leafOf('P', ['e', 'f', 'g', 'h']), manual);
    const base = project([
      hist('A', [{ year: 1000, features: [a], vertices: verts([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]]) }]),
      hist('P', [
        { year: 1000, end: 1700, features: [withColor(aggOf('P'), manual)], vertices: [] },
        { year: 2000, features: [other], vertices: verts([['e', 20, 20], ['f', 30, 20], ['g', 30, 30], ['h', 20, 30]]) },
      ]),
    ]);
    const copied = extend(base);
    const back = end(reopen(copied), 'P', 1500, null);
    expect(existsIn(back, 'P')).toEqual(['1000-1500', '2000']);
    expect(history(back, 'P').series.entries.at(-1)).toEqual(history(base, 'P').series.entries.at(-1));
    expect(serialized(reopen(back))).toBe(serialized(back));
  });

});

// #703 と B994 の組合せの裁定（2026-12-30）: 隣国の色との衝突を避けただけなら、写した期間を解除できる。
function colorFixture(neighborAggregate: boolean, neighborAuto = false, pAuto = true, record: 'ongoing' | 'end' | 'tail' = 'ongoing'): DomainRoot {
  const first = DEFAULT_BASE_COLORS[0]!;
  const color = createColorInfo(pAuto, first, first, '#111111');
  const qColor = createColorInfo(neighborAuto, first, first, '#111111');
  const neighbor = neighborAggregate ? 'C' : 'Q';
  return project([
    hist('A', [{ year: 1000, end: 1500, features: [withColor(leafOf('A', ['a', 'b', 'c', 'd'], { parent: 'P' }), manual)],
      vertices: verts([['a', 0, 0], ['b', 10, 0], ['c', 10, 10], ['d', 0, 10]]) }]),
    hist('P', [
      { year: 1000, ...(record === 'end' ? { end: 1500 } : {}), features: [withColor(aggOf('P'), color)], vertices: [] },
      ...(record === 'tail' ? [{ year: 1500, end: 1600, features: [withColor(aggOf('P'), color)], vertices: [] }] : []),
    ]),
    ...(neighborAggregate ? [hist('Q', [{ year: 1500, end: 1700, features: [withColor(aggOf('Q'), qColor)], vertices: [] }])] : []),
    hist(neighbor, [{ year: 1500, end: 1700, features: [withColor(leafOf(neighbor, ['e', 'f', 'g', 'h'],
      neighborAggregate ? { parent: 'Q' } : {}), qColor)],
      vertices: verts([['e', 10, 0], ['f', 20, 0], ['g', 20, 10], ['h', 10, 10]]) }]),
  ]);
}
function colorExtension(base: DomainRoot): DomainRoot {
  const result = end(base, 'P', history(base, 'P').series.entries.at(-1)!.start.year, 1700);
  expect(existsIn(result, 'P')).toEqual(['1000-1700']);
  expect(feature(result, 'P', 1499).color).toEqual(feature(base, 'P', 1499).color);
  return result;
}

describe('B994: 国どうしの自動配色で変わった写し', () => {
  it.each([
    [false, false, 'ongoing'], [false, true, 'ongoing'], [true, false, 'ongoing'], [true, true, 'ongoing'],
    [false, false, 'end'], [false, true, 'end'], [true, false, 'end'], [true, true, 'end'],
    [false, false, 'tail'], [false, true, 'tail'], [true, false, 'tail'], [true, true, 'tail'],
  ] as const)(
    'すぐ終了年を解除して元の不在に戻す（隣国が集約=%s, 自動色=%s, 記録=%s）', (neighborAggregate, neighborAuto, record) => {
      const base = colorFixture(neighborAggregate, neighborAuto, true, record);
      const copied = colorExtension(base);
      const oldColor = feature(base, 'P', 1499).color;
      const copyColor = feature(copied, 'P', 1500).color;
      const qColor = feature(copied, 'Q', 1500).color;
      if (record === 'tail') {
        expect(referencedVertexIds(feature(copied, 'P', 1500))).toEqual(expect.arrayContaining([asVertexId('e'), asVertexId('h')]));
        // 末端どうしでは #703 より前から塗り分けられる。集約の隣国も #703 と合わせると塗り分けられる。
        if (!neighborAggregate) expect(copyColor.fillColor).not.toBe(oldColor.fillColor);
      }

      const back = end(reopen(copied), 'P', 1500, null);
      expect(existsIn(back, 'P')).toEqual(['1000-1500']);
      expect(history(back, 'P').series.entries).toEqual([{ ...history(base, 'P').series.entries[0]!, end: null }]);
      // 隣国の番号を共有するための頂点採番は変わり得るが、隣国の色・形・存続期間はその時のまま残る。
      expect(feature(back, 'Q', 1500).color).toEqual(qColor);
      expect(existsIn(back, 'Q')).toEqual(['1500-1700']);
      expect(serialized(reopen(back))).toBe(serialized(back));
    });
});

/** App の［この年に歴史の錨を作成］（usePropertyEditing）と同じ提案・確定。 */
function createAnchorHere(root: DomainRoot, year: number): DomainRoot {
  const time = Y(year);
  const result = createLiveEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.CreateAnchor)
    .startProcess(createEditProposal(asFeatureId('P'), time, { feature: feature(root, 'P', year), vertices: [] }));
  if (result.status !== PROCESS_STATUS.Committed) throw Error(JSON.stringify(result));
  const cmd = maybeComposeAutoRecolor(result.command, root, time);
  const after = cmd.execute(root).state;
  expect(cmd.undo(after).state).toBe(root);
  expect(cmd.redo(root).state).toBe(after);
  quiet(after);
  return after;
}

describe('B994: 自動の色だけと利用者が書いた属性を区別する', () => {
  it('実際に錨を作る操作で生じた明示の終了年も、写しの自動色だけなら戻る', () => {
    const base = colorFixture(false);
    // 1500 年の錨を作る時点では州がまだ存在している。隣国とは同じ境の頂点を引用する。
    const initial = { ...base, histories: base.histories.map((h) => h.featureId !== asFeatureId('A') ? h :
      hist('A', [{ year: 1000, features: [withColor(leafOf('A', ['a', 'e', 'h', 'd'], { parent: 'P' }), manual)],
        vertices: verts([['a', 0, 0], ['e', 10, 0], ['h', 10, 10], ['d', 0, 10]]) }])) };
    const made = createAnchorHere(initial, 1500);
    expect(history(made, 'P').series.entries.map((e) => e.start.year)).toEqual([1000, 1500]);
    const limited = end(made, 'P', 1500, 1600);
    const empty = end(limited, 'A', 1000, 1500);
    expect(existsIn(empty, 'P')).toEqual(['1000-1500']);
    expect(history(empty, 'P').series.entries.at(-1)?.end?.year).toBe(1600);
    const copied = colorExtension(empty);
    expect(feature(copied, 'P', 1500).color.fillColor).not.toBe(feature(empty, 'P', 1499).color.fillColor);
    expect(feature(copied, 'P', 1500).color.fillColor).not.toBe(feature(copied, 'Q', 1500).color.fillColor);
    const back = end(reopen(copied), 'P', 1500, null);
    expect(existsIn(back, 'P')).toEqual(['1000-1500']);
    expect(history(back, 'A')).toEqual(history(empty, 'A'));
    expect(history(back, 'P').series.entries).toEqual([{ ...history(empty, 'P').series.entries[0]!, end: null }]);
  });

  it('自動配色を切っただけでも利用者の欄が変わるので、終わりを解除しても続く', () => {
    const copied = colorExtension(colorFixture(false, false, true, 'tail'));
    const changed = edit(copied, 1500, { autoColorEnabled: false });
    const continued = ensureContinued(changed, 1500);
    expect(feature(continued, 'P', 1899).color.autoColorEnabled).toBe(false);
  });

  it('自動配色に戻して写しと欄が同じになれば、色だけの違いは未編集として戻る', () => {
    const copied = colorExtension(colorFixture(false, false, true, 'tail'));
    const manualChanged = edit(copied, 1500, { autoColorEnabled: false, fillColor: '#f0aa00', selectedColor: '#aabbcc' });
    expect(feature(manualChanged, 'P', 1500).color.autoColorEnabled).toBe(false);
    const restoredAuto = edit(manualChanged, 1500, { autoColorEnabled: true });
    expect(feature(restoredAuto, 'P', 1500).color.autoColorEnabled).toBe(true);
    const back = end(reopen(restoredAuto), 'P', 1500, null);
    expect(existsIn(back, 'P')).toEqual(['1000-1500']);
  });

  it('元から自動配色が無効で、変更していない色は戻すが、選んだ塗り色・選択色は残す', () => {
    const copied = colorExtension(colorFixture(false, false, false, 'tail'));
    expect(feature(copied, 'P', 1500).color).toEqual(feature(copied, 'P', 1499).color);
    expect(existsIn(end(reopen(copied), 'P', 1500, null), 'P')).toEqual(['1000-1500']);
    const changed = edit(copied, 1500, { fillColor: '#f0aa00', selectedColor: '#aabbcc' });
    const back = ensureContinued(changed, 1500);
    expect(feature(back, 'P', 1899).color).toMatchObject({ autoColorEnabled: false, fillColor: '#f0aa00', selectedColor: '#aabbcc' });
  });

  it.each([
    ['塗りの透明度', { fillOpacity: 0.42 }],
    ['選択の透明度', { selectedOpacity: 0.31 }],
    ['境界色', { borderColor: '#aabbcc' }],
    ['パレット', { paletteTheme: '変更したパレット' }],
  ] as const)('%s は自動配色に戻しても利用者の値を残す', (_, values) => {
    const copied = colorExtension(colorFixture(false, false, true, 'tail'));
    const manualChanged = edit(copied, 1500, { autoColorEnabled: false, ...values });
    const restoredAuto = edit(manualChanged, 1500, { autoColorEnabled: true });
    const back = end(reopen(restoredAuto), 'P', 1500, null);
    expect(existsIn(back, 'P')).toEqual(['1000']);
    expect(feature(back, 'P', 1899).color).toMatchObject({ autoColorEnabled: true, ...values });
  });

  it('直轄領の色の印を持つ保存記録は、自動配色の色だけを見て戻さない', () => {
    const before = fixture(undefined, true, true);
    const extra = hist('W', [{ year: 1000, features: [withColor(leafOf('W', ['w1', 'w2', 'w3', 'w4'], { parent: 'U' }), manual)],
      vertices: verts([['w1', 30, 0], ['w2', 40, 0], ['w3', 40, 10], ['w4', 30, 10]]) }]);
    const copied = extend({ ...before, histories: [...before.histories, extra] });
    // 保存形式が持つ直轄領の利用者の色の印を読む例（通常の延長操作がこの印を付けるという意味ではない）。
    const marked = { ...copied, histories: copied.histories.map((h) => h.featureId !== asFeatureId('P') ? h : {
      ...h, series: { entries: h.series.entries.map((e) => e.start.year !== 1500 ? e : {
        ...e, anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot, features: e.anchor.snapshot.features.map((f) => isAreaFeature(f) ? {
          ...f, directDomain: true as const, directDomainColorByUser: true as const,
        } : f) } },
      }) },
    }) };
    const back = end(reopen(marked), 'P', 1500, null);
    expect(existsIn(back, 'P')).toEqual(['1000']);
    expect(feature(back, 'P', 1899)).toMatchObject({ directDomain: true, directDomainColorByUser: true });
  });

  it.each([
    { name: '新しい名' },
    { autoColorEnabled: false, fillColor: '#abc123' },
  ] as const)('自動配色の写しに新しい錨の欄と終了解除を同時保存する %#', (values) => {
    const copied = colorExtension(colorFixture(false, false, true, 'tail'));
    const entry = history(copied, 'P').series.entries.at(-1)!;
    const clear = buildSetEndIntent(asFeatureId('P'), entry.anchor.id, null);
    const attrs = { featureId: asFeatureId('P'), editTime: Y(1650), attributes: { ...valuesFromFeature(feature(copied, 'P', 1650)), ...values } };
    const back = settle(copied, createLiveIntervalBinding({ getRoot: () => copied }).start(...propertySaveSteps([clear], attrs, false)));
    expect(existsIn(back, 'P')).toEqual(['1000']);
    expect(valuesFromFeature(feature(back, 'P', 1899))).toMatchObject(values);
    expect(serialized(reopen(back))).toBe(serialized(back));
  });
});

describe('B994: 日付変更線の同じ位置の表記だけでは写しを変えたことにしない', () => {
  const child = withColor(leafOf('A', ['a','b','c','d'], {parent: 'P'}), manual);
  const base = () => project([
    hist('A', [{year:1000,features:[child],vertices:verts([['a',170,0],['b',180,0],['c',180,10],['d',170,10]])}]),
    hist('P', [{year:1000,features:[withColor(aggOf('P'),manual)],vertices:[]}]),
  ]);
  function replaceSeam(root: DomainRoot, oneTick: boolean): DomainRoot {
    const target=history(root,'P');
    let changed=0;
    const entries=target.series.entries.map(e => {
      if (e.start.year !== 1500) return e;
      const snap=e.anchor.snapshot;
      const vertices=createVertexStore([...snap.vertices.byId.values()].map(v => {
        if (Math.abs(v.coordinate.lon) !== 180 || (oneTick && changed > 0)) return v;
        changed++;
        return createVertex(v.id,{lon:oneTick?179.9999999:-v.coordinate.lon,lat:v.coordinate.lat});
      }));
      return {...e,anchor:{...e.anchor,snapshot:{...snap,vertices}}};
    });
    expect(changed).toBeGreaterThan(0);
    return {...root,histories:root.histories.map(h=>h===target?{...h,series:{entries}}:h)};
  }
  it('同じ東西端の表記のみ変えた写しは、読み直した後でも元の不在へ戻る', () => {
    const absent=end(base(),'A',1000,1500);
    const copied=end(absent,'P',1000,1800);
    const changed=replaceSeam(copied,false);
    expect(serialized(changed)).not.toBe(serialized(copied));
    expect(serialized(end(reopen(changed),'P',1500,null))).toBe(serialized(absent));
  });
  it('1格子分だけ実際に角が動いた写しは残る', () => {
    ensureContinued(replaceSeam(extend(base()),true),1500);
  });
});
