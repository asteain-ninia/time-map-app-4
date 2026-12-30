// UI 層（地図）: 確定済み地物を U19 の描画入力へ橋渡しする（P0-A / CONVERGE-2）。
//
// 理由: ベースマップと経緯線はホスト（host-ports.ts）が合成し、追加ツールや分割ツールは作成中の形の
// 描画要素を供給している。一方で、利用者が追加・編集・分割して確定したドメイン地物は描画要素へ
// 変換されていなかったため、確定した地物が地図に表示されなかった。
// このモジュールは、現在の作中時間軸の歴上点で解決した確定済みの `DomainProject` を U19 の
// `EvaluatedFeature[]` へ変換する唯一の場所である。ホストはその結果に U19 の
// `buildFeaturePrimitives` を適用し、ツールの重ね合わせの下に合成する。
// これにより、確定済み地物が描画され、時刻が変わると再描画される。
//
// 面情報は U34 を通す（集約形状・深さ・フォーカスで二重の真実源を作らない。教訓 5.29）。
// 末端地物と集約地物の面情報は、ここでは末端地物ごとに個別に描画しない。
// U34 の表示パイプライン（`buildDisplayAreas`）を通す。このパイプラインはストアの表示制御（全体の
// 深さ N と個別のフォーカス M。FR-42 / FR-43）を適用し、各描画対象の集約形状または実形状を U08 の
// 単一の `resolveFeatureArea` で解決する。そのため、既定の N=0 では全末端地物ではなく最上位の集約
// 地物がまとまって表示される。スライダー操作時は描画バッチを再導出する（教訓 5.5）。
// U19 が塗りつぶす形状は U34 が解決した結果とバイト単位で一致する（受け入れ基準 5）。
// 点情報と線情報は面積を持たず階層の集約が無いため、直接出力する。
// 面積パイプラインに通すと空のマルチポリゴンになり描画されない。
//
// 単一の真実源:
// - 「現在の時刻で有効な地物と頂点」は U09 の解決結果を使う。
//   当たり判定（live-lookup）と同じ `featuresAt` と `verticesAt` を通すため、
//   描画結果と当たり判定が食い違わない。
// - 「地物の解決済み領域」は U34 のパイプラインを通じた U08 の `resolveFeatureArea` を使う。
// - 各地物の色は、地物自身が保持する `ColorInfo`（FR-100/101）を U19 の `FeatureStyle` に対応付けた
//   値を使う。名前ラベルには `visibleFeatureName`（FR-40 / FR-86）を使い、通常は未設定である FR-40
//   の `kindLabel`（種別）は使わない。
//
// 純粋性: 新しい配列を構築し、入力は変更しない。

import {
  FEATURE_KIND,
  isDrawableLineVertexCount,
  visibleFeatureName,
  type Feature,
} from '../../domain/feature';
import { pointAppearanceFields } from '../../domain/point-appearance';
import type { ColorInfo } from '../../domain/attributes';
import { descendantIds } from '../../domain/hierarchy/forest';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex } from '../../domain/vertex';
import { unwrapLonSequence } from '../../domain/geo/longitude';
import type { ResolvedDisplayShapes } from '../../domain/display';

import type { DisplayControlInput } from '../../render/display-pipeline';
import {
  toEvaluatedArea,
  toEvaluatedAreas,
  type PresentationFor,
} from '../../render/display-bridge';
import { withOpacity } from '../../render/grid-layer';
import { activeColor, SELECTION_ROLE } from '../../render/feature-layer';
import type {
  EvaluatedFeature,
  EvaluatedLine,
  EvaluatedPoint,
  FeatureStyle,
} from '../../render/feature-layer';
import { DEFAULT_FILTER_STATE, type FilterState } from '../discovery/index';

import { raiseAlwaysDrawn, selectionPathFor } from './always-drawn';
import { resolveDisplayFor } from './display-resolution-cache';
import { resolveFilteredDisplay, type FilteredDisplay } from './filtered-display';

