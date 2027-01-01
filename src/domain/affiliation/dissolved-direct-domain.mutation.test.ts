// 解散の年の直轄領を直した後の記録の見分け（`dissolvedStayAt`）の直接検査。
//
// 国 P は 1000〜1700 年に居て、1900 年に戻る。直轄領 D は 1900 年から P の直轄領の記録を持つ。
// 印の無い記録が解散の年（1700〜1900 年）から始まっていれば「解散の年に直した後の地物」で、
// 直した中身は 1900 年の手前で止まる。印の無い記録が解散より前から途切れずに続いているなら、
// 解散の年に直したものではないので止まらない。途切れていれば、途切れた後の始まりで見る。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import type { Feature } from '../feature';
import { asAnchorId, asVertexId } from '../ids';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import type { SnapMark } from '../snap-mark';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { dissolvedStayAt, editDissolvedAt } from './dissolved-direct-domain';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const y = timePointYear;

function entryOf(id: string, year: number, features: readonly Feature[], vertices: Parameters<typeof anchorOf>[2], end: number | null = null) {
  return { anchor: anchorOf(`anchor-${id}-${year}`, features, vertices), start: y(year), end: end === null ? null : y(end), secondary: false };
}

/**
 * D の印の無い記録を `plain`（開始年〜終了年の並び）で置き、1900 年からは P の直轄領の記録にする。
 * 州 H が P の下にあるので、P は下位領域を持つ年だけ存在する。
 */
function material(plain: readonly (readonly [number, number | null])[]): readonly FeatureHistory[] {
  const h = leafTile('H', 0, 0, 10, 10, 'P');
  const d = leafTile('D', 10, 0, 10, 10, undefined, [h]);
  const ddTile = leafTile('D', 10, 0, 10, 10, 'P', [h]);
  if (ddTile.feature.kind !== 'leaf') throw new Error('leaf');
  const dd: Feature = { ...ddTile.feature, directDomain: true };
  return [
    {
      featureId: fid('P'),
      series: { entries: [entryOf('P', 1000, [aggregate('P')], [], 1700), entryOf('P', 1900, [aggregate('P')], [])] },
    },
    { featureId: fid('H'), series: { entries: [entryOf('H', 1000, [h.feature], h.vertices)] } },
    {
      featureId: fid('D'),
      series: {
        entries: [
          ...plain.map(([start, end]) => entryOf('D', start, [d.feature], d.vertices, end)),
          entryOf('D', 1900, [dd], ddTile.vertices),
        ],
      },
    },
  ];
}

const stayYear = (histories: readonly FeatureHistory[], year: number): number | null | undefined =>
  dissolvedStayAt(histories, fid('D'), y(year), calendar)?.stopsAt?.year;

describe('dissolvedStayAt — 解散の年に直した後の記録の見分け', () => {
  it('印の無い記録が解散の年から始まれば、直轄領に戻る 1900 年で止まる', () => {
    expect(stayYear(material([[1750, 1900]]), 1800)).toBe(1900);
  });

  it('印の無い記録が解散より前から途切れずに続いていれば、止まらない', () => {
    // 1500〜1750 年と 1750〜1900 年は途切れずに続く。始まりは 1500 年で、その年 P は解散していない。
    expect(stayYear(material([[1500, 1750], [1750, 1900]]), 1800)).toBeUndefined();
  });

  it('印の無い記録が途切れていれば、途切れた後の始まりで見る', () => {
    // 1500〜1600 年の記録とは途切れているので、始まりは解散の年の 1750 年。
    expect(stayYear(material([[1500, 1600], [1750, 1900]]), 1800)).toBe(1900);
  });

  it('その年に記録が無ければ、後の年に直轄領の記録があっても答えない', () => {
    expect(stayYear(material([[1750, 1850]]), 1875)).toBeUndefined();
  });
});

