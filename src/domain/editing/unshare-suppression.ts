import { anchorLonToRef } from '../geo/seam';
import type { WorldCoordinate } from '../coordinate';
import type { VertexId } from '../ids';
import { shouldLiftSuppression } from '../shared-vertex';
import type { WorldToScreen } from './snap';

interface Epoch {
  readonly projectLoadNonce: number;
  readonly undoRedoNonce: number;
}

type PairSnapshot = ReadonlyMap<VertexId, ReadonlySet<VertexId>>;
function isRoot(root: unknown): root is object {
  return typeof root === 'object' && root !== null;
}

/**
 * 共有を解除した頂点が、すぐに元の相手へ吸着し直すのを抑える。
 *
 * 編集中だけの一時的な状態で、保存しない。抑えるのをやめるのは、吸着の距離の外へ離したときだけ。
 * 表示する年を替えても保つ。
 */
export function createUnshareSuppression() {
  const sameSession = (a: Epoch, b: Epoch): boolean => a.projectLoadNonce === b.projectLoadNonce;
  const sameEpoch = (a: Epoch, b: Epoch): boolean =>
    sameSession(a, b) && a.undoRedoNonce === b.undoRedoNonce;
  let previous: Epoch | undefined;
  // 吸着し合わない頂点の組（向きは無い）。解除した頂点と元の相手のほか、同じ相手から別々に解除した
  // 頂点どうしも組にする（同じ位置にあるので、互いに吸着してしまう）。組は、番号が替わる前の元の
  // 番号で持つ（{@link originOf}）。
  const pairs = new Map<VertexId, Set<VertexId>>();
  // 頂点を動かすと番号が替わるが、より古い年には元の番号が残る。どの番号も同じ頂点とみなし、
  // どの年で離しても組が解けるようにする。番号の対応は事実の記録なので、取り消し・やり直しでは
  // 戻さない。
  const origins = new Map<VertexId, VertexId>();
  const namesByOrigin = new Map<VertexId, Set<VertexId>>();
  const originOf = (id: VertexId): VertexId => origins.get(id) ?? id;
  const namesOf = (origin: VertexId): readonly VertexId[] => [origin, ...(namesByOrigin.get(origin) ?? [])];
  const forgetNames = (): void => {
    origins.clear();
    namesByOrigin.clear();
  };
  // 取り消すと、記録も頂点の番号もその時点へ戻るので、その時点で有効だった組だけを戻す。
  // 履歴から消えた記録を、このキャッシュが持ち続けることは無い。
  let rootSnapshots = new WeakMap<object, PairSnapshot>();
  // 組に変化がない普通の命令のたびに同じ内容を複製しない。
  let cachedSnapshot: PairSnapshot | undefined;
  const snapshot = (): PairSnapshot => {
    cachedSnapshot ??= new Map([...pairs].map(([id, set]) => [id, new Set(set)]));
    return cachedSnapshot;
  };
  // ドラッグ中に、吸着の距離の外へ出て解けた組。確定しなければ元に戻す。戻さないと、Esc で中止した
  // 次のドラッグで、元の相手へすぐ吸着する。
  let dragEpoch: Epoch | undefined;
  let liftedInDrag: [VertexId, VertexId][] = [];
  const alignEpoch = (epoch: Epoch): void => {
    if (previous !== undefined && sameEpoch(previous, epoch)) return;
    if (previous !== undefined && !sameSession(previous, epoch)) {
      rootSnapshots = new WeakMap();
      forgetNames();
    }
    const { projectLoadNonce, undoRedoNonce } = epoch;
    previous = { projectLoadNonce, undoRedoNonce };
    pairs.clear();
    cachedSnapshot = undefined;
    liftedInDrag = [];
  };
  const link = (a: VertexId, b: VertexId): void => {
    if (a === b) return;
    for (const [x, y] of [[a, b], [b, a]] as const) {
      const set = pairs.get(x);
      if (set === undefined) {
        pairs.set(x, new Set([y]));
        cachedSnapshot = undefined;
      } else if (!set.has(y)) {
        set.add(y);
        cachedSnapshot = undefined;
      }
    }
  };
  const unlink = (a: VertexId, b: VertexId): void => {
    for (const [x, y] of [[a, b], [b, a]] as const) {
      const set = pairs.get(x);
      if (set === undefined || !set.delete(y)) continue;
      cachedSnapshot = undefined;
      if (set.size === 0) pairs.delete(x);
    }
  };
  return {
    /** 書類の変更では、同じ根へ戻っても前のセッションの覚えを復活させない。 */
    reset(): void {
      previous = undefined;
      rootSnapshots = new WeakMap();
      cachedSnapshot = undefined;
      pairs.clear();
      forgetNames();
      liftedInDrag = [];
      dragEpoch = undefined;
    },
    /**
     * 確定した新しい記録の時点の組を控える。引いている間に解けた組や、確定の直前の番号の付け
     * 替えを、古い記録の控えに混ぜない。
     */
    checkpoint(epoch: Epoch, root: unknown): void {
      alignEpoch(epoch);
      if (!isRoot(root)) return;
      rootSnapshots.set(root, snapshot());
    },
    /** 取り消し／やり直しで実際に戻った根に限り、その時点の組を戻す。 */
    restoreForRoot(epoch: Epoch, root: unknown): void {
      alignEpoch(epoch);
      const saved = isRoot(root) ? rootSnapshots.get(root) : undefined;
      pairs.clear();
      for (const [id, set] of saved ?? []) pairs.set(id, new Set(set));
      cachedSnapshot = saved;
      liftedInDrag = [];
      dragEpoch = undefined;
    },
    remember(epoch: Epoch, detachedPairs: readonly { readonly from: VertexId; readonly detached: VertexId }[]): void {
      alignEpoch(epoch);
      for (const pair of detachedPairs) {
        const from = originOf(pair.from);
        const detached = originOf(pair.detached);
        // 元の相手ともう組になっている頂点は同じ位置にあるので、新しく解除した頂点とも組にする。
        for (const other of [...(pairs.get(from) ?? [])]) link(detached, other);
        link(detached, from);
      }
    },
    /**
     * 頂点の番号が替わったとき、新しい番号を元と同じ頂点として記録する。しないと、
     * 次に動かすときに抑えが効かない。
     */
    rename(epoch: Epoch, renames: ReadonlyMap<VertexId, VertexId>): void {
      alignEpoch(epoch);
      for (const [id, to] of renames) {
        const origin = originOf(id);
        if (!pairs.has(origin) || originOf(to) === origin) continue;
        namesByOrigin.get(originOf(to))?.delete(to);
        origins.set(to, origin);
        const names = namesByOrigin.get(origin);
        if (names === undefined) namesByOrigin.set(origin, new Set([to]));
        else names.add(to);
      }
    },
    /** 頂点を引く操作の始まり。最中に解けた組を覚えて、確定しなかったら戻せるようにする。 */
    beginDrag(epoch: Epoch): void {
      alignEpoch(epoch);
      const { projectLoadNonce, undoRedoNonce } = epoch;
      dragEpoch = { projectLoadNonce, undoRedoNonce };
      liftedInDrag = [];
    },
    /**
     * ドラッグの終わりの処理。確定したなら、解けた組はそのままにする。確定しなければ
     * （取り消し・クリック・拒否・解決のパネルでの中止）元に戻す。文書が変わっていたら戻さない。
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
     * 組の相手を吸着の候補から外す。動かしているのが解除した側でも、元の相手の側でも外す。
     * 1 つの頂点が複数の組に入ることがあるので、関わる組を全部見る。動かした位置が、相手の吸着の
     * 半径を超えた組は、その組だけ解く（解除が確定するかは、ドラッグの終わりで決まる）。
     */
    targets(
      epoch: Epoch, dragged: VertexId, position: WorldCoordinate, radius: number,
      toScreen: WorldToScreen, positionOf: (id: VertexId) => WorldCoordinate | undefined,
    ): readonly VertexId[] {
      if (previous === undefined) return [];
      alignEpoch(epoch);
      const suppressed: VertexId[] = [];
      const origin = originOf(dragged);
      const a = toScreen(position);
      for (const counterpart of [...(pairs.get(origin) ?? [])]) {
        const names = namesOf(counterpart);
        // いまの年に存在する番号の位置で測る。どれも無ければ、離れたとは言えないので、
        // 抑えたままにする。
        const bodies = names.map(positionOf).filter((body) => body !== undefined);
        const left = bodies.length > 0 && bodies.every((body) => {
          const b = toScreen({ ...body, lon: anchorLonToRef(body.lon, position.lon) });
          return shouldLiftSuppression(Math.hypot(a.x - b.x, a.y - b.y), radius);
        });
        if (left) {
          unlink(origin, counterpart);
          if (dragEpoch !== undefined) liftedInDrag.push([origin, counterpart]);
        } else {
          suppressed.push(...names);
        }
      }
      return suppressed;
    },
  };
}
