import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BackendImageJobQueue,
  buildJobResultFromProvider,
  normalizeJobType,
} from './imageJobQueue.ts';

test('BackendImageJobQueue enforces pending -> processing -> completed lifecycle and owner isolation', () => {
  const queue = new BackendImageJobQueue();
  const { job } = queue.enqueue({
    ownerKey: 'user:alice',
    jobType: 'discover',
    prompt: 'forest sunrise',
    aspectRatio: '16:9',
    style: 'photorealistic',
    quality: 'standard',
    variations: 1,
  });

  assert.equal(job.status, 'pending');
  assert.equal(queue.getOwned(job.id, 'user:bob'), null);
  assert.equal(queue.listOwned('user:bob').length, 0);
  assert.equal(queue.getOwned(job.id, 'user:alice')?.status, 'pending');

  assert.equal(queue.markProcessing(job.id), true);
  assert.equal(queue.getOwned(job.id, 'user:alice')?.status, 'processing');
  assert.equal(queue.getOwned(job.id, 'user:alice')?.attempts, 1);

  const payload = buildJobResultFromProvider({
    provider: 'free_photo',
    model: 'flickr',
    images: [
      {
        mimeType: 'image/jpeg',
        data: 'ZmFrZQ==',
        width: 1024,
        height: 681,
        provider: 'free_photo',
        model: 'flickr',
        aspectRatio: '16:9',
        quality: 'standard',
        style: 'photorealistic',
        mode: 'search',
        source: 'flickr',
        license: 'PDM',
      },
    ],
  });
  assert.equal(queue.complete(job.id, payload), true);

  const finished = queue.getOwned(job.id, 'user:alice');
  assert.equal(finished?.status, 'completed');
  assert.equal(finished?.provider_used, 'free_photo');
  assert.equal(finished?.result_payload?.license, 'PDM');
});

test('BackendImageJobQueue supports abort cancellation and hides failed jobs from other owners', () => {
  const queue = new BackendImageJobQueue();
  const { job, signal } = queue.enqueue({
    ownerKey: 'sid:guest1',
    jobType: 'generate',
    prompt: 'cute golden retriever puppy',
    aspectRatio: '1:1',
    style: 'photorealistic',
    quality: 'standard',
    variations: 1,
  });

  assert.equal(signal.aborted, false);
  assert.equal(queue.cancelAndDeleteOwned(job.id, 'sid:guest2'), false);
  assert.equal(queue.cancelAndDeleteOwned(job.id, 'sid:guest1'), true);
  assert.equal(signal.aborted, true);
  assert.equal(queue.getOwned(job.id, 'sid:guest1'), null);

  const j2 = queue.enqueue({
    ownerKey: 'sid:guest1',
    jobType: 'discover',
    prompt: 'missing photo',
    aspectRatio: '1:1',
    style: 'photorealistic',
    quality: 'standard',
    variations: 1,
  }).job;
  assert.equal(queue.fail(j2.id, 'not_found', 'No matching photo found.'), true);
  assert.equal(queue.getOwned(j2.id, 'sid:guest1')?.status, 'failed');
  assert.equal(queue.getOwned(j2.id, 'sid:guest1')?.error_code, 'not_found');
  assert.equal(queue.getOwnerCounts('sid:guest1').failed, 1);
});

test('normalizeJobType maps search and reference image edits accurately', () => {
  assert.equal(normalizeJobType('search', false), 'discover');
  assert.equal(normalizeJobType('discover', false), 'discover');
  assert.equal(normalizeJobType('generate', true), 'edit');
  assert.equal(normalizeJobType('remove_bg', true), 'remove_bg');
  assert.equal(normalizeJobType('enhance', false), 'enhance');
  assert.equal(normalizeJobType('variation', false), 'variation');
  assert.equal(normalizeJobType(undefined, false), 'generate');
});
