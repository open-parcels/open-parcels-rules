# Email rules

One YAML file per rule in `data/mail/`, named after its `id` (`<kind>-<sender>`). An email can
match several rules (an Amazon shipping email yields a `parcel` and an `order` result); results
come in rule-id order.

## Rules that live in a provider

The rules of a shop or carrier that has its own provider move into that provider (Amazon, DHL,
Hermes, DPD Germany, UPS, FedEx, USPS, Evri and Canada Post so far, in the open-parcels server).
Since 2.0.0-dev.21 the shops with a sender domain of their own read theirs in data-only providers
(`open-parcels-providers`, a manifest and `email-rules.json`, no code): AliExpress, BerryBase,
boykisser.gg, Eneba, Fanatical, GAMIVO, GOG.com, Humble Bundle, Instant Gaming, JLCPCB, MediaMarkt,
Mindfactory, Netto Online, OTTO, PayPal, reichelt, Steam, Temu and Zalando. A provider ships its rules in this same format
and reads the emails routed to it with `withEmailRules(rules, definitions)`: these rules with the
provider's rules in place of the shared ones. The shared `ignore` rules still apply; schema.org
markup and the format-detection fallback work as before, since carriers and formats stay here.
What stays in `data/mail/` are the rules of shops and carriers without a provider, the `ignore`
rules, rules for senders that relay for many shops (eBay's member relays, Shopify, `allegromail.pl`),
eBay's own rules (its own emails and its member relays share one domain suffix, so no provider can
claim one without the other yet), the KSP dunning rule, and MMOGA and Rasppishop: their emails
fail DKIM and DMARC, so an inbox that checks senders would no longer read them in a provider.
The example below is an older version of `parcel-dhl`, kept here for its shape.

```yaml
id: parcel-dhl
name: DHL parcel notifications
kind: parcel                      # parcel | order | return | dunning | ignore
senders:
  addresses: [donotreply_odd@dhl.com]   # exact addresses
  domains: [dhl.de]                     # domain suffixes
  local_parts: [noreply]                # optional: domain matches need one of these
subject: ['...']                  # optional: one must match the subject
exclude: ['...']                  # optional: none may match the subject
body: ['\bDPD\b']                 # optional: one must match the text (relays such as Allegro)
flags: [i]                        # default flags for bare-string patterns (default: [i])
carrier: dhl_deutsche_post        # default carrier
carrier_from: carrier             # read the carrier from the `carrier` field first
currency: EUR                     # optional: for a total that names no currency
extractors: [detect_tracking_numbers]
extract:
  tracking_number: [{ pattern: '...(?<tracking_number>...)...', in: [subject, text] }]
  order_number:    [{ pattern: '...(?<order_number>...)...' }]
  tracking_url:    [{ pattern: '(?<tracking_url>https://...)', in: [text, html] }]
  pickup_code:     [{ pattern: '...(?<pickup_code>\d{6})' }]
  item:            [{ pattern: '^\s*[•*]\s*(?<item>[^\n]+)$', flags: [i, m] }]
  arrival:         [{ pattern: '(?<arrival>(?:zustellung|arriving)[^\n]{0,80})' }]
  carrier:         [{ pattern: 'versand mit (?<carrier>DHL|Hermes)' }]
  total:           [{ pattern: 'gesamtsumme:\s*(?<total>\d[\d.,]*\s?(?:€|EUR))' }]
  shop:            [{ pattern: 'refund from (?<shop>[^\n]+)$', in: [subject] }]
status_keywords:                  # first group with a matching pattern wins
  - { status: delivered, patterns: ['wurde zugestellt'] }
event_keywords:                   # order, return and dunning events
  - { event: order_shipped, patterns: ['^versandt'], in: [subject] }
default_status: in_transit
require: [tracking_number]        # no result without these fields
tests:
  - fixture: dhl-de-today.eml     # under test/fixtures/mail/
    time_zone: Europe/Berlin
    expect:                       # subset match against parseEmail's results, in order
      - { ruleId: parcel-dhl, status: out_for_delivery, trackingNumbers: ["340011223348"] }
```

- `in` takes `subject`, `text` and `html` (the HTML part converted to text, with link targets
  kept as `<url>`). The default is `[subject, text]`; `text` is the HTML as text when an email
  has no plain part.
- Each extraction pattern must contain a group named after its field; every match is
  collected, deduplicated, in order. Tracking numbers lose their spaces and are upper-cased,
  and a number that also appears as an order number is dropped.
- `arrival` texts are parsed with all locales against the email's `Date`; a timed window wins
  over a whole day. Without an email date there is no arrival.
- `total` is what the whole order costs, read from the first match that gives an amount and a
  currency: `{ amount: 24.99, currency: "EUR" }`. The currency is an ISO 4217 code written in
  the text (`EUR`, `USD`, ...) or a sign (`€`, `£`, `zł`, `Kč`; `$` is USD); when the text has
  neither, the rule's `currency` is used, and without one there is no total. The last `.` or
  `,` followed by one or two digits is the decimal point, every other separator groups
  thousands. Capture the total, not a subtotal or an item price.
