# Lighthouse firms

**Date:** 2026-12-31
**Status:** Implemented on `hill/lighthouse-firms` (draft, not deployed)
**Why:** Lighthouse, Hill's product for broker firms, sends agreements to Hill Sign for signature through one service
(hillos `signing-service`). Each firm needs to be walled off from every other and from Hill's own teams. The
design is hillos `docs/superpowers/specs/2026-12-15-signing-on-hillsign-design.md`, sections R1, R5, G1, G2 and G6.

## What changes

1. **A firm is its own organisation, team and machine user.** `POST /api/hill/v1/teams` (instance tokens only)
   makes them, the team's webhook with a required secret, and one team API token, returned once. It is idempotent on
   the firm's id: each part is found by a key derived from it (`lh-<firmId>` for the organisation and team URL, a
   machine email for the user) before it is made, so a run that stopped halfway finishes on the next. The machine user
   has no password and no personal organisation. Settings and webhook reads under `/api/hill/v1/teams/:teamId/...`
   answer only for a firm's team.
2. **The firm boundary (R1).** A firm's token reaches only its own team's envelopes, and no other team reaches a
   firm's envelopes through upstream's owner or team-email branches. Applied in `getEnvelopeWhereInput` (so every
   route that uses it: get, cancel, delete, resend, recipient update, the downloads) and in the envelope list's
   team-email branches.
3. **The last signature wins (R5).** On a firm's envelope, cancel and delete take the envelope lock and are refused
   once every signer has signed; the seal refuses an envelope cancelled first. Signing already takes the same lock.
4. **Webhooks (G1).** A firm's events go to its own team webhooks only, never an organisation or instance webhook, and
   carry no recipient signing tokens (the field stays, empty).

## Keeping upstream merges cheap, and Hill's own teams unchanged

- One new table, `HillLighthouseFirm`, with no relations, so no upstream model changes.
- All logic in `packages/lib/server-only/hill/` and `apps/remix/server/api/hill/`.
- Upstream files gain one call each, marked `Hill fork:`: `get-envelope-by-id.ts`, `find-envelopes.ts`,
  `cancel-document.ts`, `delete-document.ts`, `seal-document.handler.ts`, `trigger-webhook.ts`, `router.ts`, and for the changes below the placeholder call sites,
  `complete.tsx`, the signing email, resend, signing-page and token readers, `verify-embedding-presign-token.ts`, the
  embed layout, file reads and envelope update.
- **Every hook is a no-op for a team that isn't in `HillLighthouseFirm`.** Hill's own teams are never in it, so they
  keep upstream's behaviour exactly. Nothing is switched on by an environment variable or a default.

## Broker sender, field editor, logo and field sizes

Five more changes for firms. Each is a no-op for a team that isn't in `HillLighthouseFirm`.

1. **Bigger auto-placed fields.** A `{{signature, r1}}` marker is a few words wide, so a field sized to it printed a
   signature tiny and cut a name short. `convertPlaceholdersToFieldInputs` takes an optional resolver of minimum sizes
   and grows each field to it, then moves it back onto the page. Only the three placeholder call sites pass one, and
   only for a firm's team. Minimums, as a share of the page (on Letter, 612 x 792 pt): signature, free signature and
   initials 25% x 5% (153 x 40 pt); name, email and text 25% x 2.5% (153 x 20 pt); date 15% x 2.5% (92 x 20 pt). Other
   types are left at the marker's size. In `hill/firm-field-sizes.ts`.
2. **No "Claim account" after signing.** The completion page's `canSignUp` is also false for a firm's envelope.
3. **The broker is the sender.** The firm's machine user owns every envelope, so the invitation read "<firm>
   (Lighthouse)". A new table `HillEnvelopeSender` (`envelopeId`, `name`, `email`, no relations) holds the broker, set
   by `PUT /api/hill/v1/team/envelopes/:envelopeId/sender` with the firm's **team** API token, while the envelope is a
   draft. The signing invitation, the resend, the signing page's sender and the v1 signing page read it, for a firm's
   envelope only, so the email says "Jane Smith on behalf of <firm>". Reminders and the completed-document email never
   name a sender. Team-token routes live in `apps/remix/server/api/hill/hill-team.ts`, mounted before the
   instance-token router with their own auth: a team token of a firm, nothing else.
