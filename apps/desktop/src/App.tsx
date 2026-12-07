import { TaskError, ToolsMenu } from './TaskFeedback';
import { listen } from '@tauri-apps/api/event';
import { GuideDialog } from './GuideDialog';
import { ApplicationBadge } from './ApplicationBadge';
import { ExitSaveGuard } from './ExitSaveGuard';
import { VideoCover } from './VideoLibrary';

import { FolderNavigation } from './FolderNavigation';
import { photosInBranch, restoreReview, type ReviewView } from './workspace';
import { createWorkspaceWriter } from './workspace-writer';
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowRight,
  Archive,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  CircleSlash,
  Columns2,
  Copy,
  FolderOpen,
  FolderInput,
  FileCheck2,
  Film,
  Play,
  Grid2X2,
  ImageOff,
  Keyboard,
  BookOpen,
  Link2,
  LoaderCircle,
  Maximize2,
  Minus,
  Moon,
  PanelLeft,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Sun,
  Undo2,
  X,
} from 'lucide-react';
import { bridge, native } from './bridge';
import {
  applyChanges,
  companionLabel,
  filterAssets,
  gridColumns,
  mediaTime,
  isTyping,
  nextId,
  nextRemaining,
  nextComparisonId,
  ratingLabel,
  type Asset,
  type Filter,
  type Folder,
  type Rating,
  type Sort,
  type SkippedMedia,
} from './domain';
import { PreviewReport, previewProblem } from './preview-status';
import { useMedia, useReviewPrefetch } from './media';
import { BackupDialog } from './BackupDialog';
import { SyncDialog } from './SyncDialog';
import { RelocationDialog } from './RelocationDialog';
import { ExportDialog } from './ExportDialog';
import { WatermarkDialog } from './WatermarkDialog';
import { MoveDialog } from './MoveDialog';
import { TrashDialog } from './TrashDialog';

