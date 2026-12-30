// 隣り合う錨の差分（実装計画 増分 2 の中身 4・5 / 設計書 §C.6・§N-15）。
//
// 受け入れ条件: 錨表の行に「その年に何が変わったか」が出る（現状分析 N-45）。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry, type AnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  createAggregateFeature,
  createLeafFeature,
  createPointFeature,
  withAttributes,
  withChosenParentId,
  withColor,
  withDetailDocument,
  withKindLabel,
  withParentId,
  withReferenceName,
  type Feature, type LeafFeature,
} from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import {
  ANCHOR_CHANGE,
  ANCHOR_DIFF_STRINGS,
  anchorRowsOf,
  changeSentence,
  changesBetween,
  diffSentence,
  shapeChanged,
  userChangesBetween,
} from './anchor-diff';

const color = createColorInfo(true, '#111111', '#222222', '#333333');
const child = asFeatureId('child');
const sibling = asFeatureId('sibling');
const parent = asFeatureId('parent');
const v1 = asVertexId('v1');
const v2 = asVertexId('v2');
const v3 = asVertexId('v3');

function pointNamed(name: string): Feature {
  return createPointFeature(child, createBasicAttributes(name, 0, 9999), color, v1);
}

/** {@link pointNamed} の面情報の形（上位領域を持てる）。 */
function areaNamed(name: string): LeafFeature {
  return createLeafFeature(child, createBasicAttributes(name, 0, 9999), color, createShape([createTerritoryRing(asRingId('r'), [v1, v2, v3])]));
}

function siblingFeature(): Feature {
  return createPointFeature(sibling, createBasicAttributes('隣の州', 0, 9999), color, v2);
}

function parentFeature(): Feature {
  return createPointFeature(parent, createBasicAttributes('デーレ共和国', 0, 9999), color, v3);
}

function entryAt(year: number, features: readonly Feature[], coords?: Record<string, number>) {
  const vertices = createVertexStore([
    createVertex(v1, { lon: coords?.['v1'] ?? 0, lat: 0 }),
    createVertex(v2, { lon: 10, lat: 0 }),
    createVertex(v3, { lon: 20, lat: 0 }),
  ]);
  return createAnchorEntry(
    createAnchor(asAnchorId(`a${String(year)}`), createAnchorSnapshot(features, vertices)),
    timePointYear(year),
    null,
  );
}

/**
 * 親の名前を取得する関数。**前と後で別**（B4 / GPT#11）。ここでは同じ表を両方に渡すが、別々に
 * 渡せることを型で固定しておく。
 */
const nameOfIn = (id: ReturnType<typeof asFeatureId>): string =>
  id === parent ? 'デーレ共和国' : '別の地物';
const nameOf = { before: nameOfIn, after: nameOfIn };

