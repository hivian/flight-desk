import type { ChartAnalysis } from '../../../shared/schemas.ts';

const SEND_TIMEOUT_MS = 5_000;

// The verdict of an analysis as a voice would read it: its first lines, before the first heading, the bold marks gone.
export function spokenVerdict(analysis: ChartAnalysis): string {
  const head = (analysis.answer ?? '').split(/\n##\s/)[0] ?? '';
  return head.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();
}

// An analysis just in, told to Home Assistant on a webhook of one of its automations (HOMEASSISTANT_WEBHOOK_URL): the
// phone reads `message` aloud. Failed analyses are told as well: the trader hears that nothing came.
export function homeAssistantNotifier(url: string) {
  return async (analysis: ChartAnalysis): Promise<void> => {
    const spoken = spokenVerdict(analysis);
    const body = JSON.stringify({ event: 'analysis', status: analysis.status, symbol: analysis.symbol, period: analysis.period, kind: analysis.kind, bias: analysis.bias, spoken, message: `${analysis.symbol} : ${spoken}` });
    const response = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(SEND_TIMEOUT_MS) });
    if (!response.ok) throw new Error(`Home Assistant a répondu ${response.status}`);
  };
}
