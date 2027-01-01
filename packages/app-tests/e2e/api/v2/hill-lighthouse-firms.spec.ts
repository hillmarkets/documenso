import { randomBytes } from 'node:crypto';

import { NEXT_PUBLIC_WEBAPP_URL } from '@documenso/lib/constants/app';
import { createEmbeddingPresignToken } from '@documenso/lib/server-only/embedding-presign/create-embedding-presign-token';
import { verifyEmbeddingPresignToken } from '@documenso/lib/server-only/embedding-presign/verify-embedding-presign-token';
import { getEditorEnvelopeById } from '@documenso/lib/server-only/envelope/get-editor-envelope-by-id';
import { getHillEnvelopeSender } from '@documenso/lib/server-only/hill/envelope-sender';
import { assertHillSealAllowed } from '@documenso/lib/server-only/hill/lighthouse-firms';
import { hillFirmMachineEmail, provisionHillFirm } from '@documenso/lib/server-only/hill/provision-firm';
import { createApiToken } from '@documenso/lib/server-only/public-api/create-api-token';
import { createInstanceApiToken } from '@documenso/lib/server-only/public-api/create-scoped-api-token';
import { createWebhook } from '@documenso/lib/server-only/webhooks/create-webhook';
import { createInstanceWebhook } from '@documenso/lib/server-only/webhooks/scoped/scoped-webhooks';
import { triggerWebhook } from '@documenso/lib/server-only/webhooks/trigger/trigger-webhook';
import { ZDocumentEmailSettingsSchema } from '@documenso/lib/types/document-email';
import { prisma } from '@documenso/prisma';
import { seedDraftDocument, seedPendingDocument } from '@documenso/prisma/seed/documents';
import { seedTeam } from '@documenso/prisma/seed/teams';
import { seedUser } from '@documenso/prisma/seed/users';
import { type APIRequestContext, expect, test } from '@playwright/test';
import { DocumentStatus, SigningStatus, WebhookScope, WebhookTriggerEvents } from '@prisma/client';
import { nanoid } from 'nanoid';

import { apiSignin } from '../../fixtures/authentication';

/**
 * Hill fork: Lighthouse firms (signing spec R1, R5, G1, G2, G6). Each test pairs a firm's team with an ordinary team
 * in the same setup, so it proves both the new rule and that an ordinary team (all of HillOS's) behaves as before.
 */

const WEBAPP_BASE_URL = NEXT_PUBLIC_WEBAPP_URL();
const V2 = `${WEBAPP_BASE_URL}/api/v2`;
const HILL = `${WEBAPP_BASE_URL}/api/hill/v1`;

test.describe.configure({
  mode: 'parallel',
});

const secret = () => randomBytes(32).toString('base64url');
const firmId = () =>
  `t-${nanoid(10)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, 'x')}`;
const auth = (token: string) => ({
  Authorization: `Bearer ${token}`,
});

const provisionFirm = async (name = 'Test firm') => {
  const id = firmId();
  const firm = await provisionHillFirm({
    firmId: id,
    firmName: name,
    webhookUrl: `https://example.com/hooks/hillsign/${id}`,
    webhookSecret: secret(),
  });

  return {
    id,
    ...firm,
    apiToken: firm.apiToken as string,
  };
};

const getEnvelope = (request: APIRequestContext, token: string, envelopeId: string) =>
  request.get(`${V2}/envelope/${envelopeId}`, {
    headers: auth(token),
  });

