// U29 — 末端→集約遷移 と 直轄領自動生成の部品 (FR-35 / FR-36 / FR-37)。全て pure domain
// (技術方針 2.13): Electron/React/Canvas 非依存, Vitest 単体実行可。入力状態を破壊更新しない。
//
// 末端地物が下位領域を得たときの変換そのものは、呼び出し側が組み立てる: 所属変更の編集案
// (`affiliation/proposal.ts`) と、年ごとの作り替え (`materialize-over-time.ts`。読み込みの修復・追加の
// 後始末・確定の作り替えが通る)。集約地物の自動消滅 (FR-41) と確定前の階層検証 (U08) も呼び出し側が行う。
// 本 module は、その呼び出し側が使う部品を置く:
//   - 直轄領の生成 (FR-37, `buildDirectDomainForLeaf`): 「元形状 − 下位領域の和」を U06 のラッパ経由で
//     算出し、差分が空 (トレランス内面積ゼロ) でなければ 1 つの直轄領 末端地物を作る。差分が複数片なら
//     1 直轄領の複数領土リング (飛び地)。直轄領を作る所はここ 1 か所 (教訓 5.29)。
//   - 直轄領の形の鍵 (`directDomainShapeKey`): 作る直轄領が年をまたいで同じかを比べる。
//   - 末端→集約遷移 (FR-36, `promoteFeature`): 元末端地物の同一性 (同一 ID) を保ったまま集約地物にする。
//     名称・種別ラベル・属性・色を引き継ぎ、形状属性を破棄する (判別共用体: 集約地物に shape フィールドが
//     存在しないため、型レベルで形状破棄が保証)。

import { withName, type BasicAttributes } from '../attributes';
import {
  commonOptionalOf,
  createAggregateFeature,
  createLeafFeature,
  referencedVertexBodies,
  type AggregateFeature,
  type LeafFeature,
} from '../feature';
import { type GeoMultiPolygon } from '../geometry/index';
import type { Forest } from '../hierarchy/forest';
import { resolveFeatureArea, resolveLeafShape } from '../hierarchy/resolve-shape';
import {
  asFeatureId,
  asRingId,
  asVertexId,
  type FeatureId,
  type RingId,
  type VertexId,
} from '../ids';
import type { Shape } from '../ring';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';
import { leafWorldAreas } from '../world-ring/feature-world-area';
import { resolveWorldArea } from '../world-ring/recorded-shape';
import { subtractWorldLand } from '../world-ring/world-land';
import {
  buildDirectDomainShape,
  builtDirectDomainShapeKey,
  collectLeafShapeVertices,
  directDomainName,
} from './direct-domain';
import { sameLandAcrossSeam, shapeKeepsArea, subtractAcrossSeam } from './subtract-across-seam';
import { periodicUnion } from './periodic-union';
import { anyLeafCircles, buildLandShape, shapeKeepsLand, type Land } from './land';

// ---------------------------------------------------------------------------
// 直轄領生成コア (FR-37) — 所属変更の編集案と年ごとの作り替えの単一真実源 (教訓 5.29)
// ---------------------------------------------------------------------------

/** 直轄領 末端地物の id 採番ポート (頂点・リング・地物; 注入・決定的, NFR 5.8)。 */
export interface DirectDomainMintPorts {
  readonly nextVertexId: () => VertexId;
  readonly nextRingId: () => RingId;
  readonly nextFeatureId: () => FeatureId;
}

/** {@link buildDirectDomainForLeaf} の結果 (判別共用体)。 */
export type DirectDomainForLeafResult =
  | {
      readonly kind: 'domain';
      /** 生成した直轄領 末端地物 (parentId = leaf.id)。 */
      readonly directDomain: LeafFeature;
      /** 直轄領が参照する新規頂点 (呼び出し側が頂点ストアへマージする)。 */
      readonly newVertices: readonly Vertex[];
    }
  | { readonly kind: 'empty' }
  | {
      readonly kind: 'unresolved';
      /**
       * `long-edge`: 打ち直しても経度 180 度以上の辺が残った。
       * `area-mismatch`: 長い辺は無いが、保存して読み直した形の面積が差分の結果と合わない。
       * `world-circling`: 元の形か下位領域が世界を一周する輪を持ち、残りの土地を計算できないか、記録に書けない。
       * どちらも確定すると形が黙って変わるので、呼び出し側は確定を断る（B105）。`diff` は集合演算が
       * 断った場合、`add-up` は 面 = 差分 + 共通部分 が合わない場合（B108。面積の話なので
       * `area-mismatch` と同じ文で断る）。
       */
      readonly stage: 'world-circling' | 'original' | 'children' | 'diff' | 'add-up' | 'build' | 'long-edge' | 'area-mismatch';
    };

