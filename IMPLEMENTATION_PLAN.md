# Implementation Plan — Low-Poly Desert Excavation Sandbox (PlayCanvas v2)

## Goal Description

Build a complete, playable 3D open-world desert construction and excavation sandbox in **PlayCanvas Engine v2** (`playcanvas`) and **TypeScript** bundled with **Vite**, deployed early and continuously to **Vercel** as an offline-capable PWA. Players switch seamlessly between an articulated **Excavator**, **Dump Truck**, three **Dirt Bikes** (Scrambler, Trail, Motocross), and an **On-Foot Worker** across a deformable 120 m × 120 m desert canyon basin, completing 3 sandbox missions and free-play construction with PC keyboard/mouse controls, multi-touch mobile controls, and IndexedDB persistence.

---

## Architecture

### Approved Architectural Decisions
1. **Zero-WASM Custom Physics & Collisions:** Ammo.js, its `.wasm` files, `sync-ammo`, and the `btHeightfieldTerrainShape` terrain proxy are **removed**. All terrain/vehicle grounding uses custom bilinear heightfield sampling (`TerrainField`), vehicle-to-wall / vehicle-to-obstacle / vehicle-to-vehicle collisions use analytical **circles and oriented bounding boxes (OBBs)** (`CollisionWorld`), and cones/barrels use lightweight **knock-over physics** (tipping impulse, damped slide/tumble, and terrain height settling).
2. **Two-Layer Terrain (`baseHeight` + `looseDepth`), Volume Conservation & Caps:**
   - Each cell stores a **solid base-height layer** (`baseHeight`: rock outcrops, stepped terraces, jump ramps, climbing slope, packed ground) underneath a **loose-dirt layer** (`looseDepth >= 0`), with surface height `h = baseHeight + looseDepth`.
   - **Slope relaxation moves only `looseDepth`** above `baseHeight`, allowing steep piles and pit rims to slump naturally without melting solid rock, terraces, or ramps.
   - **Digging into packed ground** (when `looseDepth` is depleted) excavates `baseHeight` (for diggable terrain cells, down to `maxDigDepth` below initial ground) and converts that extracted material into **loose dirt in the bucket** (`bucketM3`). Dumping onto terrain adds to `looseDepth` up to `maxPileHeight`.
   - **Total volume conservation**: Dirt volume ($\Delta V = \sum (\Delta \text{base} + \Delta \text{loose}) \cdot \Delta x^2$ in $\text{m}^3$) is strictly conserved across `ground -> bucket -> truck -> ground`. Cells beneath any vehicle/player footprint are **protected from digging and dumping**.
3. **Terrain Resolution Evaluation & Vitest Suite in Phase 2:** Phase 2 benchmarks **`1.5 m` cells (`80 × 80`) vs. `1.0 m` cells (`120 × 120`)** across `120 m × 120 m` (both in `4 × 4 = 16` chunks) on desktop and a real Android phone before locking the default. Phase 2 also adds **Vitest** unit tests proving exact volume conservation through dig, relax, and dump—including near protected vehicle cells and map edges.
4. **Early Vercel & Android Verification Cadence:** `vercel.json` and initial Vercel deployment happen in **Phase 1**, and **real Android phone testing** is required at the end of **every phase**. Basic touch controls arrive in **Phase 3** so mobile testing covers driving, tapping, and orbiting from Phase 3 onward.
5. **Live `< 80` Draw-Call Budget Including Shadows:** Both main-pass and shadow-pass draw calls count toward the `< 80` limit. A **live draw-call counter (including shadow pass)** is displayed on screen from Phase 1 onward. Vehicle draw calls are treated as an estimate, wheels are **instanced where possible**, dust/dirt particles use **hardware instancing**, and draw calls are explicitly re-audited after Phases 4, 5, and 5b.
6. **Optional Audio in Phase 8:** Procedural Web Audio SFX (`src/core/audio.ts`) and Mute toggle are deferred to Phase 8 as optional polish.

