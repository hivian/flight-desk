import type { DeskCommand, VoiceEvent } from '../../../shared/desk-voice.ts';

// The page talking with Hermes, while one of its turns runs: the words heard are shown on it, and what Hermes does on
// the desk meanwhile reaches that page alone, by its session. Out of a turn (another tab, Hermes called from Discord)
// a command changes nothing on any screen.
export function createDeskVoice(push: (event: VoiceEvent) => void) {
  let talking: string | null = null;
  return {
    begin(session: string, heard: string) {
      talking = session;
      push({ kind: 'heard', session, text: heard });
    },
    end(session: string) {
      if (talking === session) talking = null;
    },
    talking: () => talking !== null,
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
