// How the desk writes numbers and dates: 1,234.56.
export const LOCALE = 'en-US';

// The texts with a {count}, as written for one. Every other count takes the text as the code writes it.
export const SINGULAR: Record<string, string> = {
  '{count} calls after {sessions} sessions': '{count} call after {sessions} sessions',
  '{count} plans scored': '{count} plan scored',
  '{count} answers from Hermes to read': '{count} answer from Hermes to read',
  '{count} drawings shown': '{count} drawing shown',
  '{count} drawings hidden': '{count} drawing hidden',
  'Hermes has been on the chart for {count} minutes…': 'Hermes has been on the chart for {count} minute…',
  'Hermes has been at it for {count} minutes: longer than usual. Cancel and ask again if nothing comes.': 'Hermes has been at it for {count} minute: longer than usual. Cancel and ask again if nothing comes.',
  '{count} indicators': '{count} indicator',
  'with the {count} previous exchanges': 'with {count} previous exchange',
  '{count} trades': '{count} trade',
  '{count} days': '{count} day',
  '{count} winners': '{count} winner',
  '{count} losers': '{count} loser',
  '{count} trades on a typical day, {max} at most.': '{count} trade on a typical day, {max} at most.',
  '{count} statements imported.': '{count} statement imported.',
  '{count} operations': '{count} operation',
  '{count} lines': '{count} line',
  '{count} sales': '{count} sale',
  '{count} shares': '{count} share',
  '{count} drawings': '{count} drawing',
  'Position: {count} shares.': 'Position: {count} share.',
  '{count} sessions': '{count} session',
  '{count} turns played': '{count} turn played',
  '{count} proposals waiting': '{count} proposal waiting',
  '{count} bars': '{count} bar',
  'On average, {count} sessions per turn.': 'On average, {count} session per turn.',
  '{count} positions': '{count} position',
  'over {count} trades with an R': 'over {count} trade with an R',
  '{count} orders': '{count} order',
  '{count} orders, up to {worst}': '{count} order, up to {worst}',
  '{count} notes from Hermes to read': '{count} note from Hermes to read',
  'Journal, {count} unread notes': 'Journal, {count} unread note',
  '{count} {symbol} shares will be left without a stop.': '{count} {symbol} share will be left without a stop.',
  '{count} sales without a known purchase: securities statement incomplete?': '{count} sale without a known purchase: securities statement incomplete?',
};

// A text with its {names} filled in: a number is written as the desk writes them, a string as given.
export const t = (text: string, params: Record<string, string | number>): string =>
  (params.count === 1 ? (SINGULAR[text] ?? text) : text).replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = params[name];
    return value === undefined ? match : typeof value === 'number' ? value.toLocaleString(LOCALE) : value;
  });
