// 追加ツールに、上位領域の候補と吸着用のインターフェースを渡す。記録と年の購読をここに閉じ込め、
// アプリ全体の再描画を防ぐ。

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
  // 上位領域の候補。その年に存在する面と、存在しない集約地物。
  const candidates: readonly ParentCandidate[] = useMemo(() => {
    const present = featuresAt(domain, currentTime);
    const presentIds = new Set(present.filter(isAreaFeature).map((f) => f.id));
    // 記録はあるがその年に存在しない集約地物も候補の後ろに足す。
    const absent = absentAggregates(recordedFeaturesAt(domain, currentTime));
    return buildParentCandidates(present, (id) => presentIds.has(id), absent);
  }, [domain, currentTime]);

  // 吸着と、面の内側に点を置けるかの判定。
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
