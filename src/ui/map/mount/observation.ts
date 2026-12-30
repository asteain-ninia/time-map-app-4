// E2E が地図の状態を読むための口（`window.__E2E__` と `data-zoom` などの属性）。読むだけで、
// 状態は持たない。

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

// 最後に描いたフレームの、種類ごとの描画要素の数。ホストの onFrameComposed で更新する。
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

export interface MountObservationOptions {
  /** 地図の canvas のマウント先（AppShell が `onMapMount` に渡す div）。 */
  readonly el: HTMLDivElement;
  readonly store: MountStore;
  /** 稼働中のレンダラー（`__E2E__.screenToWorld` が参照する）。 */
  readonly rendererRef: MutableRefObject<AddHostPorts | null>;
}

export interface MountObservation {
  /** HB-1 観測フックと pointer/wheel リスナーの取り付け先（地図入力層）。 */
  readonly hookTarget: HTMLElement;
  /** 地図セル（.map-area）。FR-111 のカーソル読み取りはここに付く。 */
  readonly mapCell: HTMLElement;
  /** 現在のカメラを観測フック（pan / zoom）とストアへ反映する。 */
  readonly publishCameraHooks: (camera: RenderCamera) => void;
  /** HB-14: このフレームで表示された地物数を反映する。 */
  readonly publishVisibleCountHook: (count: number) => void;
  /** 直前に描画したフレームの内訳を `__E2E__` へ反映する。 */
  readonly publishFrameHook: (summary: E2EFrameSummary) => void;
  /** 後始末（`__E2E__` の取り外し）。 */
  readonly dispose: () => void;
}

/**
 * 観測の口を取り付ける。`createAddHostPorts` は作るときに `onCameraChange` を呼ぶので、
 * 取り付け先（`hookTarget`・`mapCell`）はレンダラーより先に決める。
 */
export function createMountObservation(
  options: MountObservationOptions,
): MountObservation {
  const { el, store, rendererRef } = options;

  // 地図の入力の層。無ければ canvas のマウント先を使う。
  const inputLayer = el.parentElement?.querySelector<HTMLElement>(
    '[data-testid="map-input-layer"]',
  );
  const hookTarget: HTMLElement = inputLayer ?? el;

  // 地図のセル。カーソルの座標はここで受ける。入力の層で受けると、ツールの入力の層が上に
  // 重なったときに届かず、計測や作図の間に座標が消える。
  const mapCell: HTMLElement = el.parentElement ?? hookTarget;

  /** 現在のカメラの移動量（pan）とズームを観測フックへ反映する。 */
  const publishCameraHooks = (camera: RenderCamera): void => {
    // pan は、原点 (0,0) からのカメラの中心のずれ。
    hookTarget.dataset['panX'] = String(camera.centerLon);
    hookTarget.dataset['panY'] = String(camera.centerLat);
    hookTarget.dataset['zoom'] = String(camera.zoom);
    // カメラの変更をストアへ反映する、ただ 1 つの経路（教訓 5.29）。
    const s = store.getState();
    const cur = s.camera;
    // ストアの更新は 1 回にする。`updateCamera` は `centerLon` も一緒に書く。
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

  /** 画面に残った確定済みの地物の数を `data-visible-feature-count` に出す。 */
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
  // 自分が登録したものだけを、後で外す。
  const unregisterObservation: (() => void)[] = [];
  if (e2eWindow !== null) {
    const observation = {
      /** 選択中の地物の id（無ければ ''）。 */
      getActiveFeature: (): string =>
        (store.getState().activeFeature as unknown as string | null) ?? '',
      /** 使っているツールの id（無ければ ''）。 */
      getActiveTool: (): string =>
        (store.getState().activeTool as unknown as string | null) ?? '',
      /** 現在の操作モード（'view' / 'add' / 'edit'）。 */
      getMode: (): string => store.getState().mode,
      /** 最後に描いたフレームの、種類ごとの描画要素の数。 */
      getPrimitiveCounts: (): E2EFrameSummary => ({ ...lastFrame }),
      /** このフレームにツールのプレビュー（FR-78 仮表示オーバーレイ）があるかどうか。 */
      hasLivePreview: (): boolean => lastFrame.hasLivePreview,
      /** いま描いている地物の数。描画と同じ関数で求める。片がいくつあっても 1 と数える。 */
      getDrawnFeatureCount: (): number => {
        const s = store.getState();
        const drawn = buildCommittedFeatures(
          s.domain,
          s.currentTime,
          s.activeFeature,
          s.displayControl,
          s.filter,
        );
        return new Set(drawn.map((f) => f.id)).size;
      },
      /** 地物ごとの、実際に塗った色（{@link drawnFeatureFills}）。 */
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
      /** 最後に描いたフレームの、頂点ハンドルの位置（ドラッグ中は動いている位置）。 */
      getVertexHandlePositions: (): readonly {
        readonly lon: number;
        readonly lat: number;
      }[] => lastFrame.vertexHandlePositions.map((p) => ({ lon: p.lon, lat: p.lat })),
      /** 画面の座標を世界の座標に直す。レンダラーがまだ無ければ null。 */
      screenToWorld: (
        clientX: number,
        clientY: number,
      ): { readonly lon: number; readonly lat: number } | null =>
        rendererRef.current?.screenToWorld(clientX, clientY) ?? null,
      /**
       * いまの年の地物 `featureId` の頂点を、ID と座標で返す（ハンドルには ID が無いので、
       * どの頂点が動いたかを調べるのに使う）。引けなければ空。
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
      /** 選んでいる頂点の全部の ID（`app-active-vertex` は 1 つしか出さない）。 */
      getSelectedVertexIds: (): readonly string[] =>
        [...store.getState().selection.vertexIds].map(String),
      /**
       * 時間軸の観測。中身は `ui/e2e/rail-observation.ts` にある。時間軸がまだ無い間も関数は置く
       * （読めないのか、値が 0 なのかを見分けるため）。
       */
      getAnchorLaneStats: (): AnchorLaneStats =>
        readRailObservation()?.getAnchorLaneStats() ?? ABSENT_LANE_STATS,
      getAnchorMarkPositions: (): readonly number[] =>
        readRailObservation()?.getAnchorMarkPositions() ?? [],
      getRailView: (): RailViewSnapshot =>
        readRailObservation()?.getRailView() ?? ABSENT_RAIL_VIEW,
      // 錨レーンに描画した名前ラベル。
      getAnchorLaneLabels: (): readonly AnchorLaneLabelSnapshot[] =>
        readRailObservation()?.getAnchorLaneLabels() ?? [],
      /** いま描いている面の形（ID ごとの、リングの経度・緯度）。描画と同じ関数で求める。 */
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

  /** 直前に構成したフレームの描画要素数の集計を __E2E__ フックへ反映する。 */
  const publishFrameHook = (summary: E2EFrameSummary): void => {
    lastFrame = summary;
  };

  const dispose = (): void => {
    // 自分が登録したものだけを外す。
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
