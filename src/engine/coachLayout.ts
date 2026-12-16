import type { Train, TrainCategory } from '../types/railway';

export type CoachClassType =
  | 'LOCO'
  | 'FIRST_AC'
  | 'AC_2_TIER'
  | 'AC_3_TIER'
  | 'SLEEPER_SL'
  | 'CHAIR_CAR'
  | 'EXEC_CHAIR'
  | 'PASSENGER_GS'
  | 'BULLET_HS';

export type CoachTierCode =
  | 'LOCO'
  | '1A'
  | '2A'
  | '3A'
  | 'SL'
  | 'GS'
  | '2S'
  | 'EC'
  | 'CC'
  | 'EX'
  | 'ST';

export type CabinFurnitureKind =
  | 'NONE'
  | 'CHAIR_CC'
  | 'CHAIR_EC'
  | 'BERTH_1A'
  | 'BERTH_2A'
  | 'BERTH_3A'
  | 'BERTH_SL'
  | 'COMMUTER_GS';

export type ServiceType = TrainCategory | 'Bullet';

export type CoachShellVariant = 'COACH_1A' | 'COACH_AC' | 'COACH_SL' | 'COACH_EMU';

export interface CoachExteriorStyle {
  shellVariant: CoachShellVariant;
  isAcTintedExterior: boolean;
  bodyColor: string;
  skirtColor: string;
  stripeColor: string;
  roofColor: string;
  curtainColor: string | null;
  boardColor: string;
}

export interface CoachUnitSpec {
  unitIdx: number;
  code: string;
  tierCode: CoachTierCode;
  tierLabel: string;
  label: string;
  coachClass: CoachClassType;
  isInteractivePassengerCoach: boolean;
  furnitureKind: CabinFurnitureKind;
  seatAccentHex: string;
  rows: number;
  seatsPerRow: number;
  lengthMeters: number;
  lengthRatioToCoach: number;
}

export type BerthTypeCode = 'LB' | 'MB' | 'UB' | 'SL' | 'SU' | 'W' | 'M' | 'A';

export interface InteriorWindowBaySpec {
  bayIdx: number;
  centerUnscaledZ: number;
  spanUnscaledZ: number;
  centerLocalZ: number;
  spanLocalZ: number;
  bottomY: number;
  topY: number;
}

export interface SeatSpec {
  seatNumber: number;
  berthTypeCode: BerthTypeCode;
  shortLabel: string;
  detailLabel: string;
  rowIdx: number;
  colIdx: number;
  side: 'LEFT' | 'RIGHT';
  isWindow: boolean;
  seatKind: 'CHAIR' | 'BERTH' | 'BENCH';
  /** Post-LSCALE local coordinates relative to the coach origin (rail level y = 0) */
  localX: number;
  localY: number;
  localZ: number;
  /** Exact 3D furniture center for highlighting upper/middle/lower berths cleanly */
  highlightLocalX: number;
  highlightLocalY: number;
  /** Exact 3D plaque mount pose for seat/berth number plates */
  badgeLocalX: number;
  badgeLocalY: number;
  badgeLocalZ: number;
  badgeRotX: number;
  badgeRotY: number;
  /** Seated eye-level local coordinates slightly ahead of backrest & clear of outer window glass */
  eyeLocalX: number;
  eyeLocalY: number;
  eyeLocalZ: number;
  lookOutSignX: -1 | 1;
  /** In-compartment Seat POV eye & look target inside the isolated 3D coach */
  povEyeLocalX: number;
  povEyeLocalY: number;
  povEyeLocalZ: number;
  povLookLocalX: number;
  povLookLocalY: number;
  povLookLocalZ: number;
}

export const COACH_LONGITUDINAL_SCALE = 1.95;
export const PASSENGER_EYE_LOCAL_Y = 0.174;

/** Real-world broad-gauge rolling stock longitudinal lengths (meters) */
export const COACH_REAL_LENGTH_M = 23.54;
export const LOCOMOTIVE_REAL_LENGTH_M = 20.5;
export const LOCOMOTIVE_TO_COACH_LENGTH_RATIO = LOCOMOTIVE_REAL_LENGTH_M / COACH_REAL_LENGTH_M;

/** Scene longitudinal lengths (world units after COACH_LONGITUDINAL_SCALE) */
export const COACH_BODY_UNSCALED_LEN = 0.404;
export const COACH_SCENE_LENGTH_WU = COACH_BODY_UNSCALED_LEN * COACH_LONGITUDINAL_SCALE;
export const COACH_SCENE_HALF_LEN = COACH_SCENE_LENGTH_WU * 0.5;
export const LOCOMOTIVE_SCENE_LENGTH_WU = COACH_SCENE_LENGTH_WU * LOCOMOTIVE_TO_COACH_LENGTH_RATIO;
export const LOCOMOTIVE_SCENE_HALF_LEN = LOCOMOTIVE_SCENE_LENGTH_WU * 0.5;

const CHAIR_Z_ROWS_6 = [-0.12, -0.072, -0.024, 0.024, 0.072, 0.12] as const;
const EXEC_Z_ROWS_5 = [-0.116, -0.058, 0, 0.058, 0.116] as const;
const CHAIR_X_COLS_CC = [-0.068, -0.036, 0.036, 0.068] as const;
const CHAIR_X_COLS_EC = [-0.066, -0.026, 0.058] as const;
const GS_X_COLS_6 = [-0.072, -0.05, -0.028, 0.028, 0.05, 0.072] as const;

export const BERTH_BAY_CENTERS_4 = [-0.114, -0.038, 0.038, 0.114] as const;

/**
 * Framed interior window bays aligned directly with the 4 berth/saloon bays
 * between bay divider pillars ([-0.15, -0.076, 0, +0.076, +0.15]).
 */
export const INTERIOR_WINDOW_BAYS: readonly InteriorWindowBaySpec[] = [
  { bayIdx: 0, centerUnscaledZ: -0.113, spanUnscaledZ: 0.066 },
  { bayIdx: 1, centerUnscaledZ: -0.038, spanUnscaledZ: 0.068 },
  { bayIdx: 2, centerUnscaledZ: 0.038, spanUnscaledZ: 0.068 },
  { bayIdx: 3, centerUnscaledZ: 0.113, spanUnscaledZ: 0.066 },
].map((b) => ({
  ...b,
  centerLocalZ: b.centerUnscaledZ * COACH_LONGITUDINAL_SCALE,
  spanLocalZ: b.spanUnscaledZ * COACH_LONGITUDINAL_SCALE,
  bottomY: 0.151,
  topY: 0.199,
}));

