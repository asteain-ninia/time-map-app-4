// U40 と U24 を接続するアダプター。実際のポインター入力から U24 の純粋なドラッグセッション状態
// 機械を駆動する {@link EditSessionPort} の具体実装である（受け入れ基準9、教訓 5.7）。
//
// レビュー（教訓 5.7「ロジックがあっても UI から呼ばれず機能しない状態を作らない」）により、
// U24 の確定処理（`confirmRelease` から U13 へ）はドメインの検査からだけでなく UI から
// 到達できる必要がある。このアダプターがその接続を担う。
// {@link PointerDispatcher} が begin / update / release / cancel を呼び出し、
// このアダプターがそれぞれを対応する U24 の呼び出しへ変換する。
//
// - begin: `beginDrag` を呼び、押下位置の世界座標で一時的なセッションを開く。
// - update: `updateDrag` を呼び、エッジ滑りや吸着の軽量パスを実行する（依存が注入されていれば
//   `constrainSlide` と `decideSnap` を使い、共有状態は変更しない）。
// - release: 実際にドラッグされたときだけ確定処理を実行する。
//   クリック（`wasDrag === false`）は確定せずに破棄する。
//   U24 のクリックとドラッグの判定には dispatcher や U22 と同じ単一のしきい値を使うため、
//   クリック時に意図しない編集や元に戻す履歴は残らない（教訓 5.30、5.24）。
// - cancel: `discardDrag` を呼び、すべての終了経路で一時状態を破棄する（教訓 5.2）。
//
// このアダプターは薄い接着層にとどめる。画面座標から世界座標への変換、移動する頂点本体、
// 整合性チェックのポート、変更後のスナップショット、U10 の近傍候補クエリ、U16 の吸着距離、
// 世界座標から画面座標への変換といったドメインの詳細はすべて注入される。
// そのためこのモジュールは呼び出し順序のみを管理し、層をまたぐ契約は型で固定される（教訓 5.33、
// 5.34）。ルールの単一の真実源は引き続き U24 の純粋関数である。
//
// 辺からの頂点追加（FR-87）: U22 の {@link HitResult} はアクティブ地物の辺中点への当たりを表す Edge
// 種別を持つようになったため、このアダプターは {@link EDIT_TOOL.EdgeAdd} も駆動する。
// 辺に当たると、注入された {@link EditSessionAdapterDeps.nextVertexId} で新しい頂点 ID を採番する。
// 追加や分割ツールと同じ共有採番器なので ID は衝突しない。
// そして、予約した頂点を確定時に辺へ挿入するドラッグセッションを開く（`buildEditSnapshot` から
// `addVertexToLine` または `addVertexToLeafRing`）。予約 ID がそのままセッションのドラッグ対象頂点
// （drag-session の `beginDrag`）になるため、エッジ滑り・吸着・共有化といった頂点移動の軽量
// パスをそのまま再利用できる。したがってこのアダプターは、当たり判定の契約が表せる 3 つの道具、
// すなわち VertexMove（頂点ハンドルへの当たり）、FeatureMove（アクティブ地物の本体への当たり）、
// EdgeAdd（アクティブ地物の辺ハンドルへの当たり）について `confirmRelease` を駆動する。

import {
  EDIT_TOOL,
  beginDrag,
  constrainSetSlide,
  constrainSlide,
  decideSnap,
  discardDrag,
  RELEASE_OUTCOME,
  movingVertexIds,
  prepareRelease,
  runReleaseProcess,
  setDeltaAdmitsSnap,
  updateDrag,
  type BoundaryEdge,
  type CandidateTerminal,
  type DragSession,
  type DragTarget,
  type EditTool,
  type FeatureSnapshot,
  type MovingRing,
  type MovingVertexConstraint,
  type ParentContainment,
  type ReleaseOutcome,
  type ReleaseProcess,
  type SlideResult,
  type SnapCandidate,
  type SnapDecision,
  type WorldToScreen,
} from '../../domain/editing';
import {
  HIT_KIND,
  companionVertexIdsFor,
  type HitResult,
  type SelectionState,
} from '../../domain/selection';
import type { WorldCoordinate } from '../../domain/coordinate';
import { PROCESS_STATUS, type EditProposal, type ProcessResult } from '../../domain/consistency';
import type { TimePoint } from '../../domain/time/time-point';
import type { FeatureId, RingId, VertexId } from '../../domain/ids';
import type { ScreenPoint } from '../../render';
import type { EditSessionPort } from './ports';
import { touchedBoundaries } from './slide-highlight';

/**
 * ドラッグの 1 フレーム分のエッジ滑りと吸着の軽量処理で使う、U10 で絞り込んだ近傍候補の集合。
 * ホストが現在のプレビュー位置の周囲を U10 の空間インデックスで絞り込んだ結果を渡すため、この
 * アダプターは全地物を走査しない（教訓 5.3、5.4）。空集合は「このフレームでは近くに何もない」ことを
 * 表す正常な値であり、null は返さない（教訓 5.18）。
 */
/**
 * 確定処理をツールごとに選ぶ型（B138）。単一の編集ポートが頂点の移動・面情報の移動・辺からの
 * 頂点追加を確定するため、呼び出し先を 1 つにまとめると操作名も 1 つに固定されてしまう。以前は
 * 既定の「素性の変更」になっていた。ボタンを押したときに決まったツール（`session.target.tool`）で
 * 選ぶ。
 */