### Entity Hierarchy

```text
AppRoot (PlayCanvas AppBase)
├── CameraRig (Chase / Orbit / Speed FOV / Terrain clamp)
├── DirectionalSun (1x shadow-casting directional light)
├── SkyDome (Procedural gradient #9ED6F7 -> pale horizon, 0 shadow)
├── EnvironmentRoot
│   ├── CanyonWalls (merged static mesa ring + wall OBB colliders)
│   ├── Zones & Landmarks (Staging yard, Dig pit, Drop-off pad, Bike stand, Jump ramps)
│   ├── AnimatedFlags (vertex-waved red landmark & time-trial checkpoint flags)
│   ├── StaticProps (instanced dry shrubs, rocks, signposts, barriers + circle/OBB colliders)
│   └── KnockOverProps (instanced cones & barrels with custom knock-over physics)
├── TerrainRoot
│   ├── TerrainChunk_0_0 .. TerrainChunk_3_3 (16 dynamic chunks; castShadows: false)
│   └── CursorIndicator (3D center dot + brush radius ring: green in-range / yellow)
├── ParticlePoolRoot
│   ├── DustInstancePool (1x hardware-instanced MeshInstance, #FFC078 spheres)
│   └── DirtInstancePool (1x hardware-instanced MeshInstance, #9E3F18 clumps)
└── VehiclesRoot (managed by VehicleManager via IVehicle)
    ├── WheelInstanceBatch (hardware-instanced shared/per-type vehicle wheels where possible)
    ├── Excavator (tracks, rotating cab, 2-bone IK boom/stick/bucket)
    ├── DumpTruck (4-corner spring-damper suspension, tilting bed, growing dirt mound)
    ├── DirtBike (shared class + BikeConfig: Scrambler | Trail | Motocross)
    └── WorkerPlayer (capsule controller, on-foot run/jump/enter vehicle)
```

### Data Flow

```mermaid
flowchart LR
    Input["InputManager (WASD/Mouse + Multi-Touch Tap vs Drag)"] --> Loop["Fixed Timestep Loop (60 Hz sim)"]
    Loop --> VM["VehicleManager (Active IVehicle + Missions)"]
    VM -->|"1. Sample baseHeight + looseDepth"| Terrain["TerrainField (Two-Layer + Loose-Only Relax + Footprint Guard)"]
    VM -->|"2. Resolve circle/OBB + knock-over props"| Coll["CollisionWorld (Walls, Obstacles, Vehicles, Cones/Barrels)"]
    Input -->|"3. Raymarch cursor / tap onto terrain"| Terrain
    VM -->|"4. Volume-conserved Dig / Dump"| Terrain
    Terrain -->|"5. Rebuild dirty chunks only"| GPU["PlayCanvas Renderer (Live Draw Call Counter w/ Shadows <80)"]
    VM -->|"6. Emit instanced dust & dirt"| Particles["Hardware-Instanced Particle Pools"]
    VM -->|"7. Pose & speed"| Cam["Chase / Orbit Camera Rig"]
    VM -->|"8. Speed, load %, m3, 3 missions, touch"| HUD["DOM HUD + Touch Controls + Native Dialogs"]
    Terrain -->|"Dirty chunks (5s + visibilitychange)"| Save["SaveManager (IndexedDB via idb)"]
    VM -->|"Vehicles, loads, missions, settings"| Save
```