function makePassengerUnit(
  unitIdx: number,
  code: string,
  tierCode: CoachTierCode,
  tierLabel: string,
  coachClass: CoachClassType,
  furnitureKind: CabinFurnitureKind,
  seatAccentHex: string,
  rows: number,
  seatsPerRow: number
): CoachUnitSpec {
  return {
    unitIdx,
    code,
    tierCode,
    tierLabel,
    label: `${tierLabel} (${tierCode})`,
    coachClass,
    isInteractivePassengerCoach: true,
    furnitureKind,
    seatAccentHex,
    rows,
    seatsPerRow,
    lengthMeters: COACH_REAL_LENGTH_M,
    lengthRatioToCoach: 1,
  };
}

function makeCabUnit(unitIdx: number, code: string, label: string): CoachUnitSpec {
  const isSingleLoco = code === 'LOCO';
  return {
    unitIdx,
    code,
    tierCode: 'LOCO',
    tierLabel: isSingleLoco ? 'Electric Locomotive (20.5m)' : 'Driving Cab',
    label,
    coachClass: 'LOCO',
    isInteractivePassengerCoach: false,
    furnitureKind: 'NONE',
    seatAccentHex: '#334155',
    rows: 0,
    seatsPerRow: 0,
    lengthMeters: isSingleLoco ? LOCOMOTIVE_REAL_LENGTH_M : COACH_REAL_LENGTH_M,
    lengthRatioToCoach: isSingleLoco ? LOCOMOTIVE_TO_COACH_LENGTH_RATIO : 1,
  };
}

/**
 * Generates tier-accurate coach consist metadata for a train based on its category/service.
 */
export function buildTrainConsistUnits(train: Train): CoachUnitSpec[] {
  return buildConsistUnitsForCategory(train.category);
}

/**
 * Returns tier-aware Indian Railways LHB exterior livery colors and window/shell archetype
 * for any passenger coach unit so 1A, 2A, 3A, SL, GS, EC, CC, and Vande Bharat EMU look distinct.
 */
export function getCoachExteriorStyle(
  category: TrainCategory,
  unit: CoachUnitSpec | undefined
): CoachExteriorStyle {
  const tier = unit?.tierCode ?? 'CC';

  if (category === 'Vande Bharat') {
    return {
      shellVariant: 'COACH_EMU',
      isAcTintedExterior: true,
      bodyColor: '#f8fafc',
      skirtColor: '#cbd5e1',
      stripeColor: '#0284c7',
      roofColor: '#e2e8f0',
      curtainColor: tier === 'EC' ? '#fecdd3' : null,
      boardColor: '#f8fafc',
    };
  }

  if (category === 'Shatabdi') {
    if (tier === 'EC') {
      return {
        shellVariant: 'COACH_1A',
        isAcTintedExterior: true,
        bodyColor: '#f8fafc',
        skirtColor: '#94a3b8',
        stripeColor: '#0369a1',
        roofColor: '#cbd5e1',
        curtainColor: '#fecdd3',
        boardColor: '#fef3c7',
      };
    }
    return {
      shellVariant: 'COACH_AC',
      isAcTintedExterior: true,
      bodyColor: '#f1f5f9',
      skirtColor: '#64748b',
      stripeColor: '#0284c7',
      roofColor: '#cbd5e1',
      curtainColor: '#dbeafe',
      boardColor: '#f8fafc',
    };
  }

  if (category === 'Intercity') {
    if (tier === 'GS') {
      return {
        shellVariant: 'COACH_SL',
        isAcTintedExterior: false,
        bodyColor: '#115e59',
        skirtColor: '#475569',
        stripeColor: '#facc15',
        roofColor: '#94a3b8',
        curtainColor: null,
        boardColor: '#fef3c7',
      };
    }
    if (tier === '2S') {
      return {
        shellVariant: 'COACH_SL',
        isAcTintedExterior: false,
        bodyColor: '#0f766e',
        skirtColor: '#64748b',
        stripeColor: '#bae6fd',
        roofColor: '#94a3b8',
        curtainColor: null,
        boardColor: '#f8fafc',
      };
    }
    return {
      shellVariant: 'COACH_AC',
      isAcTintedExterior: true,
      bodyColor: '#0d9488',
      skirtColor: '#cbd5e1',
      stripeColor: '#e0f2fe',
      roofColor: '#cbd5e1',
      curtainColor: null,
      boardColor: '#f8fafc',
    };
  }

  // Mail / Express (LHB fiery crimson upper body + brushed metallic lower skirt + tier accents)
  switch (tier) {
    case '1A':
      return {
        shellVariant: 'COACH_1A',
        isAcTintedExterior: true,
        bodyColor: '#9f1239',
        skirtColor: '#cbd5e1',
        stripeColor: '#fde68a',
        roofColor: '#94a3b8',
        curtainColor: '#fef3c7',
        boardColor: '#fef9c3',
      };
    case '2A':
      return {
        shellVariant: 'COACH_AC',
        isAcTintedExterior: true,
        bodyColor: '#b91c1c',
        skirtColor: '#cbd5e1',
        stripeColor: '#e2e8f0',
        roofColor: '#64748b',
        curtainColor: '#bfdbfe',
        boardColor: '#f8fafc',
      };
    case '3A':
      return {
        shellVariant: 'COACH_AC',
        isAcTintedExterior: true,
        bodyColor: '#dc2626',
        skirtColor: '#94a3b8',
        stripeColor: '#cbd5e1',
        roofColor: '#64748b',
        curtainColor: null,
        boardColor: '#f8fafc',
      };
    case 'SL':
      return {
        shellVariant: 'COACH_SL',
        isAcTintedExterior: false,
        bodyColor: '#b91c1c',
        skirtColor: '#64748b',
        stripeColor: '#fbbf24',
        roofColor: '#64748b',
        curtainColor: null,
        boardColor: '#fef3c7',
      };
    case 'GS':
    default:
      return {
        shellVariant: 'COACH_SL',
        isAcTintedExterior: false,
        bodyColor: '#991b1b',
        skirtColor: '#475569',
        stripeColor: '#facc15',
        roofColor: '#475569',
        curtainColor: null,
        boardColor: '#fef08a',
      };
  }
}