test.describe('Provisioning', () => {
  test('an instance token sets a firm up once; a second run issues no new token; nothing else may call it', async ({
    request,
  }) => {
    const { user: admin } = await seedUser({ isAdmin: true });
    const { owner, team } = await seedTeam();
    const instanceToken = (await createInstanceApiToken({ userId: admin.id, tokenName: 'i', expiresIn: null })).token;
    const teamToken = (await createApiToken({ userId: owner.id, teamId: team.id, tokenName: 't', expiresIn: null }))
      .token;

    const id = firmId();
    const body = {
      orgId: id,
      firmName: 'Northgate Partners',
      webhookUrl: `https://example.com/hooks/hillsign/${id}`,
      webhookSecret: secret(),
    };

    expect((await request.post(`${HILL}/teams`, { data: body })).status()).toBe(401);
    expect((await request.post(`${HILL}/teams`, { headers: auth(teamToken), data: body })).status()).toBe(403);
    expect(
      (
        await request.post(`${HILL}/teams`, {
          headers: auth(instanceToken),
          data: {
            ...body,
            webhookSecret: 'short',
          },
        })
      ).status(),
    ).toBe(400);

    const first = await request.post(`${HILL}/teams`, { headers: auth(instanceToken), data: body });
    expect(first.status()).toBe(200);
    const created = await first.json();
    expect(created.apiToken).toMatch(/^api_/);

    const again = await (await request.post(`${HILL}/teams`, { headers: auth(instanceToken), data: body })).json();
    expect(again).toEqual({
      ...created,
      apiToken: null,
    });

    // Its own organisation, team and machine user, and nobody else in them.
    const organisation = await prisma.organisation.findUniqueOrThrow({
      where: {
        id: created.organisationId,
      },
      include: {
        members: true,
      },
    });
    expect(organisation.ownerUserId).toBe(created.machineUserId);
    expect(organisation.members.map((member) => member.userId)).toEqual([created.machineUserId]);
    expect(
      await prisma.apiToken.count({
        where: {
          teamId: created.teamId,
        },
      }),
    ).toBe(1);

    // Settings (G6), and the checks provisioning reads back (G1, G2).
    const settings = {
      includeSigningCertificate: true,
      includeAuditLog: true,
      envelopeExpirationDays: 30,
      reminderDays: 3,
    };
    expect(
      (
        await request.put(`${HILL}/teams/${created.teamId}/settings`, {
          headers: auth(instanceToken),
          data: settings,
        })
      ).status(),
    ).toBe(200);
    expect(
      await (await request.get(`${HILL}/teams/${created.teamId}/settings`, { headers: auth(instanceToken) })).json(),
    ).toEqual({
      includeSigningCertificate: true,
      includeAuditLog: true,
    });

    const hooks = await (
      await request.get(`${HILL}/teams/${created.teamId}/webhooks`, { headers: auth(instanceToken) })
    ).json();
    expect(hooks).toEqual([
      {
        id: expect.any(String),
        url: body.webhookUrl,
        hasSecret: true,
      },
    ]);
    expect(
      await (
        await request.get(`${HILL}/organisations/${created.organisationId}/webhooks`, { headers: auth(instanceToken) })
      ).json(),
    ).toEqual([]);

    // Never one of Hill's own teams.
    expect(
      (
        await request.put(`${HILL}/teams/${team.id}/settings`, {
          headers: auth(instanceToken),
          data: settings,
        })
      ).status(),
    ).toBe(404);
  });
});

test.describe('Firm boundary (R1)', () => {
  test("another firm's token reaches none of a firm's envelope routes", async ({ request }) => {
    const firmA = await provisionFirm('Firm A');
    const firmB = await provisionFirm('Firm B');
    const machineA = await prisma.user.findUniqueOrThrow({
      where: {
        id: firmA.machineUserId,
      },
    });

    const envelope = await seedPendingDocument(machineA, firmA.teamId, ['signer@example.com']);

    expect((await getEnvelope(request, firmA.apiToken, envelope.id)).status()).toBe(200);
    expect((await getEnvelope(request, firmB.apiToken, envelope.id)).status()).toBe(404);

    for (const path of [
      `/envelope/${envelope.id}/certificate/download`,
      `/envelope/${envelope.id}/audit-log/download`,
    ]) {
      expect((await request.get(`${V2}${path}`, { headers: auth(firmB.apiToken) })).ok()).toBe(false);
    }

    for (const [path, data] of [
      ['/envelope/cancel', { envelopeId: envelope.id }],
      ['/envelope/redistribute', { envelopeId: envelope.id, recipients: [] }],
      ['/envelope/delete', { envelopeId: envelope.id }],
    ] as const) {
      expect((await request.post(`${V2}${path}`, { headers: auth(firmB.apiToken), data })).ok()).toBe(false);
    }

    const after = await prisma.envelope.findUniqueOrThrow({
      where: {
        id: envelope.id,
      },
    });
    expect(after.status).toBe(DocumentStatus.PENDING);
  });

  test("a user's token from another team reaches an envelope they own only when it isn't a firm's", async ({
    request,
  }) => {
    // One person in two teams: Hill's own team, and a team they once helped. Upstream lets their token for Hill's
    // team reach an envelope they own in the other team (the owner branch). Kept for an ordinary team; closed for a
    // firm's.
    const { owner: person, team: hillTeam } = await seedTeam();
    const token = (await createApiToken({ userId: person.id, teamId: hillTeam.id, tokenName: 'h', expiresIn: null }))
      .token;

    const { team: ordinaryTeam } = await seedTeam();
    const ordinaryEnvelope = await seedPendingDocument(person, ordinaryTeam.id, ['signer@example.com']);

    const firm = await provisionFirm('Firm C');
    const firmEnvelope = await seedPendingDocument(person, firm.teamId, ['signer@example.com']);

    expect((await getEnvelope(request, token, ordinaryEnvelope.id)).status()).toBe(200);
    expect((await getEnvelope(request, token, firmEnvelope.id)).status()).toBe(404);
  });
});