export interface ReleaseProcessByTool<S> {
  readonly ports?: undefined;
  readonly runProcess?: undefined;
  /**
   * 結果は 1 度だけ `onFinished` へ渡す。計算中に描画へ制御を譲った場合、`onFinished` が
   * 呼ばれるのはボタンを離した後の別の実行になる。中止した場合や前提が変わった場合は `undefined` を
   * 渡す。
   */
  readonly startProcessFor: (
    tool: EditTool,
  ) => (
    proposal: EditProposal<FeatureSnapshot>,
    onFinished: (result: ProcessResult<S> | undefined) => void,
  ) => void;
}

export interface SlideSnapNeighbours {
  /** ドラッグの前に頂点があった位置（辺に足す頂点は辺の中点）。押した点と同じ周の経度。`SlideInput` の `origin` に渡す。 */
  readonly origin?: WorldCoordinate;
  /** 近傍の末端地物の境界辺。`constrainSlide` の衝突判定に使う。 */
  readonly edges: readonly BoundaryEdge[];
  /** 近傍の末端地物のポリゴン。t=0 および端点での包含チェックに使う。 */
  readonly candidates: readonly CandidateTerminal[];
  /** ドラッグ中の頂点と共有できる近傍の頂点。`decideSnap` に使う。 */
  readonly snapCandidates: readonly SnapCandidate[];
  /**
   * ドラッグ中の地物の穴または飛び地の頂点に対する逆包含の制約（受け入れ基準6 第4項、FR-89）。
   * 通常の外周・線情報・点情報の頂点では省略する。
   */
  readonly containment?: ParentContainment;
  /** B173: つかんだリングだけではこれらの親側の制約がすべてそろわなかったことを示す印。 */
  readonly checkSharedParentSnap?: true;
  /**
   * FR-80 × FR-28 / FR-89（N725-9 集合デルタ拘束）: 剛体として一緒に動く残りの頂点集合の情報。
   * 主頂点の確定済みの元位置と、随伴頂点ごとの障害物のまとまり（各随伴頂点の移動経路の周囲に絞り
   * 込んだもの）を持つ。随伴頂点が実際にある操作でのみ設定し、単一頂点のドラッグでは省略する。
   * 省略された場合、アダプターは N725-9 以前の処理をそのまま実行する。
   */
  readonly movingSet?: {
    readonly primaryFrom: WorldCoordinate;
    readonly companions: readonly MovingVertexConstraint[];
  };
}

/**
 * アダプターがアプリの他の部分から必要とする依存のまとまり。
 * すべて注入することで Node 単体での接続テストが可能になり、ドメインのルールをここで再実装せずに
 * 済む。
 *
 * 確定処理の呼び方には、{@link ReleaseProcess}（`ports` をそのまま渡すか、呼び出し先が提案に結び
 * 直して実行する `runProcess`）と、道具ごとに選ぶ {@link ReleaseProcessByTool} がある。
 * 本番では道具ごとに選ぶ。束ね側の `.ports` は重なり検出が空であるためである（教訓 5.101）。
 * また操作名を道具ごとに変えるためである（B138）。
 */
