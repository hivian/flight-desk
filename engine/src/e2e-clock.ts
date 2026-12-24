import { shiftDate } from './browser-fixtures.ts';

// Every browser test runs at one moment, a Monday with New York open. Their market is drawn from the hour, and past the
// close its last price leaves the chart's: on 24 Dec. 2026, from 21:08 to 21:15, six orders were refused, and rightly.
// A minute past the half hour: the Simulation's prices, 15 minutes old, are then clear of the edge between two candles.
const E2E_MOMENT = Date.UTC(2026, 10, 2, 15, 31);
shiftDate(E2E_MOMENT - Date.now());
