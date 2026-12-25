/**
 * 存続期間の編集で記録が延びた年に上位領域が居なくても、所属は指したまま残す（B191 段階 4:
 * 上位領域が居ない年は読む側で最上位と読み、所属を外す歴史の錨は書かない。消した歴史の錨の年に
 * 歴史の錨を作り直さない・記録を 2 本に割らない）。
 *
 * 材料: 国 P は 0〜145 年（P の始まりを変える検査だけ 50 年から）。州 D は 0 年から、州 C は 130 年から P の下。C の記録は
 * 145 年より後も P を指したまま。
 */
import { describe, expect, it } from 'vitest';

import { changeStart, deleteAnchor, setEnd } from '../anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { isDirectDomainLeaf, type Feature } from '../feature';
import { existingSliceAt } from '../hierarchy/existence';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { editFeatureInterval } from './interval-edit';

const calendar = getCalendar('gregorian');
const y = timePointYear;

function entryOf(id: string, year: number, features: readonly Feature[], vertices: Parameters<typeof anchorOf>[2], end: number | null = null) {
  return { anchor: anchorOf(`anchor-${id}-${year}`, features, vertices), start: y(year), end: end === null ? null : y(end) };
}

function material(options: { readonly pStart?: number; readonly underWAt200?: boolean } = {}): readonly FeatureHistory[] {
  const pStart = options.pStart ?? 0;
  const d = leafTile('D', 0, 0, 10, 10, 'P');
  const c = leafTile('C', 10, 0, 10, 10, 'P', [d]);
  const histories: FeatureHistory[] = [
    {
      featureId: fid('P'),
      series: {
        entries: [entryOf('P', pStart, [aggregate('P', ['D'])], []), entryOf('P', 130, [aggregate('P', ['D', 'C'])], [], 145)],
      },
    },
    { featureId: fid('D'), series: { entries: [entryOf('D', pStart, [d.feature], d.vertices)] } },
    { featureId: fid('C'), series: { entries: [entryOf('C', 130, [c.feature], c.vertices)] } },
  ];
  if (options.underWAt200 !== true) return histories;
  const cUnderW = leafTile('C', 10, 0, 10, 10, 'W', [d]);
  return [
    ...histories.slice(0, 2),
    { featureId: fid('C'), series: { entries: [entryOf('C', 130, [c.feature], c.vertices), entryOf('C', 200, [cUnderW.feature], c.vertices)] } },
    { featureId: fid('W'), series: { entries: [entryOf('W', 200, [aggregate('W', ['C'])], [])] } },
  ];
}

/** C の歴史の錨ごとの「開始年〜終了年:指している上位領域」。 */
function recordsOfC(histories: readonly FeatureHistory[]): string[] {
  const own = histories.find((h) => h.featureId === fid('C'));
  return (own?.series.entries ?? []).map((entry) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === fid('C'));
    return `${entry.start.year}〜${entry.end === null ? '' : entry.end.year}:${self?.parentId === undefined ? '最上位' : String(self.parentId)}`;
  });
}

function anchorOfC(histories: readonly FeatureHistory[], year: number) {
  return histories.find((h) => h.featureId === fid('C'))!.series.entries.find((e) => e.start.year === year)!.anchor.id;
}

function edit(histories: readonly FeatureHistory[], op: Parameters<typeof editFeatureInterval>[2]): readonly FeatureHistory[] {
  const result = editFeatureInterval(histories, fid('C'), op, calendar);
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  return result.histories;
}

