import { anchorLonToRef } from '../geo/seam';
import type { WorldCoordinate } from '../coordinate';
import type { VertexId } from '../ids';
import { shouldLiftSuppression } from '../shared-vertex';
import type { TimePoint } from '../time/time-point';
import type { WorldToScreen } from './snap';

interface Epoch {
  readonly currentTime: TimePoint;
  readonly projectLoadNonce: number;
  readonly undoRedoNonce: number;
}

function sameEpoch(a: Epoch, b: Epoch): boolean {
  return a.currentTime === b.currentTime &&
    a.projectLoadNonce === b.projectLoadNonce &&
    a.undoRedoNonce === b.undoRedoNonce;
}

/** 一つの編集セッションだけが持つメモ。文書に書かず、変更を描画へ通知しない。 */
export function createUnshareSuppression() {
  let previous: Epoch | undefined;
  // 吸着し合わない頂点の組（向きなし）。解除した側と元の相手の組に加え、同じ相手から
  // 別々に解除した頂点どうしの組も持つ（同じ位置にあるので、放っておくと互いに
  // すぐ吸着し直す。B421）。
  const pairs = new Map<VertexId, Set<VertexId>>();
  // 引いている最中に吸着の距離の外へ出て解けた組。引きが確定しなかったら戻す
  // （Esc でやめた引きで解けたままになると、次の引きで元の相手へすぐ吸着し直す）。
  let dragEpoch: Epoch | undefined;
  let liftedInDrag: [VertexId, VertexId][] = [];
  const alignEpoch = (epoch: Epoch): void => {
    if (previous !== undefined && sameEpoch(previous, epoch)) return;
    const { currentTime, projectLoadNonce, undoRedoNonce } = epoch;
    previous = { currentTime, projectLoadNonce, undoRedoNonce };
    pairs.clear();
    liftedInDrag = [];
  };
  const link = (a: VertexId, b: VertexId): void => {
    if (a === b) return;
    for (const [x, y] of [[a, b], [b, a]] as const) {
      const set = pairs.get(x);
      if (set === undefined) pairs.set(x, new Set([y]));
      else set.add(y);
    }
  };
  const unlink = (a: VertexId, b: VertexId): void => {
    pairs.get(a)?.delete(b);
    pairs.get(b)?.delete(a);
  };
  return {
    remember(epoch: Epoch, detachedPairs: readonly { readonly from: VertexId; readonly detached: VertexId }[]): void {
      alignEpoch(epoch);
      for (const { from, detached } of detachedPairs) {
        // 元の相手と既に組になっている頂点（同じ相手から先に解除した頂点など）は、
        // 同じ位置にあるので、新しく解除した頂点とも組にする。
        for (const other of [...(pairs.get(from) ?? [])]) link(detached, other);
        link(detached, from);
      }
    },
    /**
     * 頂点が新しい番号へ付け替わったとき（頂点の移動の確定）、組の番号も
     * 付け替える。付け替えないと、次にその頂点を引くときに抑えが効かず、
     * 元の相手へすぐ吸着し直す。引いている最中に解けた組も一緒に替える。
     */
    rename(epoch: Epoch, renames: ReadonlyMap<VertexId, VertexId>): void {
      alignEpoch(epoch);
      if (renames.size === 0 || pairs.size === 0) return;
      const renamed = (id: VertexId): VertexId => renames.get(id) ?? id;
      const next = new Map<VertexId, Set<VertexId>>();
      for (const [id, counterparts] of pairs) {
        const key = renamed(id);
        const set = next.get(key) ?? new Set<VertexId>();
        for (const counterpart of counterparts) {
          const to = renamed(counterpart);
          if (to !== key) set.add(to);
        }
        if (set.size > 0) next.set(key, set);
      }
      pairs.clear();
      for (const [id, counterparts] of next) pairs.set(id, counterparts);
      liftedInDrag = liftedInDrag.map(([a, b]) => [renamed(a), renamed(b)]);
    },
    /** 頂点を引く操作の始まり。最中に解けた組を覚えて、確定しなかったら戻せるようにする。 */
    beginDrag(epoch: Epoch): void {
      alignEpoch(epoch);
      const { currentTime, projectLoadNonce, undoRedoNonce } = epoch;
      dragEpoch = { currentTime, projectLoadNonce, undoRedoNonce };
      liftedInDrag = [];
    },
    /**
     * 引く操作の終わり。確定した引きでは解けた組はそのまま解けたままにし、確定
     * しなかった引き（取り消し・クリック・拒否・競合の板でやめる等）では戻す。
     * 年や文書が変わっていたら、前の組はよみがえらせない。
     */
    settleDrag(epoch: Epoch, committed: boolean): void {
      if (dragEpoch === undefined) return;
      const restore = !committed && sameEpoch(dragEpoch, epoch);
      dragEpoch = undefined;
      alignEpoch(epoch);
      if (restore) {
        for (const [a, b] of liftedInDrag) link(a, b);
      }
      liftedInDrag = [];
    },
    /**
     * 解除直後の組だけ。引いている頂点が解除した側でも元の相手側でも、組の相手を
     * 吸着候補から外す（B421。元の相手側を引いて解除した頂点へ戻す形も止める）。
     * 同じ相手から複数回解除した組や、解除した側でありながら別の組の相手でもある
     * 頂点があるので、引いている頂点が関わる組は全部見る。拘束後の頂点が相手の
     * 吸着半径を越えた組は、その組だけ抑えを解いて普通に吸着する（解けるのが
     * 確定するかは、引きの終わりで決まる。settleDrag）。
     */
    targets(
      epoch: Epoch, dragged: VertexId, position: WorldCoordinate, radius: number,
      toScreen: WorldToScreen, positionOf: (id: VertexId) => WorldCoordinate | undefined,
    ): readonly VertexId[] {
      if (previous === undefined) return [];
      alignEpoch(epoch);
      const suppressed: VertexId[] = [];
      for (const counterpart of [...(pairs.get(dragged) ?? [])]) {
        const body = positionOf(counterpart);
        if (body === undefined) {
          suppressed.push(counterpart);
          continue;
        }
        const a = toScreen(position);
        const b = toScreen({ ...body, lon: anchorLonToRef(body.lon, position.lon) });
        if (shouldLiftSuppression(Math.hypot(a.x - b.x, a.y - b.y), radius)) {
          unlink(dragged, counterpart);
          if (dragEpoch !== undefined) liftedInDrag.push([dragged, counterpart]);
        } else {
          suppressed.push(counterpart);
        }
      }
      return suppressed;
    },
  };
}
