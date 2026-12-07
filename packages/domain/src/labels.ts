import { z } from "zod";

/** Translatable label (D17, domain-model §7): {"en": ..., "es": ..., "de": ...}; at least one language. */
export const label = z
  .record(z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/), z.string().trim().min(1).max(200))
  .refine((l) => Object.keys(l).length > 0, "at least one language");