/**
 * 永続化された塗りの不透明度（FR-97 / U33 / HB3-13）を、レンダラーが塗りつぶしに使う CSS 色文字列へ
 * 反映する。レンダラーは描画要素ごとに 1 つの色文字列を受け取るため、透過度も塗りの色を解決する同じ
 * 場所で反映する（単一の情報源、教訓 §4）。これは `grid-layer` がグリッド色に不透明度を反映する
 * 方式と同じである。不透明（1）の色は `#rrggbb` 形式のまま残し、半透明の場合だけ `rgba(...)` に
 * 変換する（例: HB3-13 の新規地物既定値 0.7）。
 */
function withAlpha(color: string, opacity: number): string {
  return opacity >= 1 ? color : withOpacity(color, opacity);
}

/**
 * ドメインの `ColorInfo`（FR-100/101）を U19 の描画用 `FeatureStyle` に対応付け、FR-113 の
 * 表示不透明度（`filterOpacity`、既定値はフィルタ無しの 1）を反映する。`withOpacity` は `#rrggbb`
 * 文字列しか書き換えず、すでに `rgba(…)` になっている塗り（永続化された `fillOpacity` がある場合）
 * に適用しても何もしないため、FR-113 の不透明度は色文字列へ反映する前に各チャネルの不透明度へ掛け
 * 合わせる。元の不透明度同士を掛けることで、永続化された不透明度とフィルタの不透明度を正しく
 * 合成できる。`filterOpacity === 1` のときは全チャネルが以前と完全に同じ値（fill =
 * withAlpha(fillColor, fillOpacity)、stroke = borderColor、selectedColor = withAlpha(selectedColor,
 * selectedOpacity)）になる。そのため、既定時やフィルタ無効時の描画はバイト単位で変わらない。
 */
function styleOf(color: ColorInfo, filterOpacity = 1): FeatureStyle {
  return {
    fill: withAlpha(color.fillColor, color.fillOpacity * filterOpacity),
    stroke:
      filterOpacity >= 1
        ? color.borderColor
        : withOpacity(color.borderColor, filterOpacity),
    selectedColor: withAlpha(color.selectedColor, color.selectedOpacity * filterOpacity),
  };
}

/** 地物の表示ラベル。地物名（FR-40 / FR-86）または空文字列を返す。 */
function labelOf(feature: Feature): string {
  return visibleFeatureName(feature) ?? '';
}

/**
 * 共有されている U34 解決済みの表示形状（FR-42 / FR-43）から、U19 の面情報の描画集合を構築する。
 * 幾何と判定の解決には、キャッシュされた `resolveDisplayFor` の結果を使う。
 * これは当たり判定が再利用する計算と同一である（教訓 5.29。
 * 描画と同じ単一真実源であり、操作ごとに 2 回計算しない）。
 * この関数は選択状態に依存する表示への変換（スタイル・ラベル・選択フラグ）だけを行う。
 * 解決済みの形状は `selectedId` に依存しないため、キャッシュから分離して呼び出しごとに表示へ
 * 変換することで、キャッシュを選択状態から独立させて保つ。
 * 表示は解決済み地物自身の `ColorInfo` と名前から作る。フォーカス強調の判定（FR-43）には選択色を再
 * 利用し、U34 に配色を持たせずに強調領域を目立たせる。
 *
 * `areaFeaturesById` は、この `(root, time, displayControl)` 世代で解決結果のキャッシュが 1 度だけ
 * 構築した、選択状態に依存しない ID 索引である。これを再利用することで、選択切り替え（選択をキーに
 * 含む出力キャッシュが外れ、この描画変換が再実行される）のたびに全末端地物・集約地物を走査して O(n)
 * の Map を再確保するのを防ぐ（bughunt3）。再実行するのは軽い形状ごとの表示変換だけになる。
 */
