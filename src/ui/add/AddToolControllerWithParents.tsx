// 追加ツールに、現在の年に存在する面から作った上位領域の候補と、吸着用のコールバックを渡す
// コンポーネント。ルートと年の購読をこのコンポーネント内に閉じ込め、App 全体の再描画を防ぐ。

import { useMemo } from 'react';
import { useStore } from 'zustand';
import { AddToolController, type AddToolControllerProps } from './AddToolController';
import {
  parentCandidates as buildParentCandidates,
  type ParentCandidate,
} from '../../domain/add/index';
import { isAreaFeature } from '../../domain/feature';
import { useAddSnapPorts } from './useAddSnapPorts';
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
    | 'terminalsAt'
    | 'vertexBodyOf'
    | 'featureNameOf'
    | 'facesContaining'
    | 'parentLand'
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
    const presentIds = new Set(present.filter(isAreaFeature).map((f) => f.id));
    // 記録はあるがその年に存在しない集約地物も候補の後ろに足す（B362）。
    const absent = absentAggregates(recordedFeaturesAt(domain, currentTime));
    return buildParentCandidates(present, (id) => presentIds.has(id), absent);
  }, [domain, currentTime]);

  // C1 の接続（増分 3）: 吸着と FR-29 のチェックの供給元。**ここが「実装コードに 1 つも無い」と
  // 現状分析が指摘した箇所である。** 中身は既存の当たり判定 2 本を呼ぶだけで、新しい判定は書かない
  // （`ui/add/snap-ports.ts`。作り方は `useAddSnapPorts`）。
  const snapPorts = useAddSnapPorts(props.store, props.readCamera);

  return (
    <AddToolController<DomainRoot>
      {...props}
      parentCandidates={candidates}
      resolveProximity={snapPorts.resolveProximity}
      terminalsAt={snapPorts.terminalsAt}
      vertexBodyOf={snapPorts.vertexBodyOf}
      featureNameOf={snapPorts.featureNameOf}
      facesContaining={snapPorts.facesContaining}
      parentLand={snapPorts.parentLand}
    />
  );
}
