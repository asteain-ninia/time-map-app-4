// 控えの一覧を開き、世代ごとの地物数を埋め、選択先を返す。
import { useCallback, useRef, useState } from 'react';
import type { BackupListing, TimeMapApi } from '../../shell/ipc/contract';

/** 世代の一覧と、選んだ id か null を返す関数。 */
interface PendingBackupList {
  readonly listing: BackupListing;
  readonly resolve: (id: string | null) => void;
}

export function useBackupListPrompt(api: TimeMapApi | null) {
  const [pendingBackupList, setPendingBackupList] = useState<PendingBackupList | null>(null);
  // 一覧の地物数（id → 数。読めなければ null）。一覧を表示した後で、1 行ずつ埋める。
  // `backupListGenRef` は一覧の番号で、閉じた一覧や選び直す前の一覧の件数を書き込まないために使う。
  const [backupFeatureCounts, setBackupFeatureCounts] = useState<ReadonlyMap<string, number | null>>(
    () => new Map(),
  );
  const [pickingBackupSource, setPickingBackupSource] = useState(false);
  const backupListGenRef = useRef(0);

  /**
   * 地物数を、新しい世代から 1 つずつメインプロセスで数える。一覧が閉じるか、差し替わったら
   * 中止する。
   */
  const fillBackupFeatureCounts = useCallback(
    async (listing: BackupListing, gen: number): Promise<void> => {
      if (api === null || listing.basis !== 'file') return;
      for (const entry of listing.entries) {
        if (entry.featureCount !== undefined) continue;
        let count: number | null;
        try {
          count = await api.countBackupFeatures(entry.id);
        } catch {
          count = null;
        }
        if (backupListGenRef.current !== gen) return;
        setBackupFeatureCounts((prev) => new Map(prev).set(entry.id, count));
      }
    },
    [api],
  );

  /** 世代の一覧の画面を出し、選ばれた id（やめたら null）を待つ。 */
  const promptBackupList = useCallback(
    (listing: BackupListing) =>
      new Promise<string | null>((resolve) => {
        backupListGenRef.current += 1;
        const gen = backupListGenRef.current;
        setBackupFeatureCounts(new Map());
        setPickingBackupSource(false);
        setPendingBackupList({
          listing,
          resolve: (id) => {
            backupListGenRef.current += 1;
            setPendingBackupList(null);
            resolve(id);
          },
        });
        void fillBackupFeatureCounts(listing, gen);
      }),
    [fillBackupFeatureCounts],
  );

  /**
   * ［元のファイルを選択…］。選んだファイルの世代で、一覧を差し替える。保存先は変えない。
   * キャンセルしたら変更しない。
   */
  const pickBackupSource = useCallback(async (): Promise<void> => {
    if (api === null) return;
    const genAtStart = backupListGenRef.current;
    setPickingBackupSource(true);
    let listing: BackupListing;
    try {
      listing = await api.listBackups({ pickSource: true });
    } catch {
      listing = { basis: 'none' };
    }
    if (backupListGenRef.current !== genAtStart) return; // 選んでいる間に画面が閉じた
    backupListGenRef.current += 1;
    const gen = backupListGenRef.current;
    setPickingBackupSource(false);
    setBackupFeatureCounts(new Map());
    setPendingBackupList((prev) => (prev === null ? prev : { ...prev, listing }));
    void fillBackupFeatureCounts(listing, gen);
  }, [api, fillBackupFeatureCounts]);

  return { pendingBackupList, backupFeatureCounts, pickingBackupSource, promptBackupList, pickBackupSource };
}
