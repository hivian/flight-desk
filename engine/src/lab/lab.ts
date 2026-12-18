import type { Harvester } from './harvest.ts';
import type { LabStore } from './lab-store.ts';
import type { Player } from './player.ts';

// The lab as the desk holds it: its store, its player (the runs' clock) and its harvester (the bars from the broker).
export type Lab = { store: LabStore; player: Player; harvester: Harvester };