### Core `IVehicle` Contract & Gameplay Systems
- **`IVehicle` (`src/vehicles/types.ts`)**: `id`, `label`, `getCollider()` (circle or OBB for collisions & terrain protection), `enter()`, `exit()`, `resetUpright(terrain)` (`R` unstuck), `fixedUpdate(dt, input, terrain, collision)`, `updateVisuals(dt, alpha)`, `getTransform()`, `getCameraConfig()`, `getHudState()`, `serialize()`, `restore(data)`.
- **Controls Mapping**:
  - **PC**: `WASD`/Arrows move/drive, `E` dig/dump action (plus left-click/hold to dig/target), `F` enter/exit vehicle, `R` reset stuck vehicle, `Space` jump/hop, `Q` pick bike type at bike stand, `1–4`/`Tab` switch vehicle, right-drag orbit, scroll zoom.
  - **Mobile**: Left virtual joystick + contextual action buttons (`Dig/Dump [E]`, `Enter/Exit [F]`, `Jump`, `Reset [R]`, `Switch`, `Bike Type [Q]`). Touch input distinguishes a **tap** (`< 10 px` travel, `< 250 ms` -> set dig/target point) from a **drag** (`>= 10 px` -> orbit camera), isolated by `pointerId`.
- **3 Short Missions (`src/world/missions.ts`)**:
  1. **Dig & Load**: Excavate dirt from the Dig Pit and load `5.0 m³` into the Dump Truck.
  2. **Haul & Deliver**: Drive the loaded Dump Truck to the marked Drop-Off Zone and dump `5.0 m³`.
  3. **Canyon Flag Time Trial**: Ride any Dirt Bike through the red flag checkpoints along the terraces & ramps within `45 s`.

---

## Folder Structure

```text
web_game/
├── index.html                   # Viewport-fit=cover, canvas mount, HUD root, PWA meta
├── package.json                 # playcanvas, idb, vite, typescript, vitest, vite-plugin-pwa
├── tsconfig.json                # Strict ES2022 + DOM types
├── vite.config.ts               # Vite + VitePWA offline precache
├── vercel.json                  # dist/ SPA routing, .glb MIME type, immutable cache headers
├── IMPLEMENTATION_PLAN.md       # Approved build plan
├── public/
│   └── icons/                   # PWA manifest icons (192x192, 512x512)
├── tests/
│   └── terrain.test.ts          # Vitest volume-conservation tests (dig, relax, dump, footprints, edges)
└── src/
    ├── main.ts                  # Bootstrap, fixed-timestep loop, resize, DPR cap, live draw-call counter
    ├── core/
    │   ├── palette.ts           # Authoritative hex colors + linear/sRGB helpers
    │   ├── toonMaterial.ts      # Shared 3-step toon StandardMaterial factory & shader chunks
    │   ├── geometryBuilder.ts   # Merged low-poly procedural mesh & rounded-primitive helpers
    │   ├── particlePool.ts      # Hardware-instanced dust (#FFC078) & dirt clump (#9E3F18) pools
    │   ├── cameraController.ts  # Chase camera, right-drag/touch-drag orbit, scroll zoom, speed FOV
    │   └── audio.ts             # (Phase 8 optional) Procedural Web Audio SFX + mute state
    ├── world/
    │   ├── terrain.ts           # Two-layer heightfield, raymarch pick, volume-conserved dig/dump, loose-only relax
    │   ├── cursorRing.ts        # 3D cursor dot & brush radius ring (green in-range / yellow)
    │   ├── environment.ts       # Sky dome, 1 sun light, fog, canyon walls, zones, flags, props
    │   ├── collisionWorld.ts    # Custom circle & OBB collisions (walls, obstacles, vehicles, knock-over props)
    │   └── missions.ts          # 3 missions (Dig & Load, Deliver, Dirt Bike Flag Time Trial) + goal state
    ├── vehicles/
    │   ├── types.ts             # IVehicle, VehicleId, ControlInput, VehicleHudState
    │   ├── vehicleManager.ts    # Registry, 1-4/Tab switching, F enter/exit, R unstuck reset, truck load
    │   ├── wheelBatcher.ts      # Hardware-instanced shared wheel rendering where possible
    │   ├── excavator.ts         # 4-point track grounding, cab yaw, 2-bone IK, E/click dig & dump
    │   ├── dumpTruck.ts         # 4-corner spring-damper suspension, bed dirt mound, E tilt dump
    │   ├── bikeConfigs.ts       # Scrambler (#E8323C), Trail (#19C8C8), Motocross (#7B4DFF)
    │   ├── dirtBike.ts          # Shared 2-wheel sampling, lean, wheelie, air pitch, crash respawn
    │   └── player.ts            # On-foot capsule worker, run, jump, F enter vehicle
    ├── input/
    │   └── inputManager.ts      # PC (WASD/Mouse/E/F/R/Q/Tab/1-4) + Multi-touch (joystick + tap vs drag)
    ├── storage/
    │   └── saveManager.ts       # idb schema v1, migration, 5s dirty auto-save, visibilitychange flush
    └── ui/
        ├── hud.ts               # DOM HUD, live draw-call counter, speedo, mission card, touch & <dialog>
        └── styles.css           # Bold white rounded HUD typography, safe-area insets, touch controls
```

