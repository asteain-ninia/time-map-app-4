// UI layer (U32 / property panel): one modal detail panel (FR-99後段 / FR-98).
//
// A draggable, independently-closable floating panel showing ALL of a feature's
// attributes (参照名 included) plus its 作業メモ (plain text — FR-98: no formatting, no images, no
// in-document links; shown as React text, never as HTML). It reuses the shell's
// DraggablePanel (drag handle + bring-to-front + close, 教訓 5.8 / 5.14): the
// panel is an input-capturing front layer so a transparent backdrop never steals
// the drag handle (教訓 5.14). Edit integration in detail mode is gated by the
// same `editable` judgment as the sidebar (教訓 5.13) — here, view-only renders
// the document read-only; the edit form lives in the sidebar panel.

import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { pointIconOf, pointSizeOf } from '../../domain/point-appearance';

import { DraggablePanel } from '../shell/DraggablePanel';
import type { Point } from '../shell/drag';

import { ANCHOR_EDIT_STRINGS } from './anchor-edit-strings';
import { shownFeatureName, type DetailValues } from './derived-values';
import { PROPERTY_STRINGS, PROPERTY_TEXT, featureKindJaLabel, formatAreaKm2, formatLengthKm } from './messages';
import { OUTLINE_STRINGS } from './outline-strings';
import { outlineText } from './outline-text';
import { POINT_APPEARANCE_STRINGS } from './point-appearance-strings';

export interface DetailPanelProps {
  readonly id: string;
  readonly feature: Feature;
  /** The作業メモ (plain text) for the feature ('' when none). */
  readonly detailDocument: string;
  /** 記録から計算した値（存続期間・上位領域・面積など。右サイドバーと同じ計算）。値の無い項目は行ごと出さない。 */
  readonly values?: DetailValues | undefined;
  readonly initialPosition: Point;
  readonly zIndex: number;
  readonly onFocusPanel?: (id: string) => void;
  readonly onClose?: (id: string) => void;
}

/** 塗り色・選択時色の値。 */
const colorText = (color: string, opacity: number): string =>
  PROPERTY_TEXT.detailColor(color, ANCHOR_EDIT_STRINGS.opacity(opacity.toLocaleString('ja-JP')));

