# Assets & Licensing Record (`ASSETS.md`)

All visual textures and sounds currently shipped in this repository are **100% procedurally generated in-browser** (MIT / repo source, zero external copyright restrictions). Optional drop-in CC0 sound slots are supported under `public/audio/`.

## 1. Procedural Textures & Material Atlases (`src/core/textureAtlas.ts`)
- **Vehicle Detail Atlas (`vehicleAtlas`, 512x512 High / 256x256 Low, mipmapped):**
  - Painted metal panel seams, hex bolts, brushed metal grain, subtle edge wear & lower mud splatter
  - Chunky rubber tyre tread lugs & dust-dusted grooves
  - Metal track link plates & hydraulic cylinder sleeve rings
  - Hazard safety chevron decals & louver grilles
- **Terrain Multi-Scale Ground Textures (`groundBaseTex`, `groundDetailTex`):**
  - Seamless wind-rippled soil + fine gravel grain layered at incommensurate tilings `(16, 16)` and `(5.7, 5.7)` over slope/dug-depth vertex colors to avoid grid tiling.
- **World Surface Textures:**
  - `rockTex`: Layered sedimentary strata & mineral cracks
  - `barkTex`: Furrowed acacia trunk bark
  - `leafTex`: Sunlit sage/forest leaf cluster pattern
  - `waterTex`: Animated turquoise caustic water ripples

## 2. Web Audio Sound System (`src/core/audio.ts`)
Currently active using synthesized seamless multi-harmonic engine buffers, crossfaded pink/brown noise loops, Web Audio BiquadFilters, and 3D `PannerNode` spatial placement.

### Optional CC0 Recording Drop-In Slots (`public/audio/`)
No external audio files were downloaded in this offline build environment. If you wish to swap any synthesized sound with real CC0 field recordings, place `.ogg` files at the exact paths below (recommended sources: search `CC0` recordings on Freesound or Kenney Audio Packs; verify `CC0 1.0 Universal` license on each file):

| Slot File Path | Usage |
|---|---|
| `public/audio/engine_excavator_idle.ogg` | Heavy excavator diesel idle/rev loop |
| `public/audio/engine_truck_idle.ogg` | Dump truck diesel idle/rev loop |
| `public/audio/engine_bike_idle.ogg` | Single-cylinder dirt bike engine loop |
| `public/audio/hydraulics_loop.ogg` | Hydraulic arm & truck bed lift pump loop |
| `public/audio/river_water_loop.ogg` | 3D spatial creek / shallow river rush loop |
| `public/audio/forest_wind_leaves_loop.ogg` | Wind & tree leaves rustling ambience |
| `public/audio/birds_ambience.ogg` | Outdoor birdsong call sample |
| `public/audio/dirt_pour.ogg` | Soil scoop scrape & dirt pour into truck bed |
| `public/audio/footstep_soil.ogg` | On-foot walking footsteps on soil/sand |
| `public/audio/impact_metal.ogg` | Vehicle/obstacle collision thud |
| `public/audio/water_splash.ogg` | Driving or stepping into shallow water |
