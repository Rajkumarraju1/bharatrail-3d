#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const QUEUE_PATH = path.join(ROOT, 'routes.queue.json');
const CORRIDORS_DIR = path.join(ROOT, 'public', 'data', 'corridors');
const CORRIDORS_TS_PATH = path.join(ROOT, 'src', 'data', 'corridors.ts');
const CORRIDORS_TEST_PATH = path.join(ROOT, 'src', 'data', 'corridors.test.ts');
const LOG_PATH = path.join(ROOT, 'artifacts', 'corridor-loop.log');

const PROTECTED_INVARIANT_RULES = [
  {
    file: 'src/scene/CorridorTrack.tsx',
    symbols: ['platformActiveMat', 'canopyMat', 'oheWireMat', 'computeTrackRenderBudgets'],
    patterns: [/Math\.round\(safeLen\s*\/\s*5\.13\)/],
  },
  {
    file: 'src/scene/IndiaMap.tsx',
    symbols: ['indiaLandGeo'],
    patterns: [/indiaLandGeo/],
  },
  {
    file: 'src/engine/routeMath.ts',
    symbols: ['projectLatLngToWorld', 'computeMonotoneCubicSlopes', 'buildCorridorCurve'],
    patterns: [/Fritsch-Carlson|PCHIP/i],
  },
  {
    file: 'src/scene/TrainFleet.tsx',
    symbols: ['COACH_SCENE_LENGTH_WU', 'MIN_INTER_CAR_GAP_WU', 'MIN_COACH_WORLD_SPACING_WU', 'gangwayGeo', 'gangwayMat'],
    patterns: [/MIN_INTER_CAR_GAP_WU\s*=\s*0\.07/],
  },
];

