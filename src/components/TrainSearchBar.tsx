import { type FormEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import {
  formatCorridorIdWithNumber,
  searchAllCorridorTrains,
  searchCorridors,
} from '../data/corridors';
import { PAN_INDIA_STATIONS } from '../data/panIndiaRouteIndex';
import { applyTrainModelTimetableOverride } from '../data/timetableOverrides';
import {
  type RealStationIndexEntry,
  type RealTimetableData,
  getCachedRealTimetable,
  loadRealTimetable,
} from '../data/realTimetable';
import type { LiveTrainEnrichment } from '../data/liveRailwayApi';
import type { NextStationInfo } from '../engine/telemetrySim';
import type { TrainRunLifecycleState } from '../engine/tripMetrics';
import {
  CITY_STATE_STATION_ALIASES,
  type PanIndiaLegMatch,
  type PanIndiaRouteSearchResult,
  type PanIndiaTransferRoute,
  RUN_DAY_OPTIONS,
  type RealTimetableRouteMatch,
  type RealTimetableRouteSearchResult,
  type RunDayOffset,
  type TimeFormat,
  buildRealTrainFromLiveOverride,
  extractStationMetaFromLiveOverride,
  formatClockTime,
  formatJourneyDateDisplay,
  formatRunningDaysBadge,
  getCurrentIstClockMinutes,
  getLegDepartureStatus,
  getLocalTodayIsoDate,
  getRunDayLabel,
  getStationSuggestions,
  parseIsoDateToWeekday,
  parseOriginDestinationQuery,
  resolveTrainRunMetadata,
  searchPanIndiaRoutes,
  searchRealTimetableRoutes,
  searchRealTrainsByQuery,
  searchTrainsByQuery,
} from '../engine/trainSearch';
import {
  hasConfiguredLiveFeedProviders,
  syncLiveSingleTrain,
} from '../services/liveRailFeed';
import type { Station, Train, TrainTelemetry } from '../types/railway';

export interface SearchRoutePreview {
  primaryCorridorId: string;
  secondaryCorridorId?: string | null;
  /** Optional searched train number so corridor preview loads never overwrite it with a stale default */
  trainNumber?: string | null;
}

export interface TrainSearchBarProps {
  corridorId?: string;
  stations: Station[];
  trains: Train[];
  activeTrain: Train | null;
  activeTelemetry: TrainTelemetry | undefined;
  activeNextStation: NextStationInfo | undefined;
  highlightedTrainNumber?: string | null;
  highlightedCorridorId?: string | null;
  selectedRunDay: RunDayOffset;
  activeLifecycleState?: TrainRunLifecycleState;
  onChangeRunDay?: (dayOffset: RunDayOffset) => void;
  elapsedSimMins: number;
  corridorClockMins?: number;
  /** Optional current app IST clock in minutes [0, 1440) */
  currentTimeMinutes?: number;
  timeFormat?: TimeFormat;
  onTimeFormatChange?: (nextFormat: TimeFormat) => void;
  liveApiConfigured?: boolean;
  liveTrainStatus?: LiveTrainEnrichment | null;
  liveStatusByTrain?: Readonly<Record<string, LiveTrainEnrichment>>;
  liveStatusChecking?: boolean;
  onCheckLiveTrainStatus?: () => void;
  onRetryLiveStatus?: () => void;
  coachExplorerOpen: boolean;
  coachInspector?: ReactNode;
  landingMode?: boolean;
  onSelectTrainRun: (trainNumber: string, dayOffset: RunDayOffset) => void;
  onSelectCrossCorridorTrain?: (
    trainNumber: string,
    corridorId: string,
    dayOffset: RunDayOffset
  ) => void;
  onSelectRealTrain?: (
    match: RealTimetableRouteMatch,
    dayOffset: RunDayOffset
  ) => void;
  onSelectTransferJourney?: (
    route: PanIndiaTransferRoute,
    legToFocus: 1 | 2,
    dayOffset: RunDayOffset
  ) => void;
  realTimetableOverride?: RealTimetableData | null;
  onPreviewSearchRoute?: (preview: SearchRoutePreview | null) => void;
  onLiveSearchPendingChange?: (trainNumber: string | null) => void;
  onSelectCorridor?: (corridorId: string) => void;
  onBackToSearch?: () => void;
  onClearHighlight?: () => void;
  onSearchBetweenStations?: (fromCode: string, toCode: string) => void;
  onToggleCoachExplorer: () => void;
  onSearchExpandChange?: (open: boolean) => void;
}

type SearchModeTab = 'ROUTE' | 'TRAIN';

const QUICK_ROUTE_CHIPS: readonly { from: string; to: string; label: string }[] = [
  { from: 'Bengaluru', to: 'Goa', label: 'Bengaluru → Goa' },
  { from: 'Nellore', to: 'Chennai', label: 'Nellore → Chennai' },
  { from: 'Delhi', to: 'Mumbai', label: 'Delhi → Mumbai' },
];

const QUICK_CITY_OPTIONS = Object.keys(CITY_STATE_STATION_ALIASES).filter((key) =>
  [
    'bengaluru',
    'goa',
    'mumbai',
    'delhi',
    'chennai',
    'hyderabad',
    'kolkata',
    'pune',
    'ahmedabad',
    'jaipur',
    'kochi',
    'trivandrum',
  ].includes(key)
);

function formatTitleCase(text: string): string {
  return text.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function buildPreviewFromSearchResult(
  result:
    | Pick<PanIndiaRouteSearchResult, 'directMatches' | 'transferMatches'>
    | Pick<RealTimetableRouteSearchResult, 'directMatches'>
): SearchRoutePreview | null {
  const firstDirect = result.directMatches[0];
  if (firstDirect) {
    return { primaryCorridorId: firstDirect.corridorId, secondaryCorridorId: null };
  }
  const firstTransfer = 'transferMatches' in result ? result.transferMatches[0] : undefined;
  if (firstTransfer) {
    return {
      primaryCorridorId: firstTransfer.leg1.corridorId,
      secondaryCorridorId: firstTransfer.leg2.corridorId,
    };
  }
  return null;
}

export function formatTrainNotFoundMessage(query: string): string {
  const clean = query.trim();
  return clean
    ? `Train "${clean}" isn't in the offline timetable yet.`
    : "That train isn't in the offline timetable yet.";
}

export function resolveTrainTabFallbackMatches(params: {
  query: string;
  isRealTimetableActive: boolean;
  realDirectMatchCount: number;
  trains: Train[];
  corridorId?: string;
}): {
  directMatches: Train[];
  crossCorridorMatches: ReturnType<typeof searchAllCorridorTrains>;
} {
  const clean = params.query.trim();
  if (!clean) {
    return { directMatches: [], crossCorridorMatches: [] };
  }
  const shouldFallback = !params.isRealTimetableActive || params.realDirectMatchCount === 0;
  if (!shouldFallback) {
    return { directMatches: [], crossCorridorMatches: [] };
  }
  return {
    directMatches: searchTrainsByQuery(params.trains, clean),
    crossCorridorMatches: searchAllCorridorTrains(clean, params.corridorId).filter(
      (m) => m.corridorId !== params.corridorId
    ),
  };
}

const FIVE_DIGIT_TRAIN_RE = /^\d{5}$/;

export function isFiveDigitTrainQuery(query: string): boolean {
  return FIVE_DIGIT_TRAIN_RE.test(query.trim());
}

const inFlightLiveTrainLookups = new Map<string, Promise<RealTimetableRouteMatch[]>>();

export function clearInFlightLiveTrainLookups(): void {
  inFlightLiveTrainLookups.clear();
}

/**
 * Deduplicated, cached live 5-digit train lookup fallback invoked only when local
 * `realTrains.json` and `CORRIDOR_TRAIN_INDEX` return zero matches for a 5-digit train query.
 */
export async function lookupLiveTrainByFiveDigitNumber(params: {
  trainNumber: string;
  corridorId: string;
  stationIndex?: Readonly<Record<string, RealStationIndexEntry>> | null;
  syncTrainFn?: typeof syncLiveSingleTrain;
  hasProvidersFn?: () => boolean;
}): Promise<RealTimetableRouteMatch[]> {
  const cleanNum = params.trainNumber.trim();
  if (!isFiveDigitTrainQuery(cleanNum)) return [];

  const canQuery = params.hasProvidersFn
    ? params.hasProvidersFn()
    : hasConfiguredLiveFeedProviders();
  if (!canQuery) return [];

  const pending = inFlightLiveTrainLookups.get(cleanNum);
  if (pending) return pending;

  const syncFn = params.syncTrainFn ?? syncLiveSingleTrain;
  const promise = (async (): Promise<RealTimetableRouteMatch[]> => {
    try {
      const feed = await syncFn({
        corridorId: params.corridorId,
        trainNumber: cleanNum,
      });
      if (feed.source !== 'LIVE CACHE') return [];

      const stripped = cleanNum.replace(/^0+/, '');
      const override =
        feed.trainOverrides[cleanNum] ??
        Object.values(feed.trainOverrides).find(
          (ov) => ov.trainNumber.trim().replace(/^0+/, '') === stripped
        );
      if (!override) return [];

      const liveRealTrain = buildRealTrainFromLiveOverride(override);
      if (!liveRealTrain) return [];

      const mergedStationIndex: Record<string, RealStationIndexEntry> = {
        ...(params.stationIndex ?? {}),
        ...extractStationMetaFromLiveOverride(override),
      };
      const matches = searchRealTrainsByQuery([liveRealTrain], cleanNum, {
        activeCorridorId: params.corridorId,
        stationIndex: mergedStationIndex,
      });
      return matches.map((m) => ({
        ...m,
        isLiveTimetable: true,
      }));
    } catch {
      return [];
    } finally {
      inFlightLiveTrainLookups.delete(cleanNum);
    }
  })();

  inFlightLiveTrainLookups.set(cleanNum, promise);
  return promise;
}

export function TrainSearchBar({
  corridorId,
  trains,
  activeTrain,
  activeTelemetry,
  activeNextStation,
  highlightedTrainNumber = null,
  highlightedCorridorId = null,
  selectedRunDay,
  activeLifecycleState,
  onChangeRunDay,
  elapsedSimMins,
  corridorClockMins,
  currentTimeMinutes,
  timeFormat: controlledTimeFormat,
  onTimeFormatChange,
  liveApiConfigured = false,
  liveTrainStatus = null,
  liveStatusByTrain,
  liveStatusChecking = false,
  onCheckLiveTrainStatus,
  onRetryLiveStatus,
  coachExplorerOpen,
  coachInspector,
  landingMode = false,
  onSelectTrainRun,
  onSelectCrossCorridorTrain,
  onSelectRealTrain,
  onSelectTransferJourney,
  realTimetableOverride = null,
  onPreviewSearchRoute,
  onLiveSearchPendingChange,
  onSelectCorridor,
  onBackToSearch,
  onClearHighlight,
  onSearchBetweenStations,
  onToggleCoachExplorer,
  onSearchExpandChange,
}: TrainSearchBarProps) {
  const [expanded, setExpanded] = useState(false);
  const [modeTab, setModeTab] = useState<SearchModeTab>('ROUTE');

  // Mode A: Pan-India Station / City-to-City Search state
  const [fromQuery, setFromQuery] = useState<string>('');
  const [toQuery, setToQuery] = useState<string>('');
  const [journeyDate, setJourneyDate] = useState<string>(() => getLocalTodayIsoDate());
  const [submittedRoutePair, setSubmittedRoutePair] = useState<{
    from: string;
    to: string;
  } | null>(null);
  const [focusedField, setFocusedField] = useState<'FROM' | 'TO' | null>(null);

  // Mode B: Direct Train # / Name / Origin-to-Destination + Run-Day state
  const [trainQuery, setTrainQuery] = useState('');
  const [submittedTrainQuery, setSubmittedTrainQuery] = useState<string | null>(null);
  const [draftDayOffset, setDraftDayOffset] = useState<RunDayOffset>(selectedRunDay);

  useEffect(() => {
    setDraftDayOffset(selectedRunDay);
  }, [selectedRunDay]);

  const [realTimetable, setRealTimetable] = useState<RealTimetableData | null>(
    () => realTimetableOverride ?? getCachedRealTimetable()
  );

  useEffect(() => {
    if (realTimetableOverride) {
      setRealTimetable(realTimetableOverride);
      return;
    }
    let cancelled = false;
    void loadRealTimetable().then((data) => {
      if (!cancelled) {
        setRealTimetable(data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [realTimetableOverride]);

  const isRealTimetableActive = Boolean(
    realTimetable && realTimetable.source === 'real-timetable' && realTimetable.trains.length > 0
  );

  const [internalTimeFormat, setInternalTimeFormat] = useState<TimeFormat>('12h');
  const timeFormat = controlledTimeFormat ?? internalTimeFormat;
  const handleToggleTimeFormat = (nextFormat: TimeFormat) => {
    setInternalTimeFormat(nextFormat);
    onTimeFormatChange?.(nextFormat);
  };

  const todayIsoDate = getLocalTodayIsoDate();
  const isTodayJourney = journeyDate.trim() === todayIsoDate;
  const effectiveIstClockMins =
    currentTimeMinutes ?? corridorClockMins ?? getCurrentIstClockMinutes();
  const effectiveIstWholeMins = Math.floor(effectiveIstClockMins);

  const selectedWeekday = useMemo(
    () => parseIsoDateToWeekday(journeyDate),
    [journeyDate]
  );

  const formattedJourneyDate = useMemo(
    () => formatJourneyDateDisplay(journeyDate),
    [journeyDate]
  );

  const submittedRouteResults = useMemo((): PanIndiaRouteSearchResult | RealTimetableRouteSearchResult | null => {
    if (!submittedRoutePair) return null;
    if (isRealTimetableActive && realTimetable) {
      return searchRealTimetableRoutes(
        realTimetable.trains,
        submittedRoutePair.from,
        submittedRoutePair.to,
        {
          activeCorridorId: corridorId,
          journeyDate,
          todayIsoDate,
          currentTimeMinutes: effectiveIstWholeMins,
          stationIndex: realTimetable.stationIndex,
        }
      );
    }
    return searchPanIndiaRoutes(submittedRoutePair.from, submittedRoutePair.to, {
      activeCorridorId: corridorId,
      journeyDate,
      todayIsoDate,
      currentTimeMinutes: effectiveIstWholeMins,
    });
  }, [
    corridorId,
    effectiveIstWholeMins,
    isRealTimetableActive,
    journeyDate,
    realTimetable,
    submittedRoutePair,
    todayIsoDate,
  ]);

  const fromSuggestions = useMemo(
    () => (focusedField === 'FROM' ? getStationSuggestions(fromQuery, 6) : []),
    [focusedField, fromQuery]
  );

  const toSuggestions = useMemo(
    () => (focusedField === 'TO' ? getStationSuggestions(toQuery, 6) : []),
    [focusedField, toQuery]
  );

  const activeSubmittedTrainTerm = (submittedTrainQuery ?? '').trim();
  const parsedOdInTrainTab = useMemo(
    () => parseOriginDestinationQuery(activeSubmittedTrainTerm),
    [activeSubmittedTrainTerm]
  );

  const trainTabOdResults = useMemo((): PanIndiaRouteSearchResult | RealTimetableRouteSearchResult | null => {
    if (!parsedOdInTrainTab) return null;
    if (isRealTimetableActive && realTimetable) {
      return searchRealTimetableRoutes(
        realTimetable.trains,
        parsedOdInTrainTab.fromQuery,
        parsedOdInTrainTab.toQuery,
        {
          activeCorridorId: corridorId,
          journeyDate,
          todayIsoDate,
          currentTimeMinutes: effectiveIstWholeMins,
          stationIndex: realTimetable.stationIndex,
        }
      );
    }
    return searchPanIndiaRoutes(parsedOdInTrainTab.fromQuery, parsedOdInTrainTab.toQuery, {
      activeCorridorId: corridorId,
    });
  }, [
    corridorId,
    effectiveIstWholeMins,
    isRealTimetableActive,
    journeyDate,
    parsedOdInTrainTab,
    realTimetable,
    todayIsoDate,
  ]);

  const realDirectTrainMatches = useMemo(() => {
    if (!isRealTimetableActive || !realTimetable || !activeSubmittedTrainTerm || parsedOdInTrainTab) {
      return [];
    }
    return searchRealTrainsByQuery(realTimetable.trains, activeSubmittedTrainTerm, {
      activeCorridorId: corridorId,
      stationIndex: realTimetable.stationIndex,
    });
  }, [activeSubmittedTrainTerm, corridorId, isRealTimetableActive, parsedOdInTrainTab, realTimetable]);

  const { directMatches, crossCorridorMatches } = useMemo(() => {
    if (!activeSubmittedTrainTerm || parsedOdInTrainTab) {
      return { directMatches: [] as Train[], crossCorridorMatches: [] as ReturnType<typeof searchAllCorridorTrains> };
    }
    return resolveTrainTabFallbackMatches({
      query: activeSubmittedTrainTerm,
      isRealTimetableActive,
      realDirectMatchCount: realDirectTrainMatches.length,
      trains,
      corridorId,
    });
  }, [
    activeSubmittedTrainTerm,
    corridorId,
    isRealTimetableActive,
    parsedOdInTrainTab,
    realDirectTrainMatches.length,
    trains,
  ]);

  const matchingCorridors = useMemo(() => {
    if (!activeSubmittedTrainTerm || parsedOdInTrainTab) return [];
    return searchCorridors(activeSubmittedTrainTerm).slice(0, 8);
  }, [activeSubmittedTrainTerm, parsedOdInTrainTab]);

  const [liveTrainFallback, setLiveTrainFallback] = useState<{
    query: string;
    status: 'idle' | 'loading' | 'done';
    matches: RealTimetableRouteMatch[];
  }>({ query: '', status: 'idle', matches: [] });
  const liveLookupTokenRef = useRef(0);
  const corridorIdRef = useRef(corridorId);
  corridorIdRef.current = corridorId;
  const stationIndexRef = useRef(realTimetable?.stationIndex ?? null);
  stationIndexRef.current = realTimetable?.stationIndex ?? null;
  const onPreviewSearchRouteRef = useRef(onPreviewSearchRoute);
  onPreviewSearchRouteRef.current = onPreviewSearchRoute;
  const onLiveSearchPendingChangeRef = useRef(onLiveSearchPendingChange);
  onLiveSearchPendingChangeRef.current = onLiveSearchPendingChange;

  const hasLocalTrainMatches =
    realDirectTrainMatches.length > 0 ||
    directMatches.length > 0 ||
    crossCorridorMatches.length > 0;

  useEffect(() => {
    const reqToken = ++liveLookupTokenRef.current;

    if (
      modeTab !== 'TRAIN' ||
      !activeSubmittedTrainTerm ||
      parsedOdInTrainTab ||
      hasLocalTrainMatches ||
      !isFiveDigitTrainQuery(activeSubmittedTrainTerm) ||
      !hasConfiguredLiveFeedProviders()
    ) {
      onLiveSearchPendingChangeRef.current?.(null);
      setLiveTrainFallback((prev) =>
        prev.status === 'idle' && prev.matches.length === 0
          ? prev
          : { query: '', status: 'idle', matches: [] }
      );
      return;
    }

    let cancelled = false;
    onLiveSearchPendingChangeRef.current?.(activeSubmittedTrainTerm);
    setLiveTrainFallback({
      query: activeSubmittedTrainTerm,
      status: 'loading',
      matches: [],
    });

    void lookupLiveTrainByFiveDigitNumber({
      trainNumber: activeSubmittedTrainTerm,
      corridorId: corridorIdRef.current ?? 'SBC-MAS',
      stationIndex: stationIndexRef.current,
    })
      .then((matches) => {
        if (cancelled || liveLookupTokenRef.current !== reqToken) return;
        setLiveTrainFallback({
          query: activeSubmittedTrainTerm,
          status: 'done',
          matches,
        });
        if (matches[0]) {
          onPreviewSearchRouteRef.current?.({
            primaryCorridorId: matches[0].corridorId,
            secondaryCorridorId: null,
            trainNumber: matches[0].trainNumber,
          });
        } else {
          onLiveSearchPendingChangeRef.current?.(null);
        }
      })
      .catch(() => {
        if (cancelled || liveLookupTokenRef.current !== reqToken) return;
        onLiveSearchPendingChangeRef.current?.(null);
        setLiveTrainFallback({
          query: activeSubmittedTrainTerm,
          status: 'done',
          matches: [],
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    activeSubmittedTrainTerm,
    hasLocalTrainMatches,
    modeTab,
    parsedOdInTrainTab,
  ]);

  const liveFallbackMatches =
    liveTrainFallback.query === activeSubmittedTrainTerm ? liveTrainFallback.matches : [];
  const isLiveLookupLoading =
    liveTrainFallback.query === activeSubmittedTrainTerm && liveTrainFallback.status === 'loading';

  const effectiveCorridorClockMins = corridorClockMins ?? 9 * 60 + elapsedSimMins;

  const activeRunMeta = useMemo(() => {
    if (!activeTrain) return null;
    return resolveTrainRunMetadata(activeTrain, selectedRunDay, effectiveCorridorClockMins);
  }, [activeTrain, effectiveCorridorClockMins, selectedRunDay]);

  const triggerLegSelection = (
    trainNumber: string,
    targetCorridorId: string,
    dayOffset: RunDayOffset = 0,
    realMatch?: RealTimetableRouteMatch
  ) => {
    if (realMatch && onSelectRealTrain) {
      onSelectRealTrain(realMatch, dayOffset);
      setExpanded(false);
      onSearchExpandChange?.(false);
      return;
    }
    if (targetCorridorId !== corridorId && onSelectCrossCorridorTrain) {
      onSelectCrossCorridorTrain(trainNumber, targetCorridorId, dayOffset);
    } else {
      onSelectTrainRun(trainNumber, dayOffset);
    }
    setExpanded(false);
    onSearchExpandChange?.(false);
  };

  const triggerTransferSelection = (
    route: PanIndiaTransferRoute,
    legToFocus: 1 | 2,
    dayOffset: RunDayOffset = 0
  ) => {
    if (onSelectTransferJourney) {
      onSelectTransferJourney(route, legToFocus, dayOffset);
      setExpanded(false);
      onSearchExpandChange?.(false);
      return;
    }
    const leg = legToFocus === 1 ? route.leg1 : route.leg2;
    triggerLegSelection(leg.trainNumber, leg.corridorId, dayOffset);
  };

  const executeRouteSearch = (
    fromInput: string,
    toInput: string,
    targetDate = journeyDate
  ) => {
    const cleanFrom = fromInput.trim();
    const cleanTo = toInput.trim();
    if (!cleanFrom || !cleanTo) return;
    setSubmittedRoutePair({ from: cleanFrom, to: cleanTo });
    const result =
      isRealTimetableActive && realTimetable
        ? searchRealTimetableRoutes(realTimetable.trains, cleanFrom, cleanTo, {
            activeCorridorId: corridorId,
            journeyDate: targetDate,
            todayIsoDate,
            currentTimeMinutes: effectiveIstWholeMins,
            stationIndex: realTimetable.stationIndex,
          })
        : searchPanIndiaRoutes(cleanFrom, cleanTo, {
            activeCorridorId: corridorId,
            journeyDate: targetDate,
            todayIsoDate,
            currentTimeMinutes: effectiveIstWholeMins,
          });
    onPreviewSearchRoute?.(buildPreviewFromSearchResult(result));
    const fCode = result.fromCodes[0];
    const tCode = result.toCodes[0];
    if (fCode && tCode && fCode !== tCode) {
      onSearchBetweenStations?.(fCode, tCode);
    }
  };

  const handleRouteFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    executeRouteSearch(fromQuery, toQuery);
  };

  const handleQuickChipClick = (from: string, to: string) => {
    setModeTab('ROUTE');
    setFromQuery(from);
    setToQuery(to);
    setFocusedField(null);
    executeRouteSearch(from, to);
  };

  const handleSwapStations = () => {
    const nextFrom = toQuery;
    const nextTo = fromQuery;
    setFromQuery(nextFrom);
    setToQuery(nextTo);
    if (submittedRoutePair && nextFrom.trim() && nextTo.trim()) {
      executeRouteSearch(nextFrom, nextTo);
    }
  };

  const handleClearRouteSearch = () => {
    setFromQuery('');
    setToQuery('');
    setSubmittedRoutePair(null);
    onPreviewSearchRoute?.(null);
  };

  const handleOpenSearch = () => {
    setDraftDayOffset(selectedRunDay);
    setExpanded((prev) => {
      const next = !prev;
      onSearchExpandChange?.(next);
      return next;
    });
  };

  const handleDirectFindSubmit = (e: FormEvent) => {
    e.preventDefault();
    const clean = trainQuery.trim();
    if (!clean) return;
    setSubmittedTrainQuery(clean);

    const parsedOd = parseOriginDestinationQuery(clean);
    if (parsedOd) {
      const odRes =
        isRealTimetableActive && realTimetable
          ? searchRealTimetableRoutes(
              realTimetable.trains,
              parsedOd.fromQuery,
              parsedOd.toQuery,
              {
                activeCorridorId: corridorId,
                journeyDate,
                todayIsoDate,
                currentTimeMinutes: effectiveIstWholeMins,
                stationIndex: realTimetable.stationIndex,
              }
            )
          : searchPanIndiaRoutes(parsedOd.fromQuery, parsedOd.toQuery, {
              activeCorridorId: corridorId,
            });
      onPreviewSearchRoute?.(buildPreviewFromSearchResult(odRes));
      return;
    }

    if (isRealTimetableActive && realTimetable) {
      const realFirst = searchRealTrainsByQuery(realTimetable.trains, clean, {
        activeCorridorId: corridorId,
        stationIndex: realTimetable.stationIndex,
      })[0];
      if (realFirst) {
        onPreviewSearchRoute?.({
          primaryCorridorId: realFirst.corridorId,
          secondaryCorridorId: null,
          trainNumber: realFirst.trainNumber,
        });
        return;
      }
    }

    const crossFirst = searchAllCorridorTrains(clean, corridorId)[0];
    if (crossFirst) {
      onPreviewSearchRoute?.({
        primaryCorridorId: crossFirst.corridorId,
        secondaryCorridorId: null,
        trainNumber: crossFirst.trainNumber,
      });
      return;
    }
    const corridorFirst = searchCorridors(clean)[0];
    if (corridorFirst) {
      onPreviewSearchRoute?.({ primaryCorridorId: corridorFirst.id, secondaryCorridorId: null });
    }
  };

  const handlePickDirectTrain = (trainNumber: string) => {
    onSelectTrainRun(trainNumber, draftDayOffset);
    setExpanded(false);
    onSearchExpandChange?.(false);
  };

  const handlePickCrossCorridorTrain = (trainNumber: string, targetCorridorId: string) => {
    onSelectCrossCorridorTrain?.(trainNumber, targetCorridorId, draftDayOffset);
    setExpanded(false);
    onSearchExpandChange?.(false);
  };

  const getDepartureBadgeClass = (kind: 'UPCOMING' | 'EN_ROUTE' | 'DEPARTED'): string => {
    if (kind === 'EN_ROUTE') {
      return 'border-amber-500/45 bg-amber-500/15 text-amber-300 font-semibold';
    }
    if (kind === 'DEPARTED') {
      return 'border-slate-700 bg-slate-800/80 text-slate-400';
    }
    return 'border-sky-500/35 bg-sky-500/10 text-sky-300';
  };

  const renderDirectLegCard = (
    m: PanIndiaLegMatch | RealTimetableRouteMatch,
    dayOffset: RunDayOffset = 0
  ) => {
    const liveCardOverlay = liveStatusByTrain?.[m.trainNumber];
    const depLivePayload =
      liveCardOverlay?.source === 'live'
        ? {
            delayMinutes: liveCardOverlay.delayMinutes,
            originCode: liveCardOverlay.originCode,
            currentStationCode: liveCardOverlay.currentStationCode,
          }
        : null;
    const depStatus = isTodayJourney
      ? getLegDepartureStatus(m, effectiveIstWholeMins, timeFormat, depLivePayload)
      : null;
    const realMatch = 'dataSource' in m && m.dataSource === 'REAL_TIMETABLE' ? m : undefined;

    const displayName =
      (liveCardOverlay?.source === 'live' && liveCardOverlay.trainName?.trim()) || m.name;

    return (
      <button
        key={`${m.corridorId}:${m.trainNumber}:${m.fromCode}:${m.toCode}`}
        type="button"
        onClick={() => triggerLegSelection(m.trainNumber, m.corridorId, dayOffset, realMatch)}
        className={`flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/80 px-3 py-2 text-left transition-all hover:border-sky-400/70 hover:bg-slate-900 ${
          depStatus?.kind === 'DEPARTED' ? 'opacity-65 hover:opacity-95' : ''
        }`}
      >
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-xs font-bold text-sky-300">{m.trainNumber}</span>
            <span className="truncate text-xs font-semibold text-slate-100">{displayName}</span>
            {realMatch?.isLiveTimetable && (
              <span className="rounded border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-emerald-200">
                Live Timetable
              </span>
            )}
            <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[9px] text-slate-300">
              {m.category}
            </span>
            <span className="rounded border border-cyan-500/35 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[9px] text-cyan-200">
              #{m.corridorNumber} {m.corridorId}
            </span>
            <span className="rounded border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 font-mono text-[9px] text-emerald-300">
              {formatRunningDaysBadge(m.runningDays, selectedWeekday)}
            </span>
            {depStatus && (
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[9px] ${getDepartureBadgeClass(
                  depStatus.kind
                )}`}
              >
                {depStatus.label}
              </span>
            )}
          </div>
          <div className="mt-0.5 text-[10px] text-slate-400">
            {m.fromCode}
            {m.fromPlatform !== undefined ? ` (PF ${m.fromPlatform})` : ''} → {m.toCode}
            {m.toPlatform !== undefined ? ` (PF ${m.toPlatform})` : ''} · {m.distanceKm} km ·{' '}
            {m.haltsInBetween} {m.haltsInBetween === 1 ? 'halt' : 'halts'}
          </div>
        </div>

        <div className="shrink-0 text-right">
          <div className="font-mono text-xs font-semibold text-slate-100">
            {formatClockTime(m.departureTime, timeFormat)} →{' '}
            {formatClockTime(m.arrivalTime, timeFormat)}
            {m.dayShift > 0 && (
              <span className="ml-1 text-[10px] text-amber-300">+{m.dayShift}d</span>
            )}
          </div>
          <div className="font-mono text-[10px] text-emerald-300">{m.durationFormatted}</div>
        </div>
      </button>
    );
  };

  const renderTransferCard = (route: PanIndiaTransferRoute, dayOffset: RunDayOffset = 0) => {
    const leg1Status = isTodayJourney
      ? getLegDepartureStatus(route.leg1, effectiveIstWholeMins, timeFormat)
      : null;

    return (
      <div
        key={route.id}
        role="button"
        tabIndex={0}
        onClick={() => triggerTransferSelection(route, 1, dayOffset)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            triggerTransferSelection(route, 1, dayOffset);
          }
        }}
        className={`cursor-pointer rounded-lg border border-amber-500/35 bg-amber-950/15 px-3 py-2 text-left transition-all hover:border-amber-400/75 hover:bg-amber-950/30 ${
          leg1Status?.kind === 'DEPARTED' ? 'opacity-65 hover:opacity-95' : ''
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded border border-amber-400/45 bg-amber-500/20 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-200">
              Transfer via {route.transferCode}
            </span>
            <span className="text-[11px] font-medium text-slate-200">{route.transferName}</span>
            {leg1Status && (
              <span
                className={`rounded border px-1.5 py-0.5 font-mono text-[9px] ${getDepartureBadgeClass(
                  leg1Status.kind
                )}`}
              >
                {leg1Status.label}
              </span>
            )}
          </div>
          <span className="shrink-0 font-mono text-[10px] font-semibold text-emerald-300">
            {route.totalDistanceKm} km · {route.totalDurationFormatted} total
          </span>
        </div>

        <div className="mt-1.5 flex flex-col gap-1 text-[10px]">
          <div className="flex items-center justify-between gap-2 rounded bg-slate-900/75 px-2 py-1">
            <div className="min-w-0 truncate text-slate-200">
              <span className="font-mono font-bold text-sky-300">Leg 1</span> ·{' '}
              <span className="font-mono text-cyan-200">
                #{route.leg1.corridorNumber} {route.leg1.corridorId}
              </span>{' '}
              · <span className="font-mono">{route.leg1.trainNumber}</span> {route.leg1.name}{' '}
              <span className="ml-1 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-emerald-300">
                {formatRunningDaysBadge(route.leg1.runningDays, selectedWeekday)}
              </span>
            </div>
            <span className="shrink-0 font-mono text-slate-200">
              {route.leg1.fromCode} {formatClockTime(route.leg1.departureTime, timeFormat)} →{' '}
              {route.leg1.toCode} {formatClockTime(route.leg1.arrivalTime, timeFormat)}
            </span>
          </div>

          <div className="flex items-center justify-between px-2 text-[10px] text-amber-300/90">
            <span>
              Change at {route.transferCode} ({route.transferName}) · Layover {route.waitFormatted}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                triggerTransferSelection(route, 2, dayOffset);
              }}
              className="rounded border border-cyan-500/45 bg-cyan-500/15 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-cyan-200 hover:bg-cyan-500/30"
            >
              Jump to Leg 2
            </button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded bg-slate-900/75 px-2 py-1">
            <div className="min-w-0 truncate text-slate-200">
              <span className="font-mono font-bold text-cyan-300">Leg 2</span> ·{' '}
              <span className="font-mono text-cyan-200">
                #{route.leg2.corridorNumber} {route.leg2.corridorId}
              </span>{' '}
              · <span className="font-mono">{route.leg2.trainNumber}</span> {route.leg2.name}{' '}
              <span className="ml-1 rounded bg-slate-800 px-1 py-0.5 font-mono text-[9px] text-emerald-300">
                {formatRunningDaysBadge(route.leg2.runningDays, selectedWeekday)}
              </span>
            </div>
            <span className="shrink-0 font-mono text-slate-200">
              {route.leg2.fromCode} {formatClockTime(route.leg2.departureTime, timeFormat)} →{' '}
              {route.leg2.toCode} {formatClockTime(route.leg2.arrivalTime, timeFormat)}
            </span>
          </div>
        </div>
      </div>
    );
  };

  const renderPanIndiaRouteResultsDrawer = (
    result: PanIndiaRouteSearchResult | RealTimetableRouteSearchResult,
    dayOffset: RunDayOffset
  ) => {
    const hasDirect = result.directMatches.length > 0;
    const transferMatches = 'transferMatches' in result ? result.transferMatches : [];
    const hasTransfer = transferMatches.length > 0;

    return (
      <div className="rail-scrollbar flex max-h-64 flex-col gap-2 overflow-y-auto pr-2">
        {(formattedJourneyDate || result.fromCodes.length > 0) && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-1.5 text-[10px] text-slate-300">
            {formattedJourneyDate && (
              <span className="font-semibold text-sky-200">
                Schedule for {formattedJourneyDate}
              </span>
            )}
            <span className="font-mono text-slate-400">
              {result.fromCodes.slice(0, 3).join('/')} → {result.toCodes.slice(0, 3).join('/')}
            </span>
          </div>
        )}
        {!hasDirect && !hasTransfer ? (
          <div className="rounded-lg border border-dashed border-slate-700 bg-slate-900/60 px-4 py-4 text-center">
            <div className="text-xs font-semibold text-slate-200">
              No direct or 1-transfer route found
            </div>
            <p className="mt-1 text-[11px] text-slate-400">
              Try major city hubs like <span className="text-sky-300">Bengaluru (SBC)</span>,{' '}
              <span className="text-sky-300">Goa (MAO / VSG)</span>,{' '}
              <span className="text-sky-300">Mumbai (CSMT)</span>,{' '}
              <span className="text-sky-300">Delhi (NDLS)</span>, or{' '}
              <span className="text-sky-300">Chennai (MAS)</span>, or break the trip at a junction
              like <span className="font-mono text-amber-300">UBL</span>,{' '}
              <span className="font-mono text-amber-300">BZA</span>, or{' '}
              <span className="font-mono text-amber-300">NGP</span>.
            </p>
          </div>
        ) : (
          <>
            {hasDirect && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wider text-sky-300">
                  <span>Direct Journeys ({result.directMatches.length})</span>
                  <span className="font-mono text-slate-400">
                    {result.fromCodes.slice(0, 3).join('/')} → {result.toCodes.slice(0, 3).join('/')}
                  </span>
                </div>
                {result.directMatches.map((m) => renderDirectLegCard(m, dayOffset))}
              </div>
            )}

            {hasTransfer && (
              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between px-0.5 text-[10px] font-semibold uppercase tracking-wider text-amber-300">
                  <span>1-Transfer Journeys ({transferMatches.length})</span>
                  <span className="font-mono text-slate-400">
                    Click card for Leg 1 · both legs highlighted on map
                  </span>
                </div>
                {transferMatches.map((r) => renderTransferCard(r, dayOffset))}
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  const searchPanelBody = (
    <div
      className={`pointer-events-auto rounded-2xl border border-rail-border bg-slate-950/92 p-4 shadow-2xl backdrop-blur-md ${
        landingMode ? 'w-[min(95vw,47rem)]' : 'mt-2 w-[min(95vw,45rem)]'
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
        <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5">
          <button
            type="button"
            onClick={() => setModeTab('ROUTE')}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
              modeTab === 'ROUTE'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Station to Station
          </button>
          <button
            type="button"
            onClick={() => setModeTab('TRAIN')}
            className={`rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
              modeTab === 'TRAIN'
                ? 'bg-sky-500 text-slate-950'
                : 'text-slate-300 hover:text-white'
            }`}
          >
            Train # / Name
          </button>
        </div>

        <div className="flex items-center gap-2">
          <div
            role="group"
            aria-label="Time format"
            className="flex items-center rounded-md border border-slate-700/80 bg-slate-900 p-0.5 font-mono text-[10px]"
          >
            {(['12h', '24h'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => handleToggleTimeFormat(fmt)}
                aria-pressed={timeFormat === fmt}
                className={`rounded px-2 py-0.5 font-semibold transition-colors ${
                  timeFormat === fmt
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-slate-400 hover:text-slate-100'
                }`}
              >
                {fmt}
              </button>
            ))}
          </div>
          {!landingMode && (
            <button
              type="button"
              onClick={() => {
                setExpanded(false);
                onSearchExpandChange?.(false);
              }}
              className="rounded px-2 py-1 text-xs text-slate-400 hover:bg-slate-800 hover:text-slate-100"
            >
              Close
            </button>
          )}
        </div>
      </div>

      {/* Quick Example Route Chips */}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          Try:
        </span>
        {QUICK_ROUTE_CHIPS.map((chip) => {
          const activeChip =
            submittedRoutePair?.from.toLowerCase() === chip.from.toLowerCase() &&
            submittedRoutePair?.to.toLowerCase() === chip.to.toLowerCase();
          return (
            <button
              key={chip.label}
              type="button"
              onClick={() => handleQuickChipClick(chip.from, chip.to)}
              className={`rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                activeChip
                  ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                  : 'border-slate-700 bg-slate-900/80 text-slate-300 hover:border-sky-400/60 hover:text-sky-200'
              }`}
            >
              {chip.label}
            </button>
          );
        })}
      </div>

      {modeTab === 'ROUTE' ? (
        <form onSubmit={handleRouteFormSubmit} className="mt-3 flex flex-col gap-2.5">
          <datalist id="pan-india-station-datalist">
            {QUICK_CITY_OPTIONS.map((city) => (
              <option key={`city-${city}`} value={formatTitleCase(city)}>
                City Hub ({CITY_STATE_STATION_ALIASES[city]?.join(', ')})
              </option>
            ))}
            {PAN_INDIA_STATIONS.map((s) => (
              <option key={s.code} value={s.code}>
                {s.code} — {s.name}
              </option>
            ))}
          </datalist>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)_auto_auto] sm:items-end">
            <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              From Station / City
              <input
                type="text"
                list="pan-india-station-datalist"
                value={fromQuery}
                onFocus={() => setFocusedField('FROM')}
                onBlur={() =>
                  setTimeout(() => setFocusedField((f) => (f === 'FROM' ? null : f)), 150)
                }
                onChange={(e) => {
                  setFromQuery(e.target.value);
                  if (submittedRoutePair) setSubmittedRoutePair(null);
                }}
                placeholder="Bengaluru, SBC, Nellore..."
                aria-label="From Station"
                className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-100 placeholder-slate-500 outline-none focus:border-sky-400"
              />
            </label>

            <button
              type="button"
              onClick={handleSwapStations}
              title="Swap From & To stations"
              aria-label="Swap stations"
              className="flex h-8 shrink-0 items-center justify-center rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-bold text-sky-300 hover:border-sky-400 hover:bg-slate-800"
            >
              ⇄
            </button>

            <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              To Station / City
              <input
                type="text"
                list="pan-india-station-datalist"
                value={toQuery}
                onFocus={() => setFocusedField('TO')}
                onBlur={() =>
                  setTimeout(() => setFocusedField((f) => (f === 'TO' ? null : f)), 150)
                }
                onChange={(e) => {
                  setToQuery(e.target.value);
                  if (submittedRoutePair) setSubmittedRoutePair(null);
                }}
                placeholder="Goa, MAO, Mumbai..."
                aria-label="To Station"
                className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs font-medium text-slate-100 placeholder-slate-500 outline-none focus:border-sky-400"
              />
            </label>

            <label className="flex flex-col gap-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Journey Date
              <input
                type="date"
                value={journeyDate}
                onChange={(e) => {
                  const nextDate = e.target.value;
                  setJourneyDate(nextDate);
                  if (submittedRoutePair) {
                    executeRouteSearch(submittedRoutePair.from, submittedRoutePair.to, nextDate);
                  }
                }}
                aria-label="Journey Date"
                className="h-8 rounded-lg border border-slate-700 bg-slate-900 px-2 font-mono text-xs text-slate-100 outline-none focus:border-sky-400 [color-scheme:dark]"
              />
            </label>

            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="submit"
                disabled={!fromQuery.trim() || !toQuery.trim()}
                className="h-8 whitespace-nowrap shrink-0 rounded-lg bg-sky-500 px-3.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Search Routes
              </button>
              {(fromQuery || toQuery || submittedRoutePair) && (
                <button
                  type="button"
                  onClick={handleClearRouteSearch}
                  className="h-8 whitespace-nowrap shrink-0 rounded-lg border border-slate-700 bg-slate-900 px-2.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          {/* Inline autocomplete suggestions while editing */}
          {(fromSuggestions.length > 0 || toSuggestions.length > 0) && (
            <div className="flex flex-wrap items-center gap-1">
              {fromSuggestions.map((st) => (
                <button
                  key={`from-${st.code}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setFromQuery(st.code);
                    setFocusedField(null);
                  }}
                  className="rounded border border-sky-500/40 bg-sky-950/40 px-2 py-0.5 text-[10px] text-sky-200 hover:bg-sky-900/60"
                >
                  From: {st.code} ({st.name})
                </button>
              ))}
              {toSuggestions.map((st) => (
                <button
                  key={`to-${st.code}`}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    setToQuery(st.code);
                    setFocusedField(null);
                  }}
                  className="rounded border border-emerald-500/40 bg-emerald-950/40 px-2 py-0.5 text-[10px] text-emerald-200 hover:bg-emerald-900/60"
                >
                  To: {st.code} ({st.name})
                </button>
              ))}
            </div>
          )}

          {/* Results Drawer: hidden on initial landing until Search submitted or quick chip clicked */}
          {submittedRouteResults && renderPanIndiaRouteResultsDrawer(submittedRouteResults, 0)}
        </form>
      ) : (
        <form onSubmit={handleDirectFindSubmit} className="mt-3 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={trainQuery}
              onChange={(e) => {
                setTrainQuery(e.target.value);
                if (submittedTrainQuery !== null) setSubmittedTrainQuery(null);
              }}
              placeholder='Train #, name, corridor (#87 UBL-VSG), or "Bengaluru to Goa"...'
              aria-label="Train Number or Name"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-400"
            />
            {(trainQuery || submittedTrainQuery) && (
              <button
                type="button"
                onClick={() => {
                  setTrainQuery('');
                  setSubmittedTrainQuery(null);
                  onPreviewSearchRoute?.(null);
                  onClearHighlight?.();
                }}
                className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-800 hover:text-white"
              >
                Clear
              </button>
            )}
            <button
              type="submit"
              disabled={!trainQuery.trim()}
              className="rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 transition-colors hover:bg-sky-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              Find
            </button>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Run Start Day
            </span>
            <div className="flex items-center gap-1 rounded-lg bg-slate-900 p-0.5">
              {RUN_DAY_OPTIONS.map(({ dayOffset, label }) => (
                <button
                  key={dayOffset}
                  type="button"
                  onClick={() => {
                    setDraftDayOffset(dayOffset);
                    if (!landingMode && activeTrain) {
                      onChangeRunDay?.(dayOffset);
                    }
                  }}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold transition-colors ${
                    draftDayOffset === dayOffset
                      ? 'bg-amber-400 text-slate-950'
                      : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {submittedTrainQuery !== null &&
            (trainTabOdResults ? (
              renderPanIndiaRouteResultsDrawer(trainTabOdResults, draftDayOffset)
            ) : (
              <div className="rail-scrollbar flex max-h-56 flex-col gap-1.5 overflow-y-auto pr-2">
                {directMatches.length === 0 &&
                realDirectTrainMatches.length === 0 &&
                liveFallbackMatches.length === 0 &&
                crossCorridorMatches.length === 0 &&
                matchingCorridors.length === 0 ? (
                  isLiveLookupLoading ? (
                    <div className="rounded-lg border border-sky-500/35 bg-sky-950/20 px-4 py-4 text-center">
                      <div className="text-xs font-semibold text-sky-200">
                        Fetching live schedule for {activeSubmittedTrainTerm}…
                      </div>
                      <p className="mt-1 text-[11px] text-slate-400">
                        Not found in the offline snapshot — checking live Indian Railways timetable.
                      </p>
                    </div>
                  ) : (
                    <div className="rounded-lg border border-dashed border-slate-700 bg-slate-900/60 px-4 py-4 text-center">
                      <div className="text-xs font-semibold text-slate-200">
                        {formatTrainNotFoundMessage(activeSubmittedTrainTerm)}
                      </div>
                      <p className="mt-1 text-[11px] text-slate-400">
                        Newer or renumbered services may be missing from the local timetable
                        snapshot. Try another train number (e.g. 12623, 12759, 22646) or switch to{' '}
                        <span className="text-sky-300">Station to Station</span> search.
                      </p>
                    </div>
                  )
                ) : (
                  <>
                    {onSelectCorridor &&
                      matchingCorridors.map((entry) => (
                        <button
                          key={`corridor-${entry.id}`}
                          type="button"
                          onClick={() => {
                            onSelectCorridor(entry.id);
                            setExpanded(false);
                            onSearchExpandChange?.(false);
                          }}
                          className="flex items-center justify-between gap-3 rounded-lg border border-sky-500/35 bg-sky-950/25 px-3 py-2 text-left transition-colors hover:border-sky-400 hover:bg-sky-950/45"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-sky-300">
                                #{entry.corridorNumber}
                              </span>
                              <span className="truncate text-xs font-semibold text-slate-100">
                                {entry.shortLabel} · {entry.name}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[10px] text-sky-200/80">
                              Corridor · {entry.totalDistanceKm} km · {entry.zones.join(' / ')}
                            </div>
                          </div>

                          <span className="shrink-0 rounded-md border border-sky-400/45 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-sky-200">
                            #{entry.corridorNumber} {entry.id}
                          </span>
                        </button>
                      ))}

                    {realDirectTrainMatches.map((m) => renderDirectLegCard(m, draftDayOffset))}
                    {liveFallbackMatches.map((m) => renderDirectLegCard(m, draftDayOffset))}

                    {directMatches.map((rawTrain) => {
                      const train = applyTrainModelTimetableOverride(rawTrain);
                      const meta = resolveTrainRunMetadata(
                        train,
                        draftDayOffset,
                        effectiveCorridorClockMins
                      );
                      const badgeClass =
                        meta.runStatus === 'LIVE'
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                          : meta.runStatus === 'COMPLETED'
                            ? 'border-slate-600 bg-slate-800 text-slate-300'
                            : 'border-amber-500/40 bg-amber-500/15 text-amber-300';

                      return (
                        <button
                          key={train.trainNumber}
                          type="button"
                          onClick={() => handlePickDirectTrain(train.trainNumber)}
                          className="flex items-center justify-between gap-3 rounded-lg border border-slate-800 bg-slate-900/75 px-3 py-2 text-left transition-colors hover:border-sky-400/70 hover:bg-slate-900"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono text-xs font-bold text-sky-300">
                                {train.trainNumber}
                              </span>
                              <span className="truncate text-xs font-semibold text-slate-100">
                                {train.name}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[10px] text-slate-400">
                              {meta.originCode} {formatClockTime(meta.scheduledDep, timeFormat)} →{' '}
                              {meta.destinationCode} {formatClockTime(meta.scheduledArr, timeFormat)}
                              {meta.spansMidnight ? ' (+1d overnight)' : ''}
                            </div>
                          </div>

                          <span
                            className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[10px] font-semibold ${badgeClass}`}
                          >
                            {meta.runDayLabel} · {meta.runStatus}
                          </span>
                        </button>
                      );
                    })}

                    {crossCorridorMatches.map((entry) => (
                      <button
                        key={`${entry.corridorId}-${entry.trainNumber}`}
                        type="button"
                        onClick={() =>
                          handlePickCrossCorridorTrain(entry.trainNumber, entry.corridorId)
                        }
                        className="flex items-center justify-between gap-3 rounded-lg border border-cyan-500/35 bg-cyan-950/30 px-3 py-2 text-left transition-colors hover:border-cyan-400 hover:bg-cyan-950/50"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-cyan-300">
                              {entry.trainNumber}
                            </span>
                            <span className="truncate text-xs font-semibold text-slate-100">
                              {entry.name}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[10px] text-cyan-200/80">
                            Switch to corridor &amp; highlight route on 3D map
                          </div>
                        </div>

                        <span className="shrink-0 rounded-md border border-cyan-400/45 bg-cyan-500/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-200">
                          {formatCorridorIdWithNumber(entry.corridorId)}
                        </span>
                      </button>
                    ))}
                  </>
                )}
              </div>
            ))}
        </form>
      )}
    </div>
  );

  if (landingMode) {
    return (
      <div className="pointer-events-none flex flex-col items-center">
        {searchPanelBody}
      </div>
    );
  }

  const statusColor =
    activeTelemetry?.status === 'RUNNING'
      ? 'bg-emerald-400'
      : activeTelemetry?.status === 'SIGNAL_ESTIMATED'
        ? 'bg-rose-400'
        : 'bg-amber-400';

  const isPreDepartureUnstarted =
    activeLifecycleState === 'PRE_DEPARTURE' &&
    (liveTrainStatus?.source !== 'live' || Boolean(liveTrainStatus.notStarted));

  const stationSummary =
    activeLifecycleState === 'NOT_RUNNING_TODAY'
      ? 'Not running today'
      : isPreDepartureUnstarted
        ? activeRunMeta?.scheduledDep && activeRunMeta.scheduledDep !== '--:--'
          ? `Departs ${activeRunMeta.originCode} ${formatClockTime(activeRunMeta.scheduledDep, timeFormat)}`
          : 'Yet to start'
        : activeNextStation?.currentStationCode
          ? `At ${activeNextStation.currentStationCode}${
              activeNextStation.currentPlatform !== null
                ? ` PF ${activeNextStation.currentPlatform}`
                : ''
            }`
          : activeNextStation?.code
            ? `→ ${activeNextStation.code}${
                activeNextStation.platform !== null ? ` PF ${activeNextStation.platform}` : ''
              }`
            : activeRunMeta?.destinationCode
              ? `At ${activeRunMeta.destinationCode}`
              : '--';

  return (
    <div className="pointer-events-none flex flex-col items-center">
      {/* Compact Search + Selected-Train Inspector Bar in Active Corridor View */}
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-xl border border-rail-border bg-rail-panel/92 px-2.5 py-1.5 shadow-2xl backdrop-blur-md">
        {onBackToSearch && (
          <button
            type="button"
            onClick={onBackToSearch}
            className="rounded-lg border border-slate-700 bg-slate-900/90 px-2.5 py-1 text-xs font-semibold text-slate-200 transition-colors hover:border-sky-400/70 hover:text-sky-200"
          >
            ← Back to Search
          </button>
        )}

        <button
          type="button"
          onClick={handleOpenSearch}
          aria-expanded={expanded}
          className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
            expanded
              ? 'border-sky-400 bg-sky-500/20 text-sky-200'
              : 'border-slate-700 bg-slate-900/90 text-slate-200 hover:border-sky-500/70 hover:text-sky-200'
          }`}
        >
          <svg
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            className="h-3.5 w-3.5"
            aria-hidden="true"
          >
            <circle cx="9" cy="9" r="5.5" />
            <path d="m13.5 13.5 3.5 3.5" strokeLinecap="round" />
          </svg>
          <span>Search</span>
        </button>

        {activeTrain && (
          <>
            <span className="h-4 w-px bg-slate-800" />
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className={`h-2 w-2 rounded-full ${statusColor}`} />
              <span className="font-mono font-bold text-sky-300">{activeTrain.trainNumber}</span>
              <span className="max-w-[170px] truncate font-medium text-slate-100">
                {activeTrain.name}
              </span>
              <button
                type="button"
                onClick={() => {
                  setModeTab('TRAIN');
                  setDraftDayOffset(selectedRunDay);
                  setExpanded(true);
                  onSearchExpandChange?.(true);
                }}
                title="Change Run Start Day (Yesterday / Today / Tomorrow)"
                className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-amber-300 transition-colors hover:bg-slate-700"
              >
                {getRunDayLabel(selectedRunDay)}
              </button>
              <span className="text-[11px] text-slate-300">{stationSummary}</span>
              {false && (
                <span className="rounded bg-slate-950/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-300">
                  {Math.round(activeTelemetry?.speedKmph ?? 0)} km/h
                </span>
              )}
            </div>

            <span className="h-4 w-px bg-slate-800" />

            <button
              type="button"
              onClick={() => {
                if (expanded) {
                  setExpanded(false);
                  onSearchExpandChange?.(false);
                }
                onToggleCoachExplorer();
              }}
              aria-pressed={coachExplorerOpen}
              title="Inspect train consist, coaches & seats"
              className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${
                coachExplorerOpen
                  ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                  : 'border-sky-500/50 bg-sky-500/15 text-sky-200 hover:border-sky-400 hover:bg-sky-500/25'
              }`}
            >
              Coach
            </button>

            {liveApiConfigured && onCheckLiveTrainStatus && (
              <button
                type="button"
                onClick={onCheckLiveTrainStatus}
                disabled={liveStatusChecking}
                title={
                  liveTrainStatus?.source === 'live' &&
                  liveTrainStatus.trainNumber === activeTrain.trainNumber
                    ? liveTrainStatus.statusText ?? 'Live status synced'
                    : 'Refresh live running delay'
                }
                className={`whitespace-nowrap rounded-lg border px-2 py-1 font-mono text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                  liveTrainStatus?.source === 'live' &&
                  liveTrainStatus.trainNumber === activeTrain.trainNumber
                    ? liveTrainStatus.delayMinutes > 0
                      ? 'border-amber-400/55 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                      : 'border-emerald-400/55 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                    : 'border-sky-500/45 bg-sky-500/10 text-sky-200 hover:bg-sky-500/20'
                }`}
              >
                {liveStatusChecking
                  ? 'Refreshing…'
                  : liveTrainStatus?.source === 'live' &&
                      liveTrainStatus.trainNumber === activeTrain.trainNumber
                    ? liveTrainStatus.delayMinutes > 0
                      ? `Live +${liveTrainStatus.delayMinutes}m`
                      : 'Live On Time'
                    : 'Refresh Live'}
              </button>
            )}

            {highlightedCorridorId && highlightedTrainNumber && onClearHighlight && (
              <button
                type="button"
                onClick={() => {
                  setTrainQuery('');
                  onClearHighlight();
                }}
                title="Clear corridor highlight"
                className="rounded-lg border border-amber-500/45 bg-amber-500/15 px-2 py-1 text-[11px] font-semibold text-amber-200 transition-colors hover:bg-amber-500/25"
              >
                Clear
              </button>
            )}
          </>
        )}
      </div>

      {/* Consist & Seat Inspector Panel */}
      {coachExplorerOpen && !expanded && coachInspector}

      {!landingMode && liveTrainStatus?.status === 'exhausted' && (
        <div className="pointer-events-auto mt-1.5 flex items-center justify-between gap-2.5 rounded-lg border border-amber-500/35 bg-amber-950/85 px-3 py-1.5 text-[11px] text-amber-200 shadow-lg backdrop-blur-md">
          <span>
            {liveTrainStatus.message ??
              'Live status unavailable — API limit reached. Showing scheduled timetable.'}
          </span>
          {onRetryLiveStatus && (
            <button
              type="button"
              onClick={onRetryLiveStatus}
              className="shrink-0 rounded border border-amber-400/50 bg-amber-500/20 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-100 hover:bg-amber-500/35"
            >
              Retry
            </button>
          )}
        </div>
      )}

      {/* Expandable Train Search Panel */}
      {expanded && searchPanelBody}
    </div>
  );
}
