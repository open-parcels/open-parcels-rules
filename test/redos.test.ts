import { describe, expect, it } from "vitest";
import { parseEmail } from "../src/index.ts";
import {
  boundedPart,
  MAX_PART_CHARS,
  MAX_SUBJECT_CHARS,
  senderAddress,
} from "../src/mail/parse.ts";
import type { EmailInput } from "../src/types.ts";
import { testRules } from "./helpers/rules.ts";

/*
 * A mail is untrusted input and the patterns run on the server's event loop: long runs of
 * whitespace made some backtrack for minutes (AU-4-1, AU-4-2). Every part is bounded first.
 */
const rules = testRules();
/** Far above a bounded parse on slow hardware, far below the minutes the old patterns took. */
const BUDGET_MS = 2_000;

function timed(mail: EmailInput): number {
  const started = performance.now();
  parseEmail(rules, mail);
  return performance.now() - started;
}

describe("mail parts are bounded before any pattern runs", () => {
  it("cuts long whitespace runs and blank lines short, keeping column gaps, and cuts long parts", () => {
    expect(boundedPart("Item A   2", 100)).toBe("Item A   2");
    expect(boundedPart(`a${" ".repeat(50)}b`, 100)).toBe(`a${" ".repeat(8)}b`);
    expect(boundedPart(`a${"\n".repeat(20)}b`, 100)).toBe(`a${"\n".repeat(5)}b`);
    expect(boundedPart("x".repeat(50), 10)).toHaveLength(10);
  });

  it("reads a return subject of any sender with a huge run of spaces quickly (AU-4-1)", () => {
    const subject = `Your return request for order${" ".repeat(20_000)}x`;
    expect(
      timed({ from: "someone@unknown.example", authenticated: true, subject, text: "Hello" }),
    ).toBeLessThan(BUDGET_MS);
  });

  it("reads a forged eBay mail with a huge whitespace body quickly (AU-4-2)", () => {
    const text = `Item: ${"word ".repeat(10)}${" ".repeat(400_000)}\n${"\n \t".repeat(50_000)}Artikelnr.:`;
    const mail = {
      from: "ebay@ebay.de",
      authenticated: true,
      subject: "Your eBay order is confirmed",
      text,
    };
    expect(timed(mail)).toBeLessThan(BUDGET_MS);
    const { from, authenticated, subject } = mail;
    expect(timed({ from, authenticated, subject, html: `<p>${text}</p>` })).toBeLessThan(BUDGET_MS);
  });

  it("reads a From header that is one long token without an address quickly (AU-4-7)", () => {
    const from = `${"a".repeat(200_000)} <shop@example.com>`;
    expect(
      timed({ from: "a".repeat(200_000), authenticated: true, subject: "Hi", text: "Hello" }),
    ).toBeLessThan(BUDGET_MS);
    expect(senderAddress(from)).toBe("shop@example.com");
    expect(senderAddress('"Shop" shop@example.com')).toBe("shop@example.com");
  });

  it("keeps the limits above any real mail", () => {
    expect(MAX_SUBJECT_CHARS).toBeGreaterThanOrEqual(500);
    expect(MAX_PART_CHARS).toBeGreaterThanOrEqual(50_000);
  });
});
