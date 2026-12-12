import { trackingNumberTypeSchema, type TrackingNumberType } from "../schema/tracking.ts";
import { compileTrackingTypes, type CompiledTrackingType } from "./compile.ts";
import { isPlaceholder } from "./placeholder.ts";
import { matchType } from "./validate.ts";

/**
 * One tracking-number format as a provider's manifest declares it (`tracking.accepts`, decision
 * record 0008 of the server): the same shape as a tracking_number_data courier file's entries, so
 * formats move from the shared data into manifests unchanged and keep their check digits.
 */
export const trackingFormatSchema = trackingNumberTypeSchema;
export type TrackingFormat = TrackingNumberType;

/** A provider's formats, compiled once. */
export interface CompiledFormats {
  readonly owner: string;
  readonly types: readonly CompiledTrackingType[];
}

/** How one number fits one of the formats. */
export interface FormatMatch {
  /** The format's name, e.g. "UPS (1Z)". */
  readonly format: string;
  /** The number as the format reads it (upper case, without spaces; a prefix it adds included). */
  readonly trackingNumber: string;
  /** True, false, or null when the format has no check digit. */
  readonly checksumValid: boolean | null;
  /** The shape, the check digit and any lookups the format requires all pass. */
  readonly valid: boolean;
}

export function compileTrackingFormats(
  owner: string,
  formats: readonly TrackingFormat[],
): CompiledFormats {
  return {
    owner,
    types: compileTrackingTypes([
      {
        origin: "overlay",
        file: `${owner}/open-parcels-provider.json`,
        courier: { name: owner, courier_code: owner, tracking_numbers: [...formats] },
      },
    ]),
  };
}

/**
 * Every format the number fits, valid or not; empty when none does. Numbers nobody ships with
 * (all one digit, counting runs, …) fit no format.
 */
export function matchTrackingFormats(compiled: CompiledFormats, raw: string): FormatMatch[] {
  return compiled.types.flatMap((type) => {
    const match = matchType(type, raw);
    if (match === null || isPlaceholder(match.trackingNumber)) return [];
    return [
      {
        format: type.name,
        trackingNumber: match.trackingNumber,
        checksumValid: match.checksumValid,
        valid: match.valid,
      },
    ];
  });
}