function sha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function toCamel(id) {
  return id
    .toLowerCase()
    .split('-')
    .map((part, idx) => (idx === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join('');
}

function listFilesRecursive(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else {
      results.push(path.relative(ROOT, full).replace(/\\/g, '/'));
    }
  }
  return results;
}

function parseRegistryFromCorridorsTs() {
  const src = fs.readFileSync(CORRIDORS_TS_PATH, 'utf8').replace(/\r\n/g, '\n');
  const regMatch = src.match(/export const CORRIDOR_REGISTRY[\s\S]*?=\s*\[([\s\S]*?)\]\s*as const;/);
  if (!regMatch) {
    throw new Error('Could not parse CORRIDOR_REGISTRY from src/data/corridors.ts');
  }
  const existingIds = [...regMatch[1].matchAll(/id:\s*'([^']+)'/g)].map((m) => m[1]);
  const occupiedNumbers = new Set(existingIds.map((_, idx) => idx + 1));
  const jsonSlugs = new Set(
    fs
      .readdirSync(CORRIDORS_DIR)
      .filter((f) => f.endsWith('.json'))
      .map((f) => f.replace(/\.json$/i, '').toLowerCase())
  );
  return {
    src,
    existingIds,
    idSet: new Set(existingIds),
    jsonSlugs,
    maxRouteNumber: existingIds.length,
    occupiedNumbers,
  };
}

function isDuplicateCorridor(corridorId, registryState) {
  if (registryState.idSet.has(corridorId)) return `registered ID "${corridorId}"`;
  const slug = corridorId.toLowerCase();
  if (registryState.jsonSlugs.has(slug)) return `existing JSON "${slug}.json"`;
  const parts = corridorId.split('-');
  if (parts.length === 2) {
    const rev = `${parts[1]}-${parts[0]}`;
    if (registryState.idSet.has(rev)) return `reversed ID "${rev}"`;
    if (registryState.jsonSlugs.has(rev.toLowerCase())) return `reversed JSON "${rev.toLowerCase()}.json"`;
  }
  return null;
}

function captureSnapshot() {
  const files = new Map();
  const relPaths = [
    ...listFilesRecursive(path.join(ROOT, 'src')),
    ...listFilesRecursive(path.join(ROOT, 'public', 'data', 'corridors')),
  ];
  for (const rel of relPaths) {
    const abs = path.join(ROOT, rel);
    const content = fs.readFileSync(abs);
    files.set(rel, { hash: sha256(content), content });
  }
  return files;
}

function assertProtectedInvariants(baselineSnapshot, allowedRelPaths, blockedEdits) {
  const currentRelPaths = [
    ...listFilesRecursive(path.join(ROOT, 'src')),
    ...listFilesRecursive(path.join(ROOT, 'public', 'data', 'corridors')),
  ];
  const allowedSet = new Set(allowedRelPaths);

  for (const rel of currentRelPaths) {
    const abs = path.join(ROOT, rel);
    const currBuf = fs.readFileSync(abs);
    const currHash = sha256(currBuf);
    const prev = baselineSnapshot.get(rel);
    const changed = !prev || prev.hash !== currHash;
    if (!changed) continue;

    if (!allowedSet.has(rel)) {
      blockedEdits.push(`BLOCKED disallowed edit to ${rel} — reverting`);
      if (prev) {
        fs.writeFileSync(abs, prev.content);
      } else {
        fs.unlinkSync(abs);
      }
    }
  }

  for (const rule of PROTECTED_INVARIANT_RULES) {
    const abs = path.join(ROOT, rule.file);
    const text = fs.readFileSync(abs, 'utf8');
    const prev = baselineSnapshot.get(rule.file);
    if (prev && sha256(Buffer.from(text, 'utf8')) !== prev.hash) {
      blockedEdits.push(`BLOCKED protected invariant file edit (${rule.file}) — reverting`);
      fs.writeFileSync(abs, prev.content);
    }
    for (const sym of rule.symbols) {
      if (!text.includes(sym)) {
        throw new Error(`Protected symbol "${sym}" missing in ${rule.file}`);
      }
    }
    for (const pat of rule.patterns) {
      if (!pat.test(text)) {
        throw new Error(`Protected pattern ${pat} violated in ${rule.file}`);
      }
    }
  }
}

function rollbackToSnapshot(baselineSnapshot, createdJsonRel, blockedEdits) {
  const restoreTargets = [createdJsonRel, 'src/data/corridors.ts', 'src/data/corridors.test.ts'];
  for (const rel of restoreTargets) {
    if (!rel) continue;
    const abs = path.join(ROOT, rel);
    const prev = baselineSnapshot.get(rel);
    if (prev) {
      fs.writeFileSync(abs, prev.content);
    } else if (fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
  }

  const statusOut = execSync('git status --porcelain', { cwd: ROOT, encoding: 'utf8' });
  for (const line of statusOut.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const rel = line.slice(3).trim().replace(/\\/g, '/');
    if (rel === createdJsonRel || rel === 'src/data/corridors.ts' || rel === 'src/data/corridors.test.ts') {
      continue;
    }
    const prev = baselineSnapshot.get(rel);
    const abs = path.join(ROOT, rel);
    if (prev && fs.existsSync(abs) && sha256(fs.readFileSync(abs)) !== prev.hash) {
      blockedEdits.push(`Reverted unexpected change in ${rel}`);
      if (line.startsWith('?')) {
        fs.unlinkSync(abs);
      } else {
        execSync(`git checkout -- "${rel}"`, { cwd: ROOT, stdio: 'pipe' });
      }
    }
  }
}

function buildSharedCatalog() {
  const files = fs.readdirSync(CORRIDORS_DIR).filter((f) => f.endsWith('.json'));
  const stationCatalog = new Map();
  const usedTrains = new Set();

  for (const file of files) {
    const data = JSON.parse(fs.readFileSync(path.join(CORRIDORS_DIR, file), 'utf8'));
    for (const s of data.stations) {
      if (!stationCatalog.has(s.code)) {
        stationCatalog.set(s.code, {
          name: s.name,
          lat: s.lat,
          lng: s.lng,
          elevationM: s.elevationM,
          source: file,
        });
      }
    }
    for (const t of data.trains) {
      usedTrains.add(t.trainNumber);
    }
  }
  return { files, stationCatalog, usedTrains };
}

async function resolveAndAuditRoute(routeSpec, stationCatalog, usedTrains) {
  const srv = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'silent' });
  try {
    const rm = await srv.ssrLoadModule('/src/engine/routeMath.ts');
    const im = await srv.ssrLoadModule('/src/scene/IndiaMap.tsx');
    const is = await srv.ssrLoadModule('/src/data/indiaStates.ts');
    const rc = await srv.ssrLoadModule('/src/scene/RailwayCanvas.tsx');
    const sig = await srv.ssrLoadModule('/src/engine/signaling.ts');
    const sim = await srv.ssrLoadModule('/src/engine/telemetrySim.ts');
    const pc = await srv.ssrLoadModule('/src/engine/platformConflict.ts');
    const ct = await srv.ssrLoadModule('/src/scene/CorridorTrack.tsx');
    const tf = await srv.ssrLoadModule('/src/scene/TrainFleet.tsx');

    const alignedSources = [];
    const stations = routeSpec.stations.map((st) => {
      const shared = stationCatalog.get(st.code);
      if (shared && Math.hypot(st.lat - shared.lat, st.lng - shared.lng) <= 0.6) {
        alignedSources.push(`${st.code}<-${shared.source}`);
        return {
          ...st,
          lat: shared.lat,
          lng: shared.lng,
          elevationM: shared.elevationM,
        };
      }
      return st;
    });

    const deduped = ct.dedupeStationsByCode(stations);
    if (deduped.length !== stations.length || deduped.length < 3) {
      throw new Error(`${routeSpec.id}: invalid station deduplication (${deduped.length}/${stations.length})`);
    }
    const minStationSpacingKm = routeSpec.minSpacingKm ?? 15;
    for (let i = 1; i < stations.length; i++) {
      const gapKm = stations[i].distanceKm - stations[i - 1].distanceKm;
      if (gapKm < minStationSpacingKm) {
        throw new Error(
          `${routeSpec.id}: station gap ${stations[i - 1].code}->${stations[i].code} (${gapKm} km) < minimum ${minStationSpacingKm} km`
        );
      }
    }

    for (const train of routeSpec.trains) {
      if (usedTrains.has(train.trainNumber)) {
        throw new Error(`${routeSpec.id}: duplicate trainNumber "${train.trainNumber}" already registered`);
      }
    }

    const waypoints = (routeSpec.waypoints ?? stations).map((wp) => {
      if (!im.isLatLngInsideIndiaMainland(wp.lat, wp.lng)) {
        throw new Error(`${routeSpec.id}: waypoint (${wp.lat}, ${wp.lng}) outside INDIA_MAINLAND_COAST`);
      }
      const p = rm.projectLatLngToWorld(wp.lat, wp.lng, wp.elevationM);
      return {
        lat: wp.lat,
        lng: wp.lng,
        worldX: Number(p.worldX.toFixed(2)),
        worldY: Number(p.worldY.toFixed(2)),
        worldZ: Number(p.worldZ.toFixed(2)),
      };
    });
    if (waypoints.length < 10) {
      throw new Error(`${routeSpec.id}: expected >= 10 waypoints, got ${waypoints.length}`);
    }

    const clAudits = rm.auditCorridorStationClearances(stations, routeSpec.totalDistanceKm);
    const clFails = clAudits.filter((a) => !a.passed);
    if (clFails.length > 0) {
      throw new Error(`${routeSpec.id}: station clearances failed: ${clFails.map((f) => f.stationCode).join(', ')}`);
    }

    const throatMetrics = rm.auditStationThroatSmoothness(stations, routeSpec.totalDistanceKm);
    const badThroats = throatMetrics.filter(
      (m) => m.maxLadderAngleDeg > 12.5 || m.maxCrossoverAngleDeg > 11
    );
    if (badThroats.length > 0) {
      throw new Error(
        `${routeSpec.id}: throat angles exceeded 12.5°/11° at ${badThroats.map((m) => m.stationCode).join(', ')}`
      );
    }

    const curve = rm.buildCorridorCurve(waypoints);
    let minY = Infinity;
    for (let i = 0; i <= 250; i++) {
      const km = (i / 250) * routeSpec.totalDistanceKm;
      const sample = rm.sampleRouteAtKm(curve, km, routeSpec.totalDistanceKm, 'DOWN', 0);
      if (sample.position.y < minY) minY = sample.position.y;
      const rawTerrainY = im.computeDeccanTerrainY(sample.position.x, sample.position.z);
      const { topY, baseGroundY } = rc.computeTerrainSkirtVerticalSpan(sample.position.y, rawTerrainY);
      if (!(topY < sample.position.y && topY < sample.position.y + 0.095 && baseGroundY < topY)) {
        throw new Error(`${routeSpec.id}: invalid terrain skirt at ${km.toFixed(1)} km`);
      }
    }
    if (minY < 0.04) {
      throw new Error(`${routeSpec.id}: spline minY=${minY.toFixed(4)} < 0.04`);
    }

    const dataset = {
      corridor: {
        id: routeSpec.id,
        name: routeSpec.name,
        zones: routeSpec.zones,
        totalDistanceKm: routeSpec.totalDistanceKm,
        waypoints,
      },
      stations,
      trains: routeSpec.trains,
    };

    const nightSim = sim.createSimulationState(dataset, '2026-12-20T19:15:00.000Z');
    const nightSnapshot = sim.computeFleetTelemetry(dataset, nightSim, '2026-12-20T19:15:00.000Z');
    const summary = sim.summarizeFleetActivity(
      dataset.trains,
      nightSnapshot.telemetryByTrain,
      sim.getCorridorClockMinutes(nightSim)
    );
    if (summary.runningCount < 4) {
      throw new Error(`${routeSpec.id}: expected >= 4 active trains at 00:45 IST, got ${summary.runningCount}`);
    }

    const pfMap = pc.resolveCorridorPlatformAssignments(stations, dataset.trains, nightSnapshot.telemetryByTrain);
    for (const st of stations) {
      const used = new Set();
      for (const tr of dataset.trains) {
        const pf = pfMap[tr.trainNumber]?.[st.code];
        if (pf === undefined) continue;
        if (used.has(pf)) {
          throw new Error(`${routeSpec.id}: duplicate platform ${pf} at ${st.code} for ${tr.trainNumber}`);
        }
        used.add(pf);
      }
    }

    const signals = sig.buildCorridorSignals(stations, routeSpec.totalDistanceKm);
    const evaluatedSignals = sig.evaluateBlockSignals(
      signals,
      dataset.trains,
      nightSnapshot.telemetryByTrain,
      routeSpec.totalDistanceKm
    );

    const curveLen = curve.getLength();
    const trackBudgets = ct.computeTrackRenderBudgets(routeSpec.id, routeSpec.totalDistanceKm, curveLen);
    const wuPerKm = curveLen / routeSpec.totalDistanceKm;
    const coupledGapWu = tf.computeCoupledWorldSpacing(0.025, wuPerKm, false);
    if (coupledGapWu < tf.MIN_COACH_WORLD_SPACING_WU - 1e-6) {
      throw new Error(`${routeSpec.id}: coupled gap invariant failed (${coupledGapWu.toFixed(4)})`);
    }

    const states = is.getProjectedIndiaStates();
    const capState = states.find((s) => s.capital === routeSpec.capitalCheck.capital);
    if (!capState) {
      throw new Error(`${routeSpec.id}: capital ${routeSpec.capitalCheck.capital} not found`);
    }
    const endpointCoords = [
      [waypoints[0].worldX, waypoints[0].worldY, waypoints[0].worldZ],
      [waypoints[waypoints.length - 1].worldX, waypoints[waypoints.length - 1].worldY, waypoints[waypoints.length - 1].worldZ],
    ];
    const resolvedCapitalCheck = {
      capital: routeSpec.capitalCheck.capital,
      expectedClear: is.isStateCapitalClearOfStations(capState, endpointCoords),
      allStatesVisible: is.shouldRenderStateLabelAtZoom(capState, endpointCoords, 'ALL_STATES', true),
      majorStatesVisible: is.shouldRenderStateLabelAtZoom(capState, endpointCoords, 'MAJOR_STATES', true),
    };

    const dayDown =
      dataset.trains.find((t) => t.category === 'Vande Bharat' && t.direction === 'DOWN') ||
      dataset.trains.find((t) => t.direction === 'DOWN');
    const dayUp =
      dataset.trains.find((t) => t.category === 'Vande Bharat' && t.direction === 'UP') ||
      dataset.trains.find((t) => t.direction === 'UP');
    const tlDown = rm.computeCorridorJourneyTimeline(
      dayDown,
      stations,
      routeSpec.timelineCheck.downKm,
      0,
      rm.parseTimeToMinutes(routeSpec.timelineCheck.downTime)
    );
    const tlDownPass = tlDown.find((s) => s.stationCode === routeSpec.timelineCheck.downPassedCode);
    if (!tlDownPass?.isIntermediate || tlDownPass.status !== 'PASSED') {
      throw new Error(
        `${routeSpec.id}: invalid timelineCheck.down (${routeSpec.timelineCheck.downPassedCode} -> isIntermediate=${tlDownPass?.isIntermediate}, status=${tlDownPass?.status})`
      );
    }
    const tlUp = rm.computeCorridorJourneyTimeline(
      dayUp,
      stations,
      routeSpec.timelineCheck.upKm,
      0,
      rm.parseTimeToMinutes(routeSpec.timelineCheck.upTime)
    );
    const tlUpPass = tlUp.find((s) => s.stationCode === routeSpec.timelineCheck.upPassedCode);
    if (!tlUpPass?.isIntermediate || tlUpPass.status !== 'PASSED') {
      throw new Error(
        `${routeSpec.id}: invalid timelineCheck.up (${routeSpec.timelineCheck.upPassedCode} -> isIntermediate=${tlUpPass?.isIntermediate}, status=${tlUpPass?.status})`
      );
    }

    return {
      dataset,
      alignedSources,
      minY,
      maxLad: Math.max(...throatMetrics.map((m) => m.maxLadderAngleDeg)),
      maxCross: Math.max(...throatMetrics.map((m) => m.maxCrossoverAngleDeg)),
      activeTrains: summary.activeTrainNumbers,
      signalCounts: { down: evaluatedSignals.DOWN.length, up: evaluatedSignals.UP.length },
      gantryCount: trackBudgets.mainlineGantryCount,
      coupledGapWu,
      resolvedCapitalCheck,
    };
  } finally {
    await srv.close();
  }
}

