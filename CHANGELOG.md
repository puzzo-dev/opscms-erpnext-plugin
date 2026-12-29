# Changelog

## 3.0.1

**Fixed.** A filter saved on a sync rule is read the same way in a backfill and in the ten-minute check. Before, saving a rule with "Backfill on save" could stop with a 500 answer from ERPNext, and the rule stayed held. No setting, table or screen changed.

## 3.0.0

**Installed from npm.** The plugin is installed from the Plugins page. It is no longer part of the platform, so an update needs no deploy. It needs a platform that installs plugin bundles (opscms-sdk 0.2.0).

**One file.** The package builds one file, `dist/plugin.js`. It has no dependencies. It uses the address check, the credential keys, the rate limit and the access rules of the platform, and has no copy of them.

**Drawn by the platform.** The lists (DocType, fields, customer group, company, collection, collection field) and the Connect panel are drawn by the platform from what the plugin describes. The plugin has no React components. The DocType list is one flat, paged list that you can search. The sync rules show the collections that are in the menu of the person.

**No imports.** The package no longer exports its functions. The platform and other plugins ask for them as capabilities (`erp.*`). It publishes `opscms-erpnext-plugin/capabilities` (types).

**Own tables.** The plugin makes its tables when it is installed (`erpnext-sync:20261212_100000_create_tables`). A database that has them already keeps them.

**Website refresh.** The website of a site is refreshed only when the currency of the company of the connection changes. A renewed token changes nothing the website shows.

**Webhooks and the check.** Four things the platform held moved into the plugin: creating the webhooks in ERPNext (a panel on the sync rule and on the connection, in place of the platform's panel and its `/api/erpnext-webhooks/*` endpoints), the receiver of one rule's webhook (`/api/erpnext-rule-sync`), the ten-minute check (the job `erpSyncCheck` and the list ERPNext Sync Checks), and the checks that keep a rule from writing where a rule may not write (when a rule is saved, and before each delivery). The rule check, the 120 deliveries a minute for one address and one site, and the 1 MB limit now belong to `/api/erpnext-sync`. The table `erp_sync_checks` is made by the plugin's migration, and the platform's old migration left it as it was.

**Converted Leads.** The panel on the connection also makes the webhook that tells the site a Lead became a customer (Customer, After Insert, only a Customer made from a Lead). The platform's scripts that did this are gone. The plugin reports the conversion through `platform().conversions.leadConverted`, as well as raising the event `erpnext.lead.converted`. The platform no longer listens for the event.

**Add a note.** The code that adds a note to an ERPNext document moved from the platform into the plugin. It works as before.

**Changes of behavior.**

- Removed: `/api/erpnext-proxy/*`, `/api/anonymous-upload` and the endpoints for the lists (`fetch-companies`, `erpnext-doctypes`, and the others). The platform already refused the proxy and the upload. The lists are actions that the platform draws.
- There is no separate "refresh companies" action. The company list holds the companies ERPNext named when the connection was saved.
- The retry endpoint is `/api/retry-dead-letters`. A site's admin must name a site.
- `/api/erpnext/link-customer/:id` asks the shop to save the id. It answers 404 when no shop is installed.
- The event "ERPNext Sync Failed" is removed. The plugin never raised it.
- The webhook panel is drawn by the platform from a screen of the plugin. It has two buttons (set up, check again) and a table, in place of the platform's own panel.
- A site with a rule aimed where a rule may not write now gets 403 from `/api/erpnext-sync` after the signature is checked. Before, the answer came before the signature.
- A failed connection check now reports the slug of the site when the row names the site by its id. Before, the event had no site.
- The "Source Value" box of the workflow step uses the platform's variable picker (the field widget `workflow-variable`).

## 2.8.2

### Changed

- The plugin names its own events and declares them to the platform: connection failed, connection restored and Lead converted. A platform that reads the list offers them to workflows from the plugin itself. `host.systemEvents` is no longer read.

### Fixed

- **A request made as an OAuth token was ending got `401` from ERPNext.** ERPNext ends a token at an exact moment. The plugin used the token up to that moment, and counted the moment from when ERPNext's answer arrived instead of from when the token was asked for. A token is now renewed in its last five minutes, and its end is counted from the request.
- A renewal that fails now writes what ERPNext answered to the log. While the token still has time left it stays in use, the connection is not marked disconnected, and the next request tries again.
- A connection that one failed renewal marked disconnected reads connected again after the next renewal that works.

## 2.8.1

The README describes the plugin as it is now: what it adds, how a site sets it up, and how a new version reaches production. No code change.

## 2.8.0

The inbound sync (`/api/erpnext-sync`) tells the platform when a Lead is converted, and needs no sync rule for it. ERPNext 15 marks a Lead Converted with a direct database write when a Customer is made from it, so no webhook on the Lead is called. The Customer it makes names the Lead (`lead_name`), so the signal is a webhook on **Customer, After Insert**. A Lead that someone sets to Converted by hand is also heard, from a webhook on the Lead. The plugin reads the Lead from ERPNext and raises the host's `erpnext.lead.converted` event with the Lead's email addresses and phone numbers (`email_id`, `mobile_no`, `phone`, `whatsapp_no`). Nothing is written to ERPNext. Without host bindings, nothing is raised. Rule-driven sync is as before. The endpoint also takes ERPNext's own webhook signature (`X-Frappe-Webhook-Signature`, base64, sent when the webhook's Enable Security is on), as well as `X-ERPNext-Signature` (hex). Before this version, a webhook with ERPNext's own security was refused. The endpoint is also exported as `createSyncFromERPNextEndpoint(host)`, and `syncFromERPNextEndpoint` is kept.

