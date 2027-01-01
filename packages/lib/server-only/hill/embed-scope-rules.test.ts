import { DocumentStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
  type EmbeddedEditPayload,
  type EmbeddedEditStored,
  findHillEmbeddedEditViolation,
  getHillAuthoringScopeFromPath,
  hillEnvelopeScope,
  isHillScopedPresignAllowed,
} from './embed-scope-rules';

describe('Hill firm embedded authoring scope', () => {
  it('names the envelope the edit page opens, and nothing for any other page', () => {
    expect(getHillAuthoringScopeFromPath('/embed/v2/authoring/envelope/edit/envelope_abc123')).toBe(
      'envelopeId:envelope_abc123',
    );
    expect(getHillAuthoringScopeFromPath('/embed/v2/authoring/envelope/create')).toBeUndefined();
    expect(
      getHillAuthoringScopeFromPath('/embed/v2/authoring/envelope/edit/envelope_abc/../../create'),
    ).toBeUndefined();
  });

  it('lets a scoped token act only on the envelope it names, and leaves an unscoped one alone', () => {
    const scope = hillEnvelopeScope('envelope_a');

    expect(isHillScopedPresignAllowed(scope, hillEnvelopeScope('envelope_a'))).toBe(true);
    expect(isHillScopedPresignAllowed(scope, hillEnvelopeScope('envelope_b'))).toBe(false);
    expect(isHillScopedPresignAllowed(scope, undefined)).toBe(false);
    expect(isHillScopedPresignAllowed(undefined, undefined)).toBe(true);
  });
});

