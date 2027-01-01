import { prisma } from '@documenso/prisma';
import { DocumentStatus, EnvelopeType } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { createHillAuthoringSession } from './embed-scope';
import { isHillFirmTeam } from './lighthouse-firms';

/**
 * Hill fork: a link for a firm's rep to place fields on one draft envelope, good for ten minutes. Refused unless the
 * team is a firm and the envelope is its own draft, a v2 envelope (the only kind the editor opens).
 */
export const openHillAuthoringSession = async ({
  teamId,
  apiToken,
  envelopeId,
}: {
  teamId: number;
  apiToken: string;
  envelopeId: string;
}) => {
  if (!(await isHillFirmTeam(teamId))) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Not a Lighthouse firm team',
    });
  }

  const envelope = await prisma.envelope.findFirst({
    where: {
      id: envelopeId,
      teamId,
      type: EnvelopeType.DOCUMENT,
      deletedAt: null,
    },
    select: {
      status: true,
      internalVersion: true,
    },
  });

  if (!envelope) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Envelope not found',
    });
  }

  if (envelope.internalVersion !== 2) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Only version 2 envelopes can be edited here',
    });
  }

  if (envelope.status !== DocumentStatus.DRAFT) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: 'Fields can only be placed while the envelope is a draft',
    });
  }

  return await createHillAuthoringSession({
    apiToken,
    envelopeId,
  });
};
