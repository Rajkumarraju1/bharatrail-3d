export type TrainCategory = 'Shatabdi' | 'Mail/Express' | 'Intercity' | 'Vande Bharat';

export type TrainDirection = 'UP' | 'DOWN';

export type TelemetryStatus = 'RUNNING' | 'HALTED' | 'SIGNAL_ESTIMATED';

export type SignalSource = 'GPS' | 'CELL_TOWER' | 'SCHEDULE_INTERPOLATED';

export type StopProgressStatus = 'PASSED' | 'AT_STATION' | 'UPCOMING';

export interface Waypoint {
  lat: number;
  lng: number;
  worldX: number;
  worldY: number;
  worldZ: number;
}

export interface Station {
  code: string;
  name: string;
  distanceKm: number;
  isJunction: boolean;
  platforms: number;
  lat?: number;
  lng?: number;
  elevationM?: number;
}

export interface Corridor {
  id: string;
  name: string;
  zones: string[];
  totalDistanceKm: number;
  waypoints: Waypoint[];
}

export interface TrainStop {
  stationCode: string;
  arr: string | null;
  dep: string | null;
  haltMins: number;
  distanceKm: number;
  platform?: number;
}

export interface Train {
  trainNumber: string;
  name: string;
  category: TrainCategory;
  direction: TrainDirection;
  maxSpeedKmph?: number;
  /** Optional operating weekdays (0=Sun..6=Sat); omitted means daily */
  runningDays?: readonly number[];
  stops: TrainStop[];
}

export interface CorridorDataset {
  corridor: Corridor;
  stations: Station[];
  trains: Train[];
}

export interface TrainTelemetry {
  trainNumber: string;
  currentKm: number;
  speedKmph: number;
  delayMins: number;
  status: TelemetryStatus;
  signalSource: SignalSource;
  lastUpdated: string;
}

export interface Point3D {
  x: number;
  y: number;
  z: number;
}

export interface RouteSample {
  progress: number;
  distanceKm: number;
  position: Point3D;
  tangent: Point3D;
  lateral: Point3D;
}

export interface StationEta {
  stationCode: string;
  stationName?: string;
  distanceKm: number;
  platform?: number;
  isIntermediate?: boolean;
  scheduledArr: string | null;
  scheduledDep: string | null;
  estimatedArr: string | null;
  estimatedDep: string | null;
  haltMins: number;
  status: StopProgressStatus;
  etaMinsFromNow: number | null;
}

export interface ScheduledTrainState {
  currentKm: number;
  speedKmph: number;
  status: 'RUNNING' | 'HALTED';
  currentStationCode: string | null;
  currentPlatform: number | null;
  nextStationCode: string | null;
  nextStationPlatform: number | null;
  nextStationEtaMins: number | null;
  progressRatio: number;
}

export interface PlatformTrackSlot {
  platformNumber: number;
  trackOffset: number;
  side: -1 | 1;
  isMainline: boolean;
}

export interface StationTrackLayout {
  stationCode: string;
  stationKm: number;
  isMultiPlatform: boolean;
  isJunction: boolean;
  platformLengthWorld: number;
  platformHalfKm: number;
  throatKm: number;
  entryStartKm: number;
  entryEndKm: number;
  exitStartKm: number;
  exitEndKm: number;
  platformTracks: PlatformTrackSlot[];
  deckOffsets: number[];
}