test.describe('Void and seal (R5)', () => {
  const signEveryone = async (envelopeId: string) =>
    prisma.recipient.updateMany({
      where: {
        envelopeId,
      },
      data: {
        signingStatus: SigningStatus.SIGNED,
      },
    });

  test("once everyone has signed, a firm's envelope can't be cancelled; an ordinary team's still can", async ({
    request,
  }) => {
    const firm = await provisionFirm('Firm D');
    const machine = await prisma.user.findUniqueOrThrow({
      where: {
        id: firm.machineUserId,
      },
    });
    const firmEnvelope = await seedPendingDocument(machine, firm.teamId, ['a@example.com', 'b@example.com']);

    const { owner, team } = await seedTeam();
    const teamToken = (await createApiToken({ userId: owner.id, teamId: team.id, tokenName: 't', expiresIn: null }))
      .token;
    const ordinaryEnvelope = await seedPendingDocument(owner, team.id, ['a@example.com', 'b@example.com']);

    await signEveryone(firmEnvelope.id);
    await signEveryone(ordinaryEnvelope.id);

    const refused = await request.post(`${V2}/envelope/cancel`, {
      headers: auth(firm.apiToken),
      data: {
        envelopeId: firmEnvelope.id,
      },
    });
    expect(refused.ok()).toBe(false);
    expect(await refused.text()).toContain('Everyone has signed');

    const allowed = await request.post(`${V2}/envelope/cancel`, {
      headers: auth(teamToken),
      data: {
        envelopeId: ordinaryEnvelope.id,
      },
    });
    expect(allowed.status()).toBe(200);

    const statuses = await prisma.envelope.findMany({
      where: {
        id: {
          in: [firmEnvelope.id, ordinaryEnvelope.id],
        },
      },
      select: {
        id: true,
        status: true,
      },
    });
    expect(Object.fromEntries(statuses.map((s) => [s.id, s.status]))).toEqual({
      [firmEnvelope.id]: DocumentStatus.PENDING,
      [ordinaryEnvelope.id]: DocumentStatus.CANCELLED,
    });
  });

  test('a partly signed firm envelope can still be cancelled', async ({ request }) => {
    const firm = await provisionFirm('Firm E');
    const machine = await prisma.user.findUniqueOrThrow({
      where: {
        id: firm.machineUserId,
      },
    });
    const envelope = await seedPendingDocument(machine, firm.teamId, ['a@example.com', 'b@example.com']);

    const response = await request.post(`${V2}/envelope/cancel`, {
      headers: auth(firm.apiToken),
      data: {
        envelopeId: envelope.id,
      },
    });
    expect(response.status()).toBe(200);
  });

  test("the seal refuses a firm's cancelled envelope, and leaves an ordinary team's alone", async () => {
    const firm = await provisionFirm('Firm F');
    const machine = await prisma.user.findUniqueOrThrow({
      where: {
        id: firm.machineUserId,
      },
    });
    const firmEnvelope = await seedPendingDocument(machine, firm.teamId, ['a@example.com']);
    const { owner, team } = await seedTeam();
    const ordinaryEnvelope = await seedPendingDocument(owner, team.id, ['a@example.com']);

    await prisma.envelope.updateMany({
      where: {
        id: {
          in: [firmEnvelope.id, ordinaryEnvelope.id],
        },
      },
      data: {
        status: DocumentStatus.CANCELLED,
      },
    });

    await expect(
      prisma.$transaction(async (tx) => assertHillSealAllowed(tx, firmEnvelope.id, firm.teamId)),
    ).rejects.toThrow('cancelled before it could be sealed');
    await expect(
      prisma.$transaction(async (tx) => assertHillSealAllowed(tx, ordinaryEnvelope.id, team.id)),
    ).resolves.toBeUndefined();
  });
});

