import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ROOT } from "../scripts/collect.ts";
import { parseEmail, withEmailRules, type EmailRuleDefinition } from "../src/index.ts";
import { isBoilerplateItem, isPlaceholder } from "../src/mail/context.ts";
import { EXTRACTORS } from "../src/mail/extractors.ts";
import { decodeEntities, htmlToText } from "../src/mail/html.ts";
import { httpUrl, senderAddress } from "../src/mail/parse.ts";
import { extractSchemaOrg } from "../src/mail/schema-org.ts";
import type { EmailInput } from "../src/types.ts";
import { parseEml } from "./helpers/eml.ts";
import { testData, testRules } from "./helpers/rules.ts";

const rules = testRules();
const FIXTURES = join(ROOT, "test", "fixtures", "mail");

/** A made-up rule as a provider ships it (shop and carrier rules live in their providers). */
const providerRule: EmailRuleDefinition = {
  id: "parcel-example",
  name: "Example carrier notifications",
  kind: "parcel",
  senders: { domains: ["dhl.de"] },
  carrier: "dhl_deutsche_post",
  extract: {
    tracking_number: [{ pattern: "Sendungsnummer:\\s*(?<tracking_number>\\d{20})" }],
    arrival: [{ pattern: "(?<arrival>Zustellung heute[^\\n]{0,60})", in: ["text"] }],
  },
  tests: [{ fixture: "example.eml", expect: [] }],
};

function fixture(name: string, timeZone?: string, now?: string): EmailInput {
  const mail = parseEml(readFileSync(join(FIXTURES, name), "utf8"), timeZone);
  return now === undefined ? mail : { ...mail, date: new Date(now) };
}

describe("mail rule vectors", () => {
  for (const rule of testData().mail) {
    describe(rule.id, () => {
      for (const test of rule.tests) {
        it(test.fixture, () => {
          const results = parseEmail(rules, fixture(test.fixture, test.time_zone, test.now));
          expect(results).toHaveLength(test.expect.length);
          test.expect.forEach((expected, index) => {
            expect(results[index]).toMatchObject(expected);
          });
        });
      }
    });
  }
});

describe("mail rule data", () => {
  const data = testData().mail;

  it("converts every old rule that no provider took over", () => {
    const ids = data.map((rule) => rule.id);
    // The rules of Amazon, DHL, Hermes, DPD Germany, UPS, FedEx, USPS, Evri and Canada Post moved
    // into those providers (open-parcels server), those of shops with a sender domain of their own
    // into data-only providers (open-parcels-providers, 2.0.0-dev.21).
    const old = [
      ...["auspost", "dpd-pl", "ebay", "ebay-relay"].map((name) => `parcel-${name}`),
      ...["gls", "inpost", "poczta-polska", "royalmail"].map((name) => `parcel-${name}`),
      ...["ebay", "mmoga", "rasppishop", "shopify"].map((name) => `order-${name}`),
      "parcel-rasppishop",
      "return-ebay",
      "dunning-ksp",
    ];
    expect(ids).toEqual(expect.arrayContaining(old));
  });

  it("has unique ids that match the file names", () => {
    const ids = data.map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    const files = readdirSync(join(ROOT, "data", "mail")).map((file) =>
      file.replace(/\.yaml$/u, ""),
    );
    expect(files.sort()).toEqual([...ids].sort());
  });

  it("names a group after the field in every extraction pattern", () => {
    const missing = data.flatMap((rule) =>
      Object.entries(rule.extract).flatMap(([field, specs]) =>
        specs
          .filter((spec) => !spec.pattern.includes(`(?<${field}>`))
          .map(() => `${rule.id}.${field}`),
      ),
    );
    expect(missing).toEqual([]);
  });

  it("only uses extractors and carriers that exist", () => {
    for (const rule of data) {
      for (const name of rule.extractors) expect(Object.keys(EXTRACTORS)).toContain(name);
      if (rule.carrier !== undefined) expect(rules.carriers.byId.has(rule.carrier)).toBe(true);
    }
  });

  it("uses every fixture file", () => {
    const used = new Set(data.flatMap((rule) => rule.tests.map((test) => test.fixture)));
    const extra = [
      "schema-org-jsonld.eml",
      "schema-org-microdata.eml",
      "fallback-shop.eml",
      "unrelated-newsletter.eml",
    ];
    for (const name of extra) used.add(name);
    expect(readdirSync(FIXTURES).filter((name) => !used.has(name))).toEqual([]);
  });
});

