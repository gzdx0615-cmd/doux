'use strict';

const assert = require('assert');
const p = require('../src/parser');

let passed = 0;
function test(name, fn) {
  return Promise.resolve().then(fn).then(() => {
    passed++;
    console.log(`  ✓ ${name}`);
  }).catch((e) => {
    console.error(`  ✗ ${name}\n    ${e.stack || e.message}`);
    process.exitCode = 1;
  });
}

(async () => {
  console.log('parser.test.js');

  await test('识别 X 链接 + 提取 ID', async () => {
    const r = p.detectLinks('看 https://x.com/foo/status/1234567890123456789 这个');
    assert.equal(r.length, 1);
    assert.equal(r[0].platform, 'x');
    assert.equal(r[0].id, '1234567890123456789');
  });

  await test('识别 twitter.com / i/web 形式', async () => {
    const r = p.detectLinks('https://twitter.com/i/web/status/9876543210');
    assert.equal(r.length, 1);
    assert.equal(r[0].id, '9876543210');
  });

  await test('识别抖音多种链接', async () => {
    const urls = [
      'https://v.douyin.com/abcXYZ/',
      'https://www.douyin.com/video/7123456789012345678',
      'https://iesdouyin.com/share/video/6987654321098765432/',
    ];
    const r = p.detectLinks(urls.join(' '));
    assert.equal(r.length, 3);
    assert(r.every((x) => x.platform === 'douyin'));
  });

  await test('去重 + 忽略无关文本', async () => {
    const r = p.detectLinks('无链接文本');
    assert.equal(r.length, 0);
    const dup = p.detectLinks('https://x.com/a/status/111 https://x.com/a/status/111');
    assert.equal(dup.length, 1);
  });

  await test('hasSupportedLink', async () => {
    assert.equal(p.hasSupportedLink('https://x.com/a/status/1'), true);
    assert.equal(p.hasSupportedLink('hello'), false);
  });

  await test('getByPath 点路径取值', async () => {
    const o = { data: { media: ['a', 'b'] } };
    assert.deepEqual(p.getByPath(o, 'data.media'), ['a', 'b']);
    assert.equal(p.getByPath(o, 'data.missing'), undefined);
    assert.equal(p.getByPath(o, ''), o);
  });

  // 在线测试是可选的：推文地址由环境变量提供，仓库里不保存任何真实链接。
  //   PARSE_TEST_TWEET=https://x.com/<账号>/status/<id> npm test
  await test('[在线] parseX 真实推文（需设置 PARSE_TEST_TWEET）', async () => {
    const known = process.env.PARSE_TEST_TWEET;
    if (!known) {
      console.log('      (跳过：未设置 PARSE_TEST_TWEET)');
      return;
    }
    try {
      const r = await p.parseX({ platform: 'x', url: known });
      assert.equal(r.platform, 'x');
      assert(Array.isArray(r.items));
      if (r.items.length) {
        assert(r.items.every((i) => ['image', 'video'].includes(i.kind)), 'kind 应为 image/video');
      }
      console.log(`      (在线返回 ${r.items.length} 项媒体)`);
    } catch (e) {
      if (/HTTP 4|超时|abort|fetch failed|ENOTFOUND/i.test(e.message)) {
        console.log(`      (跳过：接口/网络不可用 — ${e.message})`);
      } else {
        throw e;
      }
    }
  });

  console.log(`\n完成：${passed} 项通过`);
})();
