// U24 — the confirm-time (RELEASE) edit flow: assemble the complete-state edit
// proposal and drive U13 (FR-59 / FR-61〜63, 教訓5.7 完了トリガー / 5.24 no-op).
//
// LAYER: pure `domain` logic. This module is the調停: on a confirming release it
// (1) runs the no-op guard (教訓5.24 — zero move / no change ⇒ do nothing, no
// ghost undo), (2) decides whether a still-standing snap candidate becomes a
// share pair to forward to U11 (受け入れ基準12 — only a candidate that survives to
// release counts; a lapsed one is dropped), and (3) hands ONE EditProposal to
// U13's startProcess (the SINGLE confirm path; we never re-implement the fixed
// pipeline here, spec §依存 U13 / 教訓5.26).
//
// The proposal carries the COMPLETE target state (FR-59 一体編集): even an
// attribute-only edit is the whole feature snapshot, never a partial confirm. The
// snapshot is opaque to U13; this unit provides a concrete {@link FeatureSnapshot}
// the U13 ports apply.

import { startProcess } from '../consistency/orchestrator';
import {
  createEditProposal,
  type ConsistencyPorts,
  type EditProposal,
  type ProcessResult,
} from '../consistency/types';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import type { Feature } from '../feature';
import type { Vertex } from '../vertex';
import type { WorldCoordinate } from '../coordinate';
import { coordinatesEqual } from '../coordinate';
import { isWorldLatitude } from '../geo/latitude';
import { anchorLonToRef } from '../geo/seam';
import { longEdgeStartIndexes, MAX_EDGE_LON_SPAN_DEG } from '../geo/long-edge';
import { toCell } from '../geometry/quantize';
import { dragDelta, EDIT_TOOL, isNoOp, type DragSession } from './drag-session';
import type { SnapDecision } from './snap';

/**
 * The concrete complete-state snapshot U24 confirms (FR-59). It is the whole
 * after-state for the touched feature: its full record plus any vertex bodies the
 * edit created / moved (the U13 ports merge them into app state). For a deletion
 * the feature is absent and `deletedFeatureId` is set (片落とし禁止: this is the
 * one indivisible proposal that includes the deletion).
 */
export interface FeatureSnapshot {
  /** The feature's complete after-state, or undefined when it is being deleted. */
  readonly feature?: Feature;
  /** Vertex bodies created or moved by this edit (id → new body). */
  readonly vertices: readonly Vertex[];
  /** Set when the edit deletes the feature entirely (line<2 / leaf no-territory / point). */
  readonly deletedFeatureId?: FeatureId;
  /**
   * A decided shared-vertex pair to share at confirm (FR-31). Present ONLY when a
   * snap candidate survived to release; U13/U11 execute the share + its FR-32
   * validation — U24 does not (受け入れ基準12). Absent ⇒ a plain move.
   */
  readonly sharePair?: { readonly dragged: VertexId; readonly target: VertexId };
  /**
   * **辺に頂点を足した編集**（FR-87 / N-06）のときだけ立つ: 足した辺の両端と、足した頂点。
   *
   * 足す辺を隣の地物と共有しているとき（両端の頂点を隣も続けて引いているとき）、足した
   * 頂点は **その辺を共有するすべての地物の輪に同じ頂点として入る**（共有頂点の規則。
   * 増分 8A の手直し・反証 重 2）。入れないと、押した地物の輪にだけ頂点が増え（T 字）、
   * あとでその頂点を動かすと隣との間に隙間ができる。入れるのは `applyEditProposal` で、
   * 同じ 1 つの提案の中なので取り消し 1 回で全部戻る。
   */
  readonly edgeInsert?: EdgeInsert;
  /**
   * **頂点の削除**（FR-88）のときだけ立つ: 削除した頂点（削除した順）。隣り合う面情報が共有する、境の途中の一直線上の
   * 頂点なら、共有している全部の面情報からも、見ている年から消す（問 22。
   * `shared-vertex-delete.ts`）。消すのは `applyEditProposal` で、同じ 1 つの提案の中なので取り消し 1 回で全部戻る
   * （辺に頂点を足す {@link edgeInsert} と対）。
   */
  readonly vertexDelete?: VertexDelete;
  /**
   * **頂点・地物の移動**で、動いた頂点の旧番号→新番号の対応（頂点不変化）。
   * `vertices` には新しい番号の体が入り、地物の記録は旧番号のまま渡す。
   * 付け替えは確定（`applyEditProposal`）が全履歴に対して行う ―― 共有相手が
   * 別の履歴に居るため、提案の側では付け替え切れない。動いていない頂点と、
   * 吸着が成立して吸着先の番号へ付け替わる主頂点は、ここに入らない。
   * 無ければ従来どおり同じ番号で動く（予約の無い引きなど）。集約地物の移動でも、
   * 計画で動く頂点ぶんの対応がここに載る。
   */
  readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
  /**
   * **頂点・地物の移動**で、利用者が画面で動かした経度の量（度）。保存する体は経度を畳むので、半周以上の移動は
   * 体の座標だけではどちら回りに動いたか分からない。確定の前の長い辺の関門（`geo/long-edge.ts` の
   * `introducedLongEdgeStartIndexes`）が、動いた頂点の向きを読むのに使う。
   */
  readonly movedLonDeg?: number;
}