export type EditSessionAdapterDeps<S> = (ReleaseProcess<S> | ReleaseProcessByTool<S>) & {
  /** 画面座標を世界座標に変換する（U17 の逆変換）。 */
  readonly screenToWorld: (point: ScreenPoint) => WorldCoordinate;
  /**
   * 末端地物の頂点が属するリング。末端地物の頂点ドラッグのときだけ返し、それ以外は undefined を
   * 返す。
   */
  readonly ringIdForVertex?: (hit: Extract<HitResult, { kind: typeof HIT_KIND.Vertex }>) => RingId | undefined;
  /**
   * {@link EDIT_TOOL.EdgeAdd} の操作で作る頂点のために予約する ID を採番する（FR-87）。
   * 辺ハンドルの押下ごとに 1 回呼ばれる。同じ ID が確定時に辺へ挿入されるため（`buildEditSnapshot`
   * から `addVertexToLine` または `addVertexToLeafRing`）、ドラッグ中はその ID を頂点移動と同様に
   * ドラッグ対象の頂点として扱える（吸着や共有化候補の対象になる）。
   * 構成ルートが持つプロジェクト共通の単一採番器（追加や分割ツールも同じものを使う）を
   * 共有するために注入する。これにより、新規に予約した ID は保存済みデータと衝突しない
   * （教訓 5.37）。未指定の場合、辺への当たりではセッションを開始しない。
   * 予約 ID なしでは辺からの頂点追加を正しく開始できないためである（教訓 5.7）。
   *
   * 頂点や地物の移動でも同じ関数を使い、動く頂点ごとの新しい ID を押下時点で予約する（頂点不
   * 変化）。未指定の場合、移動は予約なしで始まり、従来どおり同じ ID のまま動く。
   */
  readonly nextVertexId?: () => VertexId;
  /**
   * 地物をドラッグするときに動く頂点 ID の一覧を返す。押下時点で読み出す。
   * 地物の移動で動く頂点ごとに新しい ID を予約するために使う（頂点不変化）。
   * 集約地物は自分の頂点を持たないため、計画上の動く頂点（下位の末端地物の頂点のうち、
   * 外部と共有していないもの）を渡す。
   *
   * 未指定の場合、地物の移動は予約なしで始まり、従来どおり同じ ID のまま動く。
   * 頂点の移動では主頂点と随伴頂点が押下時点で分かるため、この関数は不要である。
   */
  readonly featureVertexIds?: (featureId: FeatureId) => readonly VertexId[];
  /**
   * 地物本体への当たりで地物全体の移動を開始するかどうかを判定する（受け入れ基準2、FR-88）。
   * これが true を返したときだけ {@link EDIT_TOOL.FeatureMove} のセッションを開始する。
   * 通常は、その本体がアクティブ地物または選択中の地物に属し、かつ編集モードが移動を許可している
   * 場合である。未指定または false の場合、本体への当たりは U22 の通常の選択のみとなり、
   * `begin` は false を返して確定処理は行われない。
   */
  readonly featureMoveAllowed?: (
    hit: Extract<HitResult, { kind: typeof HIT_KIND.FeatureBody }>,
  ) => boolean;
  /**
   * U22 の現在の頂点選択状態を返す（FR-80 複数頂点同時移動）。押下時に最新の値を読み出す。
   * この選択に含まれる頂点をつかんだ場合（かつ選択がつかんだ地物に属する場合。
   * FR-81）、選択中の頂点全体が 1 つの剛体ドラッグになる。
   * つかんだ頂点が主頂点になり、残りは `companionVertexIds` として追従する。
   * 判定ルール自体は U22 の {@link companionVertexIdsFor} を使い、ここでは再実装しない
   * （教訓 5.29）。
   *
   * 未指定の場合（単体テストや選択状態を持たないホスト）、すべての頂点押下は従来の単一頂点
   * 移動になる。それ以外の挙動は変わらない。
   */
  readonly vertexSelection?: () => SelectionState;
  /** 編集を確定する歴史の錨の歴上点（FR-59）。 */
  readonly anchorTime: () => TimePoint;
  /** 確定時の検証に使う現在のドメイン状態。 */
  readonly currentState: () => S;
  /**
   * 現在のセッションから、確定処理に渡す変更後の完全なスナップショット（移動した頂点本体や地物
   * レコード）を作る。地物ストアと頂点ストアを持つのはホストだけなので、この生成処理はホスト側に
   * 置く。アダプターがセッションを渡すことで、スナップショットには最終的なプレビュー位置と有効な
   * 吸着の両方が反映され、残っている吸着を共有頂点のペアに変換できる（受け入れ基準12）。
   */
  readonly buildSnapshot: (session: DragSession) => FeatureSnapshot;
  /**
   * 確定時の検査（A5）が参照する、移動前のリング（連続した経度）。未指定の場合、1 回の移動量だけを
   * 使った粗い判定になる（増分 3 の手直し 2 回目。`buildMovingRings` が作る）。
   */
  readonly movingRings?: ((session: DragSession) => readonly MovingRing[]) | undefined;
  /**
   * U24 の確定結果（何もしない、または処理済み）を受け取るコールバック。
   * ホストはこれを使って確定済みの結果を反映し（そこから選択を再解決する。
   * 教訓 5.11）、競合や拒否を表示する。セッションを開始しなかった押下や、`wasDrag` の判定で
   * 破棄されたクリックでは呼ばれない。クリックでは確定処理が走らないためである。
   *
   * `tool` は確定した道具（B138）。重なりで停止した提案を適用する関数を、確定処理と同じ呼び出し
   * 先から取得するために渡す。`session` は確定処理に渡した最後のセッションの写し（破棄する
   * 前のもの）。何も変わらなかった場合（`NoOp`）は結果に地物が含まれないため、
   * どの地物に対する操作だったかをここから読む（B174）。
   */
  readonly onReleased: (outcome: ReleaseOutcome<S>, tool: EditTool, session: DragSession) => void;
  /**
   * ドラッグセッションの状態が変わるたびに現在のセッションを通知する（HB3-4）。`begin` と各
   * `update` では新しいセッション、`release` と `cancel` では `null`（一時状態が消えたこと）を
   * 渡す。ホストはこれを一時的な描画状態として保持し、再描画を予約することで、ドラッグ中の頂点や
   * 地物をプレビュー位置に描画しカーソルに追従させる。これがないと、確定済みの形状がドラッグ
   * 中ずっと押下位置に描かれ続け、離した瞬間に新しい位置へ跳ぶ（診断 HB3-4、教訓 5.7
   * 「ロジックがあっても UI から呼ばれず機能しない」）。この値は正本ではなく（確定は引き続き
   * {@link onReleased} で行う）、描画層が移動中の状態を示すための一時的なコピーにすぎない（受け入れ
   * 基準8、共有状態は変更しない）。セッションを開始しなかった押下（選択のみ）はプレビューしない。
   * `wasDrag` の判定で破棄されたクリックも、通常の解放と同じく `null` を通知してプレビューを
   * 終了する。
   */
  readonly onPreview?: (session: DragSession | null) => void;
  /**
   * 増分 8A（N-06）: 辺の中点ハンドルをクリックしたときに頂点を置く座標（その辺の中点）を返す。
   * 指定すると、辺からの頂点追加（EdgeAdd）でボタンを押して動かさずに離したとき、この座標へ頂点を 1
   * つ追加して確定する。ドラッグで追加するときと同じ `confirmRelease` を使うため、元に戻す履歴も 1
   * 単位になる。辺がすでに無い場合など undefined を返したときは何もしない。未指定の場合は
   * 従来どおり、クリックでは編集にならない。
   */
  readonly edgeClickPoint?: (session: DragSession) => WorldCoordinate | undefined;

  // --- エッジ滑り・吸着の軽量パスの依存（受け入れ基準6、12） ------------------
  //
  // 任意。これら 3 つがすべて渡されているとき、`update` はフレームごとにエッジ滑りと吸着の軽量
  // パスを実行する。これによりドラッグ中のプレビューは辺に制約され、画面上の近い吸着候補が
  // セッションへ渡されて `confirmRelease` の共有頂点ペア判定に使われる。
  // 欠けている場合、`update` はプレビュー更新のみの従来経路で動作し、計算できないエッジ滑りや吸着を
  // 行ったように振る舞うことはない。

  /** 世界座標を画面座標（px）に変換する。`decideSnap` 用の U17 の正変換である。 */
  readonly worldToScreen?: WorldToScreen;
  /** 現在の倍率で有効な吸着の半径（画面 px、`snapRadiusPx` を通した値）。0 以下なら吸着しない。 */
  readonly snapDistancePx?: () => number;
  readonly suppressedSnapTargets?: (id: VertexId, position: WorldCoordinate, radius: number, project: WorldToScreen) => readonly VertexId[];
  /**
   * 共有解除直後の吸着抑止（B421）について、ドラッグの開始と終了を通知する。
   * ドラッグ中に吸着距離の外へ出て解除された抑止は、ドラッグが確定したときだけ解除したままにする。
   * 取り消し・クリック・拒否など確定しなかったドラッグでは抑止を元に戻す。
   */
  readonly snapSuppressionDrag?: {
    readonly begin: () => void;
    readonly settle: (committed: boolean) => void;
  };
  /**
   * 現在のプレビューの世界座標の周囲について、U10 の空間インデックスから近傍候補の辺・末端地物・
   * 頂点の集合を取得する。1 フレーム分のエッジ滑りと吸着の入力になる。
   * セッションが有効で、かつドラッグ対象が単一頂点のときに限り、移動のたびに呼ばれる。
   * 地物全体の移動にはエッジ滑りや吸着の対象となる単一頂点がないため呼ばれない。
   */
  readonly neighboursAt?: (preview: WorldCoordinate, session: DragSession) => SlideSnapNeighbours;
};

