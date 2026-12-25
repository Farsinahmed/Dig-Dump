# Implementation Plan — Forest Excavation Sandbox (PlayCanvas v2)

## Goal Description

Evolve the existing PlayCanvas Engine v2 + TypeScript excavation sandbox into a **2.4 km × 2.4 km (~6 km²) Open-World Forest Excavation & Off-Road Sandbox** with realistic vehicle boarding/seating, solid animated arm/bed collisions with swept anti-tunneling, JCB-style hydraulic excavator work cycles, streamed terrain & dynamic trail marks, detailed low-poly/GLB vehicles and articulated character animation, rich sunny color grading, full procedural/audio ambiance, and offline IndexedDB/PWA support.

> **Authority Rule:** This updated 4-Part Forest World plan supersedes the earlier 120 m desert/canyon/racing-track plan wherever they differ.

---

## Core Architecture & Updates

### Key Technical Pillars
1. **Excavator-Only Excavation:** Only the Excavator can dig (`digBrush`) or dump from its bucket (`dumpBrush` / truck load). On-foot worker, Dirt Bikes, and other inputs never dig; the cursor ring and Dig button hide whenever the Excavator is inactive (Dump Truck shows Tip Bed only when loaded).
2. **Physical Boarding & Seated Character Flow:** Pressing `F` (or switching to a vehicle via `1–3` / HUD pill) moves the character to the vehicle's door/seat entry point, plays a `climb-in` / `mount` animation, and seats the **same** character visibly inside the cab or on the bike saddle (zero duplicate character left outside). Vehicle controls remain locked until boarding completes. Pressing `F` / exiting plays the reverse animation onto a verified clear ground spot.
3. **3D Animated Colliders & Swept Substeps:**
   - Every dynamic vehicle exposes height-bounded (`minY..maxY`) circle/OBB/capsule colliders.
   - The Excavator exposes live world-space colliders along its animated **boom, stick, and bucket**; the Dump Truck exposes its chassis and tilting bed.
   - High-speed motion uses swept substeps (`maxStep <= min(radius * 0.45, 0.25 m)`) so bikes, truck, props, and character never tunnel through arm segments, truck beds, trees, bridges, or rocks.
4. **JCB Hydraulic Work Cycle:** Analytical 2-bone IK + smooth hydraulic rate-limited easing, mechanical joint limits, vertical clearance over the Excavator's own cab/tracks and over the Dump Truck's bed wall, and a full `reach -> dig -> curl -> lift high -> swing -> tip/release -> return` cycle.
5. **Streamed 2.4 km × 2.4 km Forest World (Part 2):** Chunked streaming terrain around the player (`500 m` benchmark gate first, then expanded to `2.4 km × 2.4 km`), saving only modified chunks in IndexedDB (`idb`), dynamic tyre/track trail wear, natural forest props (trees, bushes, grass, rocks, logs, hills, clearings), flowing river with bridge & shallow crossing (water slows vehicles), construction clearing, free forest trail-ride mission, mini-map, and "Return to Base" button.
6. **Detailed Models, Textures & Character Animation (Part 3):** Articulated character animations (`idle`, `walk`, `run`, `jump`, `climb-in`, `seated`, `driving`, `exit`), detailed multi-part vehicles / CC0 GLB models recorded in `ASSETS.md`, slope/material-blended ground textures, bark/rock/water/paint textures compressed/sized for mobile.
7. **Sunny Forest Color Grading, FX & Full Audio (Part 4):** Warm sunlit mood with rich saturated greens (no orange wash on foliage), soft shadows, affordable AO, animated water, swaying trees, dust/mud/river splashes, full Web Audio SFX (engines, hydraulics, footsteps, water, birds) with Mute, and High/Low graphics settings targeting **60 FPS desktop / 30+ FPS Android / < 80 draw calls including shadows**.

---

## Phased Delivery Roadmap (4 Parts)

### Part 1: Fix Gameplay and Physics
- **Scope**:
  - **Excavator-only digging/dumping**: Remove `digBrush` from `WorkerPlayer` and all non-excavator paths; hide `CursorRing` unless `Excavator` is active (`seated`); show `Dig/Dump` action button only for Excavator (and `Tip Bed` for Dump Truck when loaded). Dump Truck tips only its own `loadM3`.
  - **Real Boarding & Seated Character**: Add `BoardState` (`onFoot` | `walkingToVehicle` | `entering` | `seated` | `exiting`) in `VehicleManager` & `WorkerPlayer`. Walk to vehicle door/mount spot, play climb-in/mount animation, parent/seat the character inside the Excavator/Truck cab (open-framed glass cabs so driver is visible) or on the Dirt Bike saddle (remove duplicate `riderEntity`), lock vehicle controls until `seated`, and play reverse exit onto a collision-checked clear ground spot.
  - **Animated Colliders & Swept Anti-Tunneling**: Add vertical `(minY, maxY)` bounds to `CollisionWorld` circle/OBB/segment colliders; expose Excavator boom, stick, and bucket live world colliders + Dump Truck bed collider; add swept substep integration (`resolveSweptCircleMotion`, `resolveSweptObbMotion`) so fast bikes/truck/character never pass through arm parts, truck bed, obstacles, or props.
  - **Upgraded Vehicle Physics & JCB Hydraulic Cycle**: Improve mass/momentum, suspension bump/rebound, slope traction/rollback, bike lean/landing shock/crash reaction, and vehicle handling differentiation. Implement smooth rate-limited JCB work cycle (`reach -> dig -> curl -> liftHigh -> swing -> tip -> return`) with joint limits and truck/self anti-clipping clearance.