describe("parseEmail beyond the rules", () => {
  it("reads schema.org ParcelDelivery JSON-LD", () => {
    const results = parseEmail(rules, fixture("schema-org-jsonld.eml"));
    expect(results).toEqual([
      expect.objectContaining({
        ruleId: "schema.org",
        kind: "parcel",
        carrier: "ups",
        trackingNumbers: ["1ZA1B2C30312345673"],
        orderNumbers: ["SO-2026-0815"],
        status: "in_transit",
        items: ["Desk lamp"],
        trackingUrl: "https://www.ups.com/track?tracknum=1ZA1B2C30312345673",
      }),
    ]);
    expect(results[0]?.arrival).toMatchObject({
      from: "2026-11-20T09:00:00+01:00",
      to: "2026-11-20T17:00:00+01:00",
    });
  });

  it("keeps a markup link only on a host of the carrier it names (AU-4-4)", () => {
    const linkOf = (carrier: string | null, trackingUrl: string): string | undefined => {
      const delivery = {
        "@context": "http://schema.org",
        "@type": "ParcelDelivery",
        ...(carrier === null ? {} : { carrier: { "@type": "Organization", name: carrier } }),
        trackingNumber: "1ZA1B2C30312345673",
        trackingUrl,
      };
      const html = `<script type="application/ld+json">${JSON.stringify(delivery)}</script>`;
      return parseEmail(rules, {
        from: "notices@yodel.co.uk",
        authenticated: true,
        subject: "Shipped",
        html,
      })[0]?.trackingUrl;
    };
    const ups = "https://wwwapps.ups.com/tracking?n=1";
    expect(linkOf("UPS", ups)).toBe(ups);
    expect(linkOf("UPS", "https://ups.com.attacker.example/track")).toBeUndefined();
    expect(linkOf("UPS", "https://shop.example.com/track/1")).toBeUndefined();
    expect(linkOf(null, ups)).toBeUndefined();
    // A tracking-link template's own host counts too (DHL eCommerce NL is not a DHL domain).
    const dhlNl = "https://my.dhlecommerce.nl/portal/tracktrace/X1/1234AB";
    expect(linkOf("DHL", dhlNl)).toBe(dhlNl);
  });

  it("reads schema.org ParcelDelivery microdata", () => {
    const results = parseEmail(rules, fixture("schema-org-microdata.eml"));
    expect(results).toEqual([
      expect.objectContaining({
        ruleId: "schema.org",
        trackingNumbers: ["00340434987654321012"],
        status: "delivered",
      }),
    ]);
  });

  it("ignores a tracking number from a sender the rules do not know", () => {
    expect(parseEmail(rules, fixture("fallback-shop.eml"))).toEqual([]);
  });

  it("falls back to format detection for a carrier mail with a labelled number", () => {
    const results = parseEmail(rules, {
      from: "info@dhl.com",
      authenticated: true,
      subject: "Shipment update",
      text: "Hello,\nTracking number: 00340434123456789012\n",
    });
    expect(results).toEqual([
      {
        ruleId: "fallback",
        kind: "parcel",
        carrier: "dhl_deutsche_post",
        trackingNumbers: ["00340434123456789012"],
        orderNumbers: [],
      },
    ]);
  });

  it("reads a bare SSCC as DHL's 00 and SSCC only when the mail names DHL", () => {
    const shipped = (text: string): EmailInput => ({
      from: "service@ebay.de",
      authenticated: true,
      subject: "Deine Sendung ist unterwegs",
      text,
    });
    const named =
      "Deine Sendung mit der Nummer 340123450001234565 haben wir heute mit DHL verschickt.";
    expect(parseEmail(rules, shipped(`Hallo,\n${named}\n`))).toEqual([
      expect.objectContaining({
        ruleId: "fallback",
        carrier: "dhl_deutsche_post",
        trackingNumbers: ["00340123450001234565"],
      }),
    ]);
    const unnamed = "Deine Sendung mit der Nummer 340123450001234565 haben wir heute verschickt.";
    expect(parseEmail(rules, shipped(`Hallo,\n${unnamed}\n`))).toEqual([]);
    const badCheck = "Mit DHL verschickt.\nPaketnummer: 340123450001234566\n";
    expect(parseEmail(rules, shipped(badCheck))).toEqual([]);
  });

  it("needs a tracking word or link next to a detected number", () => {
    const results = parseEmail(rules, {
      from: "info@dhl.com",
      authenticated: true,
      subject: "Your invoice",
      text: "Hello,\nCustomer reference 00340434123456789012\n",
    });
    expect(results).toEqual([]);
  });

  it("accepts a number inside a tracking link", () => {
    const [result] = parseEmail(rules, {
      from: "info@dhl.com",
      authenticated: true,
      subject: "Shipment update",
      text: "See https://www.dhl.de/verfolgen.html?piececode=00340434123456789012\n",
    });
    expect(result?.trackingNumbers).toEqual(["00340434123456789012"]);
  });

  it("ignores numbers that are only part of a longer link token", () => {
    const results = parseEmail(rules, {
      from: "info@dhl.com",
      authenticated: true,
      subject: "Track your shipment",
      text:
        "Track your shipment\n" +
        "<https://www.dhl.de/track?campaign=id_00340434123456789012_1>\n" +
        "Shipment <https://www.example.com/news?ref=x00340434123456789012$a>\n",
    });
    expect(results).toEqual([]);
  });

  it("accepts a whole link value next to a tracking word", () => {
    const [result] = parseEmail(rules, {
      from: "info@dhl.com",
      authenticated: true,
      subject: "Shipment update",
      text: "Tracking number: http://nolp.dhl.de/nextt-online-public/set_identcodes.do?idc=00340434123456789012\n",
    });
    expect(result?.trackingNumbers).toEqual(["00340434123456789012"]);
  });

  it("rejects placeholder numbers", () => {
    for (const number of ["990000000000002", "000000000000", "99999999999999", "1111111111"]) {
      expect(isPlaceholder(number)).toBe(true);
    }
    expect(isPlaceholder("00340434123456789012")).toBe(false);
    expect(isPlaceholder("00340434000000000017")).toBe(false);
    expect(isPlaceholder("09446624362703")).toBe(false);
  });

  it("drops instructional bullets as item names", () => {
    expect(isBoilerplateItem("Enter the recipient's postal code to track with the carrier")).toBe(
      true,
    );
    expect(isBoilerplateItem("Ersatzkabel 2 m")).toBe(false);
  });

  it("leaves unrelated mail alone", () => {
    expect(parseEmail(rules, fixture("unrelated-newsletter.eml"))).toEqual([]);
  });

  it("reads the sender address from display-name forms", () => {
    expect(senderAddress('"DHL Paket" <NoReply@DHL.de>')).toBe("noreply@dhl.de");
    expect(senderAddress("noreply@dhl.de")).toBe("noreply@dhl.de");
    expect(senderAddress("DHL noreply@dhl.de")).toBe("noreply@dhl.de");
  });

  it("returns no arrival without a mail date to anchor relative days", () => {
    const results = parseEmail(withEmailRules(rules, [providerRule]), {
      from: "noreply@dhl.de",
      authenticated: true,
      subject: "Ihr DHL Paket kommt heute",
      text: "Sendungsnummer: 00340434123456789012\nZustellung heute zwischen 14:00 und 18:00 Uhr",
    });
    expect(results[0]?.arrival).toBeUndefined();
    expect(results[0]?.trackingNumbers).toEqual(["00340434123456789012"]);
  });
});

