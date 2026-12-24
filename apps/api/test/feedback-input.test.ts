import test from 'node:test';
import assert from 'node:assert/strict';
import {
  dramaInput,
  creatorDramaInput,
  officialGroupInput,
} from '@shortvideo/contracts';
test('reject title delimiters after trimming in both studios', () => {
  for (const schema of [dramaInput, creatorDramaInput]) {
    for (const title of [
      '《长夜微光》',
      '  《长夜微光',
      '长夜微光》 ',
      '〈长夜微光〉',
    ])
      assert.equal(schema.safeParse({ title }).success, false);
    assert.equal(
      schema.parse({ title: '  我的《青春》日记 ' }).title,
      '我的《青春》日记',
    );
  }
});
test('group settings require an official invitation and a group number when enabled', () => {
  const input = {
    enabled: true,
    revision: 0,
    name: '测试',
    number: '12345678',
    url: 'https://qm.qq.com/q/example',
  };
  assert.equal(officialGroupInput.safeParse(input).success, true);
  for (const url of [
    '',
    'https://qm.qq.com.example.org/join',
    'https://qun.qq.com@example.org/',
    'javascript:alert(1)',
  ])
    assert.equal(
      officialGroupInput.safeParse({ ...input, url }).success,
      false,
    );
  assert.equal(
    officialGroupInput.safeParse({ ...input, number: '' }).success,
    false,
  );
  assert.equal(
    officialGroupInput.safeParse({
      ...input,
      enabled: false,
      number: '',
      url: '',
    }).success,
    true,
  );
});
