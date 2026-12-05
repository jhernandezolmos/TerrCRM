export type TerrErrorCode =
  | "validation_failed"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "unknown_command"
  | "rate_limited"
  | "budget_exhausted"
  | "model_unavailable";

export class TerrError extends Error {
  readonly code: TerrErrorCode;
  readonly details: unknown;
  constructor(code: TerrErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = "TerrError";
    this.code = code;
    this.details = details;
  }
}
