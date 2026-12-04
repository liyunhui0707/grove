import { describe, expect, it } from 'vitest';
import {
  filterAssets,
  mediaTime,
  nextId,
  nextComparisonId,
  applyChanges,
  type Asset,
  type Rating,
} from './domain';
const make = (id: string, rating: Rating): Asset => ({
  id,
  rating,
  folderId: 1,
  name: `${id}.jpg`,
  relative: `${id}.jpg`,
  width: 1440,
  height: 960,
  bytes: 100,
  modified: 1,
  captured: null,
  revision: 0,
  format: 'jpg',
});
describe('review semantics', () => {
  it('never conflates unreviewed with zero, including sorting and exact filters', () => {
    const assets = [make('a', null), make('b', 0), make('c', 5)];
    expect(filterAssets(assets, 'unreviewed', '', 'name').map((a) => a.id)).toEqual(['a']);
    expect(filterAssets(assets, '0', '', 'name').map((a) => a.id)).toEqual(['b']);
    expect(filterAssets(assets, 'picks', '', 'name').map((a) => a.id)).toEqual(['c']);
    expect(filterAssets(assets, 'all', '', 'rating').map((a) => a.rating)).toEqual([5, 0, null]);
  });
  it('advances through a captured queue when rating changes a live filter', () => {
    const assets = [make('a', null), make('b', null), make('c', null)];
    const queue = filterAssets(assets, 'unreviewed', '', 'name').map((a) => a.id);
    const updated = applyChanges(assets, [{ id: 'a', before: null, after: 0, revision: 1 }]);
    expect(filterAssets(updated, 'unreviewed', '', 'name').map((a) => a.id)).toEqual(['b', 'c']);
    expect(nextId(queue, 'a')).toBe('b');
    expect(nextId(queue, 'c')).toBe('c');
    expect(nextId(queue, 'a', -1)).toBe('a');
  });
  it('applies asynchronous replies by file ID rather than selection or position', () => {
    const assets = [make('first', null), make('second', null)];
    const updated = applyChanges(assets, [{ id: 'first', before: null, after: 4, revision: 1 }]);
    expect(updated[1].rating).toBeNull();
    expect(updated[0].rating).toBe(4);
    expect(assets[0].rating).toBeNull();
  });
  it('replaces only with a candidate outside the current group, without wrapping', () => {
    const queue = ['a', 'b', 'c', 'd', 'e'];
    expect(nextComparisonId(queue, ['a', 'b', 'c'], 'b', 1)).toBe('d');
    expect(nextComparisonId(queue, ['b', 'd', 'e'], 'd', -1)).toBe('c');
    expect(nextComparisonId(queue, ['a', 'b'], 'a', -1)).toBeNull();
    expect(nextComparisonId(queue, ['a', 'e'], 'e', 1)).toBeNull();
    expect(nextComparisonId(queue, queue, 'c', 1)).toBeNull();
    expect(nextComparisonId(queue, ['a', 'missing'], 'missing', 1)).toBeNull();
    expect(nextComparisonId(queue, ['a', 'b'], 'c', 1)).toBeNull();
    expect(nextComparisonId([], [], '', 1)).toBeNull();
  });
});

it('sorts natural photo names while retaining distinct occurrences and all seven rating states', () => {
  const rows = [
    '照片10.jpg',
    '照片2.jpg',
    '照片02.jpg',
    '照片1.jpg',
    '照片20.jpg',
    '照片3.jpg',
    '照片4.jpg',
  ].map(
    (relative, i) =>
      ({
        id: `id-${i}`,
        relative,
        name: relative,
        rating: [null, 0, 1, 2, 3, 4, 5][i],
        modified: 0,
        captured: null,
      }) as Asset,
  );
  expect(filterAssets(rows, 'all', '', 'name').map((a) => a.id)).toEqual([
    'id-3',
    'id-1',
    'id-2',
    'id-5',
    'id-6',
    'id-0',
    'id-4',
  ]);
  expect(filterAssets(rows, 'unreviewed', '', 'name').map((a) => a.id)).toEqual(['id-0']);
  expect(filterAssets(rows, 'reject', '', 'name').map((a) => a.id)).toEqual(['id-1']);
  expect(rows.map((a) => a.rating)).toEqual([null, 0, 1, 2, 3, 4, 5]);
});

it('uses valid capture times including the epoch, and labels missing or invalid dates as file times', () => {
  const sample = make('sample', null);
  for (const captured of [null, 'unknown', '2023:02:29 12:00:00']) {
    expect(mediaTime({ ...sample, captured })).toEqual({
      timestamp: sample.modified,
      source: '文件修改时间',
    });
  }
  expect(mediaTime({ ...sample, captured: '1970-01-01T08:00:00+0800' })).toEqual({
    timestamp: 0,
    source: '拍摄时间',
  });
  expect(mediaTime({ ...sample, captured: '2024:02:29 23:15:36-03:00' }).timestamp).toBe(
    Date.parse('2024-03-01T02:15:36Z'),
  );
});
