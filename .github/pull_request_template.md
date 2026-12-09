## Change and ownership

Describe the user-visible result, owning domain, access policy and any schema/contract rollout. Link the issue or design.

## Validation

- [ ] Bun 1.4.5 and Node 22; frozen install; `VITEST_MAX_WORKERS=2` locally
- [ ] `bun run check:fast`, `bun run knip`, focused `bun run vitest run <files>`
- [ ] Opened as a draft; marked ready only when it should run the full `verify` CI
- [ ] Describe failures, skipped checks, remaining limits and any required root-owned CI/Preview/live acceptance

## Screenshots and interaction evidence

- [ ] Changed UI: desktop and mobile; loading, empty, error, pending and success states
- [ ] Changed interaction: keyboard/focus and relevant money/access/refund regression
- [ ] Protected UI uses actual local Clerk authentication; component actors are identified separately
- [ ] Keep authenticated state/traces private; attach only reviewed evidence safe to share
- [ ] Or explain why no rendered UI changed

See [ARCHITECTURE.md](../ARCHITECTURE.md). Record runtime and deployment evidence separately from static gates.
