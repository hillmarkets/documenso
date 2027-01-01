import { AppError } from '@documenso/lib/errors/app-error';
import { openHillAuthoringSession } from '@documenso/lib/server-only/hill/authoring-session';
import { setHillEnvelopeSender } from '@documenso/lib/server-only/hill/envelope-sender';
import { isHillFirmTeam } from '@documenso/lib/server-only/hill/lighthouse-firms';
import { getApiTokenByToken } from '@documenso/lib/server-only/public-api/get-api-token-by-token';
import { sValidator } from '@hono/standard-validator';
import { ApiTokenScope } from '@prisma/client';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';

import type { HonoEnv } from '../../router';
import { statusOf } from './hill';

/**
 * Hill fork: the routes a Lighthouse firm calls with its own team API token, under `/api/hill/v1/team`. Each one acts
 * only on the token's team, and only when that team is a firm: an instance token, an ordinary team's token and a
 * firm's token aimed at another team's envelope are all refused here.
 */

type HillTeamEnv = HonoEnv & {
  Variables: {
    hillTeamId: number;
    hillRawToken: string;
  };
};

const ZEnvelopeParamsSchema = z.object({
  envelopeId: z.string().min(1).max(64),
});

const ZSenderRequestSchema = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().max(254).email(),
});

const ZAuthoringSessionRequestSchema = z.object({
  envelopeId: z.string().min(1).max(64),
});

const requireFirmTeamToken = createMiddleware<HillTeamEnv>(async (c, next) => {
  const [token] = (c.req.header('authorization') || '').split('Bearer ').filter((s) => s.length > 0);

  if (!token) {
    return c.json(
      {
        error: 'unauthorized',
      },
      401,
    );
  }

  const apiToken = await getApiTokenByToken({
    token,
  }).catch(() => null);

  if (!apiToken) {
    return c.json(
      {
        error: 'unauthorized',
      },
      401,
    );
  }

  if (apiToken.scope !== ApiTokenScope.TEAM || apiToken.teamId === null || !(await isHillFirmTeam(apiToken.teamId))) {
    return c.json(
      {
        error: 'firm_team_token_required',
      },
      403,
    );
  }

  c.set('hillTeamId', apiToken.teamId);
  c.set('hillRawToken', token);

  await next();
});

export const hillTeamRoute = new Hono<HillTeamEnv>()
  .use('*', requireFirmTeamToken)
  .onError((error, c) => {
    const status = statusOf(error);

    return c.json(
      {
        error: status === 500 ? 'internal_error' : AppError.parseError(error).message,
      },
      status,
    );
  })
  .put(
    '/envelopes/:envelopeId/sender',
    sValidator('param', ZEnvelopeParamsSchema),
    sValidator('json', ZSenderRequestSchema),
    async (c) => {
      const { envelopeId } = c.req.valid('param');
      const { name, email } = c.req.valid('json');

      await setHillEnvelopeSender({
        teamId: c.get('hillTeamId'),
        envelopeId,
        name,
        email,
      });

      return c.json({
        ok: true,
      });
    },
  )
  .post('/authoring-sessions', sValidator('json', ZAuthoringSessionRequestSchema), async (c) => {
    const { envelopeId } = c.req.valid('json');

    const session = await openHillAuthoringSession({
      teamId: c.get('hillTeamId'),
      apiToken: c.get('hillRawToken'),
      envelopeId,
    });

    return c.json(session);
  });
