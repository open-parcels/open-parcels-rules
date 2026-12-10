import { describe, expect, it } from "vitest";
import { detectTrackingNumbers } from "../src/index.ts";
import { isPlaceholder } from "../src/tracking/placeholder.ts";
import { testRules } from "./helpers/rules.ts";

describe("placeholder numbers", () => {
  it.each([
    "123456789",
    "1234567890",
    "RR123456785DE",
    "987654321",
    "00000000000000",
    "JJD000000000000000",
    "EXAMPLE123",
    "dummy-4711",
  ])("%s is a placeholder", (number) => {
    expect(isPlaceholder(number)).toBe(true);
  });

  it.each(["00340434493373856013", "DE6142005800", "1Z12345E0205271688", "RR473124829DE", "12345"])(
    "%s is a real-looking number",
    (number) => {
      expect(isPlaceholder(number)).toBe(false);
    },
  );

  it("detection skips them", () => {
    const found = detectTrackingNumbers(
      testRules(),
      "Sendung RR123456785DE und JJD000000000000000",
    );
    expect(found).toEqual([]);
  });
});