## 2.7.1

The address guard also refuses the IPv6 site-local range (fec0::/10) and the discard-only range (100::/64), which counted as public before. The two check-then-connect helpers of the guard (isSafeOutboundHost, assertSafePublicUrl) are marked internal: a check made before a request does not protect the request, so every request to ERPNext is made with pinnedFetch, which judges the address it connects to. No change to what the package exports.

## 2.7.0

A sync rule can be set to **only update records that already exist** (`updateOnly`, "Only update records that already exist" on the rule's Mapping tab): what ERPNext sends for a record the CMS does not have is skipped (nothing is made), and a deletion in ERPNext deletes nothing. For a rule that adds information to records another rule made, such as a rule on ERPNext's Item Price (the selling price of an item, a DocType of its own) that puts the price on the catalogue items an Item rule brought in. The platform needs a column for it (`erpnext_sync_rules.update_only`, CMS migration 20261117_000300); a rule without the option behaves exactly as before.

## 2.6.2

### Fixed

- **Every request to the ERPNext server is made to an address judged at the moment of connecting**, so a name that was public when its URL was validated cannot be pointed inward afterwards.
- **The inbound sync refuses to write into accounts, into collections that have no site, or into Payload's own collections** (a site admin owns the rule, the secret and the data, so could otherwise have made a super-admin). Its body is read within a limit, and an unknown site, a missing config and a bad signature are answered alike.

## 2.6.1

### Fixed

- **The address guard judges an IPv6 address by the IPv4 address inside it** (mapped, compatible, NAT64, 6to4), so `::ffff:127.0.0.1` as Node writes it (`::ffff:7f00:1`) is no longer treated as public.

## 2.6.0

### Added

- The ERPNext config shows this site's webhook address, read-only. The plugin's collections sit under "Opscloud Sync" in the admin menu.

## 2.5.1

### Fixed

- **An admin's page load no longer fires a dozen of the heaviest queries at once.** To scope an admin to the sites of their organization, each
  collection's access rule looked the sites up, reading whole site rows (every menu, footer column and translation) just to keep the ids, and
  all of a request's rules did so at the same moment, each sending its own copy. For an admin with several sites that was enough to time the
  database out ("Failed query: select ... from sites ..."). The lookup now asks for the ids alone and the rules of one request share one query.

## 2.5.0

### Added

- **Credentials can follow the host's per-site keys.** A host can pass `host.credentials` (an `encrypt(payload, site, plaintext)` and a
  `decrypt(stored)`) and the package then encrypts each site's ERP API key and secret, OAuth client secret and tokens, and webhook
  secret under THAT site's key, and reads them back through the host (which also reads the values this package wrote before). Without
  the binding nothing changes: the package keeps using `ERPNEXT_ENCRYPTION_KEY` as it always did, so this release can be installed
  before a host is ready for it.

