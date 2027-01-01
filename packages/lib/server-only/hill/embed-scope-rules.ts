import { DocumentStatus } from '@prisma/client';

/**
 * Hill fork: a Lighthouse firm's field editor session. The rep's browser holds a presign token for one envelope, so
 * the token must open that envelope and nothing else, and the editor it opens must only place fields.
 *
 * Upstream checks a scope claim only where the call site passes a `scope`. Every other call site (create, upload,
 * file reads, the authoring layout) accepts a scoped token for anything its team holds. These rules close that for a
 * firm's team and leave every other team's tokens as they were.
 */

export const hillEnvelopeScope = (envelopeId: string) => `envelopeId:${envelopeId}`;

const EDIT_PATH = /^\/embed\/v2\/authoring\/envelope\/edit\/(envelope_[A-Za-z0-9]+)\/?$/;

/**
 * The scope a request to the authoring layout is acting on: its envelope for the edit page, none for any other page.
 */
export const getHillAuthoringScopeFromPath = (pathname: string) => {
  const match = EDIT_PATH.exec(pathname);

  return match ? hillEnvelopeScope(match[1]) : undefined;
};

/**
 * A token with no scope is left alone: only someone holding the team's API token can make one. A scoped token is
 * for the one thing it names, so it's refused wherever the request isn't acting on exactly that.
 */
export const isHillScopedPresignAllowed = (claimedScope: string | undefined, actingOnScope: string | undefined) =>
  !claimedScope || claimedScope === actingOnScope;

export type EmbeddedEditEnvelope = {
  status: DocumentStatus;
  title: string;
  envelopeItems: { id: string }[];
  recipients: { id: number; email: string; name: string; role: string }[];
};

export type EmbeddedEditPayload = {
  data: {
    title?: string;
    envelopeItems: { id: string; index?: number; replaceFileIndex?: number }[];
    recipients: { id?: number; email: string; name?: string | null; role: string }[];
  };
  fileCount: number;
  contentImageCount: number;
};

/**
 * What a field-placing session may not change, or `null` when the save only moves fields: no new or replaced PDF,
 * no envelope item added or dropped, no recipient added, dropped or edited, and only while the envelope is a draft.
 * The editor's feature flags hide those controls, but they arrive in the URL hash, so the server holds the line.
 */
export const findHillEmbeddedEditViolation = (envelope: EmbeddedEditEnvelope, payload: EmbeddedEditPayload) => {
  if (envelope.status !== DocumentStatus.DRAFT) {
    return 'Fields can only be placed while the envelope is a draft';
  }

  if (payload.fileCount > 0 || payload.contentImageCount > 0) {
    return 'Files can not be uploaded from this editor';
  }

  const { data } = payload;

  const sameItems =
    data.envelopeItems.length === envelope.envelopeItems.length &&
    data.envelopeItems.every(
      (item) =>
        item.index === undefined &&
        item.replaceFileIndex === undefined &&
        envelope.envelopeItems.some((existing) => existing.id === item.id),
    );

  if (!sameItems) {
    return 'The documents can not be changed from this editor';
  }

  const sameRecipients =
    data.recipients.length === envelope.recipients.length &&
    data.recipients.every((recipient) => {
      const existing = envelope.recipients.find((candidate) => candidate.id === recipient.id);

      return (
        existing !== undefined &&
        existing.email === recipient.email &&
        existing.name === (recipient.name ?? '') &&
        existing.role === recipient.role
      );
    });

  if (!sameRecipients) {
    return 'The recipients can not be changed from this editor';
  }

  if (data.title !== undefined && data.title !== envelope.title) {
    return 'The title can not be changed from this editor';
  }

  return null;
};
