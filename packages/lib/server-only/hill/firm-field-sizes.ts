import { FieldType } from '@prisma/client';

/**
 * Hill fork: the smallest a field may be when it is placed from a `{{signature, r1}}` marker in a Lighthouse firm's
 * PDF. The marker's own text is a few words wide, so a field sized to it prints a signature tiny and cuts a name
 * short. Sizes are percentages of the page; on a Letter page (612 x 792 pt) a signature is 153 x 40 pt.
 */

export type FieldMinimumSize = {
  minWidthPercent: number;
  minHeightPercent: number;
};

export type FieldMinimumSizeResolver = (type: FieldType) => FieldMinimumSize | undefined;

export type FieldBox = {
  positionX: number;
  positionY: number;
  width: number;
  height: number;
};

const SIGNATURE_SIZE: FieldMinimumSize = {
  minWidthPercent: 25,
  minHeightPercent: 5,
};

const LINE_SIZE: FieldMinimumSize = {
  minWidthPercent: 25,
  minHeightPercent: 2.5,
};

const DATE_SIZE: FieldMinimumSize = {
  minWidthPercent: 15,
  minHeightPercent: 2.5,
};

const HILL_FIRM_MINIMUM_SIZES: Partial<Record<FieldType, FieldMinimumSize>> = {
  [FieldType.SIGNATURE]: SIGNATURE_SIZE,
  [FieldType.FREE_SIGNATURE]: SIGNATURE_SIZE,
  [FieldType.INITIALS]: SIGNATURE_SIZE,
  [FieldType.NAME]: LINE_SIZE,
  [FieldType.EMAIL]: LINE_SIZE,
  [FieldType.TEXT]: LINE_SIZE,
  [FieldType.DATE]: DATE_SIZE,
};

export const hillFirmMinimumFieldSize: FieldMinimumSizeResolver = (type) => HILL_FIRM_MINIMUM_SIZES[type];

/**
 * Grows a field to the minimum, then moves it back so it stays on the page. With no minimum the box comes back
 * untouched, which is what keeps Hill's own teams exactly as before.
 */
export const applyHillMinimumFieldSize = (box: FieldBox, minimum: FieldMinimumSize | undefined): FieldBox => {
  if (!minimum) {
    return box;
  }

  const width = Math.min(100, Math.max(box.width, minimum.minWidthPercent));
  const height = Math.min(100, Math.max(box.height, minimum.minHeightPercent));

  return {
    positionX: Math.max(0, Math.min(box.positionX, 100 - width)),
    positionY: Math.max(0, Math.min(box.positionY, 100 - height)),
    width,
    height,
  };
};
