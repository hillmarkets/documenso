import { prisma } from '@documenso/prisma';
import { OrganisationType, WebhookScope, WebhookTriggerEvents } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { ZDocumentEmailSettingsSchema } from '../../types/document-email';
import { INTERNAL_CLAIM_ID } from '../../types/subscription';
import { createOrganisation } from '../organisation/create-organisation';
import { createApiToken } from '../public-api/create-api-token';
import { getSubscriptionClaim } from '../subscription/get-subscription-claim';
import { createTeam } from '../team/create-team';
import { assertNotPrivateUrl, isSSRFBypassedHost } from '../webhooks/assert-webhook-url';

/**
 * Hill fork: sets a Lighthouse firm up with its own organisation, team and machine user (signing spec R1), the
 * team's webhook with its secret (G2) and one API token, returned once.
 *
 * Idempotent on the firm: each part is found by a key derived from the firm's id before it is made, so a run that
 * stopped halfway finishes on the next one. A token is issued only until one has been recorded as issued; an
 * unrecorded token from a run that stopped is revoked first, so exactly one is ever live.
 */

const TOKEN_NAME = 'lighthouse-signing';
const FIRM_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MIN_SECRET_LENGTH = 32;

export const HILL_FIRM_WEBHOOK_EVENTS = [
  WebhookTriggerEvents.DOCUMENT_CREATED,
  WebhookTriggerEvents.DOCUMENT_SENT,
  WebhookTriggerEvents.DOCUMENT_OPENED,
  WebhookTriggerEvents.DOCUMENT_SIGNED,
  WebhookTriggerEvents.DOCUMENT_RECIPIENT_COMPLETED,
  WebhookTriggerEvents.DOCUMENT_COMPLETED,
  WebhookTriggerEvents.DOCUMENT_REJECTED,
  WebhookTriggerEvents.DOCUMENT_CANCELLED,
  WebhookTriggerEvents.RECIPIENT_EXPIRED,
];

export type ProvisionHillFirmOptions = {
  firmId: string;
  firmName: string;
  webhookUrl: string;
  webhookSecret: string;
};

export type ProvisionHillFirmResult = {
  organisationId: string;
  teamId: number;
  machineUserId: number;
  apiToken: string | null;
};

export const hillFirmUrl = (firmId: string) => `lh-${firmId}`;

export const hillFirmMachineEmail = (firmId: string) =>
  `lighthouse-${firmId}@${process.env.NEXT_PRIVATE_HILL_LIGHTHOUSE_MACHINE_EMAIL_DOMAIN || 'lighthouse.invalid'}`;