/**
 * FR-37 直轄領 materialisation for ONE 末端地物 `leaf` that is `childIds` を獲得したとき。
 * 「元形状 − 下位領域の和」を U06 経由 (seam 整列, 単一真実源) で算出し、非空なら 1 つの
 * 直轄領 末端地物 (parentId = leaf.id, 既定名称「<元名> 直轄領」) と参照する新規頂点を
 * 生成して返す。差分が空 (子が親を完全被覆) なら 'empty' (直轄領不要, 退化ガード)。形状・
 * 差分が U06 で解決できなければ 'unresolved' (段階付き; 呼び出し側が拒否/フォールバック判断)。
 *
 * 所属変更の編集案 (`buildAffiliationProposalForTargets`, 直轄化/自治化) と年ごとの作り替え
 * (`materializeDirectDomainOverTime`) が共有する。純粋。
 *
 * 直轄化の意味論: 獲得下位領域は `leaf` の元形状の内側である必要はない。派生集約面積 =
 * 元形状 ∪ 子の和 (直轄領が元形状を保存し、子が自らの面積を足す)。本関数も呼び出し側も
 * 「派生面積 == 元形状」を強制しない: 下位領域が元形状の外にはみ出せば、集約地物の土地は広がる
 * (所有者の裁定で受け入れた動き。B193)。年ごとの作り替えが作り替えの前後で比べるのは
 * 「元形状 ∪ 子の和」が変わらないこと (組み直しの誤りの守り) で、はみ出しは断らない。
 *
 * `forest` は各 `childIds` が既に `leaf` を親とする状態上で構築されていること (各子の派生
 * 形状が解決できるように; 子の解決は `leaf` 自身の依然存在する形状に依存しない)。
 */