export function buildConsistUnitsForCategory(service: ServiceType): CoachUnitSpec[] {
  const units: CoachUnitSpec[] = [];

  switch (service) {
    case 'Bullet': {
      // 16-car High-Speed Bullet rake: HS-F + EX1..EX2 + ST1..ST12 + HS-R
      units.push(makeCabUnit(0, 'HS-F', 'Lead Aerodynamic Nose Cab'));
      units.push(
        makePassengerUnit(1, 'EX1', 'EX', 'High-Speed Business', 'BULLET_HS', 'CHAIR_EC', '#9f1239', 5, 3),
        makePassengerUnit(2, 'EX2', 'EX', 'High-Speed Business', 'BULLET_HS', 'CHAIR_EC', '#9f1239', 5, 3)
      );
      for (let u = 3; u <= 14; u++) {
        units.push(
          makePassengerUnit(
            u,
            `ST${u - 2}`,
            'ST',
            'High-Speed Standard',
            'BULLET_HS',
            'CHAIR_EC',
            '#334155',
            5,
            3
          )
        );
      }
      units.push(makeCabUnit(15, 'HS-R', 'Rear Aerodynamic Nose Cab'));
      return units;
    }

    case 'Vande Bharat': {
      // 16-car Vande Bharat EMU: DTC-F + C1..C6 (CC) + E1..E2 (EC) + C7..C12 (CC) + DTC-R
      units.push(makeCabUnit(0, 'DTC-F', 'Lead Driving Trailer Cab'));
      for (let u = 1; u <= 6; u++) {
        units.push(
          makePassengerUnit(u, `C${u}`, 'CC', 'AC Chair Car', 'CHAIR_CAR', 'CHAIR_CC', '#0284c7', 6, 4)
        );
      }
      units.push(
        makePassengerUnit(7, 'E1', 'EC', 'Executive Chair Car', 'EXEC_CHAIR', 'CHAIR_EC', '#9f1239', 5, 3),
        makePassengerUnit(8, 'E2', 'EC', 'Executive Chair Car', 'EXEC_CHAIR', 'CHAIR_EC', '#9f1239', 5, 3)
      );
      for (let u = 9; u <= 14; u++) {
        units.push(
          makePassengerUnit(
            u,
            `C${u - 2}`,
            'CC',
            'AC Chair Car',
            'CHAIR_CAR',
            'CHAIR_CC',
            '#0284c7',
            6,
            4
          )
        );
      }
      units.push(makeCabUnit(15, 'DTC-R', 'Rear Driving Trailer Cab'));
      return units;
    }

    case 'Shatabdi': {
      // 14 units: LOCO + E1..E2 (EC) + C1..C11 (CC)
      units.push(makeCabUnit(0, 'LOCO', 'WAP-7 Electric Locomotive'));
      units.push(
        makePassengerUnit(1, 'E1', 'EC', 'Executive Chair Car', 'EXEC_CHAIR', 'CHAIR_EC', '#9f1239', 5, 3),
        makePassengerUnit(2, 'E2', 'EC', 'Executive Chair Car', 'EXEC_CHAIR', 'CHAIR_EC', '#9f1239', 5, 3)
      );
      for (let u = 3; u < 14; u++) {
        units.push(
          makePassengerUnit(
            u,
            `C${u - 2}`,
            'CC',
            'AC Chair Car',
            'CHAIR_CAR',
            'CHAIR_CC',
            '#1d4ed8',
            6,
            4
          )
        );
      }
      return units;
    }

    case 'Mail/Express': {
      // 16 units: LOCO + H1 (1A) + A1..A2 (2A) + B1..B5 (3A) + S1..S5 (SL) + GS1..GS2 (GS)
      units.push(makeCabUnit(0, 'LOCO', 'WAP-7 Electric Locomotive'));
      units.push(
        makePassengerUnit(1, 'H1', '1A', 'AC First Class', 'FIRST_AC', 'BERTH_1A', '#881337', 4, 4),
        makePassengerUnit(2, 'A1', '2A', 'AC 2-Tier', 'AC_2_TIER', 'BERTH_2A', '#1e40af', 4, 6),
        makePassengerUnit(3, 'A2', '2A', 'AC 2-Tier', 'AC_2_TIER', 'BERTH_2A', '#1e40af', 4, 6)
      );
      for (let i = 1; i <= 5; i++) {
        units.push(
          makePassengerUnit(
            3 + i,
            `B${i}`,
            '3A',
            'AC 3-Tier',
            'AC_3_TIER',
            'BERTH_3A',
            '#0369a1',
            4,
            8
          )
        );
      }
      for (let i = 1; i <= 5; i++) {
        units.push(
          makePassengerUnit(
            8 + i,
            `S${i}`,
            'SL',
            'Sleeper Class',
            'SLEEPER_SL',
            'BERTH_SL',
            '#b45309',
            4,
            8
          )
        );
      }
      units.push(
        makePassengerUnit(14, 'GS1', 'GS', 'General Unreserved', 'PASSENGER_GS', 'COMMUTER_GS', '#475569', 6, 6),
        makePassengerUnit(15, 'GS2', 'GS', 'General Unreserved', 'PASSENGER_GS', 'COMMUTER_GS', '#475569', 6, 6)
      );
      return units;
    }

    case 'Intercity':
    default: {
      // 13 units: LOCO + C1..C4 (CC) + D1..D5 (2S) + GS1..GS3 (GS)
      units.push(makeCabUnit(0, 'LOCO', 'WAP-7 Electric Locomotive'));
      for (let i = 1; i <= 4; i++) {
        units.push(
          makePassengerUnit(i, `C${i}`, 'CC', 'AC Chair Car', 'CHAIR_CAR', 'CHAIR_CC', '#0f766e', 6, 4)
        );
      }
      for (let i = 1; i <= 5; i++) {
        units.push(
          makePassengerUnit(
            4 + i,
            `D${i}`,
            '2S',
            'Second Sitting',
            'PASSENGER_GS',
            'COMMUTER_GS',
            '#0369a1',
            6,
            6
          )
        );
      }
      for (let i = 1; i <= 3; i++) {
        units.push(
          makePassengerUnit(
            9 + i,
            `GS${i}`,
            'GS',
            'General Unreserved',
            'PASSENGER_GS',
            'COMMUTER_GS',
            '#475569',
            6,
            6
          )
        );
      }
      return units;
    }
  }
}

/**
 * Generates selectable seats / berths and their exact 3D cabin & eye-level coordinates
 * tailored to each coach tier archetype.
 */
