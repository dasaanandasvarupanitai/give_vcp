# Project Hard Rules — give_vcp (Proctored Classroom)

These rules override everything else in this repository. Every chat session must obey them.

## 1. DATABASE — ABSOLUTE RULE

**Never read-modify, write, create, or delete ANY Firestore document without the user's explicit permission, given at that moment, for that specific action.**

This covers ALL collections — the portal's AND this app's:

- **Portal collections (READ-ONLY, no exceptions):** `batches`, `users`, `enrollments`, `Batches_Students`, `Hosts_Admins`, anything else owned by the student portal. The app must never write to these. Never run a script that writes them.
- **App-owned collections also protected:** `Rooms`, `WaitingRoom`, `LiveSessions`, `active_sessions`, `ClassArchive`, `room_commands`, `room_hands`, `room_messages`, and any new collection. The RUNNING APP may write these during normal use (that is the app working, approved by the user). But ZCode — the agent — must not run any script, API call, or command that creates, edits, or deletes documents in ANY collection without asking first and receiving a yes.
- Diagnostic scripts must be read-only by default. If a task seems to need a one-off write (cleanup, migration, seeding, index changes, rules publish), STOP: describe exactly what would be written/deleted, in which collection, then wait for explicit permission.
- Publishing Firestore security rules replaces the whole ruleset — same rule applies: never publish without explicit permission.

## 2. Guests never touch batch data

Every Google account not enrolled in a batch is a guest. Guests must never cause any write to portal data (`batches`, `users`, `enrollments`) — not a mark, not a flag, nothing. Guest queue entries live only in the app's own `WaitingRoom` collection and vanish after admission/denial.

## 3. Evidence before claims

Report only what logs, tests, or running commands prove. If not verified, say "not verified". Same-symptom repeat after a partial fix is not acceptable — test every layer first.

## 4. Consent for features

New features or UI changes need the plan presented and the user's explicit yes first. Bug fixes proceed autonomously — but never in a way that writes the database (see rule 1).
