// 地図の上のドラッグ・クリックと頂点の削除を、画面と同じ合成（`createMountHitTest`・`PointerDispatcher`・
// `createVertexDeleteBinding`）で当てる試験の部品。当たり判定・吸着・確定の関門・確定の手続きを、画面を
// 描かずに通す。押す場所と離す場所は世界の座標で渡す。単体だけが使う。

import type { AddHostPorts } from './add/host-ports';
import { createVertexDeleteBinding, type LiveConsistencyBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { F, project } from './fixtures-vanish-shape';
import { createLiveExistenceResolver } from './live-existence';
import { featuresAt, verticesAt } from './live-lookup';
import { POINTER_BUTTON } from './map/dispatch';
import { PointerDispatcher, type NormalizedPointer } from './map/PointerDispatcher';
import { createMountHitTest } from './map/mount/hit-test';
import type { MountTransients } from './map/mount/shared';
import { editRejectionMessage } from './ring-hierarchy-gate';
import { createSessionStore } from './state/store';
import { EDIT_MODE, type ToolId } from './state/session';
import { createSharedIdMint } from './tool-bootstraps';
import { runEditDelete } from './vertex-delete';
import { PROCESS_STATUS } from '../domain/consistency/index';
import type { Command } from '../domain/command/command';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { FEATURE_KIND, createLineFeature, type Feature } from '../domain/feature';
import { asRingId, asVertexId, type VertexId } from '../domain/ids';
import type { DragSession } from '../domain/editing/drag-session';
import type { FeatureHistory } from '../domain/persistence/serialize';
import type { TimePoint } from '../domain/time/time-point';
import { worldToScreen, type Camera, type Viewport } from '../render';

/** 世界の座標（経度・緯度）。経度は見えている周の値で渡す（継ぎ目の向こうは 181 など）。 */
export type At = readonly [lon: number, lat: number];

/** 1 回の操作の結末。`committed`・`none`（何も起きない）・`refused:理由`・`rejected:文`・`conflict`・`blocked`・`unmoved`。 */
export type RigOutcome = string;

export interface EditRigOptions {
  readonly zoom?: number;
  readonly centerLon?: number;
  readonly centerLat?: number;
  /** 設定の吸着の距離（CSS px）。0 なら吸着しない。 */
  readonly snapDistancePx?: number;
}

const ref = <T>(current: T): { current: T } => ({ current });

/** その年の地物ごとの形。輪（線は 1 本の列、点は 1 点）ごとに、頂点の番号と保存されている座標。 */
export type ShapesAt = Map<string, { readonly id: string; readonly lon: number; readonly lat: number }[][]>;

export function shapesAt(root: DomainRoot, at: TimePoint): ShapesAt {
  const store = verticesAt(root, at);
  const idsOf = (f: Feature): readonly (readonly VertexId[])[] => {
    if (f.kind === FEATURE_KIND.Leaf) return f.shape.rings.map((r) => r.vertexIds);
    if (f.kind === FEATURE_KIND.Line) return [f.vertexIds];
    if (f.kind === FEATURE_KIND.Point) return [[f.vertexId]];
    return [];
  };
  const out: ShapesAt = new Map();
  for (const f of featuresAt(root, at)) {
    out.set(
      String(f.id),
      idsOf(f).map((ids) =>
        ids.map((id) => {
          const c = store.byId.get(id)!.coordinate;
          return { id: String(id), lon: c.lon, lat: c.lat };
        }),
      ),
    );
  }
  return out;
}

/** 形を「地物: 番号(経度,緯度) …」の文字列で（落ちた試験の出力用）。 */
export function describeShapes(root: DomainRoot, at: TimePoint): string {
  return [...shapesAt(root, at)]
    .map(([id, rings]) => `${id}: ${rings.map((r) => r.map((v) => `${v.id}(${String(v.lon)},${String(v.lat)})`).join(' ')).join(' | ')}`)
    .join('\n');
}

/** 画面の真似。根を 1 つ持ち、確定した命令を積む。 */
export interface EditRig {
  readonly root: DomainRoot;
  readonly commands: readonly Command<DomainRoot>[];
  /** 編集ロックを解除し、ツールと表示中の年と選ぶ地物を決める。 */
  readonly use: (at: TimePoint, tool: ToolId, selected?: string | null) => void;
  /** 選んでいる頂点を決める（複数の頂点を一緒に動かすとき）。 */
  readonly selectVertices: (owner: string, ids: readonly string[]) => void;
  /** `from` を押して `to` で離す。途中に `steps` 回の移動を挟む。 */
  readonly drag: (from: At, to: At, steps?: number) => RigOutcome;
  /** 最後の {@link drag} の、離す直前の状態。頂点も地物もつかんでいなければ null。 */
  readonly dragged: DragSession | null;
  /** 選んでいる頂点。 */
  readonly selected: ReadonlySet<VertexId>;
  readonly click: (at: At) => RigOutcome;
  /** 記録を入れ替える（取り消し・やり直し・開き直し）。 */
  readonly replaceRoot: (root: DomainRoot) => void;
  /** 頂点の削除（画面の［削除］と同じ `runEditDelete` と束ね）。 */
  readonly deleteVertices: (owner: string, at: TimePoint, ids: readonly string[]) => RigOutcome;
}

export function createEditRig(histories: readonly FeatureHistory[], options: EditRigOptions = {}): EditRig {
  // eslint-disable-next-line prefer-const -- 存在の読み口が、作っている途中の store を読む。
  let store: ReturnType<typeof createSessionStore<DomainRoot>>;
  const rootOf = (): DomainRoot => store.getState().domain;
  store = createSessionStore<DomainRoot>({
    initialDomain: project(histories),
    existence: createLiveExistenceResolver(() => (store === undefined ? project([]) : rootOf())),
    existenceForDomain: (domain: DomainRoot) => createLiveExistenceResolver(() => domain),
  });
  if (options.snapDistancePx !== undefined) {
    store.setState({ appSettings: { ...store.getState().appSettings, snapDistancePx: options.snapDistancePx } });
  }
  const camera: Camera = {
    centerLon: options.centerLon ?? 0,
    centerLat: options.centerLat ?? 0,
    zoom: options.zoom ?? 3,
  };
  const viewport: Viewport = { widthCss: 1200, heightCss: 800, devicePixelRatio: 1 };
  const mint = createSharedIdMint(rootOf);
  const commands: Command<DomainRoot>[] = [];
  let outcome: RigOutcome = 'none';
  let dragged: DragSession | null = null;
  const transients: MountTransients = {
    liveEditSession: null,
    scheduleEditPreviewRedraw: () => {},
    flushRedraw: () => {},
  };
  const mount = createMountHitTest({
    store,
    ports: { readCamera: () => ({ camera, viewport }) } as unknown as AddHostPorts,
    hookTarget: { getBoundingClientRect: () => ({ left: 0, top: 0 }) } as unknown as HTMLElement,
    transients,
    nextVertexIdRef: ref(() => asVertexId(mint('v'))),
    nextRingIdRef: ref(() => asRingId(mint('r'))),
    recordCommitRef: ref((result, preference) => {
      if (result.status !== PROCESS_STATUS.Committed) return;
      commands.push(result.command);
      outcome = 'committed';
      store.getState().applyCommandResult(result.state, result.command.execute(rootOf()).result, preference);
    }),
    announceEditRefusalRef: ref((reason) => {
      outcome = `refused:${reason}`;
    }),
    announceEditRejectionRef: ref((rejected) => {
      outcome = `rejected:${editRejectionMessage(rejected)}`;
    }),
    openEditConflictRef: ref(() => {
      outcome = 'conflict';
    }),
    // 画面は区切りごとに譲りながら進める。試験は同じ束ねを 1 回で最後まで走らせる。
    startEditProcess: (binding, proposal, onFinished) =>
      onFinished((binding as LiveConsistencyBinding<typeof proposal.snapshot>).startProcess(proposal)),
    announceEdgeAddUnmovedRef: ref(() => {
      outcome = 'unmoved';
    }),
    announceAggregateMoveBlockedRef: ref(() => {
      outcome = 'blocked';
    }),
    contextMenuOpenerRef: ref(null),
    focusOwnerRef: ref('map' as const),
    toolDraftRef: ref(false),
  });
  const dispatcher = new PointerDispatcher({
    getMode: () => store.getState().mode,
    camera: { read: () => ({ camera, viewport }), write: () => {} },
    hitTester: mount.hitTester,
    selection: mount.selectionPort,
    editSession: mount.editSession,
    add: { press: () => {} },
    contextMenu: mount.contextMenu,
  });
  const pointer = (at: At): NormalizedPointer => ({
    pointerId: 1,
    ...worldToScreen({ lon: at[0], lat: at[1] }, camera, viewport),
    button: POINTER_BUTTON.Left,
    modifiers: { shift: false, ctrl: false, alt: false, meta: false },
  });
  const deleteBinding = createVertexDeleteBinding({
    getRoot: rootOf,
    nextVertexId: () => asVertexId(mint('v')),
    nextRingId: () => asRingId(mint('r')),
  });

  return {
    get root() {
      return rootOf();
    },
    get dragged() {
      return dragged;
    },
    get selected() {
      return store.getState().selection.vertexIds;
    },
    commands,
    use(at, tool, selected) {
      store.setState({ mode: EDIT_MODE.Edit, activeTool: tool, currentTime: at });
      if (selected === undefined) return;
      store.setState({
        selection: {
          ...store.getState().selection,
          activeFeature: selected === null ? null : F(selected),
          vertexOwner: null,
          vertexIds: new Set(),
        },
      });
    },
    selectVertices(owner, ids) {
      store.setState({
        selection: {
          ...store.getState().selection,
          activeFeature: F(owner),
          vertexOwner: F(owner),
          vertexIds: new Set(ids.map(asVertexId)),
        },
      });
    },
    drag(from, to, steps = 3) {
      outcome = 'none';
      dispatcher.pointerDown(pointer(from));
      for (let i = 1; i <= steps; i += 1) {
        const t = i / steps;
        dispatcher.pointerMove(pointer([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t]));
      }
      dragged = transients.liveEditSession;
      dispatcher.pointerUp(pointer(to));
      return outcome;
    },
    replaceRoot(root) {
      store.setState({ domain: root });
    },
    click(at) {
      outcome = 'none';
      dispatcher.pointerDown(pointer(at));
      dispatcher.pointerUp(pointer(at));
      return outcome;
    },
    deleteVertices(owner, at, ids) {
      outcome = 'none';
      runEditDelete<DomainRoot>(
        { activeFeature: F(owner), vertexOwner: F(owner), vertexIds: new Set(ids.map(asVertexId)) },
        {
          getRoot: rootOf,
          getTime: () => at,
          startProcess: (proposal, onFinished) => onFinished(deleteBinding.startProcess(proposal)),
          recordCommit: (result) => {
            if (result.status !== PROCESS_STATUS.Committed) return;
            commands.push(result.command);
            outcome = 'committed';
            store.setState({ domain: result.state });
          },
          openConflict: () => {
            outcome = 'conflict';
          },
          clearVertexSelection: () => {},
          deleteFeatureAllAnchors: () => {},
          onRejected: (rejected) => {
            outcome = `rejected:${editRejectionMessage(rejected)}`;
          },
        },
      );
      return outcome;
    },
  };
}

/** 線情報の地物。 */
export const lineOf = (id: string, vertexIds: readonly string[]): Feature =>
  createLineFeature(
    F(id),
    createBasicAttributes(`${id}の名`, 0, 9999),
    createColorInfo(true, '#111111', '#222222', '#333333'),
    vertexIds.map(asVertexId),
  );
