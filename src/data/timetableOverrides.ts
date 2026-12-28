import type { Station, Train, TrainStop } from '../types/railway';
import type { RealTrain, RealTrainStopTuple } from './realTimetable';

const MINUTES_PER_DAY = 24 * 60;

export interface TimetableOverrideRule {
  /** Train number to override (e.g., '12759') */
  trainNumber: string;
  /** Optional corrected train name */
  name?: string;
  /** Optional corrected train type */
  type?: string;
  /** Optional operating weekdays (0=Sun..6=Sat) */
  runningDays?: readonly number[];
  /** Number of leading stops from the static JSON to replace */
  replacePrefixStopCount?: number;
  /** Station codes explicitly replaced by the override (never leaked as origin or passing) */
  replacesStationCodes?: readonly string[];
  /** Replacement prefix stops (`[code, arr, dep, km, dayOffset]`) */
  prefixStops?: readonly RealTrainStopTuple[];
  /** Distance offset added to preserved downstream stops */
  downstreamKmOffset?: number;
  /** Full replacement stop sequence when the entire route shifted */
  fullStops?: readonly RealTrainStopTuple[];
  /** Human-readable reason for the static correction */
  note?: string;
}

/**
 * Verified timetable corrections for known terminal extensions/shifts in
 * upstream static datasets (e.g., TBM terminal extension of 12759 Charminar Exp).
 */
export const TIMETABLE_OVERRIDES: Readonly<Record<string, TimetableOverrideRule>> = {
  '12759': {
    trainNumber: '12759',
    replacePrefixStopCount: 1,
    replacesStationCodes: ['MAS'],
    prefixStops: [
      ['TBM', null, '17:30', 0, 0],
      ['MS', '18:00', '18:05', 25, 0],
      ['MSB', '18:18', '18:20', 29, 0],
    ],
    downstreamKmOffset: 32,
    note: 'Extended origin from MAS to Tambaram (TBM) via Chennai Egmore (MS) & Chennai Beach (MSB)',
  },
  '12512': {
    trainNumber: '12512',
    name: 'Gorakhpur Rapti Sagar SF Express',
    runningDays: [0, 2, 3],
    replacesStationCodes: ['JHS', 'LJN'],
    fullStops: [
      ['TVCN', null, '06:35', 0, 0],
      ['QLN', '07:32', '07:35', 57.7, 0],
      ['KYJ', '08:18', '08:20', 98.5, 0],
      ['HAD', '08:34', '08:35', 111.4, 0],
      ['AMPA', '08:50', '08:51', 129.7, 0],
      ['ALLP', '09:02', '09:05', 141.9, 0],
      ['SRTL', '09:24', '09:25', 165.7, 0],
      ['ERS', '10:30', '10:35', 199.1, 0],
      ['AWY', '11:05', '11:07', 218.7, 0],
      ['AFK', '11:17', '11:18', 227.8, 0],
      ['CKI', '11:33', '11:34', 243.3, 0],
      ['IJK', '11:44', '11:45', 249.4, 0],
      ['TCR', '12:15', '12:18', 273.3, 0],
      ['WKI', '12:38', '12:39', 290.1, 0],
      ['OTP', '13:19', '13:20', 319.8, 0],
      ['PGT', '13:45', '13:50', 351.1, 0],
      ['CBE', '15:20', '15:25', 405.8, 0],
      ['TUP', '16:05', '16:10', 456.4, 0],
      ['ED', '16:55', '17:05', 506.6, 0],
      ['SA', '17:55', '18:00', 566.9, 0],
      ['JTJ', '19:43', '19:45', 687.6, 0],
      ['KPD', '20:50', '20:55', 771.8, 0],
      ['MAS', '23:05', '23:35', 901.6, 0],
      ['GDR', '01:13', '01:15', 1039.4, 1],
      ['NLR', '01:44', '01:45', 1077.9, 1],
      ['OGL', '03:19', '03:20', 1194.7, 1],
      ['CLX', '04:04', '04:05', 1244.1, 1],
      ['BZA', '05:35', '05:45', 1333.2, 1],
      ['KMT', '07:19', '07:20', 1435, 1],
      ['WL', '08:48', '08:50', 1542.6, 1],
      ['RDM', '10:09', '10:10', 1644, 1],
      ['MCI', '10:29', '10:30', 1657.8, 1],
      ['BPA', '10:49', '10:50', 1677.5, 1],
      ['SKZR', '11:29', '11:30', 1716.2, 1],
      ['BPQ', '12:40', '12:45', 1786.1, 1],
      ['CD', '13:00', '13:02', 1799.8, 1],
      ['HGT', '14:13', '14:15', 1885.3, 1],
      ['SEGM', '14:58', '15:00', 1918.4, 1],
      ['NGP', '16:30', '16:35', 1994.7, 1],
      ['PAR', '17:53', '17:55', 2099.2, 1],
      ['AMLA', '18:58', '19:00', 2162.8, 1],
      ['BZU', '19:18', '19:20', 2185.8, 1],
      ['GDYA', '19:55', '19:56', 2221.6, 1],
      ['ET', '21:55', '22:05', 2291.7, 1],
      ['BPL', '23:40', '23:45', 2383.7, 1],
      ['LAR', '02:24', '02:26', 2585.1, 2],
      ['VGLJ', '03:35', '03:43', 2675.6, 2],
      ['ORAI', '04:58', '05:00', 2789.5, 2],
      ['PHN', '05:37', '05:39', 2837.4, 2],
      ['CNB', '07:55', '08:05', 2896, 2],
      ['ON', '08:31', '08:33', 2913.5, 2],
      ['ASH', '09:40', '09:50', 2967, 2],
      ['BNZ', '10:10', '10:13', 2975.9, 2],
      ['BBK', '10:51', '10:53', 3000.4, 2],
      ['GD', '12:15', '12:20', 3089.6, 2],
      ['MUR', '12:42', '12:44', 3117.6, 2],
      ['BST', '13:30', '13:33', 3178.2, 2],
      ['KLD', '14:01', '14:03', 3207.8, 2],
      ['GKP', '15:15', null, 3241.7, 2],
    ],
    note: 'Updated Rapti Sagar Express schedule matching real IR/RailRadar timetable (TVCN 06:35 -> QLN 07:32 -> KYJ 08:18 -> MAS 23:05/23:35 -> GKP 15:15)',
  },
};

