// ［地物を削除］ボタンとその確認ダイアログ。確認後は `onConfirm` を呼ぶだけで、削除と取り消し履歴は
// 呼び出し元が管理する。

import { useCallback, useState } from 'react';

import { DELETE_TARGET_KIND, type DeleteTarget } from '../../domain/deletion/index';
import type { FeatureId } from '../../domain/ids';

import { ImpactConfirmDialog } from '../shell/ImpactConfirmDialog';

import { DeleteConfirmDialog } from './DeleteConfirmDialog';
import type { DeleteImpactView } from './delete-impact';
import { PROPERTY_STRINGS } from './messages';

export interface DeleteFeatureButtonProps {
  /** 消す地物。右サイドバーに出している地物があるときだけ、ボタンを押せる。 */
  readonly target: DeleteTarget;
  /** 確認が済んだときに 1 度だけ呼ぶ。 */
  readonly onConfirm: (featureId: FeatureId) => void;
  /** 編集できるか。呼び手が `canEdit(mode)` を渡す。ここではモードを判定しない。 */
  readonly editable: boolean;
  /** 消す地物の名前。確認に出す。 */
  readonly featureName?: string | null;
  /**
   * 削除の影響を求める。すべての歴史の錨を調べるため、描画のたびではなく、ボタンを押したときに 1
   * 度だけ呼ぶ。省略すると、名前だけの確認になる。
   */
  readonly resolveImpact?: (() => DeleteImpactView) | undefined;
  /** 確認が開いているかを知らせる。知らせないと、確認の間に Ctrl+Z や Delete が背後で動く。 */
  readonly onModalChange?: (open: boolean) => void;
  /**
   * 確認を開く前に断るなら true を返す。読み込み中に開くと、読み込んだ後の別の
   * プロジェクトに対して削除が動く。理由は、呼ばれた側がステータスバーに出す。
   */
  readonly refuseOpen?: () => boolean;
}

function targetFeatureId(target: DeleteTarget): FeatureId | null {
  switch (target.kind) {
    case DELETE_TARGET_KIND.ActiveFeature:
    case DELETE_TARGET_KIND.ContextFeature:
      return target.featureId;
    case DELETE_TARGET_KIND.None:
      return null;
    default: {
      const _never: never = target;
      return _never;
    }
  }
}

export function DeleteFeatureButton(props: DeleteFeatureButtonProps): JSX.Element {
  const { target, onConfirm, editable, featureName = null } = props;
  const featureId = targetFeatureId(target);
  const enabled = featureId !== null && editable;

  const [confirming, setConfirming] = useState(false);
  // 押したときに 1 度だけ求めた影響。
  const [impact, setImpact] = useState<DeleteImpactView | null>(null);

  const resolveImpact = props.resolveImpact;
  const refuseOpen = props.refuseOpen;
  const openConfirm = useCallback(() => {
    // 編集できないときは確認も開かない。ボタンの disabled だけには頼らない。
    if (featureId === null || !editable) return;
    if (refuseOpen?.() === true) return;
    setImpact(resolveImpact === undefined ? null : resolveImpact());
    setConfirming(true);
  }, [featureId, editable, resolveImpact, refuseOpen]);

  const cancel = useCallback(() => {
    setConfirming(false);
  }, []);

  const confirm = useCallback(() => {
    // 開いている間に「読むだけ」へ替わっても消さないように、確定でも調べる。
    if (featureId !== null && editable) onConfirm(featureId);
    setConfirming(false);
  }, [featureId, editable, onConfirm]);

  return (
    <div className="delete-feature" data-testid="delete-feature">
      <button
        type="button"
        aria-label={PROPERTY_STRINGS.deleteAllYearsLabel}
        disabled={!enabled}
        onClick={openConfirm}
      >
        {/* 「この年で終了する」と見分けられるよう、「地物を削除」とは書かない。 */}
        {PROPERTY_STRINGS.deleteAllYearsLabel}
      </button>

      {confirming && impact !== null ? (
        <ImpactConfirmDialog
          testIdPrefix="delete-impact"
          title={impact.title}
          groups={impact.groups}
          blockedReason={impact.blockedReason}
          confirmLabel={impact.confirmLabel}
          cancelLabel={impact.cancelLabel}
          note={impact.note}
          onConfirm={confirm}
          onCancel={cancel}
          {...(props.onModalChange ? { onModalChange: props.onModalChange } : {})}
        />
      ) : null}
      {confirming && impact === null ? (
        <DeleteConfirmDialog
          featureName={featureName}
          onConfirm={confirm}
          onCancel={cancel}
          {...(props.onModalChange ? { onModalChange: props.onModalChange } : {})}
        />
      ) : null}
    </div>
  );
}
