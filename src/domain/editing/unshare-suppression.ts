import { anchorLonToRef } from '../geo/seam';
import type { WorldCoordinate } from '../coordinate';
import type { VertexId } from '../ids';
import { shouldLiftSuppression } from '../shared-vertex';
import type { TimePoint } from '../time/time-point';
import type { WorldToScreen } from './snap';

interface Epoch {
  readonly currentTime: TimePoint;
  readonly projectLoadNonce: number;
}

function sameEpoch(a: Epoch, b: Epoch): boolean {
  return a.currentTime === b.currentTime && a.projectLoadNonce === b.projectLoadNonce;
}

/**
 * 一つの編集セッションだけが持つメモ。文書に書かず、変更を描画へ通知しない。
 *
 * 取り消し・やり直しでは何もしない（B478）。頂点は動かすたびに新しい番号になるので、組を番号ごとに
 * 残しておけば、取り消しで戻った番号には、その番号だったときの組がそのまま当てはまる。共有の解除
 * そのものを取り消すと、解除でできた番号がどの地物からも消えるので、その組は効かない。
 * 共有の解除とほかの操作は採番が別なので、取り消しで消えた番号が別の頂点に付くことはある。そのときも、
 * 相手から離れた所から引けば、組はその引きで解ける。
 */
export function createUnshareSuppression() {
  let previous: Epoch | undefined;
  // 吸着し合わない頂点の組（向きなし）。解除した側と元の相手の組に加え、同じ相手から
  // 別々に解除した頂点どうしの組も持つ（同じ位置にあるので、放っておくと互いに
  // すぐ吸着し直す。B421）。
  const pairs = new Map<VertexId, Set<VertexId>>();
  // 引いている最中に吸着の距離の外へ出て解けた組。引きの間だけ持ち、確定したら新しい番号へ
  // 写さないことで解く（rename）。組そのものは消さないので、確定しなかった引きと、確定を
  // 取り消した後では、抑えが生きている。
  let liftedInDrag: [VertexId, VertexId][] = [];
  const isLifted = (a: VertexId, b: VertexId): boolean =>
    liftedInDrag.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  const alignEpoch = (epoch: Epoch): void => {
    if (previous !== undefined && sameEpoch(previous, epoch)) return;
    const { currentTime, projectLoadNonce } = epoch;
    previous = { currentTime, projectLoadNonce };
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
     * 頂点が新しい番号へ付け替わったとき（頂点の移動の確定）、組を新しい番号へ写す。
     * 写さないと、次にその頂点を引くときに抑えが効かず、元の相手へすぐ吸着し直す。
     * 引いている最中に解けた組は写さない。古い番号の組は、確定が取り消されたときのために残す。
     */
    rename(epoch: Epoch, renames: ReadonlyMap<VertexId, VertexId>): void {
      alignEpoch(epoch);
      const renamed = (id: VertexId): VertexId => renames.get(id) ?? id;
      const before = [...pairs].map(([id, counterparts]) => [id, [...counterparts]] as const);
      for (const [id, counterparts] of before) {
        if (!renames.has(id)) continue;
        for (const counterpart of counterparts) {
          if (!isLifted(id, counterpart)) link(renamed(id), renamed(counterpart));
        }
      }
    },
    /**
     * 頂点を引く操作の終わり。確定した引きでは、組を新しい番号へ写した（rename）後に呼ぶ。
     * 年や文書が変わっていたら、前の組はよみがえらせない。
     */
    settleDrag(epoch: Epoch): void {
      alignEpoch(epoch);
      liftedInDrag = [];
    },
    /**
     * 解除直後の組だけ。引いている頂点が解除した側でも元の相手側でも、組の相手を
     * 吸着候補から外す（B421。元の相手側を引いて解除した頂点へ戻す形も止める）。
     * 同じ相手から複数回解除した組や、解除した側でありながら別の組の相手でもある
     * 頂点があるので、引いている頂点が関わる組は全部見る。拘束後の頂点が相手の
     * 吸着半径を越えた組は、その引きの間、その組だけ抑えを解いて普通に吸着する
     * （引きの後も解けたままかは、確定したかで決まる。rename）。
     */
    targets(
      epoch: Epoch, dragged: VertexId, position: WorldCoordinate, radius: number,
      toScreen: WorldToScreen, positionOf: (id: VertexId) => WorldCoordinate | undefined,
    ): readonly VertexId[] {
      if (previous === undefined) return [];
      alignEpoch(epoch);
      const suppressed: VertexId[] = [];
      for (const counterpart of pairs.get(dragged) ?? []) {
        if (isLifted(dragged, counterpart)) continue;
        const body = positionOf(counterpart);
        if (body === undefined) {
          suppressed.push(counterpart);
          continue;
        }
        const a = toScreen(position);
        const b = toScreen({ ...body, lon: anchorLonToRef(body.lon, position.lon) });
        if (shouldLiftSuppression(Math.hypot(a.x - b.x, a.y - b.y), radius)) {
          liftedInDrag.push([dragged, counterpart]);
        } else {
          suppressed.push(counterpart);
        }
      }
      return suppressed;
    },
  };
}
