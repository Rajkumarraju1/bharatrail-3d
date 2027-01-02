import { Canvas } from '@react-three/fiber';
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  Suspense,
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import * as THREE from 'three';
import {
  DEFAULT_TRACK_HALF_SPACING,
  buildCorridorCurve,
  computeStationTrackLayout,
  computeTerminusReversingConnectors,
  evaluateTurnoutLateralAtKm,
  subtractKmIntervals,
} from '../engine/routeMath';
import type { Corridor, CorridorDataset, Station, TrainTelemetry, Waypoint } from '../types/railway';
import {
  CAMERA_CLIP_PLANES,
  type CameraFocusRequest,
  type CameraMode,
  CameraRig,
  type DragInteractionMode,
  PAN_INDIA_OVERVIEW_ANCHORS,
} from './CameraRig';
import { CorridorTrack } from './CorridorTrack';
import { HorizontalRakeScene } from './HorizontalRakeScene';
import { IndiaMap, computeDeccanTerrainY, isLatLngInsideIndiaMainland } from './IndiaMap';
import {
  type SeatCameraPose,
  TrainFleet,
  type TrainPose,
  shouldRenderCorridorHtmlLabels,
} from './TrainFleet';
import { finalizeGeometry, mergeAndDispose } from './geometryUtils';

export interface RailwayCanvasProps {
  dataset: CorridorDataset;
  telemetryByTrain: Record<string, TrainTelemetry>;
  assignedPlatformsByTrain?: Record<string, Record<string, number>>;
  simSpeed?: number;
  cameraMode: CameraMode;
  dragMode?: DragInteractionMode;
  cameraResetSeq?: number;
  selectedTrainNumber: string | null;
  selectedStationCode: string | null;
  selectedStationFocusKm?: number | null;
  corridorHighlighted?: boolean;
  highlightedStopCodes?: readonly string[];
  panIndiaOverview?: boolean;
  secondaryHighlightWaypoints?: readonly Waypoint[];
  dynamicRouteWaypoints?: readonly Waypoint[];
  selectedCoachUnitIdx?: number | null;
  selectedSeatNumber?: number | null;
  rakeExplorerOpen?: boolean;
  rakeInteriorOpen?: boolean;
  rakeSeatPovOpen?: boolean;
  onSelectTrain: (trainNumber: string) => void;
  onSelectStation: (stationCode: string) => void;
  onSelectCoach?: (unitIdx: number) => void;
  onEnterCoachInterior?: (unitIdx: number) => void;
  onSelectSeat?: (seatNumber: number) => void;
  onEnterSeatPov?: (seatNumber: number) => void;
}

const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Computes terrain-skirt top and bottom heights below the ballast embankment,
 * guaranteeing the skirt tucks underneath embankment/ballast (-0.06..+0.09) and
 * never rises above tracks/rails even when plateau terrain exceeds local spline elevation.
 */
export function computeTerrainSkirtVerticalSpan(
  trackCenterY: number,
  rawTerrainY: number
): { topY: number; baseGroundY: number } {
  const topY = trackCenterY - 0.02;
  const clampedTerrainGround = Math.max(-0.34, rawTerrainY - 0.34);
  const baseGroundY = Math.min(topY - 0.08, clampedTerrainGround);
  return { topY, baseGroundY };
}

/**
 * Builds a dark-slate vertex-colored terrain skirt underneath the elevated ballast embankment,
 * smoothly grounding high-elevation plateau sections down onto the Deccan Plateau / India terrain.
 */