/** {@link FeatureSnapshot.vertexDelete} の中身。 */
export interface VertexDelete {
  readonly vertexIds: readonly VertexId[];
}

/** {@link FeatureSnapshot.edgeInsert} の中身。 */
export interface EdgeInsert {
  readonly startVertexId: VertexId;
  readonly endVertexId: VertexId;
  /** 足した頂点（`vertices` に体が入っている id）。 */
  readonly vertexId: VertexId;
}

function buildSnapshot(input: BuildSnapshotInput): FeatureSnapshot {
  const base: {
    feature?: Feature;
    vertices: readonly Vertex[];
    deletedFeatureId?: FeatureId;
    sharePair?: { dragged: VertexId; target: VertexId };
    edgeInsert?: EdgeInsert;
    vertexDelete?: VertexDelete;
    movedVertexRenames?: ReadonlyMap<VertexId, VertexId>;
    movedLonDeg?: number;
  } = { vertices: input.vertices };
  if (input.feature !== undefined) base.feature = input.feature;
  if (input.deletedFeatureId !== undefined) base.deletedFeatureId = input.deletedFeatureId;
  if (input.sharePair !== undefined) base.sharePair = input.sharePair;
  if (input.edgeInsert !== undefined) base.edgeInsert = input.edgeInsert;
  if (input.vertexDelete !== undefined) base.vertexDelete = input.vertexDelete;
  if (input.movedVertexRenames !== undefined && input.movedVertexRenames.size > 0) {
    base.movedVertexRenames = input.movedVertexRenames;
  }
  if (input.movedLonDeg !== undefined) base.movedLonDeg = input.movedLonDeg;
  return base;
}

interface BuildSnapshotInput {
  readonly feature?: Feature | undefined;
  readonly vertices: readonly Vertex[];
  readonly deletedFeatureId?: FeatureId | undefined;
  /**
   * Accepts an explicit `undefined` (the return shape of
   * {@link decideSharePairAtRelease}) so callers can forward a possibly-absent
   * share pair without conditional spreading; {@link buildSnapshot} drops the key
   * when undefined to honour exactOptionalPropertyTypes on {@link FeatureSnapshot}.
   */
  readonly sharePair?: { readonly dragged: VertexId; readonly target: VertexId } | undefined;
  /** 辺に頂点を足した編集の、辺の両端と足した頂点（{@link FeatureSnapshot.edgeInsert}）。 */
  readonly edgeInsert?: EdgeInsert | undefined;
  /** 頂点の削除で削除した頂点（{@link FeatureSnapshot.vertexDelete}）。 */
  readonly vertexDelete?: VertexDelete | undefined;
  /** 動いた頂点の旧番号→新番号（{@link FeatureSnapshot.movedVertexRenames}）。空なら付けない。 */
  readonly movedVertexRenames?: ReadonlyMap<VertexId, VertexId> | undefined;
  /** 利用者が画面で動かした経度の量（{@link FeatureSnapshot.movedLonDeg}）。 */
  readonly movedLonDeg?: number | undefined;
}

