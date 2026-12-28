// 状態行の元に戻す枠の文言（B10）。戻す順番どおりに表示すること、次の Ctrl+Z が履歴を戻さないときは
// 履歴の名前を表示しないこと、対象が 1 つに定まらないときは名前を付けないことを固定する。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { deriveAnchorId } from '../../domain/anchor-id';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  type Command,
  createCommandResult,
  createHistory,
  defineCommandKind,
  execute as historyExecute,
  undo as historyUndo,
} from '../../domain/command/index';
import { createLeafFeature } from '../../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/serialize';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore } from '../../domain/vertex';

import { featureByIdAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { COMMAND_LABEL_TEXT } from '../shell/command-result-strings';
import { createUndoFrameLabels, soleTouchedFeatureName } from './undo-frame-label';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

function command(label: string): Command<number> {
  const outcome = { state: 0, result: createCommandResult({}) };
  return {
    kind: defineCommandKind('test'),
    label,
    execute: () => outcome,
    undo: () => outcome,
    redo: () => outcome,
  };
}

describe('元に戻す枠の言葉', () => {
  it('対象の名前と操作名を言い、名前が無ければ操作名だけを言う', () => {
    const labels = createUndoFrameLabels<number>();
    const named = command(UI_COMMAND_LABEL.Edit);
    const unnamed = command(UI_COMMAND_LABEL.Split);
    labels.remember(named, '南ケナ州');
    labels.remember(unnamed, null);
    expect(labels.labelOf(named)).toBe(`南ケナ州の${COMMAND_LABEL_TEXT.edit}`);
    expect(labels.labelOf(unnamed)).toBe(COMMAND_LABEL_TEXT.split);
  });

  it('覚えていないコマンドは操作名だけで、内部の英語を出さない', () => {
    const labels = createUndoFrameLabels<number>();
    expect(labels.labelOf(command(UI_COMMAND_LABEL.Delete))).toBe(COMMAND_LABEL_TEXT.delete);
    expect(labels.labelOf(command('no-such-label'))).toBe(COMMAND_LABEL_TEXT.fallback);
  });

  it('取り消すと、枠は次に戻るコマンドを言い、履歴が空なら何も言わない', () => {
    const labels = createUndoFrameLabels<number>();
    const first = command(UI_COMMAND_LABEL.Add);
    const second = command(UI_COMMAND_LABEL.Edit);
    labels.remember(first, 'A');
    labels.remember(second, 'B');
    let history = historyExecute(createHistory(0), first).history;
    history = historyExecute(history, second).history;
    expect(labels.frameLabel(history, false)).toBe(`Bの${COMMAND_LABEL_TEXT.edit}`);
    history = historyUndo(history).history;
    expect(labels.frameLabel(history, false)).toBe(`Aの${COMMAND_LABEL_TEXT.add}`);
    history = historyUndo(history).history;
    expect(labels.frameLabel(history, false)).toBeNull();
  });

  it('次の Ctrl+Z が消した測量の線を戻すときは、履歴の名前を言わない', () => {
    const labels = createUndoFrameLabels<number>();
    const edit = command(UI_COMMAND_LABEL.Edit);
    labels.remember(edit, 'A');
    const history = historyExecute(createHistory(0), edit).history;
    expect(labels.frameLabel(history, true)).toBeNull();
  });

  it('言葉を決め直すと、その言葉だけを言う', () => {
    const labels = createUndoFrameLabels<number>();
    const add = command(UI_COMMAND_LABEL.Add);
    labels.remember(add, null);
    labels.rename(add, '重なりの解消');
    expect(labels.labelOf(add)).toBe('重なりの解消');
  });
});

describe('対象の名前を引く', () => {
  const Y0 = timePointYear(0);
  const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

  function project(...names: readonly (readonly [id: string, name: string])[]): DomainProject {
    return {
      histories: names.map(([id, name]) => {
        const vertices = [
          [0, 0],
          [2, 0],
          [2, 2],
        ].map(([lon, lat], i) => createVertex(asVertexId(`${id}-${i}`), { lon: lon!, lat: lat! }));
        const featureId = asFeatureId(id);
        const feature = createLeafFeature(
          featureId,
          createBasicAttributes(name, 0, 0),
          color,
          createShape([createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id))]),
        );
        return {
          featureId,
          series: {
            entries: [
              createAnchorEntry(
                createAnchor(
                  deriveAnchorId(featureId, Y0),
                  createAnchorSnapshot([feature], createVertexStore(vertices)),
                ),
                Y0,
                null,
              ),
            ],
          },
        };
      }),
      settings: {
        calendarId: 'gregorian',
        gridSpacingDeg: 10,
        snapDistancePx: 50,
        autoColorDefault: true,
      },
      baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
      uiSettings: DEFAULT_UI_SETTINGS,
    };
  }

  const A = asFeatureId('a');
  const B = asFeatureId('b');

  it('改名したら新しい名前を言う', () => {
    const before = project(['a', '北ケナ州']);
    const after = project(['a', '南ケナ州']);
    expect(soleTouchedFeatureName(new Set([A]), before, after, Y0)).toBe('南ケナ州');
  });

  it('消した地物は確定前の名前を言う', () => {
    const before = project(['a', '南ケナ州'], ['b', 'バアカ']);
    const after = project(['b', 'バアカ']);
    expect(soleTouchedFeatureName(new Set([A]), before, after, Y0)).toBe('南ケナ州');
  });

  it('触った地物が 2 つ以上なら名前を言わない', () => {
    const root = project(['a', '南ケナ州'], ['b', 'バアカ']);
    expect(soleTouchedFeatureName(new Set([A, B]), root, root, Y0)).toBeNull();
  });

  it('別の年にだけ記録がある地物も数えるが、その年の名前を借りない', () => {
    const current = project(['a', '南ケナ州']);
    const other = project(['b', 'バアカ']).histories[0]!;
    const future = {
      ...current,
      histories: [...current.histories, {
        ...other,
        series: { entries: other.series.entries.map((e) => ({ ...e, start: timePointYear(1000) })) },
      }],
    };
    const touched = new Set([A, B, asVertexId('a-0')]);
    expect(soleTouchedFeatureName(touched, current, future, Y0)).toBeNull();
    expect(soleTouchedFeatureName(touched, future, current, Y0)).toBeNull();
    expect(soleTouchedFeatureName(new Set([B]), future, future, Y0)).toBeNull();
  });

  it('確定前後の同じ位置にある不変の系列は、一度だけ地物を数える', () => {
    const current = project(['a', '南ケナ州']);
    const other = project(['b', 'バアカ']).histories[0]!;
    const entries = other.series.entries.map((e) => ({ ...e, start: timePointYear(1000) }));
    let reads = 0;
    const unchanged = {
      ...other,
      series: { get entries() { reads += 1; return entries; } },
    };
    const before = { ...current, histories: [...current.histories, unchanged] };
    const after = { ...current, histories: [...project(['a', '北ケナ州']).histories, unchanged] };
    // 年の断面を温め、ここでは名前を選ぶ関門の走査だけを数える。
    featureByIdAt(before, Y0, A);
    featureByIdAt(after, Y0, A);
    reads = 0;
    expect(soleTouchedFeatureName(new Set([A, asVertexId('a-0')]), before, after, Y0)).toBe('北ケナ州');
    expect(reads).toBe(1);
    // 次の確定でも、変わっていない系列の錨は見直さない（地物 id の覚えを使う）。
    expect(soleTouchedFeatureName(new Set([A, asVertexId('a-0')]), before, after, Y0)).toBe('北ケナ州');
    expect(reads).toBe(1);
  });

  it('系列 id が同じでも、中身が替われば他の年に同居する地物を数える', () => {
    const current = project(['a', '南ケナ州']);
    const owner = project(['b', 'バアカ']).histories[0]!;
    const entry = { ...owner.series.entries[0]!, start: timePointYear(1000) };
    const late = project(['embedded', '別の年の地物']).histories[0]!.series.entries[0]!.anchor.snapshot.features[0]!;
    const snapshot = entry.anchor.snapshot;
    const replacement = { ...entry, anchor: { ...entry.anchor, snapshot: {
      ...snapshot, features: [...snapshot.features, late],
    } } };
    const before = { ...current, histories: [...current.histories, { ...owner, series: { entries: [entry] } }] };
    const after = { ...current, histories: [...current.histories, { ...owner, series: { entries: [replacement] } }] };
    // 頂点として届いた文字列も、別の年に実際の地物 id としてあれば除外しない。
    const touched = new Set([A, asVertexId('embedded')]);
    expect(soleTouchedFeatureName(touched, before, before, Y0)).toBe('南ケナ州');
    expect(soleTouchedFeatureName(touched, before, after, Y0)).toBeNull();
    expect(soleTouchedFeatureName(touched, after, before, Y0)).toBeNull();
  });

  it('地物でない id は数えない', () => {
    const root = project(['a', '南ケナ州']);
    expect(soleTouchedFeatureName(new Set([A, asVertexId('a-0')]), root, root, Y0)).toBe('南ケナ州');
  });

  it('名前が空なら言わない', () => {
    const root = project(['a', '']);
    expect(soleTouchedFeatureName(new Set([A]), root, root, Y0)).toBeNull();
  });

  it('空白・見えない文字・内部 id だけの名前は言わない。前後の空白は落として言う', () => {
    for (const name of ['   ', '\u200b\ufeff', 'a']) {
      const root = project(['a', name]);
      expect(soleTouchedFeatureName(new Set([A]), root, root, Y0)).toBeNull();
    }
    const padded = project(['a', '  南ケナ州  ']);
    expect(soleTouchedFeatureName(new Set([A]), padded, padded, Y0)).toBe('南ケナ州');
  });

  it('触ったものが無ければ言わない', () => {
    const root = project(['a', '南ケナ州']);
    expect(soleTouchedFeatureName(new Set(), root, root, Y0)).toBeNull();
  });
});
