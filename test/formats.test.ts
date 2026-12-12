import { describe, expect, it } from "vitest";
import {
  compileTrackingFormats,
  matchTrackingFormats,
  trackingFormatSchema,
} from "../src/index.ts";

/** A made-up format with a mod 10 check digit, in the tracking_number_data shape. */
const FORMAT = trackingFormatSchema.parse({
  name: "Example Post (12)",
  regex: ["\\s*(?<SerialNumber>([0-9]\\s*){11})", "(?<CheckDigit>[0-9]\\s*)"],
  validation: { checksum: { name: "mod10", evens_multiplier: 3, odds_multiplier: 1 } },
  test_numbers: { valid: [], invalid: [] },
});

describe("formats a provider's manifest declares", () => {
  const compiled = compileTrackingFormats("example_post", [FORMAT]);

  it("match a number of their shape and check its digit", () => {
    const [ok] = matchTrackingFormats(compiled, "5291 8406 3716");
    expect(ok).toMatchObject({ format: "Example Post (12)", trackingNumber: "529184063716" });
    const [bad] = matchTrackingFormats(compiled, "529184063711");
    expect(bad?.checksumValid).toBe(false);
    expect(bad?.valid).toBe(false);
  });

  it("match nothing of another shape, nor a placeholder", () => {
    expect(matchTrackingFormats(compiled, "1Z999AA10123456784")).toEqual([]);
    expect(matchTrackingFormats(compiled, "000000000000")).toEqual([]);
  });

  it("accept any number with .*", () => {
    const any = compileTrackingFormats("lookup", [
      trackingFormatSchema.parse({
        name: "Any number",
        regex: "(?<SerialNumber>.+)",
        validation: {},
        test_numbers: { valid: ["XX928451736YY"], invalid: [] },
      }),
    ]);
    expect(matchTrackingFormats(any, "XX928451736YY")).toHaveLength(1);
  });
});
