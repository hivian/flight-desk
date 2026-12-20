import type { DESK_VIEWS } from '../../../shared/desk-voice.ts';

// The desk's pages, as the top bar and the side rail name them; Hermes brings them to the screen by the same names.
export type View = (typeof DESK_VIEWS)[number];
