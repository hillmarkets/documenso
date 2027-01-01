import { DocumentStatus } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import {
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
  const envelope = {
    status: DocumentStatus.DRAFT,
    title: 'Agreement',
    envelopeItems: [{ id: 'envelope_item_1' }],
    recipients: [{ id: 7, email: 'a@example.com', name: 'Ada', role: 'SIGNER' }],
  };

  const payload = {
    data: {
      title: 'Agreement',
      envelopeItems: [{ id: 'envelope_item_1' }],
      recipients: [{ id: 7, email: 'a@example.com', name: 'Ada', role: 'SIGNER' }],
    },
    fileCount: 0,
    contentImageCount: 0,
  };

  it('accepts a save that echoes the envelope back', () => {
    expect(findHillEmbeddedEditViolation(envelope, payload)).toBeNull();
  });

  it('refuses a new recipient, a removed recipient and an edited one', () => {
    const added = {
      ...payload.data,
      recipients: [...payload.data.recipients, { email: 'b@example.com', role: 'SIGNER' }],
    };
    const removed = { ...payload.data, recipients: [] };
    const edited = { ...payload.data, recipients: [{ id: 7, email: 'x@example.com', name: 'Ada', role: 'SIGNER' }] };

    for (const data of [added, removed, edited]) {
      expect(findHillEmbeddedEditViolation(envelope, { ...payload, data })).toMatch(/recipients/);
    }
  });

  it('refuses an uploaded or replaced PDF, a dropped document and a sent envelope', () => {
    const replaced = { ...payload.data, envelopeItems: [{ id: 'envelope_item_1', replaceFileIndex: 0 }] };

    expect(findHillEmbeddedEditViolation(envelope, { ...payload, data: replaced, fileCount: 1 })).toMatch(/uploaded/);
    expect(
      findHillEmbeddedEditViolation(envelope, { ...payload, data: { ...payload.data, envelopeItems: [] } }),
    ).toMatch(/documents/);
    expect(findHillEmbeddedEditViolation({ ...envelope, status: DocumentStatus.PENDING }, payload)).toMatch(/draft/);
  });
});