export function buildSeatsForCoach(coachClass: CoachClassType): SeatSpec[] {
  if (coachClass === 'LOCO') return [];

  const seats: SeatSpec[] = [];

  if (coachClass === 'CHAIR_CAR') {
    let seatNum = 1;
    for (let r = 0; r < CHAIR_Z_ROWS_6.length; r++) {
      const zUnscaled = CHAIR_Z_ROWS_6[CHAIR_Z_ROWS_6.length - 1 - r]!;
      for (let c = 0; c < CHAIR_X_COLS_CC.length; c++) {
        const localX = CHAIR_X_COLS_CC[c]!;
        const side: 'LEFT' | 'RIGHT' = localX < 0 ? 'LEFT' : 'RIGHT';
        const isWindow = c === 0 || c === CHAIR_X_COLS_CC.length - 1;
        const berthTypeCode: BerthTypeCode = isWindow ? 'W' : 'A';
        const lookOutSignX: -1 | 1 = localX < 0 ? -1 : 1;
        const localZ = zUnscaled * COACH_LONGITUDINAL_SCALE;
        seats.push({
          seatNumber: seatNum,
          berthTypeCode,
          shortLabel: `${seatNum}${berthTypeCode}`,
          detailLabel: `Seat ${seatNum} (${side === 'LEFT' ? 'Left' : 'Right'} ${isWindow ? 'Window' : 'Aisle'})`,
          rowIdx: r,
          colIdx: c,
          side,
          isWindow,
          seatKind: 'CHAIR',
          localX,
          localY: 0.094,
          localZ,
          highlightLocalX: localX,
          highlightLocalY: 0.092,
          badgeLocalX: localX,
          badgeLocalY: 0.141,
          badgeLocalZ: (zUnscaled - 0.0085) * COACH_LONGITUDINAL_SCALE,
          badgeRotX: -0.45,
          badgeRotY: 0.52,
          eyeLocalX: localX - lookOutSignX * 0.01,
          eyeLocalY: PASSENGER_EYE_LOCAL_Y,
          eyeLocalZ: localZ + 0.006,
          lookOutSignX,
          povEyeLocalX: localX * 0.8,
          povEyeLocalY: 0.156,
          povEyeLocalZ: localZ,
          povLookLocalX: Math.max(-0.03, Math.min(0.03, localX * 0.45)),
          povLookLocalY: 0.156,
          povLookLocalZ: Math.min(0.145, zUnscaled + 0.008) * COACH_LONGITUDINAL_SCALE,
        });
        seatNum++;
      }
    }
    return seats;
  }

  if (coachClass === 'EXEC_CHAIR' || coachClass === 'BULLET_HS') {
    let seatNum = 1;
    for (let r = 0; r < EXEC_Z_ROWS_5.length; r++) {
      const zUnscaled = EXEC_Z_ROWS_5[EXEC_Z_ROWS_5.length - 1 - r]!;
      for (let c = 0; c < CHAIR_X_COLS_EC.length; c++) {
        const localX = CHAIR_X_COLS_EC[c]!;
        const side: 'LEFT' | 'RIGHT' = localX < 0 ? 'LEFT' : 'RIGHT';
        const isWindow = c === 0 || c === CHAIR_X_COLS_EC.length - 1;
        const berthTypeCode: BerthTypeCode = isWindow ? 'W' : 'A';
        const lookOutSignX: -1 | 1 = localX < 0 ? -1 : 1;
        const localZ = zUnscaled * COACH_LONGITUDINAL_SCALE;
        seats.push({
          seatNumber: seatNum,
          berthTypeCode,
          shortLabel: `${seatNum}${berthTypeCode}`,
          detailLabel: `${coachClass === 'BULLET_HS' ? 'HS Seat' : 'Exec Seat'} ${seatNum} (${side === 'LEFT' ? 'Left' : 'Right'} ${isWindow ? 'Window' : 'Aisle'})`,
          rowIdx: r,
          colIdx: c,
          side,
          isWindow,
          seatKind: 'CHAIR',
          localX,
          localY: 0.096,
          localZ,
          highlightLocalX: localX,
          highlightLocalY: 0.093,
          badgeLocalX: localX,
          badgeLocalY: 0.146,
          badgeLocalZ: (zUnscaled - 0.0105) * COACH_LONGITUDINAL_SCALE,
          badgeRotX: -0.45,
          badgeRotY: 0.52,
          eyeLocalX: localX - lookOutSignX * 0.01,
          eyeLocalY: PASSENGER_EYE_LOCAL_Y,
          eyeLocalZ: localZ + 0.006,
          lookOutSignX,
          povEyeLocalX: localX * 0.8,
          povEyeLocalY: 0.158,
          povEyeLocalZ: localZ,
          povLookLocalX: Math.max(-0.03, Math.min(0.03, localX * 0.45)),
          povLookLocalY: 0.158,
          povLookLocalZ: Math.min(0.145, zUnscaled + 0.008) * COACH_LONGITUDINAL_SCALE,
        });
        seatNum++;
      }
    }
    return seats;
  }

  if (coachClass === 'PASSENGER_GS') {
    let seatNum = 1;
    for (let r = 0; r < CHAIR_Z_ROWS_6.length; r++) {
      const zUnscaled = CHAIR_Z_ROWS_6[CHAIR_Z_ROWS_6.length - 1 - r]!;
      for (let c = 0; c < GS_X_COLS_6.length; c++) {
        const localX = GS_X_COLS_6[c]!;
        const side: 'LEFT' | 'RIGHT' = localX < 0 ? 'LEFT' : 'RIGHT';
        const isWindow = c === 0 || c === GS_X_COLS_6.length - 1;
        const berthTypeCode: BerthTypeCode = isWindow ? 'W' : c === 1 || c === 4 ? 'M' : 'A';
        const posLabel =
          isWindow ? 'Window' : berthTypeCode === 'M' ? 'Middle' : 'Aisle';
        const lookOutSignX: -1 | 1 = localX < 0 ? -1 : 1;
        const localZ = zUnscaled * COACH_LONGITUDINAL_SCALE;
        seats.push({
          seatNumber: seatNum,
          berthTypeCode,
          shortLabel: `${seatNum}${berthTypeCode}`,
          detailLabel: `Bench Seat ${seatNum} (${side === 'LEFT' ? 'Left' : 'Right'} ${posLabel})`,
          rowIdx: r,
          colIdx: c,
          side,
          isWindow,
          seatKind: 'BENCH',
          localX,
          localY: 0.09,
          localZ,
          highlightLocalX: localX,
          highlightLocalY: 0.086,
          badgeLocalX: localX,
          badgeLocalY: 0.135,
          badgeLocalZ: (zUnscaled - 0.008) * COACH_LONGITUDINAL_SCALE,
          badgeRotX: -0.58,
          badgeRotY: 0.45,
          eyeLocalX: localX - lookOutSignX * 0.008,
          eyeLocalY: PASSENGER_EYE_LOCAL_Y - 0.002,
          eyeLocalZ: localZ + 0.006,
          lookOutSignX,
          povEyeLocalX: localX * 0.8,
          povEyeLocalY: 0.153,
          povEyeLocalZ: localZ,
          povLookLocalX: Math.max(-0.03, Math.min(0.03, localX * 0.45)),
          povLookLocalY: 0.153,
          povLookLocalZ: Math.min(0.145, zUnscaled + 0.008) * COACH_LONGITUDINAL_SCALE,
        });
        seatNum++;
      }
    }
    return seats;
  }

  if (coachClass === 'FIRST_AC') {
    // H1 (1A): 4 enclosed side-corridor cabins/coupes (-X side): 1 (LB), 2 (UB), 3 (LB), 4 (UB)
    let seatNum = 1;
    const cabinBerthCols = [
      {
        localX: -0.048,
        zDelta: 0.019,
        tag: 'Cabin Lower (W)',
        short: 'LB' as BerthTypeCode,
        eyeY: 0.172,
        hlX: -0.039,
        hlY: 0.084,
        badgeX: -0.006,
        badgeY: 0.0955,
        badgeZDelta: 0.0235,
        badgeRotX: -1.1,
        badgeRotY: Math.PI / 2,
        povX: -0.012,
        povY: 0.148,
        povZDelta: 0.004,
        lookX: -0.028,
        lookY: 0.156,
        lookZDelta: -0.005,
      },
      {
        localX: -0.028,
        zDelta: 0.019,
        tag: 'Cabin Upper',
        short: 'UB' as BerthTypeCode,
        eyeY: 0.176,
        hlX: -0.039,
        hlY: 0.193,
        badgeX: 0.0085,
        badgeY: 0.192,
        badgeZDelta: 0.0185,
        badgeRotX: -0.18,
        badgeRotY: Math.PI / 2,
        povX: -0.012,
        povY: 0.206,
        povZDelta: 0.004,
        lookX: -0.028,
        lookY: 0.188,
        lookZDelta: -0.005,
      },
      {
        localX: -0.048,
        zDelta: -0.019,
        tag: 'Cabin Facing Lower (W)',
        short: 'LB' as BerthTypeCode,
        eyeY: 0.172,
        hlX: -0.039,
        hlY: 0.084,
        badgeX: -0.006,
        badgeY: 0.0955,
        badgeZDelta: -0.0235,
        badgeRotX: -1.1,
        badgeRotY: Math.PI / 2,
        povX: -0.012,
        povY: 0.148,
        povZDelta: -0.004,
        lookX: -0.028,
        lookY: 0.156,
        lookZDelta: 0.005,
      },
      {
        localX: -0.028,
        zDelta: -0.019,
        tag: 'Cabin Facing Upper',
        short: 'UB' as BerthTypeCode,
        eyeY: 0.176,
        hlX: -0.039,
        hlY: 0.193,
        badgeX: 0.0085,
        badgeY: 0.192,
        badgeZDelta: -0.0155,
        badgeRotX: -0.18,
        badgeRotY: Math.PI / 2,
        povX: -0.012,
        povY: 0.206,
        povZDelta: -0.004,
        lookX: -0.028,
        lookY: 0.188,
        lookZDelta: 0.005,
      },
    ] as const;

    for (let b = 0; b < BERTH_BAY_CENTERS_4.length; b++) {
      const bayZ = BERTH_BAY_CENTERS_4[BERTH_BAY_CENTERS_4.length - 1 - b]!;
      for (let c = 0; c < cabinBerthCols.length; c++) {
        const col = cabinBerthCols[c]!;
        const localZ = (bayZ + col.zDelta) * COACH_LONGITUDINAL_SCALE;
        seats.push({
          seatNumber: seatNum,
          berthTypeCode: col.short,
          shortLabel: `${seatNum}${col.short}`,
          detailLabel: `Cabin ${b + 1} Berth ${seatNum} (${col.tag})`,
          rowIdx: b,
          colIdx: c,
          side: 'LEFT',
          isWindow: true,
          seatKind: 'BERTH',
          localX: col.localX,
          localY: 0.094,
          localZ,
          highlightLocalX: col.hlX,
          highlightLocalY: col.hlY,
          badgeLocalX: col.badgeX,
          badgeLocalY: col.badgeY,
          badgeLocalZ: (bayZ + col.badgeZDelta) * COACH_LONGITUDINAL_SCALE,
          badgeRotX: col.badgeRotX,
          badgeRotY: col.badgeRotY,
          eyeLocalX: col.localX + 0.01,
          eyeLocalY: col.eyeY,
          eyeLocalZ: localZ + (col.zDelta >= 0 ? -0.004 : 0.004),
          lookOutSignX: -1,
          povEyeLocalX: col.povX,
          povEyeLocalY: col.povY,
          povEyeLocalZ: (bayZ + col.povZDelta) * COACH_LONGITUDINAL_SCALE,
          povLookLocalX: col.lookX,
          povLookLocalY: col.lookY,
          povLookLocalZ: (bayZ + col.lookZDelta) * COACH_LONGITUDINAL_SCALE,
        });
        seatNum++;
      }
    }
    return seats;
  }

  if (coachClass === 'AC_2_TIER') {
    // A1 / A2 (2A): 4 bays x 6 berths: 1 (LB), 2 (UB), 3 (LB), 4 (UB), 5 (SL), 6 (SU)
    let seatNum = 1;
    const twoTierCols = [
      {
        localX: -0.054,
        zDelta: 0.0195,
        tag: 'Lower Berth (W)',
        short: 'LB' as BerthTypeCode,
        eyeY: 0.174,
        hlX: -0.048,
        hlY: 0.083,
        badgeX: -0.0055,
        badgeY: 0.083,
        badgeZDelta: 0.0195,
        badgeRotX: -0.22,
        badgeRotY: Math.PI / 2,
        povX: -0.01,
        povY: 0.148,
        povZDelta: 0.004,
        lookX: -0.026,
        lookY: 0.156,
        lookZDelta: -0.005,
      },
      {
        localX: -0.054,
        zDelta: 0.0195,
        tag: 'Upper Berth',
        short: 'UB' as BerthTypeCode,
        eyeY: 0.176,
        hlX: -0.048,
        hlY: 0.205,
        badgeX: -0.0055,
        badgeY: 0.206,
        badgeZDelta: 0.0195,
        badgeRotX: -0.18,
        badgeRotY: Math.PI / 2,
        povX: -0.01,
        povY: 0.208,
        povZDelta: 0.004,
        lookX: -0.026,
        lookY: 0.188,
        lookZDelta: -0.005,
      },
      {
        localX: -0.054,
        zDelta: -0.0195,
        tag: 'Facing Lower (W)',
        short: 'LB' as BerthTypeCode,
        eyeY: 0.174,
        hlX: -0.048,
        hlY: 0.083,
        badgeX: -0.0055,
        badgeY: 0.083,
        badgeZDelta: -0.0155,
        badgeRotX: -0.22,
        badgeRotY: Math.PI / 2,
        povX: -0.01,
        povY: 0.148,
        povZDelta: -0.004,
        lookX: -0.026,
        lookY: 0.156,
        lookZDelta: 0.005,
      },
      {
        localX: -0.054,
        zDelta: -0.0195,
        tag: 'Facing Upper',
        short: 'UB' as BerthTypeCode,
        eyeY: 0.176,
        hlX: -0.048,
        hlY: 0.205,
        badgeX: -0.0055,
        badgeY: 0.206,
        badgeZDelta: -0.0155,
        badgeRotX: -0.18,
        badgeRotY: Math.PI / 2,
        povX: -0.01,
        povY: 0.208,
        povZDelta: -0.004,
        lookX: -0.026,
        lookY: 0.188,
        lookZDelta: 0.005,
      },
      {
        localX: 0.064,
        zDelta: 0.018,
        tag: 'Side Lower (W)',
        short: 'SL' as BerthTypeCode,
        eyeY: 0.174,
        hlX: 0.068,
        hlY: 0.083,
        badgeX: 0.062,
        badgeY: 0.096,
        badgeZDelta: 0.016,
        badgeRotX: -1.25,
        badgeRotY: Math.PI / 2,
        povX: 0.044,
        povY: 0.148,
        povZDelta: 0.004,
        lookX: 0.028,
        lookY: 0.156,
        lookZDelta: -0.005,
      },
      {
        localX: 0.064,
        zDelta: -0.018,
        tag: 'Side Upper (W)',
        short: 'SU' as BerthTypeCode,
        eyeY: 0.176,
        hlX: 0.068,
        hlY: 0.205,
        badgeX: 0.064,
        badgeY: 0.214,
        badgeZDelta: -0.016,
        badgeRotX: -1.25,
        badgeRotY: Math.PI / 2,
        povX: 0.044,
        povY: 0.208,
        povZDelta: -0.004,
        lookX: 0.028,
        lookY: 0.188,
        lookZDelta: 0.005,
      },
    ] as const;

    for (let b = 0; b < BERTH_BAY_CENTERS_4.length; b++) {
      const bayZ = BERTH_BAY_CENTERS_4[BERTH_BAY_CENTERS_4.length - 1 - b]!;
      for (let c = 0; c < twoTierCols.length; c++) {
        const col = twoTierCols[c]!;
        const side: 'LEFT' | 'RIGHT' = col.localX < 0 ? 'LEFT' : 'RIGHT';
        const lookOutSignX: -1 | 1 = side === 'LEFT' ? -1 : 1;
        const localZ = (bayZ + col.zDelta) * COACH_LONGITUDINAL_SCALE;
        seats.push({
          seatNumber: seatNum,
          berthTypeCode: col.short,
          shortLabel: `${seatNum}${col.short}`,
          detailLabel: `Berth ${seatNum} (${col.tag})`,
          rowIdx: b,
          colIdx: c,
          side,
          isWindow: true,
          seatKind: 'BERTH',
          localX: col.localX,
          localY: 0.094,
          localZ,
          highlightLocalX: col.hlX,
          highlightLocalY: col.hlY,
          badgeLocalX: col.badgeX,
          badgeLocalY: col.badgeY,
          badgeLocalZ: (bayZ + col.badgeZDelta) * COACH_LONGITUDINAL_SCALE,
          badgeRotX: col.badgeRotX,
          badgeRotY: col.badgeRotY,
          eyeLocalX: col.localX - lookOutSignX * 0.01,
          eyeLocalY: col.eyeY,
          eyeLocalZ: localZ + (col.zDelta >= 0 ? -0.004 : 0.004),
          lookOutSignX,
          povEyeLocalX: col.povX,
          povEyeLocalY: col.povY,
          povEyeLocalZ: (bayZ + col.povZDelta) * COACH_LONGITUDINAL_SCALE,
          povLookLocalX: col.lookX,
          povLookLocalY: col.lookY,
          povLookLocalZ: (bayZ + col.lookZDelta) * COACH_LONGITUDINAL_SCALE,
        });
        seatNum++;
      }
    }
    return seats;
  }

  // AC_3_TIER & SLEEPER_SL: 4 bays x 8 berths: 1 (LB), 2 (MB), 3 (UB), 4 (LB), 5 (MB), 6 (UB), 7 (SL), 8 (SU)
  const isSlClass = coachClass === 'SLEEPER_SL';
  const mainBadgeX = isSlClass ? -0.0165 : -0.0055;
  const mainHlX = isSlClass ? -0.052 : -0.048;
  const sideHlX = isSlClass ? 0.0705 : 0.068;
  const sideBadgeX = isSlClass ? 0.0665 : 0.063;
  let seatNum = 1;
  const bayCols = [
    {
      localX: -0.068,
      zDelta: 0.02,
      tag: 'Lower (W)',
      short: 'LB' as BerthTypeCode,
      isWindow: true,
      hlX: mainHlX,
      hlY: isSlClass ? 0.081 : 0.083,
      badgeX: mainBadgeX,
      badgeY: isSlClass ? 0.082 : 0.083,
      badgeZDelta: 0.0195,
      badgeRotX: -0.22,
      badgeRotY: Math.PI / 2,
      povX: -0.008,
      povY: 0.148,
      povZDelta: 0.004,
      lookX: -0.024,
      lookY: 0.156,
      lookZDelta: -0.005,
    },
    {
      localX: -0.044,
      zDelta: 0.02,
      tag: 'Middle',
      short: 'MB' as BerthTypeCode,
      isWindow: false,
      hlX: mainHlX,
      hlY: isSlClass ? 0.142 : 0.144,
      badgeX: mainBadgeX - 0.001,
      badgeY: isSlClass ? 0.143 : 0.145,
      badgeZDelta: 0.0205,
      badgeRotX: -0.22,
      badgeRotY: Math.PI / 2,
      povX: -0.008,
      povY: 0.172,
      povZDelta: 0.004,
      lookX: -0.024,
      lookY: 0.17,
      lookZDelta: -0.005,
    },
    {
      localX: -0.026,
      zDelta: 0.02,
      tag: 'Upper',
      short: 'UB' as BerthTypeCode,
      isWindow: false,
      hlX: mainHlX,
      hlY: isSlClass ? 0.202 : 0.205,
      badgeX: mainBadgeX,
      badgeY: isSlClass ? 0.203 : 0.206,
      badgeZDelta: 0.0195,
      badgeRotX: -0.18,
      badgeRotY: Math.PI / 2,
      povX: -0.008,
      povY: 0.208,
      povZDelta: 0.004,
      lookX: -0.024,
      lookY: 0.188,
      lookZDelta: -0.005,
    },
    {
      localX: -0.068,
      zDelta: -0.02,
      tag: 'Facing Lower (W)',
      short: 'LB' as BerthTypeCode,
      isWindow: true,
      hlX: mainHlX,
      hlY: isSlClass ? 0.081 : 0.083,
      badgeX: mainBadgeX,
      badgeY: isSlClass ? 0.082 : 0.083,
      badgeZDelta: -0.0155,
      badgeRotX: -0.22,
      badgeRotY: Math.PI / 2,
      povX: -0.008,
      povY: 0.148,
      povZDelta: -0.004,
      lookX: -0.024,
      lookY: 0.156,
      lookZDelta: 0.005,
    },
    {
      localX: -0.044,
      zDelta: -0.02,
      tag: 'Facing Middle',
      short: 'MB' as BerthTypeCode,
      isWindow: false,
      hlX: mainHlX,
      hlY: isSlClass ? 0.142 : 0.144,
      badgeX: mainBadgeX - 0.001,
      badgeY: isSlClass ? 0.143 : 0.145,
      badgeZDelta: -0.0155,
      badgeRotX: -0.22,
      badgeRotY: Math.PI / 2,
      povX: -0.008,
      povY: 0.172,
      povZDelta: -0.004,
      lookX: -0.024,
      lookY: 0.17,
      lookZDelta: 0.005,
    },
    {
      localX: -0.026,
      zDelta: -0.02,
      tag: 'Facing Upper',
      short: 'UB' as BerthTypeCode,
      isWindow: false,
      hlX: mainHlX,
      hlY: isSlClass ? 0.202 : 0.205,
      badgeX: mainBadgeX,
      badgeY: isSlClass ? 0.203 : 0.206,
      badgeZDelta: -0.0155,
      badgeRotX: -0.18,
      badgeRotY: Math.PI / 2,
      povX: -0.008,
      povY: 0.208,
      povZDelta: -0.004,
      lookX: -0.024,
      lookY: 0.188,
      lookZDelta: 0.005,
    },
    {
      localX: 0.064,
      zDelta: 0.018,
      tag: 'Side Lower (W)',
      short: 'SL' as BerthTypeCode,
      isWindow: true,
      hlX: sideHlX,
      hlY: isSlClass ? 0.081 : 0.083,
      badgeX: sideBadgeX,
      badgeY: isSlClass ? 0.095 : 0.096,
      badgeZDelta: 0.016,
      badgeRotX: -1.25,
      badgeRotY: Math.PI / 2,
      povX: 0.044,
      povY: 0.148,
      povZDelta: 0.004,
      lookX: 0.028,
      lookY: 0.156,
      lookZDelta: -0.005,
    },
    {
      localX: 0.064,
      zDelta: -0.018,
      tag: 'Side Upper (W)',
      short: 'SU' as BerthTypeCode,
      isWindow: true,
      hlX: sideHlX,
      hlY: isSlClass ? 0.201 : 0.205,
      badgeX: sideBadgeX + 0.001,
      badgeY: isSlClass ? 0.209 : 0.214,
      badgeZDelta: -0.016,
      badgeRotX: -1.25,
      badgeRotY: Math.PI / 2,
      povX: 0.044,
      povY: 0.208,
      povZDelta: -0.004,
      lookX: 0.028,
      lookY: 0.188,
      lookZDelta: 0.005,
    },
  ] as const;

  for (let b = 0; b < BERTH_BAY_CENTERS_4.length; b++) {
    const bayZ = BERTH_BAY_CENTERS_4[BERTH_BAY_CENTERS_4.length - 1 - b]!;
    for (let c = 0; c < bayCols.length; c++) {
      const col = bayCols[c]!;
      const side: 'LEFT' | 'RIGHT' = col.localX < 0 ? 'LEFT' : 'RIGHT';
      const lookOutSignX: -1 | 1 = side === 'LEFT' ? -1 : 1;
      const localZ = (bayZ + col.zDelta) * COACH_LONGITUDINAL_SCALE;
      seats.push({
        seatNumber: seatNum,
        berthTypeCode: col.short,
        shortLabel: `${seatNum}${col.short}`,
        detailLabel: `Berth ${seatNum} (${col.tag})`,
        rowIdx: b,
        colIdx: c,
        side,
        isWindow: col.isWindow,
        seatKind: 'BERTH',
        localX: col.localX,
        localY: 0.094,
        localZ,
        highlightLocalX: col.hlX,
        highlightLocalY: col.hlY,
        badgeLocalX: col.badgeX,
        badgeLocalY: col.badgeY,
        badgeLocalZ: (bayZ + col.badgeZDelta) * COACH_LONGITUDINAL_SCALE,
        badgeRotX: col.badgeRotX,
        badgeRotY: col.badgeRotY,
        eyeLocalX: col.localX - lookOutSignX * 0.01,
        eyeLocalY: PASSENGER_EYE_LOCAL_Y,
        eyeLocalZ: localZ + (col.zDelta >= 0 ? -0.004 : 0.004),
        lookOutSignX,
        povEyeLocalX: col.povX,
        povEyeLocalY: col.povY,
        povEyeLocalZ: (bayZ + col.povZDelta) * COACH_LONGITUDINAL_SCALE,
        povLookLocalX: col.lookX,
        povLookLocalY: col.lookY,
        povLookLocalZ: (bayZ + col.lookZDelta) * COACH_LONGITUDINAL_SCALE,
      });
      seatNum++;
    }
  }
  return seats;
}