/**
 * Normalizes a train number from any source by trimming whitespace, uppercasing,
 * removing common prefixes/suffixes (e.g., `"#12759"`, `"T-12759"`, `"12759-SPL"`,
 * `"12759 EXP"`, `"12759/12760"`), and resolving optional 6-digit zero padding.
 */
export function normalizeTrainNumber(raw: string | number | null | undefined): string {
  if (raw === null || raw === undefined) return '';
  const trimmed = String(raw).trim().toUpperCase();
  if (!trimmed) return '';
  if (TIMETABLE_OVERRIDES[trimmed]) return trimmed;

  const firstSlashPart = trimmed.split(/[\/|]/)[0]?.trim() ?? trimmed;
  const digitMatch = firstSlashPart.match(/(?:^|[^0-9])(\d{4,6})(?:$|[^0-9])/);
  if (digitMatch?.[1]) {
    const digits = digitMatch[1];
    if (digits.length === 6 && digits.startsWith('0')) {
      const stripped = digits.slice(1);
      if (TIMETABLE_OVERRIDES[stripped] || !TIMETABLE_OVERRIDES[digits]) {
        return stripped;
      }
    }
    return digits;
  }

  return firstSlashPart.replace(/^#+/, '').trim();
}

export function getTimetableOverrideRule(
  trainNumber: string | number | null | undefined
): TimetableOverrideRule | undefined {
  const norm = normalizeTrainNumber(trainNumber);
  if (!norm) return undefined;
  return TIMETABLE_OVERRIDES[norm];
}

export function getExcludedOverrideStationCodes(
  trainNumber: string | number | null | undefined
): Set<string> {
  const rule = getTimetableOverrideRule(trainNumber);
  const excluded = new Set<string>();
  if (rule?.replacesStationCodes) {
    for (const code of rule.replacesStationCodes) {
      const clean = code.trim().toUpperCase();
      if (clean) excluded.add(clean);
    }
  }
  return excluded;
}

export const EXTRA_STATION_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  TBM: 'Tambaram',
  MS: 'Chennai Egmore',
  MSB: 'Chennai Beach',
  MAS: 'MGR Chennai Central',
  NYP: 'Nayudupeta',
  KVZ: 'Kavali',
  TVCN: 'Thiruvananthapuram North',
  OTP: 'Ottappalam',
  VGLJ: 'Virangana Lakshmibai Jhansi',
  PHN: 'Pokhrayan',
  ASH: 'Aishbagh',
  ORAI: 'Orai',
};

const PRESERVED_UPPER_WORDS = new Set(['MGR', 'CSMT', 'KSR', 'SMVB', 'BZA', 'SBC', 'MAS']);

