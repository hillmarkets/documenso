import type { Prisma } from '@prisma/client';
import { RecipientRole, SigningStatus, WebhookScope } from '@prisma/client';

/**
 * Which teams are Lighthouse firms, as read once per request. A team that isn't one keeps upstream's behaviour.
 */
export type HillFirmBoundary = {
  /** The requesting team is a Lighthouse firm's team. */
  isFirmTeam: boolean;
  /** Every Lighthouse firm's team. */
  firmTeamIds: number[];
};

export const NO_FIRMS: HillFirmBoundary = {
  isFirmTeam: false,
  firmTeamIds: [],
};

/**
 * Holds each access branch of an envelope query to the firm boundary.
 *
 * A firm's team reaches only its own envelopes, so a token never reaches another team's through the owner or
 * team-email branches. Any other team reaches no firm's envelopes through those branches; its own team branch
 * names its own team, so it is unchanged. With no firms, every branch is returned as it was.
 */
export const holdEnvelopeBranchesToFirmBoundary = (
  branches: Prisma.EnvelopeWhereInput[],
  teamId: number,
  boundary: HillFirmBoundary,
): Prisma.EnvelopeWhereInput[] => {
  if (boundary.isFirmTeam) {
    return branches.map((branch) => ({
      AND: [
        branch,
        {
          teamId,
        },
      ],
    }));
  }

  const firmTeamIds = boundary.firmTeamIds.filter((id) => id !== teamId);

  if (firmTeamIds.length === 0) {
    return branches;
  }

  return branches.map((branch) => ({
    AND: [
      branch,
      {
        teamId: {
          notIn: firmTeamIds,
        },
      },
    ],
  }));
};

/**
 * Whether a void may go ahead on a firm's envelope: the last signature wins (signing spec R5).
 *
 * Once every recipient who must act has signed, the envelope is complete in substance and can't be voided, even
 * before the seal job marks it Completed.
 */
export const isVoidRefusedAfterLastSignature = (
  recipients: {
    role: RecipientRole;
    signingStatus: SigningStatus;
  }[],
) => {
  const mustAct = recipients.filter((recipient) => recipient.role !== RecipientRole.CC);

  return mustAct.length > 0 && mustAct.every((recipient) => recipient.signingStatus === SigningStatus.SIGNED);
};

/**
 * A firm's events go to its own team's webhooks only, never an organisation or instance one (signing spec G1).
 */
export const isWebhookDeliverableForFirm = (webhook: { scope: WebhookScope; teamId: number | null }, teamId: number) =>
  webhook.scope === WebhookScope.TEAM && webhook.teamId === teamId;

/**
 * A firm's webhook payloads carry no recipient signing tokens: a token signs, and a webhook isn't a place to hold
 * one (signing spec G1). The field stays, empty, so the payload's shape doesn't change.
 */
export const withoutSigningTokens = (data: Record<string, unknown>): Record<string, unknown> => {
  const strip = (value: unknown) =>
    Array.isArray(value)
      ? value.map((recipient) =>
          recipient && typeof recipient === 'object' && 'token' in recipient
            ? {
                ...recipient,
                token: '',
              }
            : recipient,
        )
      : value;

  return {
    ...data,
    ...('Recipient' in data
      ? {
          Recipient: strip(data.Recipient),
        }
      : {}),
    ...('recipients' in data
      ? {
          recipients: strip(data.recipients),
        }
      : {}),
  };
};
