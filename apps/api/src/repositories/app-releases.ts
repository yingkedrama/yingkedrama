import { query } from '@shortvideo/database';
import type { Db } from '@shortvideo/database';
import type { AppRelease } from '@shortvideo/contracts';
export interface ReleaseRow extends AppRelease {
  bucket: string;
  objectKey: string | null;
  verificationToken: string | null;
  expiresAt: Date;
}
export const columns = `id,package_name AS "packageName",version_code AS "versionCode",version_name AS "versionName",size_bytes AS "sizeBytes",sha256,certificate_sha256 AS "certificateSha256",min_sdk AS "minSdk",notes,min_supported_version_code AS "minSupportedVersionCode",status,row_version::text AS "rowVersion",(to_jsonb(created_at)#>>'{}') AS "createdAt",bucket,object_key AS "objectKey",verification_token AS "verificationToken",expires_at AS "expiresAt"`;
export const findRelease = async (id: string, db?: Db) =>
  (
    await query<ReleaseRow>(
      `SELECT ${columns} FROM app_releases WHERE id=$1`,
      [id],
      db,
    )
  )[0];
export const listReleases = () =>
  query<AppRelease>(
    `SELECT id,package_name AS "packageName",version_code AS "versionCode",version_name AS "versionName",size_bytes AS "sizeBytes",sha256,certificate_sha256 AS "certificateSha256",min_sdk AS "minSdk",notes,min_supported_version_code AS "minSupportedVersionCode",status,row_version::text AS "rowVersion",(to_jsonb(created_at)#>>'{}') AS "createdAt",
      (SELECT jsonb_build_object('status',n.status,'attempts',n.attempts,'error',n.last_error,
        'taskId',n.provider_task_id,'sentAt',n.sent_at)
       FROM app_release_notifications n WHERE n.release_id=app_releases.id
       ORDER BY n.release_revision DESC LIMIT 1) AS notification
      FROM app_releases ORDER BY created_at DESC,id DESC LIMIT 50`,
  );
export const activeRelease = async (packageName: string) =>
  (
    await query<ReleaseRow>(
      `SELECT ${columns} FROM app_releases WHERE package_name=$1 AND channel='direct_android' AND status='published'`,
      [packageName],
    )
  )[0];
