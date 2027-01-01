import { decodeJwt } from 'jose';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { createEmbeddingPresignToken } from '../embedding-presign/create-embedding-presign-token';
import {
  type EmbeddedEditEnvelope,
  type EmbeddedEditPayload,
  findHillEmbeddedEditViolation,
  hillEnvelopeScope,
  isHillScopedPresignAllowed,
} from './embed-scope-rules';
import { isHillFirmTeam } from './lighthouse-firms';

/**
 * Hill fork: the checks and the session behind a Lighthouse firm's field editor. The pure rules are in
 * embed-scope-rules.ts.
 */

export const HILL_AUTHORING_SESSION_MINUTES = 10;

export const assertHillPresignScope = async ({
  token,
  teamId,
  actingOnScope,
}: {
  token: string;
  teamId: number;
  actingOnScope: string | undefined;
}) => {
  const claimedScope = decodeJwt(token).scope;

  if (typeof claimedScope !== 'string' || isHillScopedPresignAllowed(claimedScope, actingOnScope)) {
    return;
  }

  if (!(await isHillFirmTeam(teamId))) {
    return;
  }

  throw new AppError(AppErrorCode.UNAUTHORIZED, {
    message: 'Presign token scope not matched',
  });
};

export const assertHillEmbeddedEditAllowed = async ({
  presignToken,
  teamId,
  envelope,
  payload,
}: {
  presignToken: string;
  teamId: number;
  envelope: EmbeddedEditEnvelope;
  payload: EmbeddedEditPayload;
}) => {
  if (typeof decodeJwt(presignToken).scope !== 'string' || !(await isHillFirmTeam(teamId))) {
    return;
  }

  const violation = findHillEmbeddedEditViolation(envelope, payload);

  if (violation) {
    throw new AppError(AppErrorCode.INVALID_REQUEST, {
      message: violation,
    });
  }
};

/**
 * Mints the short-lived token for one envelope from the firm's own API token. The token's hash is the HMAC secret
 * (upstream's presign does the same), so nothing is stored.
 */
export const createHillAuthoringSession = async ({
  apiToken,
  envelopeId,
}: {
  apiToken: string;
  envelopeId: string;
}) => {
  const { token, expiresAt } = await createEmbeddingPresignToken({
    apiToken,
    expiresIn: HILL_AUTHORING_SESSION_MINUTES,
    scope: hillEnvelopeScope(envelopeId),
  });

  return {
    token,
    expiresAt,
    path: `/embed/v2/authoring/envelope/edit/${envelopeId}?token=${encodeURIComponent(token)}`,
  };
};