function buildAreas(
  resolved: ResolvedDisplayShapes,
  areaFeaturesById: ReadonlyMap<FeatureId, Feature>,
  selectedId: FeatureId | null,
  filtered: FilteredDisplay | null,
  paintedWhenHidden: ReadonlySet<FeatureId>,
): EvaluatedFeature[] {
  const presentationFor: PresentationFor = (shape) => {
    const feature = areaFeaturesById.get(shape.featureId);
    const verdict = filtered === null ? undefined : filtered.displayById.get(shape.featureId);
    // FR-113 の不透明度（フィルタ無しや完全不透明で表示される場合は既定値の 1）。強調が有効なとき、
    // 判定結果ですでに非強調の地物の不透明度は下げられている（visibility.ts）。
    const opacity = drawnOpacity(verdict);
    const style = feature ? styleOf(feature.color, opacity) : FALLBACK_STYLE;
    const selected = shape.featureId === selectedId;
    return {
      style,
      label: feature ? labelOf(feature) : '',
      // FR-82 の選択と FR-43 のフォーカス強調（`shape.emphasized`）では強調色を使う。
      // リング構造は変えない（教訓 5.25。単一の形状解決）。
      //
      // 一方、FR-113 のフィルタ強調（`verdict.emphasized`）では意図的に強調色を使わない。
      // 見た目の表現は「強調したものが目立ち、それ以外が淡くなる」であり、上の `opacity`
      // （`DIM_OPACITY_FACTOR`）で他を淡くすることだけで表す。
      // 強調された地物まで `selectedColor` で塗ると、種別強調（面）を使った際に該当するすべての面
      // 情報が選択色になり、「今どれが選択中か」が判別できなくなる（Phase 2 でこの判定が利用者から
      // 操作可能になった）。選択色は選択状態だけを表す。
      selected: selected || shape.emphasized,
    };
  };
  // フィルタが無いときは以前と完全に同じ経路を通る。描画バッチはバイト単位で一致し、
  // オーバーヘッドは 0 である。
  if (filtered === null) return toEvaluatedAreas(resolved, presentationFor);
  // FR-113 の除外処理。表示母集合に含まれない地物（種別オフ・深さフィルタ・個別非表示）の形状は描画
  // バッチから落とす。これにより描画されないだけでなく、単一の真実源として当たり判定や検索の
  // 対象にもならない（教訓 5.29）。判定結果は、当たり判定が `resolveFilteredDisplay` から読むものと
  // 同じである。
  const out: EvaluatedFeature[] = [];
  for (const shape of resolved.shapes) {
    // 設計書 §D.6 の規則 1: 選択中の地物は、表示条件に関わらず必ず塗って描く。
    // 「選んだのに地図に何も出ない」という状態を構造的に無くす。隠れている上位領域は、
    // 枠線だけのものとして後で追加する（B332）。
    if (!filtered.visibleIds.has(shape.featureId) && !paintedWhenHidden.has(shape.featureId)) {
      continue;
    }
    out.push(toEvaluatedArea(shape, presentationFor(shape)));
  }
  return out;
}

/**
 * 描く地物の不透明度。非表示判定（`visible: false`）のまま描くのは必ず描く対象だけである。
 * 判定の不透明度 0 を反映すると透明で描画され、形の数は 1 のまま地図から見えなくなるため 1 を返す
 * （設計書 §D.6 の規則 1）。
 */
function drawnOpacity(verdict: { readonly visible: boolean; readonly opacity: number } | undefined): number {
  if (verdict === undefined || !verdict.visible) return 1;
  return verdict.opacity;
}

/**
 * 枠線だけで描く道筋の地物の色（B128）。塗りは透明にし、枠は地物の枠の色で描く。
 * 選択中の集約地物そのものが深さ指定で開いているときは、選択中であることが分かるよう枠を選択
 * 色にする。塗りが透明なため、`selected` が真でも塗りは出ない（{@link activeColor} は選択色を
 * 返す）。
 */
function outlineStyleOf(color: ColorInfo | null, selected: boolean): FeatureStyle {
  const stroke =
    color === null ? FALLBACK_STYLE.stroke : selected ? color.selectedColor : color.borderColor;
  return { fill: OUTLINE_ONLY_FILL, stroke, selectedColor: OUTLINE_ONLY_FILL };
}

/** 枠線だけで描くときの塗り（完全に透明）。 */
const OUTLINE_ONLY_FILL = 'rgba(0, 0, 0, 0)';

/** 解決済み領域の元地物が見つからない場合だけ使う防御用のスタイル。 */
const FALLBACK_STYLE: FeatureStyle = {
  fill: '#888888',
  stroke: '#333333',
  selectedColor: '#00e5ff',
};

