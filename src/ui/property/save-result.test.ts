// 右の欄の［保存］の結果の文（B172）。錨が増えたときだけ、画面の一番下の行の文の後ろに
// 「この年に錨を作りました」を続ける。取り消しの文は変えない。
//
// 確定は本物の束ね（`createLiveEditBinding`）を通し、保存の前後の根を比べる。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import { applyAddProposal } from '../../domain/editing/apply-proposal';
import { withAttributes, withKindLabel, type Feature } from '../../domain/feature';
import { createGeoParams } from '../../domain/geo/geo-params';
import type { FeatureId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import { createLiveEditBinding, type DomainRoot } from '../consistency-binding';
import { featureByIdAt } from '../live-lookup';
import { UI_COMMAND_LABEL, type UiCommandLabel } from '../shell/command-result';
import { RESULT_STRINGS } from '../shell/command-result-strings';
import { createUndoFrameLabels, soleTouchedFeatureName } from '../state/undo-frame-label';

import { propertySaveResultText } from './save-result';

const calendar = getCalendar('gregorian');

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      geo: createGeoParams(40000, 0.0034),
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
  };
}

/** 0 年に錨を 1 本だけ持つ面 1 つの根。 */
function oneLeafAtYearZero(): DomainRoot {
  const leaf = leafTile('f', 0, 0, 10, 10);
  return applyAddProposal(emptyProject(), {
    featureId: leaf.feature.id,
    anchorTime: timePointYear(0),
    snapshot: { feature: leaf.feature, vertices: leaf.vertices, sharedCandidateIds: new Map() },
  });
}

/** 右の欄の保存と同じく、本物の束ねで確定させ、保存の前後の根とコマンドを返す。 */
function save(
  root: DomainRoot,
  featureId: FeatureId,
  at: TimePoint,
  label: UiCommandLabel,
  edit: (f: Feature) => Feature,
) {
  const feature = featureByIdAt(root, at, featureId);
  if (feature === undefined) throw new Error('対象の地物がその年に居ない');
  const binding = createLiveEditBinding({ getRoot: () => root }, label);
  const result = binding.startProcess(
    createEditProposal(featureId, at, { feature: edit(feature), vertices: [] }),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error('保存が確定しなかった');
  const step = result.command.execute(root);
  return { command: result.command, after: step.state, touched: step.result.touched };
}

const rename = (name: string) => (f: Feature) =>
  withAttributes(f, createBasicAttributes(name, f.attributes.startYear, f.attributes.endYear));

describe('右の欄の保存の結果の文（B172）', () => {
  it('錨の無い年に保存して錨が増えたら、文の後ろに「この年に錨を作りました」を続ける', () => {
    const before = oneLeafAtYearZero();
    const at = timePointYear(1200);
    const { command, after } = save(before, fid('f'), at, UI_COMMAND_LABEL.EditName, rename('あたらしい国'));
    expect(after.histories[0]?.series.entries).toHaveLength(2);
    expect(
      propertySaveResultText({ before, after, featureId: fid('f'), at, calendar, label: command.label }),
    ).toBe('名前の変更を行いました。この年に錨を作りました');
  });

  it('錨のある年に保存して錨が増えなければ、続けない', () => {
    const before = oneLeafAtYearZero();
    const at = timePointYear(0);
    const { command, after } = save(before, fid('f'), at, UI_COMMAND_LABEL.EditName, rename('あたらしい国'));
    expect(after.histories[0]?.series.entries).toHaveLength(1);
    expect(
      propertySaveResultText({ before, after, featureId: fid('f'), at, calendar, label: command.label }),
    ).toBe('名前の変更を行いました');
  });

  it('2 欄を変えたときも「基本情報の変更を行いました。」の後ろに続ける', () => {
    const before = oneLeafAtYearZero();
    const at = timePointYear(1200);
    const { command, after } = save(before, fid('f'), at, UI_COMMAND_LABEL.Edit, (f) =>
      withKindLabel(rename('別の国')(f), '州'),
    );
    expect(
      propertySaveResultText({ before, after, featureId: fid('f'), at, calendar, label: command.label }),
    ).toBe('基本情報の変更を行いました。この年に錨を作りました');
  });

  it('自分の年表を持たない下位領域の保存で、上位領域の年表に錨が増えたときも続ける', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'agg');
    const b = leafTile('b', 10, 0, 10, 10, 'agg');
    const before: DomainRoot = {
      ...emptyProject(),
      histories: [
        {
          featureId: fid('agg'),
          series: {
            entries: [
              {
                anchor: anchorOf('anchor-agg', [aggregate('agg', ['a', 'b']), a.feature, b.feature], [
                  ...a.vertices,
                  ...b.vertices,
                ]),
                start: timePointYear(0),
                end: null,
              },
            ],
          },
        },
      ],
    };
    const at = timePointYear(1200);
    const { command, after } = save(before, fid('a'), at, UI_COMMAND_LABEL.EditName, rename('あたらしい州'));
    // 増えたのは上位領域の年表（子は自分の年表を持たないまま）。
    expect(after.histories.map((h) => h.featureId)).toEqual([fid('agg')]);
    expect(after.histories[0]?.series.entries).toHaveLength(2);
    expect(
      propertySaveResultText({ before, after, featureId: fid('a'), at, calendar, label: command.label }),
    ).toBe('名前の変更を行いました。この年に錨を作りました');
  });

  it('取り消しとやり直しの文は錨が増えても変わらない（「元に戻しました: 名前の変更」のまま）', () => {
    const before = oneLeafAtYearZero();
    const at = timePointYear(1200);
    const { command, after, touched } = save(before, fid('f'), at, UI_COMMAND_LABEL.EditName, rename('あたらしい国'));
    const labels = createUndoFrameLabels<DomainRoot>();
    labels.remember(command, soleTouchedFeatureName(touched, before, after, at));
    expect(RESULT_STRINGS.undone(labels.labelOf(command))).toBe('元に戻しました: あたらしい国の名前の変更');
    expect(RESULT_STRINGS.redone(labels.labelOf(command))).toBe('やり直しました: あたらしい国の名前の変更');
  });
});
