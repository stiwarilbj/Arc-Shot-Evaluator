/** Court network trained for this app · See scripts/freeze-floor-court-model */
export const COURT_MODEL = {
  file: "freeze-floor/models/court-view.onnx",
  sha256: "0771712e33bb4b9afeba258cfedcf28521c0fc12db16632d4f5b3a5b3d08126f",
  bytes: 16 * 1024 * 1024,
} as const;
export const PERSON_MODEL = {
  file: "jumper/models/person-detector.onnx",
  sha256: "ae0eb4ed805163adc419b3db5454b3dfcf8b3620148fc4e294b0a1e5cccc26d5",
  bytes: 16 * 1024 * 1024,
} as const;
/** Tells players and uniforms apart · See scripts/freeze-floor-player-model */
export const PLAYER_MODEL = {
  file: "freeze-floor/models/player-look.onnx",
  sha256: "f484a3fe816032ec557cb2e0925db2ce8e15773a799ed07765afa940b715738e",
  bytes: 12 * 1024 * 1024,
} as const;
// Automatic acceptance stays disabled until an independent real-photo benchmark passes.
export const AUTOMATIC_BENCHMARK = {
  status: "not-validated",
  supportedPhotos: 0,
  unsuitablePhotos: 0,
  automaticAcceptance: false,
} as const;
