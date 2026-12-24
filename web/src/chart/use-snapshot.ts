import { useState, type RefObject } from 'react';
import type { FootNotice } from '../../../shared/notices.ts';
import { copyImage, type Snapshot } from './snapshot.ts';
import type { Shot } from './SnapshotPreview.tsx';

// The chart as an image, from the top bar's camera or Alt+S: shown first, then saved or copied for pasting elsewhere.
// `tell`: the foot of the screen, for a chart not ready, a copy refused, or done.
export function useSnapshot(camera: RefObject<Snapshot | null>, tell: (notice: FootNotice) => void) {
  const [shot, setShot] = useState<Shot | null>(null);
  const takeSnapshot = async () => {
    const current = camera.current;
    const image = await current?.take().catch(() => null);
    if (!current || !image) return tell({ text: 'Snapshot impossible: the chart is not ready.', tone: 'critical' });
    setShot({ image, name: current.name() });
  };
  const copyShot = (taken: Shot) =>
    copyImage(taken.image).then(
      () => {
        setShot(null);
        tell({ text: 'Chart image copied.', tone: 'good' });
      },
      () => tell({ text: 'Copy refused by the browser: download the image.', tone: 'critical' }),
    );
  return { shot, setShot, takeSnapshot, copyShot };
}