/** いま動いている全部の頂点の位置。一緒に動く頂点は、主頂点と同じ量だけ動く（FR-80）。 */
function movingPositions(
  primary: WorldCoordinate,
  movingSet: SlideSnapNeighbours['movingSet'],
): readonly WorldCoordinate[] {
  if (movingSet === undefined) return [primary];
  const dLon = primary.lon - movingSet.primaryFrom.lon;
  const dLat = primary.lat - movingSet.primaryFrom.lat;
  return [primary, ...movingSet.companions.map((c) => ({ lon: c.from.lon + dLon, lat: c.from.lat + dLat }))];
}

/** 組み立てた提案を、`deps` で指定された方法で確定処理へ渡す。 */
function startRelease<S>(
  deps: EditSessionAdapterDeps<S>,
  tool: EditTool,
  proposal: EditProposal<FeatureSnapshot>,
  onFinished: (result: ProcessResult<S> | undefined) => void,
): void {
  if ('startProcessFor' in deps) deps.startProcessFor(tool)(proposal, onFinished);
  else onFinished(runReleaseProcess(deps, deps.currentState(), proposal));
}

/**
 * U24 の純粋なドラッグセッション関数を内部で使う {@link EditSessionPort} を生成する。頂点に当たった
 * 場合は頂点移動セッションを開始する（FR-88）。アクティブ地物の本体に当たった場合は、
 * {@link EditSessionAdapterDeps.featureMoveAllowed} が許可したときに限り地物全体の移動セッションを
 * 開始する（受け入れ基準2、FR-88）。それ以外に当たった場合は U22 の通常の選択のみとなり、`begin` は
 * false を返して確定処理は不要になる。現在有効な 1 件のセッションを一時状態としてここで保持し、
 * 終了するすべての経路で破棄する（教訓 5.2）。
 */