export function DetailPanel(props: DetailPanelProps): JSX.Element {
  const {
    id,
    feature,
    detailDocument,
    values,
    initialPosition,
    zIndex,
    onFocusPanel,
    onClose,
  } = props;
  const shownName = shownFeatureName(feature);

  return (
    <DraggablePanel
      id={id}
      title={`${PROPERTY_STRINGS.detailPanelTitlePrefix}${shownName}`}
      initialPosition={initialPosition}
      zIndex={zIndex}
      {...(onFocusPanel ? { onFocusPanel } : {})}
      {...(onClose ? { onClose } : {})}
    >
      <div className="detail-panel" data-testid={`detail-panel-${feature.id}`}>
        <section className="detail-panel__attributes">
          <h4>{PROPERTY_STRINGS.detailAttributesTitle}</h4>
          <dl>
            <dt>{PROPERTY_STRINGS.nameLabel}</dt>
            <dd>
              {shownName}{' '}
              {/* 地物の形（点・線・末端地物・集約地物）。「種別」は利用者が付けた種別ラベルなので別に出す。 */}
              <span className="detail-panel__structure" data-testid="detail-panel-structure">
                {featureKindJaLabel(feature.kind)}
              </span>
            </dd>
            <dt>{PROPERTY_TEXT.detailKindLabel}</dt>
            <dd data-testid="detail-panel-kind-label">
              {feature.kindLabel !== undefined && feature.kindLabel !== ''
                ? feature.kindLabel
                : PROPERTY_TEXT.detailKindNone}
            </dd>
            {/* FR-98 / FR-99: 参照名（外の資料を指す名前 1 件）。名前を出すだけで、開かない。 */}
            <dt>{PROPERTY_STRINGS.referenceNameLabel}</dt>
            <dd data-testid="detail-panel-reference-name">
              {feature.referenceName ?? PROPERTY_STRINGS.referenceNameNone}
            </dd>
            {/* 存続期間は錨の並びが決める（右の欄の「続く」と同じ文）。飾りの開始年・終了年は出さない。 */}
            {values?.lifetimeLabel !== undefined && (
              <>
                <dt>{PROPERTY_STRINGS.existenceLabel}</dt>
                <dd data-testid="detail-panel-existence">{values.lifetimeLabel}</dd>
              </>
            )}
            {values?.parentName !== undefined && (
              <>
                <dt>{PROPERTY_STRINGS.parentLabel}</dt>
                <dd data-testid="detail-panel-parent">{values.parentName ?? PROPERTY_STRINGS.parentNone}</dd>
              </>
            )}
            {values?.lengthKm !== undefined && (
              <>
                <dt>{PROPERTY_STRINGS.lengthLabel}</dt>
                <dd data-testid="detail-panel-length">{formatLengthKm(values.lengthKm)}</dd>
              </>
            )}
            {values?.areaKm2 !== undefined && (
              <>
                <dt>{PROPERTY_STRINGS.areaLabel}</dt>
                <dd data-testid="detail-panel-area">{formatAreaKm2(values.areaKm2)}</dd>
              </>
            )}
            {values?.outline !== undefined && (
              <>
                <dt>{OUTLINE_STRINGS.label}</dt>
                <dd data-testid="detail-panel-outline">{outlineText(values.outline)}</dd>
              </>
            )}
            {values !== undefined && values.originLines.length > 0 && (
              <>
                <dt>{PROPERTY_STRINGS.originLabel}</dt>
                {values.originLines.map((line, i) => (
                  <dd key={i} data-testid="detail-panel-origin">{line}</dd>
                ))}
              </>
            )}
            {feature.kind === FEATURE_KIND.Point && (
              <>
                <dt>{POINT_APPEARANCE_STRINGS.pointIconLabel}</dt>
                <dd data-testid="detail-panel-point-icon">{POINT_APPEARANCE_STRINGS.pointIcons[pointIconOf(feature)]}</dd>
                <dt>{POINT_APPEARANCE_STRINGS.pointSizeLabel}</dt>
                <dd data-testid="detail-panel-point-size">{POINT_APPEARANCE_STRINGS.pointSizes[pointSizeOf(feature)]}</dd>
              </>
            )}
            <dt>{PROPERTY_STRINGS.fillColorLabel}</dt>
            <dd data-testid="detail-panel-fill-color">{colorText(feature.color.fillColor, feature.color.fillOpacity)}</dd>
            <dt>{PROPERTY_STRINGS.selectedColorLabel}</dt>
            <dd data-testid="detail-panel-selected-color">
              {colorText(feature.color.selectedColor, feature.color.selectedOpacity)}
            </dd>
            <dt>{PROPERTY_STRINGS.borderColorLabel}</dt>
            <dd>{feature.color.borderColor}</dd>
            <dt>{PROPERTY_STRINGS.autoColorLabel}</dt>
            <dd>{feature.color.autoColorEnabled ? PROPERTY_TEXT.detailYes : PROPERTY_TEXT.detailNo}</dd>
          </dl>
        </section>

        <section className="detail-panel__document">
          <h4>{PROPERTY_STRINGS.detailDocumentTitle}</h4>
          {detailDocument.length > 0 ? (
            <p className="detail-panel__memo" data-testid="detail-panel-memo">
              {detailDocument}
            </p>
          ) : (
            <p className="detail-document__empty" data-testid="detail-panel-memo-empty">
              {PROPERTY_STRINGS.detailDocEmpty}
            </p>
          )}
        </section>
      </div>
    </DraggablePanel>
  );
}