/**
 * この提案の確定で付け替わる頂点の旧番号→新番号（動いた頂点の付け替えと、
 * 吸着で共有になる主頂点）。選択状態を付け替えるために画面が読む。
 * 付け替えが無ければ undefined。
 */
export function vertexRenamesOfSnapshot(
  snapshot: FeatureSnapshot,
): ReadonlyMap<VertexId, VertexId> | undefined {
  const renames = new Map<VertexId, VertexId>(snapshot.movedVertexRenames ?? []);
  if (snapshot.sharePair !== undefined && snapshot.sharePair.dragged !== snapshot.sharePair.target) {
    renames.set(snapshot.sharePair.dragged, snapshot.sharePair.target);
  }
  return renames.size === 0 ? undefined : renames;
}

// --- snap → share-pair decision at release (受け入れ基準12) -------------------

/**
 * Decide the share pair from the session's LIVE snap candidate at release. A
 * candidate that is still standing AND the session is dragging a vertex with a
 * known id becomes a share pair forwarded to U11; otherwise undefined (a lapsed /
 * never-standing candidate is dropped — "snapped but released away ⇒ no share",
 * FR-31). U24 only DECIDES the pair; U11 validates (FR-32) and shares.
 */
export function decideSharePairAtRelease(
  session: DragSession,
): { readonly dragged: VertexId; readonly target: VertexId } | undefined {
  const snap: SnapDecision | null = session.snap;
  if (snap === null) return undefined;
  const dragged = session.draggedVertexId;
  if (dragged === undefined) return undefined; // feature-move has no single vertex.
  if (dragged === snap.vertexId) return undefined; // never share with itself.
  return { dragged, target: snap.vertexId };
}

// --- attribute-only no-op (教訓5.24 baseline same source as form sync) --------

/**
 * True iff a feature's after-state is structurally identical to its baseline,
 * used by the attribute-edit confirm path so an unchanged attribute commit makes
 * no history entry (受け入れ基準10). Compared on the COMPLETE feature value so a
 * partial check cannot let a real change slip (FR-59). Vertex bodies are compared
 * by the moved set being empty / coordinate-equal.
 */
export function isFeatureUnchanged(baseline: Feature, candidate: Feature): boolean {
  return shallowFeatureEqual(baseline, candidate);
}

function shallowFeatureEqual(a: Feature, b: Feature): boolean {
  // Reference-equal is the fast path; otherwise compare the serialisable shape.
  if (a === b) return true;
  return JSON.stringify(a) === JSON.stringify(b);
}

// --- the RELEASE entry point (教訓5.7 完了トリガー) --------------------------

export const RELEASE_OUTCOME = {
  /** Nothing changed: no consistency run, no history (教訓5.24). */
  NoOp: 'no-op',
  /** A proposal was assembled and U13 ran; carries the process result. */
  Processed: 'processed',
  /**
   * **確定の関門が断った**（増分 3 の手直し A5 / A6）。何も記録せず、理由だけを返す。
   * `NoOp`（何も変わっていないので黙って終わる）とは別の値である ―― こちらは
   * 「変わろうとしたが通せなかった」ので、**画面に理由を出さなければならない**
   * （無反応にしない。設計書 §H.5 / G-23 の共通の出口）。
   */
  Refused: 'refused',
} as const;

/**
 * 確定を断った理由（機械可読。文言は UI 層が持つ ―― 教訓 5.26 拒否理由は
 * 「テストできる値」と「通知の文」の両方を返す）。
 */
