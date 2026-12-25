# NEXORA AI Firestore Security Specification

## Data Invariants
1. Every document under `/users/{userId}` is strictly private to the authenticated owner (`request.auth.uid == userId`).
2. Every `Conversation`, `Message`, and `McpServer` document must include an immutable `ownerId` matching `request.auth.uid`.
3. Every `Message` must reference its parent `conversationId` identically to the path wildcard and verify the parent conversation exists and belongs to the same user.
4. No arbitrary/shadow fields are allowed on `create` (`hasAll` + `hasOnly`) or `update` (`affectedKeys().hasOnly(...)`).
5. Every string field is strictly type- and size-bounded; every document ID matches `^[a-zA-Z0-9_\-]+$` (<= 128 chars).
6. Timestamps (`createdAt`, `updatedAt`) are strictly verified against `request.time` on write, and `createdAt` is immutable on update.
7. All `allow list` rules enforce `resource.data.ownerId == request.auth.uid` so queries cannot bypass ownership.
8. No OAuth access tokens, passwords, or API keys are ever persisted in Firestore.

## Dirty Dozen Adversarial Payloads
1. Cross-user conversation read: User A tries `GET /users/{userB}/conversations/c1` -> DENIED.
2. Cross-user conversation list: User A queries `/users/{userB}/conversations` -> DENIED.
3. Identity spoofing on create: User A writes `ownerId: userB` -> DENIED.
4. Shadow field injection: User A creates conversation with `isAdmin: true` -> DENIED.
5. Parent mismatch message: Write message with `conversationId: "other"` under `conversations/c1` -> DENIED.
6. Orphan message write: Write message under nonexistent conversation `conversations/ghost` -> DENIED.
7. Oversized ID poisoning: Document ID length 1500 chars -> DENIED.
8. Oversized title/content poisoning: Title length 500 chars or content length 100KB -> DENIED.
9. Client timestamp tampering: Create with `createdAt` set to year 2099 -> DENIED.
10. Immutable ownerId mutation: Update conversation changing `ownerId` -> DENIED.
11. Unverified write attempt: Authenticated user with `email_verified: false` attempts write -> DENIED.
12. Invalid MCP URL scheme: Create `mcpServers` doc with `url: "javascript:alert(1)"` -> DENIED.
