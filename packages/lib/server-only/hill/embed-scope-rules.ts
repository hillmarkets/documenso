import { DocumentStatus } from '@prisma/client';

import { ZDocumentEmailSettingsSchema } from '../../types/document-email';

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

export type EmbeddedEditStored = {
  status: DocumentStatus;
  title: string;
  externalId: string | null;
  visibility: string;
  folderId: string | null;
  authOptions: { globalAccessAuth?: unknown[]; globalActionAuth?: unknown[] } | null;
  documentMeta: Record<string, unknown> | null;
  envelopeItems: { id: string; title: string; order: number }[];
  recipients: {
    id: number;
    email: string;
    name: string;
    role: string;
    signingOrder: number | null;
    authOptions: { actionAuth?: unknown[] } | null;
  }[];
  contents: { id: string; envelopeItemId: string; contentMeta: unknown; dataContentId: string | null }[];
  attachments: { id: string; type: string; label: string; data: string }[];
  fields: { id: number; fieldMeta: unknown }[];
};

export type EmbeddedEditPayload = {
  data: {
    title?: string;
    externalId?: string | null;
    visibility?: string;
    globalAccessAuth?: unknown[];
    globalActionAuth?: unknown[];
    folderId?: string | null;
    contents?: {
      id: string;
      envelopeItemId: string;
      contentMeta: unknown;
      dataContentId: string | null;
      imageIndex?: number;
    }[];
    envelopeItems: { id: string; title: string; order: number; index?: number; replaceFileIndex?: number }[];
    recipients: {
      id?: number;
      email: string;
      name?: string | null;
      role: string;
      signingOrder?: number | null;
      actionAuth?: unknown[];
      fields: { id?: number; fieldMeta?: unknown }[];
    }[];
    attachments: { id?: string; type: string; label: string; data: string }[];
  };
  meta?: Record<string, unknown>;
  fileCount: number;
  contentImageCount: number;
};

const stable = (value: unknown): string => {
  if (Array.isArray(value)) {
    return `[${value.map(stable).join(',')}]`;
  }

  if (value !== null && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`)
      .join(',')}}`;
  }

  return JSON.stringify(value ?? null);
};

// Missing, null and the empty string are the same "unset", which is how the editor echoes an unset value back.
const unset = (value: unknown) => (value === undefined || value === null || value === '' ? null : value);

const same = (a: unknown, b: unknown) => stable(unset(a)) === stable(unset(b));

const sameSet = (a: unknown[] | undefined, b: unknown[] | undefined) =>
  stable([...(a ?? [])].map(stable).sort()) === stable([...(b ?? [])].map(stable).sort());

// The same ids, each once: a duplicate would pass a "each one exists" check while the save drops the one it hides.
const sameIds = (payloadIds: (string | number | undefined)[], storedIds: (string | number)[]) =>
  stable([...payloadIds].sort()) === stable([...storedIds].sort());

const PREFILLED_KEYS = ['text', 'value', 'defaultValue'];

const isReadOnlyPrefilled = (fieldMeta: unknown) => {
  if (fieldMeta === null || typeof fieldMeta !== 'object') {
    return false;
  }

  const meta = fieldMeta as Record<string, unknown>;

  if (meta.readOnly !== true) {
    return false;
  }

  const hasText = PREFILLED_KEYS.some((key) => typeof meta[key] === 'string' && meta[key] !== '');
  const hasChecked = Array.isArray(meta.values) && meta.values.some((v) => (v as { checked?: boolean })?.checked);

  return hasText || hasChecked;
};

/**
 * What a field-placing session may not change, or `null` when the save only creates, moves, resizes or deletes
 * fields. It is an allow-list: everything else in the payload must be exactly what is stored, because the editor
 * echoes unchanged values back, and a difference is a refusal. The editor's feature flags hide those controls, but
 * they arrive in the URL hash, so the server holds the line.
 */
