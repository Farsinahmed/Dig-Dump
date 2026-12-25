# Desert Excavation Sandbox (PlayCanvas v2)

Low-poly cartoon desert excavation and off-road sandbox built with **PlayCanvas Engine v2**, **TypeScript**, **Vite**, **IndexedDB (`idb`)**, and **PWA (`vite-plugin-pwa`)**.

## Commands (Windows PowerShell)

```powershell
# Install dependencies
npm.cmd install

# Run development server
npm.cmd run dev

# Run unit tests (Vitest)
npx.cmd vitest run

# Type-check and build production dist/
npx.cmd tsc --noEmit
npm.cmd run build

# Preview production PWA build locally
npm.cmd run preview

# Deploy to Vercel (outputs dist/)
npx.cmd vercel login
npx.cmd vercel --prod
```

## Controls

- **Desktop**: `WASD` / Arrow keys to move/drive/air-pitch, `Space` jump/hop/brake, `E` dig/dump (or left-click/hold), `F` board/exit vehicle, `R` reset stuck vehicle upright, `Q` swap dirt bike variant at Bike Stand, `1–4` / `Tab` switch vehicles, right-drag orbit, scroll zoom.
- **Mobile**: Left virtual joystick, contextual `Dig/Dump`, `Jump`, `Board (F)`, `Reset (R)`, `Switch`, and `Bike (Q)` buttons, single-finger tap (`< 10 px`) to target vs drag (`>= 10 px`) to orbit, and 2-finger pinch to zoom.

## Tuning Notes

- **Terrain Resolution (`1.5 m` cells, `80 × 80`, `4 × 4` chunks)**: Chosen over `1.0 m` (`120 × 120`) to keep terrain geometry at `12,800` triangles (`16` chunks, `0` shadow-pass calls) with `~0.07 ms` CPU stroke deformation while maintaining sharp dig pits and stepped terraces. A two-layer heightfield (`baseHeight + looseDepth`) lets angle-of-repose slope relaxation (`0.72` max slope) slump only loose dirt without melting solid terraces, ramps, or rocky slopes.
- **Climbing Grip**: Excavator uses 4-point track sampling with zero downhill back-slip, pitch/roll clamping (`±32°` / `±28°`), and `0.55–1.0` slope speed retention. Dirt bikes vary `minClimbNormalY` and `slopeSpeedRetention` per config (`Trail Bike` `0.34 / 0.96` vs `Scrambler` `0.50 / 0.84` vs `Motocross` `0.56 / 0.78`).
- **Toon Lighting**: `StandardMaterial` overrides `lightDiffuseLambertPS` (`shaderChunksVersion = '2.25'`) with a 3-band `smoothstep` cel curve (`0.06`, `0.58`, `1.0`), paired with `TONEMAP_NEUTRAL`, `GAMMA_SRGB`, warm `ambientLight` `(0.56, 0.39, 0.28)`, `FOG_LINEAR` horizon haze, and 1 directional shadow sun (`2048 px` High / `1024 px` Eco).
