import { useState } from 'react';
import { toolLabel } from './ToolRail.tsx';
import { t } from '../../../shared/text.ts';

// The look on screen kept as the one every new drawing of the tool takes, as TradingView's "Save as default": said
// once done, with the tool's name.
export function SaveAsDefault({ tool, onSave }: { tool: string | null; onSave: () => void }) {
  const [saved, setSaved] = useState(false);
  if (!tool) return null;
  return saved ? (
    <span role="status" className="text-2xs text-ink-2">
      {t('Style saved for the next “{tool}” drawings.', { tool: toolLabel(tool) })}
    </span>
  ) : (
    <button
      type="button"
      onClick={() => {
        onSave();
        setSaved(true);
      }}
      title={t('The next “{tool}” drawings will take this style.', { tool: toolLabel(tool) })}
      className="btn btn-secondary btn-sm"
    >
      Save as default
    </button>
  );
}

// The foot of a drawing's settings: its look kept as the tool's default, cancel, and the form's confirm.
export function SettingsFooter({ look, tool, onSaveDefault, onCancel }: { look: unknown; tool: string | null; onSaveDefault: () => void; onCancel: () => void }) {
  return (
    <div className="flex items-center justify-end gap-2 border-t border-rule pt-3">
      <span className="mr-auto">
        <SaveAsDefault key={JSON.stringify(look)} tool={tool} onSave={onSaveDefault} />
      </span>
      <button type="button" onClick={onCancel} className="btn btn-secondary">
        Cancel
      </button>
      <button type="submit" className="btn btn-primary">
        OK
      </button>
    </div>
  );
}
