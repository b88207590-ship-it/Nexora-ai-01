import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { resolveChatPersistencePlan } from './chatPersistence.ts';

describe('resolveChatPersistencePlan', () => {
  it('uses localStorage strictly for unauthenticated guests', () => {
    const plan = resolveChatPersistencePlan({
      hasFirebaseUser: false,
      hasSupabaseUser: false,
      hasSupabaseToken: false,
    });
    assert.deepEqual(plan, {
      mode: 'guest',
      useLocalStorage: true,
      useFirebase: false,
      useSupabase: false,
      primaryReadStore: 'guest',
    });
  });

  it('disables localStorage writes for Supabase-only signed-in users', () => {
    const plan = resolveChatPersistencePlan({
      hasFirebaseUser: false,
      hasSupabaseUser: true,
      hasSupabaseToken: true,
    });
    assert.deepEqual(plan, {
      mode: 'supabase',
      useLocalStorage: false,
      useFirebase: false,
      useSupabase: true,
      primaryReadStore: 'supabase',
    });
  });

  it('falls back to guest mode if Supabase user has no active access token', () => {
    const plan = resolveChatPersistencePlan({
      hasFirebaseUser: false,
      hasSupabaseUser: true,
      hasSupabaseToken: false,
    });
    assert.equal(plan.mode, 'guest');
    assert.equal(plan.useLocalStorage, true);
    assert.equal(plan.useSupabase, false);
  });

  it('uses Firestore without localStorage for Firebase-only users', () => {
    const plan = resolveChatPersistencePlan({
      hasFirebaseUser: true,
      hasSupabaseUser: false,
      hasSupabaseToken: false,
    });
    assert.deepEqual(plan, {
      mode: 'firebase',
      useLocalStorage: false,
      useFirebase: true,
      useSupabase: false,
      primaryReadStore: 'firebase',
    });
  });

  it('uses cloud stores only without localStorage when both auth sessions are active', () => {
    const plan = resolveChatPersistencePlan({
      hasFirebaseUser: true,
      hasSupabaseUser: true,
      hasSupabaseToken: true,
    });
    assert.deepEqual(plan, {
      mode: 'dual',
      useLocalStorage: false,
      useFirebase: true,
      useSupabase: true,
      primaryReadStore: 'firebase',
    });
  });
});
