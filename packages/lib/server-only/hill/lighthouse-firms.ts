import { prisma } from '@documenso/prisma';
import type { DB } from '@documenso/prisma/generated/types';
import type { Prisma, WebhookScope } from '@prisma/client';
import { DocumentStatus } from '@prisma/client';
import type { Expression, ExpressionBuilder, SqlBool } from 'kysely';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { lockEnvelope } from '../envelope/lock-envelope';
import {
  type HillFirmBoundary,
  holdEnvelopeBranchesToFirmBoundary,
  isVoidRefusedAfterLastSignature,
  isWebhookDeliverableForFirm,
  withoutSigningTokens,
} from './firm-boundary';
import { type FieldMinimumSizeResolver, hillFirmMinimumFieldSize } from './firm-field-sizes';

/**
 * Hill fork: the hooks upstream code calls for Lighthouse firms. Every one is a no-op for a team that isn't a firm,
 * so Hill's own teams keep upstream's behaviour exactly.
 */

export const getHillFirmBoundary = async (teamId: number): Promise<HillFirmBoundary> => {
  const firms = await prisma.hillLighthouseFirm.findMany({
    select: {
      teamId: true,
    },
  });

  const firmTeamIds = firms.map((firm) => firm.teamId);

  return {
    isFirmTeam: firmTeamIds.includes(teamId),
    firmTeamIds,
  };
};

export const isHillFirmTeam = async (teamId: number) => {
  const firm = await prisma.hillLighthouseFirm.findUnique({
    where: {
      teamId,
    },
    select: {
      id: true,
    },
  });

  return firm !== null;
};

/**
 * Rewrites the envelope access branches in place, so the caller's checks on the array still hold.
 */
export const holdToHillFirmBoundary = async (branches: Prisma.EnvelopeWhereInput[], teamId: number) => {
  const held = holdEnvelopeBranchesToFirmBoundary(branches, teamId, await getHillFirmBoundary(teamId));

  branches.splice(0, branches.length, ...held);
};

/**
 * Inside the void's transaction: a firm's envelope is locked, then refused if it is no longer pending or every
 * signer has signed. The seal takes the same lock, so a void and the last signature can't both win.
 */
export const assertHillVoidAllowed = async (tx: Prisma.TransactionClient, envelopeId: string, teamId: number) => {
  if (!(await isHillFirmTeam(teamId))) {
    return;
  }

  const locked = await lockEnvelope(tx, envelopeId);

  if (locked.status !== DocumentStatus.PENDING && locked.status !== DocumentStatus.DRAFT) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Only pending documents can be cancelled',
    });
  }

  const recipients = await tx.recipient.findMany({
    where: {
      envelopeId,
    },
    select: {
      role: true,
      signingStatus: true,
    },
  });

  if (locked.status === DocumentStatus.PENDING && isVoidRefusedAfterLastSignature(recipients)) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Everyone has signed, so this document can no longer be cancelled',
      statusCode: 409,
    });
  }
};

/**
 * Inside the seal's final transaction: a firm's envelope that was cancelled or deleted first is never completed.
 */
export const assertHillSealAllowed = async (tx: Prisma.TransactionClient, envelopeId: string, teamId: number) => {
  if (!(await isHillFirmTeam(teamId))) {
    return;
  }

  const locked = await lockEnvelope(tx, envelopeId);

  if (locked.status === DocumentStatus.CANCELLED || locked.deletedAt) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: `Envelope ${envelopeId} was cancelled before it could be sealed`,
      statusCode: 409,
    });
  }
};

export const holdHillFirmWebhooks = async <T extends { scope: WebhookScope; teamId: number | null }>(
  teamId: number,
  webhooks: T[],
  data: Record<string, unknown>,
): Promise<{ webhooks: T[]; data: Record<string, unknown> }> => {
  if (!(await isHillFirmTeam(teamId))) {
    return {
      webhooks,
      data,
    };
  }

  return {
    webhooks: webhooks.filter((webhook) => isWebhookDeliverableForFirm(webhook, teamId)),
    data: withoutSigningTokens(data),
  };
};

/**
 * A firm's rep sees the editor, and whatever the editor is sent reaches their browser. A recipient's signing token is
 * the client's signature, so a firm's envelope goes to the editor without any.
 */
export const withoutHillSigningTokensInEditor = async <T extends { teamId: number; recipients: { token: string }[] }>(
  envelope: T,
): Promise<T> => {
  if (!(await isHillFirmTeam(envelope.teamId))) {
    return envelope;
  }

  return {
    ...envelope,
    recipients: envelope.recipients.map((recipient) => ({
      ...recipient,
      token: '',
    })),
  };
};

/**
 * For a query that has many access branches: one condition to AND on, holding all of them to the firm boundary.
 */
export const holdQueryToFirmBoundary = (
  eb: ExpressionBuilder<DB, 'Envelope'>,
  teamId: number,
  boundary: HillFirmBoundary,
): Expression<SqlBool> => holdListBranchToFirmBoundary(eb, eb.lit(true), teamId, boundary);

/**
 * The envelope list's team-email branches, held to the firm boundary the same way as
 * `holdEnvelopeBranchesToFirmBoundary` holds a single envelope's.
 */
export const holdListBranchToFirmBoundary = (
  eb: ExpressionBuilder<DB, 'Envelope'>,
  branch: Expression<SqlBool>,
  teamId: number,
  boundary: HillFirmBoundary,
): Expression<SqlBool> => {
  if (boundary.isFirmTeam) {
    return eb.and([branch, eb('Envelope.teamId', '=', teamId)]);
  }

  const firmTeamIds = boundary.firmTeamIds.filter((id) => id !== teamId);

  if (firmTeamIds.length === 0) {
    return branch;
  }

  return eb.and([branch, eb('Envelope.teamId', 'not in', firmTeamIds)]);
};

/**
 * The field size floor for placeholder fields: a firm's team gets one, every other team gets `undefined`, which
 * leaves the upstream sizing untouched. Pass `envelopeId` where the caller doesn't hold the team.
 */
export const getHillFieldMinimumSize = async (
  owner: { teamId: number } | { envelopeId: string },
): Promise<FieldMinimumSizeResolver | undefined> => {
  const teamId =
    'teamId' in owner
      ? owner.teamId
      : (
          await prisma.envelope.findUnique({
            where: {
              id: owner.envelopeId,
            },
            select: {
              teamId: true,
            },
          })
        )?.teamId;

  if (teamId === undefined || !(await isHillFirmTeam(teamId))) {
    return undefined;
  }

  return hillFirmMinimumFieldSize;
};
