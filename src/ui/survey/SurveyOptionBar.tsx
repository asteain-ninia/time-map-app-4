// 測量の間の、オプションバーの中身（名前・対象・案内・［測量を終了］）。読み取りは
// `SurveyMeasurementPanel` が出す。
//
// 測量はツールの 1 つではなく `store.survey` で持つ。ツールにすると、閲覧モードで測れなくなる。
// 測量の間は `ToolOptionBar` が中身を入れないので、ぶつからない。

import { useEffect, useRef } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import type { OptionBarStore } from '../shell/option-bar';
import { useOptionBarEpoch } from '../shell/useToolBarChrome';
import type { SessionStore } from '../state/store';

import { SURVEY_STRINGS } from './strings';

export interface SurveyOptionBarProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly optionBar: OptionBarStore;
}

export function SurveyOptionBar<S>(props: SurveyOptionBarProps<S>): null {
  const { store, optionBar } = props;
  const survey = useStore(store, (s) => s.survey);

  const active = survey.active;
  const lineCount = survey.lines.length;
  const hasDraft = survey.draft !== null;

  // 帯を占有 / 解放する。占有した瞬間に中身を空へ戻す（前のツールの確定ボタンを持ち越さない）。
  useEffect(() => {
    if (!active) return;
    const owner = {};
    return optionBar.claim(owner);
  }, [optionBar, active]);

  // オプションバーが作り直されたら、入れ直す（理由は `shell/useToolBarChrome`）。
  const optionBarEpoch = useOptionBarEpoch(optionBar);
  // 書き込み識別用の印を付け、クリーンアップでは、自分が最後に書き込んだときだけ空へ戻す。印が
  // 無いと、ほかのコンポーネントのクリーンアップで測量の案内が消え、こちらのクリーンアップでほかの
  // 文が消える。
  const writerRef = useRef<object>({});
  useEffect(() => {
    if (!active) return;
    const writer = writerRef.current;
    optionBar.setToolName(SURVEY_STRINGS.toolName);
    optionBar.setTarget(
      null,
      hasDraft
        ? SURVEY_STRINGS.targetStartOnly
        : lineCount > 0
          ? SURVEY_STRINGS.targetLines(lineCount)
          : SURVEY_STRINGS.targetNone,
    );
    optionBar.setNextStep(
      hasDraft ? SURVEY_STRINGS.guideAwaitingEnd : SURVEY_STRINGS.nextStepIdle,
      [],
      writer,
    );
    optionBar.setCommit(
      [
        {
          id: 'finish',
          // 入口の `survey-toggle` とは別のボタン。
          label: SURVEY_STRINGS.finishLabel,
          onClick: () => store.getState().surveyDisable(),
        },
      ],
      writer,
    );
    return () => {
      optionBar.clearChromeIfMine(writer);
    };
  }, [optionBar, optionBarEpoch, store, active, hasDraft, lineCount]);

  return null;
}
