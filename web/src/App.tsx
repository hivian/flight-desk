import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { newsSymbols } from '../../shared/news-rules.ts';
import { DEFAULT_RISK_PCT, measuredPlan, sizePlan, sizingFor, tickRule } from '../../shared/risk.ts';
import { byLength, isPreset } from '../../shared/periods.ts';
import { chartOnly, DEFAULT_CURRENCY, isCryptoSymbol, type Company, type Side, type OrderType, type Drawing, type ChartAnalysis, type CoachingNote, type Period, type NoticeTarget } from '../../shared/schemas.ts';
import { actionOf, closesPosition } from '../../shared/orders.ts';
import { API } from '../../shared/api.ts';
import type { FootNotice } from '../../shared/notices.ts';
import { usePriceAlerts } from './use-price-alerts.ts';
import { downloadImage, type Snapshot } from './chart/snapshot.ts';
import { SnapshotPreview } from './chart/SnapshotPreview.tsx';
import { errorText, postJson, showList } from './api.ts';
import { AnalysisView } from './analysis/AnalysisView.tsx';
import { Caution } from './shell/Caution.tsx';
import type { Span } from './chart/price-axis.ts';
import { Chart } from './chart/Chart.tsx';
import { parseChartPrefs, useChartPrefs } from './chart/chart-prefs.ts';
import { useLayouts, type Layout } from './shell/layouts.ts';
import { useIndicatorPrefs } from './chart/use-indicator-prefs.ts';
import { ASIDE_WIDTH, ASIDES, parseLayoutPage, useLayoutPrefs, type Aside } from './shell/layout-prefs.ts';
import { LimitsView } from './limits/LimitsView.tsx';
import { NewsPanel, NewsTabLabel, useNews } from './news/NewsPanel.tsx';
import { SettingsView } from './settings/SettingsView.tsx';
import { LabView } from './lab/LabView.tsx';
import { JournalView, sectionOf, type JournalFilter } from './journal/JournalView.tsx';
import { useJournalRead } from './journal/use-journal-read.ts';
import { Ticket } from './ticket/Ticket.tsx';
import { useSimpleOrder } from './ticket/use-simple-order.ts';
import { isSimple, useOrderSubmission } from './ticket/use-order-submission.ts';
import { usePlan, type PlanState } from './ticket/use-plan.ts';
import { IndicatorSettings } from './topbar/IndicatorSettings.tsx';
import { SymbolSearch } from './topbar/SymbolSearch.tsx';
import { ChartTools } from './topbar/ChartTools.tsx';
import { usePullOpen } from './ticket/use-pull-open.ts';
import { PeriodPicker } from './topbar/PeriodPicker.tsx';
import { TopBar } from './topbar/TopBar.tsx';
import { OnboardingSteps } from './shell/Onboarding.tsx';
import { OPEN_SETTINGS } from './shell/open-settings.ts';
import type { View } from './shell/views.ts';
import { TradesView } from './trades/TradesView.tsx';
import { BOOK, inBook, ViewNav, type Front } from './shell/ViewNav.tsx';
import { Cross, Dialog, Segmented } from './ui.tsx';
import { linkProblem, useAccount, useEngineData, useEngineSetup } from './use-engine.ts';
import { useQuotes, useWatchlists } from './watchlist/use-watchlists.ts';
import { WatchlistPanel } from './watchlist/WatchlistPanel.tsx';
import { AnalysesPanel, AnalysisBanner, BIAS_LABEL, HermesBubble, HermesWindow } from './analyses/AnalysesPanel.tsx';
import { MantraGate } from './shell/MantraGate.tsx';
import { useTrades } from './trades/use-trades.ts';
import { DATE_TIME, formatPrice } from './format.ts';
import { useHermesDesk } from './analyses/use-hermes-desk.ts';
import { AlertStack } from './shell/AlertStack.tsx';
import { useNoticeTarget } from './shell/use-notice-target.ts';
import type { Held } from './now/now.ts';
import { NowView } from './now/NowView.tsx';
import { usePhone } from './shell/use-phone.ts';
import { useFootNotice } from './shell/use-foot-notice.ts';
import { useSnapshot } from './chart/use-snapshot.ts';
import type { AnalysisBridge } from './chart/Chart.tsx';
import { ObjectsPanel } from './chart/ObjectsPanel.tsx';
import { useUndo } from './chart/use-undo.ts';
import { useDrawingSets } from './chart/use-drawing-sets.ts';
import { t } from '../../shared/text.ts';
import { useIncognito } from './incognito.ts';
import { useHermesPrefs, useVoiceInstalled } from './settings/hermes-prefs.ts';
import { usePageCommands, useVoice, useVoiceKeys } from './voice/use-voice.ts';
import { useFullScreenKey } from './shell/use-full-screen-key.ts';
import type { DeskCommand } from '../../shared/desk-voice.ts';
import { isIndicatorName, shownIndicators, type IndicatorName } from './chart/indicator-catalog.ts';
import { VoiceBar, VoiceButton } from './voice/VoiceBar.tsx';

const NO_POSITIONS: never[] = [];
const NO_INDICATORS: never[] = [];
// The heights a phone's chart and ticket keep at their foot, in pixels: Chart.tsx's two rows, SendBar with its notice.
const CHART_DOCK = 109;
const FULL_DOCK = 49;
const SEND_DOCK = 64;
// How long the ticket stays lit when an order is prepared in it by voice.
const VOICE_GLOW_MS = 2_400;
const ASIDE_LABEL: Record<Exclude<Aside, 'news'>, string> = { watchlist: 'Watchlists', objects: 'Objects' };
// How a plan is sized and sent, until the trader sets it.
type PlanTerms = { riskPct: number; orderType: OrderType };
const NEW_TERMS: PlanTerms = { riskPct: DEFAULT_RISK_PCT, orderType: 'MKT' };
type Search = { query: string; mode: 'open' | 'add' };

// The foot notice's border tells its kind: a fill or an order sent, a stop hit or a refusal, a price alert reached.
const FOOT_BORDER: Record<FootNotice['tone'], string> = { good: 'border-good', critical: 'border-critical', warning: 'border-warning' };