describe('userChangesBetween — 利用者が書いた変化だけ（終了で歴史の錨を削除する前の確認）', () => {
  const kinds = (before: Feature, after: Feature, drawn = false) =>
    userChangesBetween(entryAt(0, [before]), entryAt(1000, [after]), child, nameOf, () => drawn).map((c) => c.kind);
  const base = areaNamed('州');
  const manual = createColorInfo(false, '#111111', '#222222', '#333333');
  /** 直轄領の記録。`marks` は利用者が付けた印。 */
  const directDomain = (name: string, fill: string, marks: { readonly name?: true; readonly color?: true } = {}): LeafFeature =>
    createLeafFeature(child, createBasicAttributes(name, 0, 9999), { ...manual, fillColor: fill }, createShape([
      createTerritoryRing(asRingId('r'), [v1, v2, v3]),
    ]), {
      parentId: parent,
      directDomain: true,
      ...(marks.name === undefined ? {} : { directDomainNamedByUser: true as const }),
      ...(marks.color === undefined ? {} : { directDomainColorByUser: true as const }),
    });

  it('名前・種別ラベル・参照名・所属・作業メモの変化を言う', () => {
    expect(kinds(base, areaNamed('新しい州'))).toEqual([ANCHOR_CHANGE.Name]);
    expect(kinds(base, withKindLabel(base, '王国'))).toEqual([ANCHOR_CHANGE.KindLabel]);
    expect(kinds(base, withReferenceName(base, '参照'))).toEqual([ANCHOR_CHANGE.ReferenceName]);
    expect(kinds(base, withParentId(base, parent))).toEqual([ANCHOR_CHANGE.Parent]);
    expect(kinds(base, withDetailDocument(base, '遷都した'))).toEqual([ANCHOR_CHANGE.DetailDocument]);
  });

  it('上位領域が無いままでも、［最上位へ］を指定した歴史の錨は言い、指定の無い歴史の錨は言わない', () => {
    const chosen = withChosenParentId(base, undefined);
    expect(kinds(base, chosen)).toEqual([ANCHOR_CHANGE.TopLevelChosen]);
    expect(diffSentence(entryAt(0, [base]), entryAt(1000, [chosen]), child)).toBe('上位領域の指定: 最上位');
    expect(kinds(base, base)).toEqual([]);
    expect(kinds(chosen, chosen)).toEqual([]);
    // 上位領域から外したときは、上位領域の変更として 1 度だけ言う。印が無くても同じ。
    const under = withParentId(base, parent);
    expect(kinds(under, chosen)).toEqual([ANCHOR_CHANGE.Parent]);
    expect(kinds(under, base)).toEqual([ANCHOR_CHANGE.Parent]);
  });

  it('手で指定した色は言い、自動配色が塗り替えた色は言わない', () => {
    expect(kinds(withColor(base, manual), withColor(base, { ...manual, fillColor: '#abcdef' }))).toEqual([ANCHOR_CHANGE.Style]);
    expect(kinds(base, withColor(base, { ...manual, fillColor: '#abcdef' }))).toEqual([ANCHOR_CHANGE.Style]);
    expect(kinds(base, withColor(base, { ...color, fillColor: '#abcdef', selectedColor: '#fedcba' }))).toEqual([]);
    expect(kinds(base, withColor(base, { ...color, borderColor: '#abcdef' }))).toEqual([ANCHOR_CHANGE.Style]);
  });

  it('直轄領の名前と色は、利用者が付けたものだけを言う', () => {
    const before = directDomain('国 直轄領', '#111111');
    expect(kinds(before, directDomain('新しい国 直轄領', '#abcdef'))).toEqual([]);
    expect(kinds(before, directDomain('王領', '#abcdef', { name: true }))).toEqual([ANCHOR_CHANGE.Name]);
    expect(kinds(before, directDomain('新しい国 直轄領', '#abcdef', { color: true }))).toEqual([ANCHOR_CHANGE.Style]);
    // 自分で付けた名前・色を、上位領域に合わせた値へ戻した記録も、利用者が書いた変化。
    expect(kinds(directDomain('御料地', '#111111', { name: true }), before)).toEqual([ANCHOR_CHANGE.Name]);
    expect(kinds(directDomain('国 直轄領', '#abcdef', { color: true }), before)).toEqual([ANCHOR_CHANGE.Style]);
  });

  it('末端地物と集約地物が入れ替わっただけなら言わず、延ばした期間の形を直してあれば言う', () => {
    const face = directDomain('国', '#111111');
    const country = createAggregateFeature(child, face.attributes, face.color, { parentId: parent });
    const leaf = createLeafFeature(child, face.attributes, face.color, createShape([createTerritoryRing(asRingId('r'), [v1, v2, v3])]), { parentId: parent });
    expect(kinds(leaf, country)).toEqual([]);
    expect(kinds(country, leaf)).toEqual([]);
    expect(kinds(country, leaf, true)).toEqual([ANCHOR_CHANGE.Shape]);
  });
});