// --- editDissolvedAt: 止まる年から先を確定の前のままに戻す ---
//
// D は 1000 年から P の直轄領の記録を持ち、P は 1700 年に終わって 1900 年に戻る。
// 1800 年に D を直す確定を通すと、直した中身は 1900 年の手前までで、1900 年から先は確定の前の記録に戻る。

function editMaterial(options: { readonly tailEnd?: number; readonly withW?: boolean; readonly snapMarks?: readonly SnapMark[] } = {}): DomainProject {
  const h = leafTile('H', 0, 0, 10, 10, 'P');
  const ddTile = leafTile('D', 10, 0, 10, 10, 'P', [h]);
  if (ddTile.feature.kind !== 'leaf') throw new Error('leaf');
  const dd: Feature = { ...ddTile.feature, directDomain: true };
  const histories: FeatureHistory[] = [
    {
      featureId: fid('P'),
      series: { entries: [entryOf('P', 1000, [aggregate('P')], [], 1700), entryOf('P', 1900, [aggregate('P')], [])] },
    },
    { featureId: fid('H'), series: { entries: [entryOf('H', 1000, [h.feature], h.vertices)] } },
    {
      featureId: fid('D'),
      series: {
        entries: [
          entryOf('D', 1000, [dd], ddTile.vertices, 1900),
          entryOf('D', 1900, [dd], ddTile.vertices, options.tailEnd ?? null),
        ],
      },
    },
  ];
  if (options.withW === true) {
    const w = leafTile('W', 20, 0, 10, 10);
    histories.push({ featureId: fid('W'), series: { entries: [entryOf('W', 1000, [w.feature], w.vertices, 1800)] } });
  }
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
    ...(options.snapMarks === undefined ? {} : { snapMarks: options.snapMarks }),
  };
}

function edit(root: DomainProject, commit: (root: DomainProject) => DomainProject): DomainProject {
  return editDissolvedAt(root, fid('D'), y(1800), calendar, commit);
}

/** D の記録の「開始年〜終了年:錨の番号」の並び。 */
function recordsOfD(root: DomainProject): string[] {
  const own = root.histories.find((h) => h.featureId === fid('D'));
  return (own?.series.entries ?? []).map(
    (e) => `${e.start.year}〜${e.end === null ? '' : e.end.year}:${String(e.anchor.id)}`,
  );
}

/** D の 1900 年の記録を書き換える確定。 */
function rewriteTail(change: (entry: FeatureHistory['series']['entries'][number]) => FeatureHistory['series']['entries'][number]) {
  return (root: DomainProject): DomainProject => ({
    ...root,
    histories: root.histories.map((h) =>
      h.featureId === fid('D')
        ? { featureId: h.featureId, series: { entries: h.series.entries.map((e) => (e.start.year >= 1900 ? change(e) : e)) } }
        : h,
    ),
  });
}

const mark = (year: number, from: string, to: string): SnapMark => ({
  at: y(year),
  from: asVertexId(from),
  to: asVertexId(to),
  trackedBefore: null,
});
const marksOf = (root: DomainProject): string[] =>
  (root.snapMarks ?? []).map((m) => `${m.at.year}:${String(m.from)}->${String(m.to)}`);

