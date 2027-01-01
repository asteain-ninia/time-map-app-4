// 基本情報の表示と入力欄（名前・種別・参照名・見た目と、面積・存続期間などの表示）。編集できるかは
// `editable` 1 つで決め、欄ごとには判定しない。
//
// 下書きと保存ボタンは持たない。値を受け取って表示し、変更を親へ返す。保存の列は右サイドバーの
// 下端に固定し、作業メモなどほかの節の入力と一緒に確定するので、下書きは
// {@link PropertyEditValues} としてパネルが持つ。

import { useId } from 'react';

import { DECORATIVE_OPEN_END_YEAR } from '../../domain/attributes';
import { FEATURE_KIND, type Feature } from '../../domain/feature';
import { OUTLINE_KIND, type OutlineState } from '../../domain/world-ring/circling-shape';

import { usesAreaStyle } from '../../domain/coloring';

import { useImeComposition } from '../ime-composition';
import type { PropertyEditValues } from './contracts';
import { PROPERTY_STRINGS, formatAreaKm2, formatLengthKm } from './messages';
import { OUTLINE_STRINGS } from './outline-strings';
import { OUTLINE_BUTTON, OUTLINE_EDIT, outlineText, type OutlineEdit } from './outline-text';
import { OriginRow } from './OriginRow';
import { StyleSection } from './StyleSection';
import { styleOnAutoColorToggle } from './auto-color-off';
import { type StyleValues } from './style-section';

export interface BasicInfoFormProps {
  readonly feature: Feature;
  readonly editable: boolean;
  /** 表示・編集する下書きの値（親が持つ。単一真実源）。 */
  readonly values: PropertyEditValues;
  /** 下書きの一部を書き換える（親へ返す）。 */
  readonly onChange: (next: Partial<PropertyEditValues>) => void;
  /** 面積（km²）。親が計算して渡す。点情報と線情報では `undefined` で、行を出さない。 */
  readonly areaKm2?: number;
  /**
   * 輪郭の種類。世界を一周する輪郭か、地図の端まで下ろした形のときだけ渡す。ほかの面では行を
   * 出さない。
   */
  readonly outline?: OutlineState | undefined;
  /** 「輪郭」の行のボタンの処理。渡さなければボタンを出さない。 */
  readonly onEditOutline?: ((edit: OutlineEdit) => void) | undefined;
  /**
   * 存続期間の 1 行（「0年 → 継続中」）。歴史の錨から求める。途中に存在しない期間があれば「0年
   * → 2000年、3000年 → 継続中」のように出す。求められなければ渡さない。
   */
  readonly existenceLabel?: string;
  /** 分割・穴あけ・合体（結合）のつながりの文（古い順）。空なら行を出さない。 */
  readonly originLines?: readonly string[];
  /**
   * 上位領域の名前。無ければ `null`。取得できないときと、点情報・線情報では `undefined` で、行を
   * 表示しない。変更は下の 3 つのボタンで行い、［保存］では変わらない。
   */
  readonly parentName?: string | null;
  /** 線情報の長さ（km）。線でなければ `undefined` で、行を出さない。 */
  readonly lengthKm?: number;
  /** 名前欄・種別欄で Enter を押したとき。保存する。 */
  readonly onSubmit?: () => void;
  /**
   * 未確定の変更が無いか。真なら名前と種別の欄に `data-pristine="true"` を付け、`focus-guard` が
   * Ctrl+Z と Ctrl+Y だけを通す。Enter で保存した後もフォーカスは欄に残るので、付けないと、
   * 保存した直後に取り消せない。
   */
  readonly pristine?: boolean;
  /** 値を変えると、名前・種別・参照名に打った文字の Ctrl+Z の履歴を捨てる。 */
  readonly textHistoryKey?: number;
  /** 名前・種別の欄で Escape を押したとき。フォーカスを一覧へ戻す。 */
  readonly onEscape?: () => void;
  /**
   * 上位領域の行の 3 つのボタン。押すとすぐに所属変更へ進む。渡さなければボタンを無効にし、理由を
   * 表示する。
   */
  readonly onParentPick?: () => void;
  readonly onParentCreate?: () => void;
  readonly onParentClear?: () => void;
  /** ［この年で終了する］。渡さなければボタンを出さない。 */
  readonly onEndHere?: () => void;
  readonly endHereDisabledReason?: string | undefined;
  /** 入口 A のボタンの文言（「1500年に終わったことにする」）。 */
  readonly endHereLabel?: string;
  /** 入口 A のボタンの説明（押すといつから存在しなくなるか）。 */
  readonly endHereHint?: string;
  /**
   * いまの期間に終わりの年があるときの文（「この地物は○○年で終わります」）。無ければ渡さない。
   * 終わりの年を過ぎたときの表示は `existence-status.ts`。
   */
  readonly endStateText?: string;
  /** 文の横の［存続期間を編集］。終了年の欄を開く。終わりの年を持つ歴史の錨が無ければ渡さない。 */
  readonly onEditEndYear?: () => void;
  /** 編集できない間（閲覧のみなど）は true。 */
  readonly editEndYearDisabled?: boolean;
  /**
   * この下書きで、自動配色を 1 度オフにしたか。下書きと一緒に破棄するため、パネル側で保持する。この
   * フォームは選択を外すと消えるため、ここでは保持できない。省略すると false。
   */
  readonly autoColorWentManual?: boolean;
  /** 下書きの自動配色が切れたことを知らせる。 */
  readonly onAutoColorWentManual?: () => void;
}