/**
 * 確定済み地物の描画入力を構築する。U34 を通した面情報の集合（末端地物と集約地物、
 * 深さとフォーカスを適用済み）と、`time` で有効なすべての確定済みの点情報・線情報を直接解決して
 * 含める。`selectedId` には選択色を使う（FR-82）。ホストはこの結果に `buildFeaturePrimitives` を
 * 適用し、ツールの重ね合わせの下に合成する。純粋関数であり、同じ root・time・選択・表示制御からは
 * 同じ一覧を返す。
 *
 * 出力キャッシュ（bughunt2 の性能改善）: 共有の `resolveDisplayFor` キャッシュによりカメラ
 * 移動のみのフレームでは U34 の森・表示パイプラインの再実行を防げるが、毎フレームの表示変換
 * （スタイル・ラベル・選択状態の対応付けと、以下の線ごとの `unwrapLonSequence` による確保）は
 * 合成のたびに実行されていた。`ports.redraw()` は描画フレームごとにこの関数を読み直すため、
 * FR-110 の上限でパンやズームを続けると、4 つの入力が変わっていないのに毎フレーム
 * `EvaluatedFeature[]` 全体を作り直していた。この関数は `(root, time, selectedId, displayControl)`
 * に対する純粋関数であり、4 つの引数はすべて不変の U16 ストア参照で丸ごと差し替えられ変更されない。
 * そのため、これらの参照の一致をキーとして構築済みの描画バッチをキャッシュする。
 * カメラ移動のみのフレーム（同じ 4 つの参照）では、作り直さずキャッシュ済みの同じ配列を返す。
 * 確定・時刻ドラッグ・選択・スライダーのいずれかが変わると参照不一致で再構築するため、
 * 古い結果が返ることはない。呼び出し側はこの配列を読み取り専用として扱う（共有されているため）。
 * これは既存の「新しい配列を構築し、入力は変更しない」契約に沿う。
 */
export function buildCommittedFeatures(
  root: DomainProject,
  time: TimePoint,
  selectedId: FeatureId | null,
  displayControl: DisplayControlInput,
  filter: FilterState = DEFAULT_FILTER_STATE,
): EvaluatedFeature[] {
  for (let i = 0; i < outputCache.length; i += 1) {
    const entry = outputCache[i]!;
    if (
      entry.root === root &&
      entry.time === time &&
      entry.selectedId === selectedId &&
      entry.control === displayControl &&
      entry.filter === filter
    ) {
      // 最もキャッシュヒットしやすい最新の世代（カメラ移動のみのフレームごとに参照される）が最後に
      // 追い出されるよう、最近使った順の先頭へ移動する。
      if (i !== outputCache.length - 1) {
        outputCache.splice(i, 1);
        outputCache.push(entry);
      }
      return entry.value;
    }
  }
  const value = computeCommittedFeatures(root, time, selectedId, displayControl, filter);
  outputCache.push({ root, time, selectedId, control: displayControl, filter, value });
  if (outputCache.length > OUTPUT_CACHE_CAPACITY) outputCache.shift();
  return value;
}

/**
 * 描画される各地物に実際に塗られる色を、地物 ID をキーとして返す。
 * E2E の描画観測用関数（`window.__E2E__.getDrawnFeatureFills`）であり、App 内で未テストのまま
 * 置かず、Vitest で検証できるよう純粋関数として切り出している。
 *
 * 生の `style.fill` ではなく、レンダラー自身と同じ {@link activeColor} を通して解決する。
 * 強調表示された地物は `style.selectedColor` で塗られるため、`style.fill` を返すだけでは地物を選択
 * 色で塗り替えてしまう退行を検出できない。この関数はまさに FR-113 の強調退行を
 * 捕まえるためのものである（教訓 5.29）。FR-113 の表示不透明度はスタイルの両チャネルにすでに
 * 反映されている。
 */
export function drawnFeatureFills(
  drawn: readonly EvaluatedFeature[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of drawn) out[f.id] = activeColor(f.style, f.selected);
  return out;
}

