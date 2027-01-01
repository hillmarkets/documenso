import { RecipientRole, SigningStatus, WebhookScope } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  holdEnvelopeBranchesToFirmBoundary,
  isVoidRefusedAfterLastSignature,
  isWebhookDeliverableForFirm,
  NO_FIRMS,
  withoutSigningTokens,
} from './firm-boundary';

const branches = [
  {
    userId: 7,
  },
  {
    teamId: 3,
  },
];

describe('holdEnvelopeBranchesToFirmBoundary', () => {
  it('leaves every branch as upstream wrote it when no team is a firm', () => {
    expect(holdEnvelopeBranchesToFirmBoundary(branches, 3, NO_FIRMS)).toBe(branches);
  });

  it('holds a firm team to its own envelopes on every branch', () => {
    const held = holdEnvelopeBranchesToFirmBoundary(branches, 3, {
      isFirmTeam: true,
      firmTeamIds: [3, 9],
    });

    expect(held).toEqual([
      {
        AND: [
          {
            userId: 7,
          },
          {
            teamId: 3,
          },
        ],
      },
      {
        AND: [
          {
            teamId: 3,
          },
          {
            teamId: 3,
          },
        ],
      },
    ]);
  });

  it("keeps any other team out of every firm's envelopes", () => {
    const held = holdEnvelopeBranchesToFirmBoundary(branches, 3, {
      isFirmTeam: false,
      firmTeamIds: [9, 11],
    });

    expect(held[0]).toEqual({
      AND: [
        {
          userId: 7,
        },
        {
          teamId: {
            notIn: [9, 11],
          },
        },
      ],
    });
  });
});

describe('isVoidRefusedAfterLastSignature', () => {
  const signer = (signingStatus: SigningStatus, role: RecipientRole = RecipientRole.SIGNER) => ({
    role,
    signingStatus,
  });

  it('refuses once every recipient who must act has signed, a CC aside', () => {
    expect(
      isVoidRefusedAfterLastSignature([
        signer(SigningStatus.SIGNED),
        signer(SigningStatus.SIGNED, RecipientRole.APPROVER),
        signer(SigningStatus.NOT_SIGNED, RecipientRole.CC),
      ]),
    ).toBe(true);
  });

  it('allows a void while anyone still has to sign, or with nobody to sign', () => {
    expect(isVoidRefusedAfterLastSignature([signer(SigningStatus.SIGNED), signer(SigningStatus.NOT_SIGNED)])).toBe(
      false,
    );
    expect(isVoidRefusedAfterLastSignature([signer(SigningStatus.NOT_SIGNED, RecipientRole.CC)])).toBe(false);
  });
});

describe('isWebhookDeliverableForFirm', () => {
  it("delivers only to the firm's own team webhooks", () => {
    expect(isWebhookDeliverableForFirm({ scope: WebhookScope.TEAM, teamId: 3 }, 3)).toBe(true);
    expect(isWebhookDeliverableForFirm({ scope: WebhookScope.TEAM, teamId: 4 }, 3)).toBe(false);
    expect(isWebhookDeliverableForFirm({ scope: WebhookScope.ORGANISATION, teamId: null }, 3)).toBe(false);
    expect(isWebhookDeliverableForFirm({ scope: WebhookScope.INSTANCE, teamId: null }, 3)).toBe(false);
  });
});

describe('withoutSigningTokens', () => {
  it("empties every recipient's token in both recipient lists and keeps everything else", () => {
    const recipient = {
      id: 1,
      email: 'a@example.com',
      token: 'signs-the-document',
    };

    const out = withoutSigningTokens({
      title: 'SPA',
      Recipient: [recipient],
      recipients: [recipient],
    });

    expect(out).toEqual({
      title: 'SPA',
      Recipient: [
        {
          ...recipient,
          token: '',
        },
      ],
      recipients: [
        {
          ...recipient,
          token: '',
        },
      ],
    });
    expect(JSON.stringify(out)).not.toContain('signs-the-document');
  });
});
