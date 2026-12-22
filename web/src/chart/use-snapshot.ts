import { useState, type RefObject } from 'react';
import { t } from '../../../shared/i18n.ts';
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
    if (!current || !image) return tell({ text: t('Capture impossible : le graphique n’est pas prêt.'), tone: 'critical' });
    setShot({ image, name: current.name() });
  };
  const copyShot = (taken: Shot) =>
    copyImage(taken.image).then(
      () => {
        setShot(null);
        tell({ text: t('Image du graphique copiée.'), tone: 'good' });
      },
      () => tell({ text: t('Copie refusée par le navigateur : télécharge l’image.'), tone: 'critical' }),
    );
  return { shot, setShot, takeSnapshot, copyShot };
}
