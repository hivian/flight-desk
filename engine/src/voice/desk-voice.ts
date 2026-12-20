import type { DeskCommand, VoiceEvent } from '../../../shared/desk-voice.ts';
import type { ChartView } from '../../../shared/schemas.ts';

// The page talking with Hermes, while one of its turns runs: the words heard are shown on it, and what Hermes does on
// the desk meanwhile reaches that page alone, by its session. Out of a turn (another tab, Hermes called from Discord)
// a command changes nothing on any screen. What that page shows (its chart, as sent with the words) is what Hermes reads
// with get_screen.
export function createDeskVoice(push: (event: VoiceEvent) => void) {
  let talking: string | null = null;
  let view: ChartView | null = null;
  return {
    begin(session: string, heard: string, shown: ChartView | null = null) {
      talking = session;
      view = shown;
      push({ kind: 'heard', session, text: heard });
    },
    end(session: string) {
      if (talking !== session) return;
      talking = null;
      view = null;
    },
    talking: () => talking !== null,
    screen: (): ChartView | null => view,
    // False when no page talks: the command went nowhere.
    command(command: DeskCommand, text: string): boolean {
      if (talking === null) return false;
      push({ kind: 'command', session: talking, command, text });
      return true;
    },
    // What Hermes did through the desk's other tools (an alert posed, a level drawn, an analysis asked), told to the page.
    did(text: string, open?: 'journal') {
      if (talking !== null) push({ kind: 'done', session: talking, text, ...(open ? { open } : {}) });
    },
  };
}
export type DeskVoice = ReturnType<typeof createDeskVoice>;
