import { prisma } from '@documenso/prisma';
import { DocumentStatus } from '@prisma/client';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { lockEnvelope } from '../envelope/lock-envelope';
import { isHillFirmTeam } from './lighthouse-firms';

/**
 * Hill fork: the broker a Lighthouse firm's envelope is sent on behalf of. The firm's machine user owns every one
 * of its envelopes, so without this the email and the signing page would name "<firm> (Lighthouse)".
 */

export type HillEnvelopeSender = {
  name: string;
  email: string;
};

type SetHillEnvelopeSenderOptions = HillEnvelopeSender & {
  teamId: number;
  envelopeId: string;
};

export const setHillEnvelopeSender = async ({ teamId, envelopeId, name, email }: SetHillEnvelopeSenderOptions) => {
  if (!(await isHillFirmTeam(teamId))) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Not a Lighthouse firm team',
    });
  }

  const envelope = await prisma.envelope.findFirst({
    where: {
      id: envelopeId,
      teamId,
    },
    select: {
      id: true,
    },
  });

  if (!envelope) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Envelope not found',
    });
  }

  // Under the envelope lock, so a send can't land between the draft check and the write.
  await prisma.$transaction(async (tx) => {
    const locked = await lockEnvelope(tx, envelopeId);

    if (locked.status !== DocumentStatus.DRAFT) {
      throw new AppError(AppErrorCode.INVALID_REQUEST, {
        message: 'The sender can only be set while the envelope is a draft',
      });
    }

    await tx.hillEnvelopeSender.upsert({
      where: {
        envelopeId,
      },
      create: {
        envelopeId,
        name,
        email,
      },
      update: {
        name,
        email,
      },
    });
  });
};

/**
 * The broker to name for a firm's envelope, or `null` for any envelope of a team that isn't a firm, and for a
 * firm's envelope nobody set one on, so the caller keeps upstream's sender.
 */
export const getHillEnvelopeSender = async (envelope: {
  id: string;
  teamId: number;
}): Promise<HillEnvelopeSender | null> => {
  if (!(await isHillFirmTeam(envelope.teamId))) {
    return null;
  }

  const sender = await prisma.hillEnvelopeSender.findUnique({
    where: {
      envelopeId: envelope.id,
    },
    select: {
      name: true,
      email: true,
    },
  });

  return sender;
};