export function App() {
  const { account, engineReachable } = useAccount();
  const { instruments, updateInstruments, limitConfig, replaceLimits, error } = useEngineSetup(account?.positions ?? NO_POSITIONS);
  const submission = useOrderSubmission();
  const locked = submission.busy;
  // An order left unconfirmed by a reload comes back on its own chart, with its plan, ready to be resent.
  const unknown = submission.status.kind === 'unknown' ? submission.status.request : null;
  const pending = unknown && !isSimple(unknown) ? unknown : null;
  const [prefs, setPrefs] = useChartPrefs();
  const [layout, setLayout] = useLayoutPrefs();
  // The amounts hidden or shown: the whole page drawn again, every money figure reading the mask or not.
  const incognito = useIncognito();
  const layouts = useLayouts();
  // The stock on screen, kept across reloads; an order of unknown fate brings its own first.
  const [symbol, setSymbol] = useState<string | null>(unknown?.symbol ?? layout.symbol);
  const indicatorPrefs = useIndicatorPrefs(prefs, setPrefs);
  // The stock on screen: the one picked, else the first followed.
  const shown = (instruments.find((i) => i.symbol === symbol) ?? instruments[0])?.symbol ?? null;
  const phone = usePhone();
  const pendingPlan = pending && { symbol: pending.symbol, plan: { side: pending.side, entry: pending.entry, stop: pending.stop, target: pending.target, shares: pending.qty } };
  const sending = submission.status.kind === 'sending' || submission.status.kind === 'unknown' ? submission.status.request.symbol : null;
  // A window made as narrow as a phone keeps its desk's plans aside, whatever the phone's do.
  const deskPlan = usePlan(shown, phone ? null : pendingPlan, sending);
  const thumbPlan = usePlan(shown, pendingPlan, sending, false);
  const plan = phone ? thumbPlan : deskPlan;
  // Read from the chart when a plan is posed.
  const visiblePrices = useRef<() => Span | null>(() => null);
  const snapshot = useRef<Snapshot | null>(null);
  // The trade tool on the chart: the desk's stands on each stock it was posed on until it is taken off; a phone's lasts
  // its order, on its stock alone.
  const [phonePlan, setPhonePlan] = useState(pending?.symbol ?? null);
  const planShown = phone ? phonePlan !== null && phonePlan === shown : plan.plan !== null;
  const undoable = useUndo(shown ?? '');
  // The one way off, for its key, the left bar, the ticket's box and its closing, or an order asked for alone: its levels
  // go with it, back on Cmd+Z. Left alone while its order is sending. A phone only puts it out of sight.
  const takeOffPlan = (of = shown) => {
    if (phone) return setPhonePlan(null);
    if (of === null || !plan.of(of)) return;
    const undo = planUndo(of);
    if (plan.restore(of, null)) undoable(undo, of);
  };
  // The stocks whose trade tool came from the ticket's box: closing the ticket on one takes its tool off.
  const ticketDrew = useRef(new Set<string>());
  const analysisBridge = useRef<AnalysisBridge | null>(null);
  const [{ voice: voiceWanted, voiceEnd, draws: hermesDraws }] = useHermesPrefs();
  const voiceInstalled = useVoiceInstalled();
  const [quote, setQuote] = useState<{ symbol: string; price: number } | null>(null);
  // Each stock's own risk and order type, the same for the chart's box and the ticket: a trade posed on one leaves the
  // order prepared on another as it is.
  const [terms, setTerms] = useState<Record<string, PlanTerms>>({});
  // A phone's kept apart, as its plans are; Hermes' reasons below too.
  const planKey = (of: string) => (phone ? `phone:${of}` : of);
  const termsOf = (of: string) => terms[planKey(of)] ?? NEW_TERMS;
  const { riskPct, orderType: planOrderType } = termsOf(shown ?? '');
  const changeTerms = (change: Partial<PlanTerms>, of = shown) => {
    if (of !== null) setTerms((current) => ({ ...current, [planKey(of)]: { ...NEW_TERMS, ...current[planKey(of)], ...change } }));
  };
  const [view, setShownView] = useState<View>('chart');
  // On a phone, one thing at a time: what stands in the chart's place, "Now" first, or the lists' column when
  // asked for (Hermes' page is his window, open); gone once anything else is brought up. On the desk the chart and the
  // column are always there.
  const [front, setFront] = useState<'now' | 'lists' | null>(unknown === null ? 'now' : null);
  // The candles alone on the whole screen, the indicators off until they are back in their place; or one indicator alone.
  const [fullAsked, setFull] = useState<boolean | IndicatorName>(false);
  const listsOpen = front === 'lists';
  const nowOpen = phone && view === 'chart' && front === 'now';
  const setView = (next: View) => {
    setFront(null);
    if (phone && hermesOpen) openHermes(false);
    setShownView(next);
  };
  // How far Hermes' journal is read, and the section it shows: every note when opened from the views, a note's own
  // section when opened from its notice.
  const journalRead = useJournalRead();
  const [journalFilter, setJournalFilter] = useState<JournalFilter>('all');
  const openView = (next: View) => {
    if (next === 'journal') setJournalFilter('all');
    setTradeOpened(undefined);
    setView(next);
  };
  // Prices dragged on the chart or typed in the ticket, not sent yet, by order id.
  const [orderDrafts, setOrderDrafts] = useState<Record<string, number>>({});
  const draftOrder = (orderId: string, price: number | null) =>
    setOrderDrafts(({ [orderId]: _dropped, ...others }) => (price === null ? others : { ...others, [orderId]: price }));
  const onLastPrice = useCallback((quoted: string, price: number) => setQuote({ symbol: quoted, price }), []);
  const lists = useWatchlists(updateInstruments);
  const quotes = useQuotes();
  const [search, setSearch] = useState<Search | null>(null);
  const activeList = lists.watchlists?.find((l) => l.id === layout.watchlist) ?? lists.watchlists?.[0] ?? null;
  // Its stocks quoted live by the engine, the others' quotes stopped: IBKR serves an account about 100 lines.
  useEffect(() => showList(activeList?.id ?? null), [activeList?.id]);
  const showAside = (aside: Aside) => setLayout((current) => ({ ...current, aside }));
  const aside = layout.aside;
  // Open on an order whose fate is unknown, and left open once it is known: its outcome is read there.
  const [ticketOpen, setTicketOpen] = useState(unknown !== null);
  // The reading behind the plan of each stock, from a Hermes analysis: written with the order as its decision.
  const [decisions, setDecisions] = useState<Record<string, { thesis: string; invalidation: string } | null>>({});
  // What puts back the plan a stock has now, once taken off or replaced: its levels, how it is sized and sent, and
  // Hermes' reasons for it.
  const planUndo = (of: string) => {
    const before = { plan: plan.of(of), terms: termsOf(of), decision: decisions[planKey(of)] ?? null, drew: ticketDrew.current.has(of) };
    return () => {
      if (!plan.restore(of, before.plan)) return false;
      changeTerms(before.terms, of);
      setDecisions((current) => ({ ...current, [planKey(of)]: before.decision }));
      if (before.drew) ticketDrew.current.add(of);
      else ticketDrew.current.delete(of);
      return true;
    };
  };
  const trades = useTrades();
  // The price alerts waiting, every stock's; one reached is told at the foot of the screen and leaves the chart.
  const priceAlerts = usePriceAlerts();
  // An order confirmed closes the window: a placed one is told at the foot of the screen, a refused one opens it again
  // on its reason (one of unknown fate keeps it open).
  const { footNotice, setFootNotice, alertRefused } = useFootNotice(priceAlerts.reload);
  useEffect(() => {
    const { status } = submission;
    if (status.kind === 'sent') {
      setFootNotice({ text: status.warning ? `${status.message} ${status.warning}` : status.message, tone: 'good' });
      // The desk leaves the plan of an order sent on its chart, with a rail to take it off; a phone has none.
      if (phone) takeOffPlan();
    }
    if (status.kind === 'rejected') {
      setFront(null);
      if (phone) openHermes(false);
      setTicketOpen(true);
    }
  }, [submission.status]);
  const { analyses, shownAnalysisId, pickAnalysis, openAnalysis: showOpened, hermesOpen, openHermes, bubble, unread, answerElsewhere, banner, setBanner, hiddenDrawingIds, hermesDrawingIds, hermesPending } = useHermesDesk(shown, () => analysisBridge.current?.reloadDrawings(), hermesDraws);
  const hermesShown = view === 'chart' && hermesOpen;
  const shownFront: Front | null = nowOpen ? 'now' : listsOpen ? 'lists' : phone && hermesShown ? 'hermes' : null;
  const notesUnread = journalRead.read?.unread ?? 0;
  const orderOpen = view === 'chart' && (ticketOpen || unknown !== null);
  // The whole screen is given up to what the trader opens, and to a broken link: the desk says it, a bare chart would not.
  const problem = linkProblem(account, engineReachable);
  const full = fullAsked !== false && view === 'chart' && shownFront === null && !orderOpen && !problem;
  // On a phone the order takes the foot of the screen, the chart above it: its lines move as its prices do.
  const beside = phone && orderOpen;
  const { pulled, ...pull } = usePullOpen(beside, '[data-read-through]');
  const alone = full && fullAsked !== true ? fullAsked : null;
  const onChart = useMemo(
    () => (alone ? indicatorPrefs.indicators.filter((each) => each.name === alone).map((each) => ({ ...each, collapsed: false })) : full || beside ? NO_INDICATORS : indicatorPrefs.indicators),
    [alone, full, beside, indicatorPrefs.indicators],
  );
  const { shot, setShot, takeSnapshot, copyShot } = useSnapshot(snapshot, setFootNotice);
  // The object tree: the stock's drawings as the chart holds them, and the trader's sets.
  const [drawingList, setDrawingList] = useState<readonly Drawing[]>([]);
  // What Hermes drew of himself, kept off the chart until the trader shows it.
  const spokenWaiting = useMemo(() => drawingList.filter((d) => d.waiting).map((d) => d.id), [drawingList]);
  const offChart = useMemo(() => [...hiddenDrawingIds, ...spokenWaiting], [hiddenDrawingIds, spokenWaiting]);
  const drawingSets = useDrawingSets(() => analysisBridge.current?.reloadDrawings());
  const news = useNews(view === 'chart' && aside === 'news');
  const positions = account?.positions ?? NO_POSITIONS;
  const newsMine = useMemo(() => newsSymbols([...instruments, ...positions]), [instruments, positions]);
  const newsHeld = useMemo(() => newsSymbols(positions.filter((p) => p.qty !== 0)), [positions]);
  const asideOptions = ASIDES.map((value) => ({
    value,
    label: value === 'news' ? <NewsTabLabel unread={news.unread} /> : ASIDE_LABEL[value],
  }));

  const instrument = instruments.find((i) => i.symbol === symbol) ?? instruments[0];
  // The stock's profile and events, from the engine's weekly copy: none without Eulerpool's key.
  const companyData = useEngineData<Company>(`${API.company}?symbol=${encodeURIComponent(instrument?.symbol ?? '')}`);
  const company = companyData.data;
  const sizing = useMemo(() => {
    if (!account || !instrument) return null;
    const byRisk = sizingFor(account, instrument, riskPct);
    // The shares kept with the plan, typed or frozen by a move: the box and the ticket size the same order.
    const shares = plan.plan?.shares;
    return shares === undefined ? byRisk : { ...byRisk, shares };
  }, [account, instrument, riskPct, plan.plan]);

  const heldOfShown = positions.find((p) => p.symbol === shown)?.qty ?? 0;
  const simple = useSimpleOrder({
    symbol: shown ?? '',
    lastPrice: quote?.symbol === shown ? quote.price : null,
    tickOf: instrument ? tickRule(instrument) : () => 0.01,
    held: heldOfShown,
    previewing: ticketOpen && !planShown,
  });

  // Talking with Hermes about the chart (Cmd+E opens it, sends each turn, cuts him off; Escape closes it; on any page):
  // the chart as the trader sees it goes with each turn (its stock, unit, hours, the bars in view, the indicators with
  // their settings, the analysis whose drawings are shown). What he does on the desk meanwhile comes back as commands,
  // carried out below. Off in Settings, Cmd+E is the browser's again.
  const deskCommand = useRef<(command: DeskCommand) => void>(() => undefined);
  const voiceAllowed = voiceWanted && voiceInstalled === true;
  const voice = useVoice(
    () => ({
      symbol: instrument?.symbol ?? '',
      period: prefs.period,
      session: prefs.session,
      visible: analysisBridge.current?.visible() ?? null,
      indicators: shownIndicators(onChart),
      shownAnalysis: shownAnalysisId,
    }),
    (command) => deskCommand.current(command),
    voiceEnd,
  );
  usePageCommands((command) => deskCommand.current(command));
  useVoiceKeys(voice, voiceAllowed);
  useFullScreenKey(full && voice.state === 'off', () => setFull(false));
  // A notification touched, on this device: what it is about brought up, carried out below.
  const openNotice = useRef<(target: NoticeTarget) => void>(() => undefined);
  useNoticeTarget((target) => openNotice.current(target), instrument !== undefined);
  // The trade it was about, its line open on a phone.
  const [tradeOpened, setTradeOpened] = useState<string>();
  // Asked by voice, each at its moment: an order alone's shares, a working order's cancel, the ticket lit as it opens.
  // The stock whose stop alone is prepared, from "Now": the order's window opens on its price.
  const [stopFor, setStopFor] = useState<string | null>(null);
  const [voiceQty, setVoiceQty] = useState<{ symbol: string; qty: number | null; at: number } | null>(null);
  const [cancelAsked, setCancelAsked] = useState<{ orderId: string; at: number } | null>(null);
  const [voiceGlow, setVoiceGlow] = useState(0);
  useEffect(() => {
    if (voiceGlow === 0) return;
    const off = setTimeout(() => setVoiceGlow(0), VOICE_GLOW_MS);
    return () => clearTimeout(off);
  }, [voiceGlow]);
  // A link to a block of Settings from elsewhere on the page: the view, then the block once drawn, kept in view while
  // the blocks above it fill in as their settings arrive.
  // ponytail: kept for a fixed 2 s; watch the loads themselves if a block ever takes longer.
  useEffect(() => {
    const open = (event: Event) => {
      setView('settings');
      const id = (event as CustomEvent<string>).detail;
      // The block's title carries its id; the block stops under the row of anchors.
      const block = () => document.getElementById(id)?.closest('section');
      const keep = () => block()?.scrollIntoView({ block: 'start' });
      const growing = new ResizeObserver(keep);
      requestAnimationFrame(() => {
        const blocks = block()?.parentElement;
        if (blocks) growing.observe(blocks);
        keep();
      });
      setTimeout(() => growing.disconnect(), 2000);
    };
    window.addEventListener(OPEN_SETTINGS, open);
    return () => window.removeEventListener(OPEN_SETTINGS, open);
  }, []);
  const voiceOn = voice.state !== 'off';
  useEffect(() => {
    if (!voiceAllowed && voiceOn) voice.close();
  }, [voiceOn, voice, voiceAllowed]);

  if (!instrument || !limitConfig) {
    return <main className="grid h-full place-items-center text-ink-2">{error ?? 'Connecting to the engine…'}</main>;
  }

  const baseCurrency = account?.baseCurrency ?? DEFAULT_CURRENCY;
  const tickOf = tickRule(instrument);
  const lastPrice = quote?.symbol === instrument.symbol ? quote.price : null;
  // The plan of the side asked: from the last price, or turned; the trade tool on the chart stays as the trader left it.
  const planFor = (side: Side) => {
    if (plan.plan) plan.flip(side, tickOf);
    else if (lastPrice !== null) plan.create(side, lastPrice, visiblePrices.current(), tickOf);
  };
  // On a phone the ticket stands under the chart it is read on: what was in the chart's place goes.
  const openTicket = () => {
    setFront(null);
    setStopFor(null);
    if (phone && hermesOpen) openHermes(false);
    setTicketOpen(true);
  };
  // The side set, the plan turned or posed when the tool is on: through the chart's undoable path. On a phone an entry
  // opens with its stop and its target, sized by the risk, posed from the last price; against the position held, the order goes alone.
  const openOrder = (side: Side) => {
    if (!orderOpen) {
      simple.renew();
      setVoiceQty({ symbol: instrument.symbol, qty: null, at: Date.now() });
    }
    simple.setSide(side);
    if (phone) {
      const posed = !closesPosition(heldOfShown, actionOf(side)) && !isCryptoSymbol(instrument.symbol) && !chartOnly(instrument.symbol);
      if (posed && planShown) planFor(side);
      else if (posed && lastPrice !== null) plan.create(side, lastPrice, visiblePrices.current(), tickOf);
      if (!posed) takeOffPlan();
      else {
        if (!planShown) newTrade();
        setPhonePlan(shown);
      }
    }
    openTicket();
  };
  // The trade tool the ticket's box or a plan of Hermes put on the chart goes when the trader closes the ticket unsent; one
  // posed from the chart stays, as does the plan of an order sent. Hermes' reasons go too: they are his plan's, never
  // those of the trader's next order. A phone has no rail to take it off with: closing does, whatever put it there.
  const tickPlan = (on: boolean) => {
    if (!on) return takeOffPlan();
    if (!phone) {
      undoable(planUndo(instrument.symbol));
      ticketDrew.current.add(instrument.symbol);
    }
    if (!plan.plan) planFor(simple.side);
    if (!planShown) newTrade();
    if (phone) setPhonePlan(shown);
  };
  const dropDecision = () => setDecisions((current) => (phone ? Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('phone:'))) : { ...current, [instrument.symbol]: null }));
  const closeTicket = () => {
    if (phone) takeOffPlan();
    else if (!locked && ticketDrew.current.has(instrument.symbol)) {
      takeOffPlan();
      ticketDrew.current.delete(instrument.symbol);
    }
    dropDecision();
    setTicketOpen(false);
  };
  // The left bar's tool leaves the order's window as it is: the chart is where it is worked.
  const toggleTool = (side: Side | null) => {
    if (side === null) return takeOffPlan();
    ticketDrew.current.delete(instrument.symbol);
    simple.setSide(side);
    planFor(side);
    if (!planShown) newTrade();
    if (phone) setPhonePlan(shown);
  };
  const sizeByRisk = (pct: number) => {
    changeTerms({ riskPct: pct });
    plan.edit((current) => (current?.shares === undefined ? current : { ...current, shares: undefined }));
  };
  // A trade just posed: at the market, on the default risk, nothing of the one before, Hermes' reasons included.
  const newTrade = () => {
    sizeByRisk(NEW_TERMS.riskPct);
    changeTerms(NEW_TERMS);
    if (!plan.plan) dropDecision();
  };
  const sizeByShares = (qty: number) => plan.edit((current) => current && { ...current, shares: qty });
  // The entry or the stop moved keeps the position's size, as the ticket showed it: the risk it makes changes, shown in
  // the ticket. A risk preset sizes it again. A plan changed keeps the shares that sized it.
  const editPlan = (next: PlanState) => {
    const before = plan.plan;
    // An entry given a price of its own waits for it: at the market it would be ignored.
    if (before && next.entry !== before.entry && planOrderType === 'MKT') changeTerms({ orderType: 'LMT' });
    let shares = next.shares ?? before?.shares;
    if (before && shares === undefined && sizing && (next.entry !== before.entry || next.stop !== before.stop)) {
      const sized = sizePlan(measuredPlan(before, planOrderType, lastPrice), sizing);
      if (sized && sized.qty > 0) shares = sized.qty;
    }
    plan.edit(shares === undefined ? next : { ...next, shares });
  };
  // A plan from Hermes (an analysis, a lab proposal): on the chart, sized by the risk, and in the ticket, its words as
  // the order's decision.
  // Set for its own stock, which may not be on screen yet (the lab's, one named by voice): the trade tool shown with it.
  // An answer of Hermes on the chart: its stock, on its unit of time, his window open on it; a stock the engine no longer
  // follows leaves the chart where it is.
  const openAnalysis = (analysis: Pick<ChartAnalysis, 'id' | 'symbol' | 'period'>) => {
    if (instruments.some((i) => i.symbol === analysis.symbol)) {
      pickSymbol(analysis.symbol);
      showOpened(analysis.symbol, analysis.id);
    }
    setPrefs((current) => ({ ...current, period: analysis.period }));
    setView('chart');
    if (phone && unknown === null) setTicketOpen(false);
    openHermes(true);
  };
  const openHermesPlan = (levels: PlanState, { symbol: stock, ...decision }: { symbol: string; thesis: string; invalidation: string }, risk = DEFAULT_RISK_PCT) => {
    // No plan changes while an order is sending: nothing of his is put on the one in place.
    if (locked) return openTicket();
    if (phone) setPhonePlan(stock);
    else {
      undoable(planUndo(stock), stock);
      ticketDrew.current.add(stock);
    }
    // At the entry he gives, which is rarely the price of the moment.
    changeTerms({ riskPct: risk, orderType: 'LMT' }, stock);
    plan.editFor(stock, levels);
    setDecisions((current) => ({ ...current, [planKey(stock)]: decision }));
    openTicket();
  };
  // The order's window goes with the chart it is worked on, unless an order's outcome is still to be settled there.
  const bringFront = (next: Front) => {
    if (unknown === null) closeTicket();
    if (next === 'hermes') {
      setView('chart');
      return askHermes();
    }
    setShownView('chart');
    setFront(next);
    if (hermesOpen) openHermes(false);
  };
  // Hermes opened: on the stock on screen, or on the one whose answer has just come in.
  const askHermes = () => {
    if (!answerElsewhere) return openHermes(true);
    setBanner(null);
    openAnalysis(answerElsewhere);
  };
  const pickSymbol = (next: string) => {
    setFront(null);
    if (next === instrument.symbol) return;
    setSymbol(next);
    setLayout((current) => ({ ...current, symbol: next }));
  };
  const openNote = (note: Pick<CoachingNote, 'kind' | 'symbol'>) => {
    setJournalFilter(sectionOf(note));
    setView('journal');
  };
  openNotice.current = (target) => {
    // A window already gone with the chart left its plan there, for the way back.
    if (unknown === null && (phone || ticketOpen)) closeTicket();
    switch (target.page) {
      case 'now':
        return phone ? bringFront('now') : setView('chart');
      case 'chart':
        setView('chart');
        if (instruments.some((i) => i.symbol === target.symbol)) pickSymbol(target.symbol!);
        return;
      case 'trades':
        setTradeOpened(target.symbol);
        return setView('trades');
      case 'journal':
        return openNote(target.note);
      case 'hermes':
        return openAnalysis(target.analysis);
      default: {
        const never: never = target;
        return never;
      }
    }
  };
  // A phone's chart, back from under Hermes' page.
  const chartToFront = () => {
    if (!phone) return;
    openHermes(false);
    setFront(null);
  };
  const showSpoken = () => {
    postJson(API.drawingsShown, { symbol: shown }).then(
      () => (analysisBridge.current?.reloadDrawings(), chartToFront()),
      (failure: unknown) => setFootNotice({ text: errorText(failure), tone: 'critical' }),
    );
  };
  // What Hermes does on the desk by voice, as the trader's own clicks would: a stock, a unit, a page or a list brought
  // up, indicators added or taken off, an order prepared in the ticket and lit there. Nothing is sent from here: the
  // engine checked the command, the trader sends.
  const prepared = () => {
    setView('chart');
    openTicket();
    setVoiceGlow(Date.now());
  };
  // A stop alone for the shares of a position that no stop covers: its side, its type and its size set, its price left to
  // the trader.
  const prepareStop = ({ position, bare }: Held) => {
    pickSymbol(position.symbol);
    takeOffPlan(position.symbol);
    simple.renew();
    simple.setSide(position.qty > 0 ? 'SHORT' : 'LONG');
    simple.setOrderType('STP');
    setVoiceQty({ symbol: position.symbol, qty: bare, at: Date.now() });
    prepared();
    setStopFor(position.symbol);
  };
  deskCommand.current = (command: DeskCommand) => {
    switch (command.kind) {
      case 'show': {
        const { symbol: stock, period, watchlist, view: page } = command;
        if (phone && hermesOpen) openHermes(false);
        if (stock && instruments.some((i) => i.symbol === stock)) pickSymbol(stock);
        if (period) setPrefs((current) => ({ ...current, period }));
        if (watchlist) setLayout((current) => ({ ...current, watchlist, aside: 'watchlist' }));
        if (page) setView(page);
        else if (period) setFront(null);
        else if (watchlist && !stock && view === 'chart') setFront('lists');
        return;
      }
      case 'indicators':
        setFull(false);
        for (const name of command.add) if (isIndicatorName(name)) indicatorPrefs.controls.onAdd(name);
        for (const name of command.remove) if (isIndicatorName(name)) indicatorPrefs.controls.onRemove(name);
        return;
      case 'plan': {
        const { symbol: stock, side, entry, stop, target, riskPct: risk, shares, thesis } = command;
        pickSymbol(stock);
        openHermesPlan({ side, entry, stop, target, ...(shares ? { shares } : {}) }, { symbol: stock, thesis, invalidation: t('The stop at {stop}.', { stop }) }, risk);
        return prepared();
      }
      case 'order':
        pickSymbol(command.symbol);
        takeOffPlan(command.symbol);
        simple.setSide(command.side);
        simple.setOrderType(command.orderType);
        if (command.price !== null) simple.setPrice(command.price, command.symbol);
        setVoiceQty({ symbol: command.symbol, qty: command.qty, at: Date.now() });
        return prepared();
      case 'move':
        pickSymbol(command.symbol);
        draftOrder(command.orderId, command.price);
        return prepared();
      case 'cancel':
        pickSymbol(command.symbol);
        setCancelAsked({ orderId: command.orderId, at: Date.now() });
        return prepared();
      default: {
        const unknown: never = command;
        return unknown;
      }
    }
  };
  // An interval of the trader's own is pinned as it is chosen: it is in no list otherwise.
  const choosePeriod = (period: Period) =>
    setPrefs((current) => ({ ...current, period, favoritePeriods: isPreset(period) || current.favoritePeriods.includes(period) ? current.favoritePeriods : [...current.favoritePeriods, period].sort(byLength) }));
  const pinPeriods = (favoritePeriods: Period[]) => setPrefs((current) => ({ ...current, favoritePeriods }));
  // The chart's tools: in the bar at the top on the desk, under the chart on a phone.
  const tools = (
    <ChartTools
      periods={{
        period: prefs.period,
        favorites: prefs.favoritePeriods,
        onPeriod: choosePeriod,
        onFavorites: pinPeriods,
        session: prefs.session,
        onSession: (session) => setPrefs((current) => ({ ...current, session })),
      }}
      indicators={indicatorPrefs.controls}
      templates={indicatorPrefs.templates}
      layouts={{
        list: layouts.layouts,
        // The screen as it is, the templates (the indicators' and the tools') left to their own lists.
        onSave: (name) => {
          const {
            templates: _templates,
            drawing: { templates: _toolTemplates, ...drawing },
            ...chart
          } = prefs;
          layouts.save({ name, chart: { ...chart, drawing }, page: { aside: layout.aside, asideWidth: layout.asideWidth, watchlist: layout.watchlist, symbol: instrument.symbol } });
        },
        onApply: (saved: Layout) => {
          setPrefs((current) => {
            const chart = parseChartPrefs({ ...saved.chart, templates: current.templates });
            return { ...chart, templates: current.templates, indicatorDefaults: current.indicatorDefaults, drawing: { ...chart.drawing, templates: current.drawing.templates } };
          });
          setLayout((current) => ({ ...current, ...parseLayoutPage(saved.page) }));
          // A stock the engine does not follow (out of the lists, or its contract not found) cannot be opened: said,
          // rather than the chart left on the stock before in silence.
          const stock = saved.page.symbol;
          if (stock && instruments.some((i) => i.symbol === stock)) pickSymbol(stock);
          else if (stock) setFootNotice({ text: t('The desk does not follow {symbol}: “{layout}” applied, symbol unchanged.', { symbol: stock, layout: saved.name }), tone: 'critical' });
        },
        onRemove: layouts.remove,
      }}
      onSnapshot={() => void takeSnapshot()}
      onReset={() => analysisBridge.current?.resetView()}
      unitsOnly={full}
    />
  );
  // The views beside the chart, each over the whole width.
  const views: Record<Exclude<View, 'chart'>, { label: string; content: () => ReactNode }> = {
    trades: { label: 'Trades', content: () => <TradesView baseCurrency={baseCurrency} account={account} instruments={instruments} quotes={quotes} opened={tradeOpened} /> },
    analysis: {
      label: 'Performance',
      content: () => <AnalysisView baseCurrency={baseCurrency} account={account} />,
    },
    journal: {
      label: 'Journal',
      content: () => (
        <JournalView
          onSymbol={(stock) => {
            pickSymbol(stock);
            setView('chart');
          }}
          read={journalRead.read}
          onRead={journalRead.markRead}
          filter={journalFilter}
          onFilter={setJournalFilter}
        />
      ),
    },
    lab: {
      label: 'Lab',
      content: () => (
        <LabView
          // Hermes' proposal from the lab: its plan on the chart and in the ticket, its thesis as the order's decision.
          // At the market it has no entry: the plan takes the midpoint, to be set by the trader.
          onProposal={(proposal) => {
            pickSymbol(proposal.symbol);
            openHermesPlan({ side: proposal.side, entry: proposal.entry ?? (proposal.stop + proposal.target) / 2, stop: proposal.stop, target: proposal.target }, { symbol: proposal.symbol, thesis: t('Hermes’ proposal (lab, run “{name}”, setup {setup}): {thesis}', { name: proposal.runName, setup: proposal.setup, thesis: proposal.thesis }), invalidation: proposal.invalidation });
            setView('chart');
          }}
        />
      ),
    },
    settings: { label: 'Settings', content: () => <SettingsView /> },
    limits: { label: 'Rules', content: () => <LimitsView config={limitConfig} onChanged={replaceLimits} currency={baseCurrency} /> },
  };
  const other = view === 'chart' ? null : views[view];
  // The window holds the stop alone while there is a position for it to close.
  const stopAlone = stopFor === instrument.symbol && !planShown && closesPosition(heldOfShown, actionOf(simple.side));
  // What stands over a phone's tabs, for what floats at the foot of the screen to sit above it: the ticket's send button,
  // or the chart's two rows, one on the whole screen.
  const dock = !phone || view !== 'chart' ? 0 : orderOpen ? SEND_DOCK : shownFront !== null ? 0 : full ? FULL_DOCK : CHART_DOCK;

  return (
    <div
      data-incognito={incognito || undefined}
      style={{ '--aside': `${layout.asideWidth}px`, '--dock': `${dock}px`, '--pulled': pulled ? `min(${pulled.hidden}px, 100dvh - min(440px,62dvh) - ${pulled.top}px)` : '0px', ...((full || beside) && { '--foot': 'env(safe-area-inset-bottom, 0px)' }) } as CSSProperties}
      className={`grid h-full grid-cols-[auto_minmax(0,1fr)_var(--aside)] grid-rows-[auto_minmax(0,1fr)] max-desk:h-dvh max-desk:grid-cols-1 max-desk:grid-rows-[auto_minmax(0,1fr)_auto] ${beside ? '[&>nav]:hidden' : ''}`}
    >
      <OnboardingSteps limitConfig={limitConfig} onLimitsChanged={replaceLimits} />
      {/* On the live account a red line runs along the top of every view. */}
      {account?.mode === 'live' && <span aria-hidden="true" className="pointer-events-none fixed inset-x-0 top-[env(safe-area-inset-top,0px)] z-50 h-[3px] bg-critical" />}
      <MantraGate />
      <TopBar
        caution={<Caution link={problem} notice={account?.notices?.[0] ?? null} />}
        view={view}
        front={shownFront}
        onView={setView}
        instrument={instrument}
        account={account}
        locked={locked}
        company={company}
        companyMissing={account?.simulated ? companyData.error : null}
        onSearch={(query) => setSearch({ query, mode: 'open' })}
        onPeriod={choosePeriod}
        tools={phone ? null : tools}
        unit={beside && <PeriodPicker period={prefs.period} favorites={prefs.favoritePeriods} onChange={choosePeriod} onFavorites={pinPeriods} fits={1} />}
      />
      <SymbolSearch
        open={search !== null}
        initialQuery={search?.query ?? ''}
        mode={search?.mode ?? 'open'}
        listName={activeList?.name ?? ''}
        current={instrument.symbol}
        instruments={instruments}
        account={account}
        onPick={pickSymbol}
        onAddToList={(stock) => (activeList ? lists.add(activeList.id, stock) : Promise.reject(new Error('No watchlist.')))}
        onClose={() => setSearch(null)}
      />
      <IndicatorSettings {...indicatorPrefs.settings} benchmarks={instruments} />
      <SnapshotPreview
        shot={shot}
        onDownload={() => {
          if (shot) downloadImage(shot.image, shot.name);
          setShot(null);
        }}
        onCopy={() => shot && void copyShot(shot)}
        onClose={() => setShot(null)}
      />
      <ViewNav view={view} onView={openView} front={shownFront} onFront={bringFront} unread={notesUnread} hermes={{ pending: hermesPending, unread }} />

      {other && (
        <section aria-label={other.label} className={`relative col-span-2 flex min-h-0 min-w-0 flex-col max-desk:col-span-1 max-desk:col-start-1 max-desk:row-start-2 ${inBook(view) ? 'max-desk:[&_header:has(h1)]:sr-only' : ''}`}>
          <VoiceBar voice={voice} onOpen={setView} />
          {/* The Journal tab of a phone: what the desk has as three views, their names in the place of their titles. */}
          {phone && inBook(view) && (
            <div className="px-4 pt-3">
              <Segmented label="Logbook" options={BOOK.map((each) => ({ value: each, label: each !== 'journal' ? views[each].label : notesUnread > 0 ? `Notes (${notesUnread})` : 'Notes' }))} value={view} onChange={openView} />
            </div>
          )}
          {other.content()}
        </section>
      )}

      {nowOpen && (
        <section aria-label="Now" className="col-start-1 row-start-2 min-h-0 min-w-0 overflow-y-auto">
          <NowView
            account={account}
            quotes={quotes}
            instruments={instruments}
            limitConfig={limitConfig}
            unread={notesUnread}
            onChart={pickSymbol}
            onStop={prepareStop}
            onView={openView}
            hermes={voiceAllowed && <VoiceButton voice={voice} place="wide" />}
          />
        </section>
      )}

      {/* Hidden rather than unmounted: the chart keeps its drawings, zoom and plan. */}
      {/* On a phone the chart has the screen between the bar and the views, kept at its size under the lists. */}
      {/* On the whole screen it stands over the rest of the desk, clear of a phone's notch and of its home bar. */}
      <main className={full ? 'fixed inset-0 z-40 bg-night pt-[env(safe-area-inset-top,0px)] pr-[env(safe-area-inset-right,0px)] pl-[env(safe-area-inset-left,0px)]' : view === 'chart' ? `relative min-h-0 min-w-0 max-desk:col-start-1 max-desk:row-start-2 ${shownFront ? 'max-desk:invisible' : ''}` : 'hidden'}>
        {view === 'chart' && <VoiceBar voice={voice} onOpen={setView} waiting={spokenWaiting.length} onShow={showSpoken} />}
        <Chart
          instrument={instrument}
          period={prefs.period}
          session={prefs.session}
          plan={planShown ? plan.plan : null}
          sizing={sizing}
          planOrderType={planOrderType}
          indicators={onChart}
          full={full}
          alone={alone}
          onFull={setFull}
          candleStyle={prefs.candleStyle}
          onCandleStyle={(candleStyle) => setPrefs((current) => ({ ...current, candleStyle }))}
          priceScale={prefs.priceScale}
          onPriceScale={(priceScale) => setPrefs((current) => ({ ...current, priceScale }))}
          phone={phone ? { tools, hermes: voiceAllowed && <VoiceButton voice={voice} place="bar" />, bare: beside } : null}
          drawingPrefs={prefs.drawing}
          onDrawingPrefs={(drawing) => setPrefs((current) => ({ ...current, drawing }))}
          account={account}
          lastPrice={lastPrice}
          quote={quotes[instrument.symbol] ?? null}
          company={company}
          orderDrafts={orderDrafts}
          onOrderDrag={draftOrder}
          orderPreviews={simple.previews}
          onPreviewDrag={(leg, price) => (leg === 'order' ? simple.setPrice(price) : simple.setLeg(leg, price))}
          locked={locked}
          onPlanChange={editPlan}
          // Moved or turned, a plan is the same order: only its levels go back, not the order type or the risk set since.
          planUndo={() => {
            const before = plan.plan;
            return before ? () => plan.restore(instrument.symbol, before) : planUndo(instrument.symbol);
          }}
          onUndoable={undoable}
          onRiskPctChange={sizeByRisk}
          onSharesChange={sizeByShares}
          visiblePricesRef={visiblePrices}
          snapshotRef={snapshot}
          analysisRef={analysisBridge}
          onDrawings={setDrawingList}
          hiddenDrawingIds={offChart}
          onSnapshot={() => void takeSnapshot()}
          onPlan={toggleTool}
          onOrder={openOrder}
          onIndicatorAction={indicatorPrefs.onLegendAction}
          onIndicatorsClear={indicatorPrefs.clearIndicators}
          alerts={priceAlerts.alerts}
          onAlertAdd={(price, closeUnit) => lastPrice !== null && void priceAlerts.add(instrument.symbol, price, lastPrice, closeUnit).catch(alertRefused)}
          onAlertChange={(id, price, settings) => lastPrice !== null && void priceAlerts.change(id, price, lastPrice, settings).catch(alertRefused)}
          onAlertRemove={(id) => void priceAlerts.remove(id).catch(alertRefused)}
          onLastPrice={onLastPrice}
        />
      </main>

      <aside
        aria-label="Right column"
        className={view === 'chart' ? `relative flex min-h-0 flex-col border-l border-rule bg-aside max-desk:col-start-1 max-desk:row-start-2 max-desk:border-l-0 ${listsOpen ? '' : 'max-desk:hidden'}` : 'hidden'}
      >
        <AsideHandle width={layout.asideWidth} onWidth={(asideWidth) => setLayout((current) => ({ ...current, asideWidth }))} />
        <div className="border-b border-rule px-3 py-2">
          <Segmented label="Right column" options={asideOptions} value={aside} onChange={showAside} size="sm" />
        </div>
        {aside === 'watchlist' && (
          <WatchlistPanel
            lists={lists}
            activeId={activeList?.id ?? null}
            onActive={(watchlist) => setLayout((current) => ({ ...current, watchlist }))}
            instruments={instruments}
            quotes={quotes}
            positions={account?.positions ?? NO_POSITIONS}
            current={instrument.symbol}
            onPick={pickSymbol}
            onAdd={() => setSearch({ query: '', mode: 'add' })}
            simulated={account?.simulated === true}
          />
        )}
        <ObjectsPanel
          hidden={aside !== 'objects'}
          symbol={instrument.symbol}
          tickOf={tickOf}
          lastPrice={lastPrice}
          drawings={drawingList}
          hermesIds={hermesDrawingIds}
          onHide={(id, isHidden) => analysisBridge.current?.hideDrawing(id, isHidden)}
          onLock={(id, isLocked) => analysisBridge.current?.lockDrawing(id, isLocked)}
          onDash={(id, dash) => analysisBridge.current?.dashDrawing(id, dash)}
          onRename={(id, name) => analysisBridge.current?.renameDrawing(id, name)}
          onRemove={(id) => analysisBridge.current?.removeDrawing(id)}
          onFocus={(id) => analysisBridge.current?.focusDrawing(id)}
          sets={drawingSets.sets}
          setsError={drawingSets.error}
          onSaveSet={(name) => drawingSets.save(name, instrument.symbol, lastPrice)}
          onApplySet={(set, scale) => drawingSets.apply(set, instrument.symbol, scale)}
          onRemoveSet={drawingSets.remove}
        />
        <NewsPanel news={news} hidden={aside !== 'news'} mine={newsMine} held={newsHeld} />
      </aside>

      {/* Hermes, a bubble at the foot of the screen on the right; his window opens over it, on the conversation about
          the stock on screen. Not modal, the chart stays live beside it; closed, it keeps the question being typed.
          Beside it, what opens his voice without the key. On a phone he has his own page, among the tabs; the chart on
          the whole screen keeps the key alone. */}
      {view === 'chart' && !phone && !full && (
        <>
          {voiceAllowed && <VoiceButton voice={voice} />}
          <HermesBubble ref={bubble} open={hermesOpen} pending={hermesPending} unread={unread} onToggle={() => (hermesOpen ? openHermes(false) : askHermes())} />
        </>
      )}
      <HermesWindow open={hermesShown} onClose={() => openHermes(false)}>
        <AnalysesPanel
          hidden={!hermesShown}
          voice={phone && voiceAllowed && <VoiceButton voice={voice} place="wide" />}
          symbol={instrument.symbol}
          period={prefs.period}
          shownIndicators={indicatorPrefs.indicators.length}
          list={analyses.list}
          error={analyses.error}
          asking={analyses.asking}
          // The chart on screen goes with each question: its stock, unit of time, hours, indicators and the bars in view.
          onAsk={(question, kind) =>
            void analyses.ask({
              symbol: instrument.symbol,
              period: prefs.period,
              kind,
              question,
              indicators: shownIndicators(indicatorPrefs.indicators),
              visible: analysisBridge.current?.visible() ?? null,
              session: prefs.session,
            })
          }
          onChart={(analysis) => analysis.id === shownAnalysisId && (analysis.period === prefs.period && indicatorPrefs.showsIndicators(analysis.chosenIndicators) ? 'whole' : 'drawings')}
          waiting={spokenWaiting.length}
          onShowWaiting={showSpoken}
          onClear={() => void analyses.clear((ids) => analysisBridge.current?.dropDrawings(ids))}
          onRemove={(analysis) => void analyses.remove(analysis, (ids) => analysisBridge.current?.dropDrawings(ids))}
          // Its unit, its indicators in place of the chart's, its drawings shown and the other analyses' hidden.
          onShow={(analysis) => {
            pickAnalysis(analysis.id);
            if (analysis.period !== prefs.period) choosePeriod(analysis.period);
            indicatorPrefs.showIndicators(analysis.chosenIndicators);
            chartToFront();
          }}
          onHide={() => pickAnalysis(null)}
          // Its plan on the chart and in the ticket, its reading and its invalidation as the order's decision.
          onPlan={(analysis) => {
            if (!analysis.plan || !analysis.bias || analysis.bias === 'neutre') return;
            const { entry, stop, target, invalidation } = analysis.plan;
            openHermesPlan({ side: analysis.bias === 'haussier' ? 'LONG' : 'SHORT', entry, stop, target }, {
              symbol: analysis.symbol,
              thesis: t('Hermes’ analysis of {when}, {bias} bias: {reading}', { when: DATE_TIME.format(analysis.requestedAt), bias: BIAS_LABEL[analysis.bias], reading: (analysis.answer ?? '').split('\n')[0] ?? '' }),
              invalidation,
            });
          }}
        />
      </HermesWindow>

      {/* The order, a window over the chart opened by its buy and sell buttons, on the older candles and moved where it
          hides nothing; not modal, the chart stays live under it. On a phone it stands under the chart, in the place of the
          tabs. Closed, it keeps what was typed. An order whose fate is unknown keeps it open. */}
      <Dialog
        open={orderOpen}
        modal={false}
        keepMounted
        movable={!phone}
        label="Order"
        // Closed by leaving the chart too: its plan stays for the way back.
        onClose={() => setTicketOpen(false)}
        // Beside the rail, over the oldest candles: the price axis and the lines' tags on the right stay free to grab.
        // Its bar is a handle: it is moved where wanted.
        className={`z-40 ${phone ? 'relative! row-start-3 mx-0! pulled-open mt-[calc(-1*var(--grown))]! mb-0! h-[calc(min(440px,62dvh)+var(--grown))] max-h-none w-full max-w-none rounded-none! border-x-0! border-b-0! shadow-none!' : 'top-0! right-auto! left-28! mx-0! mt-24 w-[min(380px,calc(100vw-32px))]'} ${voiceGlow ? 'voice-prepared' : ''}`}
      >
        <div className={`flex flex-col ${phone ? 'relative h-full' : 'max-h-[calc(100dvh-112px-var(--foot))]'}`} {...(phone ? pull : {})}>
          {phone && <span aria-hidden="true" className="pointer-events-none absolute top-1.5 left-1/2 h-[5px] w-10 -translate-x-1/2 rounded-full bg-rule-strong" />}
          {/* Its title bar, where it is caught to be moved, out of the scroll. */}
          <div data-handle className="flex shrink-0 max-desk:touch-none items-center justify-between border-b border-rule py-1 pr-1.5 pl-4">
            <h2 className="flex items-center gap-2 text-2xs text-muted max-desk:text-base max-desk:font-bold max-desk:text-ink">
              {/* The grip: the bar is where the window is caught and moved. */}
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true" fill="currentColor" className="max-desk:hidden">
                <circle cx="2" cy="2" r="1" /><circle cx="2" cy="5" r="1" /><circle cx="2" cy="8" r="1" />
                <circle cx="6" cy="2" r="1" /><circle cx="6" cy="5" r="1" /><circle cx="6" cy="8" r="1" />
              </svg>
              {stopAlone ? 'Prepare a stop' : 'Order'}
            </h2>
            {/* Pulled open, the window covers the chart and its price axis. */}
            {phone && lastPrice !== null && (
              <p aria-label="Last price" className="mr-1 ml-auto font-bold tabular-nums">
                {formatPrice(lastPrice, tickOf)}
              </p>
            )}
            <button
              type="button"
              aria-label="Close the order"
              disabled={unknown !== null}
              onClick={closeTicket}
              className="touch grid size-7 place-items-center rounded-control text-muted hover:text-ink disabled:invisible"
            >
              <Cross />
            </button>
          </div>
          <div data-read-through className={`relative min-h-0 flex-1 overflow-y-auto overscroll-contain ${phone && !pulled ? 'touch-none' : ''}`}>
            <Ticket
              key={instrument.symbol}
              instrument={instrument}
              company={company}
              lastPrice={lastPrice}
              account={account}
              frozen={engineReachable ? null : 'Engine unreachable: prices are frozen and no order is sent until it is back.'}
              sizing={sizing}
              limitConfig={limitConfig}
              plan={plan.plan}
              submission={submission}
              orderDrafts={orderDrafts}
              onOrderDraft={draftOrder}
              onRiskPctChange={sizeByRisk}
              onSharesChange={sizeByShares}
              onPlanChange={editPlan}
              planOrderType={planOrderType}
              onPlanOrderTypeChange={(orderType) => changeTerms({ orderType })}
              planShown={planShown}
              onPlanShown={tickPlan}
              side={simple.side}
              onTicketSide={simple.setSide}
              onConfirmed={() => {
                ticketDrew.current.delete(instrument.symbol);
                setTicketOpen(false);
                dropDecision();
              }}
              decision={decisions[planKey(instrument.symbol)] ?? null}
              trades={trades.trades}
              orderType={simple.orderType}
              onOrderTypeChange={simple.setOrderType}
              price={simple.price}
              onPriceChange={simple.setPrice}
              legs={simple.legs}
              onLegChange={simple.setLeg}
              // The side set in the ticket: the plan turned, and the order alone on that side too.
              onSideChange={(side) => {
                simple.setSide(side);
                plan.flip(side, tickOf);
              }}
              stopAlone={stopAlone}
              presetQty={voiceQty?.symbol === instrument.symbol ? voiceQty : null}
              cancelAsked={cancelAsked}
            />
          </div>
        </div>
      </Dialog>
      {banner && (
        <AnalysisBanner
          analysis={banner}
          onOpen={() => {
            setBanner(null);
            openAnalysis(banner);
          }}
          onClose={() => setBanner(null)}
        />
      )}
      <AlertStack onNote={openNote} />
      {footNotice && (
        <p role="status" className={`fixed bottom-[calc(var(--foot)+var(--dock)+24px)] left-1/2 z-50 w-max max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-control border bg-panel px-4 py-2 text-ink shadow-dialog ${FOOT_BORDER[footNotice.tone]}`}>
          {footNotice.text}
        </p>
      )}
    </div>
  );
}

