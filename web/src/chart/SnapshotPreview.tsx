import { t } from '../../../shared/i18n.ts';
import { useEffect, useMemo } from 'react';
import { Dialog } from '../ui.tsx';

export type Shot = { image: Blob; name: string };

// The chart's image, seen before it leaves: downloaded under its name, or copied for pasting elsewhere.
export function SnapshotPreview({ shot, onDownload, onCopy, onClose }: { shot: Shot | null; onDownload: () => void; onCopy: () => void; onClose: () => void }) {
  const url = useMemo(() => (shot ? URL.createObjectURL(shot.image) : null), [shot]);
  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);
  return (
    <Dialog open={shot !== null} label={t('Capture du graphique')} onClose={onClose} className="mt-[6vh] w-[min(1100px,calc(100vw-32px))]">
      {shot && url && (
        <div className="grid gap-3 p-4">
          <h2 className="font-bold">{t('Capture du graphique')}</h2>
          <img src={url} alt={t('Graphique, {name}', { name: shot.name })} className="mx-auto max-h-[68vh] max-w-full rounded-control border border-rule" />
          <div className="flex flex-wrap items-center justify-end gap-2 max-desk:*:flex-1">
            <span className="mr-auto truncate max-desk:hidden text-2xs text-muted">{shot.name}</span>
            <button type="button" onClick={onClose} className="btn btn-secondary">
              {t('Fermer')}
            </button>
            <button type="button" onClick={onCopy} className="btn btn-secondary">
              {t('Copier')}
            </button>
            <button type="button" autoFocus onClick={onDownload} className="btn btn-primary">
              {t('Télécharger')}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
