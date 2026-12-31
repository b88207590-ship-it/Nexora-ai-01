import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ModelUpdateService } from './modelUpdateService.ts';

describe('ModelUpdateService', () => {
  it('discovers new models, flags deprecated ones, gates deployment behind verification, and supports rollback', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-models-test-'));
    try {
      const svc = new ModelUpdateService(dir, 'registry.json');
      const initial = svc.getSnapshot().providers.find((p) => p.providerId === 'gemini')!;
      assert.ok(initial.activeModel);

      const diff = svc.ingestDiscoveredModels(
        'gemini',
        ['gemini-3.5-flash', 'gemini-1.0-pro', 'text-embedding-004'],
        'Test catalog check',
      );
      assert.ok(diff.discoveredNew.includes('gemini-3.5-flash'));
      assert.ok(diff.deprecated.includes('gemini-1.0-pro'));
      // Embeddings model must be excluded from chat candidates
      assert.ok(!diff.discoveredNew.includes('text-embedding-004'));

      // Deploying an unverified model MUST fail
      const blocked = svc.deployApprovedModel('gemini', 'gemini-3.5-flash', 'admin');
      assert.equal(blocked.ok, false);

      // Verify then deploy
      const verified = svc.recordVerification('gemini', 'gemini-3.5-flash', true, 'OK', 'admin');
      assert.equal(verified.status, 'approved');

      const deployed = svc.deployApprovedModel('gemini', 'gemini-3.5-flash', 'admin');
      assert.equal(deployed.ok, true);
      assert.equal(deployed.activeModel, 'gemini-3.5-flash');

      // Rollback restores original working model
      const rolled = svc.rollbackModel('gemini', 'admin');
      assert.equal(rolled.ok, true);
      assert.equal(rolled.activeModel, initial.activeModel);
      assert.ok(svc.getSnapshot().history.some((h) => h.action === 'rollback'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
