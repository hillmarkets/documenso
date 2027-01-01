import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import { getHillFirmBranding, setHillFirmLogo } from '@documenso/lib/server-only/hill/firm-branding';
import {
  getHillFirmTeamSettings,
  listHillFirmTeamWebhooks,
  listHillInstanceWebhooks,
  listHillOrganisationWebhooks,
  provisionHillFirm,
  setHillFirmTeamSettings,
} from '@documenso/lib/server-only/hill/provision-firm';
import { getApiTokenByToken } from '@documenso/lib/server-only/public-api/get-api-token-by-token';
import { sValidator } from '@hono/standard-validator';
import { ApiTokenScope } from '@prisma/client';
import { Hono } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';

import type { HonoEnv } from '../../router';

/**
 * Hill fork: provisioning for Lighthouse firms (signing spec decision 4, R1, G1, G2, G6). Instance tokens only.
 * Nothing here is reachable from a team or organisation token, and nothing changes a team that isn't a firm's.
 */

const ZProvisionRequestSchema = z.object({
  orgId: z.string().min(1).max(63),
  firmName: z.string().trim().min(1).max(120),
  webhookUrl: z.string().url(),
  webhookSecret: z.string().min(32).max(256),
});

const ZTeamParamsSchema = z.object({
  teamId: z.coerce.number().int().positive(),
});

const ZOrganisationParamsSchema = z.object({
  organisationId: z.string().min(1),
});

const ZTeamSettingsRequestSchema = z.object({
  includeSigningCertificate: z.boolean(),
  includeAuditLog: z.boolean(),
  envelopeExpirationDays: z.number().int().min(1).max(365),
  reminderDays: z.number().int().min(1).max(30),
});

const ZTeamBrandingRequestSchema = z.object({
  // 256 KB decoded is about 350,000 characters of base64.
  logoPngBase64: z.string().min(1).max(360_000).nullable(),
});

const requireInstanceToken = createMiddleware<HonoEnv>(async (c, next) => {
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
    bypassRateLimit: true,
  }).catch(() => null);

  if (!apiToken) {
    return c.json(
      {
        error: 'unauthorized',
      },
      401,
    );
  }

  if (apiToken.scope !== ApiTokenScope.INSTANCE) {
    return c.json(
      {
        error: 'instance_token_required',
      },
      403,
    );
  }

  await next();
});

export const statusOf = (error: unknown) => {
  const parsed = AppError.parseError(error);

  if (parsed.code === AppErrorCode.NOT_FOUND) {
    return 404;
  }

  if (parsed.code === AppErrorCode.INVALID_BODY || parsed.code === AppErrorCode.INVALID_REQUEST) {
    return 400;
  }

  return 500;
};

export const hillRoute = new Hono<HonoEnv>()
  .use('*', requireInstanceToken)
  .onError((error, c) => {
    const status = statusOf(error);

    return c.json(
      {
        error: status === 500 ? 'internal_error' : AppError.parseError(error).message,
      },
      status,
    );
  })
  .post('/teams', sValidator('json', ZProvisionRequestSchema), async (c) => {
    const { orgId, firmName, webhookUrl, webhookSecret } = c.req.valid('json');

    const result = await provisionHillFirm({
      firmId: orgId,
      firmName,
      webhookUrl,
      webhookSecret,
    });

    return c.json(result);
  })
  .put(
    '/teams/:teamId/settings',
    sValidator('param', ZTeamParamsSchema),
    sValidator('json', ZTeamSettingsRequestSchema),
    async (c) => {
      const { teamId } = c.req.valid('param');

      await setHillFirmTeamSettings(teamId, c.req.valid('json'));

      return c.json({
        ok: true,
      });
    },
  )
  .get('/teams/:teamId/settings', sValidator('param', ZTeamParamsSchema), async (c) => {
    const { teamId } = c.req.valid('param');

    return c.json(await getHillFirmTeamSettings(teamId));
  })
  .put(
    '/teams/:teamId/branding',
    sValidator('param', ZTeamParamsSchema),
    sValidator('json', ZTeamBrandingRequestSchema),
    async (c) => {
      const { teamId } = c.req.valid('param');
      const { logoPngBase64 } = c.req.valid('json');

      await setHillFirmLogo(teamId, logoPngBase64);

      return c.json({
        ok: true,
      });
    },
  )
  .get('/teams/:teamId/branding', sValidator('param', ZTeamParamsSchema), async (c) => {
    const { teamId } = c.req.valid('param');

    return c.json(await getHillFirmBranding(teamId));
  })
  .get('/teams/:teamId/webhooks', sValidator('param', ZTeamParamsSchema), async (c) => {
    const { teamId } = c.req.valid('param');

    return c.json(await listHillFirmTeamWebhooks(teamId));
  })
  .get('/organisations/:organisationId/webhooks', sValidator('param', ZOrganisationParamsSchema), async (c) => {
    const { organisationId } = c.req.valid('param');

    return c.json(await listHillOrganisationWebhooks(organisationId));
  })
  .get('/webhooks', async (c) => c.json(await listHillInstanceWebhooks()));
