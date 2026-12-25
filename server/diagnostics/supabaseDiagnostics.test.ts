import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildEnvSummary,
  EXPECTED_TABLES,
  extractColumnsFromOpenApi,
} from './supabaseDiagnostics.ts';

describe('supabaseDiagnostics', () => {
  it('extracts sorted column names from OpenAPI definitions and components schemas', () => {
    const doc = {
      definitions: {
        user_memories: {
          properties: {
            user_id: { type: 'string' },
            content: { type: 'string' },
            id: { type: 'string' },
          },
        },
      },
      components: {
        schemas: {
          nexora_memory: {
            properties: {
              memory: { type: 'string' },
              id: { type: 'string' },
            },
          },
        },
      },
    };
    assert.deepEqual(extractColumnsFromOpenApi(doc, 'user_memories'), [
      'content',
      'id',
      'user_id',
    ]);
    assert.deepEqual(extractColumnsFromOpenApi(doc, 'nexora_memory'), ['id', 'memory']);
    assert.deepEqual(extractColumnsFromOpenApi(doc, 'missing_table'), []);
  });

  it('includes all expected user-requested tables in the inspection catalog', () => {
    for (const table of [
      'user_profiles',
      'nexora_memory',
      'user_memories',
      'conversations',
      'conversation_messages',
      'conversation_history',
      'conversation_summaries',
      'memory_embeddings',
      'projects',
      'agents',
      'tasks',
      'task_steps',
      'task_events',
      'api_provider_settings',
      'usage_logs',
      'scheduled_jobs',
      'audit_logs',
    ]) {
      assert.ok(EXPECTED_TABLES.includes(table), `Missing expected table ${table}`);
    }
  });

  it('buildEnvSummary never returns raw secret values', () => {
    const summary = buildEnvSummary();
    const serialized = JSON.stringify(summary);
    assert.ok(!serialized.includes('sb_secret_'));
    assert.ok(!serialized.includes('AIza'));
    assert.ok(!serialized.includes('sk-'));
    assert.equal(typeof summary.hasPublishableKey, 'boolean');
    assert.equal(typeof summary.hasServerKey, 'boolean');
  });
});
