const { readFileSync } = require('node:fs');
const { File } = require('node:buffer');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');

const source = readFileSync('p/hidden-memo/tampermonkey/userscripts/social-media.user.js', 'utf8');
const context = vm.createContext({ URL, File });
const extraction = source.slice(source.indexOf('  function parsePostUrl('), source.indexOf('  function scanPagePayloads('));
vm.runInContext(extraction, context);
vm.runInContext(source.slice(source.indexOf('  const mediaFormats ='), source.indexOf('  function requestMediaFile(')), context);
const helperStatus = readFileSync('p/hidden-memo/social-media/helper-status.js', 'utf8');
vm.runInContext(helperStatus.slice(helperStatus.indexOf('  function versionParts('), helperStatus.indexOf('  function render(')), context);

test('compares installed and available versions numerically without prompting for a downgrade', () => {
  assert.equal(context.isNewer('1.2.10', '1.2.9'), true);
  assert.equal(context.isNewer('1.2.1', '1.2.0'), true);
  assert.equal(context.isNewer('1.2.1', '1.2.1'), false);
  assert.equal(context.isNewer('1.2', '1.2.0'), false);
  assert.equal(context.isNewer('1.2.1', '1.3.0'), false);
  assert.equal(context.isNewer('invalid', '1.2.0'), false);
  assert.equal(context.scriptVersion('<!-- page unavailable -->'), null);
});

test('keeps the helper version fallback and installation page metadata in sync with the actual script version', () => {
  const latest = context.scriptVersion(source);
  const page = readFileSync('p/hidden-memo/social-media/index.html', 'utf8');
  const collection = readFileSync('p/hidden-memo/tampermonkey/index.html', 'utf8');
  assert.equal(source.match(/const HELPER_VERSION = '([^']+)'/)[1], latest);
  assert.equal(page.match(/data-latest-version="([^"]+)"/)[1], latest);
  assert.ok(collection.includes(`social-media.user.js?v=${latest}`));
});

const image = 'https://scontent.cdninstagram.com/one.jpg';
const largerImage = 'https://scontent.cdninstagram.com/one-large.jpg';
const video = 'https://scontent.fbcdn.net/two.mp4';

test('normalizes post links while retaining Instagram share parameters and rejecting deceptive domains', () => {
  const instagram = context.parsePostUrl('공유 링크 https://instagram.com/reel/Abc_123/?igsh=tracking');
  assert.equal(instagram.code, 'Abc_123');
  assert.equal(instagram.url, 'https://www.instagram.com/reel/Abc_123/?igsh=tracking');
  const privatePost = context.parsePostUrl('https://instagram.com/example/p/Def456/?img_index=3&igsh=shared');
  assert.equal(privatePost.code, 'Def456');
  assert.equal(privatePost.url, 'https://www.instagram.com/example/p/Def456/?igsh=shared');
  const threads = context.parsePostUrl('https://www.threads.net/@example/post/Def-456?xmt=tracking');
  assert.equal(threads.platform, 'threads');
  assert.equal(threads.url, 'https://www.threads.com/@example/post/Def-456');
  assert.equal(context.parsePostUrl('https://instagram.com.evil.example/p/Abc/'), null);
  assert.equal(context.parsePostUrl('https://instagram.com/example/'), null);
  assert.equal(context.mediaUrl('https://cdninstagram.com.evil.example/file.jpg'), null);
});

test('recognizes an individual story and pins a resolved shared link to its exact numeric ID', () => {
  const share = context.parsePostUrl('https://www.instagram.com/share/F-j5MyDfC');
  const story = context.parsePostUrl('https://www.instagram.com/stories/example/4056215841875288070/?jplx=shared');
  const next = context.parsePostUrl('https://www.instagram.com/stories/example/4056215841875288071/');
  assert.equal(share.kind, 'share');
  assert.equal(story.kind, 'story');
  assert.equal(story.code, '4056215841875288070');
  assert.equal(context.matchesTarget(story, share), true);
  assert.equal(context.matchesTarget(next, story), false);
  assert.equal(context.parsePostUrl('https://www.instagram.com/stories/highlights/12345/'), null);
});

test('retains a long private Instagram permalink while matching the underlying media identity', () => {
  const code = 'DcBk1Rak2R8';
  const fullCode = code + 'HCelaT-gGjaAjkorDf6FfuaZyqg0';
  const fullUrl = `https://www.instagram.com/p/${fullCode}/?cnvx=shared`;
  const target = context.parsePostUrl(fullUrl);
  assert.equal(target.code, fullCode);
  assert.equal(target.url, fullUrl);
  assert.equal(context.mediaIdentifier(target), code);
  assert.equal(context.matchesTarget(context.parsePostUrl(`https://instagram.com/p/${code}/`), target), true);
  assert.equal(context.matchesTarget(context.parsePostUrl('https://instagram.com/p/DcBk1Rak2R9/'), target), false);
  const payload = [
    { code: 'DcBk1Rak2R9', display_url: 'https://scontent.cdninstagram.com/unrelated.jpg' },
    { code, pk: context.shortcodeId(code), display_url: image }
  ];
  const result = context.findPostMedia(payload, fullCode, 'post', 'instagram');
  assert.equal(result.complete, true);
  assert.equal(result.items[0].url, image);
  const file = context.responseFile(target, { type: 'image', url: image }, 0, {
    status: 200, response: new Blob(['fixture'], { type: 'image/jpeg' })
  });
  assert.equal(file.name, 'instagram-DcBk1Rak2R8-01.jpg');
});

