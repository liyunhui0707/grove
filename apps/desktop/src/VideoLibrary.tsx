import { useEffect, useState } from 'react';
import { Film } from 'lucide-react';
import { bridge } from './bridge';
import { type Asset } from './domain';
import { createMediaQueue } from './media-queue';

const enqueue = createMediaQueue(3);
export function VideoCover({ asset }: { asset: Asset }) {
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
