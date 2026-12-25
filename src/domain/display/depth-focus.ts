// U34 階層深度フォーカスおよび表示制御（FR-42 / FR-43、ドメイン層、純粋関数）。
//
// このモジュールは、評価済みの各地物について最終的な表示判定を 1 つ決める。
// - 描画するか、省略するか。
// - 自身の形状で描画するか、集約形状にまとめて描画するか。
//   集約形状にする場合、どの地物にまとめるか（U08 の派生形状、すなわち下位領域の和を描画する対象の
//   地物）。
// - 強調するかしないか。
//
// 集約形状の幾何計算は行わない。実際の集約形状（下位領域の和集合）は、U08 の単一の派生形状解決
// （resolveFeatureArea）が担当する。U34 が行うのは、指定された深度しきい値で集約対象となる地物を
// 選択することだけである。U19 はその対象地物の形状を、描画・当たり判定・ラベル表示で共用する同じ
// U08 の解決処理で取得する（教訓 5.29）。ここでは和集合の計算を行わず、独自の形状判定も設けない
// （仕様 §やらないこと）。
//
// また、選択状態・モード・時間評価・空間インデックスも保持しない。
// 入力は、選択された歴上点に存在する評価済みのフォレスト、U08 が求めた各地物の階層深度、
// 深度しきい値、および任意のフォーカス起点（選択中の地物 ID）であり、単純な判定マップを返す。
//
// 純粋性（受け入れ基準 6）: すべての関数は純粋関数である。
// 入力のフォレスト・深度マップ・集合を変更せず、同じ入力に対して同じ判定を返す。

import {
  descendantIds,
  hasChildren,
  walkToRoot,
  type Forest,
} from '../hierarchy/forest';
import { derivedDepth, isDepthUndefined } from '../hierarchy/depth';
import { FEATURE_KIND } from '../feature';
import type { FeatureId } from '../ids';

// --- 地物ごとの表示判定（U19 に渡す中間表現） -------------------------------

/**
 * 指定した深度しきい値における、単一の地物の描画方法。以下の 3 つの判定は互いに排他的で網羅
 * 的であり、各地物は必ずいずれか 1 つに分類される。
 * - Real: 地物自身の解決済み形状で描画する。末端地物、または子がより深い階層で描画される集約地物が
 *   該当する。後者は d < T の場合であり、終端ではなく子が領域を担う。
 * - Aggregate: 集約対象地物の派生形状（下位領域の和）にまとめて描画する。
 *   これが深度 T における終端であり、より深い階層の地物はこの地物の集約形状に吸収される。
 *   集約対象はこの地物自身である。
 * - Omitted: 単独の地物としては描画しない。終端深度より下にあり、上位領域の集約形状に吸収される。
 */
export const DISPLAY_VERDICT = {
  /** 地物自身の形状を描画する（末端地物の自身の形状、または展開された集約地物）。 */
  Real: 'real',
  /** 地物自身の集約形状にまとめて描画する。 */
  Aggregate: 'aggregate',
  /** 単独では描画しない。上位の集約地物に吸収される。 */
  Omitted: 'omitted',
} as const;

export type DisplayVerdict =
  (typeof DISPLAY_VERDICT)[keyof typeof DISPLAY_VERDICT];

/**
 * 単一の地物に対する最終的な表示判定。`rollUpTargetId` は `verdict === Aggregate` のときだけ
 * 設定され、この地物のために描画する U08 の派生形状（下位領域の和）の持ち主となる地物を指す。
 * 利用側の U19 は、U08 の単一の解決処理（教訓 5.29）を通じてその対象地物の形状を取得する。
 * U34 自体は形状データを持たない。`emphasized` は強調フラグ（FR-43 / FR-82）であり、
 * 表示だけの効果を持つ。選択状態やドメインのデータには影響しない。
 */
export interface DisplayDecision {
  readonly featureId: FeatureId;
  readonly verdict: DisplayVerdict;
  /** verdict === Aggregate のときだけ存在する集約対象地物（featureId 自身）。 */
  readonly rollUpTargetId?: FeatureId;
  readonly emphasized: boolean;
}

/** 統合された判定マップ。評価済みの各地物につき 1 つの判定を持つ。 */
export type DisplayDecisionMap = ReadonlyMap<FeatureId, DisplayDecision>;

// --- 共通の深度しきい値判定（教訓 5.30 過少共有の戒め） ---------------------
//
// 深度しきい値による集約および省略の実装は 1 つにまとめ、全体しきい値 N と個別フォーカスしきい値 M
// の両方で共有する（仕様 実装方針）。全体経路とフォーカス経路の違いは、渡すしきい値だけである。

/**
 * 派生深度 `d` と子を持つかどうか（結果状態の集約、教訓 5.6）に基づき、単一の地物を深度しきい値 `T`
 * に対して分類する。
 * - `d` が未定義（循環あり）の場合は Omitted（深度を算出できないため、仕様 教訓 5.28 の安全策）。
 * - `d > T` の場合は Omitted（終端深度より下にあり吸収される）。
 * - `d === T` の場合は終端となる。子を持つなら Aggregate（集約形状を描画）、
 *   持たなければ Real（末端地物自身の形状を描画）。
 * - `d < T` の場合は Real（終端深度より上）。ここにある集約地物は展開状態となり、子が領域を担う。
 *   終端より上にある末端地物は単に自身の形状を描画する。
 *
 * フォレストの走査を行わない純粋な分類処理である。両方のしきい値経路がこの単一の規則を通る
 * （教訓 5.29 規約固定）。
 */
