export type Rating = null | 0 | 1 | 2 | 3 | 4 | 5;
export interface Asset {
  id: string;
  folderId: number;
  name: string;
  relative: string;
  width: number;
  height: number;
  bytes: number;
  modified: number;
  captured: string | null;
  rating: Rating;
  revision: number;
  format: string;
  uncertainPair?: boolean;
  companions?: { videos: number; raw: number; livePhoto: boolean };
}
export function companionLabel(asset: Asset): string {
  const group = asset.companions;
  if (group?.livePhoto) return 'Live Photo 标识 · 仅静态审片';
  if (group?.videos) return '同名视频关联 · 仅静态审片';
  if (group?.raw) return 'RAW 配对 · 仅静态审片';
  return '';
}
export interface Folder {
  id: number;
  name: string;
  demo: boolean;
}
export interface Change {
  id: string;
  before: Rating;
  after: Rating;
  revision: number;
}
export interface Batch {
  token: string;
  changes: Change[];
}
export type Filter = 'all' | 'unreviewed' | 'picks' | 'reject' | '0' | '1' | '2' | '3' | '4' | '5';
export type Sort = 'name' | 'date' | 'rating';
export type SkippedMedia = { videos: number; raw: number; images: number };
export type ScanEvent =
  | { kind: 'videos'; items: Asset[] }
  | { kind: 'batch'; items: Asset[] }
  | { kind: 'done'; count: number; warnings: string[]; skipped?: SkippedMedia }
  | { kind: 'cancelled' };
export const ratingLabel = (r: Rating) =>
  r === null ? '未评分' : r === 0 ? '淘汰候选' : `${r} 星`;
const photoNames = new Intl.Collator('zh-CN', { numeric: true });
export function filterAssets(assets: Asset[], filter: Filter, search: string, sort: Sort): Asset[] {
  const q = search.trim().toLocaleLowerCase();
  return assets
    .filter(
      (a) =>
        (!q || a.relative.toLocaleLowerCase().includes(q)) &&
        (filter === 'all' ||
          (filter === 'unreviewed'
            ? a.rating === null
            : filter === 'picks'
              ? (a.rating ?? -1) >= 4
              : filter === 'reject'
                ? a.rating === 0
                : a.rating === Number(filter))),
    )
    .sort((a, b) => {
      if (sort === 'rating') {
        const diff = (b.rating ?? -1) - (a.rating ?? -1);
        if (diff) return diff;
      }
      if (sort === 'date') {
        const time = (a: Asset) =>
          a.captured
            ? Date.parse(
                a.captured.replace(/^(\d{4}):(\d{2}):(\d{2})/, '$1-$2-$3').replace(' ', 'T'),
              ) || a.modified
            : a.modified;
        const diff = time(b) - time(a);
        if (diff) return diff;
      }
      return photoNames.compare(a.relative, b.relative) || a.id.localeCompare(b.id);
    });
}
export function applyChanges(assets: Asset[], changes: Change[]): Asset[] {
  const byId = new Map(changes.map((c) => [c.id, c]));
  return assets.map((a) => {
    const c = byId.get(a.id);
    return c ? { ...a, rating: c.after, revision: c.revision } : a;
  });
}
export function nextId(queue: string[], current: string, delta = 1): string {
  return queue[Math.max(0, Math.min(queue.length - 1, queue.indexOf(current) + delta))] ?? current;
}
// Keep the original review order, including unreviewed items before the starting point.
export function nextRemaining(queue: string[], current: string, eligible: Set<string>): string {
  const start = queue.indexOf(current);
  for (let step = 1; step < queue.length; step++) {
    const id = queue[(start + step) % queue.length];
    if (eligible.has(id)) return id;
  }
  return '';
}
export function nextComparisonId(
  queue: string[],
  shown: string[],
  current: string,
  delta: -1 | 1,
): string | null {
  const start = queue.indexOf(current);
  if (start < 0 || !shown.includes(current)) return null;
  for (let i = start + delta; i >= 0 && i < queue.length; i += delta) {
    if (!shown.includes(queue[i])) return queue[i];
  }
  return null;
}
export function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    Boolean(target.closest('input,textarea,select,[contenteditable="true"],[role="textbox"]'))
  );
}
export function gridColumns(width: number, desired: number): number {
  return Math.max(1, Math.floor(width / desired));
}