export const provisionHillFirm = async ({
  firmId,
  firmName,
  webhookUrl,
  webhookSecret,
}: ProvisionHillFirmOptions): Promise<ProvisionHillFirmResult> => {
  if (!FIRM_ID.test(firmId)) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: 'The firm id must be lowercase letters, digits and hyphens',
    });
  }

  if (webhookSecret.length < MIN_SECRET_LENGTH) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: `The webhook secret must be at least ${MIN_SECRET_LENGTH} characters`,
    });
  }

  if (!isSSRFBypassedHost(webhookUrl)) {
    await assertNotPrivateUrl(webhookUrl);
  }

  const url = hillFirmUrl(firmId);
  const existing = await prisma.hillLighthouseFirm.findUnique({
    where: {
      id: firmId,
    },
  });

  const machineUser = await findOrCreateMachineUser(firmId, firmName, existing?.machineUserId ?? null);

  const organisation =
    (await prisma.organisation.findUnique({
      where: {
        url,
      },
    })) ??
    (await createOrganisation({
      userId: machineUser.id,
      name: firmName,
      type: OrganisationType.ORGANISATION,
      url,
      claim: await getSubscriptionClaim(INTERNAL_CLAIM_ID.FREE),
    }));

  if (organisation.ownerUserId !== machineUser.id) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: `Organisation ${url} isn't owned by this firm's machine user`,
    });
  }

  let team = await prisma.team.findUnique({
    where: {
      url,
    },
  });

  if (!team) {
    await createTeam({
      userId: machineUser.id,
      teamName: firmName,
      teamUrl: url,
      organisationId: organisation.id,
      inheritMembers: true,
    });

    team = await prisma.team.findUniqueOrThrow({
      where: {
        url,
      },
    });
  }

  if (team.organisationId !== organisation.id) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: `Team ${url} isn't in this firm's organisation`,
    });
  }

  if (organisation.name !== firmName || team.name !== firmName) {
    await prisma.organisation.update({
      where: {
        id: organisation.id,
      },
      data: {
        name: firmName,
      },
    });

    await prisma.team.update({
      where: {
        id: team.id,
      },
      data: {
        name: firmName,
      },
    });
  }

  await holdOwnerEmailsOff(organisation.id, team.id);

  await upsertFirmWebhook({
    teamId: team.id,
    userId: machineUser.id,
    webhookUrl,
    webhookSecret,
  });

  // The firm is recorded before its token exists, so the boundary holds from the token's first use.
  await prisma.hillLighthouseFirm.upsert({
    where: {
      id: firmId,
    },
    create: {
      id: firmId,
      organisationId: organisation.id,
      teamId: team.id,
      machineUserId: machineUser.id,
    },
    update: {},
  });

  let apiToken: string | null = null;

  if (!existing?.tokenIssuedAt) {
    await prisma.apiToken.deleteMany({
      where: {
        teamId: team.id,
        name: TOKEN_NAME,
      },
    });

    const created = await createApiToken({
      userId: machineUser.id,
      teamId: team.id,
      tokenName: TOKEN_NAME,
      expiresIn: null,
    });

    await prisma.hillLighthouseFirm.update({
      where: {
        id: firmId,
      },
      data: {
        tokenIssuedAt: new Date(),
      },
    });

    apiToken = created.token;
  }

  return {
    organisationId: organisation.id,
    teamId: team.id,
    machineUserId: machineUser.id,
    apiToken,
  };
};

const OWNER_EMAILS_OFF = {
  recipientSigned: false,
  ownerDocumentCompleted: false,
  ownerRecipientExpired: false,
  ownerDocumentCreated: false,
};

/**
 * The firm's machine user has no inbox, so the emails to a document's owner go nowhere, and the completed one is
 * awaited before the signers' own copies. Switched off on the organisation and the team, on every run, so a firm set
 * up before this existed gets it when it is provisioned again.
 */
const holdOwnerEmailsOff = async (organisationId: string, teamId: number) => {
  const organisation = await prisma.organisation.findUniqueOrThrow({
    where: {
      id: organisationId,
    },
    include: {
      organisationGlobalSettings: true,
    },
  });

  const settings = {
    ...ZDocumentEmailSettingsSchema.parse(organisation.organisationGlobalSettings.emailDocumentSettings ?? {}),
    ...OWNER_EMAILS_OFF,
  };

  await prisma.organisationGlobalSettings.update({
    where: {
      id: organisation.organisationGlobalSettingsId,
    },
    data: {
      emailDocumentSettings: settings,
    },
  });

  const team = await prisma.team.findUniqueOrThrow({
    where: {
      id: teamId,
    },
    select: {
      teamGlobalSettingsId: true,
    },
  });

  await prisma.teamGlobalSettings.update({
    where: {
      id: team.teamGlobalSettingsId,
    },
    data: {
      emailDocumentSettings: settings,
    },
  });
};

const findOrCreateMachineUser = async (firmId: string, firmName: string, recordedUserId: number | null) => {
  const email = hillFirmMachineEmail(firmId);

  // Once the firm is recorded its machine user is the one it names, whatever the address says now.
  const found = await prisma.user.findUnique({
    where:
      recordedUserId === null
        ? {
            email,
          }
        : {
            id: recordedUserId,
          },
    include: {
      accounts: {
        select: {
          id: true,
        },
      },
      passkeys: {
        select: {
          id: true,
        },
      },
      organisationMember: {
        select: {
          organisation: {
            select: {
              url: true,
            },
          },
        },
      },
    },
  });

  if (found) {
    // Only what this firm's own earlier run could have made: no way to sign in, and no place but its organisation.
    // Anything else is somebody who registered the address first, and it is not ours to take over.
    const isOurs =
      found.password === null &&
      found.accounts.length === 0 &&
      found.passkeys.length === 0 &&
      found.organisationMember.every((member) => member.organisation.url === hillFirmUrl(firmId));

    if (!isOurs) {
      throw new AppError(AppErrorCode.INVALID_REQUEST, {
        message: `${email} already belongs to a user who isn't this firm's machine user`,
      });
    }

    return found;
  }

  // No password, so nobody signs in as it, and no personal organisation: it belongs to the firm's alone.
  return await prisma.user.create({
    data: {
      name: `${firmName} (Lighthouse)`,
      email,
      emailVerified: new Date(),
    },
  });
};