/** 下書きから、見た目の欄の値を取り出す。色も透明度も同じ下書きに入れ、［保存］1 回で確定する。 */
function styleValuesFromDraft(draft: PropertyEditValues): StyleValues {
  return {
    ...(draft.autoColorEnabled === undefined ? {} : { autoColorEnabled: draft.autoColorEnabled }),
    fillColor: draft.fillColor,
    fillOpacity: draft.fillOpacity,
    selectedColor: draft.selectedColor,
    selectedOpacity: draft.selectedOpacity,
    ...(draft.pointIcon === undefined ? {} : { pointIcon: draft.pointIcon }),
    ...(draft.pointSize === undefined ? {} : { pointSize: draft.pointSize }),
  };
}

/** 「輪郭」の行と、いまの輪郭で押せるボタン 1 つ。 */
function OutlineRow(props: {
  readonly outline: OutlineState;
  readonly editable: boolean;
  readonly onEdit: ((edit: OutlineEdit) => void) | undefined;
}): JSX.Element {
  const { outline, onEdit } = props;
  const edit = outline.kind === OUTLINE_KIND.MapFrame
    ? OUTLINE_EDIT.Convert
    : outline.kind === OUTLINE_KIND.PoleSpan || (outline.kind === OUTLINE_KIND.Circling && outline.canFlip)
      ? OUTLINE_EDIT.Flip : null;
  return (
    <div data-testid="outline-row">
      <div className="basic-info__field basic-info__field--readonly">
        <span>{OUTLINE_STRINGS.label}</span>
        <output data-testid="outline-value">{outlineText(outline)}</output>
      </div>
      {edit !== null && onEdit !== undefined && (
        <div className="basic-info__parent-buttons">
          <button
            type="button"
            data-testid={`outline-${edit}`}
            disabled={!props.editable}
            title={props.editable ? undefined : PROPERTY_STRINGS.viewOnlyNotice}
            onClick={() => onEdit(edit)}
          >
            {OUTLINE_BUTTON[edit]}
          </button>
        </div>
      )}
    </div>
  );
}