- **Acceptance Criteria**:
  - `npx.cmd vitest run`, `npx.cmd tsc --noEmit`, and `npm.cmd run build` pass.
  - Only Excavator digs; cursor ring & Dig UI hide for Worker/Bikes/Truck; Truck tips only its own load.
  - Entering any vehicle walks character to door, climbs in, seats character visibly inside/on vehicle with no duplicate outside, and locks controls until seated; exiting reverses smoothly onto clear ground.
  - Animated boom/stick/bucket and truck bed block bikes, truck, and player cleanly even at high speed; JCB cycle lifts cleanly over truck side without clipping.

### Part 2: Forest World (`500 m` Proof -> `2.4 km × 2.4 km`)
- **Scope**:
  - Replace desert/canyon/racing layout with natural forest hills, clearings, varied trees, bushes, grass, rocks, fallen logs, and a flowing river with a bridge and shallow ford (water drag slows vehicles).
  - Remove built racing tracks; render dynamic fading tyre/track trails from player driving & digging.
  - Streamed chunked terrain + LOD + instancing + fog: prove FPS/memory/draw-call budget at `500 m × 500 m` first, then expand to `2.4 km × 2.4 km` (`~6 km²`), saving **only modified chunks** in IndexedDB (`SaveManager`).
  - Keep construction clearing (Excavator, Dump Truck, Drop-Off Zone) + replace Flag Time Trial with a **Free Forest Trail-Ride Mission**, plus **Mini-Map** and **"Return to Base"** button.
- **Acceptance Criteria**:
  - `vitest`, `tsc`, and `vite build` pass (including sparse dirty-chunk persistence tests & 2.4 km streaming bounds tests).
  - `500 m` benchmark telemetry documented before `2.4 km` expansion; total draw calls stay `< 80` including shadows.

### Part 3: Detail, Textures, GLB Models & Character Animation
- **Scope**:
  - Replace primitive blocks with detailed low-poly CC0 GLB models (recorded with source & license in `ASSETS.md`) and/or multi-part procedural geometry (cab glass, mirrors, lights, hydraulic pistons, track links, tyre treads, handlebars, exhaust), keeping Excavator arm parts separately animatable.
  - Articulated character mesh & blended state animations (`idle`, `walk`, `run`, `jump`, `climb-in`, `seated`, `driving`, `exit`).
  - Mobile-friendly compressed/procedural textures for ground (blended by slope & material), bark, rock, water, and vehicle paint.
- **Acceptance Criteria**:
  - `ASSETS.md` documents every external CC0 asset (or procedural fallback if unavailable); `vitest`, `tsc`, and `vite build` pass; draw calls remain `< 80`.

### Part 4: Look, Feel, Splash/Dust FX, Full Audio & Graphics Settings
- **Scope**:
  - Color grading preserving bright blue sky, warm orange sunlight/soil, and rich saturated forest greens (without orange wash on foliage).
  - Soft shadows, affordable AO, animated river water, swaying trees, dust, mud splashes, and river splashes.
  - Procedural/Web Audio SFX for engines, hydraulics, footsteps, water, and forest birds with Mute toggle.
  - High / Low graphics presets tuned for **60 FPS desktop / 30+ FPS Android / < 80 draw calls including shadows**.
- **Acceptance Criteria**:
  - Final `vitest`, `tsc`, `vite build`, draw-call audit (`< 80`), and PC/Android verification checklist completed.

---

## Verification & Rollback Cadence

After **each** of Parts 1–4:
1. Run `.\node_modules\.bin\vitest.cmd run`
2. Run `.\node_modules\.bin\tsc.cmd --noEmit`
3. Run `.\node_modules\.bin\vite.cmd build`
4. Commit to `git` (`Part 1: ...`, `Part 2: ...`, `Part 3: ...`, `Part 4: ...`)
5. Provide exact PC & Android phone test steps and wait for user approval before the next part.