export const EDIT_REFUSAL = {
  /**
   * N-51: 1 回の移動で経度を 180 度以上動かした（技術方針 §6.8）。保存形式は
   * 「隣り合う頂点は最短方向で繋がっている」と仮定するので、この移動で生まれる辺は
   * **保存して読み直すと必ず別の形になる**。追加の道具は同じ規則で断っており
   * （`domain/add/shape-draft.ts` の `confirmShape`）、編集だけ素通りしていた（反証 #4）。
   */
  LongDrag: 'long-drag',
  /**
   * 緯度 ±90 度の外へ頂点を置こうとした（バグ狩り #3）。北極の上にも南極の下にも
   * 場所は無い。状態行が同じ場所で座標を「—」と出しているのに操作だけ通っていた。
   */
  OutsideWorld: 'outside-world',
} as const;

export type EditRefusalKind = (typeof EDIT_REFUSAL)[keyof typeof EDIT_REFUSAL];

export type ReleaseOutcome<S> =
  | { readonly kind: typeof RELEASE_OUTCOME.NoOp }
  | { readonly kind: typeof RELEASE_OUTCOME.Refused; readonly reason: EditRefusalKind }
  | {
      readonly kind: typeof RELEASE_OUTCOME.Processed;
      readonly result: ProcessResult<S>;
      readonly proposal: EditProposal<FeatureSnapshot>;
    };

/**
 * 確定の関門（増分 3 の手直し A5 / A6）。通らなければ理由を返す（通れば null）。
 *
 * **経度は「1 回の移動の差」で見る**。保存されている座標どうしの差で見てはいけない ――
 * 日付変更線をまたぐ正しい地物は代表値では 358 度離れて見えるので、それを断ると継ぎ目の
 * 地物が 1 つも編集できなくなる。断るべきなのは **利用者が意図した移動が半周以上のとき**で、
 * それはドラッグの押した点と離した点の差にそのまま表れる（`dragDelta`）。
 *
 * **緯度は移動後の体で見る**。こちらは差ではなく位置そのものが世界の外かどうかである。
 */
function refusalFor(
  session: DragSession,
  snapshot: FeatureSnapshot,
  movingRings: readonly MovingRing[] | undefined,
): EditRefusalKind | null {
  if (longEdgeAfterMove(session, snapshot, movingRings)) return EDIT_REFUSAL.LongDrag;
  for (const v of snapshot.vertices) {
    if (!isWorldLatitude(v.coordinate.lat)) return EDIT_REFUSAL.OutsideWorld;
  }
  return null;
}

/**
 * この移動で **保存できない長さの辺** ができるか。
 *
 * リングが渡されていれば、動く頂点にドラッグの変位を足した **結果の並び** を
 * `longEdgeStartIndexes`（追加の道具と同じ 1 本）に掛け、長さが変わった辺が長ければ断る。渡されていなければ、
 * 1 回の移動量そのものが半周以上かどうかで粗く見る（それでも「意図が半周以上」は捕まる）。
 */
function longEdgeAfterMove(
  session: DragSession,
  snapshot: FeatureSnapshot,
  movingRings: readonly MovingRing[] | undefined,
): boolean {
  const { dLon, dLat } = dragDelta(session);
  // 面を動かす 1 回の移動は、輪が渡されていても量を見る。集約地物では形の変わる輪だけが渡るので、
  // 辺が短く収まっていても、形の変わらない下位領域は半周以上動いている。
  if (
    movingRings === undefined ||
    movingRings.length === 0 ||
    session.target.tool === EDIT_TOOL.FeatureMove
  ) {
    if (Math.abs(dLon) >= MAX_EDGE_LON_SPAN_DEG) return true;
    if (movingRings === undefined || movingRings.length === 0) return false;
  }
  // 動く頂点は **記録に入る体**（確定の材料の `vertices`。畳んで目盛りに揃えたもの）で測る。動かす前の座標に
  // 移動量を足した値は、揃えると末尾がずれ、ちょうど 180 度になる辺を見逃す（B148 の審査）。体は畳んであるので、
  // 足した値と同じ周へ ±360° だけ寄せて並べる。材料に無い頂点（輪の id が渡らない呼び出し）は足した値のまま。
  const bodies = new Map<VertexId, WorldCoordinate>(snapshot.vertices.map((v) => [v.id, v.coordinate]));
  for (const ring of movingRings) {
    if (ring.movingIndexes.length === 0) continue;
    const moving = new Set<number>(ring.movingIndexes);
    const after = ring.coordinates.map((c, i) => {
      if (!moving.has(i)) return c;
      const shifted = { lon: c.lon + dLon, lat: c.lat + dLat };
      const id = ring.vertexIds?.[i];
      // 動いた頂点は新しい番号の体で運ばれる（頂点不変化）ので、輪の旧番号から
      // 対応を通して引く。引けないと足した値で測り、ちょうど 180 度の辺を見逃す。
      const body =
        id === undefined ? undefined : bodies.get(snapshot.movedVertexRenames?.get(id) ?? id);
      return body === undefined ? shifted : { lon: anchorLonToRef(body.lon, shifted.lon), lat: body.lat };
    });
    // 断るのは、この移動で長さが変わった辺だけ。両端が動かない辺と、両端が同じだけ動いた辺は、もとからその長さ
    // なので、長くても断らない（もともと長い辺を持つ記録の、関係のない頂点とその辺の両端を動かせるように）。
    const n = after.length;
    const span = (list: readonly WorldCoordinate[], i: number): number =>
      toCell(list[(i + 1) % n]!.lon) - toCell(list[i]!.lon);
    if (longEdgeStartIndexes(after, ring.closed).some((i) => span(after, i) !== span(ring.coordinates, i))) return true;
  }
  return false;
}

