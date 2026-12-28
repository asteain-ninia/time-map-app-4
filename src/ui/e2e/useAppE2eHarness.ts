// E2E 専用の操作インターフェース（合成データの投入・規模の集計・末端地物の報告）を、App.tsx の所定の
// 位置で登録する hook。E2E ブリッジが無い本番ビルドでは、登録は何もしない。

import { useCallback, useEffect } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import type { StatusMessageStore } from '../shell/status-message';
import { registerE2eHarnessAction } from './harness';
import {
  buildSyntheticAnchorProject,
  buildSyntheticAggregateMoveProject,
  buildSyntheticNestedProject,
  buildSyntheticProject,
} from './synthetic-project';
import { leafReport } from './leaf-report';
import { projectStats } from './project-stats';

export function useAppE2eHarness(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  statusMessages?: Pick<StatusMessageStore, 'clear'>,
): void {
  // 合成データの投入は実機の読み込み・新規作成と同じく、ステータス行を消してから反映する（B223）。
  // 消さないと、反映時に破棄した未処理の通知（noticeAfter）が前のメッセージの後ろに続く。破棄の
  // 通知は反映後の effect で出るため、消去は反映の前でよい。
  const reflectSynthetic = useCallback(
    (project: DomainRoot) => {
      statusMessages?.clear();
      store.getState().reflectLoadedProject(project, {});
    },
    [store, statusMessages],
  );
  // E2E 専用の規模観測（T-2）。受け入れ条件が実データの規模で書かれている（775 地物・表示名の重複
  // 12 件・2,230 頂点の地物・錨 689 件）のに、そのどれも画面からは数えられない。一覧の行には
  // 名前しか含まれず、頂点数はどこにも表示されないためである。ドメインの値をそのまま集計する口を 1
  // つだけ設ける。E2E ブリッジが無い本番ビルドでは何も追加されない（登録が no-op になる）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'getProjectStats', () =>
        projectStats(store.getState().domain),
      ),
    [store],
  );

  // 増分 4: **5,000 行の合成データ**の入口（T-2）。受け入れ条件が「5,000 行で台帳の DOM ノードが 20
  // 個以下」なので、その規模を実アプリで作れないと測れない。読み込みと同じ処理
  // （`reflectLoadedProject`）を通すので、読み込んだあとの画面は「開いたとき」とまったく同じ
  // 状態になる（一覧の絞り込み・束・選択もリセットされる）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticProject', (count) => {
        reflectSynthetic(buildSyntheticProject(store.getState().domain, count));
      }),
    [store, reflectSynthetic],
  );

  // 増分 6: **1 地物が 5 万錨**の投入口（T-2）。設計書 §F.2 の受け入れ条件がその規模で
  // 書かれている。集約地物の下位領域の形も作れる。系列を取得する経路が違うので別に計測する。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticAnchors', (count, options) => {
        reflectSynthetic(buildSyntheticAnchorProject(store.getState().domain, count, options));
      }),
    [store, reflectSynthetic],
  );

  // 増分 8B の手直し: 末端地物の内容を表示とは独立に読み取る仕組み（T-2）。分割の E2E テストが、
  // 片の数・元の地物の id と素性・年表・片の重なり・点の持ち主をドメインの値で検証する。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'getLeafReport', (query) => {
        const s = store.getState();
        return leafReport(s.domain, s.currentTime, query);
      }),
    [store],
  );

  // 記録の置き場の検査のための入れ子（増分 7 の手直し A）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticNested', (childCount, years, options) => {
        reflectSynthetic(
          buildSyntheticNestedProject(store.getState().domain, childCount, years ?? [1000, 1200], options),
        );
      }),
    [store, reflectSynthetic],
  );

  // 集約地物を［動かす］で引く検査の合成データ（隣どうしが頂点を共有する）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticAggregateMove', () => {
        reflectSynthetic(buildSyntheticAggregateMoveProject(store.getState().domain));
      }),
    [store, reflectSynthetic],
  );
}
