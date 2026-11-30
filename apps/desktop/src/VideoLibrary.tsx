import { useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Film, FolderOpen, Play } from 'lucide-react';
import { bridge } from './bridge';
import {
  filterAssets,
  isTyping,
  ratingLabel,
  type Asset,
  type Batch,
  type Filter,
  type Folder,
  type Rating,
} from './domain';
import { createMediaQueue } from './media-queue';
import { ExportDialog } from './ExportDialog';

const enqueue = createMediaQueue(3);
function VideoCover({ asset }: { asset: Asset }) {
  const [card, setCard] = useState<Awaited<ReturnType<typeof bridge.videoCard>> | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    setCard(null);
    void enqueue(controller.signal, async () => {
      const result = await bridge.videoCard(asset.id);
      if (!controller.signal.aborted) setCard(result);
    });
    return () => controller.abort();
  }, [asset.id, asset.modified, asset.bytes]);
  const seconds = Math.floor(card?.seconds ?? 0);
  return (
    <span className="video-cover">
      {card?.poster ? <img src={card.poster} alt="" /> : <Film size={30} />}
      <small>
        {seconds || card?.poster
          ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0')
          : '—'}
      </small>
    </span>
  );
}

export function VideoLibrary({
  folder,
  assets,
  active,
  locked,
  onChanges,
  onWriteStart,
  onWriteEnd,
}: {
  folder: Folder;
  assets: Asset[];
  active: boolean;
  locked: boolean;
  onChanges: (batch: Batch) => void;
  onWriteStart: () => void;
  onWriteEnd: () => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [history, setHistory] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const write = useRef(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState('');
  const [columns, setColumns] = useState(3);
  const scroll = useRef<HTMLDivElement>(null);
  const visible = useMemo(() => filterAssets(assets, filter, '', 'name'), [assets, filter]);
  const selection = useMemo(() => {
    const ids = new Set(selected);
    return visible.filter((a) => ids.has(a.id));
  }, [visible, selected]);
  const rows = useVirtualizer({
    count: Math.ceil(visible.length / columns),
    getScrollElement: () => scroll.current,
    estimateSize: () => 206,
    overscan: 1,
  });
  useEffect(() => {
    if (!active) return;
    const element = scroll.current;
    if (!element) return;
    const observer = new ResizeObserver(() =>
      setColumns(Math.max(1, Math.floor(element.clientWidth / 218))),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      void bridge.closeVideo().catch(() => {});
    };
  }, [active]);
  const toggle = (id: string) =>
    setSelected((ids) => (ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id]));
  const play = (index: number) =>
    void bridge
      .playVideos(
        visible.map((a) => a.id),
        index,
      )
      .catch((e) => setError(String(e)));
  const rate = async (value: Rating | 'undo') => {
    if (write.current || locked || (value === 'undo' ? !history.length : !selection.length)) return;
    write.current = true;
    onWriteStart();
    setBusy(true);
    setError('');
    try {
      const batch =
        value === 'undo'
          ? await bridge.undo(history[history.length - 1])
          : await bridge.rate(
              selection.map((a) => a.id),
              value,
            );
      onChanges(batch);
      setHistory((old) => (value === 'undo' ? old.slice(0, -1) : [...old, batch.token]));
    } catch (e) {
      setError(String(e));
    } finally {
      write.current = false;
      onWriteEnd();
      setBusy(false);
    }
  };
  useEffect(() => {
    if (!active || locked || exporting) return;
    const key = (e: KeyboardEvent) => {
      if (
        e.isComposing ||
        e.repeat ||
        isTyping(e.target) ||
        document.querySelector('[role="dialog"],dialog[open]')
      )
        return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelected(visible.map((a) => a.id));
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void rate('undo');
      } else if (!e.metaKey && !e.ctrlKey && !e.altKey && /^[0-5]$/.test(e.key)) {
        e.preventDefault();
        void rate(Number(e.key) as Rating);
      }
    };
    const command = (event: Event) => {
      if (document.querySelector('[role="dialog"],dialog[open]')) return;
      if ((event as CustomEvent).detail === 'undo') void rate('undo');
      else setExporting(true);
    };
    window.addEventListener('keydown', key);
    window.addEventListener('grove-video-command', command);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('grove-video-command', command);
    };
  });
  return (
    <section hidden={!active} className="video-library" aria-label="视频资料库">
      <header className="video-tools">
        <h1>
          视频 <small>{visible.length}</small>
        </h1>
        <select
          aria-label="筛选视频评分"
          value={filter}
          onChange={(e) => {
            setFilter(e.target.value as Filter);
            setSelected([]);
          }}
        >
          {Object.entries({
            all: '全部评分',
            unreviewed: '未评分',
            picks: '精选视频',
            reject: '淘汰候选',
            1: '1 星',
            2: '2 星',
            3: '3 星',
            4: '4 星',
            5: '5 星',
          }).map(([key, title]) => (
            <option key={key} value={key}>
              {title}
            </option>
          ))}
        </select>
        <button
          className="button subtle"
          onClick={() =>
            setSelected(selection.length === visible.length ? [] : visible.map((a) => a.id))
          }
        >
          {visible.length > 0 && selection.length === visible.length ? '取消全选' : '全选'}
        </button>
        <select
          aria-label="给所选视频评分"
          value=""
          disabled={busy || locked || !selection.length}
          onChange={(e) =>
            void rate(e.target.value === 'clear' ? null : (Number(e.target.value) as Rating))
          }
        >
          <option value="" disabled>
            评分{selection.length ? ' · ' + selection.length : ''}
          </option>
          {[0, 1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {ratingLabel(n as Rating)}
            </option>
          ))}
          <option value="clear">恢复未评分</option>
        </select>
        <button
          className="button subtle"
          disabled={busy || locked || !history.length}
          onClick={() => void rate('undo')}
        >
          撤销评分
        </button>
        <button
          className="button primary"
          disabled={busy || locked}
          onClick={() => setExporting(true)}
        >
          导出视频
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      <div ref={scroll} className="video-scroll">
        {visible.length === 0 ? (
          <p className="sidebar-empty">
            {locked
              ? '正在读取目录…'
              : filter === 'all'
                ? '此文件夹没有独立录像'
                : '没有符合此评分的视频'}
          </p>
        ) : (
          <div style={{ height: rows.getTotalSize(), position: 'relative' }}>
            {active &&
              rows.getVirtualItems().map((row) => (
                <div
                  key={row.key}
                  className="video-row"
                  style={{
                    transform: 'translateY(' + row.start + 'px)',
                    gridTemplateColumns: 'repeat(' + columns + ',minmax(0,1fr))',
                  }}
                >
                  {visible.slice(row.index * columns, (row.index + 1) * columns).map((asset, i) => (
                    <article className="video-tile" key={asset.id}>
                      <button
                        className="video-play"
                        aria-label={'播放 ' + asset.name}
                        onClick={() => play(row.index * columns + i)}
                      >
                        <VideoCover asset={asset} />
                        <Play size={18} />
                      </button>
                      <div>
                        <label title={asset.relative}>
                          <input
                            type="checkbox"
                            checked={selected.includes(asset.id)}
                            onChange={() => toggle(asset.id)}
                          />
                          {asset.name}
                        </label>
                        <button
                          className="icon-button"
                          title="在 Finder 中显示"
                          aria-label={'在 Finder 中显示 ' + asset.name}
                          onClick={() =>
                            void bridge.revealVideo(asset.id).catch((e) => setError(String(e)))
                          }
                        >
                          <FolderOpen size={15} />
                        </button>
                      </div>
                      <small>
                        {ratingLabel(asset.rating)}
                        {asset.uncertainPair ? ' · 配对待核对' : ''}
                      </small>
                    </article>
                  ))}
                </div>
              ))}
          </div>
        )}
      </div>
      {exporting && active && (
        <ExportDialog
          video
          folder={folder}
          assets={selection.length ? selection : visible}
          scope={selection.length ? '所选录像' : '当前筛选结果'}
          onClose={() => setExporting(false)}
          onSwitch={() => {}}
        />
      )}
    </section>
  );
}
