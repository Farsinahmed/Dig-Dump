/**
 * Shared tuning parameters for faster, higher-volume digging, shorter excavator cycles,
 * scaled bucket capacities, and conical soil heap dumping.
 */
export const EXCAVATION_CONFIG = {
  excavator: {
    bucketCapacityM3: 7.5, // 3x previous 2.5 m3 capacity (fills 40 m3 truck in ~6 scoops)
    digRadiusM: 3.1,
    dumpRadiusM: 2.65,
    digRateM3PerSec: 24.5, // 1 full scoop (~0.32s) removes ~7.5 m3 (~1 m deep hole in loose soil)
    dumpRateM3PerSec: 18.0,
    cabSlewDegPerSec: 138,
    boomRateDegPerSec: 102,
    stickRateDegPerSec: 126,
    bucketRateDegPerSec: 210,
    reachDurSec: 0.17,
    digDurSec: 0.32,
    curlDurSec: 0.17,
    liftMinDurSec: 0.18,
    liftMaxDurSec: 0.72,
    returnDurSec: 0.2,
    dumpTimeoutSec: 0.78,
    dumpHoldTimeoutSec: 1.45,
  },
  loader: {
    bucketCapacityM3: 7.5,
    scoopRadiusM: 3.0,
    pushScrapeRadiusM: 2.8,
    dumpRadiusM: 2.65,
    scoopRateM3PerSec: 14.5,
    dumpRateM3PerSec: 14.0,
  },
  haulTruck: {
    capacityM3: 40,
    dumpRadiusM: 2.85,
    dumpRateM3PerSec: 11.5,
  },
  terrain: {
    coneWeightExponent: 1.75,
    angleOfReposeSlope: 0.86, // Natural ~40 deg sloped heap sides without flattening wide
    maxDigDepthM: 5.5,
    maxPileHeightM: 10.5,
    relaxPassesDig: 2,
    relaxPassesDump: 2,
  },
} as const;
