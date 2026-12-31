// App が表示する確認ダイアログ。地物の削除・頂点の削除・歴史の錨の削除・錨編集・この年で終了する・
// 種別の一括設定・入力を捨てる前の確認。開閉の状態と確定の処理は呼び出し側が持ち、ここは
// 描画するだけ。

import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { ImpactConfirmDialog } from './ImpactConfirmDialog';
import { BulkKindLabelDialog } from '../property/BulkKindLabelDialog';
import { PropertyDraftConfirm } from '../property/PropertyDraftConfirm';
import type { PropertyDraftStatusStore } from '../property/draft-status';
import {
  PROPERTY_STRINGS,
  anchorDeleteImpactView,
  buildDeleteAnchorIntent,
  type DeleteImpactView,
} from '../property/index';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import type { EditDeleteSelection } from '../vertex-delete';
import type { StatusMessageStore } from './status-message';
import type { KeyboardHolders } from './useKeyboardOwnership';
import { AnchorEditDialog } from '../property/AnchorEditDialog';
import type { AnchorEditHost } from '../property/useAnchorEdit';
import type { EndHereHost } from '../property/useEndHere';
import type { HostAnchorIntervalDispatch } from '../property/usePropertyEditing';

/** ［削除］の確認を開いている間に App が持つもの（地物と、押した瞬間に数えた影響）。 */
export interface PendingFeatureDelete {
  readonly featureId: FeatureId;
  readonly name: string | null;
  /**
   * 押したときに 1 度だけ算出した影響。描画のたびに計算すると、ダイアログを開いている間、すべての
   * 歴史の錨を調べ続ける。
   */
  readonly view: DeleteImpactView;
  readonly approve: () => void;
}

/** 頂点を消す前の確認を開いている間に App が持つもの。 */
export interface PendingVertexDelete {
  readonly selection: EditDeleteSelection;
  /** 削除する時点（いま見ている時点）。 */
  readonly at: TimePoint;
  /**
   * この削除で、地物そのものが無くなるか。頂点が足りなくなるときだけ真。押したときに
   * `buildVertexDeletePlan` で調べる。
   */
  readonly wholeFeature: boolean;
  readonly shapeKept: boolean;
  /**
   * 地物が無くなるとき、より新しい年の記録で再び存在する年。消すのは、次の歴史の錨の
   * 手前までである。
   */
  readonly reappearsAt: TimePoint | null;
  /** 地物そのものが消えるとき、下位領域を全て失って自動で消える上位領域の予告文。無ければ空。 */
  readonly emptiedNotice: readonly string[];
}

export interface AppConfirmDialogsProps {
  readonly pendingDelete: PendingFeatureDelete | null;
  readonly setPendingDelete: Dispatch<SetStateAction<PendingFeatureDelete | null>>;
  readonly toolModalChange: KeyboardHolders['toolModalChange'];
  readonly pendingVertexDelete: PendingVertexDelete | null;
  readonly setPendingVertexDelete: Dispatch<SetStateAction<PendingVertexDelete | null>>;
  readonly runDeleteFunnel: (selection: EditDeleteSelection) => void;
  readonly pendingRailAnchorDelete: EndHereHost['pendingRailAnchorDelete'];
  readonly setPendingRailAnchorDelete: EndHereHost['setPendingRailAnchorDelete'];
  readonly anchorIntervalDispatchRef: MutableRefObject<HostAnchorIntervalDispatch | null>;
  readonly statusMessageStore: StatusMessageStore;
  readonly anchorEdit: Pick<AnchorEditHost, 'pendingAnchorEdit' | 'closeAnchorEdit'>;
  readonly pendingEndHere: EndHereHost['pendingEndHere'];
  readonly setPendingEndHere: EndHereHost['setPendingEndHere'];
  readonly bulkKindTargets: readonly FeatureId[] | null;
  readonly commitBulkKindLabel: (kindLabel: string) => void;
  readonly setBulkKindTargets: Dispatch<SetStateAction<readonly FeatureId[] | null>>;
  readonly propertyDraftStatus: PropertyDraftStatusStore;
}