test.describe('Webhooks (G1)', () => {
  test("a firm's events reach only its own team webhook, without signing tokens; an ordinary team's are unchanged", async () => {
    const { user: admin } = await seedUser({ isAdmin: true });
    const instanceHook = await createInstanceWebhook({
      webhookUrl: 'https://example.com/instance',
      eventTriggers: [WebhookTriggerEvents.DOCUMENT_SENT],
      secret: null,
      enabled: true,
      userId: admin.id,
    });

    const firm = await provisionFirm('Firm G');
    const firmHook = await prisma.webhook.findFirstOrThrow({
      where: {
        scope: WebhookScope.TEAM,
        teamId: firm.teamId,
      },
    });

    const { owner, team } = await seedTeam();
    const teamHook = await createWebhook({
      webhookUrl: 'https://example.com/team',
      eventTriggers: [WebhookTriggerEvents.DOCUMENT_SENT],
      secret: null,
      enabled: true,
      userId: owner.id,
      teamId: team.id,
    });

    const payload = (teamId: number) => ({
      teamId,
      recipients: [
        {
          id: 1,
          email: 'a@example.com',
          token: `signing-token-${teamId}`,
        },
      ],
    });

    await triggerWebhook({
      event: WebhookTriggerEvents.DOCUMENT_SENT,
      data: payload(firm.teamId),
      teamId: firm.teamId,
    });
    await triggerWebhook({ event: WebhookTriggerEvents.DOCUMENT_SENT, data: payload(team.id), teamId: team.id });

    const jobs = await prisma.backgroundJob.findMany({
      where: {
        jobId: 'internal.execute-webhook',
      },
      orderBy: {
        id: 'desc',
      },
      take: 50,
    });
    const deliveries = jobs
      .map((job) => job.payload as { webhookId: string; teamId: number; data: { recipients: { token: string }[] } })
      .filter((p) => [instanceHook.id, firmHook.id, teamHook.id].includes(p.webhookId));

    const firmDeliveries = deliveries.filter((d) => d.teamId === firm.teamId);
    expect(firmDeliveries.map((d) => d.webhookId)).toEqual([firmHook.id]);
    expect(firmDeliveries[0].data.recipients[0].token).toBe('');

    const ordinaryDeliveries = deliveries.filter((d) => d.teamId === team.id);
    expect(ordinaryDeliveries.map((d) => d.webhookId).sort()).toEqual([instanceHook.id, teamHook.id].sort());
    expect(ordinaryDeliveries.every((d) => d.data.recipients[0].token === `signing-token-${team.id}`)).toBe(true);
  });
});

const machineUserOf = (machineUserId: number) =>
  prisma.user.findUniqueOrThrow({
    where: {
      id: machineUserId,
    },
  });

test.describe('Broker as the sender', () => {
  test("a firm's token names the broker on its own draft only; an ordinary team's envelope never shows one", async ({
    request,
  }) => {
    const { user: admin } = await seedUser({ isAdmin: true });
    const instanceToken = (await createInstanceApiToken({ userId: admin.id, tokenName: 'i', expiresIn: null })).token;
    const { owner, team } = await seedTeam();
    const teamToken = (await createApiToken({ userId: owner.id, teamId: team.id, tokenName: 't', expiresIn: null }))
      .token;

    const firm = await provisionFirm('Sender firm');
    const otherFirm = await provisionFirm('Other sender firm');
    const machine = await machineUserOf(firm.machineUserId);

    const draft = await seedDraftDocument(machine, firm.teamId, ['signer@example.com'], { internalVersion: 2 });
    const pending = await seedPendingDocument(machine, firm.teamId, ['signer@example.com']);
    const sender = { name: 'Jane Smith', email: 'jane@broker.example.com' };
    const put = (token: string, envelopeId: string, data: unknown) =>
      request.put(`${HILL}/team/envelopes/${envelopeId}/sender`, { headers: auth(token), data });

    expect((await request.put(`${HILL}/team/envelopes/${draft.id}/sender`, { data: sender })).status()).toBe(401);
    expect((await put(instanceToken, draft.id, sender)).status()).toBe(403);
    expect((await put(teamToken, draft.id, sender)).status()).toBe(403);
    expect((await put(otherFirm.apiToken, draft.id, sender)).status()).toBe(404);
    expect((await put(firm.apiToken, draft.id, { name: 'Jane', email: 'not-an-email' })).status()).toBe(400);
    expect((await put(firm.apiToken, draft.id, { name: '', email: sender.email })).status()).toBe(400);
    expect((await put(firm.apiToken, pending.id, sender)).status()).toBe(400);

    expect(await getHillEnvelopeSender(draft)).toBeNull();
    expect((await put(firm.apiToken, draft.id, sender)).status()).toBe(200);
    expect(await getHillEnvelopeSender(draft)).toEqual(sender);

    const renamed = { name: 'Jane Q. Smith', email: sender.email };
    expect((await put(firm.apiToken, draft.id, renamed)).status()).toBe(200);
    expect(await getHillEnvelopeSender(draft)).toEqual(renamed);

    // A row on an ordinary team's envelope is never read: the sender stays the user who sent it.
    const ordinary = await seedDraftDocument(owner, team.id, ['signer@example.com']);
    await prisma.hillEnvelopeSender.create({
      data: {
        envelopeId: ordinary.id,
        ...sender,
      },
    });
    expect(await getHillEnvelopeSender(ordinary)).toBeNull();
  });
});