export function buildDirectDomainForLeaf(
  leaf: LeafFeature,
  forest: Forest,
  childIds: readonly FeatureId[],
  vertices: VertexStore,
  ports: DirectDomainMintPorts,
  nameOverride?: string,
  /**
   * 同じ直轄領の前の区間で採番した頂点（`materializeDirectDomainOverTime` が区間を古い順に作るときに渡す）。
   * 元の面・子の頂点より後に、同じ座標に当てる候補にだけ使う（消えた点を辺へ戻す候補には入れない）。区間ごとに
   * 採番し直すと、親の辺と子の辺の交点のような直轄領だけの頂点が年によって別の id になり、前の区間の id へ
   * 吸着した地物や、板で溶接した下位領域と、後の区間で共有が切れる（取り込み後の GPT の審査）。
   */
  earlierMinted: readonly Vertex[] = [],
): DirectDomainForLeafResult {
  // **元の面の頂点 id を座標の一致で引き継ぐ**（B39 の手直し 2 回目 / 検証 2-4。開発ガイドの
  // 「共有する点は 1 つの出どころから」）。分け残しの外周は元の面の外周そのものなので、新しく
  // 採番すると、元の面と境を共有していた隣との共有が黙って切れる（座標は同じなので検査も
  // 何も言わない。あとで隣の境の頂点を動かすと分け残しが付いてこない）。
  // **子との境の頂点も、子の頂点 id を引き継ぐ**（B192。子孫の末端の形が引く頂点を同じ照合に
  // 足す。`collectLeafShapeVertices`）。差分の結果に残る子の角は子の頂点そのものなので、座標の
  // 照合で子の id に当たり、あとで子の角を動かすと分け残しも一緒に動く（FR-30。穴も重なりも
  // 出ない。B152・B194）。元の面の頂点を先に並べるので、同じ座標に元の面と子の別 id があれば
  // 元の面の id が勝つ（隣との共有を切らない）。親の辺と子の辺の交点（はみ出した子。B193）は
  // どちらの頂点でもないので、今までどおり新しく採番する。
  const ownVertices = directDomainReuseVertices(leaf, forest, vertices, childIds);
  const reuse = [...ownVertices, ...earlierMinted];
  const domain = (built: { readonly shape: Shape; readonly vertices: readonly Vertex[] }): DirectDomainForLeafResult => {
    const look = directDomainLookOf(leaf, nameOverride);
    // 直轄領は新集約地物 (= leaf.id) の下位領域。
    // **分け残しの印をここで立てる**（所有者の裁定 2026-09-07: 名前でなくデータの印で
    // 見分ける）。直轄領を生む経路（所属変更・読み込みの修復・追加の後始末）はすべてこの関数を
    // 通るので、印を立てる所はここ 1 か所である。名前は上書きされても印は残る。
    const directDomain = createLeafFeature(ports.nextFeatureId(), look.attributes, look.color, built.shape, {
      parentId: leaf.id,
      directDomain: true,
    });
    return { kind: 'domain', directDomain, newVertices: built.vertices };
  };

  if (anyLeafCircles(forest, [leaf.id, ...childIds])) {
    const own = resolveWorldArea(leaf.shape, vertices);
    const children = leafWorldAreas(forest, vertices, childIds);
    if (own === undefined || children === undefined) return { kind: 'unresolved', stage: 'world-circling' };
    const rest = subtractWorldLand(own, children.flat());
    if (rest.kind === 'empty') return { kind: 'empty' };
    if (rest.kind === 'rejected') return { kind: 'unresolved', stage: 'world-circling' };
    const land: Land = { kind: 'world', shape: rest.area };
    const built = buildLandShape(land, ports, reuse);
    return built === undefined || !shapeKeepsLand(built, land)
      ? { kind: 'unresolved', stage: 'world-circling' }
      : domain(built);
  }

  const originalShape = resolveLeafShape(leaf.shape, vertices);
  if (originalShape === undefined) return { kind: 'unresolved', stage: 'original' };
  const childUnion = unionChildAreas(forest, vertices, childIds);
  if (childUnion === undefined) return { kind: 'unresolved', stage: 'children' };
  // 子を全部の周で引き、引けたことを確かめ、集合演算が消した点を打ち直す（B108・B105）。
  const subtracted = subtractAcrossSeam(
    originalShape,
    childUnion,
    ownVertices.map((v) => v.coordinate),
  );
  if (subtracted.kind === 'rejected') return { kind: 'unresolved', stage: subtracted.stage };
  // 差分が空 (U06 トレランス内面積ゼロ) → 直轄領を生成しない (退化ガード)。
  if (subtracted.kind === 'empty') return { kind: 'empty' };
  const built = buildDirectDomainShape(
    subtracted.shape,
    {
      nextVertexId: ports.nextVertexId,
      nextRingId: ports.nextRingId,
    },
    reuse,
  );
  if (built === undefined) return { kind: 'unresolved', stage: 'build' };
  // **保存して読み直した形の面積を検算する**（所属変更には面積の守りがここしか無い）。
  const recorded = resolveLeafShape(built.shape, createVertexStore(built.vertices));
  if (!shapeKeepsArea(built.shape, built.vertices, subtracted.area) || recorded === undefined || !sameLandAcrossSeam(recorded, subtracted.shape)) {
    return { kind: 'unresolved', stage: 'area-mismatch' };
  }
  return domain(built);
}

/**
 * `leaf` から作る直轄領の名前・属性・色（既定の名前「<元名> 直轄領」か `nameOverride`、ほかの属性と色は `leaf` から
 * 引き継ぐ）。{@link buildDirectDomainForLeaf} が通る。純粋。
 */
function directDomainLookOf(
  leaf: LeafFeature,
  nameOverride?: string,
): { readonly attributes: BasicAttributes; readonly color: LeafFeature['color'] } {
  return { attributes: withName(leaf.attributes, directDomainName(leaf.attributes.name, nameOverride)), color: leaf.color };
}

/**
 * {@link buildDirectDomainForLeaf} が `leaf` と `childIds` から作る直轄領の **形の鍵**: 実際に組み立てた直轄領の輪ごとの、
 * 各点の座標と引く頂点 id（使い回した頂点の id。新しく採番する点は id を入れない）。親の形と子の和が同じ間は、
 * この鍵が同じなら作る直轄領も同じ（座標も引く id も）。作る 1 本をそのまま通すので、作り方とずれない。
 *
 * - 和の内側にある継ぎ目の点（隣り合う子が共有する、境に乗らない点）は直轄領が引かないので、動いても鍵は変わらない
 *   （B200）。親の外にある子（B193）が動くだけでも変わらない。
 * - 子の頂点の id だけが同じ座標で付け替わる年は、直轄領が引く id が変わるので鍵も変わる（B205）。同じ座標に元の面や
 *   別の子の頂点があれば、作るときと同じ並びで先の頂点が勝つ。
 * - 輪の始まりと輪の並びは揃えてから比べる（集合演算の出力の並びの違いで割らない）。
 *
 * 子が親を覆い尽くすなら `"empty"`、作れなければ `undefined`（作るときも失敗する）。純粋。
 */
