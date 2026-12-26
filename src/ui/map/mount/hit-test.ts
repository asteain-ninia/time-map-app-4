// UI 層（地図マウントの接続 / 当たり判定）: クリック位置から対象を解決し、選択・編集ドラッグ・右
// クリックメニューへ渡す関数群を組み立てる。
//
// 描画・当たり判定・矩形選択・ツールの吸着は、同じ 1 つの解決結果を参照する（教訓 5.29:
// 描かれているもの == 掴めるもの）。画面座標と世界座標の変換も、レンダラーの逆変換だけを使う。

import type { MutableRefObject } from 'react';

import type { AddHostPorts } from '../../add/host-ports';
import { createLiveShapeEditBinding, type LiveConsistencyBinding } from '../../consistency-binding';
import type { StartEditProcess } from '../../EditProcessHost';
import { UI_COMMAND_LABEL } from '../../shell/command-result';
import { EDIT_TOOL, featureVertexIds, type EditTool } from '../../../domain/editing';
import { featureByIdAt, leafAtPoint, verticesAt } from '../../live-lookup';
import {
  promotesOnContextMenu,
  suspendsContextMenu,
  type FocusOwner,
} from '../../shell/focus-owner';
import { TOOL_ID, toolShowsVertexHandles } from '../../shell/tools';
import { EDIT_MODE, type EditMode, type ToolId } from '../../state/session';
import type { AggregateMovePlan } from '../../../domain/editing/move';
import { aggregateMoveAt, aggregateMoveBlock, type AggregateMoveBlock } from '../aggregate-move';
import type { HitResult } from '../../../domain/selection';
import { createEditSessionPort } from '../edit-session-adapter';
import {
  buildEditSnapshot,
  buildMovingRings,
  ringIdForLeafVertex,
} from '../edit-session-snapshot';
import {
  liveHitTestAt,
  verticesInRectangle,
  verticesNearPoint,
  type NearVertexCandidate,
} from '../live-hit-test';
import {
  createLiveContextMenuPort,
  promoteHitToSelection,
} from '../live-context-menu-port';
import { createLiveSelectionPort } from '../live-selection-port';
import type { ContextMenuOpener } from '../MapContextMenu';
import type {
  ContextMenuPort,
  EditSessionPort,
  HitTester,
  SelectionPort,
} from '../ports';
import { createNeighboursQuery } from '../slide-snap-neighbours';
import { resolveDisplayFor } from '../display-resolution-cache';
import { edgeAddMidpoint } from '../edge-click';
import { grabRadiusPx } from '../grab-radius';
import { withRubberBand } from '../rubber-band';
import {
  createListPickOnce,
  describeNearVertices,
  preferListPick,
  type CandidateRelevantState,
  type DescribedVertexCandidate,
  type ListPick,
} from '../vertex-candidates';
import {
  worldToScreen as projectWorldToScreen,
  screenToWorld as unprojectScreenToWorld,
  type ScreenPoint,
} from '../../../render';
import {
  PROCESS_STATUS,
  type ConflictsPendingResult,
  type EditProposal,
  type ProcessResult,
  type RejectedResult,
} from '../../../domain/consistency/index';
import type { WorldCoordinate } from '../../../domain/coordinate';
import {
  RELEASE_OUTCOME,
  type EditRefusalKind,
  type FeatureSnapshot,
  snapRadiusPx,
  vertexRenamesOfSnapshot,
} from '../../../domain/editing/index';
import { reportVertexCarryForward } from '../../../domain/editing/apply-proposal';
import { surveyLinesAt } from '../../../domain/survey/index';
import { FEATURE_KIND } from '../../../domain/feature';
import { getCalendar } from '../../../domain/time/calendar';
import type { FeatureId, RingId, VertexId } from '../../../domain/ids';
import {
  HIT_KIND,
  replaceVertices,
  withActiveFeature,
  type NextTargetPreference,
  type RectangleResolver,
} from '../../../domain/selection';
import type { TimePoint } from '../../../domain/time/time-point';
import type { MountDomainRoot, MountStore, MountTransients } from './shared';

/**
 * HB3-20 レビュー修正: 近傍候補の検索に使う最小の先読み距離（画面 px）。
 * 利用者が吸着を無効にした場合（`snapDistancePx=0`）でも、エッジ滑りの排他衝突判定を
 * 機能させるために設ける。フレームごとに現在のズーム倍率で世界座標の単位に変換する。
 */
const SLIDE_LOOKAHEAD_PX = 8;

/** この合成処理で使う暦設定（`ui/live-lookup.ts` と共通）。 */
const MOUNT_CALENDAR = getCalendar('gregorian');

/** `recordCommitRef` が持つ確定ハンドラの型（App.tsx 側の宣言と同型）。 */
type RecordCommit = (
  result: ProcessResult<MountDomainRoot>,
  preference: NextTargetPreference | undefined,
  anchorTime: TimePoint,
) => void;

/**
 * 頂点と辺のハンドルを描画しているかを返す。描画条件と当たり判定条件は同じ入力を使い、
 * `mount/render.ts` と同じ 2 つの値で判定する。
 */
function handlesDrawnFor(s: {
  readonly mode: EditMode;
  readonly activeTool: ToolId | null;
}): boolean {
  return s.mode !== EDIT_MODE.View && toolShowsVertexHandles(s.activeTool);
}

