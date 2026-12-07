/**
 * Records of custom objects (docs/domain-model.md §5, D19): one spec serves every custom object through `record.*`
 * commands that take the object's api_name as `object`. A record has a `name`, an owner and team, a record type and
 * custom values; permissions, sharing, field rules and record types are the object's own, as for standard objects.
 */
import { z } from "zod";
import type { RecordSpec } from "./records.js";

export const customRecordSpec: RecordSpec = {
  objectType: "record",
  dynamic: true,
  table: "records",
  fields: { name: z.string().trim().min(1).max(255) },
  required: ["name"],
  search: { A: ["name"] },
};