// The right column's left edge, dragged to set its width; the chart takes the rest. A double click brings the default back.
function AsideHandle({ width, onWidth }: { width: number; onWidth: (width: number) => void }) {
  const clamp = (value: number) => Math.round(Math.min(ASIDE_WIDTH.max, Math.max(ASIDE_WIDTH.min, value)));
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Right column width"
      aria-valuenow={width}
      aria-valuemin={ASIDE_WIDTH.min}
      aria-valuemax={ASIDE_WIDTH.max}
      tabIndex={0}
      title="Drag to resize, double-click to reset"
      onPointerDown={(event) => {
        const handle = event.currentTarget;
        handle.setPointerCapture(event.pointerId);
        const move = (moved: PointerEvent) => onWidth(clamp(window.innerWidth - moved.clientX));
        const stop = () => {
          handle.removeEventListener('pointermove', move);
          handle.removeEventListener('pointerup', stop);
          handle.removeEventListener('pointercancel', stop);
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', stop);
        handle.addEventListener('pointercancel', stop);
      }}
      onDoubleClick={() => onWidth(ASIDE_WIDTH.initial)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft') onWidth(clamp(width + ASIDE_WIDTH.step));
        if (event.key === 'ArrowRight') onWidth(clamp(width - ASIDE_WIDTH.step));
      }}
      className="absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize hover:bg-set/30 focus-visible:bg-set/30 max-desk:hidden"
    />
  );
}
