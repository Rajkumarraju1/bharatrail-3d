/** [stationCode, arr, dep, distanceKm, dayOffset] */
export type RealTrainStopTuple = readonly [
  code: string,
  arr: string | null,
  dep: string | null,
  km: number,
  dayOffset: number,
];

export interface RealTrain {
  number: string;
  name: string;
  type?: string;
  /** Optional operating weekdays (0=Sun..6=Sat); omitted means runs daily */
  runningDays?: readonly number[];
  stops: readonly RealTrainStopTuple[];
}

export interface RealStationIndexEntry {
  code: string;
  name: string;
  lat?: number;
  lng?: number;
  trainIndices?: readonly number[];
}

export interface RealTimetableData {
  trains: readonly RealTrain[];
  stationIndex: Readonly<Record<string, RealStationIndexEntry>> | null;
  source: 'real-timetable' | 'fallback';
}

const REAL_TRAINS_URL = '/data/timetable/realTrains.json';
const REAL_STATION_INDEX_URL = '/data/timetable/stationIndex.json';

let cachedData: RealTimetableData | null = null;
let inFlightLoad: Promise<RealTimetableData> | null = null;

function isValidRealStopTuple(raw: unknown): raw is RealTrainStopTuple {
  if (!Array.isArray(raw) || raw.length < 5) return false;
  const [code, arr, dep, km, dayOffset] = raw;
  return (
    typeof code === 'string' &&
    code.trim().length > 0 &&
    (arr === null || typeof arr === 'string') &&
    (dep === null || typeof dep === 'string') &&
    typeof km === 'number' &&
    Number.isFinite(km) &&
    typeof dayOffset === 'number' &&
    Number.isFinite(dayOffset)
  );
}

function normalizeRealTrain(raw: unknown): RealTrain | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.number !== 'string' || typeof obj.name !== 'string' || !Array.isArray(obj.stops)) {
    return null;
  }
  const number = obj.number.trim();
  const name = obj.name.trim();
  if (!number || !name) return null;

  const stops: RealTrainStopTuple[] = [];
  for (const s of obj.stops) {
    if (!isValidRealStopTuple(s)) continue;
    stops.push([s[0].trim().toUpperCase(), s[1], s[2], s[3], s[4]]);
  }
  if (stops.length < 2) return null;

  let runningDays: number[] | undefined;
  if (Array.isArray(obj.runningDays)) {
    const validDays = obj.runningDays.filter(
      (d): d is number => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 6
    );
    if (validDays.length > 0) {
      runningDays = [...new Set(validDays)].sort((a, b) => a - b);
    }
  }

  return {
    number,
    name,
    type: typeof obj.type === 'string' && obj.type.trim() ? obj.type.trim() : undefined,
    runningDays,
    stops,
  };
}

export function buildStationIndexFromRealTrains(
  trains: readonly RealTrain[]
): Record<string, RealStationIndexEntry> {
  const index: Record<string, RealStationIndexEntry> = {};
  trains.forEach((train, trainIdx) => {
    for (const stop of train.stops) {
      const code = stop[0];
      const existing = index[code];
      if (!existing) {
        index[code] = { code, name: code, trainIndices: [trainIdx] };
      } else {
        const list = existing.trainIndices as number[] | undefined;
        if (list && list[list.length - 1] !== trainIdx) {
          list.push(trainIdx);
        }
      }
    }
  });
  return index;
}

async function fetchJsonSafely(url: string): Promise<unknown | null> {
  try {
    const res = await fetch(url, { cache: 'no-cache' });
    if (!res.ok) return null;
    const contentType = res.headers?.get?.('content-type') ?? '';
    // Guard against SPA index.html 200 fallbacks when JSON is absent
    if (contentType && contentType.includes('text/html')) {
      return null;
    }
    return (await res.json()) as unknown;
  } catch {
    return null;
  }
}

export function getCachedRealTimetable(): RealTimetableData | null {
  return cachedData;
}

export function clearRealTimetableCache(): void {
  cachedData = null;
  inFlightLoad = null;
}

/**
 * Loads `/data/timetable/realTrains.json` (and optional `/data/timetable/stationIndex.json`)
 * once into an in-memory cache. Gracefully falls back with `{ trains: [], source: 'fallback' }`
 * when no compiled real timetable file is present on disk.
 */
export async function loadRealTimetable(): Promise<RealTimetableData> {
  if (cachedData) return cachedData;
  if (inFlightLoad) return inFlightLoad;

  inFlightLoad = (async (): Promise<RealTimetableData> => {
    try {
      const rawTrainsPayload = await fetchJsonSafely(REAL_TRAINS_URL);
      const rawList = Array.isArray(rawTrainsPayload)
        ? rawTrainsPayload
        : rawTrainsPayload &&
            typeof rawTrainsPayload === 'object' &&
            Array.isArray((rawTrainsPayload as Record<string, unknown>).trains)
          ? ((rawTrainsPayload as Record<string, unknown>).trains as unknown[])
          : null;

      if (!rawList || rawList.length === 0) {
        cachedData = { trains: [], stationIndex: null, source: 'fallback' };
        return cachedData;
      }

      const trains: RealTrain[] = [];
      for (const item of rawList) {
        const normalized = normalizeRealTrain(item);
        if (normalized) trains.push(normalized);
      }

      if (trains.length === 0) {
        cachedData = { trains: [], stationIndex: null, source: 'fallback' };
        return cachedData;
      }

      const rawStationPayload = await fetchJsonSafely(REAL_STATION_INDEX_URL);
      let stationIndex: Record<string, RealStationIndexEntry> | null = null;
      if (
        rawStationPayload &&
        typeof rawStationPayload === 'object' &&
        !Array.isArray(rawStationPayload)
      ) {
        const parsed: Record<string, RealStationIndexEntry> = {};
        for (const [rawCode, entry] of Object.entries(
          rawStationPayload as Record<string, unknown>
        )) {
          if (!entry || typeof entry !== 'object') continue;
          const rec = entry as Record<string, unknown>;
          const code = (typeof rec.code === 'string' ? rec.code : rawCode).trim().toUpperCase();
          if (!code) continue;
          const latVal =
            typeof rec.lat === 'number' && Number.isFinite(rec.lat) ? rec.lat : undefined;
          const lngVal =
            typeof rec.lng === 'number' && Number.isFinite(rec.lng) ? rec.lng : undefined;
          parsed[code] = {
            code,
            name: typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : code,
            ...(latVal !== undefined && lngVal !== undefined ? { lat: latVal, lng: lngVal } : {}),
            trainIndices: Array.isArray(rec.trainIndices)
              ? rec.trainIndices.filter((n): n is number => typeof n === 'number')
              : undefined,
          };
        }
        if (Object.keys(parsed).length > 0) {
          stationIndex = parsed;
        }
      }

      if (!stationIndex) {
        stationIndex = buildStationIndexFromRealTrains(trains);
      }

      cachedData = {
        trains,
        stationIndex,
        source: 'real-timetable',
      };
      return cachedData;
    } catch {
      cachedData = { trains: [], stationIndex: null, source: 'fallback' };
      return cachedData;
    }
  })().finally(() => {
    inFlightLoad = null;
  });

  return inFlightLoad;
}
