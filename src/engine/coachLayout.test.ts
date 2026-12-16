import { describe, expect, it } from 'vitest';
import rawDataset from '../../public/data/corridors/sbc-mas.json';
import type { CorridorDataset } from '../types/railway';
import {
  COACH_LONGITUDINAL_SCALE,
  COACH_REAL_LENGTH_M,
  HORIZONTAL_CAR_HALF_LEN,
  HORIZONTAL_DISTANT_SCALE,
  HORIZONTAL_EXHIBITION_CAR_HALF_LEN,
  HORIZONTAL_EXHIBITION_GAP,
  HORIZONTAL_NEIGHBOR_SCALE,
  HORIZONTAL_SELECTED_SCALE,
  HORIZONTAL_TAP_DRAG_THRESHOLD_PX,
  INTERIOR_WINDOW_BAYS,
  LOCOMOTIVE_REAL_LENGTH_M,
  LOCOMOTIVE_TO_COACH_LENGTH_RATIO,
  PASSENGER_EYE_LOCAL_Y,
  buildConsistUnitsForCategory,
  buildSeatsForCoach,
  buildTrainConsistUnits,
  clampHorizontalPanX,
  computeHorizontalRakePositions,
  didHorizontalDragExceedThreshold,
  getCoachExteriorStyle,
  getDefaultPassengerCoachIdx,
  getHorizontalTargetScale,
  resolveHorizontalSeatTap,
  resolveHorizontalUnitTap,
  shouldRenderHorizontalUnit,
} from './coachLayout';

const dataset = rawDataset as CorridorDataset;