export function classifyAtThreshold(
  depth: number,
  threshold: number,
  featureHasChildren: boolean,
  ownsShape = true,
): DisplayVerdict {
  if (isDepthUndefined(depth)) return DISPLAY_VERDICT.Omitted;
  if (depth > threshold) return DISPLAY_VERDICT.Omitted;
  if (depth === threshold) {
    return featureHasChildren ? DISPLAY_VERDICT.Aggregate : DISPLAY_VERDICT.Real;
  }
  // d < T は展開状態であり、描画はこの地物の子へ降りる（仕様 U34 §31「d < N の集約地物: …その地物の
  // 子をさらに展開できる…より深い階層の描画へ降りる」。括弧書きで「集約地物自体の派生
  // 形状ではなく」と明記されている）。
  //
  // 純粋な集約地物は自身の形状を持たない（FR-35 により、その領域は下位領域の和）。
  // そのため、ここで集約地物を描画すると、同じく描画される子の上にその和集合が重なって覆い
  // 隠してしまう。さらに、当たり判定がこの描画対象集合を共有しているため（教訓 5.29）、
  // 子に対するクリックをすべて奪うことになる。実データ（デーレ共和国と 63 州）では、
  // 深度を上げても子を一切選べない不具合として再現した。領域はすでに子がすべて担っているため、
  // 展開された集約地物は子を覆う重複でしかない。
  //
  // 一方、子を持つようになった末端地物（FR-35 の末端地物から集約地物への遷移中の中間状態）は
  // 異なる。子が持たない自身のリングを持つため、引き続き自身の形状を描画する。
  if (featureHasChildren && !ownsShape) return DISPLAY_VERDICT.Omitted;
  return DISPLAY_VERDICT.Real;
}

// --- フォレストの算出可能な深度範囲へのしきい値のクランプ（受け入れ基準 1） -

/**
 * `forest` 上の深度しきい値として有効な閉区間は 0 から `maxDepth` までである。
 * `maxDepth` はフォレスト全体で算出可能な深度の最大値であり、循環を含む地物は除外する。
 * 木ごとに最大深度は異なりうるが（FR-38）、1 つのスライダーがフォレスト全体の最大値を超えないよう、
 * 上限には全体の最大値を用いる。
 */
export interface DepthRange {
  readonly min: number;
  readonly max: number;
}

/** フォレストの算出可能な最大深度から、しきい値の有効範囲を計算する。 */
export function depthRange(maxDerivableDepth: number): DepthRange {
  const max = Number.isFinite(maxDerivableDepth) && maxDerivableDepth > 0
    ? Math.floor(maxDerivableDepth)
    : 0;
  return { min: 0, max };
}

/** `value` を `[range.min, range.max]` の範囲にクランプする（FR-117: 範囲外はクランプ）。 */
export function clampThreshold(value: number, range: DepthRange): number {
  if (!Number.isFinite(value)) return range.min;
  const v = Math.floor(value);
  if (v < range.min) return range.min;
  if (v > range.max) return range.max;
  return v;
}

// --- U08 の循環安全な走査による縦方向領域（教訓 5.28） ----------------------

/**
 * `originId` の縦方向領域（ルートまでの全上位領域、自身、全下位領域）を、O(1) で所属判定できるよう
 * Set として返す（受け入れ基準 6 / NFR 5.2）。上下の走査はともに U08 の循環安全な関数を経由する。
 * 上位方向は walkToRoot、下位方向は descendantIds を使う。
 * これにより、破損データや循環データがあっても無限ループにならず、有限の集合が返る（教訓 5.28）。
 * ここでは循環対策のない再帰を書かない。
 *
 * `originId` がフォレストに存在しない場合は空の Set を返す。
 * たとえば選択中の地物が新しい歴上点では存在せずフォーカス起点が古くなっている場合に、
 * 呼び出し側が安全に全体しきい値のみの代わりの処理へ戻れるようにするためである（教訓 5.5 / 5.2）。
 */
export function verticalRegion(forest: Forest, originId: FeatureId): Set<FeatureId> {
  const region = new Set<FeatureId>();
  if (!forest.byId.has(originId)) return region;

  // 上方向: 起点と全上位領域を取得する。配列はルートまでを含む。
  const walk = walkToRoot(forest, originId);
  if (walk.cyclic) {
    for (const id of walk.cycle) region.add(id);
  } else {
    for (const id of walk.chain) region.add(id);
  }
  // 下方向: 起点の全下位領域を追加する。起点自身は追加済み。
  for (const id of descendantIds(forest, originId)) region.add(id);
  region.add(originId);
  return region;
}

// --- 統合された表示判定（受け入れ基準 4、教訓 5.29） ------------------------