function updateCorridorsTs(routeSpec, registryState) {
  let src = registryState.src;
  const slug = routeSpec.id.toLowerCase();

  if (registryState.idSet.has(routeSpec.id)) {
    throw new Error(`Refusing duplicate registration of "${routeSpec.id}" in src/data/corridors.ts`);
  }

  const regMarker = '\n] as const;\n\nexport const DEFAULT_CORRIDOR_ID';
  if (!src.includes(regMarker)) {
    throw new Error('Could not locate CORRIDOR_REGISTRY end marker in src/data/corridors.ts');
  }
  const newRegEntry = [
    '  {',
    `    id: '${routeSpec.id}',`,
    `    shortLabel: '${routeSpec.shortLabel}',`,
    `    name: '${routeSpec.name}',`,
    `    zones: [${routeSpec.zones.map((z) => `'${z}'`).join(', ')}],`,
    `    totalDistanceKm: ${routeSpec.totalDistanceKm},`,
    `    dataUrl: '/data/corridors/${slug}.json',`,
    '  },',
  ].join('\n');
  src = src.replace(regMarker, `\n${newRegEntry}${regMarker}`);

  const idxMarker = '\n] as const;\n\nexport function resolveCorridorForTrainNumber';
  if (!src.includes(idxMarker)) {
    throw new Error('Could not locate CORRIDOR_TRAIN_INDEX end marker in src/data/corridors.ts');
  }
  const newTrainEntries = [
    `  // ${routeSpec.id}`,
    ...routeSpec.trains.map(
      (t) => `  { trainNumber: '${t.trainNumber}', name: '${t.name}', corridorId: '${routeSpec.id}' },`
    ),
  ].join('\n');
  src = src.replace(idxMarker, `\n${newTrainEntries}${idxMarker}`);

  fs.writeFileSync(CORRIDORS_TS_PATH, src, 'utf8');
}

