import { describe, expect, it } from "vitest";
import { mapStatus } from "../src/index.ts";
import type { StatusFile } from "../src/schema/status.ts";
import { compileStatusTable, mapWithTable } from "../src/status.ts";
import type { ParcelStatus } from "../src/types.ts";
import { testData, testRules } from "./helpers/rules.ts";

/**
 * The codes some open-parcels providers react to. La Poste, DHL Iberia, GLS (group tracking) and
 * Purolator call a parcel delivered or returning when its code maps so here, not on one fixed
 * code. A code added to or removed from these sets changes what they do, so this test fails
 * until the list is updated on purpose (and the provider checked).
 *
 * These providers look up codes only (no text or fields), within `scope`: keys starting with it.
 * DHL Iberia shares the DHL table and reaches only its "iberia:" keys, plus any code prefix that
 * can match one, which is why prefixes are listed too (as "<prefix>*").
 */
const PINS = [
  {
    provider: "La Poste",
    carrier: "la_poste",
    scope: "",
    delivered: [
      "chronopost:DI1",
      "colissimo:DESBAL",
      "colissimo:DESLIVD",
      "colissimo:DESLIVHD",
      "colissimo:DESOBS",
    ],
    returning: ["chronopost:RE1", "colissimo:DESMDREXP"],
  },
  {
    provider: "DHL Iberia",
    carrier: "dhl_deutsche_post",
    scope: "iberia:",
    delivered: ["iberia:PC", "iberia:R", "iberia:RS"],
    returning: ["iberia:RT"],
  },
  {
    provider: "GLS",
    carrier: "gls",
    scope: "",
    delivered: ["3.0", "DELIVERED", "state:4"],
    returning: ["NOTPICKEDUP", "RETURNED", "onReturn", "returned"],
  },
  {
    provider: "Purolator",
    carrier: "purolator",
    scope: "",
    delivered: ["9000", "9500", "DEL"],
    returning: [],
  },
] as const;

const rules = testRules();

function tableOf(carrier: string): StatusFile {
  const file = testData().status.find((status) => status.carrier === carrier);
  if (file === undefined) throw new Error(`No status table for ${carrier}.`);
  return file;
}

/** The codes and code prefixes a lookup of a key in `scope` maps to `status`, sorted. */
function reachable(carrier: string, scope: string, status: ParcelStatus): string[] {
  const folded = scope.toUpperCase();
  const found = tableOf(carrier).entries.flatMap(({ match, status: entryStatus }) => {
    if ("code" in match) {
      const code = match.code.trim();
      // The engine decides which entry wins a code written twice or in another case.
      const mapped = mapStatus(rules, carrier, { code })?.status;
      return code.toUpperCase().startsWith(folded) && mapped === status ? [code] : [];
    }
    if ("code_prefix" in match) {
      const prefix = match.code_prefix.trim().toUpperCase();
      const inScope = prefix.startsWith(folded) || folded.startsWith(prefix);
      return inScope && entryStatus === status ? [`${match.code_prefix.trim()}*`] : [];
    }
    return [];
  });
  return found.sort();
}

describe("codes the providers react to", () => {
  for (const pin of PINS) {
    describe(pin.provider, () => {
      it("maps exactly the pinned codes to delivered", () => {
        expect(reachable(pin.carrier, pin.scope, "delivered")).toEqual(pin.delivered);
      });

      it("maps exactly the pinned codes to returning", () => {
        expect(reachable(pin.carrier, pin.scope, "returning")).toEqual(pin.returning);
      });
    });
  }
});

describe("status lookups stay within the named carrier", () => {
  const everyCode = testData().status.flatMap((file) =>
    file.entries.flatMap(({ match }) => ("code" in match ? [match.code] : [])),
  );

  for (const carrier of new Set(PINS.map((pin) => pin.carrier))) {
    it(`${carrier} reads only its own table`, () => {
      // The id resolves to itself, never to another carrier through a name or alias.
      expect(rules.carriers.byId.get(carrier)?.id).toBe(carrier);
      const own = compileStatusTable(tableOf(carrier));
      for (const code of everyCode) {
        expect(mapStatus(rules, carrier, { code }), code).toEqual(mapWithTable(own, { code }));
      }
    });
  }
});