/** 構築済み描画バッチのキャッシュ 1 件。識別キー 5 つと、それらが生成したバッチを保持する。 */
interface OutputCacheEntry {
  readonly root: DomainProject;
  readonly time: TimePoint;
  readonly selectedId: FeatureId | null;
  readonly control: DisplayControlInput;
  /** FR-113 の表示フィルタ状態。セッション限定であり、DEFAULT では何も影響しない。 */
  readonly filter: FilterState;
  readonly value: EvaluatedFeature[];
}

// 構築済み描画バッチに対する上限付きの小さな LRU キャッシュ。容量 2 は、現実的に交互に参照される 2
// 世代（毎フレームレンダラーに渡される最新世代 `(root, time, selectedId, displayControl)` と、
// 選択切り替えやヘルプ検索コーパス読み込みなどの一時的な世代）を吸収し、メモリが無制限に増えるのを
// 防ぐ。古い世代はストアの参照が更新されるため二度と参照されず、容量を大きくしてもメモリを
// 保持するだけになる。
const OUTPUT_CACHE_CAPACITY = 2;
const outputCache: OutputCacheEntry[] = [];

/**
 * キャッシュされた描画バッチをすべて破棄する。キャッシュは入力参照の一致をキーとするため、
 * ストアが新しい参照を持つ限り古いエントリが返ることはない。
 * 別の書類を開いたときに古い形を解放する（B792）。テストの分離にも使う（未キャッシュでの再構築回数を検証するテストが初期状態から
 * 始めるため）。
 */
export function clearCommittedFeaturesCache(): void {
  outputCache.length = 0;
}

/**
 * `(root, time, selectedId, displayControl)` に対する確定済み地物の描画バッチを構築する。出力
 * キャッシュ導入前に `buildCommittedFeatures` が直接実行していた計算そのものである。キャッシュを
 * 通さない結果が必要なテスト向けに公開しており、本番コードはキャッシュ付きの
 * {@link buildCommittedFeatures} を使う。
 */
