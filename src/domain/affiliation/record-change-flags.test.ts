// 錨が「中身の変わる記録」か、アプリが帳簿のために割っただけの錨か（`recordChangeFlags`。B218・B246）。
//
// 結合のダイアログの後の年の錨の一覧と確定（`merge/later-anchors.ts`）、「この年で終了する」の予告が
// 同じ見分け方を使う。取り違えると、一覧と予告が誰も書いていない年を言う。
//
//   npx vitest run src/domain/affiliation/record-change-flags.test.ts

import { describe, expect, it } from 'vitest';

import { createAnchorEntry, type AnchorEntry } from '../anchor-series';
import { aggregate, anchorOf, fid, leafTile } from '../deletion/fixtures';
import { withChosenParentId, type Feature } from '../feature';
import type { FeatureHistory } from '../persistence/serialize';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, type Vertex } from '../vertex';
import { asVertexId } from '../ids';

import { recordChangeFlags } from './interval-edit';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

type Rec = readonly [number, number | null, Feature, readonly Vertex[]];

function entries(id: string, records: readonly Rec[]): AnchorEntry[] {
  return records.map(([start, end, feature, vertices]) =>
    createAnchorEntry(anchorOf(`anc-${id}-${String(start)}`, [feature], vertices), Y(start), end === null ? null : Y(end)),
  );
}

function renamed(feature: Feature, name: string): Feature {
  return { ...feature, attributes: { ...feature.attributes, name } };
}

/** 上位領域 `id` が `start`〜`end` に居る系列。 */
function parentHistory(id: string, start: number, end: number | null): FeatureHistory {
  return { featureId: fid(id), series: { entries: entries(id, [[start, end, aggregate(id, ['X']), []]]) } };
}

const x = leafTile('X', 0, 0, 10, 10, 'U');