---

## Phased Implementation & Acceptance Criteria

### Phase 1: Setup, Scene, Lighting, Theme & Vercel Deploy
- **Deliverables**: `package.json`, `tsconfig.json`, `vite.config.ts`, `vercel.json`, `index.html`, `src/main.ts`, `src/core/palette.ts`, `src/core/toonMaterial.ts`, `src/core/geometryBuilder.ts`.
- **Details**: `AppBase` + `createGraphicsDevice`, capped DPR (`<= 2`), fixed-timestep `60 Hz` loop, sky dome (`#9ED6F7` to pale horizon), 1 directional shadow sun, warm distance haze, 2–3 step toon materials verified against installed `playcanvas` shader chunks, live **draw-call counter (main + shadow pass)** + FPS telemetry overlay, and initial Vercel production deploy.
- **Acceptance Criteria**:
  - `npx.cmd tsc --noEmit` and `npm.cmd run build` pass with zero errors or shader warnings.
  - Test primitives display crisp 2–3 step toon shading, soft shadows, exact palette hex colors, and a live draw-call counter including shadows.
  - Live Vercel URL deploys cleanly and passes real Android phone smoke check.

### Phase 2: Two-Layer Deformable Terrain (1.5 m vs 1.0 m Benchmark), Vitest Conservation Suite, Environment & Cursor Dot
- **Deliverables**: `src/world/terrain.ts`, `src/world/cursorRing.ts`, `src/world/environment.ts`, `src/world/collisionWorld.ts`, `tests/terrain.test.ts`.
- **Details**: `120 m × 120 m` chunked heightfield (`4 × 4 = 16` chunks) with separate `baseHeight` (rock, terraces, ramps, climbing slope, diggable packed ground down to `maxDigDepth`) and `looseDepth` (loose dirt up to `maxPileHeight`). **Slope relaxation moves only `looseDepth`**; digging packed ground turns it into loose dirt in the bucket; vehicle footprint cells stay protected. Add merged canyon walls, waving red flags, instanced props, knock-over cones/barrels, circle/OBB bounds, and heightfield raymarch cursor dot + brush ring. **Benchmark `1.5 m` vs `1.0 m` cells** on desktop and real Android phone before locking default. Write **Vitest** tests proving total volume conservation across dig, relax, and dump—including near protected cells and map edges.
- **Acceptance Criteria**:
  - `npx.cmd vitest run` passes all terrain volume-conservation tests (dig, relax, dump, footprint guards, map edges, depth/pile limits).
  - Documented comparison of `1.5 m` vs `1.0 m` cells (rebuild ms, tris, visual crispness, real Android FPS) confirms default choice.
  - Solid terraces/ramps/rock slopes stay sharp during loose-dirt relaxation; zero chunk seam cracks; verified on Vercel + real Android phone.

