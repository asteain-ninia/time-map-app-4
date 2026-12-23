// 追加の道具に、いまの年に居る面から作った上位領域の候補と、吸着の口を渡す部品。
// 根と年の購読をこの部品の中に閉じ込め、App 全体を描き直さない。

import { useMemo } from 'react';
import { useStore } from 'zustand';
import type { DomainProject } from '../../domain/persistence/index';
import { AddToolController, type AddToolControllerProps } from './AddToolController';
import {
  isFaceFeature,
  parentCandidates as buildParentCandidates,
  type ParentCandidate,
} from '../../domain/add/index';
import { createAddSnapPorts } from './snap-ports';
import type { Camera as RenderCameraInput, Viewport } from '../../render';
import { absentAggregates } from '../../domain/hierarchy/existence';
import { featuresAt, recordedFeaturesAt } from '../live-lookup';
import type { DomainRoot } from '../consistency-context';

/**
 * Mount {@link AddToolController} with the live FACE parent candidates (FR-77 親面).
 * The candidate list is the FACES present at the current timeline instant — derived
 * from the SAME `featuresAt` resolution the renderer / hit-test use (単一真実源, 教訓
 * 5.3 / 5.29), so the 親選択 offers exactly the faces the user currently sees. It is
 * recomputed reactively on every domain / time change (a time change can drop a
 * covering parent — the controller's `revalidateParentSelection` then clears a stale
 * choice, 教訓 5.5). Without this wiring the 親選択 dropdown only ever showed 親なし
 * and no hierarchy (=集約表示) could ever be built through the live UI.
 */
export function AddToolControllerWithParents(
  props: Omit<
    AddToolControllerProps<DomainRoot>,
    | 'parentCandidates'
    | 'resolveProximity'
    | 'terminalAt'
    | 'vertexBodyOf'
    | 'featureNameOf'
    | 'facesContaining'
  > & {
    readonly readCamera: () => {
      readonly camera: RenderCameraInput;
      readonly viewport: Viewport;
    } | null;
  },
): JSX.Element {
  const domain = useStore(props.store, (s) => s.domain);
  const currentTime = useStore(props.store, (s) => s.currentTime);
  // The faces present at the current time, as 親候補 (FR-77). `featuresAt` is the
  // already-present-at-time set, so the existence predicate is simply membership —
  // never re-resolved here (the domain `parentCandidates` filters to face kind).
  const candidates: readonly ParentCandidate[] = useMemo(() => {
    const present = featuresAt(domain, currentTime);
    const presentIds = new Set(present.filter(isFaceFeature).map((f) => f.id));
    // 記録はあるがその年に存在しない集約地物も候補の後ろに足す（B362）。
    const absent = absentAggregates(recordedFeaturesAt(domain, currentTime));
    return buildParentCandidates(present, (id) => presentIds.has(id), absent);
  }, [domain, currentTime]);

  // C1 の配線（増分 3）: 吸着と FR-29 の関門の供給元。**ここが「実装コードに 1 つも
  // 無い」と現状分析が書いた口である。** 中身は既にある当たり判定 2 本を呼ぶだけで、
  // 新しい判定は書かない（`ui/add/snap-ports.ts`）。
  //
  // 世界はポートの中で **呼ばれるたびに読み直す**（`store.getState()`）。React の
  // 依存で作り直す形にすると、下書き中に時刻や表示条件が変わったときに古い写しへ
  // 吸着し続ける（教訓 5.3 / 5.5）。ポート自身は store 参照だけに依存するので同一性が
  // 安定し、`useAddTool` の useCallback が毎レンダー作り直されることもない。
  const { store } = props;
  const readCamera = props.readCamera;
  const snapPorts = useMemo(
    () =>
      createAddSnapPorts({
        readContext: () => {
          const s = store.getState();
          return {
            root: s.domain as DomainProject,
            time: s.currentTime,
            displayControl: s.displayControl,
            filter: s.filter,
            snap: s.snapSettings,
          };
        },
        readCamera,
      }),
    [store, readCamera],
  );

  return (
    <AddToolController<DomainRoot>
      {...props}
      parentCandidates={candidates}
      resolveProximity={snapPorts.resolveProximity}
      terminalAt={snapPorts.terminalAt}
      vertexBodyOf={snapPorts.vertexBodyOf}
      featureNameOf={snapPorts.featureNameOf}
      facesContaining={snapPorts.facesContaining}
    />
  );
}
