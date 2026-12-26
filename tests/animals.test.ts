import { describe, expect, it } from 'vitest';
import { ForestTerrain } from '../src/world/forestTerrain';
import {
  ALL_ANIMAL_SPECIES,
  AnimalManager,
  SPECIES_SPECS,
} from '../src/world/animalManager';

describe('Small AnimalManager (6 species, habitat, flee, hit/fade/respawn, blood toggle)', () => {
  it('spawns capped pool of 6 distinct small species matching land vs water habitats', () => {
    const terrain = new ForestTerrain();
    const mgr = new AnimalManager(null, null, terrain);
    const list = mgr.getAnimals();

    expect(list.length).toBe(mgr.getMaxPoolSize());
    expect(list.length).toBe(24);
    for (const sp of ALL_ANIMAL_SPECIES) {
      expect(list.filter((a) => a.species === sp).length).toBe(4);
    }
    expect(SPECIES_SPECS.squirrel.fleeSpeed).toBeGreaterThan(SPECIES_SPECS.hedgehog.fleeSpeed);
    expect(SPECIES_SPECS.hedgehog.fleeSpeed).toBeGreaterThan(SPECIES_SPECS.tortoise.fleeSpeed);
    expect(SPECIES_SPECS.duck.waterHabitat).toBe(true);
    expect(SPECIES_SPECS.frog.waterHabitat).toBe(true);
    expect(SPECIES_SPECS.rabbit.waterHabitat).toBe(false);
  });

  it('flees from approaching vehicles, dies/fades on high-speed impact, and respawns far behind camera', () => {
    const terrain = new ForestTerrain();
    const mgr = new AnimalManager(null, null, terrain);

    const rabbit = mgr.getAnimals().find((a) => a.species === 'rabbit')!;
    rabbit.x = 50;
    rabbit.z = 50;
    rabbit.y = terrain.sampleHeight(50, 50);

    // Slow threat triggers flee state
    mgr.step(
      0.05,
      terrain,
      [{ x: 42, y: rabbit.y, z: 50, speedMs: 2.5, vx: 2.5, vz: 0, radius: 1.5 }],
      40,
      50,
      1,
      0,
    );
    expect(rabbit.state).toBe('flee');

    // High-speed direct collision triggers dying animation -> fadeout -> respawnWait -> far out-of-view respawn
    mgr.triggerVehicleHit(rabbit, 12, 0);
    expect(rabbit.state).toBe('dying');

    for (let i = 0; i < 48; i++) {
      mgr.step(0.05, terrain, [{ x: 42, y: 0, z: 50, speedMs: 0, vx: 0, vz: 0, radius: 1 }], 42, 50, 1, 0);
    }
    expect(rabbit.state).toBe('respawnWait');

    // Advance past respawn cooldown -> respawns far from player (42, 50) & behind forward (+X)
    for (let i = 0; i < 360; i++) {
      mgr.step(0.05, terrain, [{ x: 42, y: 0, z: 50, speedMs: 0, vx: 0, vz: 0, radius: 1 }], 42, 50, 1, 0);
      if (rabbit.state === 'wander') break;
    }
    expect(rabbit.state).toBe('wander');
    expect(Math.hypot(rabbit.x - 42, rabbit.z - 50)).toBeGreaterThan(50);

    mgr.setBloodEffects(false);
    expect(mgr.isBloodEffectsEnabled()).toBe(false);
  });
});