### Phase 3: Input, Basic Touch Controls, Camera, Collisions & On-Foot Worker
- **Deliverables**: `src/input/inputManager.ts`, `src/core/cameraController.ts`, `src/vehicles/types.ts`, `src/vehicles/vehicleManager.ts`, `src/vehicles/player.ts`, basic touch overlay in `src/ui/hud.ts`.
- **Details**: PC controls (`WASD`/Arrows, `Space` jump, `E` action, `F` enter/exit, `R` reset stuck, `1–4`/`Tab` switch, right-drag orbit, scroll zoom) + **basic mobile multi-touch controls** (virtual joystick, `E`, `F`, `Jump`, `Reset`, `Switch` buttons, tap-vs-drag disambiguation). Circle/OBB collisions (walls, obstacles, vehicles) + cone/barrel knock-over physics. Low chase camera with terrain clamp and speed FOV.
- **Acceptance Criteria**:
  - Worker moves, jumps, knocks over cones/barrels, collides cleanly with walls/obstacles, boards/exits via `F`, and resets via `R`.
  - Real Android phone test confirms simultaneous joystick + touch-drag orbit + tap targeting + touch buttons with zero page scroll.

### Phase 4: Excavator, Wheel/Particle Instancing & Draw-Call Check
- **Deliverables**: `src/core/particlePool.ts` (hardware instanced), `src/vehicles/excavator.ts`, `src/vehicles/wheelBatcher.ts` (as applicable).
- **Details**: Instanced dust (`#FFC078`) and dirt chunks (`#9E3F18`) at 1 draw call each. Turquoise (`#19C8C8`) excavator with white trim, `#222222` tracks, rotating cab, 2-bone IK toward cursor/tap dot, 4-point track grounding, grippy slow steep climbing, `0–100%` (`2.5 m³`) bucket meter, **`E`/left-click** dig/dump conserving ground (`baseHeight`/`looseDepth`) <-> bucket <-> truck volume, footprint protection, and **`R`** unstuck recovery. **Re-check live draw-call counter (including shadows) after Phase 4.**
- **Acceptance Criteria**:
  - Cursor turns green in reach, yellow outside; IK aims cleanly; extracted packed+loose `m³` equals bucket `m³`; vehicle footprints stay protected.
  - Excavator climbs stepped terraces without sliding/flipping and collides cleanly with obstacles & vehicles.
  - Live draw calls (including shadows) remain `< 80`; verified on Vercel + real Android phone.

### Phase 5: Dump Truck, Hauling, Missions 1–2 & Draw-Call Check
- **Deliverables**: `src/vehicles/dumpTruck.ts`, `src/world/missions.ts` (basic on-screen goal tracker).
- **Details**: White (`#F4F1EA`) & red (`#E8323C`) dump truck with oversized `#222222` instanced wheels, roll bar, exhaust, roof details, 4-corner spring-damper suspension, growing bed dirt mound (`10 m³`), mass-scaled handling, vehicle-to-vehicle collisions, **`E`** tilt dump conserving truck->ground (`looseDepth` up to `maxPileHeight`) with loose-only slope relaxation and footprint protection, and **`R`** unstuck reset. Wire **Mission 1 (Dig & Load 5 m³)** and **Mission 2 (Deliver & Dump at Drop-Off Zone)**. **Re-check live draw-call counter (including shadows) after Phase 5.**
- **Acceptance Criteria**:
  - Loaded truck sags suspension & steers heavier; dumping deposits exact stored `m³` behind tailgate as loose dirt and awards score at drop-off zone.
  - Missions 1 and 2 track and complete accurately; live draw calls (`main + shadow`) stay `< 80`; verified on Vercel + real Android phone.