describe('changesBetween — その地物に何が起きたか', () => {
  it('最初の錨は「ここから記録が始まる」', () => {
    const changes = changesBetween(null, entryAt(0, [pointNamed('アアウェン州')]), child, nameOf);
    expect(changes.map((c) => c.kind)).toEqual([ANCHOR_CHANGE.Appeared]);
  });

  it('名前が変わったことを、前後の値つきで出す', () => {
    const before = entryAt(0, [pointNamed('アアウェン州')]);
    const after = entryAt(1200, [pointNamed('北アアウェン州')]);
    const changes = changesBetween(before, after, child, nameOf);
    expect(changes).toEqual([
      { kind: ANCHOR_CHANGE.Name, before: 'アアウェン州', after: '北アアウェン州' },
    ]);
  });

  it('種別ラベルの付け外しも変化として拾う（空文字と未設定を同じ扱いにする）', () => {
    const before = entryAt(0, [pointNamed('アアウェン州')]);
    const after = entryAt(1200, [withKindLabel(pointNamed('アアウェン州'), '州')]);
    expect(changesBetween(before, after, child, nameOf).map((c) => c.kind)).toEqual([
      ANCHOR_CHANGE.KindLabel,
    ]);
    // 逆向き（外した）も拾う。
    expect(changesBetween(after, before, child, nameOf).map((c) => c.kind)).toEqual([
      ANCHOR_CHANGE.KindLabel,
    ]);
  });

  it('参照名の付け外しも、前後の値つきで拾う（FR-98）', () => {
    const before = entryAt(0, [pointNamed('アアウェン州')]);
    const after = entryAt(1200, [withReferenceName(pointNamed('アアウェン州'), '出界百科: 州')]);
    const changes = changesBetween(before, after, child, nameOf);
    expect(changes).toEqual([
      { kind: ANCHOR_CHANGE.ReferenceName, before: null, after: '出界百科: 州' },
    ]);
    expect(changeSentence(changes[0]!)).toBe(
      ANCHOR_DIFF_STRINGS.referenceName(null, '出界百科: 州'),
    );
    expect(changesBetween(after, before, child, nameOf).map((c) => c.kind)).toEqual([
      ANCHOR_CHANGE.ReferenceName,
    ]);
  });

  it('親が変わったことを、名前へ写して出す（内部 id を画面に出さない）', () => {
    const before = entryAt(0, [areaNamed('南ケナ州'), parentFeature()]);
    const after = entryAt(1200, [
      withParentId(areaNamed('南ケナ州'), parent),
      parentFeature(),
    ]);
    const changes = changesBetween(before, after, child, nameOf);
    expect(changes).toEqual([
      { kind: ANCHOR_CHANGE.Parent, before: null, after: 'デーレ共和国' },
    ]);
    expect(changes[0]?.after).not.toContain('parent');
  });

  it('形が変わったことを拾う（同じ頂点 id でも座標が動けば変化）', () => {
    const before = entryAt(0, [pointNamed('アアウェン州')], { v1: 0 });
    const after = entryAt(1200, [pointNamed('アアウェン州')], { v1: 5 });
    expect(changesBetween(before, after, child, nameOf).map((c) => c.kind)).toEqual([
      ANCHOR_CHANGE.Shape,
    ]);
  });

  it('居なくなったことを拾う', () => {
    const before = entryAt(0, [pointNamed('アアウェン州'), siblingFeature()]);
    const after = entryAt(1200, [siblingFeature()]);
    expect(changesBetween(before, after, child, nameOf).map((c) => c.kind)).toEqual([
      ANCHOR_CHANGE.Disappeared,
    ]);
  });

  it('何も変わっていなければ空（＝その錨はこの地物に関わらない）', () => {
    const before = entryAt(0, [pointNamed('アアウェン州')]);
    const after = entryAt(1200, [pointNamed('アアウェン州')]);
    expect(changesBetween(before, after, child, nameOf)).toEqual([]);
  });

  it('**兄弟だけが変わった錨は、この地物に関わらない**（他人の変化を混ぜない、裁定 §N-15）', () => {
    const before = entryAt(0, [pointNamed('アアウェン州'), siblingFeature()]);
    const after = entryAt(1200, [
      pointNamed('アアウェン州'),
      withAttributes(siblingFeature(), createBasicAttributes('改名した隣', 0, 9999)),
    ]);
    expect(changesBetween(before, after, child, nameOf)).toEqual([]);
  });
});

