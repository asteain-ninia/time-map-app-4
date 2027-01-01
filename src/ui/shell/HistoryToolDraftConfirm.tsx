import { DISCARD_REASON, DraftDiscardConfirm } from './DraftDiscardConfirm';
import { useModalRegistration } from '../a11y';

export function HistoryToolDraftConfirm(props: {
  readonly pending: { readonly held: string };
  readonly onKeep: () => void;
  readonly onDiscard: () => void;
  readonly onModalChange: (open: boolean) => void;
}) {
  useModalRegistration(props.onModalChange, true);
  return <DraftDiscardConfirm idPrefix="history-tool" reason={DISCARD_REASON.Action}
    vertexCount={0} held={props.pending.held} onKeep={props.onKeep} onDiscard={props.onDiscard}
    handlesEscape />;
}