- `shop` is the shop or seller the email names as the one paid, in its own words. Payment
  services' refund emails (`return-paypal`) often name no order number; the payee and the
  purchase's `total` let a consumer find the order.
- Events: `order_placed`, `order_confirmed`, `order_shipped`, `order_delivered` (the shop
  says the order arrived, without a tracking number), `order_cancelled`,
  `return_started`, `return_received`, `refund_issued`, `return_rejected`,
  `payment_reminder`, `payment_warning`, `debt_collection`.

## Named extractors

For the few things a regex cannot express, a rule may name code in
[`src/mail/extractors.ts`](../src/mail/extractors.ts). There is one:

- **`detect_tracking_numbers`**: runs the checksum-aware tracking-number detector over the
  subject and text, with the sender domain and the rule's carrier (or the one named in the
  email) as hints, and adds every number with a confidence of at least 0.5. When all of them
  belong to one carrier and the email names none, that carrier is used. Shops and marketplaces
  whose carrier varies (eBay; and in their providers OTTO, Zalando, JLCPCB, BerryBase) and carriers with several
  number formats use it instead of a loose digit regex.

Add another only when data cannot do the job, and document it here.

## Return details

Every `return` result carries `return`: what the email says about the return beyond the rule's
fields, read from labelled lines in English and German by
[`src/mail/returns.ts`](../src/mail/returns.ts), so no rule spells them out:

- `status`: how far the return is (`requested`, `label_created`, `dropped_off`, `in_transit`,
  `received`, `refunded`, `rejected`, `cancelled`), from the wording ("was dropped off", "is
  in transit", "return label") or else the rule's event;
- `returnId` (the shop's own id: `rmaId=` in a link, "Return ID:", "Rücksendenummer:"), `reason`;
- `returnBy`: the last day to hand it in ("Drop off by:", "Rückgabe bis:"), a local
  `YYYY-MM-DD` in the email's time zone (needs the email's date);
- `dropOff`: where it may be handed in, each `{ carrier?, kind, description }` with `kind`
  `shop`, `parcel_locker`, `post_office`, `pickup` or `any`;
- `cost` (`{ free }`, or `{ free, amount, currency }`), `refund` (money back), `labelUrl`;
- `aboutReturn`: the email speaks of a return, not only of money back for a cancelled order.

A return result whose rule finds no item takes the items from "Item: …" lines, else from a
subject such as "Your return of …".

## Beyond the rules

The caller says whether it verified the sender (`authenticated`, DKIM or DMARC). For a mail
it did not verify, rule results keep their numbers, status and the rest but lose every link
(`trackingUrl`, `return.labelUrl`), and the schema.org and generic-return results below are
not read at all.

- **schema.org**: `ParcelDelivery` in JSON-LD (`<script type="application/ld+json">`) or
  microdata gives an extra result with `ruleId: "schema.org"`, only for a mail the caller
  marked `authenticated` and from a known sender. Its `trackingUrl` is kept only on a host of
  the carrier it names. Emails without the word `ParcelDelivery` cost nothing.
- **Return emails of other shops**: when no rule and no markup applies, an email whose subject
  speaks of a return or refund ("Return requested for order #1042", "Rückerstattung zu Ihrer
  Bestellung 12345") and names the order there gives a `return` result with
  `ruleId: "generic-return"` (exported as `GENERIC_RETURN_RULE`), its event read from the
  subject, from any sender of a mail marked `authenticated`: its order is the sender's. The
  `ignore` rules still apply.
- **Fallback**: when no rule, no markup and no return wording applies, an email from a known sender (a carrier
  domain in `carriers.yaml`, or a domain a non-`ignore` email rule reads) is scanned for tracking
  numbers; numbers with a confidence of at least 0.6 give a result with `ruleId: "fallback"`.
  Email from any other sender gives nothing.

## Detected numbers must look like tracking numbers

Every number found by format detection (the fallback and `detect_tracking_numbers`) must also:

- sit in a tracking context: a tracking keyword from the locale tables on its line or the line
  above, a parcel noun ("Sendung", "shipment", "paczka", or a plural such as "Sendungen" and
  "shipments", so "Ihre Sendungen A und B" yields both) on its line, or a tracking link
  around it. Inside a link it counts only as a whole query value or path segment
  (`?piececode=<n>`, `/track/<n>`), never as part of a longer token such as the campaign
  timestamp in `id_202601191820_1`;
- fit the carrier's `tracking_number_pattern` where `carriers.yaml` gives one;
- not be a placeholder: one character repeated, or only 0s and 9s (optionally followed by one
  check digit).

Item bullets that are instructions ("Enter the recipient's postal code …") are dropped.

## Ignore rules

A rule with `kind: ignore` matches emails that never describe a parcel: account details,
developer portals, newsletters. When one applies, the email yields no result at all, whatever
other rules say. Give it test vectors with `expect: []`.

## Fixtures

Fixtures are hand-written `.eml` files with made-up content: `example.com` recipients,
placeholder names, and tracking numbers whose check digits are computed, not copied. They are
stored byte for byte (`.gitattributes` marks them binary). The test helper reads headers with
encoded words, multipart bodies, quoted-printable and base64.