function buildTerrainSkirtGeometry(
  corridor: Corridor,
  stations: Station[],
  samples = Math.min(2600, Math.max(1200, Math.round(corridor.totalDistanceKm * 3.8)))
): THREE.BufferGeometry {
  const baseCurve = buildCorridorCurve(corridor.waypoints);
  const stationLayouts = useMemoOrLocal(stations, corridor.totalDistanceKm);
  const multiPfLayouts = stationLayouts.filter((l) => l.isMultiPlatform);
  const reversingConnectors = computeTerminusReversingConnectors(
    baseCurve,
    stationLayouts,
    corridor.totalDistanceKm,
    isLatLngInsideIndiaMainland
  );
  const openSpansKm = subtractKmIntervals(
    corridor.totalDistanceKm,
    reversingConnectors.map((c) => c.gap)
  );
  const safeTotal = Math.max(0.01, corridor.totalDistanceKm);
  const parts: THREE.BufferGeometry[] = [];

  const center = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  const topColor = new THREE.Color('#1a273d');
  const botColor = new THREE.Color('#0c1526');

  for (const span of openSpansKm) {
    const spanKm = span.maxKm - span.minKm;
    if (spanKm <= 1e-3) continue;
    const isFullCorridorSpan =
      openSpansKm.length === 1 && span.minKm <= 1e-3 && span.maxKm >= safeTotal - 1e-3;
    const spanSamples = isFullCorridorSpan
      ? samples
      : Math.max(24, Math.round(samples * (spanKm / safeTotal)));

    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    let activeStartIdx = 0;

    for (let i = 0; i <= spanSamples; i++) {
      const km = span.minKm + (i / spanSamples) * spanKm;
      const u = Math.min(1, Math.max(0, km / safeTotal));
      baseCurve.getPointAt(u, center);
      baseCurve.getTangentAt(u, tangent).normalize();
      lateral.crossVectors(tangent, WORLD_UP);
      if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
      else lateral.normalize();

      let leftTopHalf = 0.56;
      let rightTopHalf = 0.56;

      while (
        activeStartIdx < multiPfLayouts.length &&
        km > multiPfLayouts[activeStartIdx]!.exitEndKm + 0.35
      ) {
        activeStartIdx += 1;
      }

      for (let j = activeStartIdx; j < multiPfLayouts.length; j++) {
        const layout = multiPfLayouts[j]!;
        if (km < layout.entryStartKm - 0.35) break;
        if (km > layout.exitEndKm + 0.35) continue;

        const oddTracks = layout.platformTracks.filter((t) => t.side === -1);
        const evenTracks = layout.platformTracks.filter((t) => t.side === 1);
        const maxOdd = oddTracks[oddTracks.length - 1];
        const maxEven = evenTracks[evenTracks.length - 1];

        if (maxOdd) {
          const curLeft = Math.abs(
            evaluateTurnoutLateralAtKm(
              layout,
              maxOdd.platformNumber,
              km,
              -DEFAULT_TRACK_HALF_SPACING,
              maxOdd.trackOffset
            )
          );
          leftTopHalf = Math.max(leftTopHalf, curLeft + 0.56);
        }
        if (maxEven) {
          const curRight = Math.abs(
            evaluateTurnoutLateralAtKm(
              layout,
              maxEven.platformNumber,
              km,
              DEFAULT_TRACK_HALF_SPACING,
              maxEven.trackOffset
            )
          );
          rightTopHalf = Math.max(rightTopHalf, curRight + 0.56);
        }
      }

      const { topY, baseGroundY } = computeTerrainSkirtVerticalSpan(
        center.y,
        computeDeccanTerrainY(center.x, center.z)
      );
      const drop = Math.max(0.12, topY - baseGroundY);
      const leftBotHalf = leftTopHalf + 0.5 + drop * 0.65;
      const rightBotHalf = rightTopHalf + 0.5 + drop * 0.65;

      const blx = center.x - lateral.x * leftBotHalf;
      const blz = center.z - lateral.z * leftBotHalf;
      const tlx = center.x - lateral.x * leftTopHalf;
      const tlz = center.z - lateral.z * leftTopHalf;
      const trx = center.x + lateral.x * rightTopHalf;
      const trz = center.z + lateral.z * rightTopHalf;
      const brx = center.x + lateral.x * rightBotHalf;
      const brz = center.z + lateral.z * rightBotHalf;

      positions.push(
        blx, baseGroundY, blz,
        tlx, topY, tlz,
        trx, topY, trz,
        brx, baseGroundY, brz
      );

      colors.push(
        botColor.r, botColor.g, botColor.b,
        topColor.r, topColor.g, topColor.b,
        topColor.r, topColor.g, topColor.b,
        botColor.r, botColor.g, botColor.b
      );

      if (i < spanSamples) {
        const a = i * 4;
        const b = (i + 1) * 4;
        indices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
        indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
        indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    parts.push(geo);
  }

  for (const connector of reversingConnectors) {
    const len = connector.curve.getLength();
    if (len <= 0.2) continue;
    const curveSamples = Math.max(48, Math.min(200, Math.round(len / 0.9)));
    const positions: number[] = [];
    const colors: number[] = [];
    const indices: number[] = [];
    const topHalf = 0.56;

    for (let i = 0; i <= curveSamples; i++) {
      const u = i / curveSamples;
      connector.curve.getPointAt(u, center);
      connector.curve.getTangentAt(u, tangent).normalize();
      lateral.crossVectors(tangent, WORLD_UP);
      if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
      else lateral.normalize();

      const { topY, baseGroundY } = computeTerrainSkirtVerticalSpan(
        center.y,
        computeDeccanTerrainY(center.x, center.z)
      );
      const drop = Math.max(0.12, topY - baseGroundY);
      const botHalf = topHalf + 0.5 + drop * 0.65;

      positions.push(
        center.x - lateral.x * botHalf, baseGroundY, center.z - lateral.z * botHalf,
        center.x - lateral.x * topHalf, topY, center.z - lateral.z * topHalf,
        center.x + lateral.x * topHalf, topY, center.z + lateral.z * topHalf,
        center.x + lateral.x * botHalf, baseGroundY, center.z + lateral.z * botHalf
      );
      colors.push(
        botColor.r, botColor.g, botColor.b,
        topColor.r, topColor.g, topColor.b,
        topColor.r, topColor.g, topColor.b,
        botColor.r, botColor.g, botColor.b
      );
      if (i < curveSamples) {
        const a = i * 4;
        const b = (i + 1) * 4;
        indices.push(a + 0, a + 1, b + 1, a + 0, b + 1, b + 0);
        indices.push(a + 1, a + 2, b + 2, a + 1, b + 2, b + 1);
        indices.push(a + 2, a + 3, b + 3, a + 2, b + 3, b + 2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    parts.push(geo);
  }

  return parts.length === 1
    ? finalizeGeometry(parts[0]!, 'terrainSkirt')
    : finalizeGeometry(mergeAndDispose(parts, 'terrainSkirt'), 'terrainSkirt');
}

function CorridorTerrainSkirt({
  corridor,
  stations,
}: {
  corridor: Corridor;
  stations: Station[];
}) {
  const { skirtGeo, skirtMat } = useMemo(() => {
    const sGeo = buildTerrainSkirtGeometry(corridor, stations);
    const sMat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.96,
      metalness: 0.02,
      side: THREE.DoubleSide,
    });
    return { skirtGeo: sGeo, skirtMat: sMat };
  }, [corridor, stations]);

  useEffect(() => {
    return () => {
      skirtGeo.dispose();
      skirtMat.dispose();
    };
  }, [skirtGeo, skirtMat]);

  return <mesh geometry={skirtGeo} material={skirtMat} />;
}

function useMemoOrLocal(stations: Station[], totalDistanceKm: number) {
  return stations
    .map((s) => computeStationTrackLayout(s, totalDistanceKm, stations))
    .sort((a, b) => a.entryStartKm - b.entryStartKm);
}

const MemoIndiaMap = memo(IndiaMap);
const MemoCorridorTerrainSkirt = memo(CorridorTerrainSkirt);
const MemoCorridorTrack = memo(CorridorTrack);
const MemoTrainFleet = memo(TrainFleet);

const LONG_ROUTE_STATION_THRESHOLD = 40;
const TRACK_TELEMETRY_THROTTLE_MS = 1000;

function useThrottledTrackTelemetry(
  telemetryByTrain: Record<string, TrainTelemetry>,
  corridorId: string,
  stationCount: number
): Record<string, TrainTelemetry> {
  const [throttledTelemetry, setThrottledTelemetry] = useState(telemetryByTrain);
  const lastPushMsRef = useRef<number>(0);
  const lastRouteKeyRef = useRef<string>('');

  useEffect(() => {
    const routeKey = `${corridorId}:${stationCount}`;
    if (stationCount < LONG_ROUTE_STATION_THRESHOLD) {
      lastRouteKeyRef.current = routeKey;
      setThrottledTelemetry(telemetryByTrain);
      return;
    }
    const now = performance.now();
    if (
      lastRouteKeyRef.current !== routeKey ||
      now - lastPushMsRef.current >= TRACK_TELEMETRY_THROTTLE_MS
    ) {
      lastRouteKeyRef.current = routeKey;
      lastPushMsRef.current = now;
      setThrottledTelemetry(telemetryByTrain);
    }
  }, [corridorId, stationCount, telemetryByTrain]);

  return stationCount < LONG_ROUTE_STATION_THRESHOLD ? telemetryByTrain : throttledTelemetry;
}

interface SceneErrorBoundaryState {
  error: Error | null;
}

class SceneErrorBoundary extends Component<
  { children: ReactNode },
  SceneErrorBoundaryState
> {
  state: SceneErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): SceneErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('BharatRail 3D scene error:', error, info.componentStack);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-full w-full items-center justify-center bg-slate-950 p-6 text-slate-200">
          <div className="max-w-md rounded-xl border border-rose-500/40 bg-slate-900/95 p-5 shadow-xl">
            <h2 className="text-sm font-semibold text-rose-300">
              3D Viewport Render Error
            </h2>
            <p className="mt-2 font-mono text-xs text-slate-300">
              {this.state.error.message}
            </p>
            <button
              type="button"
              onClick={() => this.setState({ error: null })}
              className="mt-4 rounded-md border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
            >
              Retry 3D Scene
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}

function SecondaryCorridorHighlightRibbon({
  waypoints,
}: {
  waypoints: readonly Waypoint[];
}) {
  const { geometry, material } = useMemo(() => {
    const baseCurve = buildCorridorCurve([...waypoints]);
    const pts = baseCurve.getPoints(360).map((p) => new THREE.Vector3(p.x, p.y + 0.34, p.z));
    const ribbonCurve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.5);
    const geo = finalizeGeometry(new THREE.TubeGeometry(ribbonCurve, 260, 0.72, 6, false));
    const mat = new THREE.MeshBasicMaterial({
      color: '#fbbf24',
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
      toneMapped: false,
    });
    return { geometry: geo, material: mat };
  }, [waypoints]);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  return <mesh geometry={geometry} material={material} renderOrder={4} />;
}

/**
 * Renders a subtle, rail-width 3D guide polyline ONLY for the extension segment outside
 * the mapped 3D corridor (e.g. TBM -> MS -> MSB -> SPE), connecting flush onto the first
 * shared corridor station without obstructing Station View yards.
 */
function DynamicRealRouteOverlay({
  waypoints,
}: {
  waypoints: readonly Waypoint[];
}) {
  const { geometry, material } = useMemo(() => {
    const baseCurve = buildCorridorCurve([...waypoints]);
    const sampleCount = Math.max(64, Math.min(220, waypoints.length * 16));
    const pts = baseCurve.getPoints(sampleCount).map((p) => new THREE.Vector3(p.x, p.y + 0.06, p.z));
    const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal', 0.25);
    const geo = finalizeGeometry(new THREE.TubeGeometry(curve, sampleCount, 0.045, 5, false));
    const mat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.42,
      depthWrite: false,
      toneMapped: false,
    });
    return { geometry: geo, material: mat };
  }, [waypoints]);

  useEffect(() => {
    return () => {
      geometry.dispose();
      material.dispose();
    };
  }, [geometry, material]);

  return <mesh geometry={geometry} material={material} renderOrder={4} />;
}

