// UI 層（地図マウントの結線と観測）: HB-1 の観測フックだけを組み立てる。
//
// このモジュールは表示内容を外部から読むための読み取り専用インターフェースだけを提供し、
// 状態の実体を持たない（技術方針 2.5）。取り付け先（`hookTarget` / `mapCell`）の解決規則も、
// E2E が読む `data-zoom` / `data-pan-x` / `data-pan-y` の配置も、分割前から変更していない。

import type { MutableRefObject } from 'react';

import type { AddHostPorts } from '../../add/host-ports';
import { registerE2eObservation } from '../../e2e/harness';
import {
  ABSENT_LANE_STATS,
  ABSENT_RAIL_VIEW,
  type AnchorLaneLabelSnapshot,
  readRailObservation,
  type AnchorLaneStats,
  type RailViewSnapshot,
} from '../../e2e/rail-observation';
import { buildCommittedFeatures, drawnFeatureFills } from '../committed-features';
import { featureByIdAt, verticesAt } from '../../live-lookup';
import { asFeatureId } from '../../../domain/ids';
import { referencedVertexIds } from '../../../domain/feature';
import { getVertex } from '../../../domain/vertex';
import type { Camera as RenderCamera } from '../../../render/camera';
import type { MountStore } from './shared';

// HB3-9 描画観測フック（__E2E__）。不具合調査の教訓「Behavioral E2E standard」により、描画だけの
// 不具合（ハンドルが描画されないなど）をポインター操作によるテストで検出できるよう、実際の描画を
// 観測するテストが必要になる。これは、実操作を省いた簡略なテストでは検出できない。そのため、(a)
// 現在のアクティブ地物 ID、(b) 現在のアクティブツール ID（ツールバーの aria-pressed なツール）、(c)
// 直前に描画したフレームの種別ごとの描画要素数（handle / label / preview / shape / point / line）、
// (d) 現在のツールプレビューの有無を反映する読み取り専用の window フックを公開する。これは状態の
// 実体を持たず、ストアと直前に構成したフレームの内容をそのまま反映する（技術方針 2.5）。`frame` は
// ホストの onFrameComposed で更新する。
export type E2EFrameSummary = {
  handle: number;
  label: number;
  /** 面情報の名前の置き直しと溶け替えが、残っていないか（FR-86）。 */
  namesSettled: boolean;
  shape: number;
  point: number;
  line: number;
  /** FR-82: このフレームで描画した点線アウトライン（頂点選択コンテキスト地物）の数。 */
  dashedLine: number;
  preview: number;
  hasLivePreview: boolean;
  vertexHandlePositions: readonly { readonly lon: number; readonly lat: number }[];
};

/** {@link createMountObservation} の入力。 */
export interface MountObservationOptions {
  /** 地図キャンバスのマウント先（AppShell が `onMapMount` に渡す div）。 */
  readonly el: HTMLDivElement;
  /** 観測対象となる唯一の U16 セッションストア。 */
  readonly store: MountStore;
  /** 稼働中のレンダラー（`__E2E__.screenToWorld` が参照する）。 */
  readonly rendererRef: MutableRefObject<AddHostPorts | null>;
}

/** {@link createMountObservation} の戻り値。 */
export interface MountObservation {
  /** HB-1 観測フックと pointer/wheel リスナーの取り付け先（地図入力層）。 */
  readonly hookTarget: HTMLElement;
  /** 地図セル（.map-area）。FR-111 のカーソル読み取りはここに付く。 */
  readonly mapCell: HTMLElement;
  /** 現在のカメラを観測フック（pan / zoom）とストアへ反映する。 */
  readonly publishCameraHooks: (camera: RenderCamera) => void;
  /** HB-14: このフレームで表示された地物数を反映する。 */
  readonly publishVisibleCountHook: (count: number) => void;
  /** HB3-9: 直前に描画したフレームの内訳を `__E2E__` へ反映する。 */
  readonly publishFrameHook: (summary: E2EFrameSummary) => void;
  /** 後始末（`__E2E__` の取り外し）。 */
  readonly dispose: () => void;
}

/**
 * HB-1 / HB-14 / HB3-9 の観測フックを取り付ける。取り付け先（`hookTarget` / `mapCell`）の解決もこの
 * 関数で行う。`createAddHostPorts` は最初の描画で同期的に `onCameraChange` を呼ぶため、
 * どちらもレンダラーより先に決まっている必要がある。入力側も同じ 2 つの要素へリスナーを
 * 登録するため、解決規則を 1 か所に集約する。
 */
