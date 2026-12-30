// 測量モードのドメイン層をまとめる公開モジュール（U37、FR-14 / FR-15 / FR-16）。
//
// フレームワークに依存しない純粋な測量ロジックをまとめる。
// 緯度・経度の整形（度分秒と十進）、大圏最短経路の補間、2 点間距離の計測アダプター（計算は U04 に
// 委譲）、および測量モードの状態遷移を含む。すべて通常の Node 環境上の Vitest で実行できる
// （受け入れ基準 6 / 開発ガイド §2.1）。依存の向きは内側だけであり、ドメイン層は他の内部層に
// 依存しない。

export {
  type SurveyState,
  SURVEY_PHASE,
  initialSurveyState,
  enableSurveyMode,
  disableSurveyMode,
  clickPoint,
  updateHover,
  cancelDraft,
  clearSurvey,
  removeSurveyLine,
  restoreRemovedSurveyLine,
  forgetRemovedSurveyLine,
} from './survey-state';

export { surveyLinesAt } from './survey-hit-test';
