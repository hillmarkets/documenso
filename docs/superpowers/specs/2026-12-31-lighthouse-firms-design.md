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
  `cancel-document.ts`, `delete-document.ts`, `seal-document.handler.ts`, `trigger-webhook.ts`, `router.ts`.
- **Every hook is a no-op for a team that isn't in `HillLighthouseFirm`.** Hill's own teams are never in it, so they
  keep upstream's behaviour exactly. Nothing is switched on by an environment variable or a default.

## Tests

- Vitest, pure rules: `packages/lib/server-only/hill/firm-boundary.test.ts`.
- Playwright API, real server and database: `packages/app-tests/e2e/api/v2/hill-lighthouse-firms.spec.ts`. Each test
  sets a firm's team beside an ordinary team, so it proves the new rule and the unchanged behaviour in one run.

## Not in this change

- The per-team email from-name and "sent via Lighthouse" sentence, and hiding the product name in a firm's pages
  (hillos spec, decision 22). Waiting on wording.
- A unique `(teamId, externalId)` with an exact lookup (R6). hillos creates safely without it.
- Turning on embedded field authoring for firms. Waiting on a product decision.