/** {@link createMountHitTest} の入力。 */
export interface MountHitTestOptions {
  /** 当たり判定が毎回読み直す唯一の U16 のセッションストア。 */
  readonly store: MountStore;
  /** カメラと表示領域の唯一の取得関数。描画と同じものを使う。 */
  readonly ports: AddHostPorts;
  /** 画面座標 → クライアント座標の逆変換に使う入力層の矩形。 */
  readonly hookTarget: HTMLElement;
  /** コンポーネント間で共有する可変の参照。編集プレビューの受け渡しに使う。 */
  readonly transients: MountTransients;
  /** FR-87 辺ハンドル追加が使う、プロジェクト共通の頂点 id 発行器。 */
  readonly nextVertexIdRef: MutableRefObject<(() => VertexId) | null>;
  /** U06 の差分書き戻しが使う、プロジェクト共通のリング id 発行器。 */
  readonly nextRingIdRef: MutableRefObject<(() => RingId) | null>;
  /** 確定した編集を 1 つの「元に戻す」単位として記録する関数。 */
  readonly recordCommitRef: MutableRefObject<RecordCommit | null>;
  /**
   * 確定の検査が編集を拒否したときに、理由を画面へ表示する関数（増分 3 の手直し A5 / A6）。
   * 無反応にせず、設計書 §H.5 の「消えない結果表示」へ出す。App.tsx が設定する。
   */
  readonly announceEditRefusalRef?: MutableRefObject<((reason: EditRefusalKind) => void) | null>;
  /**
   * 辺の中点をドラッグして離したにもかかわらず、押した位置のままで頂点が追加されなかったときに、
   * 理由を画面へ表示する関数（バグ狩り 2026-11-08 の 2 回目 1-7 / 教訓 5.86: 無反応をやめる）。
   * App.tsx が設定する。引数は辺の所有地物が線情報かどうかである。
   * 線情報の辺には「隣の地物の中へは引けない」という制約が無いため区別する（B174）。
   */
  readonly announceEdgeAddUnmovedRef?: MutableRefObject<((ownerIsLine: boolean) => void) | null>;
  /**
   * 「動かす」ツールで集約地物をドラッグして離したときに、移動できる対象が無い理由を画面へ表示する
   * 関数。確定には進まず、空の「元に戻す」履歴を積まない（教訓 5.24）。
   */
  readonly announceAggregateMoveBlockedRef?: MutableRefObject<
    ((block: AggregateMoveBlock) => void) | null
  >;
  /**
   * 「動かす」ツールで集約地物の移動を確定したことを画面へ表示する関数。
   * 移動した下位領域の数と、移動しなかった共有頂点の数を通知する。
   * より新しい年へも反映した場合は `carried` に値が入る。
   */
  readonly announceAggregateMovedRef?: MutableRefObject<
    | ((
        plan: AggregateMovePlan,
        carried: { readonly from: TimePoint; readonly to: TimePoint; readonly anchorCount: number } | null,
      ) => void)
    | null
  >;
  /**
   * 共有頂点の移動を、その年より新しい年の記録へも反映したことを画面へ表示する関数（増分 3 の手直し
   * 2 回目 / A1）。1 回目の手直しで引き継ぎ処理自体は実装したが、画面へ通知する接続が無かったため、
   * 利用者からは「この年しか直っていない」と誤認される状態だった。
   * これは現状分析 C1 と同じ「実装はあるが呼ばれない」型の欠陥である。
   */
  readonly announceCarryForwardRef?: MutableRefObject<
    ((from: TimePoint, to: TimePoint, anchorCount: number) => void) | null
  >;
  /**
   * 確定処理（U13）が編集を拒否したときに、理由を画面へ表示する関数（増分 8E / G-14）。
   * 穴や飛び地の形状を壊す編集はここで拒否される。App.tsx が設定する。
   */
  readonly announceEditRejectionRef?: MutableRefObject<((rejected: RejectedResult) => void) | null>;
  /** 確定の計算を開始する関数。時間のかかる計算は分割して進め、結果は非同期で返る（B490）。 */
  readonly startEditProcess: StartEditProcess;
  /**
   * 確定処理（U13）がドラッグ編集を重なりで停止したときに、競合解決ダイアログを開く関数（B98 /
   * FR-29 / FR-62）。停止した結果、検出に使ったバインディング（「適用」処理の生成に使う）、
   * および編集提案を渡す。App.tsx が設定する。未設定の場合、停止した編集は記録されずに終了する。
   */
  readonly openEditConflictRef?: MutableRefObject<
    | ((
        pending: ConflictsPendingResult<MountDomainRoot>,
        binding: LiveConsistencyBinding<FeatureSnapshot>,
        proposal: EditProposal<FeatureSnapshot>,
      ) => void)
    | null
  >;
  /** 右クリックメニューを開く React 側の関数。 */
  readonly contextMenuOpenerRef: MutableRefObject<ContextMenuOpener | null>;
  /**
   * 現在キーボードフォーカスを保持している対象（設計書 §D.1、増分 5 の手直し A1）。
   *
   * 右クリック時の動作は 2 種類に分かれる。ダイアログがフォーカスを持つ場合は要求を破棄し、
   * ツールが作成中の形を持つ場合はメニューは開くが選択は変更しない。
   * 旧版は真偽値 1 つ（`shortcutsSuspended`）しか渡していなかったため後者を表現できず、
   * 作図中の右クリックが作成中の形を壊していた。判定処理は `shell/focus-owner.ts` に一元化し、
   * ここでは現在値を読むだけにする（教訓 5.6）。
   */
  readonly focusOwnerRef: MutableRefObject<FocusOwner>;
  /**
   * ツールが作成中の形を持っているかどうか（増分 5 の手直し A1）。
   * 集約されたフォーカス所有者の値では、素性の入力中に `text` が作成中の形の状態を
   * 隠してしまうため、元の真偽値を別に渡す（`focus-owner.ts` の `promotesOnContextMenu` の注記を
   * 参照）。
   */
  readonly toolDraftRef: MutableRefObject<boolean>;
  readonly hasPropertyDraft?: () => boolean;
}

/** {@link createMountHitTest} の戻り値。U40 のディスパッチャへ渡す 4 つのポートを含む。 */
export interface MountHitTest {
  readonly hitTester: HitTester;
  readonly selectionPort: SelectionPort;
  readonly editSession: EditSessionPort;
  readonly contextMenu: ContextMenuPort;
  /**
   * 掴める距離にある頂点をすべて返す（設計書 §B.5 の台帳 #12 / V9）。
   * 対象集合・可視判定・周回の列挙は `hitTester` と同じ `verticesNearPoint` を使用する
   * （教訓 5.29）。増分 8A で座標と「参照している地物すべて」を追加した。
   */
  readonly probeVertexCandidates: (point: ScreenPoint) => readonly DescribedVertexCandidate[];
  /** 候補一覧から 1 つ選んだときの選択状態の更新関数。U22 と同じ形式の選択状態を生成する。 */
  readonly selectVertex: (featureId: FeatureId, vertexId: VertexId) => void;
}

/**
 * クリック解決（U22 の HitResult）と、それに続く選択・編集ドラッグ・右クリックメニューの
 * ポートをまとめて生成する。
 */