- **A development switch for a local ERPNext.** With `ERPNEXT_ALLOW_PRIVATE_URLS=true` the ERPNext address may be `localhost`, `*.localhost` or a
  literal private IP, so a developer can test against an ERPNext on their own machine. It is never honoured when `NODE_ENV` is `production`, never
  opens the link-local range (cloud metadata) or resolves names, and applies to the ERPNext address only (the general guard the webhook channel uses
  is unchanged). Off by default, so nothing changes without it.

### Changed

- The OAuth connect and token-refresh endpoints now hand the tokens to the collection as they are, and the collection's own hooks
  encrypt them (they already did, so the stored result is the same), which is what lets a site's key apply to them.

## Unreleased

### Added

- The package carries its own logo (`icon.png`, the OpsCloud mark), listed in `files`, so the platform shows it on the plugin's card from the
  package the registry delivered. The platform now presents this plugin as "Opscloud Sync"; its key (`erpnext-sync`) does not change.

## 2.4.4

### Fixed

- An organization admin can configure ERPNext for every site in their organization.
  Their account has no single site, and the previous check rejected that account.

## 2.4.3

### Fixed
- ERP-synced records were not being published. The sync wrote `_status`, Payload's
  draft/publish flag, but the `20260824_100500_remove_versioning` migration removed
  versioning from these collections — so `_status` no longer exists and the write did
  nothing. It now sets the plain `status` field the collections actually have.
- Dropped `draft: true` from the upsert and lookup queries for the same reason: with
  versioning gone the option is meaningless.

### Changed
- Hardened `rateLimit` and `ssrfGuard`, with tests for both.
- Export `getUpsertKeyMapping` and `erpFetchFields` so callers can assert a rule is
  configured before running a sync.
- Documented the canonical sources for the mirrored `organizationField` and
  credential-crypto helpers.

## 2.4.0

### Added

- **Source values in a Trigger ERP Action step are now picked, not typed.** The target
  side of the mapping already had a picker; the source side was a bare text input, so
  Payload field names had to be recalled and typed as `{{doc.whatever}}`, with a typo
  surfacing only later at run time as an unresolved variable.

  Options come from the workflow's own trigger collections — the root-level `collections`
  field, read reactively so choosing a collection repopulates the list immediately — via
  `/api/cms-collection-fields`, an endpoint this plugin already ships. Nothing has to be
  injected by the host.

  A free-text input sits alongside the select deliberately: a source is often a literal,
  or a variable produced by an earlier step (`{{erp_name}}`, `{{created_id}}`), neither
  of which the list can know about.

## 2.3.0

### Added

- **`create it if missing` on a link row.** A `link`/`lookup` that resolved to nothing
  left the field unset, so a required relationship failed the whole record. That made
  rule ORDER load-bearing and undocumented: on a fresh site the Item Group rule had to
  be saved before the Item rule, or all 17 items failed with "Category invalid" and
  nothing said why. The live webhook had a permanent version of it — an Item arriving
  before its Item Group had ever synced failed and stayed failed, with no retry.

  Ticked, the missing target is created from the ERPNext value. Frappe's Link field
  guarantees that document exists upstream, so its absence in Payload is a gap in what
  has been synced rather than bad data.

  Only derivable fields are filled: the matched field (the ERPNext value by
  definition), a required `slug` (always a function of the name), and the site, plus the
  site's organization for tenant-scoped collections. Anything else the collection
  requires is left for Payload to reject, and the error names it so a Constant Value can
  be added — inventing values would produce records that validate and mean nothing.

  Off by default. Creating records nobody asked for is how a catalogue ends up holding
  ERPNext scaffolding like "All Item Groups" and "Raw Material".