### Phase 5b: Dirt Bikes (3 Config-Driven Varieties), Mission 3 & Draw-Call Check
- **Deliverables**: `src/vehicles/bikeConfigs.ts`, `src/vehicles/dirtBike.ts`, Bike Stand & Flag Time Trial course in `environment.ts` / `missions.ts`.
- **Details**: Shared `DirtBike` class + `BikeConfig` for Scrambler (`#E8323C`), Trail (`#19C8C8`), and Motocross (`#7B4DFF`), using instanced wheels where possible. `Q` (or mobile button) picks variant at bike stand. 2-wheel height sampling, turn lean, wheelie, `Space` hop, air pitch control, ramps, instanced dust trail, crash upright recovery, `R` reset, and **Mission 3 (Dirt Bike Canyon Flag Time Trial)**. **Re-check live draw-call counter (including shadows) after Phase 5b.**
- **Acceptance Criteria**:
  - All 3 bikes show distinct speed, steep-slope grip, stability, and jump feel; adding a bike needs only 1 config object.
  - Mission 3 gate & flag checkpoints track timer and completion cleanly; live draw calls (`main + shadow`) stay `< 80`; verified on Vercel + real Android phone.

### Phase 6: Full HUD, Mission Tracker & Polished Mobile Controls
- **Deliverables**: Polished `src/ui/hud.ts` and `src/ui/styles.css`.
- **Details**: Bold white rounded speed readout (bottom-right), live draw-call counter toggle/pill, vehicle switcher pills, load % bar, `m³` moved counter, score, clear 3-mission tracker card, contextual hints (`E`/`F`/`R`/`Q`), quality toggle (`High` / `Eco`), and native `<dialog>` confirmation modals for `Reset terrain` and `New game`. Refined mobile touch layout (`>= 44×44 px` coarse targets, `safe-area-inset-*`, responsive down to `320 px`).
- **Acceptance Criteria**:
  - HUD and 3 mission goals stay legible and unobstructed across desktop, portrait, and landscape mobile screens; `<dialog>` modals trap focus and default to Cancel.
  - Verified on Vercel + real Android phone.

### Phase 7: IndexedDB Saving & Offline PWA
- **Deliverables**: `src/storage/saveManager.ts`, `vite.config.ts` (`VitePWA`), `public/icons/*`.
- **Details**: `idb` schema v1 + migration storing terrain `baseHeight` and `looseDepth` (`Float32Array` per chunk), vehicle transforms, active vehicle, bike type, loads, 3 mission states + best time, `dirtMovedM3`, score, `inventory`, and settings. Auto-save every `5s` when dirty + flush on `visibilitychange`/`pagehide`. Safe fresh fallback on corrupt/missing DB.
- **Acceptance Criteria**:
  - Reloading restores both terrain layers, loads, vehicles, and mission progress; corrupt DB never crashes startup; zero per-frame IDB writes.
  - PWA installs/loads offline on Vercel & real Android phone.

### Phase 8: Optimization, Tuning Notes & Optional Audio
- **Deliverables**: `src/core/audio.ts` (optional procedural Web Audio SFX + Mute toggle), Eco mode verification, tuning notes.
- **Details**: Final audit of live draw calls (**main pass + shadow pass strictly `< 80`**), memory/GC churn, and Eco mode (`DPR <= 1`, `1024px`/`512px` shadow map, reduced particle instances). Add optional zero-asset synthesized audio wired to HUD Mute button. Document tuning notes (terrain cell resolution choice, loose vs packed physics, climbing grip, toon lighting).
- **Acceptance Criteria**:
  - Live draw-call counter stays **< 80 including shadow pass**; **60 FPS** desktop and **30+ FPS** real Android phone verified on final Vercel deploy.
  - Optional audio toggles smoothly without external files.

---

## Performance Budget (Main Pass + Shadow Pass Included)

Every draw call submitted per frame—**including the directional light's shadow pass**—is counted inside the `< 80` limit and displayed via the live on-screen counter. Vehicle numbers below are **estimates** to be measured and re-checked after Phases 4, 5, and 5b:

| Category | Main Pass (Est.) | Shadow Pass (Est.) | Total Calls (Est.) | Strategy |
|---|---|---|---|---|
| **SkyDome** | `1` | `0` | **1** | Unlit procedural dome (`castShadows: false`) |
| **Terrain (`4 × 4` chunks)** | `16` | `0` | **16** | `receiveShadows: true`, `castShadows: false` |
| **Canyon Walls (merged)** | `1` | `1` | **2** | Static merged mesa ring |
| **Zones, Ramps & Pads** | `2` | `1` | **3** | Merged static landmark pads & ramps |
| **Instanced Static Props & Flags** | `4` | `3` | **7** | Instanced shrubs, rocks, signposts, waving flags |
| **Knock-Over Cones & Barrels** | `2` | `2` | **4** | Instanced cones + instanced barrels (`VertexBuffer` DYNAMIC) |
| **Instanced Wheels & Vehicles (Est.)** | `14` | `10` | **24** | Merged chassis + articulated limbs; wheels instanced where possible; tiny trim `castShadows: false` |
| **Instanced Dust & Dirt Pools** | `2` | `0` | **2** | Hardware-instanced (`1` dust call + `1` dirt call, `castShadows: false`) |
| **3D Cursor Dot & Ring** | `2` | `0` | **2** | Unlit overlay (`castShadows: false`) |
| **TOTAL (Estimate)** | **`44`** | **`17`** | **`61` (< 80)** | **Re-checked live after Phases 4, 5, and 5b** |

- **Frame Time**: `<= 16.6 ms` (60 FPS desktop), `<= 33.3 ms` (30+ FPS mid-range Android).
- **Shadow Light**: **1** directional sun (`2048 px` High / `1024 px` Eco, `65 m` shadow distance).
- **Resolution**: `min(devicePixelRatio, 2)` High / `1.0` Eco.
- **Allocations**: `0` per-frame `Vec3`/`Mat4` allocations in hot simulation loops.

---

## Risks & Mitigations

1. **Shadow-Pass Draw Calls Exceeding Budget**: Keep terrain, sky, instanced particles, cursor, and small vehicle trim at `castShadows: false`; instance wheels where possible; merge static geometry; monitor via the live draw-call counter and re-audit after Phases 4, 5, and 5b.
2. **Two-Layer Volume Drift Under Relaxation, Footprint Guards & Caps**: Track exact `baseHeight` + `looseDepth` delta sums, relax only `looseDepth` via pairwise height transfers between unprotected cells, clamp `maxDigDepth` / `maxPileHeight`, and validate every edge case with Vitest in Phase 2.
3. **`1.0 m` vs `1.5 m` Cell Performance on Android**: Benchmark both resolutions on a real Android phone in Phase 2 before locking default.
4. **Custom Circle/OBB & Knock-Over Tunneling**: Fixed `60 Hz` step, continuous canyon perimeter clamping, minimum penetration push-out, and damped knock-over physics.
5. **Touch Tap-vs-Drag Misfires**: Classify canvas single-touch by `< 10 px` travel & `< 250 ms` duration on `pointerup`, isolated per `pointerId` from joystick/buttons.
6. **PlayCanvas v2 Shader Chunk Differences**: Inspect installed `node_modules/playcanvas/src/scene/shader-lib/` in Phase 1 and pin `shaderChunksVersion` (or fall back to `ShaderMaterial`).

---

## Exact Commands (Local Run & Vercel Deploy)

```powershell
# Install dependencies (Windows PowerShell uses npm.cmd)
npm.cmd install

# Run dev server
npm.cmd run dev

# Unit tests (added in Phase 2)
npx.cmd vitest run

# Type-check & production build
npx.cmd tsc --noEmit
npm.cmd run build

# Preview production PWA bundle
npm.cmd run preview

# Deploy to Vercel (outputs dist/ — run from Phase 1 onward)
npx.cmd vercel --prod
```
