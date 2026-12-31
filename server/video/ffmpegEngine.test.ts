import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildFfmpegArgs,
  buildSrtContent,
  formatSrtTimestamp,
  hasValidVideoMagicBytes,
  safeJobPath,
  sanitizeDownloadFilename,
} from './ffmpegEngine.ts';
import { sanitizeVideoEditPlan } from './videoEditPlanner.ts';

test('safeJobPath blocks path traversal outside baseDir', () => {
  const base = '/tmp/nexora-test-base';
  assert.equal(safeJobPath(base, 'job1', 'output.mp4'), '/tmp/nexora-test-base/job1/output.mp4');
  assert.throws(() => safeJobPath(base, '..', 'etc', 'passwd'));
});

test('hasValidVideoMagicBytes validates MP4 ftyp and WebM EBML headers', () => {
  const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x00, 0x00, 0x00]);
  const fake = Buffer.from('not-a-video-file-at-all');
  assert.equal(hasValidVideoMagicBytes(mp4), true);
  assert.equal(hasValidVideoMagicBytes(webm), true);
  assert.equal(hasValidVideoMagicBytes(fake), false);
});

test('formatSrtTimestamp and buildSrtContent produce valid SRT blocks', () => {
  assert.equal(formatSrtTimestamp(65.342), '00:01:05,342');
  const srt = buildSrtContent([{ startSec: 0, endSec: 2.5, text: 'Hello NEXORA' }]);
  assert.match(srt, /1\n00:00:00,000 --> 00:00:02,500\nHello NEXORA/);
});

test('buildFfmpegArgs generates safe H.264/AAC MP4 export arguments with filters', () => {
  const plan = sanitizeVideoEditPlan(
    {
      trimStartSec: 0.5,
      trimEndSec: 5.5,
      aspectRatio: '9:16',
      colorPreset: 'cinematic',
      speed: 1.25,
      fadeInSec: 0.4,
      fadeOutSec: 0.4,
      enhanceQuality: true,
      muteAudio: false,
      subtitles: [{ startSec: 0, endSec: 2, text: 'Demo' }],
    },
    10,
  );
  const args = buildFfmpegArgs({
    inputPath: '/tmp/in.mp4',
    outputPath: '/tmp/out.mp4',
    plan,
    probe: { durationSec: 10, width: 1280, height: 720, hasAudio: true },
    srtPath: '/tmp/captions.srt',
  });
  assert.ok(args.includes('libx264'));
  assert.ok(args.includes('aac'));
  assert.ok(args.includes('+faststart'));
  const vf = args[args.indexOf('-vf') + 1];
  assert.match(vf, /crop=1080:1920/);
  assert.match(vf, /hqdn3d/);
  assert.match(vf, /setpts=PTS\/1\.250/);
  assert.match(vf, /subtitles=/);
});

test('sanitizeDownloadFilename strips dangerous chars and keeps .mp4 extension', () => {
  assert.equal(sanitizeDownloadFilename('../../my clip!!.mov'), 'my_clip-edited.mp4');
});