export function getDefaultPassengerCoachIdx(train: Train): number {
  const units = buildTrainConsistUnits(train);
  return units.find((u) => u.isInteractivePassengerCoach)?.unitIdx ?? 0;
}

export const HORIZONTAL_CAR_HALF_LEN = COACH_SCENE_HALF_LEN;
export const HORIZONTAL_UNIT_GAP = 0.032;
export const HORIZONTAL_PROFILE_STRETCH = 1.6;
export const HORIZONTAL_EXHIBITION_CAR_HALF_LEN =
  COACH_SCENE_HALF_LEN * HORIZONTAL_PROFILE_STRETCH;
export const HORIZONTAL_EXHIBITION_GAP = 0.09;
export const HORIZONTAL_SELECTED_SCALE = 1.38;
export const HORIZONTAL_NEIGHBOR_SCALE = 0.82;
export const HORIZONTAL_DISTANT_SCALE = 0.72;

/**
 * Returns the target scale factor for unit `unitIdx` in the horizontal 3D rake view:
 * enlarges the focused unit while shrinking immediate neighbors & distant coaches.
 */
export function getHorizontalTargetScale(unitIdx: number, selectedIdx: number): number {
  const dist = Math.abs(unitIdx - selectedIdx);
  if (dist === 0) return HORIZONTAL_SELECTED_SCALE;
  if (dist === 1) return HORIZONTAL_NEIGHBOR_SCALE;
  return HORIZONTAL_DISTANT_SCALE;
}