type Mode = 'grid' | 'review' | 'compare';
type Viewport = { scale: number; x: number; y: number };
const fit: Viewport = { scale: 1, x: 0, y: 0 };
type History = {
  token: string;
  targets: string[];
  branch: string;
  active: string;
  queue: string[];
  compare: string[];
  mode: Mode;
  selection: string[];
  selectedOnly: boolean;
  filter: Filter;
  search: string;
  sort: Sort;
};
function restoreControlFocus(button: HTMLButtonElement | null) {
  if (!button?.isConnected) return;
  const menu = button.closest('details:not([open])');
  if (menu) menu.querySelector('summary')?.focus();
  else button.focus();
}
function useDialogReturn(open: boolean, control: RefObject<HTMLButtonElement | null>) {
  const previous = useRef(open);
  useEffect(() => {
    if (previous.current && !open) restoreControlFocus(control.current);
    previous.current = open;
  }, [open, control]);
}
function IconButton({
  children,
  label,
  onClick,
  active,
  disabled = false,
  buttonRef,
}: {
  children: ReactNode;
  label: string;
  onClick: () => void;
  active?: boolean;
  disabled?: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
}) {
  return (
    <button
      type="button"
      ref={buttonRef}
      className={`icon-button ${active ? 'is-active' : ''}`}
      title={label}
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  );
}
function RatingButtons({
  value,
  onRate,
  disabled,
}: {
  value: Rating;
  onRate: (r: Rating) => void;
  disabled: boolean;
}) {
  return (
    <div className="rating-buttons" aria-label="设置评分">
      <button
        disabled={disabled}
        className={`reject-score ${value === 0 ? 'rated' : ''}`}
        title="0 · 淘汰候选"
        aria-label="0 分：淘汰候选"
        onClick={() => onRate(0)}
      >
        <CircleSlash size={17} />
        <span>0</span>
      </button>
      <span className="rating-separator" />
      {([1, 2, 3, 4, 5] as const).map((n) => (
        <button
          key={n}
          disabled={disabled}
          className={value !== null && value >= n ? 'star-score rated' : 'star-score'}
          aria-label={`${n} 星`}
          title={`${n} · ${n} 星`}
          onClick={() => onRate(n)}
        >
          <Star size={18} />
          <span>{n}</span>
        </button>
      ))}
      <button
        disabled={disabled}
        className="clear-score"
        title="U · 清除评分"
        aria-label="清除评分"
        onClick={() => onRate(null)}
      >
        <Minus size={16} />
      </button>
    </div>
  );
}
function RatingBadge({ value }: { value: Rating }) {
  return (
    <span
      className={`rating-badge ${value === 0 ? 'rejected' : value === null ? 'unreviewed' : 'has-stars'}`}
    >
      {value === null ? (
        <Circle size={10} />
      ) : value === 0 ? (
        <CircleSlash size={11} />
      ) : (
        <Star size={11} fill="currentColor" />
      )}
      {value === null ? '未评分' : value === 0 ? '淘汰候选' : value}
    </span>
  );
}
function Thumbnail({ asset }: { asset: Asset }) {
  const media = useMedia(asset, 480);
  return media.error ? (
    <span className="thumb-error" title={media.error}>
      <ImageOff size={24} />
      <span>{previewProblem(media.error).label}</span>
    </span>
  ) : media.url ? (
    <img
      src={media.url}
      alt={asset.name}
      draggable={false}
      onLoad={media.displayed}
      onError={media.displayFailed}
    />
  ) : (
    <span className="skeleton" />
  );
}
type GridAnchor = { id: string; top: number; width: number };
type MoveGridSelection = (direction: -1 | 1, step: 'item' | 'row') => boolean;
const timeFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
function SortTime({ asset }: { asset: Asset }) {
  const { timestamp, source } = mediaTime(asset);
  return (
    <small className="sort-time">
      {source} · {timeFormat.format(timestamp)}
    </small>
  );
}
function Gallery({
  moveSelectionRef,
  video,
  showTime,
  layoutAnchor,
  assets,
  selected,
  active,
  size,
  initialOffset,
  restorePosition,
  onOffsetRestored,
  revealId,
  onRevealed,
  onOffset,
  onSelect,
  onOpen,
}: {
  moveSelectionRef: RefObject<MoveGridSelection | null>;
  video: boolean;
  showTime: boolean;
  layoutAnchor: RefObject<GridAnchor | null>;
  assets: Asset[];
  selected: string[];
  active: string;
  size: number;
  initialOffset: number;
  restorePosition: { offset: number; count: number } | null;
  onOffsetRestored: () => void;
  revealId: string | null;
  onRevealed: () => void;
  onOffset: (n: number) => void;
  onSelect: (id: string, extend: boolean, range: boolean) => void;
  onOpen: (id: string) => void;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const [measuredWidth, setWidth] = useState(0);
  const width = measuredWidth || 1000;

  useEffect(() => {
    const el = parent.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const columns = gridColumns(width, size);
  const rowHeight = ((width - (columns - 1) * 20) / columns) * 0.73 + 53;
  const virtual = useVirtualizer({
    count: Math.ceil(assets.length / columns),
    getScrollElement: () => parent.current,
    estimateSize: () => rowHeight,
    overscan: 2,
    initialOffset,
  });
  const focusAfterMove = useRef<string | null>(null);
  useImperativeHandle(moveSelectionRef, () => (direction, step) => {
    const index = assets.findIndex((asset) => asset.id === active);
    let targetIndex: number;
    if (step === 'row') {
      if (index < 0 || !selected.length) return false;
      const targetRow = Math.floor(index / columns) + direction;
      if (targetRow < 0 || targetRow * columns >= assets.length) return true;
      targetIndex = Math.min(targetRow * columns + (index % columns), assets.length - 1);
    } else {
      const start = active ? index : 0;
      targetIndex = Math.max(0, Math.min(start + direction, assets.length - 1));
    }
    const target = assets[targetIndex];
    focusAfterMove.current = target.id;
    onSelect(target.id, false, false);
    virtual.scrollToIndex(Math.floor(targetIndex / columns), {
      align: rowHeight > (parent.current?.clientHeight ?? 0) ? 'start' : 'auto',
    });
    return true;
  });
  useLayoutEffect(() => {
    if (focusAfterMove.current !== active) return;
    const button = parent.current?.querySelector<HTMLButtonElement>('.focused .photo-open');
    if (button) {
      if (!isTyping(document.activeElement)) button.focus({ preventScroll: true });
      focusAfterMove.current = null;
    }
  });
  const totalSize = virtual.getTotalSize();
  useLayoutEffect(() => {
    virtual.measure();
  }, [rowHeight, virtual]);
  useLayoutEffect(() => {
    // Native scans stream batches: the grid can mount before the saved view
    // arrives. Apply it once after scan completion and real column measurement;
    // initialOffset alone is only read when the virtualizer first mounts.
    if (restorePosition === null || !measuredWidth || assets.length !== restorePosition.count)
      return;
    // Density changes invalidate cached estimates. Wait for the render using
    // the new row sizes, so a long saved offset clamps against the final list.
    if (Math.abs(totalSize - Math.ceil(assets.length / columns) * rowHeight) > 1) return;
    const element = parent.current;
    const spacer = element?.firstElementChild;
    if (!element || !spacer) return;
    // The virtualizer can report the final total before its spacer has that
    // layout size. A command then clamps to the previous scan batch's bottom.
    // Observe the actual spacer rather than retiring that restore too early.
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (
          !element.clientHeight ||
          Math.abs(spacer.getBoundingClientRect().height - totalSize) > 1
        )
          return;
        virtual.scrollToOffset(restorePosition.offset);
        onOffsetRestored();
      });
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(spacer);
    observer.observe(element);
    schedule();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [
    restorePosition,
    measuredWidth,
    assets.length,
    columns,
    rowHeight,
    totalSize,
    virtual,
    onOffsetRestored,
  ]);
  useLayoutEffect(() => {
    // Returning from review is a one-shot request. Wait for the real column
    // geometry, then let ordinary scrolling/selection proceed undisturbed.
    const id = revealId;
    if (!id || !measuredWidth) return;
    const index = assets.findIndex((asset) => asset.id === id);
    if (index >= 0) {
      focusAfterMove.current = id;
      virtual.scrollToIndex(Math.floor(index / columns), {
        // An oversized row aligned to its bottom can clip the photo's top.
        align: rowHeight > (parent.current?.clientHeight ?? 0) ? 'start' : 'auto',
      });
    }
    onRevealed();
  }, [assets, columns, measuredWidth, onRevealed, revealId, rowHeight, virtual]);
  useLayoutEffect(() => {
    const anchor = layoutAnchor.current;
    if (!anchor || !measuredWidth || Math.abs(anchor.width - measuredWidth) < 1) return;
    if (Math.abs(totalSize - Math.ceil(assets.length / columns) * rowHeight) > 1) return;
    layoutAnchor.current = null;
    const index = assets.findIndex((asset) => asset.id === anchor.id);
    if (index >= 0) virtual.scrollToOffset(Math.floor(index / columns) * rowHeight - anchor.top);
  }, [layoutAnchor, assets, columns, measuredWidth, rowHeight, totalSize, virtual]);
  return (
    <div
      className="gallery-viewport"
      ref={parent}
      onScroll={({ currentTarget: grid }) => {
        // WebKit exposes positions outside the scroll range during elastic scrolling.
        onOffset(Math.max(0, Math.min(grid.scrollTop, grid.scrollHeight - grid.clientHeight)));
      }}
      aria-label={video ? '视频网格' : '照片网格'}
    >
      <div style={{ height: totalSize, position: 'relative' }}>
        {virtual.getVirtualItems().map((row) => (
          <div
            className="photo-row"
            key={row.key}
            style={{
              transform: `translateY(${row.start}px)`,
              gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`,
            }}
          >
            {assets.slice(row.index * columns, (row.index + 1) * columns).map((asset) => (
              <article
                key={asset.id}
                data-asset-id={asset.id}
                className={`photo-card ${selected.includes(asset.id) ? 'selected' : ''} ${active === asset.id ? 'focused' : ''}`}
              >
                <button
                  className="photo-open"
                  aria-label={`查看 ${asset.name}`}
                  onClick={(e) => onSelect(asset.id, e.metaKey || e.ctrlKey, e.shiftKey)}
                  onDoubleClick={() => onOpen(asset.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation();
                      e.preventDefault();
                      onOpen(asset.id);
                    }
                  }}
                >
                  {video ? <VideoCover asset={asset} /> : <Thumbnail asset={asset} />}
                  {asset.format === 'heic' || asset.format === 'heif' ? (
                    <span className="format-tag">HEIC</span>
                  ) : null}
                </button>
                {video && (
                  <button
                    className="clip-play"
                    aria-label={'播放 ' + asset.name}
                    onClick={() => onOpen(asset.id)}
                  >
                    <Play size={14} />
                  </button>
                )}
                <button
                  className="select-photo"
                  aria-label={`选择 ${asset.name}`}
                  aria-pressed={selected.includes(asset.id)}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect(asset.id, true, false);
                  }}
                >
                  {selected.includes(asset.id) && <Check size={13} />}
                </button>
                <div className="photo-caption">
                  <span title={asset.relative}>
                    {asset.name}
                    {asset.uncertainPair && ' · 配对待核对'}
                    {showTime && <SortTime asset={asset} />}
                  </span>
                  <RatingBadge value={asset.rating} />
                </div>
              </article>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
function PhotoPane({
  asset,
  active,
  viewport,
  onViewport,
  onActivate,
  onFocus,
  detail,
  onRescan,
  onRate,
  disabled,
}: {
  asset: Asset;
  active: boolean;
  viewport: Viewport;
  onViewport: (v: Viewport) => void;
  onActivate: () => void;
  onFocus: () => void;
  detail: boolean;
  onRescan: () => void;
  onRate: (r: Rating) => void;
  disabled: boolean;
}) {
  const ordinary = useMedia(asset, 1600);
  const enlarged = useMedia(asset, 8192, detail && Boolean(ordinary.url));
  const media = detail && enlarged.url ? enlarged : ordinary;
  const action = previewProblem(media.error).action;
  const canvas = useRef<HTMLDivElement>(null);
  const viewportRef = useRef(viewport);
  viewportRef.current = viewport;
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      onActivate();
      const v = viewportRef.current;
      onViewport({ ...v, scale: Math.max(1, Math.min(6, v.scale * Math.exp(-e.deltaY * 0.002))) });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [onViewport, onActivate]);
  const drag = useRef<{ x: number; y: number; view: Viewport } | null>(null);
  return (
    <section
      className={`photo-pane ${active ? 'active-pane' : ''}`}
      aria-label={`比较照片 ${asset.name}`}
      onPointerDown={onActivate}
    >
      <div
        className="pane-canvas"
        ref={canvas}
        onDoubleClick={onFocus}
        onPointerDown={(e) => {
          if (e.button !== 0 || viewport.scale <= 1) return;
          drag.current = { x: e.clientX, y: e.clientY, view: viewport };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const start = drag.current;
          if (!start) return;
          const rect = e.currentTarget.getBoundingClientRect();
          onViewport({
            ...start.view,
            x: Math.max(-2, Math.min(2, start.view.x + (e.clientX - start.x) / rect.width)),
            y: Math.max(-2, Math.min(2, start.view.y + (e.clientY - start.y) / rect.height)),
          });
        }}
        onPointerUp={() => {
          drag.current = null;
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
      >
        {media.error ? (
          <div className="preview-error">
            <ImageOff size={30} />
            <strong>这张照片暂时无法预览</strong>
            <span>{media.error || '图像显示失败，可重试或继续查看其他照片'}</span>
            {action !== 'skip' && (
              <button
                type="button"
                className="secondary"
                onPointerDown={(e) => e.stopPropagation()}
                onDoubleClick={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  if (action === 'rescan') onRescan();
                  else media.retry();
                }}
              >
                {action === 'rescan' ? '重新扫描目录' : '重试预览'}
              </button>
            )}
          </div>
        ) : media.url ? (
          <img
            src={media.url}
            alt={asset.name}
            draggable={false}
            onError={media.displayFailed}
            onLoad={media.displayed}
            style={{
              transform: `translate(${viewport.x * 100}%,${viewport.y * 100}%) scale(${viewport.scale})`,
            }}
          />
        ) : (
          <div className="preview-loading">
            <LoaderCircle className="spin" size={22} />
            <span>正在准备清晰预览</span>
          </div>
        )}
      </div>
      <div className="pane-footer">
        <span className="pane-name">
          {asset.name}
          <small>
            {asset.width && asset.height
              ? `${asset.width} × ${asset.height}`
              : asset.format.toUpperCase()}
            {detail &&
              (enlarged.error
                ? ' · 普通预览（' + enlarged.error + '）'
                : enlarged.url
                  ? ' · 细节预览（最长边 8192px）'
                  : ' · 正在准备细节')}
            {companionLabel(asset) ? ` · ${companionLabel(asset)}` : ''}
          </small>
        </span>
        <RatingButtons value={asset.rating} onRate={onRate} disabled={disabled} />
      </div>
    </section>
  );
}

export function App() {
  const [theme, setTheme] = useState(
    () =>
      localStorage.getItem('moment-grove-theme') ??
      (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'),
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('moment-grove-theme', theme);
  }, [theme]);
  const [sidebarHidden, setSidebarHidden] = useState(
    () => localStorage.getItem('grove-sidebar-hidden') === 'true',
  );
  const layoutAnchor = useRef<GridAnchor | null>(null);
  const moveGridSelection = useRef<MoveGridSelection | null>(null);
  const toggleSidebar = () => {
    const grid = document.querySelector<HTMLElement>('.gallery-viewport');
    layoutAnchor.current = null;
    if (grid) {
      const bounds = grid.getBoundingClientRect();
      const cards = Array.from(grid.querySelectorAll<HTMLElement>('.photo-card')).filter((card) => {
        const rect = card.getBoundingClientRect();
        return rect.bottom > bounds.top && rect.top < bounds.bottom;
      });
      const card = cards.find((item) => item.classList.contains('focused')) ?? cards[0];
      if (card?.dataset.assetId)
        layoutAnchor.current = {
          id: card.dataset.assetId,
          top: card.getBoundingClientRect().top - bounds.top,
          width: grid.clientWidth,
        };
    }
    localStorage.setItem('grove-sidebar-hidden', String(!sidebarHidden));
    setSidebarHidden(!sidebarHidden);
  };
  const [folder, setFolder] = useState<Folder | null>(null);
  const [libraryAssets, setAssets] = useState<Asset[]>([]);
  const [videos, setVideos] = useState<Asset[]>([]);
  const [videoView, setVideoView] = useState(false);
  const [branch, setBranch] = useState('');
  const treeAssets = useMemo(() => [...libraryAssets, ...videos], [libraryAssets, videos]);
  const branchVideos = useMemo(() => photosInBranch(videos, branch), [videos, branch]);
  const branchPhotos = useMemo(
    () => photosInBranch(libraryAssets, branch),
    [libraryAssets, branch],
  );
  const assets = videoView ? branchVideos : branchPhotos;
  const medium = videoView ? '视频' : '照片';
  const unit = videoView ? '段' : '张';
  const playerSession = useRef('');
  useEffect(
    () => () => {
      playerSession.current = '';
      if (native) void bridge.closeVideo().catch(() => {});
    },
    [folder?.id, branch, videoView],
  );
  const otherSelection = useRef<string[]>([]);
  const otherHistory = useRef<History[]>([]);
  const [loading, setLoading] = useState(native);
  const [workspaceReady, setWorkspaceReady] = useState(!native);
  const [workspaceError, setWorkspaceError] = useState('');
  const [gridOffset, setGridOffset] = useState(0);
  const [gridRestorePosition, setGridRestorePosition] = useState<{
    offset: number;
    count: number;
  } | null>(null);
  const clearGridRestore = useCallback(() => setGridRestorePosition(null), []);
  const workspaceWrites = useRef(
    createWorkspaceWriter(({ folderId, view }) => bridge.saveWorkspace(folderId, view)),
  );
  const workspaceRevision = useRef(0);
  const reviewWrite = useRef<{ done: Promise<void>; finish: () => void } | null>(null);
  const reviewWriteError = useRef('');
  const reviewErrorFolder = useRef<number | null>(null);
  const reviewErrorIds = useRef<string[]>([]);
  const [reviewFailure, setReviewFailure] = useState('');
  const [scanning, setScanning] = useState(false);
  const [scanOutcome, setScanOutcome] = useState<'complete' | 'cancelled' | 'failed' | null>(null);
  const [saving, setSaving] = useState(false);
  const [reviewInputHint, setReviewInputHint] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [previewIssues, setPreviewIssues] = useState<Map<string, string>>(() => new Map());
  const reportPreview = useCallback((id: string, size: number, reason: string) => {
    const key = id + '/' + size;
    setPreviewIssues((current) => {
      if ((current.get(key) ?? '') === reason) return current;
      const next = new Map(current);
      if (reason) next.set(key, reason);
      else next.delete(key);
      return next;
    });
  }, []);
  const previewGroups = new Map<string, Set<string>>();
  for (const [key, reason] of previewIssues) {
    const group = previewGroups.get(reason) ?? new Set<string>();
    group.add(key.split('/')[0]);
    previewGroups.set(reason, group);
  }
  const [warnings, setWarnings] = useState<string[]>([]);
  const [scanSummary, setScanSummary] = useState<{ count: number; skipped: SkippedMedia } | null>(
    null,
  );
  const [filter, setFilter] = useState<Filter>('all');
  const [sort, setSort] = useState<Sort>('name');
  const [search, setSearch] = useState('');
  const [size, setSize] = useState(260);
  const [selected, setSelected] = useState<string[]>([]);
  const [selectedOnly, setSelectedOnly] = useState(false);
  const [active, setActive] = useState('');
  const [mode, setMode] = useState<Mode>('grid');
  const [reviewQueue, setReviewQueue] = useState<string[]>([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [detail, setDetail] = useState(false);
  const [linked, setLinked] = useState(true);
  const [linkedViewport, setLinkedViewport] = useState<Viewport>(fit);
  const [viewports, setViewports] = useState<Record<string, Viewport>>({});
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [history, setHistory] = useState<History[]>([]);
  const [help, setHelp] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const guideReturnFocus = useRef<HTMLButtonElement>(null);
  const guideOrigin = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!guideOpen && guideOrigin.current?.isConnected) guideOrigin.current.focus();
  }, [guideOpen]);
  const [backupsOpen, setBackupsOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [relocationOpen, setRelocationOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [trashSelection, setTrashSelection] = useState<Asset[] | null>(null);
  const trashReturnFocus = useRef<HTMLButtonElement>(null);
  useDialogReturn(trashSelection !== null, trashReturnFocus);
  const moveReturnFocus = useRef<HTMLButtonElement>(null);
  useDialogReturn(moveOpen, moveReturnFocus);
  const [watermarkOpen, setWatermarkOpen] = useState(false);
  const watermarkReturnFocus = useRef<HTMLButtonElement>(null);
  useDialogReturn(watermarkOpen, watermarkReturnFocus);
  const [exportOpen, setExportOpen] = useState(false);
  const exportReturnFocus = useRef<HTMLButtonElement>(null);
  useDialogReturn(exportOpen, exportReturnFocus);
  const relocationReturnFocus = useRef<HTMLButtonElement>(null);
  useDialogReturn(relocationOpen, relocationReturnFocus);
  const syncReturnFocus = useRef<HTMLButtonElement>(null);
  useDialogReturn(syncOpen, syncReturnFocus);
  const backupReturnFocus = useRef<HTMLButtonElement>(null);
  useDialogReturn(backupsOpen, backupReturnFocus);
  useEffect(() => {
    if (!help) return;
    const previous = document.activeElement;
    document.querySelector<HTMLButtonElement>('.shortcut-dialog button')?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [help]);
  useEffect(() => {
    if (
      playerSession.current &&
      (exportOpen ||
        watermarkOpen ||
        loading ||
        backupsOpen ||
        relocationOpen ||
        trashSelection !== null)
    ) {
      playerSession.current = '';
      void bridge.closeVideo().catch(() => {});
    }
  }, [exportOpen, watermarkOpen, loading, backupsOpen, relocationOpen, trashSelection]);
  const scanGeneration = useRef(0);
  const scrollOffset = useRef(0);
  const [gridReturnTarget, setGridReturnTarget] = useState<string | null>(null);
  const [returnRequest, setReturnRequest] = useState<{
    id: string;
    queue: string[];
    single: boolean;
  } | null>(null);
  const saveLock = useRef(false);
  const visible = useMemo(
    () =>
      selectedOnly
        ? filterAssets(assets, 'all', '', sort).filter((a) => selected.includes(a.id))
        : filterAssets(assets, filter, search, sort),
    [assets, filter, search, sort, selectedOnly, selected],
  );
  useLayoutEffect(() => {
    if (!returnRequest || saving || mode !== 'grid') return;
    const { id, queue, single } = returnRequest;
    const eligible = new Set(visible.map((asset) => asset.id));
    const target = eligible.has(id)
      ? id
      : single && filter === 'unreviewed'
        ? nextRemaining(queue, id, eligible)
        : '';
    if (single) {
      setActive(target);
      if (!selectedOnly) setSelected(target ? [target] : []);
    }
    setGridReturnTarget(target || null);
    setReturnRequest(null);
  }, [returnRequest, visible, mode, saving, filter, selectedOnly]);
  const orderedSelection = useMemo(
    () => filterAssets(assets, 'all', '', sort).filter((a) => selected.includes(a.id)),
    [assets, selected, sort],
  );
  const hiddenSelected = selected.filter((id) => !visible.some((a) => a.id === id)).length;
  const byId = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);
  const reviewIndex = reviewQueue.indexOf(active);
  const followingReviewId = reviewIndex < 0 ? undefined : reviewQueue[reviewIndex + 1];
  useReviewPrefetch(
    mode === 'review' &&
      !detail &&
      !loading &&
      !scanning &&
      !exportOpen &&
      !watermarkOpen &&
      !moveOpen &&
      trashSelection === null &&
      !relocationOpen &&
      !syncOpen &&
      !backupsOpen
      ? byId.get(followingReviewId ?? '')
      : undefined,
  );
  const unreviewed = assets.filter((a) => a.rating === null).length;

  const snapshot = useRef({
    active,
    mode,
    folder,
    reviewQueue,
    autoAdvance,
    visible,
    filter,
    selectedOnly,
  });
  snapshot.current = {
    active,
    mode,
    folder,
    reviewQueue,
    autoAdvance,
    visible,
    filter,
    selectedOnly,
  };
  const toast = useCallback((message: string) => setNotice(message), []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  const open = async (demo: boolean, provided?: Folder, restored?: ReviewView) => {
    if (saveLock.current || (loading && !restored)) return;
    if (reviewWriteError.current && provided?.id !== reviewErrorFolder.current) {
      toast('请先重新扫描当前文件夹，核对这次评分或撤销的保存结果。');
      return;
    }
    setError('');
    setLoading(true);
    let scanStarted = false;
    try {
      const chosen = provided ?? (demo ? await bridge.demo() : await bridge.chooseFolder());
      if (!chosen) return;
      await bridge.cancel();
      const generation = ++scanGeneration.current;
      const requestedBranch =
        restored?.branch ?? (provided && chosen.id === folder?.id ? branch : '');
      setBranch(requestedBranch);
      playerSession.current = '';
      if (native) void bridge.closeVideo().catch(() => {});
      otherSelection.current = [];
      otherHistory.current = [];
      setVideoView(Boolean(provided && provided.id === folder?.id && videoView && !restored));
      setFolder(chosen);
      setAssets([]);
      setVideos([]);
      setSelected([]);
      setSelectedOnly(false);
      setActive('');
      setHistory([]);
      setReviewInputHint('');
      setMode('grid');
      setDetail(false);
      setFilter('all');
      setSearch('');
      setWarnings([]);
      setPreviewIssues(new Map());
      setScanSummary(null);
      scrollOffset.current = 0;
      setGridOffset(0);
      setGridRestorePosition(null);
      const scanned: Asset[] = [];
      const scannedVideos: Asset[] = [];
      let scanCompleted = false;
      setScanning(true);
      setScanOutcome(null);
      scanStarted = true;
      await bridge.scan(chosen.id, (event) => {
        if (scanGeneration.current !== generation) return;
        if (event.kind === 'videos') {
          scannedVideos.push(...event.items);
          setVideos((current) => [...current, ...event.items]);
        }
        if (event.kind === 'batch') {
          scanned.push(...event.items);
          setAssets((current) => [...current, ...event.items]);
        }
        if (event.kind === 'done') {
          scanCompleted = true;
          setScanning(false);
          setWarnings(event.warnings);
          setScanSummary({
            count: event.count,
            skipped: event.skipped ?? { videos: 0, raw: 0, images: 0 },
          });
          setScanOutcome('complete');
          const showVideos =
            restored?.video ?? (provided && provided.id === folder?.id && videoView);
          const video = Boolean(showVideos || (!scanned.length && scannedVideos.length));
          setVideoView(video);
          let path = requestedBranch;
          if (
            path &&
            !photosInBranch(scanned, path).length &&
            !photosInBranch(scannedVideos, path).length
          ) {
            path = '';
            setBranch('');
          }
          if (restored) {
            const scoped = photosInBranch(video ? scannedVideos : scanned, path);
            const resume = restoreReview(scoped, restored);
            setFilter(restored.filter);
            setSearch(restored.search);
            setSort(restored.sort);
            setActive(resume.active);
            setReviewQueue(resume.queue);
            setMode(video ? 'grid' : resume.mode);
            const count = filterAssets(
              scoped,
              restored.filter,
              restored.search,
              restored.sort,
            ).length;
            const offset = count ? restored.offset : 0;
            scrollOffset.current = offset;
            setGridOffset(offset);
            setGridRestorePosition(resume.mode === 'grid' && count ? { offset, count } : null);
            toast(
              resume.missing
                ? '上次照片已不在当前目录，已恢复照片列表；评分仍保存在资料库。'
                : '已接着上次的位置继续挑选',
            );
          }
        }
        if (event.kind === 'cancelled') {
          scanCompleted = false;
          setScanning(false);
          setScanOutcome('cancelled');
        }
      });
      // A rejected mutation reply may follow a committed transaction. Only a
      // complete, successful reread of that same folder resolves the unknown
      // result; opening the picker, a partial scan or a retry must not do so.
      if (
        scanCompleted &&
        scanGeneration.current === generation &&
        reviewWriteError.current &&
        chosen.id === reviewErrorFolder.current
      ) {
        const loaded = new Set([...scanned, ...scannedVideos].map((asset) => asset.id));
        if (reviewErrorIds.current.every((id) => loaded.has(id))) {
          reviewWriteError.current = '';
          reviewErrorFolder.current = null;
          reviewErrorIds.current = [];
          setReviewFailure('');
          toast('已读取最新评分并清空本次撤销记录。未重复执行评分或撤销。');
        } else {
          setError('此次操作的部分照片未能载入，尚未完成核对；请恢复原文件后重新扫描。');
        }
      }
    } catch (e) {
      setError(String(e));
      setScanning(false);
      if (scanStarted) setScanOutcome('failed');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    let stale = false;
    if (native)
      void (async () => {
        try {
          const saved = await bridge.loadWorkspace();
          if (stale) return;
          if (saved) {
            setTheme(saved.view.theme);
            setSize(saved.view.size);
            setAutoAdvance(saved.view.autoAdvance);
            setSort(saved.view.sort);
            if (saved.folderId !== null) {
              const chosen = await bridge.resumeWorkspace();
              if (stale) return;
              if (chosen) await open(false, chosen, saved.view);
            }
          }
        } catch (e) {
          if (!stale) setError(String(e));
        } finally {
          if (!stale) {
            setLoading(false);
            setWorkspaceReady(true);
          }
        }
      })();
    return () => {
      stale = true;
    };
  }, []);
  useLayoutEffect(() => {
    if (
      !native ||
      !workspaceReady ||
      loading ||
      scanning ||
      saving ||
      !folder ||
      scanOutcome !== 'complete'
    )
      return;
    const checkpoint = {
      folderId: folder.id,
      view: {
        ...(videoView && { video: true }),
        mode: mode === 'review' ? ('review' as const) : ('grid' as const),
        active,
        filter,
        sort,
        search,
        size,
        autoAdvance,
        theme,
        offset: gridOffset,
        branch,
      },
    };
    const ticket = ++workspaceRevision.current;
    void workspaceWrites.current
      .save(checkpoint)
      .then(() => {
        if (ticket !== workspaceRevision.current) return;
        setWorkspaceError('');
      })
      .catch((e) => {
        if (ticket !== workspaceRevision.current) return;
        setWorkspaceError(String(e));
      });
  }, [
    videoView,
    workspaceReady,
    loading,
    scanning,
    saving,
    folder,
    scanOutcome,
    mode,
    active,
    filter,
    sort,
    search,
    size,
    autoAdvance,
    theme,
    gridOffset,
    branch,
  ]);
  // Release a rating/undo only after its resulting React state was committed
  // and the layout effect above queued that exact review checkpoint.
  useLayoutEffect(() => {
    if (!saving && reviewWrite.current) {
      saveLock.current = false;
      reviewWrite.current.finish();
      reviewWrite.current = null;
    }
  });
  const beginReviewWrite = () => {
    let finish!: () => void;
    reviewWrite.current = {
      done: new Promise<void>((resolve) => {
        finish = resolve;
      }),
      finish: () => finish(),
    };
    reviewWriteError.current = '';
    setReviewInputHint('');
    saveLock.current = true;
    setSaving(true);
  };
  const flushReview = async (retry: boolean) => {
    while (reviewWrite.current) await reviewWrite.current.done;
    const failures: string[] = [];
    if (reviewWriteError.current)
      failures.push(
        `评分或撤销结果尚未确认：${reviewWriteError.current}。请返回应用，重新扫描当前文件夹核对；不会自动重复评分或撤销。`,
      );
    try {
      await workspaceWrites.current.flush(retry);
      if (retry && workspaceRevision.current > 0) {
        setWorkspaceError('');
      }
    } catch (e) {
      failures.push(`审片位置未保存：${String(e)}`);
    }
    if (failures.length) throw Error(failures.join('\n'));
  };
  const select = (id: string, extend: boolean, range: boolean) => {
    if (range && active) {
      const start = visible.findIndex((a) => a.id === active);
      const end = visible.findIndex((a) => a.id === id);
      setSelected(
        start < 0
          ? [id]
          : visible.slice(Math.min(start, end), Math.max(start, end) + 1).map((a) => a.id),
      );
    } else if (extend)
      setSelected((current) =>
        current.includes(id) ? current.filter((i) => i !== id) : [...current, id],
      );
    else if (!selectedOnly) setSelected([id]);
    setActive(id);
  };
  const playClips = (id: string, clips = visible.map((a) => a.id)) => {
    const session = crypto.randomUUID();
    playerSession.current = session;
    void bridge
      .playVideos(clips, clips.indexOf(id), session, autoAdvance, (event) => {
        if (playerSession.current !== session) return;
        if (event.action === 'advanceOn' || event.action === 'advanceOff') {
          setAutoAdvance(event.action === 'advanceOn');
          return;
        }
        if (event.action === 'closed') {
          playerSession.current = '';
          if (mode === 'grid') setReturnRequest({ id: event.id, queue: clips, single: true });
          return;
        }
        if (event.action === 'select') {
          setActive(event.id);
          if (mode === 'grid' && !selectedOnly) setSelected([event.id]);
        } else {
          const view = snapshot.current;
          const next =
            mode === 'grid' &&
            view.filter === 'unreviewed' &&
            !view.selectedOnly &&
            event.rating !== null
              ? nextRemaining(clips, event.id, new Set(view.visible.map((asset) => asset.id)))
              : undefined;
          void playerRate.current(event.rating, event.id).then((saved) => {
            if (playerSession.current === session)
              void bridge
                .playerRated(
                  session,
                  event.id,
                  saved ? event.rating : -2,
                  Boolean(saved) && mode !== 'compare',
                  next,
                )
                .catch((e) => setError(String(e)));
          });
        }
      })
      .catch((e) => setError(String(e)));
  };
  const startReview = (id: string) => {
    if (videoView) {
      playClips(id);
      return;
    }
    setReviewQueue(visible.map((a) => a.id));
    setActive(id);
    setMode('review');
    setDetail(false);
    setViewports({});
  };
  const startCompare = () => {
    if (selected.length < 2 || selected.length > 8) return;
    const ids = orderedSelection.map((a) => a.id);
    if (ids.length < 2) {
      toast('请在当前结果中选择至少 2 张照片');
      return;
    }
    setCompareIds(ids);
    setReviewQueue([...new Set([...visible.map((a) => a.id), ...ids])]);
    setActive(ids[0]);
    setMode('compare');
    setDetail(false);
    setLinkedViewport(fit);
    setViewports({});
  };
  const returnToGrid = () => {
    // Do not broaden the live filter to find a photo that just left it.
    setReturnRequest({ id: active, queue: reviewQueue, single: mode === 'review' });
    setMode('grid');
    setDetail(false);
  };
  const move = (delta: -1 | 1) => {
    if (mode === 'grid') {
      moveGridSelection.current?.(delta, 'item');
      return;
    }
    const queue = mode === 'review' ? reviewQueue : compareIds;
    const id = nextId(queue, active || queue[0], delta);
    setActive(id);
    setDetail(false);
    setViewports({});
  };
  const previousCandidate = nextComparisonId(reviewQueue, compareIds, active, -1);
  const followingCandidate = nextComparisonId(reviewQueue, compareIds, active, 1);
  const canReplace = mode === 'compare' && !detail && !scanning && !loading;
  const replaceCandidate = (delta: -1 | 1) => {
    if (mode !== 'compare' || detail || scanning || loading) return;
    const id = nextComparisonId(reviewQueue, compareIds, active, delta);
    if (!id || !byId.has(id)) return;
    const group = compareIds.map((shown) => (shown === active ? id : shown));
    setCompareIds(group);
    setSelected(group);
    setActive(id);
    // Linked zoom intentionally carries the same relative framing to the new
    // candidate; independent panes keep their framing while the new one fits.
    setViewports((current) => ({ ...current, [id]: fit }));
  };
  const rate = async (rating: Rating, explicitId?: string) => {
    if (saveLock.current) {
      setReviewInputHint('刚才的评分未执行：输入时上一笔操作仍在保存。请确认当前项目后重新评分。');
      return;
    }
    if (!folder || scanning || loading || reviewWriteError.current) return;
    const ids = explicitId ? [explicitId] : mode === 'grid' ? selected : [active];
    if (!ids.length || !ids[0]) return;
    beginReviewWrite();
    setError('');
    const before: History = {
      token: '',
      targets: [...ids],
      branch,
      active: explicitId ?? active,
      queue: [...reviewQueue],
      compare: [...compareIds],
      mode,
      selection: explicitId && mode === 'grid' && !selectedOnly ? [explicitId] : [...selected],
      selectedOnly,
      filter,
      search,
      sort,
    };
    const folderId = folder?.id;
    try {
      const batch = await bridge.rate(ids, rating);
      (videoView ? setVideos : setAssets)((current) => applyChanges(current, batch.changes));
      setHistory((current) => [...current, { ...before, token: batch.token }]);
      if (
        mode === 'review' &&
        snapshot.current.autoAdvance &&
        snapshot.current.active === before.active &&
        snapshot.current.mode === 'review' &&
        snapshot.current.folder?.id === folderId
      ) {
        const next =
          filter === 'unreviewed' && !selectedOnly && rating !== null
            ? nextRemaining(before.queue, before.active, new Set(visible.map((asset) => asset.id)))
            : nextId(before.queue, before.active);
        if (next) setActive(next);
        else {
          setActive('');
          setSelected([]);
          setMode('grid');
        }
        setDetail(false);
        setViewports({});
      }
      toast(
        `${ids.length > 1 ? `${ids.length} ${unit}${medium} · ` : ''}${ratingLabel(rating)}${native ? ' · 已保存' : ''}`,
      );
      return true;
    } catch (e) {
      reviewWriteError.current = String(e);
      reviewErrorFolder.current = folderId ?? null;
      reviewErrorIds.current = [...ids];
      setReviewFailure(String(e));
    } finally {
      setSaving(false);
    }
  };
  const playerRate = useRef(rate);
  playerRate.current = rate;
  const undo = async () => {
    if (saveLock.current) {
      setReviewInputHint('刚才的撤销未执行：输入时上一笔操作仍在保存。请保存完成后重新撤销。');
      return;
    }
    const entry = history.at(-1);
    if (!folder || !entry || scanning || loading || reviewWriteError.current) return;
    const folderId = folder.id;
    beginReviewWrite();
    try {
      const batch = await bridge.undo(entry.token);
      (videoView ? setVideos : setAssets)((current) => applyChanges(current, batch.changes));
      setHistory((current) => current.slice(0, -1));
      setBranch(entry.branch);
      setActive(entry.active);
      setReviewQueue(entry.queue);
      setCompareIds(entry.compare);
      const returnedFromReview = mode === 'grid' && entry.mode === 'review';
      setMode(returnedFromReview ? 'grid' : entry.mode);
      setSelected(returnedFromReview && !entry.selectedOnly ? [entry.active] : entry.selection);
      setSelectedOnly(entry.selectedOnly);
      if (entry.mode === 'grid' || returnedFromReview) setGridReturnTarget(entry.active);
      setFilter(entry.filter);
      setSearch(entry.search);
      setSort(entry.sort);
      setDetail(false);
      setViewports({});
      toast('已撤销评分，回到上一' + unit + medium);
    } catch (e) {
      reviewWriteError.current = String(e);
      reviewErrorFolder.current = folderId;
      reviewErrorIds.current = [...entry.targets];
      setReviewFailure(String(e));
    } finally {
      setSaving(false);
    }
  };
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.isComposing || isTyping(e.target)) return;
      if (
        ['Enter', ' '].includes(e.key) &&
        e.target instanceof HTMLElement &&
        e.target.closest('.topbar button, .topbar summary, .statusbar summary')
      )
        return;
      if (
        guideOpen ||
        backupsOpen ||
        syncOpen ||
        relocationOpen ||
        exportOpen ||
        watermarkOpen ||
        moveOpen ||
        trashSelection !== null
      )
        return;
      if (help) {
        if (e.key === 'Escape') setHelp(false);
        if (e.key === 'Tab') {
          e.preventDefault();
          document.querySelector<HTMLButtonElement>('.shortcut-dialog button')?.focus();
        }
        return;
      }
      if (e.key === '?' && !e.metaKey && !e.ctrlKey) {
        e.preventDefault();
        setHelp(true);
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (!e.repeat) void undo();
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (detail) setDetail(false);
        else if (mode !== 'grid') returnToGrid();
        else {
          setSelected([]);
          setSelectedOnly(false);
        }
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a' && mode === 'grid') {
        e.preventDefault();
        setSelected(visible.map((a) => a.id));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[0-5]$/.test(e.key)) {
        e.preventDefault();
        if (!e.repeat) void rate(Number(e.key) as Rating);
      } else if (e.key.toLowerCase() === 'u') {
        e.preventDefault();
        if (!e.repeat) void rate(null);
      } else if ((e.key === '[' || e.key === ']') && mode === 'compare') {
        e.preventDefault();
        replaceCandidate(e.key === ']' ? 1 : -1);
      } else if (
        mode === 'grid' &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
        !e.shiftKey &&
        (e.target === document.body ||
          (e.target instanceof Element && e.target.closest('.gallery-viewport')))
      ) {
        if (moveGridSelection.current?.(e.key === 'ArrowUp' ? -1 : 1, 'row')) e.preventDefault();
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        move(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key.toLowerCase() === 'c' && mode === 'grid') {
        e.preventDefault();
        startCompare();
      } else if (e.key === 'Enter' && mode === 'grid' && active) {
        e.preventDefault();
        startReview(active);
      } else if (e.key === ' ' && videoView && mode === 'compare') {
        e.preventDefault();
        if (!e.repeat) playClips(active, compareIds);
      } else if (e.key === ' ' && mode !== 'grid') {
        e.preventDefault();
        setDetail((current) => !current);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  const switchExport = (watermark: boolean) => {
    setWatermarkOpen(watermark);
    setExportOpen(!watermark);
    requestAnimationFrame(() =>
      document.querySelector<HTMLButtonElement>('.export-tabs [aria-selected="true"]')?.focus(),
    );
  };
  const dispatchCommand = (command: string) => {
    if (
      guideOpen ||
      help ||
      backupsOpen ||
      syncOpen ||
      relocationOpen ||
      exportOpen ||
      watermarkOpen ||
      trashSelection !== null ||
      moveOpen ||
      document.querySelector('dialog[open]')
    )
      return;
    if (videoView && ['move', 'sync'].includes(command)) return;
    if (command === 'help') {
      setHelp(true);
      return;
    }
    if (command === 'guide') {
      setGuideOpen(true);
      return;
    }
    if (command === 'search') {
      returnToGrid();
      requestAnimationFrame(() =>
        document.querySelector<HTMLInputElement>('.search-field input')?.focus(),
      );
      return;
    }
    if (command === 'undo') {
      if (!isTyping(document.activeElement)) void undo();
      return;
    }
    if (loading || scanning || saving || reviewFailure) return;
    if (command === 'open') {
      void open(false);
      return;
    }
    if (command === 'backups') {
      setBackupsOpen(true);
      return;
    }
    if (command === 'relink') {
      setRelocationOpen(true);
      return;
    }
    if (!folder) {
      toast('请先打开媒体文件夹');
      return;
    }
    if (command === 'export') setExportOpen(true);
    if (command === 'watermark') setWatermarkOpen(true);
    if (command === 'sync') setSyncOpen(true);
    if (command === 'move') setMoveOpen(true);
    if (command === 'rescan') void open(false, folder);
  };
  const commandRef = useRef(dispatchCommand);
  commandRef.current = dispatchCommand;
  useEffect(() => {
    if (!native) return;
    let stopped = false;
    let cleanup: (() => void) | undefined;
    void listen<string>('grove-command', (event) => commandRef.current(event.payload))
      .then((unlisten) => {
        const release = () => {
          void Promise.resolve(unlisten()).catch(() => {});
        };
        if (stopped) release();
        else cleanup = release;
      })
      .catch(() => {}); // Screen controls remain usable if native event registration fails.
    return () => {
      stopped = true;
      cleanup?.();
    };
  }, []);
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.isComposing) return;
      const command = (
        { o: 'open', e: event.shiftKey ? 'watermark' : 'export', f: 'search' } as Record<
          string,
          string
        >
      )[event.key.toLowerCase()];
      // Native menu accelerators own these combinations; browser previews use this fallback.
      if (!native && command) {
        event.preventDefault();
        commandRef.current(command);
      }
    };
    window.addEventListener('keydown', keyboard);
    return () => window.removeEventListener('keydown', keyboard);
  }, []);
  const setViewport = useCallback(
    (id: string, v: Viewport) => {
      if (linked && mode === 'compare' && !detail) setLinkedViewport(v);
      else setViewports((current) => ({ ...current, [id]: v }));
    },
    [linked, mode, detail],
  );
  const activeView =
    linked && mode === 'compare' && !detail ? linkedViewport : (viewports[active] ?? fit);
  const changeZoom = (factor: number) =>
    setViewport(active, {
      ...activeView,
      scale: Math.max(1, Math.min(6, activeView.scale * factor)),
    });
  const current = byId.get(active);
  const shown =
    mode === 'compare' && !detail
      ? compareIds.map((id) => byId.get(id)).filter((a): a is Asset => Boolean(a))
      : current
        ? [current]
        : [];
  const canCompare = orderedSelection.length >= 2 && orderedSelection.length <= 8;
  const exportAssets = mode === 'grid' ? (selected.length ? orderedSelection : visible) : shown;
  const exportScope =
    mode === 'grid'
      ? selected.length
        ? `已选${medium}${hiddenSelected ? `（含 ${hiddenSelected} ${unit}隐藏选择）` : ''}`
        : '当前筛选结果'
      : mode === 'compare' && !detail
        ? '这组比较' + medium
        : '当前审片' + medium;
  const isGallery = folder && mode === 'grid';
  const filtered = selectedOnly || Boolean(search) || filter !== 'all';
  const title = selectedOnly
    ? '已选' + medium
    : {
        all: '所有' + medium,
        unreviewed: '未评分',
        picks: '精选' + medium,
        reject: '淘汰' + medium,
        '0': '淘汰' + medium,
        '1': '1 星',
        '2': '2 星',
        '3': '3 星',
        '4': '4 星',
        '5': '5 星',
      }[filter];
  const shell = (
    <div className="app-shell">
      <ExitSaveGuard flushReview={flushReview} />
      <aside
        id="library-sidebar"
        className="sidebar"
        hidden={sidebarHidden}
        inert={
          guideOpen ||
          help ||
          backupsOpen ||
          syncOpen ||
          relocationOpen ||
          exportOpen ||
          watermarkOpen ||
          moveOpen ||
          trashSelection !== null
        }
      >
        <div className="brand">
          <span className="brand-mark">
            <img src="/grove.svg" width="36" height="36" alt="" />
          </span>
          <div>
            Grove
            <ApplicationBadge
              onOpen={(button) => {
                guideOrigin.current = button;
                setGuideOpen(true);
              }}
            />
          </div>
        </div>
        <div className="sidebar-label">资料库</div>
        <nav aria-label="资料库">
          {[true, false].map((video) => {
            const label = video ? '视频' : '照片';
            const items = video ? branchVideos : branchPhotos;
            const expanded = videoView === video;
            const RootIcon = video ? Film : Grid2X2;
            const navigate = (next: Filter) => {
              if (!expanded) {
                const previous = otherSelection.current;
                otherSelection.current = selected;
                setSelected(previous.filter((id) => items.some((a) => a.id === id)));
                setActive('');
                setHistory(otherHistory.current);
                otherHistory.current = history;
                setReviewQueue([]);
                setCompareIds([]);
                setSearch('');
                setGridOffset(0);
                scrollOffset.current = 0;
                setGridReturnTarget(null);
                setGridRestorePosition(null);
                setVideoView(video);
              }
              setSelectedOnly(false);
              setFilter(next);
              setMode('grid');
              setDetail(false);
            };
            return (
              <div key={label}>
                <button
                  className={'nav-item' + (expanded && filter === 'all' ? ' active' : '')}
                  aria-expanded={expanded}
                  disabled={loading || saving}
                  onClick={() => navigate('all')}
                >
                  <RootIcon size={18} />
                  所有{label}
                  <span>{folder ? items.length : '—'}</span>
                </button>
                {expanded &&
                  (
                    [
                      ['unreviewed', '未评分', Circle, unreviewed],
                      [
                        'picks',
                        '精选' + label,
                        Star,
                        items.filter((a) => (a.rating ?? 0) >= 4).length,
                      ],
                      [
                        'reject',
                        '淘汰' + label,
                        CircleSlash,
                        items.filter((a) => a.rating === 0).length,
                      ],
                    ] as const
                  ).map(([value, name, Icon, count]) => (
                    <button
                      key={value}
                      className={
                        'nav-item nav-child' +
                        (filter === value || (value === 'reject' && filter === '0')
                          ? ' active'
                          : '')
                      }
                      disabled={saving}
                      onClick={() => navigate(value)}
                    >
                      <Icon size={15} />
                      {name}
                      <span>{folder ? count : '—'}</span>
                    </button>
                  ))}
              </div>
            );
          })}
        </nav>
        <div className="sidebar-label folder-label">
          文件夹
          <IconButton
            label="打开媒体文件夹"
            disabled={!native || loading || saving || Boolean(reviewFailure)}
            onClick={() => void open(false)}
          >
            <Plus size={14} />
          </IconButton>
        </div>
        {folder ? (
          <FolderNavigation
            key={folder.id}
            name={folder.demo ? '山海之间' : folder.name}
            photos={treeAssets}
            branch={branch}
            disabled={saving || loading || Boolean(reviewFailure)}
            onChoose={(path) => {
              otherSelection.current = [];
              setBranch(path);
              const hasPhotos = photosInBranch(libraryAssets, path).length > 0;
              const hasVideos = photosInBranch(videos, path).length > 0;
              if (
                (videoView && !hasVideos && hasPhotos) ||
                (!videoView && !hasPhotos && hasVideos)
              ) {
                setHistory(otherHistory.current);
                otherHistory.current = history;
                setVideoView(!videoView);
              }
              setMode('grid');
              setFilter('all');
              setSearch('');
              setActive('');
              setSelected([]);
              setSelectedOnly(false);
              setReviewQueue([]);
              setCompareIds([]);
              setDetail(false);
              setGridReturnTarget(null);
              layoutAnchor.current = null;
              scrollOffset.current = 0;
              setGridOffset(0);
              setGridRestorePosition(null);
            }}
          />
        ) : (
          <p className="sidebar-empty">从一个本地文件夹开始</p>
        )}
        <div className="sidebar-bottom">
          <div className="local-badge">
            <ShieldCheck size={15} />
            <span>本地保存 · 评分不改原图</span>
          </div>
          <div className="sidebar-controls">
            <button onClick={() => setHelp(true)}>
              <Keyboard size={16} />
              快捷键
            </button>
            <IconButton
              label="使用说明与资料"
              buttonRef={guideReturnFocus}
              onClick={() => {
                guideOrigin.current = guideReturnFocus.current;
                setGuideOpen(true);
              }}
            >
              <BookOpen size={16} />
            </IconButton>
            <IconButton
              label={theme === 'dark' ? '切换浅色主题' : '切换暗色主题'}
              onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
            </IconButton>
          </div>
        </div>
      </aside>
      <main
        className="main-area"
        inert={
          guideOpen ||
          help ||
          backupsOpen ||
          syncOpen ||
          relocationOpen ||
          exportOpen ||
          watermarkOpen ||
          moveOpen ||
          trashSelection !== null
        }
      >
        <header className="topbar">
          <button
            type="button"
            className="icon-button"
            aria-controls="library-sidebar"
            aria-expanded={!sidebarHidden}
            aria-label={sidebarHidden ? '显示侧栏' : '隐藏侧栏'}
            title={sidebarHidden ? '显示侧栏' : '隐藏侧栏'}
            onClick={toggleSidebar}
          >
            <PanelLeft size={18} />
          </button>
          <div className="breadcrumb">
            <strong title={[folder?.name, branch].filter(Boolean).join(' / ')}>
              {folder ? (folder.demo ? '山海之间' : folder.name) : 'Grove'}
              {branch && ' › ' + branch.split('/').join(' › ')}
            </strong>
            {isGallery && (
              <>
                <ChevronRight size={13} />
                <h1
                  title={
                    filter === 'picks'
                      ? '4–5 星自动归入精选' + medium + '，不额外占用' + medium + '空间。'
                      : undefined
                  }
                >
                  {title}{' '}
                  <span>
                    {visible.length}
                    {filtered && ` / ${assets.length}`}
                  </span>
                </h1>
                {filtered && (
                  <button
                    className="reset-view"
                    onClick={() => {
                      if (!selectedOnly) {
                        setSearch('');
                        setFilter('all');
                      }
                      setSelectedOnly(false);
                    }}
                  >
                    {selectedOnly ? '返回筛选结果' : '清除筛选'}
                  </button>
                )}
              </>
            )}
            {folder?.demo && <span className="demo-tag">生成示例</span>}
          </div>
          {isGallery && (
            <div className="gallery-toolbar">
              <label
                className={`search-field${search ? ' has-query' : ''}`}
                title={'搜索' + medium + '（⌘F）'}
              >
                <Search size={16} />
                <input
                  aria-label={'搜索' + medium}
                  placeholder={'搜索' + medium + '名称…'}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setSelectedOnly(false);
                  }}
                />
                {search && (
                  <button
                    className="icon-button"
                    aria-label="清除搜索"
                    onClick={() => setSearch('')}
                  >
                    <X size={15} />
                  </button>
                )}
              </label>
              <div className="toolbar-right">
                <label className="select-field" title={`评分筛选 · ${title}`}>
                  <SlidersHorizontal size={15} />
                  <select
                    aria-label="评分筛选"
                    value={filter === 'reject' ? '0' : filter}
                    onChange={(e) => {
                      setFilter(e.target.value as Filter);
                      setSelectedOnly(false);
                    }}
                  >
                    <option value="all">全部评分</option>
                    <option value="unreviewed">未评分</option>
                    <option value="picks">4–5 星精选</option>
                    <option value="0">0 · 淘汰候选</option>
                    {[1, 2, 3, 4, 5].map((r) => (
                      <option key={r} value={r}>
                        {r} 星
                      </option>
                    ))}
                  </select>
                </label>
                <label
                  className="select-field"
                  title={`排序方式 · ${{ name: '名称', date: '时间', rating: '评分' }[sort]}`}
                >
                  <ArrowDownWideNarrow size={15} />
                  <select
                    aria-label="排序方式"
                    value={sort}
                    onChange={(e) => setSort(e.target.value as Sort)}
                  >
                    <option value="name">名称</option>
                    <option value="date">时间</option>
                    <option value="rating">评分</option>
                  </select>
                </label>
                <span className="toolbar-divider" />
                <input
                  className="density-slider"
                  aria-label="缩略图大小"
                  type="range"
                  min="200"
                  max="380"
                  value={size}
                  onChange={(e) => setSize(Number(e.target.value))}
                />
              </div>
            </div>
          )}
          <div className="top-actions">
            <button
              className="button subtle"
              aria-label={'导出' + medium + '副本'}
              ref={exportReturnFocus}
              disabled={!folder || loading || scanning || saving || Boolean(reviewFailure)}
              onClick={() => setExportOpen(true)}
            >
              <Copy size={15} />
              导出
            </button>
            <ToolsMenu>
              {!videoView && (
                <IconButton
                  label="安全整理"
                  buttonRef={moveReturnFocus}
                  onClick={() => setMoveOpen(true)}
                  disabled={loading || scanning || saving || Boolean(reviewFailure)}
                >
                  <FolderInput size={17} />
                </IconButton>
              )}
              <IconButton
                label="日期城市水印"
                buttonRef={watermarkReturnFocus}
                onClick={() => setWatermarkOpen(true)}
                disabled={!folder || loading || scanning || saving || Boolean(reviewFailure)}
              >
                <CalendarDays size={17} />
              </IconButton>
              <IconButton
                label="文件夹移动后重新关联…"
                buttonRef={relocationReturnFocus}
                onClick={() => setRelocationOpen(true)}
                disabled={loading || scanning || saving || Boolean(reviewFailure)}
              >
                <Link2 size={17} />
              </IconButton>
              {!videoView && (
                <IconButton
                  label="评分同步"
                  buttonRef={syncReturnFocus}
                  onClick={() => setSyncOpen(true)}
                  disabled={!folder || loading || scanning || saving || Boolean(reviewFailure)}
                >
                  <FileCheck2 size={17} />
                </IconButton>
              )}
              <IconButton
                label="资料库备份"
                buttonRef={backupReturnFocus}
                onClick={() => setBackupsOpen(true)}
                disabled={loading || scanning || saving || Boolean(reviewFailure)}
              >
                <Archive size={17} />
              </IconButton>
              {previewGroups.size > 0 && (
                <div className="preview-issue-summary">
                  <strong>本次浏览发现</strong>
                  {Array.from(previewGroups, ([reason, ids]) => (
                    <div key={reason}>
                      {reason} · {ids.size} 张
                    </div>
                  ))}
                </div>
              )}
            </ToolsMenu>
            <IconButton
              label="撤销评分"
              onClick={() => void undo()}
              disabled={!history.length || saving || scanning || Boolean(reviewFailure)}
            >
              <Undo2 size={17} />
            </IconButton>
            <button
              className="button subtle open-folder"
              aria-label="打开文件夹"
              title="打开文件夹"
              onClick={() => void open(false)}
              disabled={!native || loading || saving || Boolean(reviewFailure)}
            >
              <FolderOpen size={15} />
              <span>打开文件夹</span>
            </button>
            {folder && (
              <IconButton
                label="重新扫描当前文件夹"
                disabled={loading || scanning || saving}
                onClick={() => void open(false, folder)}
              >
                <RotateCcw size={17} />
              </IconButton>
            )}
          </div>
        </header>
        {(error || reviewFailure) && (
          <TaskError
            error={[reviewFailure, error].filter(Boolean).join('\n')}
            hint={
              reviewFailure
                ? '请重新扫描核对。不会重复评分或撤销；重新扫描会回到照片列表并清空本次撤销记录。'
                : undefined
            }
            title={reviewFailure ? '评分保存结果尚未确认，已暂停后续写入' : '未能完成当前操作'}
            action={
              <div className="empty-actions">
                {reviewFailure ? (
                  <button
                    className="button subtle"
                    disabled={!folder || loading || scanning || saving}
                    onClick={() => folder && void open(false, folder)}
                  >
                    重新扫描核对评分
                  </button>
                ) : (
                  <>
                    <button
                      className="button subtle"
                      disabled={!folder || loading || scanning || saving}
                      onClick={() => folder && void open(false, folder)}
                    >
                      重试扫描
                    </button>
                    <button className="button subtle" onClick={() => void open(false)}>
                      重新选择文件夹
                    </button>
                    <button className="button subtle" onClick={() => setError('')}>
                      关闭提示
                    </button>
                  </>
                )}
              </div>
            }
          />
        )}
        {workspaceError && (
          <div className="workspace-warning" role="alert">
            <strong>审片位置未保存，评分独立保存</strong>
            <button
              className="button subtle"
              onClick={() => void flushReview(true).catch(() => {})}
            >
              重试保存位置
            </button>
            <details>
              <summary>详细信息</summary>
              <p>重新打开时可能会回到上次保存的位置。{workspaceError}</p>
            </details>
          </div>
        )}
        {warnings.length > 0 && (
          <details className="warning-banner">
            <summary>有 {warnings.length} 项需要留意</summary>
            {warnings.map((w, i) => (
              <p key={i}>{w}</p>
            ))}
          </details>
        )}
        {!folder ? (
          <section className="welcome">
            <div className="welcome-art" aria-hidden="true">
              <div className="art-card art-one">
                <div className="art-sun" />
                <div className="art-mountain back" />
                <div className="art-mountain front" />
              </div>
              <div className="art-card art-two">
                <div className="art-sun" />
                <div className="art-mountain back" />
                <div className="art-mountain front" />
              </div>
              <div className="art-card art-three">
                <div className="art-sun" />
                <div className="art-mountain back" />
                <div className="art-mountain front" />
              </div>
              <span className="art-star">
                <Star size={15} fill="currentColor" /> 值得珍藏
              </span>
            </div>
            <span className="eyebrow">A LITTLE SPACE FOR YOUR MEMORIES</span>
            <h1>给回忆，一点留白。</h1>
            <p>
              在同一个文件夹里挑选照片和视频。
              <br />
              让每一个值得留下的瞬间，都有自己的位置。
            </p>
            <div className="welcome-actions">
              <button
                className="button primary large"
                disabled={!native || loading}
                onClick={() => void open(false)}
              >
                <FolderOpen size={17} />
                打开媒体文件夹
              </button>
              <button
                className="button subtle large"
                disabled={loading}
                onClick={() => void open(true)}
              >
                {loading ? <LoaderCircle size={16} className="spin" /> : <Sparkles size={16} />}
                体验示例图库
                <ArrowRight size={15} />
              </button>
            </div>
            <div className="welcome-foot">
              <span>
                <ShieldCheck size={14} />
                原始照片始终保持不变
              </span>
              <span>无需导入 · 无需账号</span>
            </div>
          </section>
        ) : mode === 'grid' ? (
          <>
            {filter === 'reject' && !selectedOnly && (
              <div className="reject-actions" aria-label="淘汰候选操作">
                <button
                  className="button subtle"
                  disabled={!visible.length || saving || scanning}
                  onClick={() =>
                    setSelected(visible.filter((a) => a.rating === 0).map((a) => a.id))
                  }
                >
                  全选当前结果
                </button>
                <button
                  className="button subtle trash-trigger"
                  ref={trashReturnFocus}
                  disabled={
                    !native ||
                    folder.demo ||
                    !orderedSelection.length ||
                    hiddenSelected > 0 ||
                    orderedSelection.some((a) => a.rating !== 0) ||
                    saving ||
                    scanning ||
                    Boolean(reviewFailure)
                  }
                  onClick={(e) => {
                    trashReturnFocus.current = e.currentTarget;
                    setTrashSelection(orderedSelection);
                  }}
                >
                  <Trash2 size={16} />
                  移到废纸篓{selected.length ? ` · 已选 ${selected.length} ${unit}` : ''}
                </button>
                <button
                  className="button subtle"
                  disabled={!native || folder.demo || saving || scanning}
                  onClick={(e) => {
                    trashReturnFocus.current = e.currentTarget;
                    setTrashSelection([]);
                  }}
                >
                  操作记录
                </button>
                {hiddenSelected > 0 && <span>请取消隐藏选择，或重新全选当前结果后再处理。</span>}
                {!selected.length && <span>勾选{medium}后可移到系统废纸篓。</span>}
              </div>
            )}
            <div className="gallery-container">
              {visible.length ? (
                <Gallery
                  moveSelectionRef={moveGridSelection}
                  layoutAnchor={layoutAnchor}
                  key={medium + branch}
                  video={videoView}
                  showTime={sort === 'date'}
                  assets={visible}
                  selected={selected}
                  active={active}
                  size={size}
                  initialOffset={scrollOffset.current}
                  restorePosition={gridRestorePosition}
                  onOffsetRestored={clearGridRestore}
                  revealId={gridReturnTarget}
                  onRevealed={() => {
                    setGridReturnTarget(null);
                  }}
                  onOffset={(n) => {
                    scrollOffset.current = n;
                    setGridOffset(n);
                  }}
                  onSelect={select}
                  onOpen={startReview}
                />
              ) : (
                <div className="empty-results">
                  {scanning ? <LoaderCircle size={30} className="spin" /> : <Search size={30} />}
                  <h2>
                    {scanning
                      ? '正在寻找' + medium
                      : scanOutcome === 'failed'
                        ? '扫描未完成'
                        : scanOutcome === 'cancelled'
                          ? '扫描已停止'
                          : assets.length
                            ? '没有符合条件的' + medium
                            : '未找到支持的' + medium}
                  </h2>
                  <p>
                    {scanning
                      ? '第一批' + medium + '准备好后就会出现。'
                      : scanOutcome === 'failed'
                        ? '请查看上方提示，恢复目录后重新扫描；需要授权时请重新打开文件夹。'
                        : scanOutcome === 'cancelled'
                          ? '当前结果可能不完整，可点击右上角重新扫描。'
                          : assets.length
                            ? '可以清除筛选，查看这个文件夹的全部' + medium + '。'
                            : videoView
                              ? '可重新扫描或打开含录像的文件夹。'
                              : '当前支持 JPEG、PNG、WebP、HEIC 和 HEIF。可重新扫描或打开其他文件夹。'}
                  </p>
                  <div className="empty-actions">
                    {assets.length ? (
                      <button
                        className="button subtle"
                        onClick={() => {
                          setSearch('');
                          setFilter('all');
                          setSelectedOnly(false);
                        }}
                      >
                        清除全部筛选
                      </button>
                    ) : (
                      <button className="button subtle" onClick={() => void open(false, folder)}>
                        重试扫描
                      </button>
                    )}
                    <button className="button subtle" onClick={() => void open(false)}>
                      选择其他文件夹
                    </button>
                  </div>
                </div>
              )}
            </div>
            <footer className="statusbar">
              <span>
                {scanning ? (
                  <>
                    <LoaderCircle size={12} className="spin" />
                    扫描中 · 已找到 {videoView ? videos.length : libraryAssets.length} {unit}
                    <button
                      className="cancel-scan"
                      onClick={() => void bridge.cancel().catch((e) => setError(String(e)))}
                    >
                      停止扫描
                    </button>
                  </>
                ) : (
                  <>
                    <span className="status-dot" />
                    {scanOutcome === 'cancelled'
                      ? '扫描已停止 · '
                      : scanOutcome === 'failed'
                        ? '扫描未完成 · '
                        : ''}
                    已评分 {assets.length - unreviewed} / {assets.length}
                    {selected.length ? ` · 已选择 ${selected.length} ${unit}` : ''}
                  </>
                )}
              </span>
              {!videoView &&
                !branch &&
                scanSummary &&
                Object.values(scanSummary.skipped).some((n) => n > 0) && (
                  <details className="scan-details">
                    <summary>
                      {scanSummary.skipped.videos &&
                      !scanSummary.skipped.raw &&
                      !scanSummary.skipped.images
                        ? `随照片管理 ${scanSummary.skipped.videos} 个实况片段`
                        : `已跳过 ${Object.values(scanSummary.skipped).reduce((a, b) => a + b, 0)} 个文件`}
                    </summary>
                    <div className="scan-scope" role="note" aria-label="扫描范围">
                      <p>
                        已载入 {scanSummary.count} 张照片；
                        {[
                          scanSummary.skipped.videos ? `视频 ${scanSummary.skipped.videos} 个` : '',
                          scanSummary.skipped.raw ? `RAW ${scanSummary.skipped.raw} 个` : '',
                          scanSummary.skipped.images
                            ? `不支持的图片 ${scanSummary.skipped.images} 张`
                            : '',
                        ]
                          .filter(Boolean)
                          .join('、')}{' '}
                        未载入。
                      </p>
                      <small>当前只审阅支持的静态照片，跳过的文件保留原位。</small>
                    </div>
                  </details>
                )}
              {!native && <span className="preview-badge">浏览器交互预览 · 评分不存盘</span>}
            </footer>
            {selected.length > 0 && (
              <div className="selection-bar">
                <span className="selection-count">{selected.length}</span>
                <strong>
                  {unit}
                  {medium}已选择
                </strong>
                {hiddenSelected > 0 && (
                  <span className="hidden-selection">
                    {hiddenSelected} {unit}不在当前结果中
                  </span>
                )}
                <button className="button subtle" onClick={() => setSelectedOnly((v) => !v)}>
                  {selectedOnly ? '返回筛选结果' : '查看已选'}
                </button>
                <div className="selection-rating">
                  <RatingButtons
                    value={selected.length === 1 ? (byId.get(selected[0])?.rating ?? null) : null}
                    onRate={(r) => void rate(r)}
                    disabled={saving || scanning || Boolean(reviewFailure)}
                  />
                </div>
                <button className="button primary" onClick={startCompare} disabled={!canCompare}>
                  <Columns2 size={15} />
                  比较{selected.length > 8 ? '（最多 8 ' + unit + '）' : ''}
                  <kbd>C</kbd>
                </button>
                <IconButton
                  label="取消选择"
                  onClick={() => {
                    setSelected([]);
                    setSelectedOnly(false);
                  }}
                >
                  <X size={16} />
                </IconButton>
              </div>
            )}
          </>
        ) : (
          <section className="review-workspace">
            <div className="review-toolbar">
              <button className="button subtle" onClick={returnToGrid}>
                <ArrowLeft size={16} />
                返回{medium}
              </button>
              <span className="view-mode-label">
                {mode === 'compare'
                  ? `${compareIds.length} ${videoView ? '段视频' : '图'}比较`
                  : '专注审片'}
                {!videoView && (
                  <>
                    {' '}
                    ·{' '}
                    <span title="预览统一显示为 SDR；不改变原件或保留 HDR 显示效果">SDR 预览</span>
                  </>
                )}
                {detail ? ' · 细节' : ''}
              </span>
              {!videoView && (
                <div className="review-tools">
                  {mode === 'compare' && (
                    <IconButton
                      label={linked ? '关闭同步缩放' : '开启同步缩放'}
                      active={linked}
                      onClick={() => {
                        setLinked(!linked);
                        setLinkedViewport(fit);
                        setViewports({});
                      }}
                    >
                      <Link2 size={16} />
                    </IconButton>
                  )}
                  <IconButton label="缩小" onClick={() => changeZoom(1 / 1.25)}>
                    <Minus size={15} />
                  </IconButton>
                  <button
                    className="zoom-label"
                    title="恢复适应窗口"
                    onClick={() => setViewport(active, fit)}
                  >
                    {Math.round(activeView.scale * 100)}%
                  </button>
                  <IconButton label="放大" onClick={() => changeZoom(1.25)}>
                    <Plus size={15} />
                  </IconButton>
                  <IconButton label="适应窗口" onClick={() => setViewport(active, fit)}>
                    <RotateCcw size={15} />
                  </IconButton>
                  <IconButton
                    label={detail ? '退出细节查看' : '查看当前照片细节'}
                    active={detail}
                    onClick={() => {
                      setDetail(!detail);
                      setViewports({});
                    }}
                  >
                    <Maximize2 size={16} />
                  </IconButton>
                </div>
              )}
            </div>
            {mode === 'compare' && (
              <div className="compare-replace-bar" role="group" aria-label="连续比较">
                <div className="compare-replace-scope">
                  <span title={byId.get(active)?.relative}>
                    活动{medium} · {byId.get(active)?.name}
                  </span>
                  <small>
                    只替换活动{medium}，其他{medium}保留 · 列表 {reviewQueue.indexOf(active) + 1} /{' '}
                    {reviewQueue.length}
                  </small>
                </div>
                <button
                  className="button subtle"
                  aria-label="上一候选"
                  disabled={!canReplace || !previousCandidate}
                  onClick={() => replaceCandidate(-1)}
                >
                  <ChevronLeft size={14} />
                  上一候选<kbd>[</kbd>
                </button>
                <button
                  className="button subtle"
                  aria-label="下一候选"
                  disabled={!canReplace || !followingCandidate}
                  onClick={() => replaceCandidate(1)}
                >
                  下一候选
                  <ChevronRight size={14} />
                  <kbd>]</kbd>
                </button>
              </div>
            )}
            <div
              className={`comparison-stage ${shown.length === 1 ? 'single-stage' : ''}`}
              style={{
                gridTemplateColumns: `repeat(${shown.length <= 2 ? shown.length : shown.length <= 4 ? 2 : shown.length <= 6 ? 3 : 4},minmax(0,1fr))`,
                gridTemplateRows: `repeat(${shown.length <= 2 ? 1 : 2},minmax(0,1fr))`,
              }}
            >
              {shown.map((asset) =>
                videoView ? (
                  <section
                    key={asset.id}
                    className={'photo-pane' + (active === asset.id ? ' active-pane' : '')}
                    aria-label={'比较视频 ' + asset.name}
                    onFocus={() => setActive(asset.id)}
                    onPointerDown={() => setActive(asset.id)}
                  >
                    <button
                      className="pane-canvas video-compare"
                      onClick={() => playClips(asset.id, compareIds)}
                      aria-label={'播放 ' + asset.name}
                    >
                      <VideoCover asset={asset} />
                    </button>
                    <div className="pane-footer">
                      <span className="pane-name">{asset.name}</span>
                      <RatingButtons
                        value={asset.rating}
                        disabled={saving || scanning}
                        onRate={(r) => void rate(r, asset.id)}
                      />
                    </div>
                  </section>
                ) : (
                  <PhotoPane
                    key={asset.id}
                    asset={asset}
                    active={active === asset.id}
                    viewport={
                      linked && mode === 'compare' && !detail
                        ? linkedViewport
                        : (viewports[asset.id] ?? fit)
                    }
                    onViewport={(v) => setViewport(asset.id, v)}
                    onActivate={() => setActive(asset.id)}
                    onFocus={() => {
                      setActive(asset.id);
                      setDetail((v) => !v);
                      setViewports({});
                    }}
                    onRescan={() => void open(false, folder ?? undefined)}
                    detail={detail}
                    onRate={(r) => void rate(r, asset.id)}
                    disabled={saving || scanning || Boolean(reviewFailure)}
                  />
                ),
              )}
            </div>
            <div className="review-bottom">
              <div className="review-navigation">
                <IconButton
                  label={'上一' + unit}
                  disabled={(mode === 'compare' ? compareIds : reviewQueue).indexOf(active) <= 0}
                  onClick={() => move(-1)}
                >
                  <ChevronLeft size={20} />
                </IconButton>
                <span>
                  {(mode === 'compare' ? compareIds : reviewQueue).indexOf(active) + 1}
                  <small> / {(mode === 'compare' ? compareIds : reviewQueue).length}</small>
                </span>
                <IconButton
                  label={'下一' + unit}
                  disabled={
                    (mode === 'compare' ? compareIds : reviewQueue).indexOf(active) >=
                    (mode === 'compare' ? compareIds : reviewQueue).length - 1
                  }
                  onClick={() => move(1)}
                >
                  <ChevronRight size={20} />
                </IconButton>
              </div>
              <div className="review-hint">
                <kbd>0–5</kbd>评分<kbd>U</kbd>清除<kbd>Space</kbd>
                {videoView ? '播放' : '细节'}
                <kbd>Esc</kbd>返回
              </div>
              {mode === 'review' ? (
                <label className="auto-advance">
                  <input
                    type="checkbox"
                    checked={autoAdvance}
                    onChange={(e) => setAutoAdvance(e.target.checked)}
                  />
                  评分后下一张
                </label>
              ) : (
                <span className="sync-note">
                  {videoView ? '点击封面播放' : linked ? '同步相对缩放与移动' : '各图独立缩放'}
                </span>
              )}
            </div>
          </section>
        )}
        {reviewInputHint && (
          <div className="toast review-input-hint" role="status">
            {reviewInputHint}
          </div>
        )}
        {notice && !reviewInputHint && (
          <div className="toast" role="status">
            <Check size={16} />
            {notice}
          </div>
        )}
        {saving && (
          <div className="save-indicator" role="status">
            <LoaderCircle size={12} className="spin" />
            评分保存中 · 可继续浏览
          </div>
        )}
      </main>
      {trashSelection !== null && folder && (
        <TrashDialog
          video={videoView}
          folder={folder}
          assets={trashSelection}
          onClose={(changed) => {
            setTrashSelection(null);
            if (changed)
              void open(false, folder, {
                video: videoView,
                mode: 'grid',
                active: '',
                filter: 'reject',
                branch,
                sort,
                search,
                size,
                autoAdvance,
                theme,
                offset: 0,
              });
          }}
        />
      )}
      {moveOpen && (
        <MoveDialog
          folder={folder}
          assets={exportAssets}
          scope={exportScope}
          onClose={(source) => {
            setMoveOpen(false);
            if (source) void open(false, source);
          }}
        />
      )}
      {watermarkOpen && folder && (
        <WatermarkDialog
          video={videoView}
          folder={folder}
          assets={exportAssets}
          scope={exportScope}
          onSwitch={() => switchExport(false)}
          onClose={() => setWatermarkOpen(false)}
        />
      )}
      {exportOpen && folder && (
        <ExportDialog
          video={videoView}
          folder={folder}
          assets={exportAssets}
          scope={exportScope}
          onSwitch={() => switchExport(true)}
          onClose={() => setExportOpen(false)}
        />
      )}
      {relocationOpen && (
        <RelocationDialog
          onClose={() => setRelocationOpen(false)}
          onRelinked={(result) => {
            setRelocationOpen(false);
            toast(`已重新关联 ${result.folder.name}，关联前状态已备份。`);
            void open(false, result.folder);
          }}
        />
      )}
      {syncOpen && folder && (
        <SyncDialog
          folder={folder}
          onClose={() => setSyncOpen(false)}
          onAdopted={(batch) => {
            setAssets((current) => applyChanges(current, batch.changes));
            setHistory((current) => [
              ...current,
              {
                token: batch.token,
                branch,
                targets: batch.changes
                  .map((change) => change.id)
                  .filter((id) => libraryAssets.some((a) => a.id === id)),
                active,
                queue: [...reviewQueue],
                compare: [...compareIds],
                mode,
                selection: [...selected],
                selectedOnly,
                filter,
                search,
                sort,
              },
            ]);
          }}
        />
      )}
      {backupsOpen && (
        <BackupDialog
          onClose={() => setBackupsOpen(false)}
          onRestored={(result) => {
            scanGeneration.current += 1;
            setFolder(null);
            setBranch('');
            setAssets([]);
            setVideos([]);
            setSelected([]);
            setActive('');
            setHistory([]);
            setReviewQueue([]);
            setCompareIds([]);
            setMode('grid');
            setDetail(false);
            setFilter('all');
            setSearch('');
            setWarnings([]);
            setError('');
            scrollOffset.current = 0;
            setBackupsOpen(false);
            toast(
              `已恢复 ${result.restored.photos} 条记录，恢复前状态已自动备份。请重新打开照片目录。`,
            );
          }}
        />
      )}
      {guideOpen && <GuideDialog onClose={() => setGuideOpen(false)} />}
      {help && (
        <div className="modal-backdrop" onClick={() => setHelp(false)}>
          <section
            className="shortcut-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="快捷键"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dialog-heading">
              <Keyboard size={22} />
              <h2>快捷键</h2>
              <IconButton label="关闭快捷键" onClick={() => setHelp(false)}>
                <X size={18} />
              </IconButton>
            </div>
            <dl>
              {[
                ['0', '标记为淘汰候选'],
                ['1–5', '为活动' + medium + '或已选' + medium + '评分'],
                ['U', '恢复未评分'],
                ['← / →', '上一' + unit + ' / 下一' + unit],
                ['↑ / ↓', '在网格中选择上一排 / 下一排的素材'],
                ['⌘ / Ctrl + Z', '撤销评分并恢复位置'],
                ['C', '比较已选择的 2–8 ' + unit],
                ['[ / ]', '比较中替换活动' + medium + '，其他保留'],
                ['Enter', videoView ? '播放当前视频' : '进入审片'],
                ['Space', videoView ? '播放器中暂停或继续' : '临时查看细节'],
                ['Esc', '返回上一级'],
              ].map(([key, label]) => (
                <div key={key}>
                  <dt>
                    <kbd>{key}</kbd>
                  </dt>
                  <dd>{label}</dd>
                </div>
              ))}
            </dl>
            <p>网格中可用 ⌘ / Ctrl 多选、Shift 连选。评分不会删除{medium}。</p>
          </section>
        </div>
      )}
    </div>
  );
  return <PreviewReport.Provider value={reportPreview}>{shell}</PreviewReport.Provider>;
}