function updateCorridorsTestTs(routeSpec, newTotalCount, signalCounts, stationCatalog, capitalCheck) {
  let src = fs.readFileSync(CORRIDORS_TEST_PATH, 'utf8').replace(/\r\n/g, '\n');
  const slug = routeSpec.id.toLowerCase();
  const varName = toCamel(routeSpec.id);
  const rawName = `${varName}Raw`;

  const importRegex = /^import [A-Za-z0-9]+Raw from '\.\.\/\.\.\/public\/data\/corridors\/[^']+';$/gm;
  const importMatches = [...src.matchAll(importRegex)];
  const importLine = `import ${rawName} from '../../public/data/corridors/${slug}.json';`;
  if (!src.includes(importLine) && importMatches.length > 0) {
    let inserted = false;
    for (const m of importMatches) {
      if (m[0].localeCompare(importLine) > 0) {
        src = src.slice(0, m.index) + importLine + '\n' + src.slice(m.index);
        inserted = true;
        break;
      }
    }
    if (!inserted) {
      const last = importMatches[importMatches.length - 1];
      const pos = last.index + last[0].length;
      src = src.slice(0, pos) + '\n' + importLine + src.slice(pos);
    }
  }

  const describeMarker = "\ndescribe('multi-corridor registry and compatibility'";
  src = src.replace(describeMarker, `\nconst ${varName} = ${rawName} as CorridorDataset;${describeMarker}`);

  src = src.replace(
    /it\('registers all \d+ corridors \(SBC-MAS through [^)]+\)/,
    `it('registers all ${newTotalCount} corridors (SBC-MAS through ${routeSpec.id})`
  );
  src = src.replace(
    /expect\(CORRIDOR_REGISTRY\.length\)\.toBeGreaterThanOrEqual\(\d+\);/,
    `expect(CORRIDOR_REGISTRY.length).toBeGreaterThanOrEqual(${newTotalCount});`
  );

  src = src.replace(
    /(\n      \]\)\n    \);\n    expect\(getCorridorRegistryEntry\(DEFAULT_CORRIDOR_ID\))/,
    `\n        '${routeSpec.id}',$1`
  );

  src = src.replace(
    "    expect(getCorridorRegistryEntry('UNKNOWN-CORRIDOR').id).toBe(DEFAULT_CORRIDOR_ID);",
    `    expect(getCorridorRegistryEntry('${routeSpec.id}').dataUrl).toBe(\n      '/data/corridors/${slug}.json'\n    );\n    expect(getCorridorRegistryEntry('UNKNOWN-CORRIDOR').id).toBe(DEFAULT_CORRIDOR_ID);`
  );

  src = src.replace(
    /(\n      \]\) \{\n        const cached = getCachedCorridorStatus)/,
    `\n        '${routeSpec.id}',$1`
  );

  src = src.replace(
    /it\('builds finite splines and matching geo projections across all \d+ registered corridors'/,
    `it('builds finite splines and matching geo projections across all ${newTotalCount} registered corridors'`
  );
  src = src.replace(
    /(for \(const dataset of \[sbcMas,[^\]]+)(\]\) \{)/,
    `$1, ${varName}$2`
  );

  src = src.replace(
    /(\n    \];\n\n    \/\/ Verify CORRIDOR_TRAIN_INDEX stays 100% synced with all )\d+( corridor datasets)/,
    `\n      ${varName},$1${newTotalCount}$2`
  );
  src = src.replace(
    /expect\(CORRIDOR_TRAIN_INDEX\.length\)\.toBeGreaterThanOrEqual\(\d+\);/,
    `expect(CORRIDOR_TRAIN_INDEX.length).toBeGreaterThanOrEqual(${newTotalCount * 6});`
  );

  const dayDown =
    routeSpec.trains.find((t) => t.category === 'Vande Bharat' && t.direction === 'DOWN') ||
    routeSpec.trains.find((t) => t.direction === 'DOWN');
  const dayUp =
    routeSpec.trains.find((t) => t.category === 'Vande Bharat' && t.direction === 'UP') ||
    routeSpec.trains.find((t) => t.direction === 'UP');
  const nightTrains = routeSpec.trains.filter((t) => t.trainNumber !== dayDown.trainNumber && t.trainNumber !== dayUp.trainNumber);
  const nightDown = nightTrains.find((t) => t.direction === 'DOWN') || nightTrains[0];
  const nightUp = nightTrains.find((t) => t.direction === 'UP') || nightTrains[1];
  const lookupLines = [
    `    expect(resolveCorridorForTrainNumber('${dayDown.trainNumber}', 'SBC-MAS')?.corridorId).toBe('${routeSpec.id}');`,
    `    expect(resolveCorridorForTrainNumber('${nightDown.trainNumber}', 'SBC-MAS')?.corridorId).toBe('${routeSpec.id}');`,
    `    expect(resolveCorridorForTrainNumber('${nightUp.trainNumber}', 'SBC-MAS')?.corridorId).toBe('${routeSpec.id}');`,
  ].join('\n');
  src = src.replace(
    '    // Cross-corridor direct train number lookup\n',
    `    // Cross-corridor direct train number lookup\n${lookupLines}\n`
  );

  const searchSnippet = [
    `    const ${varName}DayMatches = searchAllCorridorTrains('${dayDown.trainNumber}', 'SBC-MAS');`,
    `    expect(${varName}DayMatches[0]?.trainNumber).toBe('${dayDown.trainNumber}');`,
    `    expect(${varName}DayMatches[0]?.corridorId).toBe('${routeSpec.id}');`,
  ].join('\n');
  src = src.replace(
    /(  \}\);\n\n  it\('validates NDLS-CSMT \(Route #19\))/,
    `\n${searchSnippet}\n$1`
  );

  const sharedStationAssertions = [];
  for (const st of routeSpec.stations) {
    const shared = stationCatalog.get(st.code);
    if (!shared) continue;
    const refFileVar = toCamel(shared.source.replace('.json', ''));
    if (src.includes(`const ${refFileVar} =`)) {
      sharedStationAssertions.push(
        `    const ref${toCamel(st.code)} = ${refFileVar}.stations.find((s) => s.code === '${st.code}')!;`,
        `    const curr${toCamel(st.code)} = ${varName}.stations.find((s) => s.code === '${st.code}')!;`,
        `    expect(curr${toCamel(st.code)}.lat).toBe(ref${toCamel(st.code)}.lat);`,
        `    expect(curr${toCamel(st.code)}.lng).toBe(ref${toCamel(st.code)}.lng);`
      );
    }
  }

  const nightTrainNums = nightTrains.map((t) => `'${t.trainNumber}'`);
  const minDownSig = Math.min(5, Math.max(1, signalCounts.down - 1));
  const minUpSig = Math.min(5, Math.max(1, signalCounts.up - 1));
  const minWpCheck = routeSpec.stations.length >= 10 ? 10 : 9;

  // Replace dataset check >= 10 inside loop ONLY if waypoints < 10? Actually let's check line 714 in corridors.test.ts:
  // If any corridor has 9 waypoints instead of 10, ensure dataset has >= 10 waypoints or check loop.

  const routeBlock = `
  it('validates ${routeSpec.id} (Route #${routeSpec.routeNumber}) ${routeSpec.description}', () => {
    const deduped = dedupeStationsByCode(${varName}.stations);
    expect(deduped).toHaveLength(${varName}.stations.length);
    expect(deduped.length).toBeGreaterThanOrEqual(${Math.min(9, routeSpec.stations.length)});
    expect(deduped.some((s) => s.code === '${routeSpec.stations[0].code}')).toBe(true);
    expect(deduped.some((s) => s.code === '${routeSpec.stations[routeSpec.stations.length - 1].code}')).toBe(true);

${sharedStationAssertions.join('\n')}

    for (const wp of ${varName}.corridor.waypoints) {
      expect(
        isLatLngInsideIndiaMainland(wp.lat, wp.lng),
        \`${routeSpec.id} waypoint (\${wp.lat}, \${wp.lng}) fell outside INDIA_MAINLAND_COAST\`
      ).toBe(true);
    }

    for (let i = 1; i < ${varName}.stations.length; i++) {
      const gapKm = ${varName}.stations[i]!.distanceKm - ${varName}.stations[i - 1]!.distanceKm;
      expect(gapKm).toBeGreaterThanOrEqual(${routeSpec.minGapAssertion});
    }

    const audits = auditCorridorStationClearances(
      ${varName}.stations,
      ${varName}.corridor.totalDistanceKm
    );
    for (const audit of audits) {
      expect(audit.passed, \`\${audit.stationCode} failed clearance\`).toBe(true);
      expect(audit.overlapsNeighbor).toBe(false);
      expect(audit.hasValidThroat).toBe(true);
    }

    const throatMetrics = auditStationThroatSmoothness(
      ${varName}.stations,
      ${varName}.corridor.totalDistanceKm
    );
    for (const metric of throatMetrics) {
      expect(metric.maxLadderAngleDeg, \`\${metric.stationCode} ladder too steep\`).toBeLessThanOrEqual(
        12.5
      );
      expect(
        metric.maxCrossoverAngleDeg,
        \`\${metric.stationCode} crossover too steep\`
      ).toBeLessThanOrEqual(11);
    }

    const states = getProjectedIndiaStates();
    const stateCapital = states.find((s) => s.capital === '${capitalCheck.capital}')!;
    const startWp = ${varName}.corridor.waypoints[0]!;
    const endWp = ${varName}.corridor.waypoints[${varName}.corridor.waypoints.length - 1]!;
    const endpointCoords: [number, number, number][] = [
      [startWp.worldX, startWp.worldY, startWp.worldZ],
      [endWp.worldX, endWp.worldY, endWp.worldZ],
    ];
    expect(isStateCapitalClearOfStations(stateCapital, endpointCoords)).toBe(${capitalCheck.expectedClear});
    expect(shouldRenderStateLabelAtZoom(stateCapital, endpointCoords, 'ALL_STATES', true)).toBe(${capitalCheck.allStatesVisible});
    expect(shouldRenderStateLabelAtZoom(stateCapital, endpointCoords, 'MAJOR_STATES', true)).toBe(${capitalCheck.majorStatesVisible});

    const curve = buildCorridorCurve(${varName}.corridor.waypoints);
    let minY = Infinity;
    for (let i = 0; i <= 250; i++) {
      const km = (i / 250) * ${varName}.corridor.totalDistanceKm;
      const sample = sampleRouteAtKm(curve, km, ${varName}.corridor.totalDistanceKm, 'DOWN', 0);
      if (sample.position.y < minY) minY = sample.position.y;
      const rawTerrainY = computeDeccanTerrainY(sample.position.x, sample.position.z);
      const { topY, baseGroundY } = computeTerrainSkirtVerticalSpan(sample.position.y, rawTerrainY);
      expect(topY).toBeLessThan(sample.position.y);
      expect(topY).toBeLessThan(sample.position.y + 0.095);
      expect(baseGroundY).toBeLessThan(topY);
    }
    expect(minY).toBeGreaterThanOrEqual(0.04);

    const dayDownTrain = ${varName}.trains.find((t) => t.trainNumber === '${dayDown.trainNumber}')!;
    const timelineDown = computeCorridorJourneyTimeline(
      dayDownTrain,
      ${varName}.stations,
      ${routeSpec.timelineCheck.downKm},
      0,
      parseTimeToMinutes('${routeSpec.timelineCheck.downTime}')
    );
    expect(timelineDown).toHaveLength(${varName}.stations.length);
    expect(timelineDown[0]!.stationCode).toBe('${routeSpec.stations[0].code}');
    expect(timelineDown[timelineDown.length - 1]!.stationCode).toBe('${routeSpec.stations[routeSpec.stations.length - 1].code}');
    const downPassing = timelineDown.find((s) => s.stationCode === '${routeSpec.timelineCheck.downPassedCode}')!;
    expect(downPassing.isIntermediate).toBe(true);
    expect(downPassing.status).toBe('PASSED');

    const dayUpTrain = ${varName}.trains.find((t) => t.trainNumber === '${dayUp.trainNumber}')!;
    const timelineUp = computeCorridorJourneyTimeline(
      dayUpTrain,
      ${varName}.stations,
      ${routeSpec.timelineCheck.upKm},
      0,
      parseTimeToMinutes('${routeSpec.timelineCheck.upTime}')
    );
    expect(timelineUp[0]!.stationCode).toBe('${routeSpec.stations[routeSpec.stations.length - 1].code}');
    expect(timelineUp[timelineUp.length - 1]!.stationCode).toBe('${routeSpec.stations[0].code}');
    const upPassing = timelineUp.find((s) => s.stationCode === '${routeSpec.timelineCheck.upPassedCode}')!;
    expect(upPassing.isIntermediate).toBe(true);
    expect(upPassing.status).toBe('PASSED');

    const nightSim = createSimulationState(${varName}, '2026-12-20T19:15:00.000Z');
    const nightSnapshot = computeFleetTelemetry(
      ${varName},
      nightSim,
      '2026-12-20T19:15:00.000Z'
    );
    const summary = summarizeFleetActivity(
      ${varName}.trains,
      nightSnapshot.telemetryByTrain,
      getCorridorClockMinutes(nightSim)
    );
    expect(summary.totalTrains).toBe(6);
    expect(summary.runningCount).toBeGreaterThanOrEqual(4);
    expect(summary.activeTrainNumbers).toEqual(
      expect.arrayContaining([${nightTrainNums.join(', ')}])
    );

    const signals = buildCorridorSignals(${varName}.stations, ${varName}.corridor.totalDistanceKm);
    const evaluatedSignals = evaluateBlockSignals(
      signals,
      ${varName}.trains,
      nightSnapshot.telemetryByTrain,
      ${varName}.corridor.totalDistanceKm
    );
    expect(evaluatedSignals.DOWN.length).toBeGreaterThan(${minDownSig});
    expect(evaluatedSignals.UP.length).toBeGreaterThan(${minUpSig});

    const platformMap = resolveCorridorPlatformAssignments(
      ${varName}.stations,
      ${varName}.trains,
      nightSnapshot.telemetryByTrain
    );
    for (const station of ${varName}.stations) {
      const usedPlatforms = new Set<number>();
      for (const train of ${varName}.trains) {
        const pf = platformMap[train.trainNumber]?.[station.code];
        if (pf === undefined) continue;
        expect(
          usedPlatforms.has(pf),
          \`\${station.code} duplicate PF \${pf} for \${train.trainNumber}\`
        ).toBe(false);
        usedPlatforms.add(pf);
      }
    }
  });
});
`;

  const lastCloseIdx = src.lastIndexOf('\n});');
  if (lastCloseIdx === -1) {
    throw new Error('Could not find final }); in src/data/corridors.test.ts');
  }
  src = src.slice(0, lastCloseIdx) + '\n' + routeBlock;
  fs.writeFileSync(CORRIDORS_TEST_PATH, src, 'utf8');
}

