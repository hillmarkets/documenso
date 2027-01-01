import { prisma } from '@documenso/prisma';

import { AppError, AppErrorCode } from '../../errors/app-error';
import { buildBrandingLogoData } from '../branding/store-branding-logo';
import { decodeHillFirmLogoPng } from './firm-logo';

/**
 * Hill fork: a firm's logo on its emails and signing pages. With no logo the team's branding stays off, so the Hill
 * wordmark shows, as it does for every other team.
 */

const getFirmTeamSettingsId = async (teamId: number) => {
  const firm = await prisma.hillLighthouseFirm.findUnique({
    where: {
      teamId,
    },
    select: {
      id: true,
    },
  });

  if (!firm) {
    throw new AppError(AppErrorCode.NOT_FOUND, {
      message: 'Not a Lighthouse firm team',
    });
  }

  const team = await prisma.team.findUniqueOrThrow({
    where: {
      id: teamId,
    },
    select: {
      teamGlobalSettingsId: true,
    },
  });

  return team.teamGlobalSettingsId;
};

export const setHillFirmLogo = async (teamId: number, logoPngBase64: string | null) => {
  const settingsId = await getFirmTeamSettingsId(teamId);

  if (logoPngBase64 === null) {
    await prisma.teamGlobalSettings.update({
      where: {
        id: settingsId,
      },
      data: {
        brandingEnabled: false,
        brandingLogo: '',
        brandingLogoDark: '',
      },
    });

    return;
  }

  const logo = decodeHillFirmLogoPng(logoPngBase64);
  const brandingLogo = await buildBrandingLogoData(new File([logo], 'logo.png', { type: 'image/png' }));

  await prisma.teamGlobalSettings.update({
    where: {
      id: settingsId,
    },
    data: {
      brandingEnabled: true,
      brandingLogo,
      brandingLogoDark: '',
    },
  });
};

export const getHillFirmBranding = async (teamId: number) => {
  const settings = await prisma.teamGlobalSettings.findUniqueOrThrow({
    where: {
      id: await getFirmTeamSettingsId(teamId),
    },
    select: {
      brandingEnabled: true,
      brandingLogo: true,
    },
  });

  return {
    hasLogo: settings.brandingEnabled === true && settings.brandingLogo !== '',
  };
};