describe('shapeChanged', () => {
  it('頂点の本数が違えば変化', () => {
    const a = createLeafFeature(
      child,
      createBasicAttributes('面', 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId('r1'), [v1, v2, v3])]),
    );
    const b = createLeafFeature(
      child,
      createBasicAttributes('面', 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId('r1'), [v1, v2])]),
    );
    const snap = createAnchorSnapshot([], createVertexStore([]));
    expect(shapeChanged(a, snap, b, snap)).toBe(true);
  });

  it('同じ id・同じ座標なら変化なし', () => {
    const f = pointNamed('同じ');
    const snap = createAnchorSnapshot([], createVertexStore([createVertex(v1, { lon: 1, lat: 2 })]));
    expect(shapeChanged(f, snap, f, snap)).toBe(false);
  });

  // 記録の中の同じ点は、表記が 2 通り・末尾の桁が 2 通りある（開発ガイド §5.107）。体の書き方だけが違う錨に
  // 「形が変わった」と表示しない。
  const snapOf = (lon: number, lat: number) =>
    createAnchorSnapshot([], createVertexStore([createVertex(v1, { lon, lat })]));

  it('同じ点の別の表記（経度 180 と -180）は変化なし', () => {
    const f = pointNamed('同じ');
    expect(shapeChanged(f, snapOf(180, 2), f, snapOf(-180, 2))).toBe(false);
  });

  it('同じ点の末尾の桁だけ違う体（目盛りの外と目盛りの上）は変化なし', () => {
    const f = pointNamed('同じ');
    expect(10 + 1.13).not.toBe(11.13);
    expect(shapeChanged(f, snapOf(22.71, 10 + 1.13), f, snapOf(22.71, 11.13))).toBe(false);
  });

  it('1 目盛り動いた頂点は変化', () => {
    const f = pointNamed('同じ');
    expect(shapeChanged(f, snapOf(180, 2), f, snapOf(-179.9999999, 2))).toBe(true);
    expect(shapeChanged(f, snapOf(22.71, 11.13), f, snapOf(22.71, 11.1300001))).toBe(true);
  });
});

describe('diffSentence — 行に添える日本語', () => {
  it('値を変えずに作った錨には、そのための文が出る（Ctrl+K / B1）', () => {
    // 比べる語彙が保存の対象と同じ広さになったので、ここに残るのは本当に「値を変えずに作った錨」
    // だけである。「変化はありません」では何を記録したのか分からないので、記録したことそのものを
    // 表示する。
    const before = entryAt(0, [pointNamed('A')]);
    const after = entryAt(1200, [pointNamed('A')]);
    expect(diffSentence(before, after, child, nameOf)).toBe(ANCHOR_DIFF_STRINGS.noChange('この年'));
    expect(ANCHOR_DIFF_STRINGS.noChange('この年')).toContain('同じ状態が継続する');
  });

  it('複数の変化は 1 行に並べる', () => {
    const before = entryAt(0, [areaNamed('A'), parentFeature()]);
    const after = entryAt(1200, [
      withParentId(withKindLabel(areaNamed('B'), '州'), parent),
      parentFeature(),
    ]);
    const sentence = diffSentence(before, after, child, nameOf);
    expect(sentence).toContain('名前の変更');
    expect(sentence).toContain('種別の変更');
    expect(sentence).toContain('上位領域の変更');
    expect(sentence).toContain(ANCHOR_DIFF_STRINGS.separator);
  });

  it('内部の識別子が文に混ざらない（U-1）', () => {
    const before = entryAt(0, [pointNamed('A')]);
    const after = entryAt(1200, [pointNamed('B')]);
    expect(diffSentence(before, after, child, nameOf)).not.toMatch(/child|a1200/);
  });
});