describe('coachLayout tier consists, archetypes, and interior seat coordinates', () => {
  it('builds tier-accurate consists across Mail/Express (1A,2A,3A,SL,GS), Shatabdi, Vande Bharat, Intercity, and Bullet', () => {
    const mailUnits = buildConsistUnitsForCategory('Mail/Express');
    expect(mailUnits).toHaveLength(16);
    expect(mailUnits[0]!.tierCode).toBe('LOCO');
    expect(mailUnits[1]!).toMatchObject({
      code: 'H1',
      tierCode: '1A',
      coachClass: 'FIRST_AC',
      furnitureKind: 'BERTH_1A',
    });
    expect(mailUnits[2]!).toMatchObject({
      code: 'A1',
      tierCode: '2A',
      coachClass: 'AC_2_TIER',
      furnitureKind: 'BERTH_2A',
    });
    expect(mailUnits[4]!).toMatchObject({
      code: 'B1',
      tierCode: '3A',
      coachClass: 'AC_3_TIER',
      furnitureKind: 'BERTH_3A',
    });
    expect(mailUnits[9]!).toMatchObject({
      code: 'S1',
      tierCode: 'SL',
      coachClass: 'SLEEPER_SL',
      furnitureKind: 'BERTH_SL',
    });
    expect(mailUnits[14]!).toMatchObject({
      code: 'GS1',
      tierCode: 'GS',
      coachClass: 'PASSENGER_GS',
      furnitureKind: 'COMMUTER_GS',
      rows: 6,
      seatsPerRow: 6,
    });
    // Sleeper warm tan vs AC 3-Tier cool blue & 1A vs 2A distinct accent colors
    expect(mailUnits[9]!.seatAccentHex).not.toBe(mailUnits[4]!.seatAccentHex);
    expect(mailUnits[1]!.seatAccentHex).not.toBe(mailUnits[2]!.seatAccentHex);

    const shatabdiUnits = buildConsistUnitsForCategory('Shatabdi');
    expect(shatabdiUnits).toHaveLength(14);
    expect(shatabdiUnits[1]!).toMatchObject({
      code: 'E1',
      tierCode: 'EC',
      coachClass: 'EXEC_CHAIR',
      furnitureKind: 'CHAIR_EC',
    });
    expect(shatabdiUnits[3]!).toMatchObject({
      code: 'C1',
      tierCode: 'CC',
      coachClass: 'CHAIR_CAR',
      furnitureKind: 'CHAIR_CC',
    });

    const vbUnits = buildConsistUnitsForCategory('Vande Bharat');
    expect(vbUnits).toHaveLength(16);
    expect(vbUnits[0]!.code).toBe('DTC-F');
    expect(vbUnits[0]!.isInteractivePassengerCoach).toBe(false);
    expect(vbUnits[7]!.tierCode).toBe('EC');
    expect(vbUnits[15]!.code).toBe('DTC-R');

    const intercityUnits = buildConsistUnitsForCategory('Intercity');
    expect(intercityUnits).toHaveLength(13);
    expect(intercityUnits[1]!.tierCode).toBe('CC');
    expect(intercityUnits[5]!).toMatchObject({
      code: 'D1',
      tierCode: '2S',
      furnitureKind: 'COMMUTER_GS',
      rows: 6,
      seatsPerRow: 6,
    });
    expect(intercityUnits[10]!.tierCode).toBe('GS');

    const bulletUnits = buildConsistUnitsForCategory('Bullet');
    expect(bulletUnits).toHaveLength(16);
    expect(bulletUnits[1]!.tierCode).toBe('EX');
    expect(bulletUnits[3]!.tierCode).toBe('ST');
    expect(bulletUnits[3]!.coachClass).toBe('BULLET_HS');

    for (const train of dataset.trains) {
      const units = buildTrainConsistUnits(train);
      const defaultIdx = getDefaultPassengerCoachIdx(train);
      expect(units[defaultIdx]!.isInteractivePassengerCoach).toBe(true);
    }
  });

  it('generates tier-matched seat/berth counts and safe eye-level coordinates clear of walls and seat backs', () => {
    expect(buildSeatsForCoach('LOCO')).toEqual([]);

    const ccSeats = buildSeatsForCoach('CHAIR_CAR');
    const ecSeats = buildSeatsForCoach('EXEC_CHAIR');
    const hsSeats = buildSeatsForCoach('BULLET_HS');
    const firstAc = buildSeatsForCoach('FIRST_AC');
    const twoTier = buildSeatsForCoach('AC_2_TIER');
    const threeTier = buildSeatsForCoach('AC_3_TIER');
    const sleeper = buildSeatsForCoach('SLEEPER_SL');
    const general = buildSeatsForCoach('PASSENGER_GS');

    expect(ccSeats).toHaveLength(24);
    expect(ecSeats).toHaveLength(15);
    expect(hsSeats).toHaveLength(15);
    expect(firstAc).toHaveLength(16);
    expect(twoTier).toHaveLength(24);
    expect(threeTier).toHaveLength(32);
    expect(sleeper).toHaveLength(32);
    expect(general).toHaveLength(36);

    // H1 (1A): side-corridor cabins keep all berths on the -X cabin side with zero middle/side berths
    expect(firstAc.every((s) => s.side === 'LEFT' && s.localX < 0)).toBe(true);
    expect(firstAc.some((s) => s.shortLabel.endsWith('MB'))).toBe(false);

    // A1/A2 (2A): 2-tier bays + side lower/upper with zero middle berths
    expect(twoTier.some((s) => s.side === 'LEFT')).toBe(true);
    expect(twoTier.some((s) => s.side === 'RIGHT')).toBe(true);
    expect(twoTier.some((s) => s.shortLabel.endsWith('MB'))).toBe(false);

    // B (3A) & SL: both include middle berths alongside side berths
    expect(threeTier.some((s) => s.shortLabel.endsWith('MB'))).toBe(true);
    expect(sleeper.some((s) => s.shortLabel.endsWith('MB'))).toBe(true);

    // D / GS (2S & General): 3+3 left/right layout around an open central aisle
    expect(general.filter((s) => s.side === 'LEFT')).toHaveLength(18);
    expect(general.filter((s) => s.side === 'RIGHT')).toHaveLength(18);
    expect(general.every((s) => Math.abs(s.localX) >= 0.025)).toBe(true);

    for (const seat of [...ccSeats, ...ecSeats, ...hsSeats, ...firstAc, ...twoTier, ...threeTier, ...sleeper, ...general]) {
      expect(Math.abs(seat.localX)).toBeLessThan(0.085);
      expect(Math.abs(seat.eyeLocalX)).toBeLessThan(Math.abs(seat.localX));
      expect(Math.abs(seat.localZ)).toBeLessThan(0.14 * COACH_LONGITUDINAL_SCALE);
      expect(seat.eyeLocalY).toBeGreaterThanOrEqual(PASSENGER_EYE_LOCAL_Y - 0.004);
      expect(seat.eyeLocalY).toBeGreaterThan(seat.localY + 0.06);
      expect(seat.eyeLocalY).toBeLessThan(0.197);
    }
  });

  it('computes horizontal engine-to-end scale contrast, non-overlapping rake positions, and pan bounds', () => {
    // Focus scale contrast: selected up, neighbors down, distant smaller
    expect(getHorizontalTargetScale(4, 4)).toBe(HORIZONTAL_SELECTED_SCALE);
    expect(getHorizontalTargetScale(3, 4)).toBe(HORIZONTAL_NEIGHBOR_SCALE);
    expect(getHorizontalTargetScale(5, 4)).toBe(HORIZONTAL_NEIGHBOR_SCALE);
    expect(getHorizontalTargetScale(0, 4)).toBe(HORIZONTAL_DISTANT_SCALE);
    expect(HORIZONTAL_SELECTED_SCALE).toBeGreaterThan(1);
    expect(HORIZONTAL_NEIGHBOR_SCALE).toBeLessThan(1);
    expect(HORIZONTAL_DISTANT_SCALE).toBeLessThan(HORIZONTAL_NEIGHBOR_SCALE);

    const count = 16;
    const scales = new Float32Array(count);
    const posX = new Float32Array(count);

    for (const selectedIdx of [0, 7, 15]) {
      for (let i = 0; i < count; i += 1) {
        scales[i] = getHorizontalTargetScale(i, selectedIdx);
      }
      const totalWidth = computeHorizontalRakePositions(scales, count, posX);
      expect(totalWidth).toBeGreaterThan(0);

      for (let i = 1; i < count; i += 1) {
        // Every consecutive compartment has strictly positive center separation with no overlap
        const prevRightEdge = posX[i - 1]! + HORIZONTAL_CAR_HALF_LEN * scales[i - 1]!;
        const nextLeftEdge = posX[i]! - HORIZONTAL_CAR_HALF_LEN * scales[i]!;
        expect(nextLeftEdge).toBeGreaterThan(prevRightEdge);
      }

      // Clamping keeps swipe/pan safely within rake endpoints (+0.25 margin)
      const minX = posX[0]!;
      const maxX = posX[count - 1]!;
      expect(clampHorizontalPanX(minX - 5, minX, maxX)).toBe(minX - 0.25);
      expect(clampHorizontalPanX(maxX + 5, minX, maxX)).toBe(maxX + 0.25);
      expect(clampHorizontalPanX(Number.NaN, minX, maxX)).toBe(minX);
      expect(clampHorizontalPanX(posX[selectedIdx]!, minX, maxX)).toBe(posX[selectedIdx]!);
    }

    // Verify 18–23 m locomotive length scaling propagates cleanly into horizontal rake positions
    expect(LOCOMOTIVE_REAL_LENGTH_M).toBeGreaterThanOrEqual(18);
    expect(LOCOMOTIVE_REAL_LENGTH_M).toBeLessThanOrEqual(23);
    const mailUnits = buildConsistUnitsForCategory('Mail/Express');
    expect(mailUnits[0]!.lengthMeters).toBe(LOCOMOTIVE_REAL_LENGTH_M);
    expect(mailUnits[1]!.lengthMeters).toBe(COACH_REAL_LENGTH_M);

    const ratios = mailUnits.map((u) => u.lengthRatioToCoach);
    const unitScales = mailUnits.map((_, i) => getHorizontalTargetScale(i, 0));
    const unitPosX = new Float32Array(mailUnits.length);
    computeHorizontalRakePositions(
      unitScales,
      mailUnits.length,
      unitPosX,
      ratios,
      HORIZONTAL_EXHIBITION_CAR_HALF_LEN,
      HORIZONTAL_EXHIBITION_GAP
    );
    const locoRightEdge =
      unitPosX[0]! + HORIZONTAL_EXHIBITION_CAR_HALF_LEN * unitScales[0]! * LOCOMOTIVE_TO_COACH_LENGTH_RATIO;
    const firstCoachLeftEdge = unitPosX[1]! - HORIZONTAL_EXHIBITION_CAR_HALF_LEN * unitScales[1]!;
    expect(firstCoachLeftEdge).toBeGreaterThan(locoRightEdge);
    expect(COACH_LONGITUDINAL_SCALE).toBeGreaterThanOrEqual(1.9);
    expect(HORIZONTAL_EXHIBITION_CAR_HALF_LEN).toBeGreaterThan(HORIZONTAL_CAR_HALF_LEN);
  });

  it('assigns tier-aware LHB shell variants, silver skirts, and window curtain details cleanly', () => {
    const mailUnits = buildConsistUnitsForCategory('Mail/Express');
    const style1A = getCoachExteriorStyle('Mail/Express', mailUnits[1]);
    const style2A = getCoachExteriorStyle('Mail/Express', mailUnits[2]);
    const style3A = getCoachExteriorStyle('Mail/Express', mailUnits[4]);
    const styleSL = getCoachExteriorStyle('Mail/Express', mailUnits[9]);
    const styleGS = getCoachExteriorStyle('Mail/Express', mailUnits[14]);

    expect(style1A.shellVariant).toBe('COACH_1A');
    expect(style1A.isAcTintedExterior).toBe(true);
    expect(style1A.curtainColor).not.toBeNull();
    expect(style2A.shellVariant).toBe('COACH_AC');
    expect(style2A.isAcTintedExterior).toBe(true);
    expect(style2A.curtainColor).not.toBeNull();
    expect(style3A.shellVariant).toBe('COACH_AC');
    expect(style3A.isAcTintedExterior).toBe(true);
    expect(style3A.curtainColor).toBeNull();
    expect(styleSL.shellVariant).toBe('COACH_SL');
    expect(styleSL.isAcTintedExterior).toBe(false);
    expect(styleSL.curtainColor).toBeNull();
    expect(styleGS.shellVariant).toBe('COACH_SL');
    expect(styleGS.isAcTintedExterior).toBe(false);
    expect(styleGS.stripeColor).not.toBe(style1A.stripeColor);
    expect(style1A.skirtColor).not.toBe(style1A.bodyColor);

    const vbUnits = buildConsistUnitsForCategory('Vande Bharat');
    expect(getCoachExteriorStyle('Vande Bharat', vbUnits[1]).shellVariant).toBe('COACH_EMU');
    expect(getCoachExteriorStyle('Vande Bharat', vbUnits[1]).isAcTintedExterior).toBe(true);
    expect(getCoachExteriorStyle('Vande Bharat', vbUnits[7]).curtainColor).not.toBeNull();
  });

  it('implements two-step tap to enter selected coach interior while ignoring pan/swipe drags', () => {
    expect(HORIZONTAL_TAP_DRAG_THRESHOLD_PX).toBe(5);
    expect(didHorizontalDragExceedThreshold(120, 300, 123, 302)).toBe(false);
    expect(didHorizontalDragExceedThreshold(120, 300, 134, 303)).toBe(true);

    // Step 1: tapping an unselected coach selects & centers it without entering interior
    expect(resolveHorizontalUnitTap(4, 1, false, true, false)).toEqual({
      nextSelectedUnitIdx: 4,
      nextInteriorOpen: false,
      action: 'SELECT_UNIT',
    });

    // Step 2: tapping the already-selected passenger coach a second time enters its interior
    expect(resolveHorizontalUnitTap(4, 4, false, true, false)).toEqual({
      nextSelectedUnitIdx: 4,
      nextInteriorOpen: true,
      action: 'ENTER_INTERIOR',
    });

    // Drag/swipe release must never accidentally select another unit or enter interior
    expect(resolveHorizontalUnitTap(4, 4, false, true, true)).toEqual({
      nextSelectedUnitIdx: 4,
      nextInteriorOpen: false,
      action: 'IGNORED_DRAG',
    });
    expect(resolveHorizontalUnitTap(7, 4, true, true, true)).toEqual({
      nextSelectedUnitIdx: 4,
      nextInteriorOpen: true,
      action: 'IGNORED_DRAG',
    });

    // Non-passenger units (e.g., LOCO / driving cab) stay in exterior view even on repeated tap
    expect(resolveHorizontalUnitTap(0, 0, false, false, false)).toEqual({
      nextSelectedUnitIdx: 0,
      nextInteriorOpen: false,
      action: 'SELECT_UNIT',
    });

    // Tapping a different unit while inside an interior switches cleanly to that unit
    expect(resolveHorizontalUnitTap(9, 4, true, true, false)).toEqual({
      nextSelectedUnitIdx: 9,
      nextInteriorOpen: false,
      action: 'SELECT_UNIT',
    });

    // Single-compartment isolation hides every other unit when interiorOpen is true
    for (let u = 0; u < 16; u++) {
      expect(shouldRenderHorizontalUnit(u, 4, false)).toBe(true);
      expect(shouldRenderHorizontalUnit(u, 4, true)).toBe(u === 4);
    }
  });

  it('aligns interior bay windows with saloon bays and provides tier-accurate seat/berth numbers & badge anchors', () => {
    expect(INTERIOR_WINDOW_BAYS).toHaveLength(4);
    for (let i = 0; i < INTERIOR_WINDOW_BAYS.length; i++) {
      const bay = INTERIOR_WINDOW_BAYS[i]!;
      expect(bay.bottomY).toBeLessThan(PASSENGER_EYE_LOCAL_Y);
      expect(bay.topY).toBeGreaterThan(PASSENGER_EYE_LOCAL_Y);
      expect(bay.spanLocalZ).toBeCloseTo(bay.spanUnscaledZ * COACH_LONGITUDINAL_SCALE, 5);
      if (i > 0) {
        expect(bay.centerUnscaledZ).toBeGreaterThan(INTERIOR_WINDOW_BAYS[i - 1]!.centerUnscaledZ);
      }
    }

    // Indian Railways sequential berth numbering per bay:
    // 1A (H1): 1 (LB), 2 (UB), 3 (LB), 4 (UB)
    const ac1Seats = buildSeatsForCoach('FIRST_AC');
    expect(ac1Seats.slice(0, 4).map((s) => `${s.seatNumber}${s.berthTypeCode}`)).toEqual([
      '1LB',
      '2UB',
      '3LB',
      '4UB',
    ]);
    expect(ac1Seats[1]!.highlightLocalY).toBeGreaterThan(ac1Seats[0]!.highlightLocalY + 0.08);
    expect(ac1Seats[1]!.povEyeLocalY).toBeGreaterThan(0.2);

    // 2A (A1/A2): 6-berth bays -> 1 (LB), 2 (UB), 3 (LB), 4 (UB), 5 (SL), 6 (SU)
    const ac2Seats = buildSeatsForCoach('AC_2_TIER');
    expect(ac2Seats.slice(0, 6).map((s) => `${s.seatNumber}${s.berthTypeCode}`)).toEqual([
      '1LB',
      '2UB',
      '3LB',
      '4UB',
      '5SL',
      '6SU',
    ]);
    expect(ac2Seats.slice(6, 12).map((s) => `${s.seatNumber}${s.berthTypeCode}`)).toEqual([
      '7LB',
      '8UB',
      '9LB',
      '10UB',
      '11SL',
      '12SU',
    ]);

    // 3A (B) & SL: 8-berth bays -> 1 (LB), 2 (MB), 3 (UB), 4 (LB), 5 (MB), 6 (UB), 7 (SL), 8 (SU), continuing 9..16
    for (const cls of ['AC_3_TIER', 'SLEEPER_SL'] as const) {
      const baySeats = buildSeatsForCoach(cls);
      expect(baySeats.slice(0, 8).map((s) => `${s.seatNumber}${s.berthTypeCode}`)).toEqual([
        '1LB',
        '2MB',
        '3UB',
        '4LB',
        '5MB',
        '6UB',
        '7SL',
        '8SU',
      ]);
      expect(baySeats.slice(8, 16).map((s) => `${s.seatNumber}${s.berthTypeCode}`)).toEqual([
        '9LB',
        '10MB',
        '11UB',
        '12LB',
        '13MB',
        '14UB',
        '15SL',
        '16SU',
      ]);
      expect(baySeats[1]!.highlightLocalY).toBeGreaterThan(baySeats[0]!.highlightLocalY);
      expect(baySeats[2]!.highlightLocalY).toBeGreaterThan(baySeats[1]!.highlightLocalY);
      expect(baySeats[7]!.highlightLocalY).toBeGreaterThan(baySeats[6]!.highlightLocalY);
    }

    // Two-step tap-on-seat Seat POV interaction with drag threshold guard
    expect(resolveHorizontalSeatTap(5, 1, false, false)).toEqual({
      nextSelectedSeatNumber: 5,
      nextSeatPovOpen: false,
      action: 'SELECT_SEAT',
    });
    expect(resolveHorizontalSeatTap(5, 5, false, false)).toEqual({
      nextSelectedSeatNumber: 5,
      nextSeatPovOpen: true,
      action: 'ENTER_SEAT_POV',
    });
    expect(resolveHorizontalSeatTap(5, 5, false, true)).toEqual({
      nextSelectedSeatNumber: 5,
      nextSeatPovOpen: false,
      action: 'IGNORED_DRAG',
    });

    for (const cls of [
      'FIRST_AC',
      'AC_2_TIER',
      'AC_3_TIER',
      'SLEEPER_SL',
      'CHAIR_CAR',
      'EXEC_CHAIR',
      'PASSENGER_GS',
      'BULLET_HS',
    ] as const) {
      const list = buildSeatsForCoach(cls);
      const seen = new Set<number>();
      for (const s of list) {
        expect(seen.has(s.seatNumber)).toBe(false);
        seen.add(s.seatNumber);
        expect(s.shortLabel).toBe(`${s.seatNumber}${s.berthTypeCode}`);
        expect(Number.isFinite(s.badgeLocalX)).toBe(true);
        expect(Number.isFinite(s.badgeLocalY)).toBe(true);
        expect(Number.isFinite(s.badgeLocalZ)).toBe(true);
        expect(Math.abs(s.badgeLocalX)).toBeLessThan(0.088);
        expect(Math.abs(s.badgeLocalZ)).toBeLessThan(0.16 * COACH_LONGITUDINAL_SCALE);
        expect(Math.abs(s.povEyeLocalX)).toBeLessThan(0.085);
        expect(s.povEyeLocalY).toBeGreaterThan(0.12);
        expect(s.povEyeLocalY).toBeLessThan(0.228);
      }
    }
  });
});