### Migration required

- `erpnext_sync_rules_field_mappings.create_if_missing` (boolean, default false). See
  `payload-cms/src/migrations/20260804_090000_erpnext_sync_rules_create_if_missing.ts`.

## 2.2.0

### Added

- **`strip_html` transform.** Frappe Text Editor fields come back from the REST API as
  HTML, so an Item's description arrives as `<div><p>…</p></div>` even when the Payload
  target is a plain `textarea`. Copying it verbatim stored markup in a plain-text field,
  which rendered as literal tags on the storefront and left every consumer to strip it at
  render time. Normalising at sync means the CMS holds prose an editor can read and edit,
  and each consumer stops re-deriving the same cleanup.

  Block boundaries become spaces so `</p><p>` does not weld two sentences together,
  script and style bodies are dropped, and named plus numeric entities are decoded —
  with `&amp;` decoded last so `&amp;lt;` reads as visible text rather than becoming
  markup.

  Opt-in per mapping row: a field whose Payload target genuinely is rich text keeps its
  markup by leaving the row on "Copy as-is".

### Migration required

- `erpnext_sync_rules_field_mappings.transform` gains the enum value `strip_html`. See
  `payload-cms/src/migrations/20260803_210000_erpnext_sync_rules_strip_html_transform.ts`.

## 2.1.0

### Added

- **`link` transform — relationships resolve themselves.** Pick the Payload field and
  nothing else. The plugin reads `relationTo` off the relationship field to learn which
  collection to search, and that collection's `admin.useAsTitle` to learn which field
  holds the human-readable identifier — which is exactly what a Frappe Link field
  stores. Both were already declared in Payload's config; `lookup` merely asked an
  operator to restate them, which is how a rule ends up matching against a relationship
  field and failing every record.

  ```
  before (lookup)                        after (link)
    Payload Field:  category               Payload Field: category
    Look Up In:     catalogue-categories     (from relationTo)
    Match Against:  name                     (from useAsTitle)
  ```

  `hasMany` relationships receive an array. An optional **Match Against Field** override
  remains for when the ERPNext value lives somewhere other than the title field.

  Cases `link` refuses rather than guesses, each naming the rule and field in the log:
  a polymorphic `relationTo`, a non-relationship target, a collection with no
  `useAsTitle`, and a `useAsTitle` resolving to `id` or any non-text field — Payload
  defaults `useAsTitle` to `id`, which is the very failure this transform prevents.

### Changed

- `lookup` is retained unchanged, for polymorphic relationships and for matching on a
  field other than the title. Existing rules are untouched — `link` is opt-in.

### Migration required

- `erpnext_sync_rules_field_mappings.transform` gains the enum value `link`. See
  `payload-cms/src/migrations/20260803_180000_erpnext_sync_rules_link_transform.ts`.
  `ALTER TYPE ... ADD VALUE` is transaction-safe on Postgres 12+ as long as the value
  is not used in the same transaction, which it is not.

## 2.0.2

### Fixed

- **`CmsCollectionSelect` showed the wrong label when reused for a lookup.** It
  hardcoded "Target Collection — Payload collection that incoming ERPNext data will sync
  into", so a Field Mapping row's **Look Up In Collection** rendered with that text. An
  Item rule with a lookup into `catalogue-categories` therefore read as though items
  synced *into* the category collection — the exact opposite of what the setting does.
  2.0.1 fixed this for `CmsCollectionFieldSelect` but missed its sibling.
- All three collection/field pickers now take label and description from the field they
  are attached to, via a shared `fieldChrome` helper, with the previous hardcoded strings
  as fallbacks.

## 2.0.1

### Fixed