/**
 * Populates `outPositions` (with zero heap allocations) for units arrayed left-to-right
 * from Engine (`0`) to Rear (`scales.length - 1`) without overlap at any scale state.
 */
export function computeHorizontalRakePositions(
  scales: ArrayLike<number>,
  count: number,
  outPositions: Float32Array | number[],
  unitLengthRatios?: ArrayLike<number>,
  halfCarLen = HORIZONTAL_CAR_HALF_LEN,
  unitGap = HORIZONTAL_UNIT_GAP
): number {
  if (count <= 0) return 0;
  outPositions[0] = 0;
  for (let i = 1; i < count; i++) {
    const prevScale = (scales[i - 1] ?? 1) * (unitLengthRatios?.[i - 1] ?? 1);
    const curScale = (scales[i] ?? 1) * (unitLengthRatios?.[i] ?? 1);
    const step = halfCarLen * (prevScale + curScale) + unitGap;
    outPositions[i] = (outPositions[i - 1] ?? 0) + step;
  }
  return outPositions[count - 1] ?? 0;
}

/**
 * Clamps horizontal camera pan X smoothly within the active rake span.
 */
export function clampHorizontalPanX(panX: number, minX: number, maxX: number): number {
  if (!Number.isFinite(panX)) return minX;
  return Math.min(maxX + 0.25, Math.max(minX - 0.25, panX));
}

