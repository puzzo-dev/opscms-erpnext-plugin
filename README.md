# opscms-erpnext-plugin

Opscloud Sync for an OpsCMS platform. It connects each site to its own ERPNext.

The plugin is one file. A super-admin installs it from the **Plugins** page, and updates it there. An update needs no deploy.

It provides:

- **A connection to ERPNext** for each site. The keys are saved under the site's own key.
- **Connect via OAuth.** A person signs in to ERPNext once, and the plugin makes the OAuth Client and saves the tokens.
- **Inbound sync rules.** ERPNext sends a change to `/api/erpnext-sync`, and a rule says how the record becomes a row of a collection.
- **A workflow step**, "Trigger ERP Action" (`trigger_erp`). It reads, creates, updates and deletes a document, or adds a note to one.
- **A dead letter list** for forwards to ERPNext that failed, and an endpoint to try them again.
- **A converted Lead signal.** When ERPNext makes a Customer from a Lead, the plugin raises the event `erpnext.lead.converted`.
- **Capabilities** (`erp.*`) that the platform and other plugins ask for. The shop uses them for the connection and the currency of the company.

The plugin calls only the ERPNext of each site. Every address is judged by the platform at the moment of connecting.

> [!NOTE]
> Form submissions reach ERPNext through the site's **Workflows**, with the step "Trigger ERP Action". The plugin has no forwarder of its own.

---

## Table of Contents