export const findHillEmbeddedEditViolation = (stored: EmbeddedEditStored, payload: EmbeddedEditPayload) => {
  const { data, meta } = payload;

  if (stored.status !== DocumentStatus.DRAFT) {
    return 'Fields can only be placed while the envelope is a draft';
  }

  if (payload.fileCount > 0 || payload.contentImageCount > 0) {
    return 'Files can not be uploaded from this editor';
  }

  const sameItems =
    sameIds(
      data.envelopeItems.map((item) => item.id),
      stored.envelopeItems.map((item) => item.id),
    ) &&
    data.envelopeItems.every((item) => {
      const existing = stored.envelopeItems.find((candidate) => candidate.id === item.id);

      return (
        item.index === undefined &&
        item.replaceFileIndex === undefined &&
        existing !== undefined &&
        existing.title === item.title &&
        existing.order === item.order
      );
    });

  if (!sameItems) {
    return 'The documents can not be changed from this editor';
  }

  const sameRecipients =
    sameIds(
      data.recipients.map((recipient) => recipient.id),
      stored.recipients.map((recipient) => recipient.id),
    ) &&
    data.recipients.every((recipient) => {
      const existing = stored.recipients.find((candidate) => candidate.id === recipient.id);

      return (
        existing !== undefined &&
        existing.email === recipient.email &&
        existing.name === (recipient.name ?? '') &&
        existing.role === recipient.role &&
        same(existing.signingOrder, recipient.signingOrder) &&
        sameSet(existing.authOptions?.actionAuth, recipient.actionAuth)
      );
    });

  if (!sameRecipients) {
    return 'The recipients can not be changed from this editor';
  }

  if (data.title !== undefined && data.title !== stored.title) {
    return 'The title can not be changed from this editor';
  }

  const sameEnvelopeData =
    (data.externalId === undefined || same(data.externalId, stored.externalId)) &&
    (data.visibility === undefined || data.visibility === stored.visibility) &&
    (data.folderId === undefined || same(data.folderId, stored.folderId)) &&
    (data.globalAccessAuth === undefined || sameSet(data.globalAccessAuth, stored.authOptions?.globalAccessAuth)) &&
    (data.globalActionAuth === undefined || sameSet(data.globalActionAuth, stored.authOptions?.globalActionAuth));

  if (!sameEnvelopeData) {
    return 'The envelope settings can not be changed from this editor';
  }

  if (data.contents !== undefined) {
    const sameContents =
      sameIds(
        data.contents.map((content) => content.id),
        stored.contents.map((content) => content.id),
      ) &&
      data.contents.every((content) => {
        const existing = stored.contents.find((candidate) => candidate.id === content.id);

        return (
          existing !== undefined &&
          content.imageIndex === undefined &&
          existing.envelopeItemId === content.envelopeItemId &&
          same(existing.dataContentId, content.dataContentId) &&
          stable(existing.contentMeta) === stable(content.contentMeta)
        );
      });

    if (!sameContents) {
      return 'The contents can not be changed from this editor';
    }
  }

  const sameAttachments =
    sameIds(
      data.attachments.map((attachment) => attachment.id),
      stored.attachments.map((attachment) => attachment.id),
    ) &&
    data.attachments.every((attachment) =>
      stored.attachments.some(
        (existing) =>
          existing.id === attachment.id &&
          existing.type === attachment.type &&
          existing.label === attachment.label &&
          existing.data === attachment.data,
      ),
    );

  if (!sameAttachments) {
    return 'The attachments can not be changed from this editor';
  }

  for (const [key, value] of Object.entries(meta ?? {})) {
    const current = stored.documentMeta?.[key];

    const isSame =
      key === 'emailSettings'
        ? stable(ZDocumentEmailSettingsSchema.parse(value ?? {})) ===
          stable(ZDocumentEmailSettingsSchema.parse(current ?? {}))
        : same(value, current);

    if (!isSame) {
      return `The ${key} setting can not be changed from this editor`;
    }
  }

  for (const recipient of data.recipients) {
    for (const field of recipient.fields) {
      const existing = stored.fields.find((candidate) => candidate.id === field.id);
      const isUnchanged = existing !== undefined && stable(existing.fieldMeta) === stable(field.fieldMeta);

      if (!isUnchanged && isReadOnlyPrefilled(field.fieldMeta)) {
        return 'A field can not be read-only with a value filled in';
      }
    }
  }

  return null;
};