describe('recordChangeFlags: 中身の変わる記録だけを真にする', () => {
  it('最初の錨・名前を変えた錨は真、中身が同じ写しは偽', () => {
    const es = entries('X', [
      [0, null, x.feature, x.vertices],
      [3300, null, x.feature, x.vertices],
      [3500, null, renamed(x.feature, '後の X'), x.vertices],
    ]);
    expect(recordChangeFlags(es, fid('X'), [parentHistory('U', 0, null)], calendar)).toEqual([true, false, true]);
  });

  it('形のほかの中身だけを見る読み方: 形だけが違う錨は偽、形と名前が違う錨・所属が違う錨は真', () => {
    const wide = leafTile('X', 0, 0, 20, 10, 'U');
    const wider = leafTile('X', 0, 0, 30, 10, 'U');
    const es = entries('X', [
      [0, null, x.feature, x.vertices],
      [3300, null, wide.feature, wide.vertices],
      [3500, null, renamed(wider.feature, '後の X'), wider.vertices],
      [3700, null, withChosenParentId(renamed(wider.feature, '後の X'), undefined), wider.vertices],
    ]);
    const units = [parentHistory('U', 0, null)];
    expect(recordChangeFlags(es, fid('X'), units, calendar)).toEqual([true, true, true, true]);
    expect(recordChangeFlags(es, fid('X'), units, calendar, true)).toEqual([true, false, true, true]);
  });

  it('下位領域が抜けた・加わったことだけが違う錨は真。同じ下位領域のまま割られた錨と、一覧の並びだけが違う錨は偽（B261）', () => {
    const es = entries('N', [
      [0, null, aggregate('N', ['P', 'Q']), []],
      [3300, null, aggregate('N', ['P', 'Q']), []],
      [3350, null, aggregate('N', ['Q', 'P']), []],
      [3400, null, aggregate('N', ['P']), []],
      [3450, null, aggregate('N', ['P']), []],
      [3500, null, aggregate('N', ['P', 'Z']), []],
    ]);
    const child = (id: string, start: number, end: number | null): FeatureHistory => {
      const leaf = leafTile(id, 0, 0, 10, 10, 'N');
      return { featureId: fid(id), series: { entries: entries(id, [[start, end, leaf.feature, leaf.vertices]]) } };
    };
    const world = [
      { featureId: fid('N'), series: { entries: es } },
      child('P', 0, null),
      child('Q', 0, 3400),
      child('Z', 3500, null),
    ];
    expect(recordChangeFlags(es, fid('N'), world, calendar)).toEqual([true, false, false, true, false, true]);
  });

  it('形のほかの中身だけを見る読み方では、下位領域の出入りだけが違う錨は偽（合体の結果地物も下位領域の出入りを引き継ぐ）', () => {
    const es = entries('N', [
      [0, null, aggregate('N', ['P', 'Q']), []],
      [3400, null, aggregate('N', ['P']), []],
      [3500, null, renamed(aggregate('N', ['P', 'Z']), '後の N'), []],
    ]);
    expect(recordChangeFlags(es, fid('N'), [], calendar, true)).toEqual([true, false, true]);
  });

  it('頂点の id だけが違い、座標が同じ錨は偽。座標が動いた錨は真', () => {
    const swapped = x.vertices.map((v, i) => createVertex(asVertexId(`w-${String(i)}`), v.coordinate));
    const swappedFeature: Feature =
      x.feature.kind === 'leaf'
        ? {
            ...x.feature,
            shape: { rings: x.feature.shape.rings.map((r) => ({ ...r, vertexIds: swapped.map((v) => v.id) })) },
          }
        : x.feature;
    const moved = x.vertices.map((v, i) =>
      i === 0 ? createVertex(v.id, { lon: v.coordinate.lon + 1, lat: v.coordinate.lat }) : v,
    );
    const es = entries('X', [
      [0, null, x.feature, x.vertices],
      [3300, null, swappedFeature, swapped],
      [3500, null, x.feature, moved],
    ]);
    expect(recordChangeFlags(es, fid('X'), [parentHistory('U', 0, null)], calendar)).toEqual([true, false, true]);
  });

  it('同じ点の体の書き方だけが違う錨（経度 180 と -180・末尾の桁）は偽。1 目盛り動いた錨は真', () => {
    // 分割・結合は、後ろの錨へ頂点の名前だけを替えて引き継ぎ、記録の体を残す。確定の年の体は畳んで目盛りに揃えるので、
    // 動かしていない頂点の体が錨のあいだで書き方だけ違う形になる（開発ガイド §5.107）。
    const seam = leafTile('X', 170, 0, 10, 10 + 1.13, 'U');
    const rewritten = (lon: number, lat: number): Vertex[] =>
      seam.vertices.map((v) =>
        v.coordinate.lon === 180 && v.coordinate.lat !== 0 ? createVertex(v.id, { lon, lat }) : v,
      );
    expect(10 + 1.13).not.toBe(11.13);
    const es = entries('X', [
      [0, null, seam.feature, seam.vertices],
      [3300, null, seam.feature, rewritten(-180, 10 + 1.13)],
      [3400, null, seam.feature, rewritten(180, 11.13)],
      [3500, null, seam.feature, rewritten(180, 11.1300001)],
    ]);
    expect(recordChangeFlags(es, fid('X'), [parentHistory('U', 0, null)], calendar)).toEqual([true, false, false, true]);
  });

  it('上位領域が居ないので所属を外しただけの錨は偽。上位領域が戻って所属が戻る錨も偽', () => {
    // U は 3300〜3500 年に居ない（時間的飛び地）。X の 3300 年の錨は、そのときにアプリが所属を外して割った錨。
    const u: FeatureHistory = {
      featureId: fid('U'),
      series: { entries: entries('U', [[0, 3300, aggregate('U', ['X']), []], [3500, null, aggregate('U', ['X']), []]]) },
    };
    const top = { ...x.feature };
    delete (top as { parentId?: unknown }).parentId;
    const es = entries('X', [
      [0, null, x.feature, x.vertices],
      [3300, null, top, x.vertices],
      [3500, null, x.feature, x.vertices],
    ]);
    expect(recordChangeFlags(es, fid('X'), [u], calendar)).toEqual([true, false, false]);
  });

  it('上位領域が居るのに最上位になった錨と、利用者が最上位にした印のある錨は真', () => {
    const top = { ...x.feature };
    delete (top as { parentId?: unknown }).parentId;
    const byUser = withChosenParentId(x.feature, undefined);
    const es = entries('X', [
      [0, null, x.feature, x.vertices],
      [3300, null, top, x.vertices],
    ]);
    expect(recordChangeFlags(es, fid('X'), [parentHistory('U', 0, null)], calendar)).toEqual([true, true]);
    const gone = parentHistory('U', 0, 3300);
    const marked = entries('X', [
      [0, null, x.feature, x.vertices],
      [3300, null, byUser, x.vertices],
    ]);
    expect(recordChangeFlags(marked, fid('X'), [gone], calendar)).toEqual([true, true]);
  });

  it('時間的飛び地の後の錨は、中身が同じでも真', () => {
    const es = entries('X', [
      [0, 3300, x.feature, x.vertices],
      [3500, null, x.feature, x.vertices],
    ]);
    expect(recordChangeFlags(es, fid('X'), [parentHistory('U', 0, null)], calendar)).toEqual([true, true]);
  });

  it('地物の載っていない錨（形を無くした年の、中身の無い錨）は偽。その後にまた載る錨は、中身が前と同じでも真（B287）', () => {
    const empty = createAnchorEntry(anchorOf('anc-X-3000', [], []), Y(3000), null);
    const [first] = entries('X', [[0, null, x.feature, x.vertices]]);
    const [again] = entries('X', [[3500, null, x.feature, x.vertices]]);
    const units = [parentHistory('U', 0, null)];
    expect(recordChangeFlags([first!, empty], fid('X'), units, calendar)).toEqual([true, false]);
    expect(recordChangeFlags([first!, empty, again!], fid('X'), units, calendar)).toEqual([true, false, true]);
  });
});