export function createEditSessionPort<S>(deps: EditSessionAdapterDeps<S>): EditSessionPort {
  // 進行中の単一セッション（null は待機中）。受け入れ基準9 に従い、begin で設定し release と cancel
  // で必ず消去する。
  let session: DragSession | null = null;
  // ボタンを離し、確定計算の完了を待っているドラッグ。待機中は `session` と同じ参照を指す。
  let confirming: DragSession | null = null;
  // 吸着抑止のドラッグが開始中かどうか。begin で true にし、すべての終了経路で 1 回だけ終了処理を
  // 行う。
  let suppressionDragActive = false;
  function settleSuppression(committed: boolean): void {
    if (!suppressionDragActive) return;
    suppressionDragActive = false;
    deps.snapSuppressionDrag?.settle(committed);
  }
  function outcomeCommitted(outcome: ReleaseOutcome<S> | undefined): boolean {
    return outcome?.kind === RELEASE_OUTCOME.Processed &&
      outcome.result.status === PROCESS_STATUS.Committed;
  }

  // HB3-4: ドラッグ中の形状をプレビュー位置でカーソルに追従させて描画し、release や cancel の終了
  // 時に消去できるよう、状態変化のたびに現在のセッションをホストへ通知する。
  // 確定結果ではない一時的な写しである（教訓 5.7）。
  function notifyPreview(): void {
    deps.onPreview?.(session);
  }

  /**
   * 動く頂点ごとに新しい ID を予約し、旧 ID から新 ID への対応を返す（頂点不変化）。
   * 辺からの頂点追加と同じ採番関数を通すため、保存済みの ID と衝突しない。
   * 採番関数がない場合や動く頂点がない場合は undefined（予約なし）を返す。
   * 同じ ID が重複して渡されても予約は 1 つだけ作る。
   */
  function reserveMovedVertexIds(
    vertexIds: Iterable<VertexId>,
  ): ReadonlyMap<VertexId, VertexId> | undefined {
    if (deps.nextVertexId === undefined) return undefined;
    const renames = new Map<VertexId, VertexId>();
    for (const id of vertexIds) {
      if (!renames.has(id)) renames.set(id, deps.nextVertexId());
    }
    return renames.size === 0 ? undefined : renames;
  }

  function targetFromHit(hit: HitResult): DragTarget | null {
    if (hit.kind === HIT_KIND.Vertex) {
      const ringId = deps.ringIdForVertex?.(hit);
      // FR-80: 現在の選択に含まれる頂点を押した場合、選択中の頂点全体を 1 つの剛体、かつ 1 回の
      // 編集操作としてドラッグする。一緒に動く頂点は U22 の選択（描画済みの確定済み頂点のみを
      // 保持する）から得た確定済み ID であり、これは HB4-2 の「moves with this drag」障害物
      // フィルタが要求する条件に合致する。
      const selection = deps.vertexSelection?.();
      const companionVertexIds =
        selection === undefined
          ? undefined
          : companionVertexIdsFor(selection, hit.featureId, hit.vertexId);
      const movedVertexRenames = reserveMovedVertexIds([
        hit.vertexId,
        ...(companionVertexIds ?? []),
      ]);
      return {
        tool: EDIT_TOOL.VertexMove,
        featureId: hit.featureId,
        vertexId: hit.vertexId,
        ...(ringId !== undefined ? { ringId } : {}),
        ...(companionVertexIds !== undefined ? { companionVertexIds } : {}),
        ...(movedVertexRenames !== undefined ? { movedVertexRenames } : {}),
      };
    }
    if (hit.kind === HIT_KIND.FeatureBody) {
      // アクティブ地物の本体に当たった場合は地物全体の移動になる（受け入れ基準2、FR-88）。
      // アクティブ地物でない場合や移動が許可されていない場合に U22 の通常の選択として扱うため、
      // ホスト側の判定で制御する。
      if (deps.featureMoveAllowed?.(hit) === true) {
        const movedVertexRenames = reserveMovedVertexIds(
          deps.featureVertexIds?.(hit.featureId) ?? [],
        );
        return {
          tool: EDIT_TOOL.FeatureMove,
          featureId: hit.featureId,
          ...(movedVertexRenames !== undefined ? { movedVertexRenames } : {}),
        };
      }
      return null;
    }
    if (hit.kind === HIT_KIND.Edge) {
      // アクティブ地物の辺の中点に当たった場合は、頂点を 1 つ追加するドラッグを開始する（FR-87）。
      // ここで新しい頂点 ID を予約しておく。確定時には同じ ID が辺へ挿入される（`buildEditSnapshot`
      // から `addVertexToLine` または `addVertexToLeafRing`）。そのためドラッグ中は頂点移動と同様に
      // エッジ滑り・吸着・共有化ができる（drag-session はこの ID をドラッグ対象頂点として扱う）。
      // 採番器がない場合は予約 ID を作れず正しく開始できないため、不完全な編集にせず通常の
      // 選択にとどめる。
      if (deps.nextVertexId === undefined) return null;
      const newVertexId = deps.nextVertexId();
      return {
        tool: EDIT_TOOL.EdgeAdd,
        featureId: hit.featureId,
        startVertexId: hit.startVertexId,
        endVertexId: hit.endVertexId,
        newVertexId,
        ...(hit.ringId !== undefined ? { ringId: hit.ringId } : {}),
      };
    }
    return null; // 空白または未対応の対象は U22 の選択のみ。
  }

  /**
   * 1 フレーム分のエッジ滑りおよび吸着の軽量経路を計算する（受け入れ基準6 / 12）。
   * それができない場合は、プレビュー更新のみを行う代わりの処理とする。次のセッションを返す。
   * 軽量経路を使うのは、必要な依存関係が注入されており、かつ単一の頂点を既知の ID で
   * ドラッグしている場合のみである。`constrainSlide` と `decideSnap` は頂点を基準とする計算であり、
   * 地物全体の移動は全頂点を同一ベクトルで動かすため、エッジ滑りや吸着の対象となる単一の点を
   * 持たない。
   *
   * FR-80 × FR-89/FR-31 複数頂点ドラッグでどの頂点をエッジ滑り・吸着の対象とするか（裁定 N725-9 /
   * N725-10、2026-07-25）。要件は「同一ベクトル」による移動を定めるが拘束の意味までは
   * 定めていなかったため、次のように決めた。利用者がつかんだ主頂点のみをエッジ滑りと吸着の
   * 対象とし、移動方向を決める。随伴する頂点は主頂点の最終的な変位にそのまま従って剛体として動く。
   * 随伴頂点を個別に滑らせると頂点ごとに移動量が異なり、選択範囲がゆがんでしまう。
   * この方式により `draggedVertexId` が吸着と共有化の単一の基準として保たれる（教訓 5.29）。
   *
   * 随伴頂点が決めるのは移動量である。集合全体が障害物の手前で止まるよう、共有ベクトルを
   * 短縮できる。この点は以前は未実装の隙間だったが、現在は解決している。
   * 詳細は下の N725-9 の説明を参照すること。
   *
   * 解決済み: N725-9 集合デルタ拘束（裁定 2026-07-25、実装済み）。
   * 以前の既知の隙間は次のとおりだった。`neighboursAt` が主頂点のプレビュー周囲だけを検索し、
   * `constrainSlide` が 1 点だけを拘束していた。そのため N 頂点のドラッグでは N−1 個の頂点が FR-28
   * の衝突判定や FR-89 の包含検査を通らなかった。結果として、随伴頂点が隣接する末端地物の
   * 内部にそのまま確定されるおそれがあった。例えば 2 頂点選択の v0 をつかんで東へドラッグすると、
   * 検索処理は v1 の移動先にある末端地物を参照しなかった。FR-28 と FR-89 は必須要件である。
   * 当時は編集バインディングの `detectSpatial` が `() => []` だったため、後段でも検出されなかった。
   * なお 2026-10-31 の B98 以降は、確定時にバインディングの `startProcess` が走る。
   * そのため各フレームのエッジ滑りをすり抜けた形状も、確定時の重なり検出で止められる。
   * エッジ滑りは各フレームのプレビュー用にとどまり、確定処理が最終的な検査となる（教訓 5.102）。
   *
   * 決定内容「方向は主頂点、量は集合の交叉」: 主頂点のみがエッジ滑りと吸着を行い、
   * 移動方向を決める。移動するすべての頂点は、結果の剛体ベクトルをスカラー s ∈ [0,1] で
   * 短縮することだけができる。これが移動量の取り分である。確定する移動量は s* · d となる。
   * s* は、すべての移動頂点について d 方向に許容される区間を交差させて求めた値である。
   * 「選択セット全体を同一ベクトル」は文字どおり保たれる。
   * 随伴頂点に独自のベクトルを与えないため形状がゆがまず、1 回の走査で済む。
   * 不動点反復は不要である。スカラーだけで十分であることを示す数学的説明と星形領域の議論は、
   * 実装側の {@link constrainSetSlide} に置いてある。
   *
   * この層の役割は順序制御だけである。随伴頂点ごとの障害物情報は `neighbours.movingSet` として
   * 届く。これは U10 の検索処理の役割である。区間の交差計算はドメイン層の役割である。
   * このアダプターは、(a) 随伴頂点が実際にある場合に `constrainSetSlide` へ振り分け、
   * (b) 短縮後の位置で吸着を判定する、の 2 点のみを行う。
   * この順序が細部ではなく要件である理由は、下の吸着呼び出しの注釈を参照すること。
   *
   * 残るリスクとして隠さず記録する。確定済みの位置がすでに FR-28/FR-89 に違反している移動頂点は、
   * 操作全体を拒否せず交差計算から除外する。破損または修復済みのデータが該当する。
   * 損傷した地物のドラッグをすべて止めてしまうと、HB4-2 の押下点固着と同じ不具合が
   * 再発するためである。
   */
  function applyMove(live: DragSession, preview: WorldCoordinate): DragSession {
    const canSlideSnap =
      deps.neighboursAt !== undefined &&
      deps.worldToScreen !== undefined &&
      deps.snapDistancePx !== undefined &&
      live.draggedVertexId !== undefined;

    if (!canSlideSnap) {
      // 各フレームの軽量なプレビュー更新のみを行う。共有状態は変更しない（教訓 5.22）。
      return updateDrag(live, { preview });
    }

    const neighbours = deps.neighboursAt!(preview, live);
    const movingSet = neighbours.movingSet;
    const slideInput = {
      start: live.start,
      ...(neighbours.origin !== undefined ? { origin: neighbours.origin } : {}),
      target: preview,
      edges: neighbours.edges,
      candidates: neighbours.candidates,
      ...(neighbours.containment !== undefined ? { containment: neighbours.containment } : {}),
    };
    // エッジ滑りを行う。生のプレビュー位置を近隣の境界に対して拘束する（FR-28 / FR-89）。
    // FR-80 に従い、操作に随伴頂点がある場合は集合全体の変位を拘束する（N725-9）。
    // `constrainSetSlide` は最初に同じ単一点のエッジ滑りを実行し、その後にベクトルを
    // 短縮するだけである。そのため、随伴頂点が無いドラッグの結果はどちらの経路を通ってもバイト
    // 単位で一致する。
    const slid: SlideResult =
      movingSet === undefined || movingSet.companions.length === 0
        ? constrainSlide(slideInput)
        : constrainSetSlide({
            ...slideInput,
            primaryFrom: movingSet.primaryFrom,
            companions: movingSet.companions,
          });
    // 拘束後の位置に対して画面座標の近接による吸着を行う（FR-31）。
    // この操作で移動するすべての頂点を除外する。これにより、主頂点が自身の移動前 ID に
    // 吸着することを防ぐ。さらに FR-80 において自身の随伴頂点にも吸着しないようにする。
    // 随伴頂点に吸着すると選択範囲が 1 点につぶれ、1 つの地物の 2 頂点が同じ点として
    // 共有されてしまう。
    //
    // N725-9 条件 (i): ここでいう拘束後とは集合の短縮後も含む。
    // 吸着判定を短縮後の位置で意図的に行う。吸着は「主頂点が候補の上に正確に乗る」ことを意味し、
    // 離した時点で共有ペアへ昇格される（`decideSharePairAtRelease`）。
    // 短縮前の位置で判定すると、随伴頂点が障害物に当たって主頂点が候補から引き戻されても共有
    // ペアだけが残り、どちらも実際には占めていない点に 2 頂点が結合されてしまう。
    // 1 つの位置に対して 1 回の判定を行う。
    const radius = deps.snapDistancePx!();
    const suppressed = deps.suppressedSnapTargets?.(live.draggedVertexId!, slid.position, radius, deps.worldToScreen!) ?? [];
    const moving = movingVertexIds(live);
    let snap: SnapDecision | null = decideSnap({
      draggedPosition: slid.position,
      candidates: neighbours.snapCandidates,
      snapDistancePx: radius,
      toScreen: deps.worldToScreen!,
      exclude: suppressed.length === 0 ? moving : new Set([...moving, ...suppressed]),
    });

    // N725-9 必須3。吸着によって剛体性を壊してはならない。
    // 残った共有吸着は、離した時点で主頂点を吸着先の頂点に結合する（`decideSharePairAtRelease` →
    // `applySharePair` が主頂点を吸着先へまとめる）。そのため集合全体は、短縮されたプレビュー
    // 変位ではなく d_snap = snapPos − primaryFrom だけ変位して確定される。
    // 随伴頂点の障害物によって主頂点のプレビューが引き戻されている状態（slid.position ≠
    // snapPos）で、随伴頂点を短縮ベクトルのまま残して主頂点だけ吸着先へ飛ばすと、
    // 集合がゆがみ「移動ベクトル = 主頂点変位」が崩れる（裁定 N725-10）。
    // そのため複数頂点のドラッグでは、d_snap をすべての随伴頂点に対して再検証して整合を取る。
    // - すべての随伴頂点で妥当なら、有効なプレビュー座標は snapPos になる。
    //   `moveDraggedVertexSet` が随伴頂点を同じ d_snap で運び、集合は剛体のまま同一ベクトルを
    //   維持する。
    // - いずれかの随伴頂点が障害物に押し込まれるなら、吸着を破棄する（「拘束 > スナップ」）。
    //   短縮後のプレビュー座標を維持し、集合を手前で止める。
    //
    // 単一頂点の場合も同じく、吸着中の作成中の形は吸着先に乗せる（B102）。
    // 離したときに吸着先の座標で確定されるため、手元に残したままだと離した瞬間に座標が飛んで見え、
    // 作成中の形と確定結果が一致しない。
    let previewOut = slid.position;
    if (snap !== null) {
      const snapVertexId = snap.vertexId;
      const snapTarget = neighbours.snapCandidates.find((c) => c.vertexId === snapVertexId);
      if (snapTarget !== undefined) {
        const admitted =
          movingSet === undefined ||
          movingSet.companions.length === 0 ||
          setDeltaAdmitsSnap(movingSet.primaryFrom, snapTarget.position, movingSet.companions, slid.position.lon - live.start.lon);
        // B173: 吸着によって共有頂点が新たに考慮対象の親を通過してはならない。移動する親の外周を、
        // 直前の生のカーソル位置ではなく吸着先の位置で作成し、同じエッジ滑り規則を適用する。
        // 共有された外周や穴の辺上で、以前は検出漏れだった親が 1 つだけ見つかった場合も同様とする。
        let parentAdmits = true;
        if (admitted && neighbours.checkSharedParentSnap === true) {
          const atSnap = deps.neighboursAt!(snapTarget.position, live);
          const checked = constrainSlide({
            start: live.start,
            ...(atSnap.origin === undefined ? {} : { origin: atSnap.origin }),
            target: snapTarget.position,
            edges: atSnap.edges,
            candidates: atSnap.candidates,
            ...(atSnap.containment === undefined ? {} : { containment: atSnap.containment }),
          });
          parentAdmits = checked.position.lon === snapTarget.position.lon && checked.position.lat === snapTarget.position.lat;
        }
        if (admitted && parentAdmits) {
          previewOut = snapTarget.position; // 剛体を維持し、随伴頂点を d_snap で移動させ、主頂点を吸着先へ結合する。
        } else {
          snap = null; // 拘束を優先し、集合全体を妥当に移動できない吸着を破棄する。
        }
      }
    }
    return updateDrag(live, {
      preview: previewOut,
      slide: { boundaries: touchedBoundaries(slid.boundaries, movingPositions(previewOut, movingSet)), collided: slid.collided },
      snap,
    });
  }

  /**
   * ドラッグを破棄し、作成中の形の表示を消す。すべての終了経路がここを通る（教訓 5.2）。
   * 確定しなかったドラッグで解除された吸着の抑制は元に戻す（B421）。
   */
  function endSession(committed: boolean): void {
    session = discardDrag();
    confirming = null;
    settleSuppression(committed);
    notifyPreview();
  }

  /**
   * 離した操作を確定する。処理は途中で描画に制御を譲ることがあり、その間はドラッグ状態を保って移動
   * 先の位置に描画したままにする。作成中の形を消してから結果を渡すため、確定した形が次のフレームに
   * 表示される。結果が `undefined`（キャンセルされた、または前提が変わった）なら、
   * 何も渡さずドラッグ前の状態に戻す。
   */
  function confirm(released: DragSession, forceChanged: boolean): void {
    const tool = released.target.tool;
    session = released;
    const settle = (outcome: ReleaseOutcome<S> | undefined): void => {
      if (session !== released) return; // 計算中に取り消されたドラッグの結果は受け取らない。
      endSession(outcomeCommitted(outcome));
      if (outcome !== undefined) deps.onReleased(outcome, tool, released);
    };
    const rings = deps.movingRings?.(released);
    const { proposal, settled } = prepareRelease({
      session: released,
      anchorTime: deps.anchorTime(),
      snapshot: deps.buildSnapshot(released),
      forceChanged,
      ...(rings === undefined ? {} : { movingRings: rings }),
    });
    if (settled !== undefined) {
      settle(settled);
      return;
    }
    confirming = released;
    startRelease(deps, tool, proposal, (result) => {
      settle(result === undefined ? undefined : { kind: RELEASE_OUTCOME.Processed, result, proposal });
    });
    if (confirming === released) notifyPreview(); // 計算が描画に制御を譲ったため、離した位置の形を表示したままにする。
  }

  return {
    begin(hit: HitResult, point: ScreenPoint): boolean {
      if (confirming !== null) return false; // 前のドラッグを確定する計算がまだ終わっていない。
      settleSuppression(false); // 前のドラッグが残っていたら、未確定のまま終了する。
      const target = targetFromHit(hit);
      if (target === null) {
        session = null;
        return false;
      }
      session = beginDrag(target, deps.screenToWorld(point));
      if (session.draggedVertexId !== undefined && deps.snapSuppressionDrag !== undefined) {
        deps.snapSuppressionDrag.begin();
        suppressionDragActive = true;
      }
      notifyPreview(); // HB3-4: 押下位置で一時的なプレビューを開始する。
      return true;
    },

    update(point: ScreenPoint): void {
      if (session === null || confirming !== null) return; // 有効なセッションがない（選択のみの押下）。
      session = applyMove(session, deps.screenToWorld(point));
      notifyPreview(); // HB3-4: このフレームで形状をカーソルに追従させる。
    },

    release(point: ScreenPoint, wasDrag: boolean): void {
      if (session === null || confirming !== null) return;
      // クリックとドラッグの判定は 1 か所にまとめる（教訓 5.30）。
      // ディスパッチャーがすでに `DRAG_THRESHOLD_PX` を基準にこの操作を判定している。
      // クリック（`wasDrag === false`）は形状の編集ではないため、確定せずに破棄する。
      // これにより、1〜3px のしきい値未満のぶれが非ゼロの世界座標の変位に丸められて、
      // 意図しない編集や元に戻す履歴として確定されることを防ぐ（受け入れ基準9 / 教訓 5.24）。
      // 確定処理に達するのは実際のドラッグのみである。
      if (!wasDrag) {
        // 増分 8A（N-06）: 辺の中点ハンドルのクリックは「その辺の中点に頂点を足す」操作である。
        // 追加する座標は押した点ではなく、形状を変えないよう辺の正確な中点とする。
        // 確定処理は下のドラッグと同じ経路を通り、元に戻す操作の 1 単位になる。
        // 押した点と中点が偶然一致していても、頂点の追加は変更として扱う。
        const at =
          session.target.tool === EDIT_TOOL.EdgeAdd
            ? deps.edgeClickPoint?.(session)
            : undefined;
        if (at !== undefined) {
          confirm(updateDrag(session, { preview: at }), true);
          return;
        }
        endSession(false); // 全経路で破棄し、クリックでは何も確定しない（教訓 5.2）。
        return;
      }
      // 最後の座標をエッジ滑りと吸着の軽量経路に通してから、完了処理を実行する（受け入れ基準9 /
      // 教訓 5.7）。開始位置へ戻るドラッグを除外する `prepareRelease` の変更有無の検査はそのまま
      // 働くが、クリックがここに到達することはない。
      confirm(applyMove(session, deps.screenToWorld(point)), false);
    },

    cancel(): void {
      endSession(false); // 一時的な状態を破棄し、確定処理は実行しない（教訓 5.2 / HB3-4）。
    },
  };
}