describe("mail whose sender is not verified (AU-4-4)", () => {
  const linkRules = withEmailRules(rules, [
    {
      id: "return-example",
      name: "Example returns",
      kind: "return",
      senders: { domains: ["dhl.de"] },
      carrier: "dhl_deutsche_post",
      extract: {
        tracking_number: [{ pattern: "(?<tracking_number>\\d{20})" }],
        tracking_url: [{ pattern: "(?<tracking_url>https://www\\.dhl\\.de/\\S+)" }],
      },
      tests: [{ fixture: "example.eml", expect: [] }],
    },
  ]);
  const text = [
    "Sendungsnummer: 00340434123456789012",
    "Verfolgen: https://www.dhl.de/verfolgen?piececode=00340434123456789012",
    "Rücksendeetikett",
    "Etikett drucken (https://www.dhl.de/retoure/label?id=EXAMPLE1)",
  ].join("\n");
  const read = (authenticated: boolean) =>
    parseEmail(linkRules, { from: "noreply@dhl.de", authenticated, subject: "Retoure", text })[0];

  it("keeps a rule's numbers but drops every link", () => {
    expect(read(true)).toMatchObject({
      trackingUrl: "https://www.dhl.de/verfolgen?piececode=00340434123456789012",
      return: { labelUrl: "https://www.dhl.de/retoure/label?id=EXAMPLE1" },
    });
    const forged = read(false);
    expect(forged?.trackingNumbers).toEqual(["00340434123456789012"]);
    expect(forged).not.toHaveProperty("trackingUrl");
    expect(forged?.return).toBeDefined();
    expect(forged?.return).not.toHaveProperty("labelUrl");
  });

  it("reads no schema.org markup", () => {
    const genuine = fixture("schema-org-jsonld.eml");
    expect(parseEmail(rules, genuine).map((result) => result.ruleId)).toContain("schema.org");
    const results = parseEmail(rules, { ...genuine, authenticated: false });
    expect(results.map((result) => result.ruleId)).not.toContain("schema.org");
    expect(results.flatMap((result) => result.trackingUrl ?? [])).toEqual([]);
  });
});