test.describe('Field editor session', () => {
  test('a firm gets ten minutes on one draft, and the token opens that envelope and nothing else', async ({
    request,
  }) => {
    const { owner, team } = await seedTeam();
    const teamToken = (await createApiToken({ userId: owner.id, teamId: team.id, tokenName: 't', expiresIn: null }))
      .token;

    const firm = await provisionFirm('Editor firm');
    const otherFirm = await provisionFirm('Other editor firm');
    const machine = await machineUserOf(firm.machineUserId);

    const draft = await seedDraftDocument(machine, firm.teamId, ['signer@example.com'], { internalVersion: 2 });
    const second = await seedDraftDocument(machine, firm.teamId, ['signer@example.com'], { internalVersion: 2 });
    const legacy = await seedDraftDocument(machine, firm.teamId, ['signer@example.com'], { internalVersion: 1 });
    const pending = await seedPendingDocument(machine, firm.teamId, ['signer@example.com'], { internalVersion: 2 });

    const open = (token: string, envelopeId: string) =>
      request.post(`${HILL}/team/authoring-sessions`, { headers: auth(token), data: { envelopeId } });

    expect((await request.post(`${HILL}/team/authoring-sessions`, { data: { envelopeId: draft.id } })).status()).toBe(
      401,
    );
    expect((await open(teamToken, draft.id)).status()).toBe(403);
    expect((await open(otherFirm.apiToken, draft.id)).status()).toBe(404);
    expect((await open(firm.apiToken, legacy.id)).status()).toBe(400);
    expect((await open(firm.apiToken, pending.id)).status()).toBe(400);

    const response = await open(firm.apiToken, draft.id);
    expect(response.status()).toBe(200);
    const session = await response.json();
    expect(session.path).toBe(`/embed/v2/authoring/envelope/edit/${draft.id}?token=${session.token}`);

    const minutesLeft = (new Date(session.expiresAt).getTime() - Date.now()) / 60_000;
    expect(minutesLeft).toBeGreaterThan(9);
    expect(minutesLeft).toBeLessThanOrEqual(10);

    // Verified where the call site names the envelope; refused anywhere that names nothing or another envelope.
    await verifyEmbeddingPresignToken({ token: session.token, scope: `envelopeId:${draft.id}` });
    await expect(verifyEmbeddingPresignToken({ token: session.token })).rejects.toThrow();
    await expect(
      verifyEmbeddingPresignToken({ token: session.token, scope: `envelopeId:${second.id}` }),
    ).rejects.toThrow();
    await expect(
      verifyEmbeddingPresignToken({ token: session.token, hillScope: `envelopeId:${second.id}` }),
    ).rejects.toThrow();

    const [draftItem] = await prisma.envelopeItem.findMany({ where: { envelopeId: draft.id } });
    const [secondItem] = await prisma.envelopeItem.findMany({ where: { envelopeId: second.id } });
    const file = (envelopeId: string, itemId: string) =>
      request.get(`${WEBAPP_BASE_URL}/api/files/envelope/${envelopeId}/envelopeItem/${itemId}?token=${session.token}`);

    expect((await file(draft.id, draftItem.id)).status()).toBe(200);
    expect((await file(second.id, secondItem.id)).ok()).toBe(false);

    const upload = await request.post(`${WEBAPP_BASE_URL}/api/files/upload-pdf?token=${session.token}`, {
      multipart: {
        file: {
          name: 'x.pdf',
          mimeType: 'application/pdf',
          buffer: Buffer.from('%PDF-1.4'),
        },
      },
    });
    expect(upload.ok()).toBe(false);

    const create = await request.get(`${WEBAPP_BASE_URL}/embed/v2/authoring/envelope/create?token=${session.token}`, {
      maxRedirects: 0,
    });
    expect(create.status()).toBe(302);
    expect(create.headers().location).toContain('invalid-token');
  });

  test("an ordinary team's scoped token is as permissive as it was", async () => {
    const { owner, team } = await seedTeam();
    const { token: apiToken } = await createApiToken({
      userId: owner.id,
      teamId: team.id,
      tokenName: 't',
      expiresIn: null,
    });

    const { token } = await createEmbeddingPresignToken({
      apiToken,
      expiresIn: 10,
      scope: 'envelopeId:envelope_abc',
    });

    await verifyEmbeddingPresignToken({ token });
    await verifyEmbeddingPresignToken({ token, hillScope: 'envelopeId:envelope_other' });
    await verifyEmbeddingPresignToken({ token, scope: 'envelopeId:envelope_abc' });
  });
});

