// 右サイドバーの［反対側にする］と［一周の輪郭に変換］（FR-07、技術方針 §6.27）を、確定まで結ぶ hook。
//
// 書き換えるのは、ほかの形の編集と同じく、表示している年の形だけ。より新しい年の歴史の錨は変えず、変わっていないことを
// 結果の文で言う。

import { useCallback, useMemo } from 'react';

import { createEditProposal } from '../../domain/consistency/index';
import { FEATURE_KIND, referencedVertexIds, withLeafShape, type LeafFeature } from '../../domain/feature';
import { asRingId, asVertexId, type FeatureId, type VertexId } from '../../domain/ids';
import { snapshotForLeaf } from '../../domain/ring-edit/index';
import type { PoleSide, Shape } from '../../domain/ring';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import { getVertex, type VertexStore } from '../../domain/vertex';
import { convertedToCircling, flippedCircling } from '../../domain/world-ring/circling-shape';
import { poleSideName } from '../add/strings';
import { createLiveShapeEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { formatTimePoint } from '../timeline/time-display';
import type { SharedIdMint } from '../tool-bootstraps';
import { OUTLINE_STRINGS as S } from './outline-strings';
import { OUTLINE_BUTTON, OUTLINE_EDIT, type OutlineEdit } from './outline-text';
import { confirmSidebarEdit, runAfterDrafts, type SidebarEditDeps } from './sidebar-edit';

export interface OutlineEditDeps extends SidebarEditDeps {
  readonly sharedMint: SharedIdMint;
}

const sideOf = (shape: Shape): PoleSide | undefined => shape.rings[0]?.circlingSide;

function editedShape(
  edit: OutlineEdit,
  leaf: LeafFeature,
  store: VertexStore,
  prefers?: (id: VertexId) => boolean,
): Shape | null {
  return edit === OUTLINE_EDIT.Flip
    ? flippedCircling(leaf.shape)
    : convertedToCircling(leaf.shape, (id) => getVertex(store, id)?.coordinate, prefers);
}

/** 同じ操作がまだ残っている、より新しい年の歴史の錨のこと。無ければ空文字。 */
function notInNewerText(root: DomainRoot, edit: OutlineEdit, leaf: LeafFeature, at: TimePoint, calendar: SidebarEditDeps['calendar']): string {
  const entries = root.histories.find((h) => h.featureId === leaf.id)?.series.entries ?? [];
  const without = entries.filter(({ start, anchor: { snapshot } }) => {
    if (compare(start, at, calendar) <= 0) return false;
    const then = snapshot.features.find((f) => f.id === leaf.id);
    return then?.kind === FEATURE_KIND.Leaf && sideOf(then.shape) === sideOf(leaf.shape) &&
      editedShape(edit, then, snapshot.vertices) !== null;
  });
  return without.length === 0
    ? ''
    : S.sentenceEnd + S.notInNewer(formatTimePoint(without[0]!.start), without.length, OUTLINE_BUTTON[edit]);
}

/** 地物 `featureId` の、表示している年の輪郭を変える。 */
export function useOutlineEdit(options: OutlineEditDeps): (featureId: FeatureId, edit: OutlineEdit) => void {
  const { store, calendar, sharedMint, statusMessageStore, propertyDraftStatus, recordCommit, startEditProcess, setConflictState } = options;
  const deps = useMemo<SidebarEditDeps>(
    () => ({ store, calendar, statusMessageStore, propertyDraftStatus, recordCommit, startEditProcess, setConflictState }),
    [store, calendar, statusMessageStore, propertyDraftStatus, recordCommit, startEditProcess, setConflictState],
  );
  const bindings = useMemo(() => {
    const access = {
      getRoot: () => store.getState().domain,
      nextVertexId: () => asVertexId(sharedMint('v')),
      nextRingId: () => asRingId(sharedMint('r')),
    };
    return {
      [OUTLINE_EDIT.Convert]: createLiveShapeEditBinding(access, UI_COMMAND_LABEL.OutlineConvert, true),
      [OUTLINE_EDIT.Flip]: createLiveShapeEditBinding(access, UI_COMMAND_LABEL.OutlineFlip, true),
    };
  }, [store, sharedMint]);

  return useCallback(
    (featureId, edit) => {
      const before = store.getState();
      if (before.refuseEditDuringLoad()) return;
      const { domain, currentTime: at } = before;
      const leaf = featureByIdAt(domain, at, featureId);
      if (leaf?.kind !== FEATURE_KIND.Leaf) return;
      const citedByOthers = new Set(featuresAt(domain, at).filter((f) => f.id !== featureId).flatMap(referencedVertexIds));
      const shape = editedShape(edit, leaf, verticesAt(domain, at), (id) => citedByOthers.has(id));
      if (shape === null) return;
      const year = formatTimePoint(at);
      const side = sideOf(shape);
      const done = (edit === OUTLINE_EDIT.Flip && side !== undefined ? S.flipped(year, poleSideName(side)) : S.converted(year)) +
        notInNewerText(domain, edit, leaf, at, calendar);
      runAfterDrafts(deps, before, featureId, (discard) => confirmSidebarEdit(deps, {
        binding: bindings[edit],
        proposal: createEditProposal(featureId, at, snapshotForLeaf(withLeafShape(leaf, shape), [])),
        done,
        doneSentence: done + S.sentenceEnd,
        discard,
      }));
    },
    [store, calendar, deps, bindings],
  );
}
