// 確認ダイアログ 7 つ（地物の削除・頂点の削除・時刻レールの錨の削除・ほかの錨から項目を写す・この年で終了する・種別
// ラベルを一括設定・右サイドバーの入力を捨てる前の確認）を表示するコンポーネント。開閉状態と確定のコールバックは
// App.tsx と素性欄が持ち、このコンポーネントは描画だけを担う（hook を持たない）。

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

/** ［削除］の確認の板を開いている間に App が持つもの（地物と、押した瞬間に数えた影響）。 */
export interface PendingFeatureDelete {
  readonly featureId: FeatureId;
  readonly name: string | null;
  /**
   * **押した瞬間に 1 度だけ**数えた影響（反証 2-7）。render のたびに数え直すと、
   * 全錨の走査（実データで 400 地物 × 全錨）が板を開いている間ずっと回る。
   */
  readonly view: DeleteImpactView;
  readonly approve: () => void;
}

/** 頂点を消す前の確認の板を開いている間に App が持つもの。 */
export interface PendingVertexDelete {
  readonly selection: EditDeleteSelection;
  /** 削除する時点（いま見ている時点）。 */
  readonly at: TimePoint;
  /**
   * この削除で **地物そのものが消えるか**（Fable #3 / バグ狩り #4）。以前は条件なしに「この
   * 地物そのものが消えます」と表示していたため、3 個ある頂点のうち 1 個を消すだけでも「消えます」と
   * 警告していた。押した瞬間にドメインの計画（`buildVertexDeletePlan`）を 1 度だけ取得し、実際に
   * 閾値を下回るときだけ表示する。
   */
  readonly wholeFeature: boolean;
  readonly shapeKept: boolean;
  /**
   * 地物そのものが消えるとき、後の年の記録で再び現れる年（バグ狩り 2026-11-08 の 4 回目 1-8）。消すのは
   * その年から次の錨の前までなので、後に錨があると「消えます」だけでは嘘になる。
   */
  readonly reappearsAt: TimePoint | null;
  /**
   * 地物そのものが消えるとき、下位領域を全て失って自動で消える上位領域の予告文（バグ狩り 6 回目の H2。
   * `sliceDeleteEmptiedNotice`。確定と同じ計画から算出する）。無ければ空。
   */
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
      {/* A8: Delete キー / 編集メニュー / 右クリックの「削除」が出す確認。素性欄の
          ボタンが出すものと **同じ部品・同じ文言** である（3 経路で 1 つ）。
          「キャンセル」と Esc は何もしない（教訓 5.22 確定までドメインを壊さない）。 */}
      {/* **増分 7 でこの 3 経路も影響の一覧を通る**（設計書 §A.3 / 中身 6）。
          素性欄のボタンと同じ器（`ImpactConfirmDialog`）で、消える錨・頂点、
          最上位へ移る下位領域、自動で消える集約まで **消す前に**出す。 */}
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

      {/* **頂点を消す前の確認**（N-05 / 設計書 §A.3。増分 7 の中身 7）。地物・錨・
          輪郭の削除と同じ器で、**残る頂点が足りなくなると地物ごと消える**ことを
          事前に文で出す。 */}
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
                // 閾値を割るときだけ「地物ごと消える」と言う（Fable #3）。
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

      {/* 時刻レールの右クリック「この錨を消す」（項目 6）。素性欄の錨表と **同じ中身**
          （`anchorDeleteImpactView`）・同じ intent（`buildDeleteAnchorIntent`）。 */}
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

      {/* ほかの錨から項目を写す（錨編集）。右サイドバー・時間軸の右クリック・編集メニューのどれからも、ここへ来る。 */}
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

      {/* **集約地物を終わらせる前の影響の板**（司令塔の決定 (2)）。素性欄のボタンと
          右クリックの項目の両方がここを通る。削除と同じ器・同じ作法（鍵盤の持ち主へ
          自分で名乗る＝決定 (13)）。 */}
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
            // B385: 影響を決めてから、道具・右の欄の捨てる確認へ進む。
            target.approve(choice);
          }}
          onCancel={() => setPendingEndHere(null)}
          onModalChange={toolModalChange('end-here-impact')}
        />
      )}

      {/* 種別ラベルを一括設定板（増分 7 の中身 8）。確定は 1 つの複合コマンドに
          畳まれるので、335 件でも Ctrl+Z 1 回で戻る。 */}
      {bulkKindTargets !== null && (
        <BulkKindLabelDialog
          count={bulkKindTargets.length}
          onConfirm={commitBulkKindLabel}
          onCancel={() => setBulkKindTargets(null)}
          onModalChange={toolModalChange('bulk-kind')}
        />
      )}

      {/* 右サイドバーの入力を捨てる前の確認。ほかの確認に答えた後に続けて出ることがある
          （道具の確認・影響の確認が先）ので、最後に置いて上に重ねる。 */}
      <PropertyDraftConfirm
        draftStatus={propertyDraftStatus}
        onModalChange={toolModalChange('draft-discard-confirm')}
      />
    </>
  );
}
