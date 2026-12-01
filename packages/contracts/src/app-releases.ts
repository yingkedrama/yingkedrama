import { z } from 'zod';
export const appReleaseInput = z
  .object({
    versionName: z
      .string()
      .regex(/^\d+\.\d+\.\d+(?:[.-][A-Za-z0-9.-]+)?$/)
      .max(40),
    versionCode: z.number().int().min(1).max(2147483647),
    sizeBytes: z.number().int().min(100).max(67108864),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    notes: z.string().trim().min(1).max(5000),
  })
  .strict();
export const appReleasePublishInput = z
  .object({
    rowVersion: z.string().regex(/^[1-9]\d{0,17}$/),
    status: z.enum(['published', 'revoked']),
    minSupportedVersionCode: z.number().int().min(1).max(2147483647),
    notes: z.string().trim().min(1).max(5000),
  })
  .strict();
export interface AppRelease {
  id: string;
  packageName: string;
  versionCode: number;
  versionName: string;
  sizeBytes: number;
  sha256: string;
  certificateSha256: string | null;
  minSdk: number | null;
  notes: string;
  minSupportedVersionCode: number;
  status:
    | 'uploading'
    | 'verifying'
    | 'ready'
    | 'published'
    | 'revoked'
    | 'cancelled';
  rowVersion: string;
  createdAt: string;
}
export interface AppUpdate {
  releaseId: string;
  packageName: string;
  versionCode: number;
  versionName: string;
  sizeBytes: number;
  sha256: string;
  certificateSha256: string;
  minSdk: number;
  notes: string;
  required: boolean;
  downloadUrl: string;
}