describe("a provider's own email rules (withEmailRules)", () => {
  const own = withEmailRules(rules, [providerRule]);

  it("reads with the provider's rules", () => {
    expect(
      parseEmail(own, {
        from: "noreply@dhl.de",
        authenticated: true,
        subject: "Ihr Paket kommt",
        text: "Sendungsnummer: 00340434123456789012",
      }),
    ).toEqual([
      expect.objectContaining({
        ruleId: "parcel-example",
        carrier: "dhl_deutsche_post",
        trackingNumbers: ["00340434123456789012"],
      }),
    ]);
  });

  it("keeps the shared ignore rules and drops the other shared rules", () => {
    expect(own.mailRules.map((rule) => rule.id)).toEqual([
      ...rules.mailRules.filter((rule) => rule.kind === "ignore").map((rule) => rule.id),
      "parcel-example",
    ]);
    expect(
      parseEmail(own, {
        from: "noreply@dhl.de",
        authenticated: true,
        subject: "Newsletter",
        text: "Sendungsnummer: 00340434123456789012",
      }),
    ).toEqual([]);
  });

  it("leaves the shared rules as they are", () => {
    expect(rules.mailRules.some((rule) => rule.id === "parcel-example")).toBe(false);
    expect(own.carriers).toBe(rules.carriers);
  });

  it("refuses a rule that does not match the schema, and two rules with one id", () => {
    expect(() => withEmailRules(rules, [{ ...providerRule, kind: "parcels" }])).toThrow(/schema/u);
    expect(() => withEmailRules(rules, [providerRule, providerRule])).toThrow(/unique/u);
  });
});

/** Runs `work` and fails when it takes longer than `budget` milliseconds. */
function withinBudget(work: () => unknown, budget = 1000): void {
  const began = performance.now();
  work();
  expect(performance.now() - began).toBeLessThan(budget);
}

function jsonLdMail(from: string, delivery: Record<string, unknown>): EmailInput {
  const json = JSON.stringify({ "@context": "https://schema.org", ...delivery });
  return {
    from,
    authenticated: true,
    subject: "Your order",
    html: `<html><head><script type="application/ld+json">${json}</script></head></html>`,
  };
}