export function AppConfirmDialogs({
  pendingDelete,
  setPendingDelete,
  toolModalChange,
  pendingVertexDelete,
  setPendingVertexDelete,
  runDeleteFunnel,
  pendingRailAnchorDelete,
  setPendingRailAnchorDelete,
  anchorIntervalDispatchRef,
  statusMessageStore,
  anchorEdit,
  pendingEndHere,
  setPendingEndHere,
  bulkKindTargets,
  commitBulkKindLabel,
  setBulkKindTargets,
  propertyDraftStatus,
}: AppConfirmDialogsProps): JSX.Element {
  return (
    <>
      {/* Delete キー・編集メニュー・右クリックの「削除」の確認。右サイドバーのボタンと同じ部品を
         使う。 */}
      {/* 消える歴史の錨と頂点、最上位になる下位領域、存在しなくなる集約地物を、消す前に出す。 */}
      {pendingDelete !== null &&
        (() => {
          const view = pendingDelete.view;
          return (
            <ImpactConfirmDialog
              testIdPrefix="delete-impact"
              title={view.title}
              groups={view.groups}
              blockedReason={view.blockedReason}
              confirmLabel={view.confirmLabel}
              cancelLabel={view.cancelLabel}
              note={view.note}
              onConfirm={() => {
                setPendingDelete(null);
                pendingDelete.approve();
              }}
              onCancel={() => setPendingDelete(null)}
              onModalChange={toolModalChange('delete-impact')}
            />
          );
        })()}

      {/* 頂点を消す前の確認。残る頂点が足りなくなると、地物ごと無くなることも出す。 */}
      {pendingVertexDelete !== null && (
        <ImpactConfirmDialog
          testIdPrefix="vertex-delete-impact"
          title={PROPERTY_STRINGS.vertexDeleteTitle(
            pendingVertexDelete.selection.vertexIds.size,
          )}
          groups={[
            {
              testId: 'gone',
              heading: PROPERTY_STRINGS.impactHeadingGone,
              lines: [
                PROPERTY_STRINGS.vertexDeleteLineCount(
                  pendingVertexDelete.selection.vertexIds.size,
                ),
                // 閾値を割るときだけ「地物ごと消える」と言う。
                ...(pendingVertexDelete.wholeFeature
                  ? [
                      pendingVertexDelete.reappearsAt === null
                        ? PROPERTY_STRINGS.vertexDeleteLineBelowThreshold(formatThisTime(pendingVertexDelete.at))
                        : PROPERTY_STRINGS.vertexDeleteLineBelowThresholdReappears(
                            formatThisTime(pendingVertexDelete.at),
                            formatTimePoint(pendingVertexDelete.reappearsAt),
                          ),
                    ]
                  : [
                      pendingVertexDelete.shapeKept
                        ? PROPERTY_STRINGS.vertexDeleteLineShapeKept
                        : PROPERTY_STRINGS.vertexDeleteLineSurvives,
                    ]),
              ],
            },
            // 下位領域を全て失って自動で消える上位領域（H2）。行が無ければ器は群を出さない。
            {
              testId: 'auto',
              heading: PROPERTY_STRINGS.impactHeadingAuto,
              lines: pendingVertexDelete.emptiedNotice,
            },
          ]}
          confirmLabel={PROPERTY_STRINGS.vertexDeleteConfirm}
          cancelLabel={PROPERTY_STRINGS.impactCancel}
          note={PROPERTY_STRINGS.impactUndoNote}
          onConfirm={() => {
            const target = pendingVertexDelete.selection;
            setPendingVertexDelete(null);
            runDeleteFunnel(target);
          }}
          onCancel={() => setPendingVertexDelete(null)}
          onModalChange={toolModalChange('vertex-delete-impact')}
        />
      )}

      {/* 時間軸の右クリックで、歴史の錨を消すときの確認。右サイドバーから消すときと同じ
         中身（`anchorDeleteImpactView`）を出す。 */}
      {pendingRailAnchorDelete !== null && (
        <ImpactConfirmDialog
          testIdPrefix="anchor-delete-impact"
          {...anchorDeleteImpactView(
            pendingRailAnchorDelete.entry.start,
            pendingRailAnchorDelete.description.cascaded,
            pendingRailAnchorDelete.description.outcome,
            pendingRailAnchorDelete.description.directDomainLines,
            pendingRailAnchorDelete.description.promotedLines,
            pendingRailAnchorDelete.description.removedAnchorChanges,
          )}
          onConfirm={() => {
            const target = pendingRailAnchorDelete;
            setPendingRailAnchorDelete(null);
            anchorIntervalDispatchRef.current?.dispatchAnchorInterval(
              buildDeleteAnchorIntent(target.featureId, target.entry.anchor.id),
              { onRefused: (message) => statusMessageStore.failure(message) },
            );
          }}
          onCancel={() => setPendingRailAnchorDelete(null)}
          onModalChange={toolModalChange('rail-anchor-delete-impact')}
        />
      )}

      {/* 錨編集の画面。右サイドバー・時間軸の右クリック・編集メニューのどれからも、ここへ来る。 */}
      {anchorEdit.pendingAnchorEdit !== null && (
        <AnchorEditDialog
          table={anchorEdit.pendingAnchorEdit.table}
          context={anchorEdit.pendingAnchorEdit.context}
          impactLines={anchorEdit.pendingAnchorEdit.impactLines}
          onConfirm={anchorEdit.pendingAnchorEdit.confirm}
          onCancel={anchorEdit.closeAnchorEdit}
          onModalChange={toolModalChange('anchor-edit')}
        />
      )}

      {/* 集約地物を終わらせる前の、影響の確認。右サイドバーのボタンと右クリックの、両方がここを
         通る。 */}
      {pendingEndHere !== null && (
        <ImpactConfirmDialog
          testIdPrefix="end-here-impact"
          title={pendingEndHere.view.title}
          groups={pendingEndHere.view.groups}
          {...(pendingEndHere.view.choices === undefined ? {} : { choices: pendingEndHere.view.choices })}
          confirmLabel={pendingEndHere.view.confirmLabel}
          cancelLabel={pendingEndHere.view.cancelLabel}
          note={pendingEndHere.view.note}
          onConfirm={(choice) => {
            const target = pendingEndHere;
            setPendingEndHere(null);
            // 影響を決めてから、ツールと右サイドバーの未確定の変更を捨てる確認へ進む。
            target.approve(choice);
          }}
          onCancel={() => setPendingEndHere(null)}
          onModalChange={toolModalChange('end-here-impact')}
        />
      )}

      {/* 種別の一括設定。取り消しは 1 回で済む。 */}
      {bulkKindTargets !== null && (
        <BulkKindLabelDialog
          count={bulkKindTargets.length}
          onConfirm={commitBulkKindLabel}
          onCancel={() => setBulkKindTargets(null)}
          onModalChange={toolModalChange('bulk-kind')}
        />
      )}

      {/* 右サイドバーの入力を捨てる前の確認。ほかの確認に答えた後に続けて出ることがあるので、
         最後に置いて上に重ねる。 */}
      <PropertyDraftConfirm
        draftStatus={propertyDraftStatus}
        onModalChange={toolModalChange('draft-discard-confirm')}
      />
    </>
  );
}