test('reads the requested story ID among other stories without choosing an adjacent item', () => {
  const requested = '4056215841875288070';
  const payload = { data: { reels_media: [{ items: [
    { pk: '4056215841875288071', media_type: 1, image_versions2: { candidates: [{ url: image }] } },
    { id: requested + '_123', media_type: 2, video_versions: [{ url: video }] }
  ] }] } };
  const result = context.findPostMedia(payload, requested, 'story');
  assert.equal(result.complete, true);
  assert.deepEqual(Array.from(result.items, item => [item.type, item.url]), [['video', video]]);
  assert.equal(context.findPostMedia(payload, '4056215841875288072', 'story'), null);
});

test('selects the requested mixed carousel in order and the highest resolution versions', () => {
  const payload = {
    data: [
      { code: 'Other', display_url: 'https://scontent.cdninstagram.com/unrelated.jpg' },
      { code: 'Target', media_type: 8, carousel_media_count: 2, carousel_media: [
        { media_type: 1, image_versions2: { candidates: [
          { url: image, width: 200, height: 200 },
          { url: largerImage, width: 1080, height: 1080 }
        ] } },
        { media_type: 2, video_versions: [{ url: video }], image_versions2: { candidates: [{ url: image }] } }
      ] }
    ]
  };
  const result = context.findPostMedia(payload, 'Target');
  assert.equal(result.complete, true);
  assert.deepEqual(Array.from(result.items, item => [item.type, item.url]), [
    ['image', largerImage], ['video', video]
  ]);
  assert.equal(result.items[1].preview, image);
  assert.equal(context.findPostMedia(payload, 'Missing'), null);
});

test('recognizes numeric media IDs and GraphQL sidecar children', () => {
  const id = context.shortcodeId('Abc_123');
  const result = context.findPostMedia({ data: {
    id: id + '_123', __typename: 'GraphSidecar', edge_sidecar_to_children: { edges: [
      { node: { display_url: image } },
      { node: { is_video: true, video_url: video, display_url: image } }
    ] }
  } }, 'Abc_123');
  assert.equal(result.complete, true);
  assert.equal(result.items.length, 2);
  assert.equal(result.items[1].type, 'video');
});

test('an album cover and a video poster cannot be reported as a complete download', () => {
  const payload = [
    { code: 'Target', media_type: 8, carousel_media_count: 3, display_url: image },
    { code: 'Target', display_url: image }
  ];
  const cover = context.findPostMedia(payload, 'Target');
  assert.equal(cover.complete, false);
  assert.equal(cover.expected, 3);
  const poster = context.findPostMedia({ code: 'Video', media_type: 2, display_url: image }, 'Video');
  assert.equal(poster, null);
});

test('parses prefixed GraphQL responses and nested JSON safely', () => {
  const response = context.parsePayload('for (;;);' + JSON.stringify({
    serialized: JSON.stringify({ code: 'Target', video_url: video, is_video: true })
  }));
  const result = context.findPostMedia(response, 'Target');
  assert.equal(result.items[0].url, video);
  assert.equal(context.parsePayload('<html>Login</html>'), null);
});

test('builds native share files with the original media type and matching extension', () => {
  const target = { platform: 'instagram', code: 'Post' };
  const photo = context.responseFile(target, { type: 'image', url: image }, 0, {
    status: 200, response: new Blob(['fixture'], { type: 'image/png' })
  });
  assert.equal(photo.name, 'instagram-Post-01.png');
  assert.equal(photo.type, 'image/png');
  assert.equal(photo.size, 7);
  const movie = context.responseFile(target, { type: 'video', url: video }, 1, {
    status: 200, response: new Blob(['fixture'], { type: 'application/octet-stream' }),
    responseHeaders: 'Content-Type: video/mp4\r\n'
  });
  assert.equal(movie.name, 'instagram-Post-02.mp4');
  assert.equal(movie.type, 'video/mp4');
});

test('rejects login HTML, unexpected media types and incomplete HTTP responses before sharing', () => {
  const target = { platform: 'threads', code: 'Post' };
  const item = { type: 'video', url: video };
  for (const response of [
    { status: 200, response: new Blob(['login'], { type: 'text/html' }) },
    { status: 200, response: new Blob(['photo'], { type: 'image/jpeg' }) },
    { status: 206, response: new Blob(['partial'], { type: 'video/mp4' }) }
  ]) {
    assert.throws(() => context.responseFile(target, item, 0, response));
  }
});
