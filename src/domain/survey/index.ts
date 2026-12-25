// 測量モードのドメイン層をまとめる公開モジュール（U37、FR-14 / FR-15 / FR-16）。
//
// フレームワークに依存しない純粋な測量ロジックをまとめる。
// 緯度・経度の整形（度分秒と十進）、大圏最短経路の補間、2 点間距離の計測アダプター（計算は U04 に
// 委譲）、および測量モードの状態遷移を含む。すべて通常の Node 環境上の Vitest で実行できる
// （受け入れ基準 6 / 開発ガイド §2.1）。依存の向きは内側だけであり、ドメイン層は他の内部層に
// 依存しない。

export {
  type CoordinateDisplay,
  type DmsParts,
  COMPASS,
  DECIMAL_PLACES,
  DMS_SECOND_PLACES,
  INVALID_VALUE_TEXT,
  representativeLon,
  formatLatDecimal,
  formatLonDecimal,
  formatLatDms,
  formatLonDms,
  toDmsParts,
  formatCoordinate,
} from './coords-format';

export {
  MAX_PATH_SEGMENTS,
  MIN_PATH_SEGMENTS,
  DEGREES_PER_SEGMENT,
  segmentCountForAngle,
  greatCirclePath,
  equirectangularPath,
} from './great-circle-path';

export { type SurveyMeasurement, measureSurveyPair } from './measure';

export {
  type SurveyPhase,
  type SurveyLine,
  type SurveyDraft,
  type SurveyState,
  type RemovedSurveyLine,
  SURVEY_PHASE,
  initialSurveyState,
  enableSurveyMode,
  disableSurveyMode,
  clickPoint,
  updateHover,
  cancelDraft,
  discardOnToolSwitch,
  clearSurvey,
  removeSurveyLine,
  restoreRemovedSurveyLine,
  forgetRemovedSurveyLine,
} from './survey-state';

export {
  type SurveyLineHit,
  SURVEY_LINE_HIT_TOLERANCE_PX,
  surveyLinesAt,
} from './survey-hit-test';
