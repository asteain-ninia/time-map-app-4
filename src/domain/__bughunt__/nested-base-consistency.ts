// 保存・読み込みと競合解決の探索（`save-load-roundtrip-and-conflict-resolution*.property.test.ts`）が使う、
// 置き場の検出を数えない読み込みの検査。
//
// この探索の土台（`save-load-roundtrip-and-conflict-resolution.arbitraries.ts` の生成器）は、下位領域の記録を
// 集約地物の歴史の錨の中に書いた形（B58 の前のファイルの形）で、命令（系列 1 本の開始を動かす・過去の編集を
// 差し込む など）と壊し方が「系列 1 本が上位領域と下位領域の 1 家族」を前提にしている。揃った形を土台にすると、
// 上位領域と下位領域の年がずれて階層の検査が落ちるなど、置き場とは別の所で 7 件から 16 件に赤が増えた
// （2026-12-10、B58 の段階 2 の後半）。そこで、この探索では置き場の検出（`record-outside-own-series`）を数えず、
// 修復のループもその行を見ない（見ると「下位領域ごとの歴史の錨へ移す」で途中から土台が揃う）。
//
// 置き場の検出と揃える処理の性質は `affiliation/own-series.property.test.ts` と
// `persistence/repair-own-series.test.ts` が見る。土台を揃った形へ移すのは計画の B58-5（テストの片付け）。
//
// 使い方（各テストファイルの先頭。`vi.mock` は巻き上げられるので、工場の中で読み込む）:
//   vi.mock('../persistence/consistency', async (importActual) =>
//     (await import('./nested-base-consistency')).withoutRecordPlacement(
//       await importActual<typeof import('../persistence/consistency')>(),
//     ));
// 修復の確かめ（`persistence/fixtures-repair.ts` の `repairAndRecheck`）も同じ口から `checkConsistency` を読むので、
// 「解消した・新しい食い違いを作らない」の判定も同じ数え方になる。

type ConsistencyModule = typeof import('../persistence/consistency');

/** `checkConsistency` の報告から、置き場の検出の行を除いた版を持つ同じ口を返す。 */
export function withoutRecordPlacement(actual: ConsistencyModule): ConsistencyModule {
  return {
    ...actual,
    checkConsistency: (project, calendar) => {
      const report = actual.checkConsistency(project, calendar);
      const kept = report.inconsistencies.filter((i) => i.kind !== actual.INCONSISTENCY.RecordOutsideOwnSeries);
      return kept.length === report.inconsistencies.length ? report : { ok: kept.length === 0, inconsistencies: kept };
    },
  };
}