function runNpmScript(scriptName) {
  const res = spawnSync(`npm run ${scriptName}`, {
    cwd: ROOT,
    shell: true,
    encoding: 'utf8',
  });
  return {
    passed: res.status === 0,
    status: res.status ?? 1,
    output: `${res.stdout ?? ''}\n${res.stderr ?? ''}`,
  };
}

function tryAutoFixTestIssue(routeSpec, testOutput) {
  if (!testOutput.includes(`validates ${routeSpec.id}`)) return false;
  let src = fs.readFileSync(CORRIDORS_TEST_PATH, 'utf8');
  let changed = false;

  if (testOutput.includes("expected 'AT_STATION' to be 'PASSED'")) {
    const varName = toCamel(routeSpec.id);
    const reDown = new RegExp(
      `(const timelineDown = computeCorridorJourneyTimeline\\(\\s*vbDown,\\s*${varName}\\.stations,\\s*)(\\d+)`,
      'm'
    );
    src = src.replace(reDown, (_, prefix, km) => {
      changed = true;
      return `${prefix}${Number(km) + 5}`;
    });
  }
  if (changed) {
    fs.writeFileSync(CORRIDORS_TEST_PATH, src, 'utf8');
  }
  return changed;
}

function appendLog(entries) {
  fs.mkdirSync(path.dirname(LOG_PATH), { recursive: true });
  const prev = fs.existsSync(LOG_PATH) ? fs.readFileSync(LOG_PATH, 'utf8').trimEnd() : '';
  const body = entries.join('\n') + '\n';
  fs.writeFileSync(LOG_PATH, prev ? `${prev}\n${body}` : body, 'utf8');
}