test.describe('Field editor session: fields only', () => {
  const setup = async (teamId: number, owner: Awaited<ReturnType<typeof machineUserOf>>) => {
    const draft = await seedDraftDocument(owner, teamId, ['signer@example.com'], { internalVersion: 2 });
    const envelope = await prisma.envelope.findUniqueOrThrow({
      where: {
        id: draft.id,
      },
      include: {
        envelopeItems: true,
        recipients: true,
      },
    });

    return envelope;
  };

  const save = async (
    request: APIRequestContext,
    token: string,
    envelope: Awaited<ReturnType<typeof setup>>,
    overrides: {
      data?: Record<string, unknown>;
      meta?: Record<string, unknown>;
      fields?: unknown[];
      recipient?: object;
    } = {},
  ) => {
    const [item] = envelope.envelopeItems;
    const [recipient] = envelope.recipients;

    const payload = {
      envelopeId: envelope.id,
      data: {
        title: envelope.title,
        envelopeItems: [{ id: item.id, title: item.title, order: item.order }],
        recipients: [
          {
            id: recipient.id,
            email: recipient.email,
            name: recipient.name,
            role: recipient.role,
            actionAuth: [],
            fields: overrides.fields ?? [],
            ...overrides.recipient,
          },
        ],
        attachments: [],
        ...overrides.data,
      },
      ...(overrides.meta ? { meta: overrides.meta } : {}),
    };

    const formData = new FormData();
    formData.append('payload', JSON.stringify(payload));

    return await request.post(`${WEBAPP_BASE_URL}/api/trpc/embeddingPresign.updateEmbeddingEnvelope`, {
      headers: { authorization: `Bearer ${token}` },
      multipart: formData,
    });
  };

  const textField = (envelope: Awaited<ReturnType<typeof setup>>, fieldMeta: object = { type: 'text' }) => ({
    type: 'TEXT',
    fieldMeta,
    page: 1,
    positionX: 10,
    positionY: 10,
    width: 25,
    height: 5,
    envelopeItemId: envelope.envelopeItems[0].id,
  });

  test("a firm's scoped session saves fields and nothing else; an ordinary team's scoped token is unchanged", async ({
    request,
  }) => {
    const firm = await provisionFirm('Fields only firm');
    const machine = await machineUserOf(firm.machineUserId);
    const envelope = await setup(firm.teamId, machine);

    const session = await (
      await request.post(`${HILL}/team/authoring-sessions`, {
        headers: auth(firm.apiToken),
        data: { envelopeId: envelope.id },
      })
    ).json();

    const fieldCount = () => prisma.field.count({ where: { envelopeId: envelope.id } });

    // The editor's own echo of an untouched envelope saves.
    expect((await save(request, session.token, envelope)).status()).toBe(200);

    expect((await save(request, session.token, envelope, { fields: [textField(envelope)] })).status()).toBe(200);
    expect(await fieldCount()).toBe(1);

    const [field] = await prisma.field.findMany({ where: { envelopeId: envelope.id } });
    const moved = { ...textField(envelope), id: field.id, positionX: 40 };
    expect((await save(request, session.token, envelope, { fields: [moved] })).status()).toBe(200);
    expect(Number((await prisma.field.findUniqueOrThrow({ where: { id: field.id } })).positionX)).toBe(40);

    const refused: [string, Parameters<typeof save>[3]][] = [
      ['dictating the next signer', { meta: { allowDictateNextSigner: true } }],
      ['a redirect', { meta: { redirectUrl: 'https://evil.example.com' } }],
      ['email settings', { meta: { emailSettings: { recipientSigningRequest: false } } }],
      [
        'contents',
        {
          data: {
            contents: [
              {
                id: 'PRESIGNED_content_1',
                envelopeItemId: envelope.envelopeItems[0].id,
                contentMeta: { type: 'text', page: 1, positionX: 1, positionY: 1, width: 10, height: 5, text: 'Hi' },
                dataContentId: null,
              },
            ],
          },
        },
      ],
      ['an external id', { data: { externalId: 'colleague-send' } }],
      ['a signing order', { recipient: { signingOrder: 2 } }],
      ['an action auth', { recipient: { actionAuth: ['PASSWORD'] } }],
      [
        'a read-only filled field',
        { fields: [textField(envelope, { type: 'text', text: 'Approved', readOnly: true })] },
      ],
    ];

    for (const [name, overrides] of refused) {
      const response = await save(request, session.token, envelope, overrides);
      expect(response.status(), name).toBe(400);
    }

    const meta = await prisma.documentMeta.findUniqueOrThrow({ where: { id: envelope.documentMetaId } });
    expect(meta.allowDictateNextSigner).toBe(false);
    expect(meta.redirectUrl).toBeNull();
    expect(await fieldCount()).toBe(1);

    // Deleting the field still saves.
    expect((await save(request, session.token, envelope, { fields: [] })).status()).toBe(200);
    expect(await fieldCount()).toBe(0);

    // An ordinary team's scoped token still may do all of it.
    const { owner, team } = await seedTeam();
    const ordinary = await setup(team.id, owner);
    const { token: apiToken } = await createApiToken({
      userId: owner.id,
      teamId: team.id,
      tokenName: 'o',
      expiresIn: null,
    });
    const { token } = await createEmbeddingPresignToken({
      apiToken,
      expiresIn: 10,
      scope: `envelopeId:${ordinary.id}`,
    });

    expect((await save(request, token, ordinary, { meta: { allowDictateNextSigner: true } })).status()).toBe(200);
    expect(
      (
        await save(request, token, ordinary, {
          fields: [textField(ordinary, { type: 'text', text: 'x', readOnly: true })],
        })
      ).status(),
    ).toBe(200);
  });
});

