import type { PhotoCrop } from './bridge';

export type Ratio = '3:2' | '2:3';
export const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));
const parts = (ratio: Ratio) => (ratio === '3:2' ? ([3, 2] as const) : ([2, 3] as const));

export function defaultRatio(width: number, height: number): Ratio {
  return width >= height ? '3:2' : '2:3';
}

export function centeredCrop(
  width: number,
  height: number,
  ratio: Ratio,
  previous?: PhotoCrop,
): PhotoCrop {
  const [w, h] = parts(ratio);
  const max = Math.floor(Math.min(width / w, height / h));
  const desired = previous ? Math.sqrt((previous.width * previous.height) / (w * h)) : max * 0.75;
  const units = clamp(Math.round(desired), 1, max);
  const cx = previous ? previous.x + previous.width / 2 : width / 2;
  const cy = previous ? previous.y + previous.height / 2 : height / 2;
  return {
    x: clamp(Math.round(cx - (units * w) / 2), 0, width - units * w),
    y: clamp(Math.round(cy - (units * h) / 2), 0, height - units * h),
    width: units * w,
    height: units * h,
  };
}

type Point = { x: number; y: number };
export function anchoredCrop(
  anchor: Point,
  end: Point,
  width: number,
  height: number,
  ratio: Ratio,
): PhotoCrop | null {
  const [w, h] = parts(ratio);
  const dx = end.x - anchor.x,
    dy = end.y - anchor.y;
  if (!dx && !dy) return null;
  const availableWidth = dx < 0 ? anchor.x : width - anchor.x;
  const availableHeight = dy < 0 ? anchor.y : height - anchor.y;
  const max = Math.floor(Math.min(availableWidth / w, availableHeight / h));
  if (!max) return null;
  const projected = (Math.abs(dx) * w + Math.abs(dy) * h) / (w * w + h * h);
  const units = clamp(Math.round(projected), 1, max);
  return {
    x: dx < 0 ? anchor.x - units * w : anchor.x,
    y: dy < 0 ? anchor.y - units * h : anchor.y,
    width: units * w,
    height: units * h,
  };
}

export function resizeByStep(
  crop: PhotoCrop,
  step: number,
  width: number,
  height: number,
  ratio: Ratio,
): PhotoCrop {
  const [w, h] = parts(ratio);
  const max = Math.floor(Math.min((width - crop.x) / w, (height - crop.y) / h));
  const units = clamp(crop.width / w + step, 1, max);
  return { ...crop, width: units * w, height: units * h };
}