/**
 * フォーカスの設定。`originId` が null のときフォーカスは無効であり、フォレスト全体に全体しきい値が
 * 適用される。`originId` が指定されているとき、その縦方向領域には `depth`（M）が適用されて
 * 強調され、それ以外には全体しきい値（N）が適用される。設定を 1 つのオブジェクトにまとめることで、
 * 古い起点や存在しない起点が渡されたときに空の領域となり、安全に代わりの処理へ戻れる
 * （受け入れ基準 3、教訓 5.2）。
 */
export interface FocusConfig {
  /** フォーカスの起点となる選択中の地物 ID。フォーカスなしの場合は null。 */
  readonly originId: FeatureId | null;
  /** 個別フォーカス用の深度しきい値 M。縦方向領域の内側に適用する。 */
  readonly depth: number;
  /** 縦方向領域内の地物を強調するかどうか（FR-43 / FR-82）。 */
  readonly emphasize: boolean;
}

export const NO_FOCUS: FocusConfig = {
  originId: null,
  depth: 0,
  emphasize: false,
};

/** {@link buildDisplayDecisions} への入力。深度は上流の U08 から受け取る。 */
export interface DisplayDecisionInput {
  readonly forest: Forest;
  /**
   * U08 が求めた地物ごとの派生深度。省略可能である。省略した場合は、U08 の循環安全な `derivedDepth`
   * を使って地物ごとに計算する。`derivedDepths(forest)` などで事前計算したマップを渡すと、
   * 繰り返し呼び出す場合でも処理を O(n) に保てる。
   */
  readonly depths?: ReadonlyMap<FeatureId, number>;
  /** 全体しきい値 N。呼び出し側または UI の境界でクランプ済みの値を受け取る。 */
  readonly globalThreshold: number;
  /** 個別フォーカスの設定（縦方向領域、M、強調）。指定しない場合は {@link NO_FOCUS}。 */
  readonly focus?: FocusConfig;
}

/**
 * 評価済みの各地物について、統合された単一の判定を構築する（受け入れ基準 4）。
 * - 有効なフォーカスの縦方向領域内にある地物は、M（focus.depth）に従い、focus.emphasize が真なら
 *   強調される。
 * - それ以外の地物は、全体しきい値 N に従う。
 *
 * 優先順位の規則は固定されている（規約固定、教訓 5.29）。縦方向領域内は M、外は N とする。
 * どちらの経路も同じ `classifyAtThreshold` を通るため、集約や省略の扱いが全体経路とフォーカス経路で
 * 食い違うことはない（教訓 5.30 過少共有の戒め）。Aggregate の判定では、自身の ID を集約対象として
 * 指定する。U19 はその形状を U08 経由で解決する。
 *
 * 純粋関数であり、新しい Map を作成して返す。入力は変更しない。
 */
export function buildDisplayDecisions(input: DisplayDecisionInput): DisplayDecisionMap {
  const { forest, globalThreshold } = input;
  const focus = input.focus ?? NO_FOCUS;

  // 起点がフォレスト内の存在する地物に対応する場合だけフォーカスを有効にする。
  // 古い起点の場合は空の領域になり、全体しきい値だけを使う代わりの処理になる（受け入れ基準 3、
  // 教訓 5.5）。
  const region =
    focus.originId !== null
      ? verticalRegion(forest, focus.originId)
      : new Set<FeatureId>();
  const focusActive = region.size > 0;

  const decisions = new Map<FeatureId, DisplayDecision>();
  for (const featureId of forest.orderedIds) {
    const depth = input.depths?.get(featureId) ?? derivedDepth(forest, featureId);
    const inRegion = focusActive && region.has(featureId);
    const threshold = inRegion ? focus.depth : globalThreshold;
    // `ownsShape` は、この地物が子の持たない自身の形状を持つかどうかを表す。
    // 純粋な集約地物は自身の形状を持たず（FR-35 により、その領域は子の和）、
    // それ以外の種別は自身の形状を持つ。追加の入力を不要にするため、フォレスト自身が持つ地物
    // マップから読み取る（単一真実源）。
    const ownsShape = forest.byId.get(featureId)?.kind !== FEATURE_KIND.Aggregate;
    const verdict = classifyAtThreshold(
      depth,
      threshold,
      hasChildren(forest, featureId),
      ownsShape,
    );
    const emphasized = inRegion && focus.emphasize;

    decisions.set(
      featureId,
      verdict === DISPLAY_VERDICT.Aggregate
        ? { featureId, verdict, rollUpTargetId: featureId, emphasized }
        : { featureId, verdict, emphasized },
    );
  }
  return decisions;
}

/**
 * U19 が描画すべき ID（verdict !== Omitted）をフォレスト順で返す補助関数。
 * 省略された地物は描画指示に含まれない（受け入れ基準 1: 省略は描画指示に現れない）。
 */
export function drawableIds(decisions: DisplayDecisionMap): FeatureId[] {
  const out: FeatureId[] = [];
  for (const [id, d] of decisions) {
    if (d.verdict !== DISPLAY_VERDICT.Omitted) out.push(id);
  }
  return out;
}