/**
 * Formats an ALL-CAPS Indian Railways station index name (e.g. `"KAVALI"`, `"VIJAYAWADA JN"`)
 * into clean Title Case while keeping overrides and human-authored names intact.
 */
export function formatStationIndexName(rawName: string): string {
  const trimmed = rawName.trim();
  if (!trimmed) return trimmed;
  // Preserve strings that already use mixed case
  if (/[a-z]/.test(trimmed)) return trimmed;
  return trimmed
    .split(/\s+/)
    .map((word) => {
      if (PRESERVED_UPPER_WORDS.has(word)) return word;
      if (word.length <= 2 && word !== 'JN') return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

/**
 * Resolves the clearest human-readable name for a station code, checking curated overrides,
 * non-trivial corridor/override names, and the compiled pan-India `stationIndex`.
 */
export function resolveStationDisplayName(
  stationCode: string,
  preferredName?: string | null,
  stationIndex?: Readonly<Record<string, { name?: string }>> | null
): string {
  const upper = stationCode.trim().toUpperCase();
  if (!upper) return stationCode;
  const overrideName = EXTRA_STATION_DISPLAY_NAMES[upper];
  if (overrideName) return overrideName;
  const cleanPreferred = preferredName?.trim();
  if (cleanPreferred && cleanPreferred.toUpperCase() !== upper) {
    return formatStationIndexName(cleanPreferred);
  }
  const indexName = stationIndex?.[upper]?.name?.trim();
  if (indexName && indexName.toUpperCase() !== upper) {
    return formatStationIndexName(indexName);
  }
  return upper;
}

function deduplicateRealStops(
  stops: readonly RealTrainStopTuple[]
): RealTrainStopTuple[] {
  const seen = new Set<string>();
  const deduped: RealTrainStopTuple[] = [];
  for (const s of stops) {
    const code = s[0].trim().toUpperCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    deduped.push([code, s[1], s[2], s[3], s[4]]);
  }
  return deduped;
}

export function resolveOverriddenStops(
  trainNumber: string,
  stops: readonly RealTrainStopTuple[]
): readonly RealTrainStopTuple[] {
  const rule = getTimetableOverrideRule(trainNumber);
  if (!rule) return deduplicateRealStops(stops);

  const excludedCodes = getExcludedOverrideStationCodes(trainNumber);

  if (rule.fullStops && rule.fullStops.length >= 2) {
    return deduplicateRealStops(rule.fullStops);
  }

  if (rule.prefixStops && rule.prefixStops.length > 0) {
    const prefixLen = rule.prefixStops.length;
    // Idempotency guard: if stops already begins with the exact override prefix codes,
    // do not re-prepend or re-shift downstream stops a second time.
    const alreadyApplied =
      stops.length >= prefixLen &&
      rule.prefixStops.every(
        (ps, idx) => stops[idx]?.[0]?.trim().toUpperCase() === ps[0].trim().toUpperCase()
      );
    if (alreadyApplied) {
      return deduplicateRealStops(
        stops.filter((s) => !excludedCodes.has(s[0].trim().toUpperCase()))
      );
    }

    const dropCount = Math.max(0, Math.min(stops.length, rule.replacePrefixStopCount ?? 0));
    const offsetKm = rule.downstreamKmOffset ?? 0;
    const prefixLastKm = rule.prefixStops[rule.prefixStops.length - 1]?.[3] ?? 0;
    const prefixCodes = new Set(rule.prefixStops.map((s) => s[0].trim().toUpperCase()));

    let minPrevKm = prefixLastKm;
    const downstream: RealTrainStopTuple[] = [];
    for (const s of stops.slice(dropCount)) {
      const code = s[0].trim().toUpperCase();
      if (prefixCodes.has(code) || excludedCodes.has(code)) continue;
      const shiftedKm = Math.max(minPrevKm, Math.round(s[3] + offsetKm));
      minPrevKm = shiftedKm;
      downstream.push([code, s[1], s[2], shiftedKm, s[4]]);
    }

    const combined = deduplicateRealStops([
      ...rule.prefixStops.map((s) => [...s] as RealTrainStopTuple),
      ...downstream,
    ]);
    return combined.length >= 2 ? combined : deduplicateRealStops(stops);
  }

  return deduplicateRealStops(stops);
}

export function applyTimetableOverride(train: RealTrain): RealTrain {
  const rule = getTimetableOverrideRule(train.number);
  if (!rule) return train;

  const updatedStops = resolveOverriddenStops(train.number, train.stops);
  return {
    ...train,
    name: rule.name ?? train.name,
    type: rule.type ?? train.type,
    runningDays: rule.runningDays ?? train.runningDays,
    stops: updatedStops,
  };
}

function parseHhMmToMins(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const parts = hhmm.trim().split(':');
  if (parts.length !== 2) return null;
  const h = Number.parseInt(parts[0] ?? '', 10);
  const m = Number.parseInt(parts[1] ?? '', 10);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return null;
  return h * 60 + m;
}

function computeTupleHaltMins(arr: string | null, dep: string | null): number {
  const a = parseHhMmToMins(arr);
  const d = parseHhMmToMins(dep);
  if (a === null || d === null) return 0;
  return d >= a ? d - a : d + MINUTES_PER_DAY - a;
}

export interface LivePlatformMergeSource {
  trainNumber?: string;
  platform?: string;
  stops?: readonly { stationCode: string; platform?: string }[];
}

/**
 * Enforces verified `TIMETABLE_OVERRIDES` directly on mapped `Train` / corridor-train objects
 * (e.g., from `hyb-mas.json`, `CORRIDOR FLEET`, station boards, or live API merges) so stale
 * legacy origins like `MAS` (`Sch 6:10 PM`, `PF 4`) never bypass into UI readouts or timelines,
 * and corridor `PF` badges stay strictly scoped to stations belonging to `corridorStations`.
 */
export function applyTrainModelTimetableOverride(
  train: Train,
  corridorStations?: readonly Pick<Station, 'code'>[],
  liveOverlay?: LivePlatformMergeSource | null
): Train {
  const normNum = normalizeTrainNumber(train.trainNumber);
  const rule = getTimetableOverrideRule(normNum);
  const corridorSet =
    corridorStations && corridorStations.length > 0
      ? new Set(corridorStations.map((s) => s.code.trim().toUpperCase()))
      : null;

  const livePfByCode = new Map<string, number>();
  if (
    liveOverlay &&
    (!liveOverlay.trainNumber || normalizeTrainNumber(liveOverlay.trainNumber) === normNum)
  ) {
    for (const ls of liveOverlay.stops ?? []) {
      const parsed = ls.platform ? Number.parseInt(ls.platform, 10) : Number.NaN;
      if (Number.isInteger(parsed) && parsed > 0) {
        livePfByCode.set(ls.stationCode.trim().toUpperCase(), parsed);
      }
    }
    const topPf = liveOverlay.platform ? Number.parseInt(liveOverlay.platform, 10) : Number.NaN;
    const firstCode =
      rule?.prefixStops?.[0]?.[0]?.trim().toUpperCase() ??
      train.stops[0]?.stationCode?.trim().toUpperCase();
    if (firstCode && Number.isInteger(topPf) && topPf > 0 && !livePfByCode.has(firstCode)) {
      livePfByCode.set(firstCode, topPf);
    }
  }

  const pickPlatform = (code: string, existingPf: number | undefined): number | undefined => {
    const livePf = livePfByCode.get(code);
    if (livePf !== undefined) return livePf;
    if (existingPf === undefined) return undefined;
    if (corridorSet && !corridorSet.has(code)) return undefined;
    return existingPf;
  };

  // Deduplicate incoming stops cleanly
  const seenIn = new Set<string>();
  const cleanStops: TrainStop[] = [];
  for (const s of train.stops) {
    const code = s.stationCode.trim().toUpperCase();
    if (!code || seenIn.has(code)) continue;
    seenIn.add(code);
    cleanStops.push({ ...s, stationCode: code });
  }

  if (!rule) {
    if (!corridorSet && livePfByCode.size === 0 && cleanStops.length === train.stops.length) {
      return train;
    }
    return {
      ...train,
      stops: cleanStops.map((s) => {
        const pf = pickPlatform(s.stationCode, s.platform);
        const { platform: _drop, ...rest } = s;
        return pf !== undefined ? { ...rest, platform: pf } : rest;
      }),
    };
  }

  const excludedCodes = getExcludedOverrideStationCodes(normNum);

  if (rule.fullStops && rule.fullStops.length >= 2) {
    const alreadyMatchesFull =
      cleanStops.length === rule.fullStops.length &&
      rule.fullStops.every(
        (fs, idx) => cleanStops[idx]?.stationCode === fs[0].trim().toUpperCase()
      );
    if (alreadyMatchesFull) {
      return {
        ...train,
        name: rule.name ?? train.name,
        runningDays: rule.runningDays ?? train.runningDays,
        stops: cleanStops.map((s) => {
          const pf = pickPlatform(s.stationCode, s.platform);
          const { platform: _drop, ...rest } = s;
          return pf !== undefined ? { ...rest, platform: pf } : rest;
        }),
      };
    }

    const firstRawKm = cleanStops[0]?.distanceKm ?? 0;
    const lastRawKm = cleanStops[cleanStops.length - 1]?.distanceKm ?? firstRawKm;
    const firstFullKm = rule.fullStops[0]![3];
    const lastFullKm = rule.fullStops[rule.fullStops.length - 1]![3];
    const spanFullKm = Math.max(1, Math.abs(lastFullKm - firstFullKm));
    const projectedFull: TrainStop[] = rule.fullStops.map((fs) => {
      const code = fs[0].trim().toUpperCase();
      const frac = Math.max(0, Math.min(1, (fs[3] - firstFullKm) / spanFullKm));
      const distKm = Math.round((firstRawKm + (lastRawKm - firstRawKm) * frac) * 10) / 10;
      const existingPf = cleanStops.find((cs) => cs.stationCode === code)?.platform;
      const pf = pickPlatform(code, existingPf);
      return {
        stationCode: code,
        arr: fs[1],
        dep: fs[2],
        haltMins: computeTupleHaltMins(fs[1], fs[2]),
        distanceKm: distKm,
        ...(pf !== undefined ? { platform: pf } : {}),
      };
    });
    return {
      ...train,
      name: rule.name ?? train.name,
      runningDays: rule.runningDays ?? train.runningDays,
      stops: projectedFull,
    };
  }

  if (rule.prefixStops && rule.prefixStops.length > 0) {
    const prefixLen = rule.prefixStops.length;
    const alreadyApplied =
      cleanStops.length >= prefixLen &&
      rule.prefixStops.every(
        (ps, idx) => cleanStops[idx]?.stationCode === ps[0].trim().toUpperCase()
      );

    if (alreadyApplied) {
      const dedupedExisting = cleanStops
        .filter((s) => !excludedCodes.has(s.stationCode))
        .map((s) => {
          const pf = pickPlatform(s.stationCode, s.platform);
          const { platform: _drop, ...rest } = s;
          return pf !== undefined ? { ...rest, platform: pf } : rest;
        });
      return {
        ...train,
        name: rule.name ?? train.name,
        runningDays: rule.runningDays ?? train.runningDays,
        stops: dedupedExisting,
      };
    }

    const dropCount = Math.max(0, Math.min(cleanStops.length, rule.replacePrefixStopCount ?? 0));
    const prefixCodes = new Set(rule.prefixStops.map((ps) => ps[0].trim().toUpperCase()));
    const rawOriginKm = cleanStops[0]?.distanceKm ?? 0;

    const downstream: TrainStop[] = [];
    const seenOut = new Set<string>();
    for (const s of cleanStops.slice(dropCount)) {
      if (prefixCodes.has(s.stationCode) || excludedCodes.has(s.stationCode)) continue;
      if (seenOut.has(s.stationCode)) continue;
      seenOut.add(s.stationCode);
      const pf = pickPlatform(s.stationCode, s.platform);
      const { platform: _drop, ...rest } = s;
      downstream.push(pf !== undefined ? { ...rest, platform: pf } : rest);
    }

    const anchorKm = downstream[0]?.distanceKm ?? rawOriginKm;
    const firstPrefixKm = rule.prefixStops[0]![3];
    const lastPrefixKm = rule.prefixStops[rule.prefixStops.length - 1]![3];
    const gapKm = Math.max(5, Math.round((lastPrefixKm - firstPrefixKm) * 0.25));
    const totalPrefixArc = Math.max(1, lastPrefixKm - firstPrefixKm + gapKm);

    const prefixed: TrainStop[] = [];
    for (const ps of rule.prefixStops) {
      const code = ps[0].trim().toUpperCase();
      if (seenOut.has(code)) continue;
      seenOut.add(code);
      const frac = (ps[3] - firstPrefixKm) / totalPrefixArc;
      const distKm = Math.round((rawOriginKm + (anchorKm - rawOriginKm) * frac) * 10) / 10;
      const pf = pickPlatform(code, undefined);
      prefixed.push({
        stationCode: code,
        arr: ps[1],
        dep: ps[2],
        haltMins: computeTupleHaltMins(ps[1], ps[2]),
        distanceKm: distKm,
        ...(pf !== undefined ? { platform: pf } : {}),
      });
    }

    const mergedStops = [...prefixed, ...downstream];
    if (mergedStops.length < 2) return train;

    return {
      ...train,
      name: rule.name ?? train.name,
      runningDays: rule.runningDays ?? train.runningDays,
      stops: mergedStops,
    };
  }

  return train;
}