export const HORIZONTAL_TAP_DRAG_THRESHOLD_PX = 5;

export function shouldRenderHorizontalUnit(
  unitIdx: number,
  selectedUnitIdx: number,
  interiorOpen: boolean
): boolean {
  if (!interiorOpen) return true;
  return unitIdx === selectedUnitIdx;
}

export function didHorizontalDragExceedThreshold(
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  thresholdPx = HORIZONTAL_TAP_DRAG_THRESHOLD_PX
): boolean {
  return Math.hypot(endX - startX, endY - startY) > thresholdPx;
}

export type HorizontalTapAction = 'IGNORED_DRAG' | 'SELECT_UNIT' | 'ENTER_INTERIOR';

export interface HorizontalTapResolution {
  nextSelectedUnitIdx: number;
  nextInteriorOpen: boolean;
  action: HorizontalTapAction;
}

/**
 * Two-step horizontal rake tap resolver:
 * - Ignores pointer releases after pan/swipe drags so dragging never accidentally enters/selects.
 * - Selects & centers an unselected coach in exterior rake view.
 * - Enters the 3D interior view when tapping an already-selected interactive passenger coach.
 */
export function resolveHorizontalUnitTap(
  tappedUnitIdx: number,
  selectedUnitIdx: number,
  isInteriorOpen: boolean,
  canEnterInterior: boolean,
  didDrag: boolean
): HorizontalTapResolution {
  if (didDrag) {
    return {
      nextSelectedUnitIdx: selectedUnitIdx,
      nextInteriorOpen: isInteriorOpen,
      action: 'IGNORED_DRAG',
    };
  }
  if (tappedUnitIdx !== selectedUnitIdx) {
    return {
      nextSelectedUnitIdx: tappedUnitIdx,
      nextInteriorOpen: false,
      action: 'SELECT_UNIT',
    };
  }
  if (!isInteriorOpen && canEnterInterior) {
    return {
      nextSelectedUnitIdx: tappedUnitIdx,
      nextInteriorOpen: true,
      action: 'ENTER_INTERIOR',
    };
  }
  return {
    nextSelectedUnitIdx: tappedUnitIdx,
    nextInteriorOpen: isInteriorOpen && canEnterInterior,
    action: 'SELECT_UNIT',
  };
}