// 増分 2 の手直し B1 — 比較する項目は「保存の対象」と同じ広さでなければならない（バグ狩り #1 /
// GPT#3 / 設計 B4）。旧版は見た目・詳細文書・リング構成を見ていなかったので、それだけを直して作った
// 錨が子の錨表から消え、行の表示内容も誤っていた。
describe('changesBetween — 保存の対象を全部見る（B1）', () => {
  it('見た目だけを直した錨も変化として拾う', () => {
    const recolored = withColor(
      pointNamed('アアウェン州'),
      createColorInfo(true, '#ff0000', '#222222', '#333333'),
    );
    const before = entryAt(0, [pointNamed('アアウェン州')]);
    const after = entryAt(1200, [recolored]);
    expect(changesBetween(before, after, child, nameOf).map((c) => c.kind)).toEqual([
      ANCHOR_CHANGE.Style,
    ]);
    expect(diffSentence(before, after, child, nameOf)).toBe(ANCHOR_DIFF_STRINGS.style);
  });

  it('不透明度・パレット・自動配色の違いも見た目の変化である', () => {
    const base = pointNamed('A');
    const cases = [
      createColorInfo(true, '#111111', '#222222', '#333333', 'default', 0.5, 1),
      createColorInfo(true, '#111111', '#222222', '#333333', 'default', 1, 0.5),
      createColorInfo(true, '#111111', '#222222', '#333333', 'muted'),
      createColorInfo(false, '#111111', '#222222', '#333333'),
    ];
    for (const c of cases) {
      const after = entryAt(1200, [withColor(base, c)]);
      expect(changesBetween(entryAt(0, [base]), after, child, nameOf).map((x) => x.kind)).toEqual([
        ANCHOR_CHANGE.Style,
      ]);
    }
  });

  it('詳細文書だけを直した錨も変化として拾う', () => {
    const before = entryAt(0, [pointNamed('A')]);
    const after = entryAt(1200, [withDetailDocument(pointNamed('A'), '本文')]);
    expect(changesBetween(before, after, child, nameOf).map((c) => c.kind)).toEqual([
      ANCHOR_CHANGE.DetailDocument,
    ]);
    expect(diffSentence(before, after, child, nameOf)).toBe(ANCHOR_DIFF_STRINGS.detailDocument);
  });

  it('リングの構成だけが変わった形も拾う（同じ頂点でも別の環に組み替えた）', () => {
    const snap = createAnchorSnapshot([], createVertexStore([]));
    const oneRing = createLeafFeature(
      child,
      createBasicAttributes('面', 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId('r1'), [v1, v2, v3])]),
    );
    // 同じ 3 頂点を、別の ID の環へ入れ替える（参照している頂点 id の平らな並びは同じ）。
    const renamedRing = createLeafFeature(
      child,
      createBasicAttributes('面', 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId('r2'), [v1, v2, v3])]),
    );
    expect(shapeChanged(oneRing, snap, renamedRing, snap)).toBe(true);
  });

  it('地物の種類が変わったら形の変化として拾う', () => {
    const snap = createAnchorSnapshot([], createVertexStore([]));
    const point = pointNamed('A');
    const leaf = createLeafFeature(
      child,
      createBasicAttributes('A', 0, 9999),
      color,
      createShape([createTerritoryRing(asRingId('r1'), [v1])]),
    );
    expect(shapeChanged(point, snap, leaf, snap)).toBe(true);
  });
});

// 増分 2 の手直し B4 — 親の名前は前後で別の口から引く（GPT#11）。
describe('changesBetween — 親の名前は前後で別の口から引く（B4）', () => {
  it('旧親の名前は前の錨から、新親の名前は後の錨から引く', () => {
    const oldParent = asFeatureId('oldParent');
    const before = entryAt(0, [withParentId(areaNamed('州'), oldParent)]);
    const after = entryAt(1200, [withParentId(areaNamed('州'), parent)]);
    const changes = changesBetween(before, after, child, {
      before: (id) => (id === oldParent ? '古い親' : '（前の錨には居ない）'),
      after: (id) => (id === parent ? '新しい親' : '（後の錨には居ない）'),
    });
    expect(changes).toEqual([
      { kind: ANCHOR_CHANGE.Parent, before: '古い親', after: '新しい親' },
    ]);
  });
});

// 増分 2 の手直し B2 — 「前の錨」の決め方は 1 か所しかない。
describe('anchorRowsOf — 前の錨を 1 か所で決める（B2）', () => {
  const entries: readonly AnchorEntry[] = [
    entryAt(0, [pointNamed('A')]),
    entryAt(1200, [pointNamed('A')]),
    entryAt(2000, [pointNamed('B')]),
  ];

  it('全件が並びのまま並び、それぞれの前は系列の隣の錨（先頭の前は null）', () => {
    const rows = anchorRowsOf(entries);
    expect(rows.map((r) => r.entry.start.year)).toEqual([0, 1200, 2000]);
    expect(rows.map((r) => r.previous?.start.year ?? null)).toEqual([null, 0, 1200]);
  });
});

describe('輪の種類', () => {
  it('頂点が同じでも、普通の輪が世界を一周する輪に変われば、形が変わったと読む', () => {
    const leaf = (side?: 'north') => createLeafFeature(child, createBasicAttributes('州', 0, 9999), color,
      createShape([createTerritoryRing(asRingId('r'), [v1, v2, v3], undefined, side)]));
    const changed = (before: Feature, after: Feature) =>
      changesBetween(entryAt(0, [before]), entryAt(1, [after]), child, nameOf).some((change) => change.kind === ANCHOR_CHANGE.Shape);
    expect(changed(leaf('north'), leaf('north'))).toBe(false);
    expect(changed(leaf(), leaf('north'))).toBe(true);
  });
});