export function createMountObservation(
  options: MountObservationOptions,
): MountObservation {
  const { el, store, rendererRef } = options;

  // HB-1 観測フックの取り付け先。`createAddHostPorts` は初回描画時にフックの初期値を設定するため
  // 同期的に `onCameraChange` を呼ぶ。そのため、レンダラー作成より先に解決しておく。
  // 未定義のままそのコールバック内で `hookTarget` を参照すると、TDZ の ReferenceError でマウントが
  // クラッシュする。ポインターとホイールのリスナーは地図入力層に取り付ける（教訓 5.14）。まだ
  // 存在しない場合は、念のためキャンバスのマウント要素を代わりに使う。
  const inputLayer = el.parentElement?.querySelector<HTMLElement>(
    '[data-testid="map-input-layer"]',
  );
  const hookTarget: HTMLElement = inputLayer ?? el;

  // 地図セル（.map-area）。キャンバスのマウント要素、入力層、オーバーレイ層の祖先要素である。
  // レビュー修正により、FR-111 のカーソル座標表示のフックは入力層ではなくここに取り付ける。ツールの
  // 入力ブリッジ（追加 / 切断 / 併合 / 再所属 / 測量）は入力層の兄弟要素として上に重なっている。
  // そのため、入力層に付けるとブリッジ上の移動が入力層に届かず、ブリッジに入った時点で入力層の
  // `pointerleave` が発火し、測量（FR-16）や作図など座標が最も必要なモードで表示が消えてしまう。
  // 地図セルに付ければ、どの層の上の移動もバブリングして届き、`pointerleave` はポインターが実際に
  // 地図セルを出たときだけ発火する。これにより「地図の上か否か」を地図領域そのものに対して一度だけ
  // 判定でき、新しいツールオーバーレイも、ツールごとの接続漏れなく自動で対象になる（教訓 5.7
  // 部分結線禁止）。
  const mapCell: HTMLElement = el.parentElement ?? hookTarget;

  /** 現在のカメラの移動量（pan）とズームを観測フックへ反映する。 */
  const publishCameraHooks = (camera: RenderCamera): void => {
    // 移動量（pan）は FR-11 の原点 (0,0) からのカメラ中心の変位であり、ドラッグで変化する。
    // E2E では操作前後の差分を読む。ズーム値はそのまま入れる。
    hookTarget.dataset['panX'] = String(camera.centerLon);
    hookTarget.dataset['panY'] = String(camera.centerLat);
    hookTarget.dataset['zoom'] = String(camera.zoom);
    // 根本修正（不具合調査: 分割ツールの固定円半径と閉線判定が初期 zoom のまま古い
    // 値になっていた）。描画カメラのすべての変更を U16 ストアのカメラ状態へ反映する（技術方針 2.5:
    // カメラ状態はセッションストアが保持する）。初回描画時の FR-11 全体表示、サイズ 0 から計測後の
    // 再調整、writeCamera を通るすべてのパンやホイール操作について、これが唯一の反映経路である。
    // これにより、store.camera を購読する側（U26 分割ツールの固定円半径と閉線判定の zoom
    // プロパティ）は常にレンダラーの実際の zoom を受け取る。初回操作まで実際の全体表示の zoom
    // とずれていた DEFAULT_CAMERA.zoom=1 の仮の値は参照しない（状態の二重管理を避ける、教訓
    // 5.29）。ストアの Camera には panX / panY もあるため、描画カメラが持つ 3 つの変換
    // フィールドだけを更新する。
    const s = store.getState();
    const cur = s.camera;
    // カメラ変更 1 回につきストア更新は 1 回に抑える。`updateCamera` は同じ set() 内で `centerLon`
    // をトップレベルの FR-12 の経度状態へも反映する（store.ts）。これにより、最も頻繁に呼ばれる
    // パンやホイール操作で購読通知が updateCamera と setCenterLon の 2 回ではなく 1 回で済む。この
    // 条件分岐は centerLon の反映も兼ねる。カメラのフィールドが変わっていなければ centerLon
    // （camera.centerLon と等しい）も変わっていないため、書き込みは不要である。
    if (
      cur.zoom !== camera.zoom ||
      cur.centerLon !== camera.centerLon ||
      cur.centerLat !== camera.centerLat
    ) {
      s.updateCamera({
        zoom: camera.zoom,
        centerLon: camera.centerLon,
        centerLat: camera.centerLat,
      });
    }
  };

  /**
   * HB-14 観測フック: 直近の合成で経度の周期（360°）を考慮した表示領域のクリップ後に残った確定済み
   * 地物の数を `data-visible-feature-count` へ反映する（既存の app-active-feature 方式）。
   * 振る舞いを確認する E2E では、面情報を 1 つ確定して段階的に拡大し、地物が画面上に
   * 残っているのにこの数が誤って 0 にならないことを検証する（拡大すると地物が消える不具合の再発
   * 防止）。状態の実体を持たず、値をそのまま反映するだけである。
   */
  const publishVisibleCountHook = (count: number): void => {
    hookTarget.dataset['visibleFeatureCount'] = String(count);
  };

  let lastFrame: E2EFrameSummary = {
    handle: 0,
    label: 0,
    namesSettled: true,
    shape: 0,
    point: 0,
    line: 0,
    dashedLine: 0,
    preview: 0,
    hasLivePreview: false,
    vertexHandlePositions: [],
  };
  const e2eWindow = el.ownerDocument.defaultView;
  // 観測用の関数はレジストリ（`ui/e2e/harness.ts`）へ 1 つずつ登録する（B5）。
  // 操作用関数と同じ `window.__E2E__` 上に配置され、解除時は自身が登録した関数だけを取り除く。
  const unregisterObservation: (() => void)[] = [];
  if (e2eWindow !== null) {
    const observation = {
      /** The live active feature id ('' when none). */
      getActiveFeature: (): string =>
        (store.getState().activeFeature as unknown as string | null) ?? '',
      /** The live active tool id ('' when none) — the toolbar's aria-pressed tool. */
      getActiveTool: (): string =>
        (store.getState().activeTool as unknown as string | null) ?? '',
      /** 現在の操作モード（'view' / 'add' / 'edit'）。 */
      getMode: (): string => store.getState().mode,
      /** 直前に描画したフレームの種別ごとの描画要素数（handle / label / shape / point / line）。 */
      getPrimitiveCounts: (): E2EFrameSummary => ({ ...lastFrame }),
      /** このフレームにツールのプレビュー（FR-78 仮表示オーバーレイ）があるかどうか。 */
      hasLivePreview: (): boolean => lastFrame.hasLivePreview,
      /**
       * FR-42 / FR-43: 現在描画している一意な地物の数。地図描画と同じ U34 の表示パイプライン
       * （現在の displayControl を渡した buildCommittedFeatures）で解決する。
       * 全体の階層深度を変更すると、地物が集約地物にまとめられて減るか、下位領域へ展開されて
       * 増える。そのため、振る舞いを確認する E2E では階層深度スライダーを動かしたときにこの数が
       * 変わることを検証し、階層深度の UI が表示解決に接続されている根拠とする。
       * 複数のポリゴンを持つ集約地物を 1 地物として数えるため、描画要素数ではなく一意な地物 ID の
       * 数を使う。
       */
      getDrawnFeatureCount: (): number => {
        const s = store.getState();
        const drawn = buildCommittedFeatures(
          s.domain,
          s.currentTime,
          s.activeFeature,
          s.displayControl,
          // FR-113: この数は表示フィルターも反映する（面オフなら描画数が減る）。
          // 表示フィルターの E2E では、種別や階層深度の切り替えでこの数が変わることを検証する。
          s.filter,
        );
        return new Set(drawn.map((f) => f.id)).size;
      },
      /**
       * FR-113 Phase 2: 描画された各地物の実際の塗り色を、地物 ID をキーとして返す。地図描画と同じ
       * buildCommittedFeatures（現在のフィルターを含む）と、レンダラー自身の `activeColor` 規則
       * （強調時は `style.selectedColor`、それ以外は fill）で算出する。FR-113 の不透明度は文字列に
       * 反映済みであり、完全不透明なら `#rrggbb`、薄くした状態なら `rgba(…)` になる。これにより、
       * 振る舞いを確認する E2E はストアではなく実際の描画バッチから「強調した地物以外が淡くなる」
       * ことを検証できる。また、`style.fill` の反映だけでは検出できない、強調した地物が選択色で塗り
       * 直される回帰も検出できる。これは読み取り専用の観測であり、変換自体は Vitest で検証された
       * 純粋関数 `drawnFeatureFills` が行う。
       */
      getDrawnFeatureFills: (): Record<string, string> => {
        const s = store.getState();
        return drawnFeatureFills(
          buildCommittedFeatures(
            s.domain,
            s.currentTime,
            s.activeFeature,
            s.displayControl,
            s.filter,
          ),
        );
      },
      /**
       * HB3-4: 直前に描画したフレームにおける、アクティブ地物の頂点編集ハンドルの世界座標を返す。
       * ドラッグ中はプレビュー位置になる。振る舞いを確認する E2E では、ドラッグ中にハンドルが
       * カーソルに追従し、離した後に確定済みの位置へ戻らないことを検証する。
       */
      getVertexHandlePositions: (): readonly {
        readonly lon: number;
        readonly lat: number;
      }[] => lastFrame.vertexHandlePositions.map((p) => ({ lon: p.lon, lat: p.lat })),
      /**
       * HB3-4: 現在のレンダラーの逆変換（描画や当たり判定と同じ変換）を使って、
       * クライアントの画面座標を世界座標へ変換する。ドラッグの E2E がカメラ状態に依存せず、
       * 既知の画面上の角に対応する確定済みハンドルを特定できるようにする。
       * レンダラーのマウント前は null を返す。
       */
      screenToWorld: (
        clientX: number,
        clientY: number,
      ): { readonly lon: number; readonly lat: number } | null =>
        rendererRef.current?.screenToWorld(clientX, clientY) ?? null,
      /**
       * 増分 8A の手直し（GPT #3）: 現在表示している年の確定済みの地物 `featureId` が参照している
       * 頂点を、ID と座標で返す。頂点のハンドルには ID が無いため、「どの頂点が動いたか」を ID で
       * 照合するために使う。参照できない場合は空配列を返す。
       */
      getCommittedVertices: (
        featureId: string,
      ): readonly { readonly id: string; readonly lon: number; readonly lat: number }[] => {
        const s = store.getState();
        const feature = featureByIdAt(s.domain, s.currentTime, asFeatureId(featureId));
        if (feature === undefined) return [];
        const vertices = verticesAt(s.domain, s.currentTime);
        const out: { id: string; lon: number; lat: number }[] = [];
        for (const id of referencedVertexIds(feature)) {
          const v = getVertex(vertices, id);
          if (v !== undefined) out.push({ id: String(id), lon: v.coordinate.lon, lat: v.coordinate.lat });
        }
        return out;
      },
      /**
       * 増分 8A の手直し: 現在選択しているすべての頂点の ID を返す。
       * `app-active-vertex` は 1 つしか出力しないためである。
       */
      getSelectedVertexIds: (): readonly string[] =>
        [...store.getState().selection.vertexIds].map(String),
      /**
       * 増分 6 の中身 8: 時刻レールを観測する 3 つの関数。実体はレールが
       * `ui/e2e/rail-observation.ts` のレジストリへ登録し、ここでは参照するだけにする。これは
       * `__E2E__` への書き込み先をレジストリ 1 つに保つためである（`ui/e2e/harness.ts` を参照）。
       * レールがまだマウントされていない間も関数自体は公開する。関数の有無でテストが分岐すると、
       * 「観測できないのか、値が 0 なのか」を区別できなくなるためである。
       */
      getAnchorLaneStats: (): AnchorLaneStats =>
        readRailObservation()?.getAnchorLaneStats() ?? ABSENT_LANE_STATS,
      getAnchorMarkPositions: (): readonly number[] =>
        readRailObservation()?.getAnchorMarkPositions() ?? [],
      getRailView: (): RailViewSnapshot =>
        readRailObservation()?.getRailView() ?? ABSENT_RAIL_VIEW,
      // 錨レーンに描画した名前ラベル（B124）。
      getAnchorLaneLabels: (): readonly AnchorLaneLabelSnapshot[] =>
        readRailObservation()?.getAnchorLaneLabels() ?? [],
      /**
       * 増分 8E の手直し（GPT 重 2）: 現在地図に描画している面情報の形状（ID から、
       * 各ポリゴンのリングごとの経度・緯度配列への対応）。描画と同じ `buildCommittedFeatures` を
       * 通る。重なり解決の E2E が、「適用で重なりが消え、残す側の形はそのまま、
       * Ctrl+Z で編集前の形へ戻る」ことを形状そのもので確認するための読み取り専用の関数である。
       */
      getDrawnFeatureShapes: (): Record<string, number[][][][]> => {
        const s = store.getState();
        const out: Record<string, number[][][][]> = {};
        for (const f of buildCommittedFeatures(
          s.domain,
          s.currentTime,
          s.activeFeature,
          s.displayControl,
          s.filter,
        )) {
          if (f.kind !== 'area') continue;
          out[f.id] = f.shape.map((piece) => piece.map((ring) => ring.map((c) => [c.lon, c.lat])));
        }
        return out;
      },
    };
    for (const [name, fn] of Object.entries(observation)) {
      unregisterObservation.push(registerE2eObservation(e2eWindow, name, fn));
    }
  }

  /** HB3-9: 直前に構成したフレームの描画要素数の集計を __E2E__ フックへ反映する。 */
  const publishFrameHook = (summary: E2EFrameSummary): void => {
    lastFrame = summary;
  };

  const dispose = (): void => {
    // HB3-9: このマウントで登録した観測項目を削除する。再マウント時には新しいレンダラーに結び付いた
    // 項目が再登録され、破棄済みのホストを参照する古いクロージャが残らないようにする。
    // 自身が登録した項目だけを取り除くため、同じオブジェクト上の操作用関数や新しいマウントの観測
    // 項目は残る（B5）。
    for (const unregister of unregisterObservation) unregister();
    unregisterObservation.length = 0;
  };

  return {
    hookTarget,
    mapCell,
    publishCameraHooks,
    publishVisibleCountHook,
    publishFrameHook,
    dispose,
  };
}