const upsertFirmWebhook = async ({
  teamId,
  userId,
  webhookUrl,
  webhookSecret,
}: {
  teamId: number;
  userId: number;
  webhookUrl: string;
  webhookSecret: string;
}) => {
  const current = await prisma.webhook.findFirst({
    where: {
      scope: WebhookScope.TEAM,
      teamId,
      webhookUrl,
    },
  });

  if (current) {
    await prisma.webhook.update({
      where: {
        id: current.id,
      },
      data: {
        secret: webhookSecret,
        enabled: true,
        eventTriggers: HILL_FIRM_WEBHOOK_EVENTS,
      },
    });

    return;
  }

  await prisma.webhook.create({
    data: {
      scope: WebhookScope.TEAM,
      webhookUrl,
      eventTriggers: HILL_FIRM_WEBHOOK_EVENTS,
      secret: webhookSecret,
      enabled: true,
      userId,
      teamId,
    },
  });
};

export type HillFirmTeamSettings = {
  includeSigningCertificate: boolean;
  includeAuditLog: boolean;
  envelopeExpirationDays: number;
  reminderDays: number;
};

const getFirmTeam = async (teamId: number) => {
  const firm = await prisma.hillLighthouseFirm.findUnique({
    where: {
      teamId,
    },
  });

  if (!firm) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Not a Lighthouse firm team',
    });
  }

  return await prisma.team.findUniqueOrThrow({
    where: {
      id: teamId,
    },
  });
};

/**
 * Only a firm's team: the endpoint never changes one of Hill's own teams.
 */
export const setHillFirmTeamSettings = async (teamId: number, settings: HillFirmTeamSettings) => {
  const team = await getFirmTeam(teamId);
  const every = {
    unit: 'day' as const,
    amount: settings.reminderDays,
  };

  await prisma.teamGlobalSettings.update({
    where: {
      id: team.teamGlobalSettingsId,
    },
    data: {
      includeSigningCertificate: settings.includeSigningCertificate,
      includeAuditLog: settings.includeAuditLog,
      envelopeExpirationPeriod: {
        unit: 'day',
        amount: settings.envelopeExpirationDays,
      },
      reminderSettings: {
        sendAfter: every,
        repeatEvery: every,
      },
    },
  });
};

export const getHillFirmTeamSettings = async (teamId: number) => {
  const team = await getFirmTeam(teamId);

  const settings = await prisma.teamGlobalSettings.findUniqueOrThrow({
    where: {
      id: team.teamGlobalSettingsId,
    },
  });

  return {
    includeSigningCertificate: settings.includeSigningCertificate === true,
    includeAuditLog: settings.includeAuditLog === true,
  };
};

export const listHillFirmTeamWebhooks = async (teamId: number) => {
  await getFirmTeam(teamId);

  const webhooks = await prisma.webhook.findMany({
    where: {
      scope: WebhookScope.TEAM,
      teamId,
    },
  });

  return webhooks.map((webhook) => ({
    id: webhook.id,
    url: webhook.webhookUrl,
    hasSecret: Boolean(webhook.secret && webhook.secret.length >= MIN_SECRET_LENGTH),
  }));
};

export const listHillOrganisationWebhooks = async (organisationId: string) => {
  const webhooks = await prisma.webhook.findMany({
    where: {
      scope: WebhookScope.ORGANISATION,
      organisationId,
    },
  });

  return webhooks.map((webhook) => ({
    id: webhook.id,
    url: webhook.webhookUrl,
  }));
};

export const listHillInstanceWebhooks = async () => {
  const webhooks = await prisma.webhook.findMany({
    where: {
      scope: WebhookScope.INSTANCE,
    },
  });

  return webhooks.map((webhook) => ({
    id: webhook.id,
    url: webhook.webhookUrl,
  }));
};