describe("hostile mail (RU-002 to RU-005)", () => {
  it("decodes out-of-range character references to U+FFFD instead of throwing", () => {
    expect(decodeEntities("a&#x110000;b&#99999999;c&#0;d&#xD800;e&#x41;")).toBe(
      "a\uFFFDb\uFFFDc\uFFFDd\uFFFDeA",
    );
    expect(htmlToText("<p>Hi &#x110000;</p>")).toBe("Hi \uFFFD");
    expect(() =>
      parseEmail(rules, {
        from: "a@example.com",
        authenticated: true,
        subject: "x",
        html: "&#x110000;",
      }),
    ).not.toThrow();
  });

  it("survives deeply nested JSON-LD", () => {
    const html = `ParcelDelivery<script type="application/ld+json">${"[".repeat(20_000)}${"]".repeat(20_000)}</script>`;
    expect(extractSchemaOrg(html)).toEqual([]);
    const deep = `{"name":`.repeat(5_000) + `"x"` + "}".repeat(5_000);
    const nested = `ParcelDelivery<script type="application/ld+json">{"@type":"ParcelDelivery","carrier":${deep}}</script>`;
    expect(() => extractSchemaOrg(nested)).not.toThrow();
    expect(() =>
      parseEmail(rules, {
        from: "notices@yodel.co.uk",
        authenticated: true,
        subject: "x",
        html: nested,
      }),
    ).not.toThrow();
  });

  it.each([
    ["unclosed comments", "<!--".repeat(40_000)],
    ["unclosed anchors", "<a ".repeat(40_000)],
    ["anchors without end tag", '<a href="x">'.repeat(40_000)],
    ["unclosed styles", "<style>".repeat(40_000)],
    ["lone angle brackets", "<".repeat(200_000)],
    ["unclosed ld+json scripts", '<script type="application/ld+json">'.repeat(40_000)],
  ])("reads HTML with %s in linear time", (_name, junk) => {
    const html = `ParcelDelivery ${junk}`;
    withinBudget(() => htmlToText(html));
    withinBudget(() => extractSchemaOrg(html));
  });

  it("keeps the plain-text conversion of ordinary HTML", () => {
    expect(
      htmlToText(
        "<html><head><title>T</title><style>p{}</style></head><body><!-- c --><p>Hello&nbsp; <b>you</b></p>" +
          '<a href="https://example.com/t">Track</a><br/>a &lt; b<table><tr><td>1</td><td>2</td></tr></table></body></html>',
      ),
    ).toBe("Hello you\nTrack <https://example.com/t>\na < b\n\n1 2");
  });

  it("accepts only http(s) tracking URLs", () => {
    expect(httpUrl("https://example.com/track")).toBe("https://example.com/track");
    expect(httpUrl("http://example.com/track")).toBe("http://example.com/track");
    expect(httpUrl("javascript:alert(1)")).toBeUndefined();
    expect(httpUrl("data:text/html,x")).toBeUndefined();
    expect(httpUrl("not a url")).toBeUndefined();
  });

  const delivery = {
    "@type": "ParcelDelivery",
    trackingNumber: "00340434123456789012",
    trackingUrl: "javascript:alert(1)",
    deliveryStatus: "OrderDelivered",
  };

  it("ignores schema.org markup from senders the rules do not know", () => {
    expect(parseEmail(rules, jsonLdMail("spam@example.com", delivery))).toEqual([]);
  });

  it("drops non-http tracking URLs and placeholder numbers from schema.org markup", () => {
    const [result] = parseEmail(rules, jsonLdMail("notices@yodel.co.uk", delivery));
    expect(result).toMatchObject({
      ruleId: "schema.org",
      trackingNumbers: ["00340434123456789012"],
    });
    expect(result?.trackingUrl).toBeUndefined();
    const placeholder = { ...delivery, trackingNumber: "0000000000" };
    const [empty] = parseEmail(rules, jsonLdMail("notices@yodel.co.uk", placeholder));
    expect(empty?.trackingNumbers).toEqual([]);
  });
});