export function createMountHitTest(options: MountHitTestOptions): MountHitTest {
  const {
    store,
    ports,
    hookTarget,
    transients,
    nextVertexIdRef,
    nextRingIdRef,
    recordCommitRef,
    contextMenuOpenerRef,
    focusOwnerRef,
    toolDraftRef,
    hasPropertyDraft,
  } = options;

  // HB-15 の根本修正: 編集モードで頂点や地物をクリックして選択できるよう、地図クリックの当たり
  // 判定と選択処理を接続する（教訓 5.7 合成ルートの接続漏れ）。
  // 当たり判定では、レンダラーの矩形補正済み画面座標・世界座標変換（HB-7）、
  // `live-lookup` の `featuresAt` と `verticesAt`、およびレンダラーの塗りつぶしと同じ表示制御適用
  // 後の面情報集合（`drawnAreaAt`）を再利用し、二重の真実源を作らない（教訓 5.29）。
  // ただし分割ツール・リング編集・穴あけなどの末端地物向けツールの対象ポートは、
  // 意図的に未集約の `leafAtPoint` を使う。集約地物内の末端地物を N=0 で直接
  // 対象にできるようにするためであり、各ツールが独自の対象強調を描画する（HB3-16 / W3-A）。
  //
  // 描画領域の画面座標を、そのフレームの描画に使ったカメラと表示領域に対するレンダラーの逆変換で
  // 世界座標へ変換する。クリックの解決と確定で同じ座標を使うため、当たり判定と選択ポートでこの
  // 関数を共有する（単一の真実源、教訓 5.29）。
  const surfaceToWorld = (point: ScreenPoint): WorldCoordinate => {
    const { camera, viewport } = ports.readCamera();
    return unprojectScreenToWorld(point, camera, viewport);
  };
  // 当たり判定は、描画領域に対する画面座標を U22 の HitResult に解決する。
  // 優先順位は、画面 px 単位の取得半径内で最も近い確定済みの頂点、カーソル位置を含む末端地物の本体
  // （世界座標での包含判定で穴は透過）、カーソル付近の点情報または線情報、該当なしの順である。
  //
  // 増分 8A の手直し（反証 重 3）: 一覧から選択したときに立てる 1 回限りのフラグ。
  // ディスパッチャはボタン押下のたびに（左右・中ボタン、地図でもツールの橋渡しでも）まず `hitTest`
  // を 1 回呼ぶため、ここでフラグを今回の押下分へ移して消去する。
  // 次の押下ではどのボタンであっても必ず消えている。このフラグが効くのは下の `editSession.begin`
  // （左ボタンによる編集ドラッグの開始処理）だけであり、右クリックメニューと選択の書き込みには
  // 当たり判定の結果をそのまま渡す。
  const listPick = createListPickOnce();
  let pressPick: ListPick | null = null;
  const candidateContextOf = (): CandidateRelevantState => {
    const s = store.getState();
    return {
      domain: s.domain,
      currentTime: s.currentTime,
      mode: s.mode,
      activeTool: s.activeTool,
      displayControl: s.displayControl,
      filter: s.filter,
      camera: s.camera,
    };
  };
  const hitTester: HitTester = {
    hitTest: (point) => {
      pressPick = listPick.take();
      const s = store.getState();
      const { camera, viewport } = ports.readCamera();
      return liveHitTestAt(
        {
          root: s.domain,
          time: s.currentTime,
          // Codex #2: レンダラーが描画したのと同じ表示集合（集約または実形状）で解決する。
          // これにより集約地物の本体クリックで集約地物が選択され、非表示の下位末端地物や
          // 描画されていない頂点は拾われない（単一真実源: 描かれているもの == 掴めるもの）。
          // `displayControl` はストアから取得し、`committed-features` が `buildDisplayAreas` に
          // 渡すのと同じ値を使う。
          displayControl: s.displayControl,
          // FR-113: 当たり判定の対象集合をレンダラーの描画対象と同じ可視集合に制限する。
          // フィルターで隠された地物は選択されず、クリックはその下に描かれた地物へ透過する
          // （教訓 5.29 単一解決: 描画 == 当たり判定）。既定値は何もしない。
          filter: s.filter,
          // 画面 px 単位で頂点・点情報・線情報の近接を判定するための順変換関数。
          // フレームの描画に使ったのと同じカメラと表示領域を使う（単一真実源）。
          toScreen: (w) => projectWorldToScreen(w, camera, viewport),
          // レンダラーが各地物を描画したのと同じ ±360° の周回数を `wrapTurnsForLonSpan` で
          // 列挙するため、カメラと表示領域を渡す。これにより周回の複製としてだけ表示されている点
          // 情報・頂点・線情報・面情報も掴めるようになる（bughunt: 描画と当たり判定の周回一致、
          // clip ⊇ draw ⊇ hit）。
          wrap: { camera, viewport },
          // FR-87: アクティブ地物は辺の中点に掴めるハンドルを表示するため、辺の中点のクリックは
          // 背面の本体ではなく Edge ヒット（U24 の EdgeAdd）を返す。
          // 辺ハンドルを描画するのは選択中の地物だけなので、ハンドルの描画処理と同じアクティブ
          // 地物を渡す（単一真実源）。
          activeFeature: s.selection.activeFeature,
          // 描画条件と当たり判定条件を同じ入力で決める（増分 5 の手直し A6）。
          // ハンドルを描画するのは `mount/render.ts` の `editHandles` であり、
          // 条件は「「読むだけ」ではない」かつ「頂点ハンドルを表示するツールである」の 2 つである。
          // 同じ 2 つをここへ渡す。渡さないと、「読むだけ」時や「選択」ツール時に見えていない頂点が
          // 最優先で掴まれ、`app-active-vertex` が立って Escape の解除段階が 1 段増えてしまう（GPT
          // #2 / バグ狩り #15）。判定が二重にならないよう、述語自体は `shell/tools.ts` の関数を
          // 参照する（教訓 5.30）。
          handlesDrawn: handlesDrawnFor(s),
          point,
          // 増分 8A: 掴める距離を画面倍率に連動させる（下限 8px。`grab-radius.ts`）。
          radiusPx: grabRadiusPx(camera, viewport),
        },
        // 世界座標での末端地物の包含判定に使うクリック位置の世界座標（レンダラーの逆変換）。
        surfaceToWorld(point),
      );
    },
  };
  // 実行時の SelectionPort は、ストアの選択状態に対して U22 のリデューサーを `restoreSelection`
  // 経由で直接動かす。これにより、U22 の仕様どおり、本体のクリックでアクティブ地物の更新と頂点
  // 選択の消去が行われ、頂点のクリックで置換または Shift による切り替えが行われ、
  // 空白のクリックで選択が解除される（Codex P1: `setActiveFeature` だけの経路では古い頂点選択が
  // 残ってしまう問題があった）。選択規則自体はここで再実装しない。
  //
  // FR-80 必須（教訓 5.7 接続漏れ）: 矩形選択の解決関数。
  // ドラッグ矩形内の頂点は、クリックの当たり判定やレンダラーと同じ描画済み頂点の検索関数
  // （`verticesInRectangle`）から取得する。共通の表示解決を使い `displayControl` を尊重するため、
  // 集約地物に隠れた頂点や省略された頂点は矩形選択されない（単一真実源 5.29）。
  // この関数を渡すことで、空白でのドラッグが「範囲内なし」ではなく範囲選択として機能する。
  const rectangleResolver: RectangleResolver = {
    verticesInRectangle: (a, b) => {
      const s = store.getState();
      // 描画されていない頂点は矩形選択の対象にしない（B114。
      // クリックの `handlesDrawn` と同じ入力）。「選択」や「動かす」ツールで空白をドラッグした
      // 場合は地図の移動になるためここへは到達しないが、呼び出し経路が無いことには依存しない。
      if (!handlesDrawnFor(s)) return null;
      // `wrap`: レンダラーが描画したのと同じ ±360° の周回数を `wrapTurnsForLonSpan` で列挙する。
      // これにより地図をパンした状態で周回の複製としてだけ表示されている頂点も矩形選択でき、
      // クリックの当たり判定と一致する（単一真実源、描画⊇クリック⊇矩形）。
      const { camera, viewport } = ports.readCamera();
      return verticesInRectangle(
        {
          root: s.domain,
          time: s.currentTime,
          displayControl: s.displayControl,
          // FR-113: フィルターで隠された地物の頂点は矩形選択しない（クリックの当たり判定やレン
          // ダラーと同じ対象集合。単一真実源）。
          filter: s.filter,
          wrap: { camera, viewport },
        },
        a,
        b,
      );
    },
  };
  // 増分 8A（N-07）: 空いた所からのドラッグの間だけ、矩形選択の枠を描く（`withRubberBand`）。
  const selectionPort = withRubberBand(
    createLiveSelectionPort(
      {
        getSelection: () => store.getState().selection,
        restoreSelection: (sel) => store.getState().restoreSelection(sel),
      },
      surfaceToWorld,
      rectangleResolver,
    ),
    (band) => {
      transients.rubberBand = band;
      transients.scheduleEditPreviewRedraw();
    },
  );
  // 根本修正（bughunt）: 実アプリで頂点や地物のドラッグ編集が PointerDispatcher に未接続であり、
  // `confirmRelease` に到達できなかった（教訓 5.7「ロジックがあっても UI から呼ばれず機能しない
  // 状態を作らない」）。U24 のドラッグセッションアダプター（`createEditSessionPort`）と U13 の
  // バインディング（`createLiveEditBinding`）は存在し単体テストも通っていたが、
  // ディスパッチャが `editSession` なしで生成されていたため、編集モードの左ドラッグは U22 の選択
  // 処理だけに進んでいた。選択処理はドラッグを除外する（`live-selection-port`: `wasDrag` なら
  // 選択しない）ため、確定トリガー（`confirmRelease` → U13 → U12 の「元に戻す」単位）が一度も
  // 呼ばれていなかった。ここで編集セッションを接続し、頂点またはアクティブ地物本体のハンドル
  // ドラッグ終了時に U24 の `confirmRelease` を実行し、追加・分割・競合解決と同じ `recordCommit`
  // 経路で 1 つの「元に戻す」単位を確定し（教訓 5.11）、選択状態を解決し直す。
  //
  // バインディングは処理開始時に最新のルートを `getRoot` で読む（古い値のキャプチャを避ける。
  // 教訓 5.6）。編集後のスナップショットは、レンダラーや当たり判定と同じ確定済みルートと現在
  // 時刻から組み立てる（単一真実源、教訓 5.29）。
  //
  // HB3-20 の根本修正: エッジ滑りと吸着の軽量経路を接続した（診断 HB3-20 / 教訓 5.7
  // 「ロジックがあっても UI から呼ばれず機能しない」）。アダプターの `constrainSlide`（排他）、
  // `decideSnap`（滑り）、および確定時の `decideSharePairAtRelease`（共有化。
  // `buildEditSnapshot` に組み込み済み）はドメイン層に実装され単体テストも通っていたが、
  // 必要な 3 つの依存がここで意図的に省略されていたため、ドラッグした頂点が隣接する末端地物を突き
  // 抜け、隣接境界の頂点への吸着や共有化が行われなかった。ここで次の 3 つを注入する。
  // U10 の RBush を使った近傍候補検索（`createNeighboursQuery`。
  // 全地物走査を避け、プレビュー周辺をフレームごとに絞り込む。
  // 教訓 5.3 / 5.4）、描画と同じ世界座標から画面座標への変換（見た目どおりの位置に吸着させるため。
  // 単一真実源 5.29）、および実行時の U16 の吸着距離（FR-110）である。
  // これらにより、アダプターは毎回の移動でエッジ滑りと吸着の軽量経路を実行し、
  // `confirmRelease` の共有ペア判定で残った吸着先の頂点へ統合できる（受け入れ基準 6/12）。
  //
  // B98: バインディングには、形状変更編集用のバインディングを使う。
  // 輪郭編集ツールと同様に、形状が変わった面情報で増えた重なりだけを停止する。
  // エッジ滑りの拘束は掴んだ頂点の移動経路しか見ないため、頂点に引きずられる辺が隣を横切る形や
  // 拘束のない面情報の移動は通過してしまう。そこで確定時に停止する（教訓 5.102）。
  const editAccess = {
    getRoot: () => store.getState().domain,
    // U4 の調査修正: U06 の差分書き戻し用 ID 発行器。遅延評価の参照経由でプロジェクト共通の採番列を
    // 使い、ポインターイベントが発生する前に `sharedMint` から代入される。
    // これらが無いと編集ドラッグ経路での競合解決がすべて拒否される（`applyResolutionAt` が
    // `undefined` を返し、解決不能になる）。
    nextVertexId: () => nextVertexIdRef.current!(),
    nextRingId: () => nextRingIdRef.current!(),
  };
  // 確定時と「元に戻す」時の表示文言をツールごとに分ける（B138）。
  // バインディングは生成時に操作名を決めるため、ツールごとに 1 つずつ作成する。
  // 以前は 1 つを共有して操作名を渡していなかったため、すべて既定の「素性の変更」になっていた（面
  // 情報や集約地物を動かして取り消すと「元に戻しました: 素性の変更」と表示されていた）。
  // 集約地物の移動も面情報の移動と同じツールとして扱う。
  const editBindings: Readonly<Record<EditTool, ReturnType<typeof createLiveShapeEditBinding>>> = {
    [EDIT_TOOL.VertexMove]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.VertexMove),
    [EDIT_TOOL.FeatureMove]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.FeatureMove),
    [EDIT_TOOL.EdgeAdd]: createLiveShapeEditBinding(editAccess, UI_COMMAND_LABEL.VertexAdd),
  };
  const editSnapshotCtx = {
    getRoot: () => store.getState().domain,
    getTime: () => store.getState().currentTime,
  };
  // エッジ滑りと吸着の軽量経路で毎フレーム使う近傍候補検索（HB3-20）。
  // 現在時刻における最新の確定済みドメイン状態を解決し、U10 の RBush でプレビュー周辺の末端地物に
  // 絞り込む。それらの境界辺・ポリゴン・吸着候補の頂点と、ドラッグ中の穴または飛び地の頂点に対する
  // 親の包含情報を返す（受け入れ基準 6 第 4 項）。
  const neighboursQuery = createNeighboursQuery({
    getRoot: () => store.getState().domain,
    getTime: () => store.getState().currentTime,
    // 現在のズーム倍率における吸着距離（px）を世界座標の単位に変換する。
    // この値は候補検索の外接矩形を広げる目的だけに使い、吸着するかどうかの判定は `decideSnap` 内で
    // 画面座標のまま行う（FR-31）。`zoom` は 1 度あたりの CSS px なので、世界座標の余白は
    // `px / zoom` である。ズームが 0 以下または未計測の場合は 0 を返す（余白なしで完全一致のみ）。
    snapWorldMargin: () => {
      const { camera } = ports.readCamera();
      if (!Number.isFinite(camera.zoom) || camera.zoom <= 0) return 0;
      const px = store.getState().appSettings.snapDistancePx;
      // HB3-20 レビュー修正: この余白は、吸着とエッジ滑り（排他）の先読みの両方で使う近傍候補検索の
      // 窓を広げる。吸着の判定は `decideSnap` が画面座標で `snapDistancePx` を使って行うため、
      // 検索窓には固定の先読み距離を下限として設ける。吸着の無効化（`snapDistancePx=0`）は有効な
      // 設定だが、それによってエッジ滑りの衝突先読みまで無効になると、素早いドラッグで頂点が薄い
      // 隣接領域を突き抜けてしまう。候補が多めに入っても問題はない（`px=0` の `decideSnap` は
      // 吸着しない）。
      //
      // 同じ理由で、この検索窓は吸着半径の上限（`snapRadiusPx`）で狭めない。
      // ここは候補を集める範囲であり、狭めるとエッジ滑りの先読みまで変わるためである。
      // 吸着するかどうかは `decideSnap` の半径が決める。
      const queryPx = Math.max(Number.isFinite(px) && px > 0 ? px : 0, SLIDE_LOOKAHEAD_PX);
      return queryPx / camera.zoom;
    },
  });
  const editSessionInner = createEditSessionPort<MountDomainRoot>({
    // ドラッグ中のハンドルの世界座標には、当たり判定や選択と同じレンダラーの逆変換を使う。
    // これにより押下・プレビュー・解放が同じカメラで解決される。
    screenToWorld: surfaceToWorld,
    // 現在時刻における最新の地物から、ドラッグ中の末端地物の頂点が属するリング ID を返す（点情報・
    // 線情報は `undefined`）。規則は `edit-session-snapshot` と共有する。
    ringIdForVertex: (hit) =>
      ringIdForLeafVertex(editSnapshotCtx, hit.featureId, hit.vertexId),
    // FR-87: 辺ハンドルからの頂点追加で使う新しい頂点 ID を、プロジェクト共通の ID 発行器から
    // 予約する。発行器はポインターイベント発生前に毎レンダー `sharedMint` から参照へ
    // 代入されるため、保存データや他ツールの出力と ID が衝突しない（教訓 5.37）。
    // この依存を渡すことで辺ヒットが有効になる。アダプター側の `undefined` ガードにより、
    // 単体テストなど発行器を渡さない呼び出し側では、辺ヒットは通常の選択として扱われる
    // （教訓 5.7）。実アプリでは常に渡される。
    nextVertexId: () => nextVertexIdRef.current!(),
    // 地物の移動で動く頂点ごとに新しい ID を予約するため、押下時の年に動く頂点の一覧を渡す（頂点の
    // 不変化）。集約地物は自身の頂点を持たないため、移動計画で動く頂点の一覧を渡す。
    // 外部と共有していて動かない頂点は含まない。
    featureVertexIds: (featureId) => {
      const s = store.getState();
      const aggregate = aggregateMoveAt(s.domain, s.currentTime, featureId);
      if (aggregate !== undefined) return aggregate.plan.movingVertexIds;
      const feature = featureByIdAt(s.domain, s.currentTime, featureId);
      return feature === undefined ? [] : featureVertexIds(feature);
    },
    // 地物本体へのヒットで地物全体の移動を開始するのは（受け入れ基準 2 / FR-88）、
    // HB3-8 の仕様（排他）により、「地物移動」ツールが有効かつ本体が現在のアクティブ地物である
    // 場合だけである。`EDIT_MOVE` で制限することで頂点編集と地物移動は排他になり、
    // 頂点編集中の本体ドラッグで地物全体が意図せず動く不具合を防げる（ハンドル経由の頂点
    // 移動だけになる）。非アクティブな地物の本体クリックや、地物移動以外のツールでの本体
    // クリックは、通常の U22 選択になる（最初のクリックで選択し、地物移動に切り替えてから
    // ドラッグして移動する）。
    featureMoveAllowed: (hit) =>
      store.getState().activeTool === TOOL_ID.EditMove &&
      store.getState().selection.activeFeature === hit.featureId,
    // FR-80 複数頂点同時移動の接続: 押下時に最新の U22 頂点選択状態を読む。
    // 選択範囲に含まれる頂点を掴むと、選択された全頂点の剛体移動になる。
    // 規則を重複させないよう、アダプターは U22 の `companionVertexIdsFor` を呼び出す。
    // この依存が無いと掴んだ頂点 1 点しか動かせず、矩形選択や Shift クリックで複数頂点を選んでも
    // ドラッグで 1 点しか動かなかった（教訓 5.7。選択リデューサーは頂点を動かさず、
    // 非空の押下は `live-selection-port` のドラッグ分岐に入らない）。
    vertexSelection: () => store.getState().selection,
    // 解放時に読む値だが、これは押下時の年である。ドラッグ中はストアの年が変わらないよう
    // `mount/input.ts` で制限されており、万一変更された場合は解放前に取り消す。
    // 同じ読み方をする `editSnapshotCtx`・近傍候補検索・`edgeClickPoint` も同様の理由で押下時の年を
    // 読む。年を別途保存して渡すのではなく、変更を止める設計にしている。
    anchorTime: () => store.getState().currentTime,
    currentState: () => store.getState().domain,
    // バインディングの `.ports` は検出処理が空のため渡さない。
    // バインディング自身が提案に結び直して実行する（B98 / 教訓 5.101）。
    startProcessFor: (tool) => (proposal, onFinished) =>
      options.startEditProcess(editBindings[tool], proposal, onFinished),
    // 実行中のセッションから、編集後の完全なスナップショットを組み立てる。
    // 確定済みの地物レコードと頂点ストアに対して移動後の頂点座標を反映する（単一真実源）。
    // 解放時まで残った吸着は、`buildEditSnapshot` 内の `decideSharePairAtRelease` で共有ペアに
    // 昇格され、ドラッグした頂点が吸着先の頂点に統合される（HB3-20 共有化 / 受け入れ基準 12）。
    buildSnapshot: (session) => buildEditSnapshot(editSnapshotCtx, session),
    // A5: 確定の検査が移動後の辺を調べるための、移動前のリング（連続した経度）。
    movingRings: (session) => buildMovingRings(editSnapshotCtx, session),
    // --- HB3-20: エッジ滑り・吸着の軽量パスの依存（受け入れ基準6 / 12） ---------
    //
    // 描画や当たり判定と同じ世界座標→画面座標の変換を使う（単一真実源 5.29）。
    // 見た目通りの位置で吸着が効くようにするためである。decideSnap は候補との近さを画面座標の px で
    // 測るため、投影には現在のカメラを使う。
    worldToScreen: (world) => {
      const { camera, viewport } = ports.readCamera();
      return projectWorldToScreen(world, camera, viewport);
    },
    // U16 の現在の吸着距離（画面座標の px、FR-110）を返す。
    // 地図上の度数の上限を通した半径である（B102）。設定やズームの変更を次のフレームから
    // 反映するため、毎回最新の値を読み込む（教訓 5.35）。値が 0 以下の場合、
    // decideSnap は吸着しない。
    snapDistancePx: () =>
      snapRadiusPx(store.getState().appSettings.snapDistancePx, ports.readCamera().camera.zoom),
    // ドラッグの 1 フレーム分の U10 近傍候補を検索する。constrainSlide と decideSnap の入力に使う。
    // 単一頂点のドラッグ時のみ呼ばれる（アダプターが draggedVertexId の有無で判定する）。
    // 地物の移動には、滑りや吸着の対象となる単一の点が無いため呼ばれない。
    neighboursAt: (preview, session) => neighboursQuery(preview, session),
    suppressedSnapTargets: (id, position, radius, project) => {
      const state = store.getState();
      return state.getUnshareSuppression().targets(state, id, position, radius, project,
        (former) => verticesAt(state.domain, state.currentTime).byId.get(former)?.coordinate);
    },
    snapSuppressionDrag: {
      begin: () => {
        const state = store.getState();
        state.getUnshareSuppression().beginDrag(state);
      },
      settle: (committed) => {
        const state = store.getState();
        state.getUnshareSuppression().settleDrag(state, committed);
      },
    },
    // 処理された離し操作で、確定した編集を U12 の「元に戻す」の 1 単位として記録し、
    // 選択を編集後の地物へ解決し直す（教訓5.11）。NoOp（移動量 0 や変更なし）では何も記録しない。
    // 拒否されたら理由を表示し、重なりで止まったらダイアログを開く（B98）。
    // 止まった編集はここでは記録しない。ダイアログの［適用］で記録され、［キャンセル］では何も
    // 残らない。
    onReleased: (outcome, tool, session) => {
      // 拒否された場合は理由を表示する（A5 / A6）。何も記録されていないため、理由を出さないと、
      // 利用者から見て「離したのに何も起きない」状態になり原因が分からない。
      if (outcome.kind === RELEASE_OUTCOME.Refused) {
        options.announceEditRefusalRef?.current?.(outcome.reason);
        return;
      }
      // 辺の中点をドラッグしたのに押した位置のままで離した場合、何も記録されないため理由を
      // 通知する。辺の所有地物が線情報であれば、面情報の辺向けの「隣の地物の中へは引けない」という
      // メッセージは出さない（B174）。
      if (outcome.kind === RELEASE_OUTCOME.NoOp && tool === EDIT_TOOL.EdgeAdd) {
        const s = store.getState();
        const ownerKind = featureByIdAt(s.domain, s.currentTime, session.target.featureId)?.kind;
        options.announceEdgeAddUnmovedRef?.current?.(ownerKind === FEATURE_KIND.Line);
        return;
      }
      if (outcome.kind !== RELEASE_OUTCOME.Processed) return;
      // 増分 8E（G-14）: 穴や飛び地の形を壊す編集などにより確定処理が拒否された場合は、
      // 理由を表示する。以前はここで何も表示せず元に戻していたため、離したのに形が戻るだけで原因が
      // 分からなかった。
      if (outcome.result.status === PROCESS_STATUS.Rejected) {
        options.announceEditRejectionRef?.current?.(outcome.result);
        return;
      }
      // B98: 重なりにより処理が止まった場合である。ダイアログを開くきっかけになった検出と同じ
      // バインディングを、提案と一緒に渡す。
      if (outcome.result.status === PROCESS_STATUS.ConflictsPending) {
        options.openEditConflictRef?.current?.(
          outcome.result,
          editBindings[tool],
          outcome.proposal,
        );
        return;
      }
      if (outcome.result.status !== PROCESS_STATUS.Committed) return;
      // A1 の通知: 記録する前のプロジェクトに対して、この移動がより新しい年の記録を何本
      // 書き換えるかを数える。判定には `applyEditProposal` と同じ処理を使う。
      const carried = reportVertexCarryForward(
        store.getState().domain,
        outcome.proposal,
        MOUNT_CALENDAR,
      );
      const featureId =
        outcome.proposal.snapshot.feature?.id ??
        outcome.proposal.snapshot.deletedFeatureId;
      // 移動した頂点は頂点不変化により新しい番号になるため、選択中の頂点も付け替えて選択を保つ。
      // 吸着で共有になった主頂点も同様である。
      const vertexRenames = vertexRenamesOfSnapshot(outcome.proposal.snapshot);
      const preference =
        featureId !== undefined
          ? { featureId, ...(vertexRenames !== undefined ? { vertexRenames } : {}) }
          : undefined;
      // 次のドラッグで元の相手へすぐ再吸着しないよう、共有解除に伴う吸着の抑止対象も新しい番号へ
      // 付け替える。吸着によって共有になった分は含めない。
      const movedRenames = outcome.proposal.snapshot.movedVertexRenames;
      if (movedRenames !== undefined && movedRenames.size > 0) {
        const s = store.getState();
        s.getUnshareSuppression().rename(s, movedRenames);
      }
      // 集約地物を移動した場合は、記録する前の計画から通知する件数を取得する。
      // 記録後はルートが置き換わるためである。
      const aggregateMove =
        featureId === undefined
          ? undefined
          : aggregateMoveAt(store.getState().domain, outcome.proposal.anchorTime, featureId);
      // fr100: 再配色の基準とする歴史の錨の時刻は、提案自身が持つ anchorTime とする。
      // これはドラッグ確定が押下時または解放時に解決した、実際の確定時刻である。
      recordCommitRef.current?.(outcome.result, preference, outcome.proposal.anchorTime);
      if (aggregateMove !== undefined) {
        options.announceAggregateMovedRef?.current?.(
          aggregateMove.plan,
          carried.anchorCount > 0 && carried.firstStart !== null
            ? {
                from: outcome.proposal.anchorTime,
                to: carried.firstStart,
                anchorCount: carried.anchorCount,
              }
            : null,
        );
        return;
      }
      // 記録の後に通知を上書きする。「頂点の移動を行いました」よりも、実際に何が起きたかを正確に
      // 伝えられるためである。0 本の場合は何も追加しない。
      if (carried.anchorCount > 0 && carried.firstStart !== null) {
        options.announceCarryForwardRef?.current?.(
          outcome.proposal.anchorTime,
          carried.firstStart,
          carried.anchorCount,
        );
      }
    },
    // HB3-4: セッションの状態遷移（開始、各移動、離し、キャンセル）のたびに現在のセッションを
    // 受け取る。一時的な描画状態として保持してフレーム描画を予約し、ドラッグ中の頂点や地物を
    // プレビュー位置で再描画してカーソルに追従させる。離しやキャンセルのときは session が null
    // になるため、次のフレームでは確定済みの形状が描画される。
    // 離し処理ではすでに recordCommit が実行済みである。この状態は正本データを持たず、
    // 再描画ではストアとこの一時状態を改めて読む（技術方針 2.5 / 受け入れ基準8）。
    onPreview: (session) => {
      transients.liveEditSession = session;
      transients.scheduleEditPreviewRedraw();
    },
    // 増分 8A（N-06）: 辺の中点のマークをクリックしたとき、その辺のちょうど中点に頂点を追加する。
    // 中点は描画しているマークと同じ `computeHandles` から取得する（`edge-click.ts`）。
    edgeClickPoint: (session) => {
      const s = store.getState();
      return edgeAddMidpoint(
        resolveDisplayFor(s.domain, s.currentTime, s.displayControl),
        session,
      );
    },
  });
  // 増分 8A の手直し（反証 重 3）: 一覧から選んだ直後の左ドラッグ 1 回だけ、
  // 選択した頂点を最寄りの頂点より優先して掴む（`preferListPick`。条件はそちらの注記を参照）。
  // 印はこの押下の `hitTest` で既に消えているため、2 回目の押下には効かない。
  //
  // ［動かす］ツールで選択中の集約地物の下位領域の上を押した場合、選択中の集約地物を掴む。
  // 選択中の地物と上位領域までの経路は階層深度に関わらず描画し、選択中の地物を経路の最前面に重ねる
  // （設計書 §D.6 の規則 1・3）。そのため、現在の階層深度で塗りつぶして描画している集約地物の中を
  // 押せば、当たり判定はその集約地物になり、ここでは何もしない。
  // ここで判定を差し替えるのは、選択中の集約地物が階層深度によって開かれており枠線だけで描画され
  // 当たらないとき（B128。当たり判定は押した位置の下位領域になる）と、その形状が当たり判定の対象
  // 列に無く（和集合の形状が解けないなど）、下の末端地物に当たったときである。
  // 末端地物を選択している場合は従来どおり、当たった地物が選択中の地物のときだけ動かす。
  // 州の上に描画された線情報や点情報を押したときは、集約地物に置き換えず、見えている線情報・点
  // 情報をそのまま掴む（教訓 5.14）。
  const aggregateUnderPress = (hit: HitResult, point: ScreenPoint): HitResult => {
    const s = store.getState();
    const active = s.selection.activeFeature;
    if (
      hit.kind !== HIT_KIND.FeatureBody ||
      hit.featureId === active ||
      active === null ||
      s.activeTool !== TOOL_ID.EditMove
    ) {
      return hit;
    }
    const live = aggregateMoveAt(s.domain, s.currentTime, active);
    if (live === undefined) return hit;
    const kind = featureByIdAt(s.domain, s.currentTime, hit.featureId)?.kind;
    if (kind === FEATURE_KIND.Point || kind === FEATURE_KIND.Line) return hit;
    const leaf = leafAtPoint(s.domain, s.currentTime, surfaceToWorld(point));
    return leaf !== null && live.plan.leaves.some((f) => f.id === leaf)
      ? { kind: HIT_KIND.FeatureBody, featureId: active }
      : hit;
  };
  // この押下が［動かす］ツールで集約地物を掴んだかどうかを保持する。
  // 離したときに移動できる要素があるかを確認するために使う。
  let pressedAggregateMove: FeatureId | null = null;
  const editSession: EditSessionPort = {
    begin: (pressed, point, modifiers) => {
      const s = store.getState();
      const hit = aggregateUnderPress(pressed, point);
      pressedAggregateMove =
        hit.kind === HIT_KIND.FeatureBody &&
        s.activeTool === TOOL_ID.EditMove &&
        s.selection.activeFeature === hit.featureId &&
        featureByIdAt(s.domain, s.currentTime, hit.featureId)?.kind ===
          FEATURE_KIND.Aggregate
          ? hit.featureId
          : null;
      const pick = pressPick;
      pressPick = null;
      const preferred = preferListPick(
        hit,
        pick,
        modifiers,
        { context: candidateContextOf(), selection: store.getState().selection },
        () => probeNear(point),
      );
      return editSessionInner.begin(preferred, point, modifiers);
    },
    update: (point) => editSessionInner.update(point),
    release: (point, wasDrag) => {
      const aggregate = pressedAggregateMove;
      pressedAggregateMove = null;
      if (aggregate !== null && wasDrag) {
        const s = store.getState();
        const live = aggregateMoveAt(s.domain, s.currentTime, aggregate);
        const block = live === undefined ? null : aggregateMoveBlock(live.plan);
        if (block !== null) {
          editSessionInner.cancel();
          options.announceAggregateMoveBlockedRef?.current?.(block);
          return;
        }
      }
      editSessionInner.release(point, wasDrag);
    },
    cancel: () => {
      pressedAggregateMove = null;
      editSessionInner.cancel();
    },
  };
  // BUGHUNT2 の根本修正: 実際に動作する右クリックのコンテキストメニュー用ポート（FR-96）。
  // 右ボタンが押されると、ディスパッチャがこのポートを呼び出す（dispatch.ts:「Right button is
  // always a context-menu request」）。当たった地物を左クリックと同じ書き込み経路で現在の選択状態へ
  // 反映し、削除などの操作が右クリックした地物を対象とするようにする（教訓 5.11）。
  // position:fixed のメニュー用に、サーフェス座標をクライアント座標の px に逆変換する（`toSurface`
  // の逆変換であり、同じ hookTarget の矩形を使う単一の変換。教訓 5.29）。
  // その後、opener ref を通じて {@link MapContextMenu} を開く。
  // 以前は NOOP_CONTEXT_MENU_PORT が使われており、右クリックは何も起きない状態だった。
  const contextMenu = createLiveContextMenuPort({
    surfaceToClient: (point) => {
      const box = hookTarget.getBoundingClientRect();
      return { x: point.x + box.left, y: point.y + box.top };
    },
    promoteHit: (hit) => {
      const s = store.getState();
      // 左クリックと同じ U22 のビルダーで昇格後の選択状態を組み立て、restoreSelection の単一の
      // 経路から書き込む（単一の選択書き込み経路、教訓 5.11 / 5.29）。
      // 地物本体への当たり判定では、その地物をアクティブ地物にし、頂点選択をすべて解除する。
      // bughunt5 HOLE-2 では setActiveFeature のみを呼ぶ経路に古い頂点選択が残り、
      // 続く削除操作が別の地物の頂点を誤って対象にしていた。
      // 左クリックのリデューサー経路ではすでに解除されていた。
      // 頂点への当たり判定では、その地物とその単一頂点を選択する（変更なし）。
      // 空白部分をクリックした場合はポート側で昇格を省略するため、ここには到達しない。
      s.restoreSelection(promoteHitToSelection(s.selection, hit));
    },
    open: (request) => contextMenuOpenerRef.current?.open(request),
    // fr96 段階7 優先規則: ダイアログがキーボードフォーカスを持っている間は、
    // 右クリックの要求自体を破棄する（選択への昇格もメニューの表示も行わない）。
    // ツールが作成中の形を持っているだけの場合は破棄しない。
    // メニューは開いてよく、抑止するのは選択への昇格だけである（下の `promotes`。
    // 設計書 §I.3 の原則①）。どちらの判定も `shell/focus-owner.ts` の 1 関数を通し、
    // 古い値を参照しないよう現在値は ref から読む（教訓 5.6）。
    suspended: () => suspendsContextMenu(focusOwnerRef.current),
    promotes: () => !hasPropertyDraft?.() && promotesOnContextMenu({ toolDrawing: toolDraftRef.current }),
    // 増分 8C（設計書 §E.1 V15）: 押した点に当たる測量の線を判定する。
    // 線とカメラはいずれも押した瞬間の値を読み（教訓 5.6）、画面座標と世界座標の変換はレンダラーと
    // 同じ関数を使う（教訓 5.29）。8px の許容値は、zoom（1 度あたりの px 数）で度に変換してドメイン
    // 側で測定する。
    probeSurveyLines: (point) => {
      const lines = store.getState().survey.lines;
      if (lines.length === 0) return [];
      const { camera, viewport } = ports.readCamera();
      const world = unprojectScreenToWorld(point, camera, viewport);
      return surveyLinesAt(lines, world, camera.zoom).map((hit) => hit.lineId);
    },
  });

  // 頂点の候補一覧（#12）。`hitTester` と同じ入力を渡すため、一覧に表示される頂点は「いま掴める
  // 頂点」と正確に一致する（描画 ⊇ 当たり判定 ＝ 候補）。
  const probeNear = (point: ScreenPoint): readonly NearVertexCandidate[] => {
    const s = store.getState();
    const { camera, viewport } = ports.readCamera();
    return verticesNearPoint(
      {
        root: s.domain,
        time: s.currentTime,
        displayControl: s.displayControl,
        filter: s.filter,
        toScreen: (w) => projectWorldToScreen(w, camera, viewport),
        wrap: { camera, viewport },
        activeFeature: s.selection.activeFeature,
        handlesDrawn: handlesDrawnFor(s),
        point,
        // 当たり判定と同じ掴める距離（増分 8A）。
        radiusPx: grabRadiusPx(camera, viewport),
      },
      surfaceToWorld(point),
    );
  };
  // 一覧の行に表示する座標と、「引いている地物の全部」の情報を追加する（増分 8A。`docs/実装済み.md` の B42）。
  const probeVertexCandidates = (point: ScreenPoint): readonly DescribedVertexCandidate[] => {
    const s = store.getState();
    return describeNearVertices(
      resolveDisplayFor(s.domain, s.currentTime, s.displayControl),
      probeNear(point),
    );
  };

  const selectVertex = (featureId: FeatureId, vertexId: VertexId): void => {
    const s = store.getState();
    // U22 の手順どおり、地物を選び直してからその頂点を 1 つ選択する。
    s.restoreSelection(
      replaceVertices(withActiveFeature(s.selection, featureId), featureId, new Set([vertexId])),
    );
    // 直後の左ドラッグ 1 回だけ、この頂点を最寄りより優先して掴む（反証 重 3 の手直し）。
    listPick.arm({ featureId, vertexId, context: candidateContextOf() });
  };

  return {
    hitTester,
    selectionPort,
    editSession,
    contextMenu,
    probeVertexCandidates,
    selectVertex,
  };
}
