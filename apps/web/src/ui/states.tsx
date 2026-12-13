import type { ReactNode } from "react";
import { describeError } from "../api.js";

/** Busy region with a text label (no fake records, no spinner-only state). */
export function Loading({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="state" role="status" aria-live="polite">
      <span className="state-busy" aria-hidden="true" />
      <p>{label}</p>
    </div>
  );
}

/** A failure explained in words, with the next step. */
export function ErrorState({ error, title = "This didn't load", action }: { error: unknown; title?: string; action?: ReactNode }) {
  return (
    <div className="state state-error" role="alert">
      <h2>{title}</h2>
      <p>{describeError(error)}</p>
      {action}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="state">
      <h2>{title}</h2>
      {children}
    </div>
  );
}