describe('Hill firm embedded edit: only fields may change', () => {
  const stored: EmbeddedEditStored = {
    status: DocumentStatus.DRAFT,
    title: 'Agreement',
    externalId: null,
    visibility: 'EVERYONE',
    folderId: null,
    authOptions: { globalAccessAuth: [], globalActionAuth: [] },
    documentMeta: { subject: null, allowDictateNextSigner: false, redirectUrl: null, emailSettings: null },
    envelopeItems: [{ id: 'envelope_item_1', title: 'a.pdf', order: 1 }],
    recipients: [{ id: 7, email: 'a@example.com', name: 'Ada', role: 'SIGNER', signingOrder: null, authOptions: null }],
    contents: [],
    attachments: [],
    fields: [{ id: 1, fieldMeta: { type: 'text', text: '' } }],
  };

  // What the editor sends for an untouched envelope, plus one field that moved.
  const echo = (): EmbeddedEditPayload => ({
    data: {
      title: 'Agreement',
      externalId: null,
      visibility: 'EVERYONE',
      globalAccessAuth: [],
      globalActionAuth: [],
      folderId: null,
      contents: [],
      envelopeItems: [{ id: 'envelope_item_1', title: 'a.pdf', order: 1 }],
      recipients: [
        {
          id: 7,
          email: 'a@example.com',
          name: 'Ada',
          role: 'SIGNER',
          actionAuth: [],
          fields: [{ id: 1, fieldMeta: { type: 'text', text: '' } }],
        },
      ],
      attachments: [],
    },
    meta: { subject: undefined, allowDictateNextSigner: false, redirectUrl: undefined, emailSettings: null },
    fileCount: 0,
    contentImageCount: 0,
  });

  const withData = (data: Record<string, unknown>): EmbeddedEditPayload => {
    const payload = echo();

    return { ...payload, data: { ...payload.data, ...data } } as EmbeddedEditPayload;
  };

  it('accepts the echo, and a field added, moved or deleted', () => {
    expect(findHillEmbeddedEditViolation(stored, echo())).toBeNull();

    const fields = [{ id: 1, fieldMeta: { type: 'text', text: '' } }, { fieldMeta: { type: 'text', text: '' } }];
    const added = echo();
    added.data.recipients[0].fields = fields;
    expect(findHillEmbeddedEditViolation(stored, added)).toBeNull();

    const deleted = echo();
    deleted.data.recipients[0].fields = [];
    expect(findHillEmbeddedEditViolation(stored, deleted)).toBeNull();
  });

  it('refuses meta that differs, most of all dictating the next signer', () => {
    for (const meta of [
      { allowDictateNextSigner: true },
      { redirectUrl: 'https://evil.example.com' },
      { subject: 'Hello' },
      { emailSettings: { recipientSigningRequest: false } },
      { distributionMethod: 'NONE' },
    ]) {
      expect(findHillEmbeddedEditViolation(stored, { ...echo(), meta })).toMatch(/setting/);
    }
  });

  it('refuses contents, a new externalId, and envelope settings', () => {
    const contents = [
      { id: 'c1', envelopeItemId: 'envelope_item_1', contentMeta: { type: 'text' }, dataContentId: null },
    ];

    expect(findHillEmbeddedEditViolation(stored, withData({ contents }))).toMatch(/contents/);
    expect(findHillEmbeddedEditViolation(stored, withData({ externalId: 'colleague-send' }))).toMatch(/settings/);
    expect(findHillEmbeddedEditViolation(stored, withData({ visibility: 'ADMIN' }))).toMatch(/settings/);
    expect(findHillEmbeddedEditViolation(stored, withData({ folderId: 'folder_x' }))).toMatch(/settings/);
    expect(findHillEmbeddedEditViolation(stored, withData({ globalActionAuth: ['PASSWORD'] }))).toMatch(/settings/);
    expect(findHillEmbeddedEditViolation(stored, withData({ title: 'Other' }))).toMatch(/title/);
  });

  it('refuses any recipient change, signing order and action auth included', () => {
    const recipient = echo().data.recipients[0];

    for (const changed of [
      { ...recipient, signingOrder: 2 },
      { ...recipient, actionAuth: ['PASSWORD'] },
      { ...recipient, email: 'x@example.com' },
      { ...recipient, role: 'APPROVER' },
    ]) {
      expect(findHillEmbeddedEditViolation(stored, withData({ recipients: [changed] }))).toMatch(/recipients/);
    }

    expect(findHillEmbeddedEditViolation(stored, withData({ recipients: [] }))).toMatch(/recipients/);
    expect(
      findHillEmbeddedEditViolation(
        stored,
        withData({ recipients: [recipient, { email: 'b@example.com', role: 'SIGNER', fields: [] }] }),
      ),
    ).toMatch(/recipients/);
  });

  it('refuses a read-only field with a value filled in, but keeps a stored one that was already so', () => {
    const readOnly = { type: 'text', text: 'Approved by Hill', readOnly: true };
    const payload = echo();
    payload.data.recipients[0].fields = [{ id: 1, fieldMeta: readOnly }];

    expect(findHillEmbeddedEditViolation(stored, payload)).toMatch(/read-only/);

    const already = { ...stored, fields: [{ id: 1, fieldMeta: readOnly }] };
    expect(findHillEmbeddedEditViolation(already, payload)).toBeNull();
  });

  it('refuses a duplicated id that hides a dropped one, and accepts a reorder of the same set', () => {
    const two: EmbeddedEditStored = {
      ...stored,
      envelopeItems: [
        { id: 'a', title: 'a.pdf', order: 1 },
        { id: 'b', title: 'b.pdf', order: 2 },
      ],
      attachments: [
        { id: 'x', type: 'link', label: 'x', data: 'https://x.example.com' },
        { id: 'y', type: 'link', label: 'y', data: 'https://y.example.com' },
      ],
    };
    const base = withData({
      envelopeItems: [
        { id: 'a', title: 'a.pdf', order: 1 },
        { id: 'b', title: 'b.pdf', order: 2 },
      ],
      attachments: two.attachments,
    });

    expect(findHillEmbeddedEditViolation(two, base)).toBeNull();

    const reordered = withData({ ...base.data, envelopeItems: [...base.data.envelopeItems].reverse() });
    expect(findHillEmbeddedEditViolation(two, reordered)).toBeNull();

    const duplicatedItems = withData({
      ...base.data,
      envelopeItems: [
        { id: 'a', title: 'a.pdf', order: 1 },
        { id: 'a', title: 'a.pdf', order: 1 },
      ],
    });
    expect(findHillEmbeddedEditViolation(two, duplicatedItems)).toMatch(/documents/);

    const duplicatedAttachments = withData({
      ...base.data,
      attachments: [two.attachments[0], two.attachments[0]],
    });
    expect(findHillEmbeddedEditViolation(two, duplicatedAttachments)).toMatch(/attachments/);

    const recipient = echo().data.recipients[0];
    const twoRecipients: EmbeddedEditStored = {
      ...stored,
      recipients: [...stored.recipients, { ...stored.recipients[0], id: 8, email: 'b@example.com' }],
    };
    expect(findHillEmbeddedEditViolation(twoRecipients, withData({ recipients: [recipient, recipient] }))).toMatch(
      /recipients/,
    );
  });

  it('refuses an uploaded or replaced PDF, a dropped document and a sent envelope', () => {
    const replaced = withData({
      envelopeItems: [{ id: 'envelope_item_1', title: 'a.pdf', order: 1, replaceFileIndex: 0 }],
    });

    expect(findHillEmbeddedEditViolation(stored, { ...replaced, fileCount: 1 })).toMatch(/uploaded/);
    expect(findHillEmbeddedEditViolation(stored, withData({ envelopeItems: [] }))).toMatch(/documents/);
    expect(findHillEmbeddedEditViolation({ ...stored, status: DocumentStatus.PENDING }, echo())).toMatch(/draft/);
  });
});
