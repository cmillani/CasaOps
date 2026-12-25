export { err, isErr, isOk, ok, type Result } from "./result";
export {
  createSnapshotEnvelope,
  type EntityId,
  type EntityIdValidationError,
  SCHEMA_VERSION,
  type SnapshotEnvelope,
  type SnapshotValidationError,
  validateEntityId,
  validateSnapshotEnvelope,
} from "./snapshot";
