import { prisma } from '@documenso/prisma';
import { UserSecurityAuditLogType } from '@prisma/client';
import type { ApiRequestMetadata } from '../../universal/extract-request-metadata';

export type UpdateProfileOptions = {
  userId: number;
  name: string;
  signature: string;
  requestMetadata?: ApiRequestMetadata;
};

export const updateProfile = async ({ userId, name, signature, requestMetadata }: UpdateProfileOptions) => {
  // Existence check
  await prisma.user.findFirstOrThrow({
    where: {
      id: userId,
    },
  });

  await prisma.$transaction(async (tx) => {
    await tx.userSecurityAuditLog.create({
      data: {
        userId,
        type: UserSecurityAuditLogType.ACCOUNT_PROFILE_UPDATE,
        userAgent: requestMetadata?.requestMetadata.userAgent,
        ipAddress: requestMetadata?.requestMetadata.ipAddress,
      },
    });

    await tx.user.update({
      where: {
        id: userId,
      },
      data: {
        name,
        signature,
      },
    });
  });
};
