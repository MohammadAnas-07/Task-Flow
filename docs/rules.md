# Rules

Binding for every chunk. Read with `docs/memory.md` before starting work.

## Scope
- Product name stays **Task Flow**. Never rename (no "FlowForge").
- Evolve the existing app. Never rewrite a working feature. Refactor only what the chunk needs.
- Do exactly one chunk from `docs/phases.md` per session. Stop when it is done.
- Docs-only chunks change no app code.

## Code
- Never use `eval`, `new Function`, `vm` with user input, or `child_process` with user input.
- Workflow definitions are data. Run them only through a registered node executor.
- Validate every input on the server (express-validator now, Zod for new modules). Client checks are for comfort only.
- Check membership or ownership on every read, update and delete. Hiding a button is not security.
- Use `crypto.randomBytes` or `crypto.randomUUID` for tokens, codes and IDs. Never `Math.random`.
- No secrets in code, logs, commits, chat or test fixtures. `.env.example` holds fake values only.
- Never log passwords, tokens, cookies, OAuth codes or raw request bodies.
- Keep the existing layout (routes, controllers, services, validators, lib). New subsystems go in `server/src/modules/<name>/`.
- Existing code is JavaScript. New code follows the same language until the TypeScript decision in `memory.md` is made.
- Use an installed library before adding a dependency. Justify every new dependency in the chunk report.
- No empty `catch`. Users see generic errors; details go to server logs.
- Prisma migrations must be additive first (expand, migrate, contract). A destructive step needs its own approved chunk.

## Tests
- Every chunk adds or updates tests for what it changes.
- Security fixes need an attack test: it fails before the fix and passes after.
- Bug fixes need a regression test.
- Mark a COVERAGE item `DONE` only after a test or a recorded manual check proves it.

## Git and CI
- Branch per chunk: `chunk-<n>-<slug>`. Never commit to `main` directly.
- Conventional Commits: `feat:`, `fix:`, `docs:`, `test:`, `ci:`, `refactor:`, `chore:`. One logical change per commit.
- **CI must be green** before asking for review. Locally mirror CI: `npm ci && npm test` in `server/`, `npm ci && npm run build` in `client/` (plus lint once it exists).
- CI runs only on PRs to `main` and pushes to `main`. A branch needs a PR before remote CI runs.
- Never merge. The owner reviews and merges.
- No separate docs-only PRs. memory.md/COVERAGE.md updates go in the same chunk PR. Post-merge status fixes go in the next chunk's branch.
- Never force-push `main`. Never skip hooks.

## End of every chunk
1. Run build, lint and tests. Fix failures.
2. Update `docs/COVERAGE.md` statuses and `docs/memory.md`.
3. Send the short report: files changed, what was done, what was fixed, tests/CI result, manual to-dos, risks/decisions.
4. Wait for review.

## Token saving
- Read `docs/memory.md` and this file first. Read other docs only when the chunk needs them.
- Read only the files the chunk touches. No repeated full-repo reads.
- Search with grep or glob before opening files. Open large files by line range.
- Keep command output short: use `tail`, `head` or `--silent`. No giant logs, no full lockfiles.
- Do not paste whole files into chat. Show changed lines only.
- Record facts you learned in `memory.md` so the next session does not re-discover them.
