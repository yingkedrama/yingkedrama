import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, transaction } from '@shortvideo/database';
import { episodes } from '../src/repositories/content';

test('episode source filenames follow the current replacement, while editorial titles remain stable', async (t) => {
  t.after(() => pool.end());
  const rollback = new Error('rollback fixture');
  await assert.rejects(
    transaction(async (db) => {
      const drama = randomUUID(),
        episode = randomUUID();
      await db.query('INSERT INTO dramas(id,title) VALUES($1,$2)', [
        drama,
        '文件名测试',
      ]);
      await db.query(
        'INSERT INTO episodes(id,drama_id,episode_no,title) VALUES($1,$2,1,$3)',
        [episode, drama, '独立编辑的分集标题'],
      );
      const assets: string[] = [];
      for (const name of ['first.mp4', 'replacement.mov']) {
        const upload = randomUUID(),
          asset = randomUUID();
        await db.query(
          `INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at,episode_id,mime_type,original_name)
        VALUES($1,'video','test',$2,1,1,'verified','test',now()+interval '1 hour',$3,'video/mp4',$4)`,
          [upload, upload, episode, name],
        );
        await db.query(
          'INSERT INTO media_assets(id,upload_session_id) VALUES($1,$2)',
          [asset, upload],
        );
        assets.push(asset);
      }
      await db.query('UPDATE episodes SET media_asset_id=$2 WHERE id=$1', [
        episode,
        assets[0],
      ]);
      assert.equal(
        (await episodes(drama, false, db))[0]?.sourceFilename,
        'first.mp4',
      );
      await db.query(
        'UPDATE episodes SET pending_media_asset_id=$2 WHERE id=$1',
        [episode, assets[1]],
      );
      const replacement = (await episodes(drama, false, db))[0];
      assert.equal(replacement?.sourceFilename, 'replacement.mov');
      assert.equal(replacement?.title, '独立编辑的分集标题');
      await db.query(
        'UPDATE episodes SET media_asset_id=pending_media_asset_id,pending_media_asset_id=NULL WHERE id=$1',
        [episode],
      );
      assert.equal(
        (await episodes(drama, false, db))[0]?.sourceFilename,
        'replacement.mov',
      );
      throw rollback;
    }),
    (error) => error === rollback,
  );
});