export function computeCommittedFeatures(
  root: DomainProject,
  time: TimePoint,
  selectedId: FeatureId | null,
  displayControl: DisplayControlInput,
  filter: FilterState = DEFAULT_FILTER_STATE,
): EvaluatedFeature[] {
  // `featuresAt`・`verticesAt`・森構造・U34 解決済み形状の共有解決結果。同じ
  // `(root, time, displayControl)` の世代で 1 度だけ計算し、当たり判定でも再利用する（教訓 5.29、
  // bughunt2 の性能改善）。選択状態に依存する表示への変換はこの下で適用するため、キャッシュは
  // 選択状態から独立している。`areaFeaturesById`（末端地物と集約地物の ID 索引）はこの世代ごとに 1
  // 度だけキャッシュ側で構築される。点情報と線情報は階層の集約を持たないため、下の処理で
  // 直接出力する（面積パイプラインに通すと空の形状になり描画されない）。解決済みの ID 索引を
  // 再利用することで、世代ごとに地物一覧を再フィルタリングし O(n) の Map を二重に確保するのを避ける
  // （bughunt3）。これによりキャッシュ側とこの描画経路が同じ O(n) の末端・集約地物走査をそれぞれ
  // 行うことがなくなり、選択切り替え時にも索引 Map を作り直さなくなる。
  const resolution = resolveDisplayFor(root, time, displayControl);
  const { features, areaFeaturesById, vertices, resolved } = resolution;

  // 選択したものは必ず地図に見える（設計書 §D.6 / C10）。
  // 選択中の地物と親までの道筋を集め、次の 3 つを行う。
  // 1. 選択中の地物は、表示条件で除外されても塗って描く。
  // 2. 元の位置に塗って描かれていないものは追加する。
  //    深さで畳まれた選択は塗り、それ以外は枠線だけにする（B128・B332）。
  // 3. 選択中の地物と追加したものを描画列の上へ重ねる。順序は根が下、選択中の地物が上である。
  // 何を追加するか、塗るか枠線だけかは、当たり判定と同じ `selectionPathFor`（決め方は
  // `missingAlwaysDrawnDecisions` の 1 つ）を使う。
  //
  // FR-113 の判定は、この `(resolution, filter)` に対して当たり判定が読むものと同じ単一計算の結果を
  // 使う（教訓 5.29 の単一解決）。フィルタが無効（既定値）のときは `null` になり、
  // 以下の全分岐が以前と完全に同じ経路を通る（バイト単位で一致し、オーバーヘッドは 0。
  // 性能上の鉄則）。非 `null` のときは非表示地物を除外し、地物ごとの不透明度をスタイルに反映する。
  const filtered = resolveFilteredDisplay(resolution, filter);
  const path = selectionPathFor(resolution, selectedId, filtered === null ? null : filtered.visibleIds);

  // 面情報に U34 を適用する（集約形状・深さ・フォーカス）。表示用の ID 索引には、世代ごとに 1
  // 度だけ構築された、選択状態に依存しない `areaFeaturesById` を使う。これにより、選択切り替え時は
  // 軽い形状ごとの表示変換だけが再実行され、すべての面情報に対する O(n) の Map 構築は実行されない
  // （bughunt3）。
  const out: EvaluatedFeature[] = buildAreas(
    resolved,
    areaFeaturesById,
    selectedId,
    filtered,
    path.paintedWhenHidden,
  );

  // 2. 元の位置に塗って描かれていない道筋の地物を追加する
  //    （形の解き方はドメインの単一の `resolveDisplayShapes` であり、`selectionPathFor` が呼び出す）。
  //    深さで畳まれた選択（深さ 0 の表示における深さ 1 の州など）は塗る。
  //    上位領域と、深さで開いている選択中の集約地物は枠線だけにする。
  //    塗ると下位領域の上に和の形を塗り重ねて覆ってしまうためである（B128）。
  for (const shape of path.filled) {
    const feature = areaFeaturesById.get(shape.featureId);
    out.push(
      toEvaluatedArea(shape, {
        style: feature ? styleOf(feature.color) : FALLBACK_STYLE,
        label: feature ? labelOf(feature) : '',
        selected: shape.featureId === selectedId,
      }),
    );
  }
  for (const shape of path.outlined) {
    const feature = areaFeaturesById.get(shape.featureId);
    const selected = shape.featureId === selectedId;
    out.push(
      toEvaluatedArea(shape, {
        style: outlineStyleOf(feature ? feature.color : null, selected),
        label: feature ? labelOf(feature) : '',
        selected,
      }),
    );
  }

  // 点情報と線情報は直接出力する。階層の集約（自身の面積）を持たないため、面積パイプラインに通すと
  // 空の形状になり描画されない。
  for (const feature of features) {
    // FR-113 の除外処理と不透明度。非表示の点情報・線情報は描画バッチから除外し、描画・当たり判定・
    // 検索の対象から外す（教訓 5.29）。表示されるものの不透明度はスタイルに反映する。
    let filterOpacity = 1;
    if (filtered !== null) {
      const verdict = filtered.displayById.get(feature.id);
      // 設計書 §D.6 の規則 1: 選択中のものは表示条件に関わらず必ず描く。
      if ((verdict === undefined || !verdict.visible) && !path.paintedWhenHidden.has(feature.id)) {
        continue;
      }
      filterOpacity = drawnOpacity(verdict);
    }
    // 強調色を使うのは FR-82 の選択だけである。FR-113 の強調は、他の地物の不透明度を下げること
    // （以下の `style` に反映する判定の不透明度）で表し、強調された地物を選択色で塗り
    // 替えることはしない。Phase 2 で種別強調（点/線）がパネルから操作可能になったため、選択色で塗り
    // 替えると強調種別のすべての点情報・線情報が選択中と区別できなくなる。上の面情報の経路と同じ
    // 規則である。
    const selected = feature.id === selectedId;
    const style = styleOf(feature.color, filterOpacity);
    const label = labelOf(feature);
    switch (feature.kind) {
      case FEATURE_KIND.Point: {
        const v = getVertex(vertices, feature.vertexId);
        if (v === undefined) break;
        const point: EvaluatedPoint = {
          kind: 'point',
          ...pointAppearanceFields(feature),
          id: feature.id as string,
          at: { lon: v.coordinate.lon, lat: v.coordinate.lat },
          style,
          label,
          selected,
        };
        out.push(point);
        break;
      }
      case FEATURE_KIND.Line: {
        const raw: { lon: number; lat: number }[] = [];
        let resolvable = true;
        for (const id of feature.vertexIds) {
          const v = getVertex(vertices, id);
          if (v === undefined) {
            resolvable = false;
            break;
          }
          raw.push({ lon: v.coordinate.lon, lat: v.coordinate.lat });
        }
        // 線情報が正しい折れ線になるには、解決済みの頂点が 2 つ以上必要である（FR-19）。1 頂点の線
        // （破損データの読み込みや編集途中の一時状態）はレンダラー（`buildLinePrimitives` は
        // `points.length≥2` が必要）で何も描画されない。そのため、ここでも `EvaluatedLine` として
        // 出力してはならない。出力すると、当たり判定で描画されない 1 頂点が選択候補になってしまう
        // （clip ⊇ draw ⊇ hit 違反）。「2頂点未満は描かない」規則は、当たり判定と共有するドメインの
        // 述語 `isDrawableLineVertexCount` で定義する（教訓 5.30）。
        if (!resolvable || !isDrawableLineVertexCount(raw.length)) break;
        // HB-14 / FR-07: 日付変更線をまたぐ線情報は、保存された代表値 [179, -179] のままではなく、
        // 連続した経度として扱う必要がある。連続した経度に関する描画層の規約では、
        // `EvaluatedLine.points`（feature-layer）が「U05 wrap-展開 already applied」であることを
        // 前提としている。この処理を行わないと折れ線の外接矩形が約 358° に広がって線分が遠回りで
        // 描画され、日付変更線付近を拡大したときに欠落や誤描画が起きる。±360° の周回数を数えて
        // 経度を連続した値に直す処理の正本は、U04 の `unwrapLonSequence` である（技術方針 R3）。
        // ここでは規則を独自に実装せず、この関数を呼び出す。緯度は折り返さない。
        const unwrappedLons = unwrapLonSequence(raw.map((p) => p.lon));
        const points = raw.map((p, i) => ({ lon: unwrappedLons[i]!, lat: p.lat }));
        const line: EvaluatedLine = {
          kind: 'line',
          id: feature.id as string,
          points,
          style,
          label,
          selected,
        };
        out.push(line);
        break;
      }
      // 末端地物と集約地物の面情報は、上記の U34 の経路で処理する。
      default:
        break;
    }
  }

  // 選んだ地物と、その上位領域・下位領域を、描画側が見分けるための印。名前が重なるときにどれを残すか（B327）と、
  // 選んだ面の輪郭に敷く白い線に使う。
  const below = new Set(
    selectedId !== null && resolution.forest.byId.has(selectedId)
      ? descendantIds(resolution.forest, selectedId)
      : [],
  );
  if (selectedId !== null) {
    for (const [i, f] of out.entries()) {
      if (f.kind !== 'area') continue;
      const id = f.id as unknown as FeatureId;
      if (id === selectedId) out[i] = { ...f, selectionRole: SELECTION_ROLE.Selected };
      else if (path.ids.has(id)) out[i] = { ...f, selectionRole: SELECTION_ROLE.Ancestor };
      else if (below.has(id)) out[i] = { ...f, selectionRole: SELECTION_ROLE.Descendant };
    }
  }

  // ③**重ね順**: 選んだ地物そのものと、追加した階層経路の地物（塗ったもの・枠線だけのもの）を
  // 描画列の最後（＝いちばん上）へまとめて重ねる。その中では、FR-113 の導出（階層深度・親子関係）
  // どおり上位領域が下、選んだ地物がいちばん上になる（設計書 §D.6 の「重ね順の 1 行決め」。並べ
  // 方は`raiseAlwaysDrawn`）。今の深さで描かれている上位領域は元の位置のままにする。上に重ねると、
  // 「この地物の上下だけ見る」の指定と全体の深さが違うとき、描かれている周囲の地物を
  // 覆ってしまうためである（B128）。重ねるものが 1 つも無ければ、`raiseAlwaysDrawn` は **同じ
  // 配列をそのまま返す**（並べ替えのコストも、新しい配列の割り当ても発生しない）。
  return raiseAlwaysDrawn(out, path.raisedIds, (f) => f.id as unknown as FeatureId) as
    EvaluatedFeature[];
}
