/**
 * 上位領域の開始より前の年へ直轄領を続ける処理（B561）と、直轄領が存在しない年の扱いの境界を固定する。
 *
 * 材料はどれも、州 C・直轄領 DD・上位領域 P を横に並べた形。P の開始を前へ動かす編集と、
 * DD 自身の開始・錨の削除で、写してよい直轄領と写してはいけない記録を見分ける。
 */
import { describe, expect, it } from 'vitest';

import { changeStart, deleteAnchor } from '../anchor-series';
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
  return { anchor: anchorOf(`anchor-${id}-${year}`, features, vertices), start: y(year), end: end === null ? null : y(end), secondary: false };
}

function directTile(id: string, x: number, parentId: string, shareWith: Parameters<typeof leafTile>[6] = []) {
  const tile = leafTile(id, x, 0, 10, 10, parentId, shareWith);
  if (tile.feature.kind !== 'leaf') throw new Error('leaf');
  const feature: Feature = { ...tile.feature, directDomain: true };
  return { feature, vertices: tile.vertices };
}

/** `id` の歴史の錨ごとの「開始年〜終了年:指している上位領域:種類」。 */
function recordsOf(histories: readonly FeatureHistory[], id: string): string[] {
  const own = histories.find((h) => h.featureId === fid(id));
  return (own?.series.entries ?? []).map((entry) => {
    const self = entry.anchor.snapshot.features.find((f) => f.id === fid(id));
    const kind = self === undefined ? '無し' : isDirectDomainLeaf(self) ? '直轄領' : self.kind === 'aggregate' ? '集約' : '末端';
    return `${entry.start.year}〜${entry.end === null ? '' : entry.end.year}:${self?.parentId === undefined ? '最上位' : String(self.parentId)}:${kind}`;
  });
}

