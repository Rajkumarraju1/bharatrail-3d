import { Canvas } from '@react-three/fiber';
import {
  Component,
  type ErrorInfo,
  type ReactNode,
  Suspense,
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
  evaluateTurnoutLateralAtKm,
} from '../engine/routeMath';
import type { Corridor, CorridorDataset, Station, TrainTelemetry } from '../types/railway';
import { type CameraFocusRequest, type CameraMode, CameraRig } from './CameraRig';
import { CorridorTrack } from './CorridorTrack';
import { HorizontalRakeScene } from './HorizontalRakeScene';
import { IndiaMap, computeDeccanTerrainY } from './IndiaMap';
import {
  type SeatCameraPose,
  TrainFleet,
  type TrainPose,
  shouldRenderCorridorHtmlLabels,
} from './TrainFleet';
import { finalizeGeometry } from './geometryUtils';

export interface RailwayCanvasProps {
  dataset: CorridorDataset;
  telemetryByTrain: Record<string, TrainTelemetry>;
  simSpeed?: number;
  cameraMode: CameraMode;
  cameraResetSeq?: number;
  selectedTrainNumber: string | null;
  selectedStationCode: string | null;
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
 * Builds a dark-slate vertex-colored terrain skirt underneath the elevated ballast embankment,
 * smoothly grounding high-elevation plateau sections down onto the Deccan Plateau / India terrain.
 */
function buildTerrainSkirtGeometry(
  corridor: Corridor,
  stations: Station[],
  samples = 640
): THREE.BufferGeometry {
  const baseCurve = buildCorridorCurve(corridor.waypoints);
  const stationLayouts = stations.map((s) =>
    computeStationTrackLayout(s, corridor.totalDistanceKm, stations)
  );
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  const center = new THREE.Vector3();
  const tangent = new THREE.Vector3();
  const lateral = new THREE.Vector3();

  const topColor = new THREE.Color('#1a273d');
  const botColor = new THREE.Color('#0c1526');

  for (let i = 0; i <= samples; i++) {
    const u = i / samples;
    const km = u * corridor.totalDistanceKm;
    baseCurve.getPointAt(u, center);
    baseCurve.getTangentAt(u, tangent).normalize();
    lateral.crossVectors(tangent, WORLD_UP);
    if (lateral.lengthSq() < 1e-6) lateral.set(0, 0, 1);
    else lateral.normalize();

    let leftTopHalf = 0.56;
    let rightTopHalf = 0.56;

    for (const layout of stationLayouts) {
      if (!layout.isMultiPlatform) continue;
      if (km < layout.entryStartKm || km > layout.exitEndKm) continue;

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
        leftTopHalf = Math.max(leftTopHalf, curLeft + 0.5);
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
        rightTopHalf = Math.max(rightTopHalf, curRight + 0.5);
      }
    }

    const baseGroundY = Math.max(-0.08, computeDeccanTerrainY(center.x, center.z) - 0.25);
    const topY = Math.max(baseGroundY + 0.02, center.y - 0.055);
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

    if (i < samples) {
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
  return finalizeGeometry(geo, 'terrainSkirt');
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

export function RailwayCanvas({
  dataset,
  telemetryByTrain,
  simSpeed = 1,
  cameraMode,
  cameraResetSeq = 0,
  selectedTrainNumber,
  selectedStationCode,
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

  return (
    <div className="relative h-full w-full">
      <SceneErrorBoundary>
        <Canvas
          dpr={[1, 1.5]}
          camera={{ position: [-32, 480, 720], fov: 46, near: 0.025, far: 36000 }}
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
          <fog attach="fog" args={['#040812', 11000, 34000]} />

          <ambientLight intensity={0.48} />
          <hemisphereLight args={['#93c5fd', '#0f172a', 0.78]} />
          <directionalLight position={[220, 420, 180]} intensity={1.45} color="#f8fafc" />
          <directionalLight position={[-240, 160, -260]} intensity={0.65} color="#38bdf8" />

          <group
            visible={!rakeExplorerOpen}
            onDoubleClick={(e) => {
              if (rakeExplorerOpen) return;
              e.stopPropagation();
              const p = e.point;
              if (Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)) {
                focusSeqRef.current += 1;
                setFocusRequest({
                  point: [p.x, p.y, p.z],
                  seq: focusSeqRef.current,
                });
              }
            }}
          >
            <IndiaMap corridor={dataset.corridor} />
            <CorridorTerrainSkirt corridor={dataset.corridor} stations={dataset.stations} />

            <Suspense fallback={null}>
              <CorridorTrack
                corridor={dataset.corridor}
                stations={dataset.stations}
                trains={dataset.trains}
                telemetryByTrain={telemetryByTrain}
                cameraMode={cameraMode}
                selectedStationCode={selectedStationCode}
                compactStationLabels={cameraMode === 'STATION'}
                showStationLabels={showCorridorHtmlLabels}
                onSelectStation={onSelectStation}
              />

              <TrainFleet
                corridor={dataset.corridor}
                stations={dataset.stations}
                trains={dataset.trains}
                telemetryByTrain={telemetryByTrain}
                simSpeed={simSpeed}
                selectedTrainNumber={selectedTrainNumber}
                selectedCoachUnitIdx={selectedCoachUnitIdx}
                selectedSeatNumber={selectedSeatNumber}
                showTrainLabels={showCorridorHtmlLabels}
                onSelectTrain={onSelectTrain}
                trainPoseMapRef={trainPoseMapRef}
                activeSeatPoseRef={activeSeatPoseRef}
              />
            </Suspense>
          </group>

          {rakeExplorerOpen && selectedTrainNumber ? (
            (() => {
              const rakeTrain = dataset.trains.find((t) => t.trainNumber === selectedTrainNumber);
              return rakeTrain ? (
                <HorizontalRakeScene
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
              corridor={dataset.corridor}
              stations={dataset.stations}
              cameraMode={cameraMode}
              cameraResetSeq={cameraResetSeq}
              focusRequest={focusRequest}
              selectedTrainNumber={selectedTrainNumber}
              selectedStationCode={selectedStationCode}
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