export function BasicInfoForm(props: BasicInfoFormProps): JSX.Element {
  const {
    feature,
    editable,
    values: draft,
    onChange,
    areaKm2,
    existenceLabel,
    parentName,
    lengthKm,
    onSubmit,
    onEscape,
  } = props;

  /** IME の変換中の印。同時に変換できる欄は 1 つなので、3 つの欄で共有する。 */
  const ime = useImeComposition();
  const endHereReasonId = useId();
  const imeHandlers = ime.handlers;
  /** 名前・種別・参照名の欄の Enter は保存。`onSubmit` が無ければ何もしない。 */
  const onFieldKeyDown = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    // IME の変換中の Enter と Escape は、変換の確定と取り消し。保存にもフォーカスの移動にも
    // 使わない。
    if (ime.isComposing(e)) return;
    if (e.key === 'Escape') {
      // フォーカスを一覧へ戻す。未確定の変更は捨てない。
      if (onEscape === undefined) return;
      e.preventDefault();
      onEscape();
      return;
    }
    if (e.key !== 'Enter' || onSubmit === undefined) return;
    e.preventDefault();
    onSubmit();
  };
  /** 3 つとも渡されているときだけ押せる。1 つでも欠けると、押せるのに動かないボタンができる。 */
  const parentActionsReady =
    editable &&
    props.onParentPick !== undefined &&
    props.onParentCreate !== undefined &&
    props.onParentClear !== undefined;
  const parentDisabledReason = editable
    ? PROPERTY_STRINGS.parentDisabledReason
    : PROPERTY_STRINGS.viewOnlyNotice;

  // 点情報・線情報では、変えても地図に反映されない欄（境界色・自動配色）を出さない。
  const areaStyle = usesAreaStyle(feature.kind);
  return (
    <section className="basic-info" data-testid="basic-info" data-text-history-key={props.textHistoryKey}>
      <h3>{PROPERTY_STRINGS.basicInfoTitle}</h3>

      {!editable && (
        <p className="basic-info__notice" data-testid="view-only-notice">
          {PROPERTY_STRINGS.viewOnlyNotice}
        </p>
      )}

      <label className="basic-info__field">
        <span>{PROPERTY_STRINGS.nameLabel}</span>
        <input
          type="text"
          aria-label={PROPERTY_STRINGS.nameLabel}
          value={draft.name}
          disabled={!editable}
          data-pristine={props.pristine === true ? 'true' : 'false'}
          onChange={(e) => onChange({ name: e.target.value })}
          {...imeHandlers}
          onKeyDown={onFieldKeyDown}
        />
      </label>

      <label className="basic-info__field">
        <span>{PROPERTY_STRINGS.kindLabelLabel}</span>
        <input
          type="text"
          aria-label={PROPERTY_STRINGS.kindLabelLabel}
          placeholder={PROPERTY_STRINGS.kindLabelPlaceholder}
          value={draft.kindLabel}
          disabled={!editable}
          data-pristine={props.pristine === true ? 'true' : 'false'}
          onChange={(e) => onChange({ kindLabel: e.target.value })}
          {...imeHandlers}
          onKeyDown={onFieldKeyDown}
        />
      </label>

      {/* 低いウィンドウでも見えるように、種別のすぐ下に置く。 */}
      {existenceLabel !== undefined && (
        <div
          className="basic-info__field basic-info__field--readonly"
          data-testid="existence-row"
        >
          <span>{PROPERTY_STRINGS.existenceLabel}</span>
          <output data-testid="existence-value">{existenceLabel}</output>
        </div>
      )}

      {/* 「消す」と言われる操作の多くは、消滅でなく終了なので、目立つ所にはこちらを置く。
         全部の年から消すほうは、畳んだ「取り返しのつかないこと」の中にある。 */}
      {props.onEndHere !== undefined && props.endHereLabel !== undefined && (
        <div className="basic-info__end-here" data-testid="end-here-row">
          <button
            type="button"
            data-testid="end-here"
            disabled={!editable || props.endHereDisabledReason !== undefined}
            aria-describedby={props.endHereDisabledReason !== undefined ? endHereReasonId : undefined}
            title={props.endHereHint}
            onClick={props.onEndHere}
          >
            {props.endHereLabel}
          </button>
          {/* 無効なボタンにフォーカスしなくても、押せない理由を読める。 */}
          {props.endHereDisabledReason !== undefined && (
            <p id={endHereReasonId} className="basic-info__end-here-state">
              {props.endHereDisabledReason}
            </p>
          )}
          {props.endStateText !== undefined && (
            <div className="basic-info__end-state-row">
              <p className="basic-info__end-here-state" data-testid="end-here-state">
                {props.endStateText}
              </p>
              {props.onEditEndYear !== undefined && (
                <button
                  type="button"
                  data-testid="edit-end-year"
                  disabled={props.editEndYearDisabled === true}
                  onClick={props.onEditEndYear}
                >
                  {PROPERTY_STRINGS.intervalEditTitle}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* 参照名（アプリの外の資料を指す名前）。名前を持つだけで、資料は開かない。 */}
      <label className="basic-info__field">
        <span>{PROPERTY_STRINGS.referenceNameLabel}</span>
        <input
          type="text"
          aria-label={PROPERTY_STRINGS.referenceNameLabel}
          placeholder={PROPERTY_STRINGS.referenceNamePlaceholder}
          value={draft.referenceName}
          disabled={!editable}
          data-pristine={props.pristine === true ? 'true' : 'false'}
          onChange={(e) => onChange({ referenceName: e.target.value })}
          {...imeHandlers}
          onKeyDown={onFieldKeyDown}
        />
      </label>

      {/* 上位領域の行。幅 264px に入力欄と 3 つのボタンは並ばないので、値とボタンを
         2 行に分ける。 */}
      {parentName !== undefined && (
        <div className="basic-info__parent" data-testid="parent-row">
          <div className="basic-info__field basic-info__field--readonly">
            <span>{PROPERTY_STRINGS.parentLabel}</span>
            <output data-testid="parent-value">
              {parentName ?? PROPERTY_STRINGS.parentNone}
            </output>
          </div>
          <div className="basic-info__parent-buttons" data-testid="parent-buttons">
            <button
              type="button"
              data-testid="parent-pick"
              disabled={!parentActionsReady}
              title={parentActionsReady ? undefined : parentDisabledReason}
              onClick={props.onParentPick}
            >
              {PROPERTY_STRINGS.parentPickLabel}
            </button>
            <button
              type="button"
              data-testid="parent-create"
              disabled={!parentActionsReady}
              title={parentActionsReady ? undefined : parentDisabledReason}
              onClick={props.onParentCreate}
            >
              {PROPERTY_STRINGS.parentCreateLabel}
            </button>
            <button
              type="button"
              data-testid="parent-clear"
              disabled={!parentActionsReady}
              title={parentActionsReady ? undefined : parentDisabledReason}
              onClick={props.onParentClear}
            >
              {PROPERTY_STRINGS.parentClearLabel}
            </button>
          </div>
          {!parentActionsReady && (
            <p className="basic-info__parent-reason" data-testid="parent-disabled-reason">
              {parentDisabledReason}
            </p>
          )}
        </div>
      )}

      {lengthKm !== undefined && (
        <div className="basic-info__field basic-info__field--readonly" data-testid="length-row">
          <span>{PROPERTY_STRINGS.lengthLabel}</span>
          <output data-testid="length-value">{formatLengthKm(lengthKm)}</output>
        </div>
      )}

      {areaKm2 !== undefined && (
        <div className="basic-info__field basic-info__field--readonly" data-testid="area-row">
          <span>{PROPERTY_STRINGS.areaLabel}</span>
          <output data-testid="area-value">{formatAreaKm2(areaKm2)}</output>
        </div>
      )}
      {props.outline !== undefined && (
        <OutlineRow outline={props.outline} editable={editable} onEdit={props.onEditOutline} />
      )}

      <OriginRow lines={props.originLines ?? []} />

      {/* 境界色だけは、この節でなく下の色の欄にある。 */}
      <StyleSection
        values={styleValuesFromDraft(draft)}
        areaStyle={areaStyle}
        pointStyle={feature.kind === FEATURE_KIND.Point}
        sectionEnabled={editable}
        onChange={(raw) => {
          // 自動配色を切ったときは、いま塗られている色を手動の色として残す
          // （{@link styleOnAutoColorToggle}）。
          const next = styleOnAutoColorToggle(
            feature,
            styleValuesFromDraft(draft),
            raw,
            props.autoColorWentManual ?? false,
          );
          if (areaStyle && next.autoColorEnabled === false) props.onAutoColorWentManual?.();
          onChange({
            ...(areaStyle && next.autoColorEnabled !== undefined ? { autoColorEnabled: next.autoColorEnabled } : {}),
            fillColor: next.fillColor,
            fillOpacity: next.fillOpacity,
            selectedColor: next.selectedColor,
            selectedOpacity: next.selectedOpacity,
            ...(feature.kind !== FEATURE_KIND.Point || next.pointIcon === undefined ? {} : { pointIcon: next.pointIcon }),
            ...(feature.kind !== FEATURE_KIND.Point || next.pointSize === undefined ? {} : { pointSize: next.pointSize }),
          });
        }}
      />

      {areaStyle && (
        <fieldset className="basic-info__colors" disabled={!editable}>
          <legend>{PROPERTY_STRINGS.colorSectionTitle}</legend>

          <label className="basic-info__field">
            <span>{PROPERTY_STRINGS.borderColorLabel}</span>
            <input
              type="color"
              aria-label={PROPERTY_STRINGS.borderColorLabel}
              value={draft.borderColor ?? ''}
              disabled={!editable}
              onChange={(e) => onChange({ borderColor: e.target.value })}
            />
          </label>
        </fieldset>
      )}

      {/* 記録に付いている表示専用の開始年と終了年。地物がいつ存在するかは変えないので、
         畳んだ中に、読み取り専用で出す。 */}
      <details className="basic-info__advanced" data-testid="basic-info-advanced">
        <summary data-testid="basic-info-advanced-summary">
          {PROPERTY_STRINGS.advancedAttributesTitle}
        </summary>
        <p className="basic-info__advanced-hint">{PROPERTY_STRINGS.advancedAttributesHint}</p>

        <div className="basic-info__field basic-info__field--readonly">
          <span>{PROPERTY_STRINGS.startYearLabel}</span>
          <output data-testid="decorative-start-year">{feature.attributes.startYear}</output>
        </div>

        <div className="basic-info__field basic-info__field--readonly">
          <span>{PROPERTY_STRINGS.endYearLabel}</span>
          {/* 「継続中」の番兵は年の数字として見せない（1-3。「続く」の文と同じ言葉で読める）。 */}
          <output data-testid="decorative-end-year">
            {feature.attributes.endYear === DECORATIVE_OPEN_END_YEAR
              ? PROPERTY_STRINGS.existenceOpenEnd
              : feature.attributes.endYear}
          </output>
        </div>
      </details>
    </section>
  );
}