describe('editDissolvedAt — 止まる年から先の戻し方', () => {
  it('確定が 1900 年の記録を同じ中身のまま置き換えたら、その記録をそのまま残す', () => {
    const after = edit(
      editMaterial(),
      rewriteTail((e) => ({
        ...e,
        anchor: createAnchor(
          asAnchorId('anchor-D-replaced'),
          createAnchorSnapshot([...e.anchor.snapshot.features], e.anchor.snapshot.vertices),
        ),
      })),
    );
    expect(recordsOfD(after).at(-1)).toBe('1900〜:anchor-D-replaced');
  });

  it('確定が 1900 年の記録の開始年を動かしても、1900 年の記録に戻る', () => {
    const after = edit(editMaterial(), rewriteTail((e) => ({ ...e, start: y(1950) })));
    expect(recordsOfD(after).at(-1)).toBe('1900〜:anchor-D-1900');
  });

  it('確定が 1900 年の記録に終わりを打っても、終わりの無い記録に戻る', () => {
    const after = edit(editMaterial(), rewriteTail((e) => ({ ...e, end: y(2000) })));
    expect(recordsOfD(after).at(-1)).toBe('1900〜:anchor-D-1900');
  });

  it('確定が 1900 年の記録の終わりを外しても、終わりのある記録に戻る', () => {
    const after = edit(editMaterial({ tailEnd: 2000 }), rewriteTail((e) => ({ ...e, end: null })));
    expect(recordsOfD(after).at(-1)).toBe('1900〜2000:anchor-D-1900');
  });

  it('確定が 1900 年の記録の終わりを動かしても、元の終わりに戻る', () => {
    const after = edit(editMaterial({ tailEnd: 2000 }), rewriteTail((e) => ({ ...e, end: y(2100) })));
    expect(recordsOfD(after).at(-1)).toBe('1900〜2000:anchor-D-1900');
  });

  it('確定で消えた、1900 年より前にだけ居た地物の空の歴史は残さない', () => {
    const after = edit(editMaterial({ withW: true }), (root) => ({
      ...root,
      histories: root.histories.filter((h) => h.featureId !== fid('W')),
    }));
    expect(after.histories.some((h) => h.featureId === fid('W'))).toBe(false);
  });

  it('確定が 1900 年から先にだけ足した地物の空の歴史は残さない', () => {
    const x = leafTile('X', 20, 0, 10, 10);
    const after = edit(editMaterial(), (root) => ({
      ...root,
      histories: [...root.histories, { featureId: fid('X'), series: { entries: [entryOf('X', 1950, [x.feature], x.vertices)] } }],
    }));
    expect(after.histories.some((h) => h.featureId === fid('X'))).toBe(false);
  });

  it('確定が吸着の書き置きを全部落としたら、書き置きの無いままにする', () => {
    const after = edit(editMaterial({ snapMarks: [mark(1800, 'x', 'y')] }), (root) => ({
      histories: root.histories,
      settings: root.settings,
      baseMap: root.baseMap,
      uiSettings: DEFAULT_UI_SETTINGS,
    }));
    expect(after.snapMarks).toBeUndefined();
  });

  it('頂点の付け替えを戻す書き置きは、止まる年に前からある書き置きより先に置く', () => {
    const after = edit(editMaterial({ snapMarks: [mark(1900, 'x', 'y')] }), (root) => ({
      ...root,
      snapMarks: [mark(1800, 'a', 'b'), ...(root.snapMarks ?? [])],
    }));
    expect(marksOf(after)).toEqual(['1800:a->b', '1900:b->a', '1900:x->y']);
  });

  it('新しく作った番号を続けて付け替えたら、元の番号へ戻す書き置きを 1 つ置く', () => {
    const after = edit(editMaterial(), (root) => ({
      ...root,
      snapMarks: [mark(1800, 'a', 'b'), mark(1850, 'b', 'c')],
    }));
    expect(marksOf(after)).toEqual(['1800:a->b', '1850:b->c', '1900:c->a']);
  });

  it('前から知っている番号へ付け替えて続けて付け替えたら、その番号の角も一緒に元の番号へ戻す', () => {
    // b は 1950 年の書き置きに出る前から知っている番号。1800 年に a を b へ、1850 年に b を c へ付け替えると、
    // 1900 年の手前では a も b も c と呼ばれるので、戻す書き置きは c から b へ（b の角の元の番号）。
    const after = edit(editMaterial({ snapMarks: [mark(1950, 'b', 'z')] }), (root) => ({
      ...root,
      snapMarks: [mark(1800, 'a', 'b'), mark(1850, 'b', 'c'), ...(root.snapMarks ?? [])],
    }));
    expect(marksOf(after)).toEqual(['1800:a->b', '1850:b->c', '1900:c->b', '1950:b->z']);
  });
});