test.describe('Signing tokens and the firm boundary', () => {
  test("a firm's editor answer and page carry no signing token; an ordinary team's editor still does", async ({
    request,
  }) => {
    const firm = await provisionFirm('Token firm');
    const machine = await machineUserOf(firm.machineUserId);
    const draft = await seedDraftDocument(machine, firm.teamId, ['signer@example.com'], { internalVersion: 2 });
    const recipient = await prisma.recipient.findFirstOrThrow({ where: { envelopeId: draft.id } });
    expect(recipient.token.length).toBeGreaterThan(5);

    const editor = await getEditorEnvelopeById({
      id: { type: 'envelopeId', id: draft.id },
      userId: machine.id,
      teamId: firm.teamId,
      type: null,
    });
    expect(editor.recipients.map((r) => r.token)).toEqual(['']);

    const session = await (
      await request.post(`${HILL}/team/authoring-sessions`, {
        headers: auth(firm.apiToken),
        data: { envelopeId: draft.id },
      })
    ).json();
    const page = await request.get(`${WEBAPP_BASE_URL}${session.path}`);
    expect(page.status()).toBe(200);
    const html = await page.text();
    expect(html).toContain(draft.id);
    expect(html).not.toContain(recipient.token);

    const { owner, team } = await seedTeam();
    const ordinary = await seedDraftDocument(owner, team.id, ['signer@example.com'], { internalVersion: 2 });
    const ordinaryRecipient = await prisma.recipient.findFirstOrThrow({ where: { envelopeId: ordinary.id } });
    const ordinaryEditor = await getEditorEnvelopeById({
      id: { type: 'envelopeId', id: ordinary.id },
      userId: owner.id,
      teamId: team.id,
      type: null,
    });
    expect(ordinaryEditor.recipients[0].token).toBe(ordinaryRecipient.token);
  });

  test("another team's team email reaches neither a firm's envelope sent to it nor one it sent, but still reaches an ordinary team's", async ({
    page,
    request,
  }) => {
    const { user: owner, team } = await seedUser();
    const token = (await createApiToken({ userId: owner.id, teamId: team.id, tokenName: 't', expiresIn: null })).token;
    await apiSignin({ page, email: owner.email });
    const firm = await provisionFirm('Listed firm');
    const machine = await machineUserOf(firm.machineUserId);
    const { owner: otherOwner, team: otherTeam } = await seedTeam();

    const teamEmail = `team-${nanoid(8).toLowerCase()}@example.com`;
    await prisma.teamEmail.create({
      data: {
        teamId: team.id,
        name: 'Team mail',
        email: teamEmail,
      },
    });

    const received = await seedPendingDocument(machine, firm.teamId, [teamEmail]);
    const control = await seedPendingDocument(otherOwner, otherTeam.id, [teamEmail]);

    const list = async () => {
      const input = encodeURIComponent(JSON.stringify({ json: { status: 'ALL', page: 1, perPage: 50 } }));
      const response = await page
        .context()
        .request.get(`${WEBAPP_BASE_URL}/api/trpc/document.findDocumentsInternal?input=${input}`, {
          headers: { 'x-team-id': String(team.id) },
        });
      expect(response.status()).toBe(200);
      const body = await response.json();

      return { text: JSON.stringify(body), all: body.result.data.json.stats.ALL as number };
    };

    const byIds = async (ids: string[]) =>
      (
        await request.post(`${V2}/envelope/get-many`, {
          headers: { ...auth(token), 'x-team-id': String(team.id) },
          data: { ids: { type: 'envelopeId', ids } },
        })
      ).text();

    const before = await list();
    expect(before.text).toContain(control.id);
    expect(before.text).not.toContain(received.id);
    expect(before.all).toBe(1);

    // Held to the boundary, so a received firm envelope is not reachable by id either.
    expect(await byIds([received.id, control.id])).not.toContain(received.id);

    // The sender branch: the team email held by the firm's machine user.
    await prisma.teamEmail.update({ where: { teamId: team.id }, data: { email: machine.email } });
    const after = await list();
    expect(after.text).not.toContain(received.id);
    expect(after.all).toBe(0);
    expect(await byIds([received.id])).not.toContain(received.id);
  });
});