/**
 * 動かす前のリング 1 本を、**画面に見えているとおりの連続経度**で表したもの
 * （増分 3 の手直し 2 回目 / A5）。確定の関門はこれに移動量を足して、
 * **移動後の辺**が保存できる長さに収まるかを見る。
 *
 * **なぜ移動量だけでは足りないか**: 1 回の移動が 180 度未満でも、動かした先が隣の頂点から
 * 見て 180 度以上になれば、保存して読み直したときに別の形になる（実測: 160 度の移動で
 * 経度差 211.8 度の辺ができた）。**追加の道具と同じ 1 本**（`longEdgeStartIndexes`）で
 * 結果の辺そのものを見る。
 *
 * **なぜ「連続経度」でなければならないか**: 保存されている代表値のままだと、日付変更線を
 * またぐ正しい地物（179 度 → −179 度）が 358 度の差に見えて誤爆する。画面に見えている
 * 並び＝連続へ戻した列に対して測るのが、利用者の意図と一致する唯一の測り方である。
 */
export interface MovingRing {
  /** 動かす前の頂点の並び（連続経度）。添字は下の `movingIndexes` と対応する。 */
  readonly coordinates: readonly WorldCoordinate[];
  /**
   * `coordinates` と同じ並びの頂点 id（B148 の審査）。渡されていれば、動く頂点は確定の材料の体（記録に入る
   * 座標）で測る。`buildMovingRings` は必ず渡す。
   */
  readonly vertexIds?: readonly VertexId[];
  /** 面のリングなら真（最後の頂点から先頭へ戻る「閉じる辺」も数える）。線は偽。 */
  readonly closed: boolean;
  /** このドラッグで動く頂点の添字（空なら、このリングは移動の影響を受けない）。 */
  readonly movingIndexes: readonly number[];
}

/**
 * 確定の手続きの呼び方。素の `ports` か、束ねが提案に結び直して走らせる `runProcess` か。
 * 束ねの `.ports` は `detectSpatial` が空なので、重なりを見たい経路は `runProcess` を渡す（教訓 5.101）。
 */
export type ReleaseProcess<S> =
  | {
      /** The U13 dependency ports (FR-61 pipeline). */
      readonly ports: ConsistencyPorts<S, FeatureSnapshot>;
      readonly runProcess?: undefined;
    }
  | {
      readonly ports?: undefined;
      /** 組み上がった提案を、束ねの `startProcess`（提案に結び直した検出）へ流す。 */
      readonly runProcess: (proposal: EditProposal<FeatureSnapshot>) => ProcessResult<S>;
    };

export type ReleaseInput<S> = ReleaseProcess<S> &
  ReleasePreparation & {
    /** The current domain state to validate against. */
    readonly current: S;
  };