describe('editFeatureInterval — 延びた年の、前から居ない上位領域を指す所属', () => {
  it('200 年の歴史の錨を消すと、200 年に歴史の錨は残らず、130 年の記録が P を指したまま続く', () => {
    const before = material({ underWAt200: true });
    expect(recordsOfC(before)).toEqual(['130〜:P', '200〜:W']);
    const after = edit(before, (series) => deleteAnchor(series, anchorOfC(before, 200), calendar));
    expect(recordsOfC(after)).toEqual(['130〜:P']);
  });

  it('160 年で終わらせてから終わりを外すと、記録は 160 年で割れずに元の 1 本へ戻る', () => {
    const before = material();
    const ended = edit(before, (series) => setEnd(series, anchorOfC(before, 130), y(160), calendar));
    expect(recordsOfC(ended)).toEqual(['130〜160:P']);
    const reopened = edit(ended, (series) => setEnd(series, anchorOfC(ended, 130), null, calendar));
    expect(recordsOfC(reopened)).toEqual(['130〜:P']);
  });

  it('開始年を P の始まり（50 年）より前の 30 年へ動かしても、所属は指したままで錨は増えない', () => {
    // B191 段階 4: 30〜50 年は P が居ないので最上位と読まれるが、記録は P を指したまま 1 本。
    // 前は 30〜50 年だけ所属を外す錨を割って書いていた。
    const before = material({ pStart: 50 });
    const after = edit(before, (series) => changeStart(series, anchorOfC(before, 130), y(30), calendar));
    expect(recordsOfC(after)).toEqual(['30〜:P']);
  });

  it('直轄領だけ終わりを外して P の終わった後へ延ばすと、記録は直轄領のまま、延ばした区間にふつうの地物として存在する', () => {
    // 所有者の答え（2026-12-23「ア」）: 上位領域が終わった年からは、直轄領もふつうの地物として残る。土地は消えない。
    // 読む側がそう読むので、記録は書き換えない（P の終わりを外せば直轄領に戻る）。
    const d = leafTile('D', 0, 0, 10, 10, 'P');
    const ddTile = leafTile('DD', 10, 0, 10, 10, 'P', [d]);
    if (ddTile.feature.kind !== 'leaf') throw new Error('leaf');
    const dd: Feature = { ...ddTile.feature, directDomain: true };
    const before: readonly FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entryOf('P', 0, [aggregate('P', ['D', 'DD'])], [], 145)] } },
      { featureId: fid('D'), series: { entries: [entryOf('D', 0, [d.feature], d.vertices)] } },
      { featureId: fid('DD'), series: { entries: [entryOf('DD', 0, [dd], ddTile.vertices, 145)] } },
    ];
    const anchorId = before[2]!.series.entries[0]!.anchor.id;
    const result = editFeatureInterval(before, fid('DD'), (series) => setEnd(series, anchorId, null, calendar), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    const records = result.histories
      .find((h) => h.featureId === fid('DD'))!
      .series.entries.map((entry) => {
        const self = entry.anchor.snapshot.features.find((f) => f.id === fid('DD'))!;
        return `${entry.start.year}〜${entry.end === null ? '' : entry.end.year}:${self.parentId === undefined ? '最上位' : String(self.parentId)}:${isDirectDomainLeaf(self) ? '直轄領' : '末端'}`;
      });
    expect(records).toEqual(['0〜:P:直轄領']);
    const at200 = existingSliceAt(result.histories, y(200), calendar).features.find((f) => f.id === fid('DD'));
    expect(at200 !== undefined && !isDirectDomainLeaf(at200) && at200.parentId === undefined).toBe(true);
  });

  it('直轄領を有限の終わりまで延ばすと、不在区間だけ最上位の通常地物になり再登場区間は戻る', () => {
    const d = leafTile('D', 0, 0, 10, 10, 'P');
    const ddTile = leafTile('DD', 10, 0, 10, 10, 'P', [d]);
    if (ddTile.feature.kind !== 'leaf') throw new Error('leaf');
    const dd: Feature = { ...ddTile.feature, directDomain: true };
    const before: readonly FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [
        entryOf('P', 10, [aggregate('P', ['D','DD'])], [], 80),
        entryOf('P', 120, [aggregate('P', ['D'])], [], 180),
      ] } },
      { featureId: fid('D'), series: { entries: [entryOf('D', 10, [d.feature], d.vertices)] } },
      { featureId: fid('DD'), series: { entries: [entryOf('DD', 30, [dd], ddTile.vertices, 80)] } },
    ];
    const result = editFeatureInterval(before, fid('DD'), series =>
      setEnd(series, before[2]!.series.entries[0]!.anchor.id,y(150),calendar), calendar);
    if (!result.ok) throw new Error(JSON.stringify(result.reason));
    for (const [year, parent, direct] of [[79,'P',true],[80,undefined,false],
        [119,undefined,false],[120,'P',true],[149,'P',true]] as const) {
      const found = existingSliceAt(result.histories,y(year),calendar).features.find(f=>f.id===fid('DD'));
      expect(found, String(year)).toBeDefined();
      expect(found?.parentId).toBe(parent);
      expect(isDirectDomainLeaf(found!)).toBe(direct);
      // 元の境界（面積 100、輪の頂点）は持ち越す。
      expect(found?.kind === 'leaf' && dd.kind === 'leaf' && found.shape.rings[0]?.vertexIds).toEqual(dd.kind === 'leaf' && dd.shape.rings[0]?.vertexIds);
    }
    expect(existingSliceAt(result.histories,y(150),calendar).features.find(f=>f.id===fid('DD'))).toBeUndefined();
  });

});