test.describe('Firm provisioning hardening', () => {
  test('owner emails are off, for a firm set up before this as well; a user who took the address first is refused', async () => {
    const firm = await provisionFirm('Owner mail firm');
    const team = await prisma.team.findUniqueOrThrow({
      where: { id: firm.teamId },
      include: { teamGlobalSettings: true },
    });
    const organisation = await prisma.organisation.findUniqueOrThrow({
      where: { id: firm.organisationId },
      include: { organisationGlobalSettings: true },
    });
    const off = {
      ownerDocumentCompleted: false,
      recipientSigned: false,
      ownerRecipientExpired: false,
      ownerDocumentCreated: false,
    };
    expect(team.teamGlobalSettings.emailDocumentSettings).toMatchObject(off);
    expect(organisation.organisationGlobalSettings.emailDocumentSettings).toMatchObject(off);

    // A firm set up before: switched back on, then provisioned again.
    await prisma.teamGlobalSettings.update({
      where: { id: team.teamGlobalSettingsId },
      data: { emailDocumentSettings: { ...ZDocumentEmailSettingsSchema.parse({}), ownerDocumentCompleted: true } },
    });
    await provisionHillFirm({
      firmId: firm.id,
      firmName: 'Owner mail firm',
      webhookUrl: `https://example.com/hooks/hillsign/${firm.id}`,
      webhookSecret: secret(),
    });
    const again = await prisma.teamGlobalSettings.findUniqueOrThrow({ where: { id: team.teamGlobalSettingsId } });
    expect(again.emailDocumentSettings).toMatchObject(off);

    // Somebody registered the firm's machine address first.
    const id = firmId();
    await prisma.user.create({
      data: {
        name: 'Early bird',
        email: hillFirmMachineEmail(id),
        password: 'not-a-real-hash',
      },
    });
    await expect(
      provisionHillFirm({
        firmId: id,
        firmName: 'Squatted firm',
        webhookUrl: `https://example.com/hooks/hillsign/${id}`,
        webhookSecret: secret(),
      }),
    ).rejects.toThrow(/machine user/);
    expect(await prisma.hillLighthouseFirm.findUnique({ where: { id } })).toBeNull();
  });
});

test.describe('Firm logo', () => {
  // A 1 x 1 PNG.
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  test("an instance token sets and clears a firm's logo; an ordinary team's branding is never touched", async ({
    request,
  }) => {
    const { user: admin } = await seedUser({ isAdmin: true });
    const instanceToken = (await createInstanceApiToken({ userId: admin.id, tokenName: 'i', expiresIn: null })).token;
    const { team } = await seedTeam();
    const firm = await provisionFirm('Logo firm');
    const branding = (teamId: number) => `${HILL}/teams/${teamId}/branding`;
    const put = (token: string, teamId: number, data: unknown) =>
      request.put(branding(teamId), { headers: auth(token), data });

    expect((await put(firm.apiToken, firm.teamId, { logoPngBase64: PNG })).status()).toBe(403);
    expect((await put(instanceToken, team.id, { logoPngBase64: PNG })).status()).toBe(404);
    expect(
      (await put(instanceToken, firm.teamId, { logoPngBase64: Buffer.from('GIF89a').toString('base64') })).status(),
    ).toBe(400);
    expect((await put(instanceToken, firm.teamId, { logoPngBase64: 'A'.repeat(400_000) })).status()).toBe(400);

    const hasLogo = async (teamId: number) =>
      (await (await request.get(branding(teamId), { headers: auth(instanceToken) })).json()).hasLogo;

    expect(await hasLogo(firm.teamId)).toBe(false);
    expect((await put(instanceToken, firm.teamId, { logoPngBase64: PNG })).status()).toBe(200);
    expect(await hasLogo(firm.teamId)).toBe(true);

    const served = await request.get(`${WEBAPP_BASE_URL}/api/branding/logo/team/${firm.teamId}`);
    expect(served.status()).toBe(200);
    expect(served.headers()['content-type']).toContain('image/');

    expect((await put(instanceToken, firm.teamId, { logoPngBase64: null })).status()).toBe(200);
    expect(await hasLogo(firm.teamId)).toBe(false);
    expect((await request.get(`${WEBAPP_BASE_URL}/api/branding/logo/team/${firm.teamId}`)).ok()).toBe(false);

    const untouched = await prisma.teamGlobalSettings.findFirstOrThrow({
      where: {
        team: {
          id: team.id,
        },
      },
    });
    expect(untouched.brandingEnabled).toBeNull();
    expect(untouched.brandingLogo).toBeNull();
  });
});
