import { FieldType } from '@prisma/client';
import { describe, expect, it } from 'vitest';

import { applyHillMinimumFieldSize, hillFirmMinimumFieldSize } from './firm-field-sizes';

// A `{{signature, r1}}` marker on a Letter page: 60 x 12 pt, as percentages.
const markerBox = {
  positionX: 10,
  positionY: 10,
  width: (60 / 612) * 100,
  height: (12 / 792) * 100,
};

const sizeFor = (type: FieldType, box = markerBox) => applyHillMinimumFieldSize(box, hillFirmMinimumFieldSize(type));

describe('Hill firm minimum field sizes', () => {
  it('grows a marker-sized signature to the floor and leaves its position alone', () => {
    expect(sizeFor(FieldType.SIGNATURE)).toEqual({
      positionX: 10,
      positionY: 10,
      width: 25,
      height: 5,
    });
  });

  it('keeps a field that is already larger than the floor', () => {
    const large = { positionX: 10, positionY: 10, width: 50, height: 10 };

    expect(sizeFor(FieldType.SIGNATURE, large)).toEqual(large);
  });

  it('moves a grown field back onto the page at the right and bottom edges', () => {
    const corner = { ...markerBox, positionX: 95, positionY: 99 };

    expect(sizeFor(FieldType.SIGNATURE, corner)).toEqual({
      positionX: 75,
      positionY: 95,
      width: 25,
      height: 5,
    });
  });

  it('sizes by type', () => {
    expect(sizeFor(FieldType.DATE)).toMatchObject({ width: 15, height: 2.5 });
    expect(sizeFor(FieldType.NAME)).toMatchObject({ width: 25, height: 2.5 });
  });

  it('leaves a field with no minimum exactly as it was, which is every team that is not a firm', () => {
    expect(hillFirmMinimumFieldSize(FieldType.CHECKBOX)).toBeUndefined();
    expect(applyHillMinimumFieldSize(markerBox, undefined)).toBe(markerBox);
  });
});