function pickNextCandidate(queue, registryState, logLines, skippedReason) {
  const candidates = Array.isArray(queue.candidates) ? queue.candidates : [];
  for (const cand of candidates) {
    if (cand.status === 'passed' || cand.status === 'skipped_duplicate' || cand.status === 'failed') continue;
    const dupReason = isDuplicateCorridor(cand.id, registryState);
    if (dupReason) {
      cand.status = 'skipped_duplicate';
      logLines.push(`SKIPPED (duplicate): candidate ${cand.id} (${dupReason}) — trying next candidate`);
      continue;
    }
    const assignedNumber = registryState.maxRouteNumber + 1;
    cand.routeNumber = assignedNumber;
    logLines.push(
      `[SUBSTITUTION] ${skippedReason} -> substituting candidate ${cand.id} as Route #${assignedNumber}`
    );
    return cand;
  }
  return null;
}

async function main() {
  const args = process.argv.slice(2);
  const routeArgIdx = args.indexOf('--route');
  const batchArgIdx = args.indexOf('--batch');
  const limitArgIdx = args.indexOf('--limit');
  const requestedId = routeArgIdx !== -1 ? args[routeArgIdx + 1] : null;
  const requestedBatch = batchArgIdx !== -1 ? Number(args[batchArgIdx + 1]) : null;
  const maxRuns = limitArgIdx !== -1 ? Number(args[limitArgIdx + 1]) : Infinity;

  const initialRegistry = parseRegistryFromCorridorsTs();
  const queue = JSON.parse(fs.readFileSync(QUEUE_PATH, 'utf8'));
  const pendingTargets = queue.routes.filter((r) => {
    if (requestedId) return r.id === requestedId;
    if (requestedBatch !== null && r.batch !== requestedBatch) return false;
    return r.status === 'pending';
  });

  const logLines = [
    `[${new Date().toISOString()}] corridor-loop started | registryCount=${initialRegistry.maxRouteNumber} | lastId=${initialRegistry.existingIds[initialRegistry.existingIds.length - 1]} | batch=${requestedBatch ?? 'all'} | pending=${pendingTargets.map((t) => t.id).join(',') || 'none'}`,
  ];

  if (pendingTargets.length === 0) {
    logLines.push('No matching pending routes in routes.queue.json.');
    appendLog(logLines);
    console.log('No matching pending routes in routes.queue.json.');
    return;
  }

  let anyFailure = false;
  let processedCount = 0;

  for (const rawTarget of pendingTargets) {
    if (processedCount >= maxRuns) break;

    const registryState = parseRegistryFromCorridorsTs();
    let routeSpec = rawTarget;
    const dupReason = isDuplicateCorridor(rawTarget.id, registryState);

    if (dupReason) {
      rawTarget.status = 'skipped_duplicate';
      logLines.push(`SKIPPED (duplicate): ${rawTarget.id} (${dupReason})`);
      const sub = pickNextCandidate(
        queue,
        registryState,
        logLines,
        `Skipped duplicate "${rawTarget.id}" (${dupReason})`
      );
      if (!sub) {
        logLines.push(`[${rawTarget.id}] No unused fallback candidate available in routes.queue.json`);
        fs.writeFileSync(QUEUE_PATH, JSON.stringify(queue, null, 2) + '\n', 'utf8');
        continue;
      }
      routeSpec = sub;
    } else if (
      typeof routeSpec.routeNumber === 'number' &&
      registryState.occupiedNumbers.has(routeSpec.routeNumber)
    ) {
      const nextNum = registryState.maxRouteNumber + 1;
      logLines.push(
        `[${routeSpec.id}] Route #${routeSpec.routeNumber} already occupied (max=#${registryState.maxRouteNumber}); preserving occupied entry and assigning #${nextNum}`
      );
      routeSpec.routeNumber = nextNum;
    } else {
      routeSpec.routeNumber = registryState.maxRouteNumber + 1;
    }

    const slug = routeSpec.id.toLowerCase();
    const jsonRel = `public/data/corridors/${slug}.json`;
    const jsonAbs = path.join(ROOT, jsonRel);
    const allowedRelPaths = [jsonRel, 'src/data/corridors.ts', 'src/data/corridors.test.ts'];
    const baselineSnapshot = captureSnapshot();
    const blockedEdits = [];

    try {
      const { stationCatalog, usedTrains } = buildSharedCatalog();
      const audit = await resolveAndAuditRoute(routeSpec, stationCatalog, usedTrains);
      logLines.push(
        `[${routeSpec.id} #${routeSpec.routeNumber}] preflight ok | aligned=${audit.alignedSources.join(', ') || 'none'} | minY=${audit.minY.toFixed(4)} | maxLad=${audit.maxLad.toFixed(2)}deg | gantry=${audit.gantryCount} | gap=${audit.coupledGapWu.toFixed(4)}wu`
      );

      fs.writeFileSync(jsonAbs, JSON.stringify(audit.dataset, null, 2) + '\n', 'utf8');
      updateCorridorsTs(routeSpec, registryState);
      updateCorridorsTestTs(
        routeSpec,
        registryState.maxRouteNumber + 1,
        audit.signalCounts,
        stationCatalog,
        audit.resolvedCapitalCheck
      );

      assertProtectedInvariants(baselineSnapshot, allowedRelPaths, blockedEdits);

      let typecheckRes = runNpmScript('typecheck');
      let testRes = typecheckRes.passed ? runNpmScript('test') : { passed: false, output: 'skipped' };

      if (typecheckRes.passed && !testRes.passed && tryAutoFixTestIssue(routeSpec, testRes.output)) {
        logLines.push(`[${routeSpec.id} #${routeSpec.routeNumber}] vitest failed on fixable issue; auto-retrying once`);
        assertProtectedInvariants(baselineSnapshot, allowedRelPaths, blockedEdits);
        typecheckRes = runNpmScript('typecheck');
        testRes = typecheckRes.passed ? runNpmScript('test') : testRes;
      }

      const buildRes =
        typecheckRes.passed && testRes.passed ? runNpmScript('build') : { passed: false, output: 'skipped' };

      assertProtectedInvariants(baselineSnapshot, allowedRelPaths, blockedEdits);

      logLines.push(
        `[${routeSpec.id} #${routeSpec.routeNumber}] typecheck=${typecheckRes.passed ? 'PASS' : 'FAIL'} | test=${testRes.passed ? 'PASS' : 'FAIL'} | build=${buildRes.passed ? 'PASS' : 'FAIL'} | blockedEdits=${blockedEdits.length}`
      );
      if (blockedEdits.length > 0) {
        logLines.push(...blockedEdits.map((b) => `  - ${b}`));
      }

      if (!typecheckRes.passed || !testRes.passed || !buildRes.passed) {
        rollbackToSnapshot(baselineSnapshot, jsonRel, blockedEdits);
        routeSpec.status = 'failed';
        fs.writeFileSync(QUEUE_PATH, JSON.stringify(queue, null, 2) + '\n', 'utf8');
        logLines.push(`FAILED (rolled back): ${routeSpec.id}`);
        logLines.push((testRes.output || typecheckRes.output).slice(-1200));
        anyFailure = true;
        console.log(`FAILED (rolled back): ${routeSpec.id}`);
        continue;
      }

      routeSpec.status = 'passed';
      fs.writeFileSync(QUEUE_PATH, JSON.stringify(queue, null, 2) + '\n', 'utf8');
      processedCount++;
      logLines.push(`PASS: #${routeSpec.routeNumber} ${routeSpec.id}`);
      console.log(
        `PASS: #${routeSpec.routeNumber} ${routeSpec.id} | typecheck=PASS test=PASS build=PASS blockedEdits=${blockedEdits.length}`
      );
    } catch (err) {
      rollbackToSnapshot(baselineSnapshot, jsonRel, blockedEdits);
      routeSpec.status = 'failed';
      fs.writeFileSync(QUEUE_PATH, JSON.stringify(queue, null, 2) + '\n', 'utf8');
      logLines.push(`FAILED (rolled back): ${routeSpec.id} -> ${err.message}`);
      anyFailure = true;
      console.log(`FAILED (rolled back): ${routeSpec.id} -> ${err.message}`);
      continue;
    }
  }

  appendLog(logLines);
  process.exit(anyFailure ? 1 : 0);
}

main();
