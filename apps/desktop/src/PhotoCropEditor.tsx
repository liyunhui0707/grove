import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react';
import { RotateCw } from 'lucide-react';
import type { PhotoCrop } from './bridge';
import {
  anchoredCrop,
  centeredCrop,
  clamp,
  defaultRatio,
  resizeByStep,
  type Ratio,
} from './photo-crop';

type Point = { x: number; y: number };
type Action = 'draw' | 'move' | 'nw' | 'ne' | 'sw' | 'se';

export function PhotoCropEditor({
  src,
  width,
  height,
  initial,
  onApply,
  onCancel,
}: {
  src: string;
  width: number;
  height: number;
  initial?: PhotoCrop;
  onApply: (crop: PhotoCrop) => void;
  onCancel: () => void;
}) {
  const [ratio, setRatio] = useState<Ratio>(() =>
    defaultRatio(initial?.width ?? width, initial?.height ?? height),
  );
  const [crop, setCrop] = useState(() => centeredCrop(width, height, ratio, initial));
  const surface = useRef<HTMLDivElement>(null);
  const [imageWidth, setImageWidth] = useState(0);
  useLayoutEffect(() => {
    const node = surface.current;
    if (!node) return;
    const resize = () =>
      setImageWidth(Math.min(node.clientWidth, (node.clientHeight * width) / height));
    resize();
    node.querySelector<HTMLElement>('.crop-image')?.focus();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, [width, height]);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const drag = useRef<{ id: number; start: Point; original: PhotoCrop; action: Action } | null>(
    null,
  );
  const point = (event: PointerEvent<HTMLDivElement>): Point => {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: clamp(Math.round(((event.clientX - rect.left) * width) / rect.width), 0, width),
      y: clamp(Math.round(((event.clientY - rect.top) * height) / rect.height), 0, height),
    };
  };
  const track = (event: PointerEvent<HTMLDivElement>) => {
    const gesture = drag.current;
    if (!gesture || gesture.id !== event.pointerId) return;
    const { start, original, action } = gesture;
    const end = point(event);
    if (action === 'move') {
      setCrop({
        ...original,
        x: clamp(original.x + end.x - start.x, 0, width - original.width),
        y: clamp(original.y + end.y - start.y, 0, height - original.height),
      });
      return;
    }
    const anchor =
      action === 'draw'
        ? start
        : {
            x: action.endsWith('w') ? original.x + original.width : original.x,
            y: action.startsWith('n') ? original.y + original.height : original.y,
          };
    // A handle has a hit area. Preserve the initial offset within it.
    const corner =
      action === 'draw'
        ? end
        : {
            x: (action.endsWith('w') ? original.x : original.x + original.width) + end.x - start.x,
            y:
              (action.startsWith('n') ? original.y : original.y + original.height) +
              end.y -
              start.y,
          };
    const next = anchoredCrop(anchor, corner, width, height, ratio);
    if (next) setCrop(next);
  };
  const nextRatio = ratio === '3:2' ? '2:3' : '3:2';
  const rotateLabel = nextRatio === '3:2' ? '旋转裁剪框为横向 3∶2' : '旋转裁剪框为纵向 2∶3';
  // Keep the drag handles accessible when the displayed frame is smaller than the control.
  const fitsButton = (Math.min(crop.width, crop.height) * imageWidth) / width >= 60;
  const rotateButton = (
    <button
      type="button"
      className="crop-rotate"
      title={rotateLabel}
      aria-label={rotateLabel}
      disabled={
        !loaded ||
        failed ||
        width < (nextRatio === '3:2' ? 3 : 2) ||
        height < (nextRatio === '3:2' ? 2 : 3)
      }
      onPointerDown={(event) => event.stopPropagation()}
      onClick={() => {
        setRatio(nextRatio);
        setCrop(centeredCrop(width, height, nextRatio, crop));
      }}
    >
      <RotateCw size={17} aria-hidden="true" />
    </button>
  );
  return (
    <div
      className="crop-editor"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="crop-surface" ref={surface}>
        <div
          className="crop-image"
          style={{ width: imageWidth, aspectRatio: `${width} / ${height}` }}
          tabIndex={0}
          role="group"
          aria-label="裁剪框，方向键移动，Shift 加方向键调整大小"
          onKeyDown={(e) => {
            const dx = Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft');
            const dy = Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp');
            if (!dx && !dy) return;
            e.preventDefault();
            e.stopPropagation();
            setCrop((c) =>
              e.shiftKey
                ? resizeByStep(c, dx + dy, width, height, ratio)
                : {
                    ...c,
                    x: clamp(c.x + dx, 0, width - c.width),
                    y: clamp(c.y + dy, 0, height - c.height),
                  },
            );
          }}
          onPointerDown={(e) => {
            if (!loaded || drag.current || e.button !== 0) return;
            const action = (e.target as HTMLElement).dataset.action as Action | undefined;
            drag.current = {
              id: e.pointerId,
              action: action ?? 'draw',
              start: point(e),
              original: crop,
            };
            e.currentTarget.focus();
            e.currentTarget.setPointerCapture(e.pointerId);
            e.preventDefault();
          }}
          onPointerMove={track}
          onPointerUp={(e) => {
            if (drag.current?.id === e.pointerId) {
              track(e);
              drag.current = null;
            }
          }}
          onPointerCancel={() => {
            if (drag.current) setCrop(drag.current.original);
            drag.current = null;
          }}
        >
          <img
            src={src}
            alt="裁剪用原图"
            draggable={false}
            onLoad={() => setLoaded(true)}
            onError={() => setFailed(true)}
          />
          {loaded && crop.width > 0 && (
            <div
              className="crop-selection"
              data-action="move"
              style={{
                left: `${(100 * crop.x) / width}%`,
                top: `${(100 * crop.y) / height}%`,
                width: `${(100 * crop.width) / width}%`,
                height: `${(100 * crop.height) / height}%`,
              }}
            >
              {fitsButton && rotateButton}
              {(['nw', 'ne', 'sw', 'se'] as const).map((corner) => (
                <i key={corner} data-action={corner} className={`crop-handle ${corner}`} />
              ))}
            </div>
          )}
        </div>
      </div>
      <div className="crop-toolbar">
        {!fitsButton && rotateButton}
        <span>
          {!crop.width
            ? '照片太小，无法按此比例裁剪'
            : failed
              ? '原图预览载入失败'
              : `${ratio} · ${crop.width} × ${crop.height} px`}
        </span>
        <button className="button subtle" onClick={onCancel}>
          取消裁剪
        </button>
        <button
          className="button primary"
          disabled={!loaded || failed || !crop.width}
          onClick={() => onApply(crop)}
        >
          应用裁剪
        </button>
      </div>
    </div>
  );
}