function anchorStartingAt(histories: readonly FeatureHistory[], id: string, year: number) {
  const entry = histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${year} 年の錨が無い`);
  return entry.anchor.id;
}

function edit(histories: readonly FeatureHistory[], id: string, op: Parameters<typeof editFeatureInterval>[2]): readonly FeatureHistory[] {
  const result = editFeatureInterval(histories, fid(id), op, calendar);
  if (!result.ok) throw new Error(JSON.stringify(result.reason));
  return result.histories;
}

function featureAt(histories: readonly FeatureHistory[], id: string, year: number): Feature | undefined {
  return existingSliceAt(histories, y(year), calendar).features.find((f) => f.id === fid(id));
}

describe('editFeatureInterval — 上位領域の開始より前への直轄領の継続', () => {
  it('元の開始年に通常の子も始まっていても、直轄領だけを前へ続ける', () => {
    // C は 900 年から P の下にあり、DD（直轄領）と E（通常の子）はどちらも P の元の開始年 1000
    // 年から始まる。P の開始年を 900 年へ動かすと、写す相手は DD だけに決まる。E を写す相手に
    // 数えると相手が 2 件になって DD が続かなくなる。
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const dd = directTile('DD', 10, 'P', [c]);
    const e = leafTile('E', 20, 0, 10, 10, 'P', [dd]);
    const before: readonly FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entryOf('P', 1000, [aggregate('P')], [])] } },
      { featureId: fid('C'), series: { entries: [entryOf('C', 900, [c.feature], c.vertices)] } },
      { featureId: fid('DD'), series: { entries: [entryOf('DD', 1000, [dd.feature], dd.vertices)] } },
      { featureId: fid('E'), series: { entries: [entryOf('E', 1000, [e.feature], e.vertices)] } },
    ];
    const ddAnchor = anchorStartingAt(before, 'DD', 1000);
    const after = edit(before, 'P', (series) => changeStart(series, anchorStartingAt(before, 'P', 1000), y(900), calendar));
    expect(recordsOf(after, 'DD')).toEqual(['900〜:P:直轄領']);
    expect(anchorStartingAt(after, 'DD', 900)).toBe(ddAnchor);
    expect(recordsOf(after, 'E')).toEqual(['1000〜:P:末端']);
    expect(after.find((h) => h.featureId === fid('C'))).toBe(before.find((h) => h.featureId === fid('C')));
    expect(featureAt(after, 'DD', 950)?.parentId).toBe(fid('P'));
    expect(isDirectDomainLeaf(featureAt(after, 'DD', 950)!)).toBe(true);
  });
});

describe('editFeatureInterval — 直轄領が存在しない年への編集', () => {
  it('上位領域がまだ始まっていない年へ直轄領の開始を動かすと、その年は通常の地物として存在する', () => {
    // P は 1000 年から。DD は 0 年から P を指す直轄領で、1000 年より前は存在しない。DD の開始年を
    // 50 年へ動かすと、50〜1000 年は最上位の通常の地物として表示され、1000 年からは直轄領に戻る。
    // 所属を指したままにすると地図から消えたままになる。
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const dd = directTile('DD', 10, 'P', [c]);
    const before: readonly FeatureHistory[] = [
      { featureId: fid('P'), series: { entries: [entryOf('P', 1000, [aggregate('P')], [])] } },
      { featureId: fid('C'), series: { entries: [entryOf('C', 1000, [c.feature], c.vertices)] } },
      { featureId: fid('DD'), series: { entries: [entryOf('DD', 0, [dd.feature], dd.vertices)] } },
    ];
    const after = edit(before, 'DD', (series) => changeStart(series, anchorStartingAt(before, 'DD', 0), y(50), calendar));
    expect(recordsOf(after, 'DD')).toEqual(['50〜:最上位:末端', '1000〜:P:直轄領']);
    const at500 = featureAt(after, 'DD', 500);
    expect(at500?.parentId).toBeUndefined();
    expect(isDirectDomainLeaf(at500!)).toBe(false);
    const at1500 = featureAt(after, 'DD', 1500);
    expect(at1500?.parentId).toBe(fid('P'));
    expect(isDirectDomainLeaf(at1500!)).toBe(true);
  });

  it('上位領域が末端地物として居る年へ直轄領の開始を動かしても、最上位へ外して通さない', () => {
    // P は 0〜100 年が末端地物（C と DD の土地を合わせた面）、100 年から集約地物。DD は 0〜50 年が
    // 通常の地物、50 年から P の直轄領。直轄領の開始年を 25 年へ動かすと、25〜100 年は P が 1 枚の
    // 面として存在する年なので、その年だけ DD を最上位へ外して通してはいけない。P の作り替えで受け
    // 付けられない形は、理由を示して断る。
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const dd = directTile('DD', 10, 'P', [c]);
    const ddPlain = leafTile('DD', 10, 0, 10, 10, undefined, [c]);
    const pLeaf = leafTile('P', 0, 0, 20, 10, undefined, [c, dd]);
    const before: readonly FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: {
          entries: [
            entryOf('P', 0, [pLeaf.feature], pLeaf.vertices, 100),
            entryOf('P', 100, [aggregate('P')], []),
          ],
        },
      },
      { featureId: fid('C'), series: { entries: [entryOf('C', 100, [c.feature], c.vertices)] } },
      {
        featureId: fid('DD'),
        series: {
          entries: [
            entryOf('DD', 0, [ddPlain.feature], ddPlain.vertices, 50),
            entryOf('DD', 50, [dd.feature], dd.vertices),
          ],
        },
      },
    ];
    const result = editFeatureInterval(
      before,
      fid('DD'),
      (series) => changeStart(series, anchorStartingAt(before, 'DD', 50), y(25), calendar),
      calendar,
    );
    expect(result.ok ? 'ok' : result.reason).toEqual({
      code: 'parentLeafWithChildren',
      at: y(25),
      parentId: fid('P'),
      parentName: 'leaf-P',
    });
  });

  it('存在する年の直轄領の錨を消して末端地物の上位領域を指す記録だけ残っても、編集を断らない', () => {
    // DD は 0〜100 年が P（末端地物）を指す直轄領、100 年からは集約地物になった P の直轄領として
    // 存在する。100 年の歴史の錨を消すと残るのは前者だけで、その年は存在しない記録のまま残る。
    // それでも、存在しない区間が空であることを理由に「存在する年が無くなる」として
    // 断ってはいけない。
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const dd = directTile('DD', 10, 'P', [c]);
    const pLeaf = leafTile('P', 0, 0, 20, 10, undefined, [c, dd]);
    const before: readonly FeatureHistory[] = [
      {
        featureId: fid('P'),
        series: {
          entries: [
            entryOf('P', 0, [pLeaf.feature], pLeaf.vertices, 100),
            entryOf('P', 100, [aggregate('P')], []),
          ],
        },
      },
      { featureId: fid('C'), series: { entries: [entryOf('C', 100, [c.feature], c.vertices)] } },
      {
        featureId: fid('DD'),
        series: {
          entries: [
            entryOf('DD', 0, [dd.feature], dd.vertices, 100),
            entryOf('DD', 100, [dd.feature], dd.vertices),
          ],
        },
      },
    ];
    const after = edit(before, 'DD', (series) => deleteAnchor(series, anchorStartingAt(before, 'DD', 100), calendar));
    expect(recordsOf(after, 'DD')).toEqual(['0〜100:P:直轄領']);
    expect(featureAt(after, 'P', 50)?.kind).toBe('leaf');
    expect(featureAt(after, 'DD', 50)).toBeUndefined();
    expect(featureAt(after, 'DD', 150)).toBeUndefined();
  });
});
