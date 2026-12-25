import assert from 'node:assert/strict';
import test from 'node:test';
import {
  hasValidImageHeader,
  isBlockedPhotoUrl,
  isPrivateIpAddress,
  shouldPreferFreePhotoSearch,
} from './freePhotoSearch.ts';

test('isBlockedPhotoUrl blocks pinterest, watermarked stock hosts, http, and local addresses', () => {
  assert.equal(isBlockedPhotoUrl('https://www.pinterest.com/pin/12345/'), true);
  assert.equal(isBlockedPhotoUrl('https://i.pinimg.com/736x/ab/cd/ef.jpg'), true);
  assert.equal(isBlockedPhotoUrl('https://www.shutterstock.com/image-photo/dog-123.jpg'), true);
  assert.equal(isBlockedPhotoUrl('https://media.gettyimages.com/id/123/photo.jpg'), true);
  assert.equal(isBlockedPhotoUrl('https://images.istockphoto.com/photos/cat.jpg'), true);
  assert.equal(isBlockedPhotoUrl('https://c8.alamy.com/comp/foo.jpg'), true);
  assert.equal(isBlockedPhotoUrl('http://live.staticflickr.com/123/photo.jpg'), true);
  assert.equal(isBlockedPhotoUrl('https://localhost/image.jpg'), true);
  assert.equal(isBlockedPhotoUrl('https://service.internal/image.jpg'), true);
  assert.equal(isBlockedPhotoUrl('not-a-url'), true);

  assert.equal(isBlockedPhotoUrl('https://live.staticflickr.com/65535/12345_b.jpg'), false);
  assert.equal(isBlockedPhotoUrl('https://upload.wikimedia.org/wikipedia/commons/a/ab/Photo.jpg'), false);
  assert.equal(isBlockedPhotoUrl('https://images.rawpixel.com/image_800/photo.jpg'), false);
});

test('isPrivateIpAddress blocks loopback, RFC1918, link-local, and IPv6 local addresses', () => {
  assert.equal(isPrivateIpAddress('127.0.0.1'), true);
  assert.equal(isPrivateIpAddress('10.0.0.5'), true);
  assert.equal(isPrivateIpAddress('192.168.1.10'), true);
  assert.equal(isPrivateIpAddress('169.254.169.254'), true);
  assert.equal(isPrivateIpAddress('172.16.0.1'), true);
  assert.equal(isPrivateIpAddress('::1'), true);
  assert.equal(isPrivateIpAddress('fe80::1'), true);
  assert.equal(isPrivateIpAddress('::ffff:127.0.0.1'), true);

  assert.equal(isPrivateIpAddress('93.184.216.34'), false);
  assert.equal(isPrivateIpAddress('8.8.8.8'), false);
});

test('shouldPreferFreePhotoSearch selects real-world photo queries and skips AI art or edits', () => {
  assert.equal(
    shouldPreferFreePhotoSearch({ rawPrompt: 'ఒక క్యూట్ డాగ్ ఫోటో ఇవ్వు', style: 'photorealistic', mode: 'generate' }),
    true,
  );
  assert.equal(
    shouldPreferFreePhotoSearch({ rawPrompt: 'forest sunrise wallpaper', style: 'photorealistic', mode: 'generate' }),
    true,
  );
  assert.equal(
    shouldPreferFreePhotoSearch({ rawPrompt: 'minimal coffee shop aesthetic', style: 'cinematic', mode: 'generate' }),
    true,
  );

  assert.equal(
    shouldPreferFreePhotoSearch({ rawPrompt: 'modern tech startup logo', style: 'photorealistic', mode: 'generate' }),
    false,
  );
  assert.equal(
    shouldPreferFreePhotoSearch({ rawPrompt: 'cute cat', style: 'anime', mode: 'generate' }),
    false,
  );
  assert.equal(
    shouldPreferFreePhotoSearch({ rawPrompt: 'futuristic dragon', style: '3d', mode: 'generate' }),
    false,
  );
  assert.equal(
    shouldPreferFreePhotoSearch({ rawPrompt: 'అందమైన లోగో తయారు చేయి', style: 'photorealistic', mode: 'generate' }),
    false,
  );
  assert.equal(
    shouldPreferFreePhotoSearch({
      rawPrompt: 'change sky to sunset',
      style: 'photorealistic',
      mode: 'edit',
      hasReferenceImage: true,
    }),
    false,
  );
});

test('hasValidImageHeader validates JPEG, PNG, and WebP headers and rejects small or non-image buffers', () => {
  const jpeg = Buffer.alloc(1200);
  jpeg[0] = 0xff;
  jpeg[1] = 0xd8;
  jpeg[2] = 0xff;
  assert.equal(hasValidImageHeader(jpeg), true);

  const png = Buffer.alloc(1200);
  png[0] = 0x89;
  png[1] = 0x50;
  png[2] = 0x4e;
  png[3] = 0x47;
  assert.equal(hasValidImageHeader(png), true);

  const webp = Buffer.alloc(1200);
  webp.write('RIFF', 0, 'ascii');
  webp.write('WEBP', 8, 'ascii');
  assert.equal(hasValidImageHeader(webp), true);

  const tinyJpeg = Buffer.alloc(200);
  tinyJpeg[0] = 0xff;
  tinyJpeg[1] = 0xd8;
  tinyJpeg[2] = 0xff;
  assert.equal(hasValidImageHeader(tinyJpeg), false);

  const html = Buffer.alloc(1500, 'a');
  html.write('<!DOCTYPE html>', 0, 'ascii');
  assert.equal(hasValidImageHeader(html), false);
});
