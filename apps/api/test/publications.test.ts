import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { pool, transaction } from '@shortvideo/database';
import * as posts from '../src/repositories/publications';
import { updates } from '../src/repositories/creator-support';
test('creator publications enforce ownership, revisions and independent interactions', async (t) => {
  t.after(() => pool.end());
  const prefix = randomUUID(),
    viewer = randomUUID();
  const ids = {
    creator: randomUUID(),
    cover: randomUUID(),
    cpCover: randomUUID(),
    drama: randomUUID(),
    upload: randomUUID(),
    media: randomUUID(),
    version: randomUUID(),
    paid: randomUUID(),
    free: randomUUID(),
  };
  const rollback = new Error('rollback fixture');
  await assert.rejects(
    transaction(async (db) => {
      await db.query(
        "INSERT INTO users(id,display_name,account_kind,creator_enabled) VALUES($1,'创作者','registered',true),($2,'观众','registered',true)",
        [ids.creator, viewer],
      );
      await db.query(
        "INSERT INTO operation_assets(id,source,bucket,object_key,mime_type,size_bytes,width,height,sha256,created_by_actor) VALUES($1,'generated','fixture-covers',$2,'image/png',100,100,100,repeat('a',64),'test'),($3,'generated','fixture-covers',$4,'image/png',100,90,120,repeat('a',64),'test')",
        [ids.cover, prefix + '.png', ids.cpCover, prefix + '-cp.png'],
      );
      await db.query(
        "INSERT INTO dramas(id,title,summary,status,published_at,cover_asset_id,creator_user_id,creator_bound_at) VALUES($1,'测试剧集','剧情简介','published',now(),$2,$3,now())",
        [ids.drama, ids.cover, ids.creator],
      );
      await db.query(
        "INSERT INTO upload_sessions(id,kind,bucket,object_key,expected_bytes,actual_bytes,status,created_by_actor,expires_at) VALUES($1,'video','fixture-source',$2,100,100,'verified','test',now()+interval '1 hour')",
        [ids.upload, prefix + '.mp4'],
      );
      await db.query(
        "INSERT INTO media_assets(id,upload_session_id,status) VALUES($1,$2,'validated')",
        [ids.media, ids.upload],
      );
      await db.query(
        "INSERT INTO media_versions(id,media_asset_id,version_no,template_version,status) VALUES($1,$2,1,'fixture','ready')",
        [ids.version, ids.media],
      );
      await db.query(
        "INSERT INTO media_outputs(media_version_id,profile,format,bucket,object_key,size_bytes,duration_ms,width,height,video_codec) VALUES($1,'main','hls','fixture-output',$2,100,5000,100,160,'h264')",
        [ids.version, prefix + '/index.m3u8'],
      );
      await db.query(
        "INSERT INTO media_hls(media_version_id,wrapped_key,playlist,segment_count) VALUES($1,'{}','#EXTM3U',1)",
        [ids.version],
      );
      await db.query(
        "INSERT INTO episodes(id,drama_id,episode_no,title,media_asset_id,active_media_version_id,status,published_at,access_policy) VALUES($1,$3,1,'付费',$4,$5,'published',now(),'paid'),($2,$3,2,'免费',$4,$5,'published',now(),'free')",
        [ids.paid, ids.free, ids.drama, ids.media, ids.version],
      );

      const input = { dramaId: ids.drama, episodeNo: 2, body: '新动态' },
        key = randomUUID();
      assert.equal(await posts.target(db, viewer, input), undefined);
      assert.equal(
        await posts.target(db, ids.creator, { ...input, episodeNo: 3 }),
        undefined,
      );
      assert.equal(
        (await posts.target(db, ids.creator, input))?.episode,
        ids.free,
      );
      const create = () => posts.insert(db, ids.creator, key, input, ids.free);
      const image = Buffer.from('fixture');
      const first = await posts.saveBackground(ids.creator, image, db);
      assert(first);
      assert.deepEqual(await posts.readBackground(first.id, db), image);
      const second = await posts.saveBackground(ids.creator, image, db);
      assert(second);
      assert.notEqual(first.id, second.id);
      assert.deepEqual(await posts.backgroundInfo(ids.creator, db), second);
      await posts.clearBackground(ids.creator, db);
      assert.equal(await posts.readBackground(second.id, db), undefined);
      const row = await create();
      assert(row);
      assert.deepEqual(await create(), row);
      const id = row.id;
      assert(!(await posts.change(db, viewer, id, 0, null, null)));
      assert(await posts.change(db, ids.creator, id, 0, input, ids.free));
      assert(!(await posts.change(db, ids.creator, id, 0, null, null)));
      const like = () => posts.like(db, id, viewer, true);
      assert.equal((await like()).likeCount, 1);
      assert.equal((await like()).likeCount, 1);
      const reply = () => posts.reply(db, id, viewer, key, '喜欢');
      const comment = await reply();
      assert(comment);
      assert.deepEqual(await reply(), comment);
      const feed = () => updates(ids.creator, viewer, null, true, db);
      assert.equal((await posts.list(ids.creator, null, false, db))[0]?.id, id);
      assert.equal((await posts.list(viewer, null, false, db)).length, 0);
      assert(
        (await posts.list(null, null, true, db)).some(
          (c) => c.id === comment.id,
        ),
      );
      const rows = await feed();
      assert.equal(rows.length, 2);
      assert.equal(rows.find((r) => r.manual)?.commentCount, 1);
      assert.equal(rows.find((r) => !r.manual)?.likeCount, 0);
      assert.equal(
        (await updates(ids.creator, viewer, null, false, db)).length,
        1,
      );
      assert(await posts.moderate(db, true, comment.id, 0, true));
      assert.equal((await posts.replies(db, id, null)).length, 0);
      assert(await posts.moderate(db, true, comment.id, 1, false));
      assert.equal((await posts.replies(db, id, null)).length, 1);
      assert(await posts.moderate(db, false, id, 1, true));
      assert(!(await posts.visible(db, id)));
      assert.equal((await feed()).length, 1);
      assert(await posts.moderate(db, false, id, 2, false));
      assert(await posts.visible(db, id));
      assert(await posts.change(db, ids.creator, id, 3, null, null));
      assert(!(await posts.visible(db, id)));
      throw rollback;
    }),
    (e) => e === rollback,
  );
});