- **A `lookup` transform pointed at a non-text field no longer fails destructively.**
  Payload coerces the compared value to the target column's type before querying, so
  matching an ERPNext display name against a `relationship`, `upload`, `number`, `date`
  or `id` field turned e.g. `"Cocktails"` into `NaN` and Postgres rejected the whole
  query — surfacing as a raw SQL string logged once per record for an entire backfill,
  with no indication of which setting caused it. Three layers now prevent that:
  - `resolveLookup` catches query failures and logs which collection, field and value
    were involved, then treats the row as unresolved like any other miss.
  - The **Match Against Field** picker only offers field types that can hold a display
    name (`text`, `textarea`, `email`, `code`, `select`, `radio`).
  - Saving a rule whose lookup field cannot hold text is rejected with a message naming
    the offending row, which also catches rows saved by an earlier version.

- **Field pickers show their own label and description again.** `CmsCollectionFieldSelect`
  hardcoded "Payload Field" and one generic description, so every use rendered
  identically. On the Advanced tab that left **Sync Timestamp** and **Status Sync** as
  two indistinguishable "Payload Field" pickers with no way to tell which was which.
  Both now come from the field's own config, falling back to the generic pair.

### Changed

- `GET /api/cms-collection-fields` returns a `type` alongside each field's `value` and
  `label`, so callers can filter by what a field is able to hold. Existing consumers
  ignoring the extra key are unaffected.

## 2.0.0

### Breaking

- **`mapErpRecord` is now async and takes different arguments.** Resolving a `lookup`
  transform requires a database query, so the signature changed from
  `mapErpRecord(rule, erpRecord)` to
  `await mapErpRecord(req, rule, erpRecord, siteId, log?)`. Callers outside this package
  must be updated. `upsertErpRecord`, `deleteErpRecord` and `backfillSyncRule` are
  unchanged.
- **`backfillSyncRule` returns a new shape.** `{ pulled, created, updated, skipped }`
  became `{ pulled, created, updated, skipped, failed, errors }`. Records rejected by
  the target collection now count as `failed`, not `skipped` — anything reading the old
  `skipped` count to mean "went wrong" will under-report, and anything persisting the
  result (`lastBackfillStats`) will start seeing two extra keys.

### Added

- **Value transforms on field mappings.** Each mapping row has a `transform`:
  - `slugify` — writes a URL-safe slug of the ERPNext display name, for required `slug`
    fields that have no ERPNext counterpart.
  - `lookup` — resolves an ERPNext display value to a related document's ID via
    `lookup_collection` / `lookup_field`, so `relationship` fields can be synced.
    Site-scoped when the looked-up collection has a `site` field; an unmatched lookup
    leaves the field unset and warns instead of writing a bad reference.

  `none` is the default, so existing rules are unaffected. Transforms apply to the
  upsert key as well, since the stored value is the transformed one.
- **`syncedAtField`** on a rule — a Payload date field stamped with the time of every
  successful upsert, updates included, so an already-linked record still shows when it
  last synced. Distinct from ERPNext's own `modified` date.
- **`CmsLookupFieldSelect`** admin component, listing the fields of the row's
  `lookup_collection` rather than the rule's `targetCollection`.
- **`errors`** in the backfill stats — up to five distinct failure reasons, surfaced in
  the admin's "Last Backfill Result" instead of only in the server log.

### Changed

- Pure mapping logic moved to `src/sync/transforms.ts`. `runSyncRule.ts` re-exports all
  of it, so imports are unaffected. The split exists because `runSyncRule`'s import
  chain starts a rate-limiter cleanup interval at module load, which kept any test
  process that imported it alive indefinitely.

### Migration required

Consumers must add these columns — see
`payload-cms/src/migrations/20260803_120000_erpnext_sync_rules_transforms_and_synced_at.ts`
for a reference implementation:

- `erpnext_sync_rules_field_mappings.transform` (enum `none`/`slugify`/`lookup`, default `none`)
- `erpnext_sync_rules_field_mappings.lookup_collection` (varchar, nullable)
- `erpnext_sync_rules_field_mappings.lookup_field` (varchar, nullable)
- `erpnext_sync_rules.synced_at_field` (varchar, nullable)
