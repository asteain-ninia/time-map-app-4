// ベースマップ差し替え処理で利用者に表示する日本語の通知文（U18 / FR-04 / FR-115）。
// ドメイン層の純粋な文字列定数と変換処理であり、I/O を含まない。
// 判定結果自体は構造化された値として `format.ts` が返し、このモジュールはそれを日本語の通知文に
// 変換する。これにより、理由を戻り値と利用者向けメッセージの両方で扱えるようにする（教訓 5.26）。
//
// FR-115 により、文言は日本語のみとし、定数モジュールに集約する（技術方針 5.5 / 開発ガイド）。
// 必要に応じて末尾に「開発者へ報告してください」を添える（FR-115 方針）。

import {
  type BasemapDecision,
  type BasemapFallbackReason,
  BASEMAP_FALLBACK_REASON,
  BASEMAP_OUTCOME,
} from './format';

/** プリセット地図へ戻す各理由に対応する日本語の通知文。 */
const FALLBACK_NOTICE: Readonly<Record<BasemapFallbackReason, string>> = {
  [BASEMAP_FALLBACK_REASON.InvalidImage]:
    '指定された地図ファイルを画像として読み込めませんでした。プリセット地図に戻します。',
  [BASEMAP_FALLBACK_REASON.Uncorrectable]:
    '指定された地図は正距円筒図法（縦横比2:1）に補正できませんでした。プリセット地図に戻します。',
};

/** ベースマップの設定に成功したとき（補正して設定した場合を含む）の日本語の通知文。 */
const ADOPTED_NOTICE = '指定された地図をベースマップに設定しました。';
const CORRECTED_NOTICE =
  '指定された地図を正距円筒図法（縦横比2:1）に補正してベースマップに設定しました。';

/**
 * ベースマップ差し替えの判定結果に対応する日本語の通知文を返す。
 * 成功時は設定完了または補正して設定したことを伝え、プリセット地図に戻す場合はその理由と戻した旨を
 * 説明する。判定結果から一意に文言を決める純粋関数である（単一の真実源、教訓 5.29）。
 */
export function basemapNotice(decision: BasemapDecision): string {
  switch (decision.outcome) {
    case BASEMAP_OUTCOME.Adopted:
      return ADOPTED_NOTICE;
    case BASEMAP_OUTCOME.CorrectedAndAdopted:
      return CORRECTED_NOTICE;
    case BASEMAP_OUTCOME.FallbackToPreset:
      return FALLBACK_NOTICE[decision.reason];
  }
}