export type HorizontalSeatTapAction = 'IGNORED_DRAG' | 'SELECT_SEAT' | 'ENTER_SEAT_POV';

export interface HorizontalSeatTapResolution {
  nextSelectedSeatNumber: number;
  nextSeatPovOpen: boolean;
  action: HorizontalSeatTapAction;
}

/**
 * Two-step seat/berth tap resolver inside the isolated compartment interior:
 * - Ignores pointer releases after orbit/pan drags so dragging never switches seat/POV.
 * - Tapping an unselected seat/berth selects and highlights it.
 * - Tapping an already-selected seat/berth enters in-coach Seat POV directly.
 */
export function resolveHorizontalSeatTap(
  tappedSeatNumber: number,
  selectedSeatNumber: number | null,
  isSeatPovOpen: boolean,
  didDrag: boolean
): HorizontalSeatTapResolution {
  if (didDrag) {
    return {
      nextSelectedSeatNumber: selectedSeatNumber ?? tappedSeatNumber,
      nextSeatPovOpen: isSeatPovOpen,
      action: 'IGNORED_DRAG',
    };
  }
  if (tappedSeatNumber !== selectedSeatNumber) {
    return {
      nextSelectedSeatNumber: tappedSeatNumber,
      nextSeatPovOpen: false,
      action: 'SELECT_SEAT',
    };
  }
  if (!isSeatPovOpen) {
    return {
      nextSelectedSeatNumber: tappedSeatNumber,
      nextSeatPovOpen: true,
      action: 'ENTER_SEAT_POV',
    };
  }
  return {
    nextSelectedSeatNumber: tappedSeatNumber,
    nextSeatPovOpen: true,
    action: 'SELECT_SEAT',
  };
}
