#!/usr/bin/env node
/**
 * Compiles raw open-source Indian Railways timetable files from `scripts/raw/`
 * into compact runtime files:
 *   - `public/data/timetable/realTrains.json`
 *   - `public/data/timetable/stationIndex.json`
 *
 * Supported raw inputs inside `scripts/raw/`:
 *   1) Complete route JSON (`trains.json` array with `completeOrderedRoute` & `runningDays`)
 *   2) DataMeet JSON/GeoJSON (`trains.json` + `schedules.json`)
 *   3) Kaggle CSV (`Train_details.csv` or any *.csv with Train No / Station Code / SEQ columns)
 *
 * Usage:
 *   node scripts/build-real-timetable.mjs [--raw-dir <dir>] [--out-dir <dir>] [--dry-run]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

function parseCliArgs(argv) {
  let rawDir = path.join(REPO_ROOT, 'scripts', 'raw');
  let outDir = path.join(REPO_ROOT, 'public', 'data', 'timetable');
  let dryRun = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--raw-dir' && argv[i + 1]) {
      rawDir = path.resolve(process.cwd(), argv[++i]);
    } else if (arg === '--out-dir' && argv[i + 1]) {
      outDir = path.resolve(process.cwd(), argv[++i]);
    } else if (arg === '--dry-run') {
      dryRun = true;
    }
  }
  return { rawDir, outDir, dryRun };
}

function normalizeTimeClock(value) {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  if (
    !trimmed ||
    trimmed === '--' ||
    trimmed.toUpperCase() === 'NONE' ||
    trimmed.toUpperCase() === 'NULL' ||
    trimmed.toUpperCase() === 'SOURCE' ||
    trimmed.toUpperCase() === 'DESTINATION'
  ) {
    return null;
  }
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(trimmed);
  if (!match) return null;
  const hh = Number.parseInt(match[1], 10);
  const mm = Number.parseInt(match[2], 10);
  if (!Number.isInteger(hh) || !Number.isInteger(mm) || hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return null;
  }
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

function clockToMinutes(hhmm) {
  if (!hhmm) return null;
  const [hStr, mStr] = hhmm.split(':');
  const hh = Number.parseInt(hStr, 10);
  const mm = Number.parseInt(mStr, 10);
  if (!Number.isInteger(hh) || !Number.isInteger(mm)) return null;
  return hh * 60 + mm;
}

const WEEKDAY_OBJECT_KEYS = [
  ['SUN', 0],
  ['MON', 1],
  ['TUE', 2],
  ['WED', 3],
  ['THU', 4],
  ['FRI', 5],
  ['SAT', 6],
];

function parseRunningDays(raw) {
  if (!raw) return undefined;

  // Handle boolean weekday map: { SUN: true, MON: false, ... }
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const days = [];
    for (const [key, weekdayIdx] of WEEKDAY_OBJECT_KEYS) {
      const val = raw[key] ?? raw[key.toLowerCase()];
      if (val === true || val === 1 || val === '1' || val === 'Y') {
        days.push(weekdayIdx);
      }
    }
    if (days.length > 0 && days.length < 7) {
      return days;
    }
    return undefined;
  }

  if (Array.isArray(raw)) {
    const days = [
      ...new Set(raw.map((n) => Number(n)).filter((n) => Number.isInteger(n) && n >= 0 && n <= 6)),
    ].sort((a, b) => a - b);
    return days.length > 0 && days.length < 7 ? days : undefined;
  }

  const text = String(raw).trim().toUpperCase();
  if (!text || text === 'DAILY' || text === '1111111' || text === 'YYYYYYY') {
    return undefined;
  }
  if (/^[01YN]{7}$/.test(text)) {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const ch = text[i];
      if (ch === '1' || ch === 'Y') {
        days.push((i + 1) % 7);
      }
    }
    const sorted = [...new Set(days)].sort((a, b) => a - b);
    return sorted.length > 0 && sorted.length < 7 ? sorted : undefined;
  }

  const dayMap = {
    SUN: 0,
    SU: 0,
    MON: 1,
    MO: 1,
    TUE: 2,
    TU: 2,
    WED: 3,
    WE: 3,
    THU: 4,
    TH: 4,
    FRI: 5,
    FR: 5,
    SAT: 6,
    SA: 6,
  };
  const found = new Set();
  for (const token of text.split(/[\s,;/|-]+/)) {
    const key = token.slice(0, 3);
    if (dayMap[key] !== undefined) found.add(dayMap[key]);
    else if (dayMap[token.slice(0, 2)] !== undefined) found.add(dayMap[token.slice(0, 2)]);
  }
  if (found.size > 0 && found.size < 7) {
    return [...found].sort((a, b) => a - b);
  }
  return undefined;
}

function parseCsvLine(line) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

function normalizeAndSortStops(
  rawStops,
  stationNamesMap,
  overallDistanceKm = 0,
  filterPassThrough = false,
  sourceCode = null,
  destinationCode = null
) {
  const normSourceCode = sourceCode
    ? String(sourceCode)
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
    : '';
  const normDestCode = destinationCode
    ? String(destinationCode)
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, '')
    : '';

  const cleaned = [];
  for (let i = 0; i < rawStops.length; i++) {
    const row = rawStops[i];
    const code = String(row.code ?? '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');
    if (!code) continue;

    const arr = normalizeTimeClock(row.arr);
    const dep = normalizeTimeClock(row.dep);
    if (!arr && !dep) continue;

    const stationName = String(row.stationName ?? '').trim();
    if (stationName && !stationNamesMap.has(code)) {
      stationNamesMap.set(code, stationName);
    }

    const seqNum = Number.isFinite(Number(row.seq)) ? Number(row.seq) : i + 1;
    const kmVal = Number.isFinite(Number(row.km)) ? Math.max(0, Number(row.km)) : 0;
    const explicitDay = Number.isFinite(Number(row.day))
      ? Math.max(1, Math.round(Number(row.day)))
      : null;

    cleaned.push({
      code,
      seq: seqNum,
      km: Math.round(kmVal),
      arr,
      dep,
      explicitDay,
    });
  }

  if (cleaned.length < 2) return [];

  cleaned.sort((a, b) => {
    if (a.seq !== b.seq) return a.seq - b.seq;
    return a.km - b.km;
  });

  // For full-route datasets containing pass-through track points (arrival === departure),
  // retain origin, terminus, explicit source/destination codes, and scheduled halts where arrival !== departure.
  // Short commuter services where all stops show 0-min halt (<= 20 total stops) fall back cleanly.
  let selectedStops = cleaned;
  if (filterPassThrough && cleaned.length > 2) {
    const haltsOnly = cleaned.filter(
      (s, idx) =>
        idx === 0 ||
        idx === cleaned.length - 1 ||
        (normSourceCode && s.code === normSourceCode) ||
        (normDestCode && s.code === normDestCode) ||
        (s.arr !== null && s.dep !== null && s.arr !== s.dep)
    );
    if (haltsOnly.length > 2 || cleaned.length > 20) {
      selectedStops = haltsOnly;
    }
  }

  // Relocate stops that upstream datasets mis-sorted by (journeyDay, departureTime)
  // instead of (journeyDay, arrivalTime) — e.g., midnight-straddling halts like
  // GNT 23:50/00:10 on Day 1 placed before MAS 16:45, or a destination stop with
  // dep === null & journeyDay = 1 placed before source.code.
  if (selectedStops.length >= 2) {
    const findSrcIndex = (arr) =>
      normSourceCode ? arr.findIndex((s) => s.code === normSourceCode) : -1;

    // 1. Move any misplaced destination stop (dep === null) appearing ahead of sourceCode to the end.
    let srcIdx = findSrcIndex(selectedStops);
    if (normDestCode && srcIdx > 0) {
      const displacedDest = [];
      const kept = [];
      for (let i = 0; i < selectedStops.length; i++) {
        const s = selectedStops[i];
        if (i < srcIdx && s.code === normDestCode && s.dep === null && s.arr !== null) {
          displacedDest.push({ ...s, explicitDay: null });
        } else {
          kept.push(s);
        }
      }
      if (displacedDest.length > 0 && kept.length >= 1) {
        selectedStops = [...kept, ...displacedDest];
      }
    }

    // 2. Relocate midnight-straddling stops (arr >= 19:00 && dep <= 06:00) and
    //    pre-origin dep < arr anomalies to their true chronological (explicitDay, arrMins) slot.
    srcIdx = findSrcIndex(selectedStops);
    const toRelocate = [];
    const baseStops = [];
    for (let i = 0; i < selectedStops.length; i++) {
      const s = selectedStops[i];
      const arrMins = clockToMinutes(s.arr);
      const depMins = clockToMinutes(s.dep);
      const isMidnightWrap =
        s.explicitDay !== null &&
        arrMins !== null &&
        depMins !== null &&
        arrMins >= 19 * 60 &&
        depMins <= 6 * 60;
      const isPreOriginBackwards =
        srcIdx > 0 &&
        i < srcIdx &&
        s.explicitDay !== null &&
        arrMins !== null &&
        depMins !== null &&
        arrMins > depMins;

      if (isMidnightWrap) {
        // Check if this midnight-straddling stop was sorted too early on its explicitDay
        const earlierThanSource = srcIdx > 0 && i < srcIdx;
        const hasLaterSameDayStop = selectedStops.slice(i + 1).some((other) => {
          if (other.explicitDay !== s.explicitDay) return false;
          const om = clockToMinutes(other.arr) ?? clockToMinutes(other.dep);
          return om !== null && om < arrMins;
        });
        if (earlierThanSource || hasLaterSameDayStop) {
          toRelocate.push({
            stop: s,
            targetKey: s.explicitDay * 1440 + arrMins,
          });
          continue;
        }
      } else if (isPreOriginBackwards) {
        // Repair non-midnight backwards dep < arr typo ahead of source so dayOffset won't falsely roll over
        toRelocate.push({
          stop: { ...s, dep: s.arr },
          targetKey: s.explicitDay * 1440 + arrMins,
        });
        continue;
      }

      baseStops.push(s);
    }

    if (toRelocate.length > 0 && baseStops.length >= 1) {
      toRelocate.sort((a, b) => a.targetKey - b.targetKey);
      const stopChronoKey = (s) => {
        if (s.explicitDay === null) return null;
        const mins =
          normSourceCode && s.code === normSourceCode
            ? (clockToMinutes(s.dep) ?? clockToMinutes(s.arr))
            : (clockToMinutes(s.arr) ?? clockToMinutes(s.dep));
        if (mins === null) return null;
        return s.explicitDay * 1440 + mins;
      };

      for (const item of toRelocate) {
        let insertAt = baseStops.length;
        for (let j = 0; j < baseStops.length; j++) {
          const k = stopChronoKey(baseStops[j]);
          if (k !== null && k > item.targetKey) {
            insertAt = j;
            break;
          }
        }
        // Never insert before the true source station
        const baseSrcIdx = findSrcIndex(baseStops);
        if (baseSrcIdx >= 0 && insertAt <= baseSrcIdx) {
          insertAt = baseSrcIdx + 1;
        }
        baseStops.splice(insertAt, 0, item.stop);
      }
      selectedStops = baseStops;
    }
  }

  // Deduplicate adjacent identical codes if dirty rows exist
  const deduped = [];
  for (const s of selectedStops) {
    const prev = deduped[deduped.length - 1];
    if (prev && prev.code === s.code) {
      if (!prev.dep && s.dep) prev.dep = s.dep;
      continue;
    }
    deduped.push(s);
  }
  if (deduped.length < 2) return [];

  // Compute dayOffset monotonically across midnight
  const hasRealKm = deduped.some((s) => s.km > 0);
  let prevKm = 0;
  let dayOffset = 0;
  let prevClockMins = -1;
  const intermediate = [];

  for (let i = 0; i < deduped.length; i++) {
    const row = deduped[i];
    const km = hasRealKm ? Math.max(prevKm, row.km) : 0;
    prevKm = km;

    let arr = i === 0 ? null : row.arr;
    let dep = i === deduped.length - 1 ? null : row.dep;
    if (i > 0 && !arr && row.dep) arr = row.dep;
    if (i < deduped.length - 1 && !dep && row.arr) dep = row.arr;

    const arrMins = clockToMinutes(arr);
    const depMins = clockToMinutes(dep);

    if (row.explicitDay !== null) {
      const candidateDayOffset = Math.max(0, row.explicitDay - 1);
      if (candidateDayOffset > dayOffset) {
        dayOffset = candidateDayOffset;
      }
    }

    const firstClockMins = arrMins ?? depMins;
    if (firstClockMins !== null) {
      const absoluteCandidate = dayOffset * 1440 + firstClockMins;
      if (prevClockMins >= 0 && absoluteCandidate < prevClockMins) {
        dayOffset += Math.ceil((prevClockMins - absoluteCandidate) / 1440);
      }
      prevClockMins = dayOffset * 1440 + firstClockMins;
    }

    const stopDayOffset = dayOffset;
    const absAnchor =
      arrMins !== null
        ? stopDayOffset * 1440 + arrMins
        : depMins !== null
          ? stopDayOffset * 1440 + depMins
          : prevClockMins;

    if (depMins !== null) {
      const depAbs = dayOffset * 1440 + depMins;
      if (prevClockMins >= 0 && depAbs < prevClockMins) {
        dayOffset += Math.ceil((prevClockMins - depAbs) / 1440);
      }
      prevClockMins = Math.max(prevClockMins, dayOffset * 1440 + depMins);
    }

    if (!arr && !dep) continue;
    intermediate.push({ code: row.code, arr, dep, km, stopDayOffset, absAnchor });
  }

  if (intermediate.length < 2) return [];

  // When stop-level distances are omitted (0 across stops) and overallDistanceKm is given,
  // project monotonic distances proportionally across elapsed schedule minutes.
  const firstAbs = intermediate[0].absAnchor;
  const lastAbs = intermediate[intermediate.length - 1].absAnchor;
  const spanMins = Math.max(1, lastAbs - firstAbs);
  const safeOverallKm = Number.isFinite(Number(overallDistanceKm)) ? Math.max(0, Number(overallDistanceKm)) : 0;

  let runningProjectedKm = 0;
  return intermediate.map((s, idx) => {
    let km = s.km;
    if (!hasRealKm && safeOverallKm > 0) {
      const ratio = idx === 0 ? 0 : idx === intermediate.length - 1 ? 1 : Math.max(0, Math.min(1, (s.absAnchor - firstAbs) / spanMins));
      const candidateKm = Math.round(ratio * safeOverallKm);
      km = Math.max(runningProjectedKm, candidateKm);
      runningProjectedKm = km;
    }
    return [s.code, s.arr, s.dep, km, s.stopDayOffset];
  });
}

function parseCompleteRouteTrainsJson(trainsJson, stationNamesMap) {
  const outTrains = [];
  for (const item of trainsJson) {
    if (!item || typeof item !== 'object') continue;
    const num = String(item.trainNumber ?? item.number ?? '').trim();
    const name = String(item.trainName ?? item.name ?? '').trim();
    const rawRoute = Array.isArray(item.completeOrderedRoute)
      ? item.completeOrderedRoute
      : Array.isArray(item.route)
        ? item.route
        : null;
    if (!num || !name || !rawRoute || rawRoute.length < 2) continue;

    const rawStops = rawRoute.map((s, idx) => ({
      code: s.stationCode ?? s.code,
      stationName: s.stationName,
      arr: s.arrivalTime ?? s.arrival ?? s.arr,
      dep: s.departureTime ?? s.departure ?? s.dep,
      seq: s.sequence ?? s.seq ?? idx + 1,
      km: s.distance ?? s.km ?? 0,
      day: s.journeyDay ?? s.day,
    }));

    const sourceCode = item.source?.code ?? item.sourceCode ?? item.from ?? null;
    const destinationCode = item.destination?.code ?? item.destinationCode ?? item.to ?? null;
    const stops = normalizeAndSortStops(
      rawStops,
      stationNamesMap,
      item.overallDistanceKm ?? 0,
      true,
      sourceCode,
      destinationCode
    );
    if (stops.length < 2) continue;

    const runningDays = parseRunningDays(item.runningDays ?? item.days ?? item.runDays);
    const type = item.type ? String(item.type).trim() : undefined;

    outTrains.push({
      number: num,
      name,
      ...(type ? { type } : {}),
      ...(runningDays ? { runningDays } : {}),
      stops,
    });
  }
  return outTrains;
}

function parseDataMeetFiles(trainsPath, schedulesPath, stationNamesMap) {
  const trainMetaByNum = new Map();
  const trainsJson = JSON.parse(fs.readFileSync(trainsPath, 'utf8'));

  const ingestMetaRecord = (rec) => {
    if (!rec || typeof rec !== 'object') return;
    const props = rec.properties && typeof rec.properties === 'object' ? rec.properties : rec;
    const number = String(props.number ?? props.train_number ?? props.trainNo ?? '').trim();
    const name = String(props.name ?? props.train_name ?? '').trim();
    if (!number || !name) return;
    trainMetaByNum.set(number, {
      number,
      name,
      type: props.type ? String(props.type).trim() : undefined,
      runningDays: parseRunningDays(props.running_days ?? props.runningDays ?? props.days ?? props.run_days),
    });
  };

  if (Array.isArray(trainsJson?.features)) {
    for (const f of trainsJson.features) ingestMetaRecord(f);
  } else if (Array.isArray(trainsJson)) {
    for (const item of trainsJson) ingestMetaRecord(item);
  } else if (trainsJson && typeof trainsJson === 'object') {
    for (const [k, v] of Object.entries(trainsJson)) {
      if (v && typeof v === 'object') ingestMetaRecord({ number: k, ...v });
    }
  }

  const stopsByTrain = new Map();
  const schedulesJson = JSON.parse(fs.readFileSync(schedulesPath, 'utf8'));

  const pushScheduleStop = (num, row) => {
    const trainNumber = String(num ?? '').trim();
    if (!trainNumber || !row || typeof row !== 'object') return;
    const arr = stopsByTrain.get(trainNumber) ?? [];
    arr.push({
      code: row.station_code ?? row.stationCode ?? row.code,
      stationName: row.station_name ?? row.stationName,
      arr: row.arrival ?? row.arrivalTime ?? row.arr,
      dep: row.departure ?? row.departureTime ?? row.dep,
      seq: row.seq ?? row.sequence ?? arr.length + 1,
      km: row.distance ?? row.km ?? 0,
      day: row.day ?? row.journeyDay,
    });
    stopsByTrain.set(trainNumber, arr);

    if (!trainMetaByNum.has(trainNumber) && row.train_name) {
      trainMetaByNum.set(trainNumber, {
        number: trainNumber,
        name: String(row.train_name).trim(),
      });
    }
  };

  if (Array.isArray(schedulesJson)) {
    for (const row of schedulesJson) {
      pushScheduleStop(row.train_number ?? row.trainNo ?? row.number, row);
    }
  } else if (schedulesJson && typeof schedulesJson === 'object') {
    for (const [num, rows] of Object.entries(schedulesJson)) {
      if (!Array.isArray(rows)) continue;
      for (const row of rows) pushScheduleStop(num, row);
    }
  }

  const outTrains = [];
  for (const [num, rawStops] of stopsByTrain) {
    const meta = trainMetaByNum.get(num);
    const stops = normalizeAndSortStops(rawStops, stationNamesMap, 0, false);
    if (stops.length < 2) continue;
    outTrains.push({
      number: num,
      name: meta?.name ?? `Train ${num}`,
      ...(meta?.type ? { type: meta.type } : {}),
      ...(meta?.runningDays ? { runningDays: meta.runningDays } : {}),
      stops,
    });
  }
  return outTrains;
}

function parseKaggleCsvFile(csvPath, stationNamesMap) {
  const content = fs.readFileSync(csvPath, 'utf8');
  const lines = content.split(/\r?\n/);
  if (lines.length < 2) return [];

  const headerCells = parseCsvLine(lines[0]).map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
  const colIdx = (candidates) => {
    for (const c of candidates) {
      const idx = headerCells.indexOf(c);
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const trainNoIdx = colIdx(['trainno', 'trainnumber', 'number']);
  const trainNameIdx = colIdx(['trainname', 'name']);
  const seqIdx = colIdx(['seq', 'sequence', 'stopnumber']);
  const codeIdx = colIdx(['stationcode', 'code', 'stn']);
  const stnNameIdx = colIdx(['stationname']);
  const arrIdx = colIdx(['arrivaltime', 'arrival', 'arr']);
  const depIdx = colIdx(['departuretime', 'departure', 'dep']);
  const kmIdx = colIdx(['distance', 'dist', 'km']);
  const dayIdx = colIdx(['day', 'journeyday']);
  const daysIdx = colIdx(['runningdays', 'days', 'rundays']);
  const typeIdx = colIdx(['traintype', 'type', 'category']);

  if (trainNoIdx < 0 || codeIdx < 0) {
    throw new Error(
      `Unrecognized CSV schema in ${path.basename(csvPath)}: missing Train No / Station Code headers`
    );
  }

  const metaByNum = new Map();
  const stopsByTrain = new Map();

  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || !line.trim()) continue;
    const cols = parseCsvLine(line);
    const num = (cols[trainNoIdx] ?? '').replace(/^'+|'+$/g, '').trim();
    const code = (cols[codeIdx] ?? '').trim();
    if (!num || !code) continue;

    if (!metaByNum.has(num)) {
      const name = trainNameIdx >= 0 ? (cols[trainNameIdx] ?? '').trim() : `Train ${num}`;
      const type = typeIdx >= 0 ? (cols[typeIdx] ?? '').trim() : '';
      const runningDays = daysIdx >= 0 ? parseRunningDays(cols[daysIdx]) : undefined;
      metaByNum.set(num, {
        number: num,
        name: name || `Train ${num}`,
        ...(type ? { type } : {}),
        ...(runningDays ? { runningDays } : {}),
      });
    }

    const list = stopsByTrain.get(num) ?? [];
    list.push({
      code,
      stationName: stnNameIdx >= 0 ? cols[stnNameIdx] : '',
      seq: seqIdx >= 0 ? cols[seqIdx] : list.length + 1,
      arr: arrIdx >= 0 ? cols[arrIdx] : null,
      dep: depIdx >= 0 ? cols[depIdx] : null,
      km: kmIdx >= 0 ? cols[kmIdx] : 0,
      day: dayIdx >= 0 ? cols[dayIdx] : null,
    });
    stopsByTrain.set(num, list);
  }

  const outTrains = [];
  for (const [num, rawStops] of stopsByTrain) {
    const meta = metaByNum.get(num);
    const stops = normalizeAndSortStops(rawStops, stationNamesMap, 0, false);
    if (stops.length < 2) continue;
    outTrains.push({
      number: meta.number,
      name: meta.name,
      ...(meta.type ? { type: meta.type } : {}),
      ...(meta.runningDays ? { runningDays: meta.runningDays } : {}),
      stops,
    });
  }
  return outTrains;
}

function loadStationCoordinates(rawDir) {
  const coordsByCode = new Map();

  // 1. Primary coordinate source: open-source DataMeet stations.json GeoJSON if present
  const rawStationsPath = path.join(rawDir, 'stations.json');
  if (fs.existsSync(rawStationsPath)) {
    try {
      const geo = JSON.parse(fs.readFileSync(rawStationsPath, 'utf8'));
      const features = Array.isArray(geo?.features) ? geo.features : [];
      for (const f of features) {
        const code = String(f?.properties?.code ?? '')
          .trim()
          .toUpperCase();
        const coords = f?.geometry?.coordinates;
        if (!code || !Array.isArray(coords) || coords.length < 2) continue;
        const lng = Number(coords[0]);
        const lat = Number(coords[1]);
        if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= 5 && lat <= 38 && lng >= 67 && lng <= 98) {
          coordsByCode.set(code, {
            lat: Number(lat.toFixed(5)),
            lng: Number(lng.toFixed(5)),
            name: typeof f?.properties?.name === 'string' ? f.properties.name.trim() : undefined,
          });
        }
      }
    } catch {
      // Gracefully fall back to corridor coordinates if stations.json is unreadable
    }
  }

  // 2. Supplement/fallback from compiled public/data/corridors/*.json stations & waypoints
  const corridorsDir = path.join(REPO_ROOT, 'public', 'data', 'corridors');
  if (fs.existsSync(corridorsDir)) {
    for (const file of fs.readdirSync(corridorsDir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const data = JSON.parse(fs.readFileSync(path.join(corridorsDir, file), 'utf8'));
        const totalKm = Number(data?.corridor?.totalDistanceKm) || 1;
        const wps = Array.isArray(data?.corridor?.waypoints) ? data.corridor.waypoints : [];
        for (const st of data?.stations ?? []) {
          const code = String(st?.code ?? '')
            .trim()
            .toUpperCase();
          if (!code || coordsByCode.has(code)) continue;
          if (Number.isFinite(st?.lat) && Number.isFinite(st?.lng)) {
            coordsByCode.set(code, {
              lat: Number(Number(st.lat).toFixed(5)),
              lng: Number(Number(st.lng).toFixed(5)),
              name: typeof st?.name === 'string' ? st.name.trim() : undefined,
            });
          } else if (wps.length >= 2) {
            const u = Math.max(0, Math.min(1, (Number(st?.distanceKm) || 0) / totalKm));
            const idx = Math.min(wps.length - 1, Math.round(u * (wps.length - 1)));
            const wp = wps[idx];
            if (Number.isFinite(wp?.lat) && Number.isFinite(wp?.lng)) {
              coordsByCode.set(code, {
                lat: Number(Number(wp.lat).toFixed(5)),
                lng: Number(Number(wp.lng).toFixed(5)),
                name: typeof st?.name === 'string' ? st.name.trim() : undefined,
              });
            }
          }
        }
      } catch {
        // Ignore single corrupt corridor JSON during coordinate fallback
      }
    }
  }

  return coordsByCode;
}

function buildStationIndex(trains, stationNamesMap, coordsByCode) {
  const index = {};
  trains.forEach((train, trainIdx) => {
    for (const stop of train.stops) {
      const code = stop[0];
      const coord = coordsByCode.get(code);
      if (!index[code]) {
        index[code] = {
          code,
          name: stationNamesMap.get(code) ?? coord?.name ?? code,
          ...(coord ? { lat: coord.lat, lng: coord.lng } : {}),
          trainIndices: [trainIdx],
        };
      } else if (index[code].trainIndices[index[code].trainIndices.length - 1] !== trainIdx) {
        index[code].trainIndices.push(trainIdx);
      }
    }
  });
  return index;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function main() {
  const { rawDir, outDir, dryRun } = parseCliArgs(process.argv.slice(2));
  if (!fs.existsSync(rawDir)) {
    console.log(
      `[build-real-timetable] Raw directory not found: ${rawDir}. Place complete route JSON (trains.json), DataMeet (trains.json + schedules.json), or Kaggle (Train_details.csv) files there to compile.`
    );
    return;
  }

  const entries = fs.readdirSync(rawDir);
  const trainsPath = path.join(rawDir, 'trains.json');
  const schedulesPath = path.join(rawDir, 'schedules.json');
  const csvCandidates = entries.filter((f) => f.toLowerCase().endsWith('.csv'));
  const preferredCsv =
    csvCandidates.find((f) => f.toLowerCase() === 'train_details.csv') ?? csvCandidates[0];

  const stationNamesMap = new Map();
  let trains = [];
  let inputFormat = null;

  if (fs.existsSync(trainsPath) && fs.existsSync(schedulesPath)) {
    inputFormat = 'DataMeet JSON';
    trains = parseDataMeetFiles(trainsPath, schedulesPath, stationNamesMap);
  } else if (fs.existsSync(trainsPath)) {
    const parsed = JSON.parse(fs.readFileSync(trainsPath, 'utf8'));
    if (
      Array.isArray(parsed) &&
      parsed.some((t) => Array.isArray(t?.completeOrderedRoute) || Array.isArray(t?.route))
    ) {
      inputFormat = 'Complete Route JSON (trains.json)';
      trains = parseCompleteRouteTrainsJson(parsed, stationNamesMap);
    } else {
      console.log(
        `[build-real-timetable] ${trainsPath} does not include completeOrderedRoute and no schedules.json was found.`
      );
      return;
    }
  } else if (preferredCsv) {
    inputFormat = `CSV (${preferredCsv})`;
    trains = parseKaggleCsvFile(path.join(rawDir, preferredCsv), stationNamesMap);
  } else {
    console.log(
      `[build-real-timetable] No supported raw timetable found in ${rawDir}. Expected trains.json (+ optional schedules.json) or Train_details.csv.`
    );
    return;
  }

  trains.sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true }));
  const coordsByCode = loadStationCoordinates(rawDir);
  const stationIndex = buildStationIndex(trains, stationNamesMap, coordsByCode);
  const stationsWithCoords = Object.values(stationIndex).filter(
    (entry) => typeof entry.lat === 'number' && typeof entry.lng === 'number'
  ).length;
  const trainsPayload = JSON.stringify(trains);
  const stationIndexPayload = JSON.stringify(stationIndex);

  if (!dryRun) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'realTrains.json'), trainsPayload, 'utf8');
    fs.writeFileSync(path.join(outDir, 'stationIndex.json'), stationIndexPayload, 'utf8');
  }

  const summary = {
    inputFormat,
    dryRun,
    totalTrains: trains.length,
    totalStations: Object.keys(stationIndex).length,
    stationsWithCoords,
    realTrainsSize: formatBytes(Buffer.byteLength(trainsPayload, 'utf8')),
    stationIndexSize: formatBytes(Buffer.byteLength(stationIndexPayload, 'utf8')),
  };
  console.log(JSON.stringify(summary, null, 2));
}

main();
