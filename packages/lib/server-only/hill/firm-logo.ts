import { AppError, AppErrorCode } from '../../errors/app-error';

/**
 * Hill fork: the checks on a firm's logo before anything is stored. PNG only, so what is stored is what was
 * checked, and small, because the route takes it in a JSON body.
 */

export const HILL_FIRM_LOGO_MAX_BYTES = 256 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export const decodeHillFirmLogoPng = (logoPngBase64: string) => {
  if (!BASE64.test(logoPngBase64) || logoPngBase64.length % 4 !== 0) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: 'The logo must be base64 encoded',
    });
  }

  const logo = Buffer.from(logoPngBase64, 'base64');

  if (logo.length > HILL_FIRM_LOGO_MAX_BYTES) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: 'The logo must be 256 KB or smaller',
    });
  }

  if (logo.length < PNG_SIGNATURE.length || !logo.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new AppError(AppErrorCode.INVALID_BODY, {
      message: 'The logo must be a PNG',
    });
  }

  return logo;
};
