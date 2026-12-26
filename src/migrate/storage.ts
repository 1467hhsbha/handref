import { CLOTH_TABLE, openCloths, type ClothRecord } from '../garment/clothArchive';
import { STORAGE_KEY, type Settings } from '../settings';

/** 就地改写已保存的设置，change 返回是否有改动 */
export async function rewriteSettings(change: (settings: Settings) => boolean): Promise<void> {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  const settings: Settings = JSON.parse(raw);
  if (change(settings)) localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
}

/** 就地改写全部记录，change 返回是否有改动，没有改动的不写回 */
export async function rewriteCloths(change: (record: ClothRecord) => boolean): Promise<void> {
  const db = await openCloths();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CLOTH_TABLE, 'readwrite');
    const cursors = tx.objectStore(CLOTH_TABLE).openCursor();
    cursors.onsuccess = () => {
      const cursor = cursors.result;
      if (!cursor) return;
      if (change(cursor.value)) cursor.update(cursor.value);
      cursor.continue();
    };
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}