export function directDomainShapeKey(
  leaf: LeafFeature,
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): string | undefined {
  // 新しく採番する点は、鍵では id を持たない（年ごとに採番し直すので比べない）。見分けるのは **ここで振った頂点 id の
  // 集合** で、id の形（接頭辞）では見分けない（B214。同じ接頭辞を持つ本物の id が同じ座標で付け替わっても鍵が
  // 変わらなかった）。仮の id は頂点ストアに既にある id を避けて振る（本物の id と同じ文字列になると、その本物の
  // 点が「振った点」と読まれる）。輪・地物の仮の id は鍵に入らないので、頂点とは別の連番で振る。
  let n = 0;
  const minted = new Set<VertexId>();
  const mintVertex = (): VertexId => {
    let id = asVertexId(`\u0000minted:${String((n += 1))}`);
    while (store.byId.has(id)) id = asVertexId(`\u0000minted:${String((n += 1))}`);
    minted.add(id);
    return id;
  };
  let others = 0;
  const result = buildDirectDomainForLeaf(leaf, forest, childIds, store, {
    nextVertexId: mintVertex,
    nextRingId: () => asRingId(`key-ring-${String((others += 1))}`),
    nextFeatureId: () => asFeatureId(`key-feature-${String((others += 1))}`),
  });
  if (result.kind === 'unresolved') return undefined;
  if (result.kind === 'empty') return JSON.stringify('empty');
  return builtDirectDomainShapeKey(result.directDomain.shape, result.newVertices, minted);
}

/** 直轄領が座標の照合で使い回す頂点: 元の面の頂点を先に、子孫の末端の頂点をあとに（上の注記）。 */
function directDomainReuseVertices(
  leaf: LeafFeature,
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): Vertex[] {
  return [
    ...referencedVertexBodies(leaf, store),
    ...collectLeafShapeVertices(forest.byId, forest.childrenOf, store, childIds),
  ];
}

// ---------------------------------------------------------------------------
// 末端→集約遷移の実体 (FR-36): 同一性保持・属性引き継ぎ・形状破棄
// ---------------------------------------------------------------------------

/**
 * 元末端地物を、その同一性 (同一 ID) を保ったまま集約地物へ遷移させる (FR-36)。名称・
 * 種別ラベル・作業メモと参照名 (FR-98)・属性・色・親 (上位領域参照) を引き継ぎ、形状属性 (Shape)
 * は破棄する。
 *
 * 形状破棄は判別共用体で型レベル保証される: AggregateFeature に `shape` フィールドが
 * 存在しないため、引き継ぎ漏れや形状残留は表現不能 (技術方針 2.1 / FR-35)。
 *
 * 引き継ぐ任意共有フィールド (kindLabel / parentId / detailDocument / referenceName) の組み立ては
 * `commonOptionalOf` (feature.ts, 単一真実源 教訓 5.29/5.30) へ委譲する。以前は
 * toShapelessAggregate と本関数が同じ分岐を重複実装しており、FR-98 detailDocument
 * 追加時に本経路だけ運搬漏れするサイレント損失 (昇格で文書が消える) を作り込めた —
 * 共有ヘルパ経由なら1経路だけ漏れる状態が表現不能になる。
 */
export function promoteFeature(
  leaf: LeafFeature,
  childIds: readonly FeatureId[],
): AggregateFeature {
  return createAggregateFeature(
    leaf.id,
    leaf.attributes,
    leaf.color,
    childIds,
    commonOptionalOf(leaf),
  );
}

// ---------------------------------------------------------------------------
// 下位領域の和 (片落とし禁止 教訓 5.1; 派生形状の単一解決判定 教訓 5.29)
// ---------------------------------------------------------------------------

/** 下位領域を1つの経度の枠に置き、U06で一度に和を取る（B260）。一周の窓で切った形は引く計算のためだけに用いる。 */
function unionChildAreas(
  forest: Forest,
  store: VertexStore,
  childIds: readonly FeatureId[],
): GeoMultiPolygon | undefined {
  const areas: GeoMultiPolygon[] = [];
  for (const cid of childIds) {
    const res = resolveFeatureArea(forest, store, cid);
    if (res.status !== 'ok') return undefined;
    areas.push(res.area);
  }
  const merged = periodicUnion(areas, [], 'calculation');
  return merged.kind === 'ok' ? merged.area : undefined;
}