4. **Field editor, one envelope, ten minutes.** `POST /api/hill/v1/team/authoring-sessions` with `{ envelopeId }`
   mints an embed presign token from the request's own team token (its hash is the HMAC secret, so nothing is stored),
   scoped to `envelopeId:<id>`, and answers the edit page's path. Upstream only checks a token's scope where a call
   site passes `scope`; every other one accepted a scoped token for anything its team holds. For a firm's team,
   `verifyEmbeddingPresignToken` now refuses a scoped token unless the call site acts on that envelope (create, upload
   and the authoring create page name nothing, so they refuse; the authoring layout and the three file reads pass
   `hillScope`). A team that isn't a firm is untouched. A save from a scoped firm session may only create, move, resize or delete
   fields. It is an allow-list (`hill/embed-scope-rules.ts`): the payload is compared with the stored envelope, and any
   difference in the items, recipients (including signing order and action auth), title, external id, visibility,
   folder, access or action auth, contents, attachments or any `meta` key is refused with 400, as is any upload or a
   non-draft envelope, and any new or changed field whose meta is read-only with a value filled in (a way to print
   new wording). The editor echoes unchanged values back, so an unchanged value passes. The features arrive in the URL
   hash and can be edited, which is why the server holds the line. Separately, `completeDocumentWithToken` ignores
   next-signer dictation for a firm's envelope (one line), so `allowDictateNextSigner` can't let a signer rewrite the
   next recipient through any door. Nothing in the embed update can distribute.
   The organisation claim flag `embedAuthoring` is only read when minting through
   tRPC; this route doesn't, and the edit page doesn't read it, so firm provisioning sets nothing.
5. **Firm logo.** `PUT /api/hill/v1/teams/:teamId/branding` with `{ logoPngBase64 }` (PNG, at most 256 KB decoded,
   magic bytes checked) stores the logo as the team's `brandingLogo` and turns `brandingEnabled` on; `null` clears it
   and turns branding off so the Hill wordmark shows. `GET` on the same path answers `{ hasLogo }`. The email header
   and the signing page header already read team branding, so no template changes.

## Hardening after review

- **No signing tokens in the editor.** `getEditorEnvelopeById` blanks every recipient's `token` for a firm's envelope,
  so the rep's browser (the embed page's loader data) never holds a client's signing link. Other teams unchanged.
- **Ids compared as sets.** A field editor save's items, recipients, contents and attachments must carry exactly the
  stored ids, each once; `[a, a]` against `[a, b]` is refused, a reorder passes.
- **Team-email branches held to the firm boundary.** `find-documents.ts`, `get-stats.ts` and `get-envelopes-by-ids.ts`
  now apply the same boundary as `find-envelopes.ts`: a firm's envelope reaches no other team through a team email,
  whether that address received it or belongs to its sender. Listing and stats add one AND condition to the base
  query, and only for a team that has a team email.
- **Owner emails off.** Provisioning turns `recipientSigned`, `ownerDocumentCompleted`, `ownerRecipientExpired` and
  `ownerDocumentCreated` off on the firm's organisation and team, on every run, so a firm set up earlier gets it when
  provisioned again. The machine user has no inbox, and the owner's completed email is awaited ahead of the signers'.
- **Machine user not adopted.** With a recorded firm the machine user is the one it names. Otherwise an existing user
  with the machine address is refused unless it has no password, accounts or passkeys and belongs to no organisation
  but the firm's.
- **Sender write under the envelope lock**, so it can't race a send.

## Tests

- Vitest, pure rules: `packages/lib/server-only/hill/*.test.ts` (firm boundary, field sizes, embed scope, logo).
- Playwright API, real server and database: `packages/app-tests/e2e/api/v2/hill-lighthouse-firms.spec.ts`. Each test
  sets a firm's team beside an ordinary team, so it proves the new rule and the unchanged behaviour in one run.

## Not in this change

- The per-team email from-name and "sent via Lighthouse" sentence, and hiding the product name in a firm's pages
  (hillos spec, decision 22). Waiting on wording.
- A unique `(teamId, externalId)` with an exact lookup (R6). hillos creates safely without it.
- A presign token still works for a firm's own unscoped use: one minted by the firm's API token holder without a scope.
  They already hold the team token, so it grants nothing.
