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
 * 1 つの編集セッションだけが保持する一時状態。文書には保存せず、変更を描画へ通知しない。抑制が
 * 解除されるのは、吸着の距離の外へ離したときだけである（FR-33）。表示年を切り替えても保持する
 * （B506）。
 */
export function createUnshareSuppression() {
  const sameSession = (a: Epoch, b: Epoch): boolean => a.projectLoadNonce === b.projectLoadNonce;
  const sameEpoch = (a: Epoch, b: Epoch): boolean =>
    sameSession(a, b) && a.undoRedoNonce === b.undoRedoNonce;
  let previous: Epoch | undefined;
  // 吸着し合わない頂点の組（向きなし）。解除した側と元の相手の組に加え、同じ相手から別々に解除した
  // 頂点どうしの組も保持する（同じ位置にあるので、そのままにすると互いにすぐ再吸着する。B421）。
  // 組は、番号が替わる前の元の番号で保持する（{@link originOf}）。
  const pairs = new Map<VertexId, Set<VertexId>>();
  // 頂点を動かすと番号が替わるが、動かした年より古い年には元の番号の頂点が残る。どの番号も
  // 同じ頂点として扱い、どの年で離しても組が 1 度に解けるようにする（B506）。番号の対応は
  // 事実の記録で、組ではないので、取り消し・やり直しでは戻さない。
  const origins = new Map<VertexId, VertexId>();
  const namesByOrigin = new Map<VertexId, Set<VertexId>>();
  const originOf = (id: VertexId): VertexId => origins.get(id) ?? id;
  const namesOf = (origin: VertexId): readonly VertexId[] => [origin, ...(namesByOrigin.get(origin) ?? [])];
  const forgetNames = (): void => {
    origins.clear();
    namesByOrigin.clear();
  };
  // 取り消しで戻るのは確定済みの不変の根（U12 の state swap）。頂点番号もその根の時点へ戻るので、
  // その根で有効だった組だけを戻す。履歴から破棄された根をこのキャッシュが保持することはない。
  let rootSnapshots = new WeakMap<object, PairSnapshot>();
  // 組に変化がない普通の命令のたびに同じ内容を複製しない。
  let cachedSnapshot: PairSnapshot | undefined;
  const snapshot = (): PairSnapshot => {
    cachedSnapshot ??= new Map([...pairs].map(([id, set]) => [id, new Set(set)]));
    return cachedSnapshot;
  };
  // ドラッグ中に吸着の距離の外へ出て解除された組。ドラッグが確定しなかったら元に戻す（Esc で
  // 中止したドラッグで解除されたままになると、次のドラッグで元の相手へすぐ再吸着してしまう）。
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
     * 確定された新しい根の組を記録する。共有解除の記録は onDetached の後にも残す。引いている間に
     * 解けた組や、確定直前の番号の付け替えを、古い根の記録には混ぜない。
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
        // 元の相手と既に組になっている頂点（同じ相手から先に解除した頂点など）は、
        // 同じ位置にあるので、新しく解除した頂点とも組にする。
        for (const other of [...(pairs.get(from) ?? [])]) link(detached, other);
        link(detached, from);
      }
    },
    /**
     * 頂点が新しい番号へ付け替わったとき（頂点の移動の確定時）、新しい番号を元の番号と同じ
     * 頂点として記録する。記録しないと、次にその頂点をドラッグするときに抑制が効かず、元の
     * 相手へすぐ再吸着してしまう。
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
     * ドラッグ操作の終了処理。確定したドラッグでは解除された組をそのままにし、確定しなかった
     * ドラッグ（取り消し・クリック・拒否・競合の板での中止など）では元に戻す。文書が
     * 変わっていたら、以前の組は復元しない。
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
     * 解除直後の組だけが対象。ドラッグしている頂点が解除した側でも元の相手側でも、組の相手を
     * 吸着候補から外す（B421。元の相手側をドラッグして解除した頂点へ戻す形も防ぐ）。同じ相手から
     * 複数回解除した組や、解除した側でありながら別の組の相手でもある頂点があるので、
     * ドラッグしている頂点が関わる組はすべて確認する。拘束後の頂点が相手の吸着半径を超えた組は、
     * その組だけ抑制を解いて通常どおり吸着する（解除が確定するかは、ドラッグの終わりで決まる。
     * settleDrag）。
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
        // いまの年に存在する番号の位置で測る。どれも存在しなければ、離れたとは言えないので
        // 抑制したままにする。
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