- [Install](#install)
- [Set up a site](#set-up-a-site)
- [ERPNext OAuth2 Connect](#erpnext-oauth2-connect)
- [Inbound Sync Rules](#inbound-sync-rules)
- [Workflow step](#workflow-step)
- [Converted Leads](#converted-leads)
- [Security](#security)
- [Dead letters](#dead-letters)
- [Endpoints](#endpoints)
- [What the plugin offers](#what-the-plugin-offers)
- [Develop](#develop)
- [License](#license)

---

## Install

1. Publish the package (`npm publish`).
2. In the admin, open **Plugins → Install & update plugins**.
3. Install `opscms-erpnext-plugin`, or update it.
4. Switch the plugin on for each site that uses ERPNext.

The plugin makes its tables when it is installed (`erpnext_config`, `erpnext_sync_rules`, `erpnext_dead_letters` and the tables of the workflow step). A database that has the tables already keeps them. The version history is in `CHANGELOG.md`.

The plugin needs a platform that installs plugin bundles (opscms-sdk 0.2.0).

---

## Set up a site

1. Open **Opscloud Sync → Erpnext Configs** and make a connection.
2. Choose the site and type the ERPNext address. Use HTTPS.
3. Type an API key and secret, or use the **Connect** panel (see below).
4. Choose the company. The list holds the companies ERPNext named when the connection was saved.
5. Tick **Active** and save.

The read-only **Webhook address** is the address for ERPNext's webhooks: `<server address>/api/erpnext-sync?site=<slug>`. Sign the webhooks with the webhook secret of the connection.

A site has one connection.

---

## ERPNext OAuth2 Connect

Two ways to authenticate an `ERPNext Config`, fully interchangeable — pick whichever suits a given site. Both populate the credentials `getCredentials()`/`authHeaders()` use, so nothing downstream (the sync, workflow ERP actions) needs to know which was used.

### Option A — Manual API Key/Secret

Create an API Key/Secret pair in ERPNext under **User → API Access**, paste them in. Fully supported indefinitely — not a legacy fallback.

### Option B — Connect (login-based auto-connect)

There is **no manual OAuth Client setup step** — no going into ERPNext's admin to register a Client ID/Secret or a redirect URI by hand. Enter the ERPNext username/password of an account with permission to create OAuth Clients (typically an Administrator or System Manager) directly on the `erpnext-config` document and click **Connect**:

1. The plugin logs in to ERPNext via `POST /api/method/login` using the entered credentials (this call is never stored — only the resulting session is used, transiently, for the next steps).
2. It looks up an existing OAuth Client via `GET /api/resource/OAuth Client`, keyed by a deterministic name (`IVarse Integration (<site-slug>)`) — reused if found, so reconnecting the same site never creates a duplicate Client. If none exists, it creates one via `POST /api/resource/OAuth Client` with `skip_authorization: 1` set, so the end user is never shown a consent screen.
3. It calls ERPNext's `/authorize` endpoint server-side using that session. Because `skip_authorization` is set, ERPNext auto-approves and redirects in a **single hop** straight to the plugin's `redirect_uri` with `?code=&state=` — there's no separate "approve" confirmation redirect to follow, and that URL is only ever read off the `Location` header, never actually fetched (it isn't a route the plugin serves). The code is then exchanged for tokens.
4. The resulting **Client ID and Client Secret** (auto-populated, read-only, masked in the UI — the user never sees or types these) and the access/refresh token pair are stored (encrypted).
5. `getCredentials()` renews the access token in its last five minutes, using the stored refresh token. No user interaction is needed after the initial connect. If a renewal fails, the log says what ERPNext answered. The connection is marked disconnected only when the token has ended and cannot be renewed.

Manual API Key/Secret fields are not required (and are not cleared) once a config is OAuth-connected — switching back to manual entry is just a matter of leaving OAuth alone and filling those fields in; `authMethod` only reflects whichever path was used most recently.

**The idempotency guarantee** (point 2 above) is the reason this is safe to re-run: if an `erpnext-config` document is ever deleted and recreated for the same site, reconnecting finds and reuses the same OAuth Client by name instead of accumulating orphaned, unused Clients in ERPNext.

### Why This Flow Doesn't Need OAuth `state` Param Signing

A `state` param exists to protect OAuth flows that redirect the browser out to a third-party authorization server and back — it's what lets the app verify, statelessly, that the request completing the round trip is the same one that started it. ERPNext's auto-connect has no such round trip to protect: it's a single same-origin `POST /api/erpnext-oauth/auto-connect`, and the browser never leaves the Payload admin. It's protected instead by: requiring an authenticated `admin`/`super-admin` Payload session (`isAdminOrAbove`), and a per-IP rate limit (5 attempts per 60 seconds) against credential-stuffing the ERPNext login step.

---

---

## Inbound Sync Rules

The `erpnext-sync-rules` collection lets you map ERPNext DocType changes into Payload documents. Each rule is organized into four tabs:

| Tab | Fields | Description |
|-----|--------|-------------|
| 🔗 Mapping | **DocType**, **Target Collection**, **Only update records that already exist** | Which ERPNext DocType this rule watches, and which Payload collection it writes into. With **Only update records that already exist** (`updateOnly`), a record the CMS does not have is skipped, and a deletion in ERPNext deletes nothing. The collection picker is site-scoped: selecting a site shows only collections that site actually uses, grouped under **Local** (this site only) and **Global** (shared across sites) headings — it no longer lists every collection in the system regardless of site, and won't let you accidentally point one site's rule at another site's local collection. Requires `siteCollectionsMap` passed to the plugin (see [Configuration](#configuration)); falls back to an ungrouped list if omitted. |
| 🗺️ Field Mappings | **Field Mappings** (array), **Convert Value** |  Map ERPNext fields to Payload fields. Exactly one row must be ticked **Is Upsert Key** — that field's value is used to look up an existing Payload document before deciding whether to create or update, preventing duplicates on repeat syncs. This replaced two separate standalone "upsert ERP field"/"upsert Payload field" text inputs — the truth now lives in one place, inside the mapping table itself, instead of needing to be kept in sync with it by hand. |
| ⚙️ Advanced | **Constant Values**, **Sync Timestamp**, **Status Sync**, **Customer-Group Promotion** | Sync Timestamp names a date field stamped on every successful upsert, updates included (see [Sync timestamp](#sync-timestamp)). Constant Values sets fixed fields on every synced record (e.g. a `source` tag). Status Sync (optional — leave **Status Field** blank to turn it off) writes a mapped Payload status value whenever the ERPNext record's `status` matches a configured **Status Mapping** row; each row can also optionally promote the ERPNext customer to a different **Customer Group** (fetched live from ERPNext via `ERPNextCustomerGroupSelect`) — not one fixed group for the whole rule, a different group per status if needed. Both apply uniformly whether the sync came from the live webhook or a backfill. |
| 📥 Backfill | **Backfill Filter**, **Backfill On Save** | An ERPNext REST filter (JSON) controlling which existing records a backfill pulls — e.g. skip disabled records or variant templates. Backfill runs automatically after save when **Backfill On Save** is ticked; it does not affect what the live webhook receives. |

### Value transforms

ERPNext carries display names — never slugs, never Payload document IDs — so a verbatim copy cannot satisfy a required `slug` field or a `relationship` field. Each mapping row therefore has a **Convert Value** setting:

| Transform | Use for | Example |
|-----------|---------|---------|
| `none` (default) | Everything else. Copies the ERPNext value unchanged. | `item_name` → `title` |
| `strip_html` | A plain `text`/`textarea` target fed by a Frappe rich-text field. ERPNext returns those as HTML, so a verbatim copy stores markup in a plain-text field. | Item `description` `<div><p>A timeless classic…</p></div>` → `description` `A timeless classic…` |
| `slugify` | A required `slug` field with no ERPNext counterpart. | Item Group `name` "Exotic Signature Mixes" → `slug` `exotic-signature-mixes` |
| `link` | A `relationship` field. **Prefer this.** Pick only the Payload field — the collection comes from the field's `relationTo` and the match field from that collection's `admin.useAsTitle`. | Item `item_group` "Cocktails" → `category` → id of the `catalogue-categories` doc named "Cocktails" |
| `lookup` | The manual form of `link`: name the collection and field yourself. For polymorphic relationships, or to match on a field other than the title. | as above, with **Look Up In Collection** and **Match Against Field** typed in |

### Why `link` exists

ERPNext and Payload disagree about what a foreign key is. Frappe has no numeric IDs — a
document's primary key *is* its docname — so a Link field stores `"Cocktails"`. Payload
stores an integer row ID and keeps the name in a separate column. Copying one into the
other is always invalid, so the value has to be resolved at sync time.

Both settings a resolution needs are already in Payload's config: `relationTo` on the
relationship field, and `useAsTitle` on the collection it points at. `link` reads them.
`lookup` asks an operator to retype them, which is how a rule ends up matching against a
relationship field — Payload coerces the string to an ID, producing `NaN`, and Postgres
rejects the query for every record in the backfill.

`link` refuses rather than guesses when the config is ambiguous or unusable: a
polymorphic `relationTo`, a target that is not a relationship, a collection with no
`useAsTitle`, or a `useAsTitle` that resolves to `id` or any non-text field. Each names
the rule and field in the log.

### When the target does not exist yet

By default an unresolved link leaves the field unset, so a required relationship fails
the record. That makes rule ORDER load-bearing: on a fresh site the Item Group rule has
to be saved before the Item rule, and an Item webhook arriving before its Item Group has
ever synced fails permanently.

Tick **Create it if missing** on the row to close that. The target is created from the
ERPNext value — Frappe's Link field guarantees it exists upstream, so its absence in
Payload is a gap in what has been synced, not bad data. Only derivable fields are
filled: the matched field, a required `slug`, the site, and the site's organization.
Anything else the collection requires is left for Payload to reject, and the error names
it so you can add a Constant Value.

It is off by default because creating records nobody asked for is how a catalogue ends
up holding ERPNext scaffolding such as "All Item Groups" and "Raw Material".

Lookups are scoped to the rule's own site whenever the looked-up collection has a `site` field, so one tenant's records can never link to another tenant's documents. A lookup that matches nothing leaves the field unset and logs a warning rather than writing a bad reference — if the field is required, the record then fails validation and is counted in `failed`.

Transforms also apply to the upsert key: if the key row is `name → slug` with `slugify`, matching is done on the slug, because that is what is stored.

### Sync timestamp

**Sync Timestamp — Payload Field** (⚙️ Advanced) names a date field stamped on every successful upsert, **updates included**. This is when this system last pulled the record, which is deliberately different from ERPNext's own `modified` date — map that as a normal field if you want it too. Stamping on update is the point: an already-existing document is exactly where you need to see that the ERPNext link is live.

### Reading backfill results

`lastBackfillStats` distinguishes two outcomes that used to share one counter:

- **`skipped`** — nothing was attempted: the rule has no upsert key, or the record had no value for it.
- **`failed`** — a write was attempted and rejected, with up to five distinct reasons in `errors`. A required target field the mapping does not supply is the usual cause.

A rule that cannot write a single record reports `failed`, not `skipped`.

Use the **`/api/erpnext-sync?site=<site-slug>`** endpoint as the webhook target in ERPNext/Frappe. The endpoint verifies the webhook signature using the configured `webhookSecret` on the `erpnext-config` document — a site can have multiple active rules (different DocTypes, or multiple rules for the same DocType), all matching rules for the incoming DocType are applied.

---

## Workflow step

The plugin adds the step **Trigger ERP Action** (`trigger_erp`) to the workflow form.

| Field | Meaning |
|-------|---------|
| **DocType** | The ERPNext DocType. The list is read from the ERPNext of the site, a page at a time, and can be searched. |
| **Action** | `Read / Search (GET)`, `Create (POST)`, `Update (PUT)` or `Delete (DELETE)`. |
| **Result Key** | The prefix of the values the step makes (`erp` gives `{{erp_name}}` and `{{erp_result}}`). Use a different prefix for each step. |
| **Field Mappings** | The ERPNext field and the value to put in it. The field list comes from the DocType. The value is a field of the document, a variable of an earlier step, or typed text. |
| **Unique by** | For Create. The ERPNext field that finds an existing record first, so a repeated run makes no second record. |

### Field mapping rules

- **GET**: use `filters` and `fields` as the field names. For example, `filters` is `[["phone", "=", "{{doc.phone}}"]]` and `fields` is `["name", "customer_name", "status"]`.
- **POST and PUT**: use the ERPNext field name and a value or variable. For example, `customer_name` is `{{doc.fullName}}`.
- **Add a note**: a PUT step with the rows `doc_name` (the document) and `add_note` (the text) adds one row to the Notes table of the document. The text is plain text. It is escaped, and its line breaks stay. A repeat of the same run, within ten minutes, adds no second note.

---

---

## Converted Leads

The platform reports a converted ERPNext Lead to the site's Google Analytics (`close_convert_lead`). This plugin hears the conversion, tells the platform (`conversions.leadConverted`) and raises the event `erpnext.lead.converted`. It needs no sync rule.

ERPNext 15 marks a Lead Converted with a direct database write when a Customer is made from it. That write runs no hook, so a webhook on the Lead does not hear it. The Customer is saved normally and names the Lead (`lead_name`), so the signal is a Customer webhook.

The panel on the connection makes this webhook for you (the button **Set up the ERPNext webhooks**). It is one webhook per site in ERPNext:

| Field | Value |
|---|---|
| DocType | Customer |
| Doc Event | After Insert (not On Update, which repeats at every later save) |
| Condition | `doc.lead_name` |
| Request URL | the connection's **Webhook address**: `<CMS>/api/erpnext-sync?site=<slug>` |
| Request Structure | JSON, with `name`, `lead_name`, `email_id`, `mobile_no` |
| Enable Security | on, with the connection's webhook secret |

The panel finds a webhook made by hand (a Customer webhook with the site's address) and brings it up to date. It does not make a second one.

When a delivery names a Lead, the plugin reads the Lead from ERPNext and raises `erpnext.lead.converted` through the platform, with the Lead's email addresses and phone numbers. A Lead set to Converted by hand is heard too, when a Lead webhook (On Update) also posts to the address. The host reports a person once, so a second delivery does no harm.

---

## Security

- **HTTPS in production.** The plugin refuses an `http` address when `NODE_ENV` is `production`.
- **Addresses.** The platform refuses private, loopback and link-local addresses, and judges the address at the moment of connecting.
- **Keys at rest.** The API key, the secret, the OAuth tokens and the webhook secret are encrypted under the key of the site.
- **Webhooks.** `/api/erpnext-sync` checks the HMAC-SHA256 signature of the body. It refuses a body that is too large.
- **Sites apart.** A person reaches only the connections, rules and lists of the sites they may reach. The collection picker of a rule shows only the collections in the person's own menu.
- **Roles.** Only a `super-admin` or an `admin` uses the lists and the Connect panel. The Connect button allows five requests a minute.
- **Rules.** A sync rule refuses to write into accounts, into collections that have no site, and into the collections of Payload.
- **Workflows.** The three collections of the plugin are closed to workflows.

---

## Webhooks and the ten-minute check

A change in ERPNext reaches the site in two ways. The check is the one that cannot be missed. The webhooks are the quick one.

**Webhooks.** The panel in the right-hand column of a sync rule and of the connection creates the webhooks in ERPNext. Each rule has its own: one for a save, one for a delete (none when the rule only updates), and for a submittable DocType one for a cancel and one for a change after submit. The rule's filters become the webhook's condition. A rule with a filter that ERPNext cannot apply gets no webhook, and the webhooks made for it earlier are switched off. The panel on the connection also makes the webhook for a converted Lead (see Converted Leads). The panel shows, from ERPNext itself, which webhooks exist. The plugin makes the secret that signs them, keeps it on the connection, and never shows it.

Each webhook posts to `/api/erpnext-rule-sync?site=<slug>&rule=<id>`. The delivery is applied to that rule only. A rule that only updates (a shop's orders, the platform's customers) finds the record by the rule's key, moves its status through the rule's status mappings, and creates nothing. An older delivery never overwrites a newer one: the row is locked while the delivery is compared with the newest one applied.

**The check.** Every ten minutes the job `erpSyncCheck` pulls what changed in ERPNext since the last clean check, for each active rule. The first pull of a rule that would cover more than 20 records is held until someone runs the rule's backfill. The job also counts the orders that did not reach ERPNext in 15 minutes (it asks the shop, when one is installed). The results are in the list ERPNext Sync Checks, one row for each rule and one for orders.

## Dead letters

A forward to ERPNext that failed for good is kept in `erpnext-dead-letters`. It holds the site, the address, the DocType, the request, the error and its kind, the HTTP status, and the number of retries.

An admin tries the letters again with `POST /api/retry-dead-letters`. A site's admin must name a site with `?site=<slug>`.

---

## Endpoints

| Method | Path | Meaning |
|--------|------|---------|
| `POST` | `/api/erpnext-sync?site=<slug>` | The webhook from ERPNext. It checks `X-Frappe-Webhook-Signature` (base64) or `X-ERPNext-Signature` (hex). Then it applies each active sync rule for the DocType. |
| `POST` | `/api/erpnext-rule-sync?site=<slug>&rule=<id>` | The webhook of one sync rule. Same signature checks. It applies the delivery to that rule only. |
| `POST` | `/api/retry-dead-letters` | Tries the dead letters again. Admins only. |
| `POST` | `/api/erpnext/link-customer/:id` | Internal. It asks the shop to save the ERPNext Customer id on a customer. It answers 404 when no shop is installed. |

The lists, the Connect panel, the webhook panel and their buttons are actions of the plugin. The platform draws them and checks the role and the site before each call.

---

## What the plugin offers

The platform and other plugins ask for these as capabilities. The types are in `opscms-erpnext-plugin/capabilities`.

| Name | Meaning |
|------|---------|
| `erp.connectionOn` | Whether a site has a connection that is switched on. |
| `erp.companyCurrency` | The company of the connection and its currency. |
| `erp.getCredentials` | The credentials of a site, with the secrets readable. |
| `erp.authHeaders` | The headers for a request to ERPNext. |
| `erp.upsertRecord`, `erp.deleteRecord`, `erp.backfillRule` | The sync of one record, of one deletion, and of every record of a rule. |
| `erp.fetchFields`, `erp.upsertKeyMapping` | What a rule reads from ERPNext, and which row is its key. |
| `erp.verifyWebhookSignature` | The check of a webhook signature. |

The plugin also asks for `commerce.linkErpCustomer`, when a shop is installed.

---

## Develop

```bash
npm install
npm run typecheck
npm test
npm run build
```

`npm run build` writes `dist/plugin.js`, the file the platform installs, and the types of the capabilities. The plugin builds and tests with `opscms-sdk` alone. The tests use a stand-in for the platform (`tests/support/fakePlatform.ts`).

Set `ERPNEXT_ALLOW_PRIVATE_URLS=true` to point the plugin at an ERPNext on your own machine. The plugin ignores it in production.

---

## License

MIT