export function RailwayCanvas({
  dataset,
  telemetryByTrain,
  assignedPlatformsByTrain,
  simSpeed = 1,
  cameraMode,
  dragMode = 'PAN',
  cameraResetSeq = 0,
  selectedTrainNumber,
  selectedStationCode,
  selectedStationFocusKm = null,
  corridorHighlighted = false,
  highlightedStopCodes = [],
  panIndiaOverview = false,
  secondaryHighlightWaypoints,
  dynamicRouteWaypoints,
  selectedCoachUnitIdx = null,
  selectedSeatNumber = null,
  rakeExplorerOpen = false,
  rakeInteriorOpen = false,
  rakeSeatPovOpen = false,
  onSelectTrain,
  onSelectStation,
  onSelectCoach,
  onEnterCoachInterior,
  onSelectSeat,
  onEnterSeatPov,
}: RailwayCanvasProps) {
  const trainPoseMapRef = useRef<Record<string, TrainPose>>({});
  const activeSeatPoseRef = useRef<SeatCameraPose | null>(null);
  const [contextLost, setContextLost] = useState(false);
  const cleanupContextRef = useRef<(() => void) | null>(null);
  const focusSeqRef = useRef(0);
  const [focusRequest, setFocusRequest] = useState<CameraFocusRequest | null>(null);

  const showCorridorHtmlLabels = shouldRenderCorridorHtmlLabels(
    rakeExplorerOpen,
    rakeInteriorOpen,
    rakeSeatPovOpen
  );

  useEffect(() => {
    return () => {
      cleanupContextRef.current?.();
      cleanupContextRef.current = null;
    };
  }, []);

  const trackTelemetryByTrain = useThrottledTrackTelemetry(
    telemetryByTrain,
    dataset.corridor.id,
    dataset.stations.length
  );

  const handleSceneDoubleClick = (
    e: { stopPropagation: () => void; point: { x: number; y: number; z: number } },
    preserveDistance: boolean
  ) => {
    if (rakeExplorerOpen) return;
    e.stopPropagation();
    const p = e.point;
    if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
      focusSeqRef.current += 1;
      setFocusRequest({
        point: [p.x, p.y, p.z],
        seq: focusSeqRef.current,
        preserveDistance,
      });
    }
  };

  return (
    <div className="relative h-full w-full">
      <SceneErrorBoundary>
        <Canvas
          dpr={dataset.stations.length >= 40 ? [1, 1.15] : [1, 1.5]}
          camera={{
            position: [...PAN_INDIA_OVERVIEW_ANCHORS.position],
            fov: 46,
            near: CAMERA_CLIP_PLANES.closeNear,
            far: CAMERA_CLIP_PLANES.far,
          }}
          gl={{ antialias: true, powerPreference: 'high-performance' }}
          className="h-full w-full"
          onCreated={({ gl }) => {
            cleanupContextRef.current?.();
            const domElement = gl.domElement;
            const handleLost = (e: Event) => {
              e.preventDefault();
              setContextLost(true);
            };
            const handleRestored = () => {
              setContextLost(false);
            };
            domElement.addEventListener('webglcontextlost', handleLost, false);
            domElement.addEventListener('webglcontextrestored', handleRestored, false);
            cleanupContextRef.current = () => {
              domElement.removeEventListener('webglcontextlost', handleLost, false);
              domElement.removeEventListener('webglcontextrestored', handleRestored, false);
            };
          }}
        >
          <color attach="background" args={['#040812']} />
          <fog attach="fog" args={['#040812', 11000, 30000]} />

          <ambientLight intensity={0.48} />
          <hemisphereLight args={['#93c5fd', '#0f172a', 0.78]} />
          <directionalLight position={[220, 420, 180]} intensity={1.45} color="#f8fafc" />
          <directionalLight position={[-240, 160, -260]} intensity={0.65} color="#38bdf8" />

          <group key={`corridor-scene-${dataset.corridor.id}`} visible={!rakeExplorerOpen}>
            <group onDoubleClick={(e) => handleSceneDoubleClick(e, true)}>
              <MemoIndiaMap corridor={dataset.corridor} />
              <MemoCorridorTerrainSkirt corridor={dataset.corridor} stations={dataset.stations} />
            </group>

            <group onDoubleClick={(e) => handleSceneDoubleClick(e, false)}>
              <Suspense fallback={null}>
                <MemoCorridorTrack
                  corridor={dataset.corridor}
                  stations={dataset.stations}
                  trains={dataset.trains}
                  telemetryByTrain={trackTelemetryByTrain}
                  cameraMode={cameraMode}
                  selectedStationCode={selectedStationCode}
                  corridorHighlighted={corridorHighlighted}
                  highlightedStopCodes={highlightedStopCodes}
                  compactStationLabels={cameraMode === 'STATION'}
                  showStationLabels={!panIndiaOverview && showCorridorHtmlLabels}
                  onSelectStation={onSelectStation}
                />

                {corridorHighlighted &&
                  secondaryHighlightWaypoints &&
                  secondaryHighlightWaypoints.length >= 2 && (
                    <SecondaryCorridorHighlightRibbon waypoints={secondaryHighlightWaypoints} />
                  )}

                {cameraMode !== 'STATION' &&
                  dynamicRouteWaypoints &&
                  dynamicRouteWaypoints.length >= 2 && (
                    <DynamicRealRouteOverlay waypoints={dynamicRouteWaypoints} />
                  )}

                <MemoTrainFleet
                  corridor={dataset.corridor}
                  stations={dataset.stations}
                  trains={dataset.trains}
                  telemetryByTrain={telemetryByTrain}
                  assignedPlatformsByTrain={assignedPlatformsByTrain}
                  cameraMode={cameraMode}
                  simSpeed={simSpeed}
                  selectedTrainNumber={selectedTrainNumber}
                  selectedCoachUnitIdx={selectedCoachUnitIdx}
                  selectedSeatNumber={selectedSeatNumber}
                  showTrainLabels={!panIndiaOverview && showCorridorHtmlLabels}
                  onSelectTrain={onSelectTrain}
                  trainPoseMapRef={trainPoseMapRef}
                  activeSeatPoseRef={activeSeatPoseRef}
                />
              </Suspense>
            </group>
          </group>

          {rakeExplorerOpen && selectedTrainNumber ? (
            (() => {
              const rakeTrain = dataset.trains.find((t) => t.trainNumber === selectedTrainNumber);
              return rakeTrain ? (
                <HorizontalRakeScene
                  key={`rake-${dataset.corridor.id}-${selectedTrainNumber}`}
                  train={rakeTrain}
                  selectedUnitIdx={selectedCoachUnitIdx ?? 0}
                  selectedSeatNumber={selectedSeatNumber}
                  interiorOpen={rakeInteriorOpen}
                  seatPovOpen={rakeSeatPovOpen}
                  onSelectUnit={(unitIdx) => onSelectCoach?.(unitIdx)}
                  onEnterInterior={(unitIdx) => onEnterCoachInterior?.(unitIdx)}
                  onSelectSeat={(seatNum) => onSelectSeat?.(seatNum)}
                  onEnterSeatPov={(seatNum) => onEnterSeatPov?.(seatNum)}
                />
              ) : null;
            })()
          ) : (
            <CameraRig
              key="camera-rig-main"
              corridor={dataset.corridor}
              stations={dataset.stations}
              cameraMode={cameraMode}
              dragMode={dragMode}
              panIndiaOverview={panIndiaOverview}
              secondaryHighlightWaypoints={secondaryHighlightWaypoints}
              cameraResetSeq={cameraResetSeq}
              focusRequest={focusRequest}
              selectedTrainNumber={selectedTrainNumber}
              selectedStationCode={selectedStationCode}
              selectedStationFocusKm={selectedStationFocusKm}
              selectedCoachUnitIdx={selectedCoachUnitIdx}
              selectedSeatNumber={selectedSeatNumber}
              trainPoseMapRef={trainPoseMapRef}
              activeSeatPoseRef={activeSeatPoseRef}
            />
          )}
        </Canvas>
      </SceneErrorBoundary>

      {contextLost && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/80 p-6 text-center">
          <div className="rounded-lg border border-amber-500/40 bg-slate-900 px-4 py-3 text-xs text-amber-200 shadow-lg">
            WebGL rendering context lost. Attempting automatic restoration...
          </div>
        </div>
      )}
    </div>
  );
}
