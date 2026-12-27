# BharatRail 3D — Autonomous Corridor Playbook

You are expanding the pan-India 3D railway network in `d:\bharatrail-3d`.
Follow this exact loop for every requested route or batch. Never ask the user for per-route prompts unless a hard build/test error cannot be resolved safely.

---

## 1. Inspect Registry & Compute Next Free Slot
Before planning any corridor:
1. Read `src/data/corridors.ts` (`CORRIDOR_REGISTRY` and `CORRIDOR_TRAIN_INDEX`) and list `public/data/corridors/*.json`.
2. Record every existing corridor code (both `A-B` and reverse `B-A`) and every occupied route number.
3. Set `nextRouteNumber = maxExistingRouteNumber + 1`. Never hardcode or overwrite an occupied route number.

---

## 2. Select Next Unique Corridor (Skip Duplicates, Do NOT Stop)
1. Pick a real Indian Railways corridor that connects logically to an existing junction in `CORRIDOR_REGISTRY` (e.g., continuing `SA-KPD` → `KPD-MAS`, or branching from any existing hub).
2. **Duplicate check (non-blocking):**
   - If the chosen corridor code (`A-B` or `B-A`) or slug already exists in `CORRIDOR_REGISTRY` or `public/data/corridors/`, **do NOT stop and do NOT fail the batch**.
   - Log `SKIPPED (duplicate): <CODE>` to `artifacts/corridor-loop.log`.
   - Immediately pick the next un-registered real-world corridor connecting to an existing junction and repeat the check until you find a unique one.
3. Only assign `nextRouteNumber` once uniqueness is confirmed.

---

## 3. Geometry, Stations & Schedule Standards
For each unique corridor, generate `public/data/corridors/<slug>.json` (or populate `routes.queue.json` and run `scripts/corridor-loop.mjs`) with:
- **Shared anchors:** Reuse exact coordinates for any junction station already present in another corridor JSON (zero drift at shared stations, guarded by `<= 0.6°` proximity check).
- **Minimum station spacing (`>= 15 km`):** Space rendered stations at least `~15 km` apart so station platforms never sit nose-to-nose. On short branches, keep only major/junction stops and drop cramped wayside halts while keeping `>= 10` geo-projected spline waypoints along the corridor.
- **Coast & terrain bounds:** Geo-project waypoints and stations inside `INDIA_MAINLAND_COAST` with spline `minY >= 0.04`.
- **Platforms & throats:** Set real Indian Railways platform counts on district headquarters, junctions, and major secondary stops (e.g., `KVZ` 4, `TPTY` 6, `BPP` 4, `NDL` 4, `CTO` 3) and `2` platforms only on minor wayside halts, ensuring clearances pass, terminal/junction throats stay smooth (`<= 12.5° / 11°`), and `dupPF === 0`.
- **Real Indian Railways schedules:** 6 bidirectional collision-free trains using genuine Indian Railways train numbers and names that actually traverse the corridor (use Vande Bharat only where VB operates; reuse real passing/terminating Express, Passenger, MEMU, or DEMU services on short branches rather than inventing Vande Bharat trains). Keep every `trainNumber` unique across `CORRIDOR_TRAIN_INDEX` with **no overnight halts near `00:45 IST`**.
- **Registry & tests:** Register the corridor in `src/data/corridors.ts` (`CORRIDOR_REGISTRY` and `CORRIDOR_TRAIN_INDEX`) and add full checks in `src/data/corridors.test.ts` (spline `minY >= 0.04`, station deduplication, `>= 15 km` station spacing, clearances, block signaling, `00:45 IST` activity, `dupPF: 0`, cross-corridor index).

---

## 4. Strict File Allowlist & Protected Invariants
- **Allowed to edit:** `public/data/corridors/*.json`, `src/data/corridors.ts`, `src/data/corridors.test.ts`, `routes.queue.json`, `artifacts/corridor-loop.log`.
- **Strictly DO NOT modify:**
  - Shared materials: `platformActiveMat`, `canopyMat`, `oheWireMat`
  - Map geometry: `indiaLandGeo`
  - Interpolation fix: Fritsch–Carlson PCHIP `Y` interpolation in `src/engine/routeMath.ts`
  - OHE gantry spacing: `computeTrackRenderBudgets` (`~5.13 wu` world-space spacing matching Route #1)
  - Train coupling & gangways in `TrainFleet.tsx`: `MIN_COACH_WORLD_SPACING_WU = COACH_SCENE_LENGTH_WU + 0.07`, `MIN_INTER_CAR_GAP_WU = 0.07`, `#263244` gangway bellows

---

## 5. Sequential Verification Gate
Process routes **one by one**, never all in a single unverified edit:
1. Run `npm run typecheck`, `npm test`, and `npm run build` after each route.
2. If a route fails a fixable schedule/platform check (`00:45 IST`, train number clash, `dupPF`), adjust that single route's data and retry once.
3. If it still fails, revert **only the failing route's changes** (leaving all previously passing routes intact), log `FAILED (rolled back): <CODE>` in `artifacts/corridor-loop.log`, and stop for human review.
4. On pass, append `PASS: #<NUM> <CODE>` to `artifacts/corridor-loop.log` and proceed to the next route in the batch.