/** 離したものから提案を組むのに要る物（確定の手続きはまだ走らせない）。 */
export interface ReleasePreparation {
  readonly session: DragSession;
  /** The anchor time the edit confirms at (FR-59). */
  readonly anchorTime: TimePoint;
  /** The complete after-state snapshot for the touched feature (assembled by caller). */
  readonly snapshot: FeatureSnapshot;
  /**
   * Override the no-op decision (e.g. attribute-only edits where the gesture had
   * no move but the attribute changed). Default uses the drag {@link isNoOp}.
   */
  readonly forceChanged?: boolean;
  /**
   * 動かす前のリング（連続経度）と、そのうち動く頂点の添字（増分 3 の手直し 2 回目 / A5）。
   * 渡されていれば **移動後の辺そのもの**を見る。渡されていなければ（単体テストや、
   * リングを組み立てられない経路では）**1 回の移動量**で粗く見る ―― どちらも
   * `domain/geo/long-edge.ts` の同じ述語を通す。
   */
  readonly movingRings?: readonly MovingRing[];
}

/** {@link prepareRelease} の結果。手続きへ流す提案か、手続きの前に決まった結末か。 */
export type PreparedRelease =
  | { readonly proposal: EditProposal<FeatureSnapshot>; readonly settled?: undefined }
  | {
      readonly proposal?: undefined;
      readonly settled:
        | { readonly kind: typeof RELEASE_OUTCOME.NoOp }
        | { readonly kind: typeof RELEASE_OUTCOME.Refused; readonly reason: EditRefusalKind };
    };

/** 離したものが変化か・確定の関門を通るかを見て、提案を組む。確定の手続きは呼び手が走らせる。純粋。 */
export function prepareRelease(input: ReleasePreparation): PreparedRelease {
  const changed = input.forceChanged === true || !isNoOp(input.session);
  // No-op guard: a zero-move drag with no forced change does nothing (教訓5.24).
  if (!changed && input.snapshot.sharePair === undefined) {
    return { settled: { kind: RELEASE_OUTCOME.NoOp } };
  }

  const featureId = input.snapshot.deletedFeatureId ?? input.snapshot.feature?.id;
  if (featureId === undefined) {
    // 空の写し: 編集の相手が見つからないか、動かした頂点が全部元の場所にある（B544）。確定するものが無いので、
    // 断りの判定より先に見る（何も変わらない引きへ「半周以上」などの文を出さない。教訓5.18）。
    return { settled: { kind: RELEASE_OUTCOME.NoOp } };
  }

  // 確定の関門（A5 / A6）。**記録する前**に見る（教訓 5.22 確定までの非破壊）。
  const refusal = refusalFor(input.session, input.snapshot, input.movingRings);
  if (refusal !== null) {
    return { settled: { kind: RELEASE_OUTCOME.Refused, reason: refusal } };
  }

  return { proposal: createEditProposal(featureId, input.anchorTime, input.snapshot) };
}

/**
 * Confirm a release: run the no-op guard, then (if changed) assemble the proposal
 * and drive U13's fixed-order pipeline. The SINGLE confirm path (教訓5.26): the
 * full integrity check always goes through U13. Pure — U13 commits via its ports,
 * nothing is mutated here.
 */
export function confirmRelease<S>(input: ReleaseInput<S>): ReleaseOutcome<S> {
  const { proposal, settled } = prepareRelease(input);
  if (settled !== undefined) return settled;
  return { kind: RELEASE_OUTCOME.Processed, result: runReleaseProcess(input, input.current, proposal), proposal };
}

/** 組んだ提案を、渡された呼び方で一気に手続きへ流す。 */
export function runReleaseProcess<S>(
  process: ReleaseProcess<S>,
  current: S,
  proposal: EditProposal<FeatureSnapshot>,
): ProcessResult<S> {
  return process.runProcess !== undefined
    ? process.runProcess(proposal)
    : startProcess(current, proposal, process.ports);
}

// --- small helper: build a snapshot value (factory, never bare literal) -------

export { buildSnapshot, coordinatesEqual };
