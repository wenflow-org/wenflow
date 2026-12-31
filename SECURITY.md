# Security Policy

## Secret Handling

- Never commit real credentials, populated `.env` files, SQLite databases, database backups, logs, or heap dumps.
- Example files must contain obvious placeholders such as `replace-with-your-key`.
- Database API keys and MCP credentials use the versioned AES-256-GCM envelope documented in `DEPLOYMENT.md`.
- Keep `SECRET_ENCRYPTION_KEYS` outside the database and include it in encrypted operational backups.
- Secret audit/rotation is available in the production runtime image without source or ts-node: `docker compose run --rm --no-deps --entrypoint node backend dist/operations/secrets-migration.cli.js [--mode=db|mcp] [--apply]` (audit by default; `--apply` writes). The local `npm run secrets:audit` / `npm run secrets:migrate` commands remain compatible and delegate to the same logic (`backend/src/services/security/secret-migration.service.ts`). Never log or commit key material; rotation output reports counts only.

Run both scans before publishing changes:

```powershell
npm run security:scan:current
npm run security:scan:history
```

The history baseline contains SHA-256 fingerprints only. It does not make an exposed credential safe and must not be used to allow new occurrences in the current tree.

## Quality & Security Baselines

The following checked-in baselines are ratchets: existing debt may shrink, but new occurrences must not increase the recorded counts.

- `.secret-scan-baseline.json` — historical credential fingerprints (SHA-256 only).
- `backend/eslint-boundary-baseline.json` — database-boundary import violations in routes.
- `backend/layering-budget-baseline.json` — oversized non-test backend files (per-directory budgets) and frozen cross-layer imports.
- `backend/service-domain-coupling-baseline.json` — frozen cross-domain runtime imports between backend service domains (`freeze:check`).
- `backend/skills-services-coupling-baseline.json` — frozen `skills <-> services` target module sets with set-diff enforcement (`freeze:check`).
- `backend/route-skill-coupling-baseline.json` — frozen direct `routes -> skills` imports (`freeze:check`).
- `backend/route-input-validation-baseline.json` — route input validation ratchet (`check:runtime-guards`).
- `backend/route-error-envelope-baseline.json` — route error envelope ratchet (`check:runtime-guards`).
- `frontend/filesize-baseline.json` — frozen oversized frontend source files (`freeze:check`).
- `frontend/storage-access-baseline.json` — frontend storage access ratchet (`check:static`).
- `frontend/scripts/token-literal-baseline.json` — raw design-token literals per file（手工迁移工具，当前不在 CI；运行 `npm --prefix frontend run tokens:literals:check` 自查）。
- `prompts/orchestration/_reachability-baseline.json` — declared orchestration field reachability.

Update a baseline only in the same change that removes debt; never regenerate one to hide new violations.

## Credential Exposure Response

1. Revoke or rotate the credential at the provider before changing repository files.
2. Review provider usage logs, source IPs, billing, and suspicious calls.
3. Replace the current-tree value with an obvious placeholder.
4. Record only a one-way fingerprint when a non-rewritten historical baseline is required.
5. Scan the current tree and all reachable Git refs again.
6. Do not test a suspected leaked credential by sending a live API request from a developer machine.

Known historical credential fingerprints requiring provider-side revocation and verification
(same five entries as the history allowlist in `.secret-scan-baseline.json`; all must be revoked/rotated):

- `fcbc76263741`
- `b940ad0f5a28`
- `17c55e919b06`
- `fe378c96ef44`
- `4800af1fb4d4`

## Session, Logout & Proxy Boundaries

- Authentication cookies (`wenflow_token`, `wenflow_refresh_token`, `wenflow_admin_token`) are `HttpOnly`, `SameSite=Strict`, and `Secure` in production; refresh tokens rotate on use, and password change/reset bumps `tokenVersion` and revokes all user sessions (see `backend/src/utils/auth-cookie.ts`, `backend/src/services/auth/`).
- User access tokens carry a `sid` claim bound to a `user_sessions` row. The authentication chain rejects a token whose session is revoked, expired, or whose `tokenVersion` no longer matches (`401 SESSION_INVALID`). `POST /api/auth/logout` revokes the current device's session by refresh token and/or the access token's `sid`, so both access and refresh stop working immediately for that device only. Legacy tokens issued before this change (no `sid`) remain accepted until they expire.
- `TRUST_PROXY` accepts only explicit proxy IPs/CIDRs, a comma-separated list, or a non-negative hop count; invalid values fail startup, and `TRUST_PROXY=true` is rejected in production. When `ADMIN_ACCESS_MODE` is not `any`, `TRUST_PROXY=true` or a non-zero hop count would allow a client-supplied `X-Forwarded-For` to spoof `req.ip` and pass the admin IP allowlist: production refuses to start, non-production logs a warning. With an explicit proxy IP/CIDR list, an appended client-supplied value does not override `req.ip` (only the right-most untrusted address is used); the bundled `nginx.docker.conf` additionally overwrites `X-Forwarded-For` with `$remote_addr` so audit and rate-limit IPs stay single-sourced. Residual: in local loopback development (`TRUST_PROXY=127.0.0.1`), a client on the same machine can still send a single `X-Forwarded-For` value; local clients are already inside the access allowlist, and the impact is limited to audit/rate-limit IP attribution (per-account login limits still apply).
- `/readyz` returns 503 without database paths, SQL, or stack traces. `migrations` compares migration names on disk (main/system, plus telemetry when split) against the applied `_prisma_migrations` rows, so a migration present in the repo but not applied to the database makes the instance not ready; if a migration directory is missing or unreadable the check degrades to the database state only. AI configuration remains warning-only by product decision.

## Dependency Advisories

- 2026-12-16 (round 1): upgraded `multer` to 2.5.0, `dompurify` to 3.5.1, and raised overrides to minimum versions `tar ^8.1.9`, `follow-redirects ^1.16.3`, `body-parser ^1.20.9`, `qs ^6.16.3`, `semver ^7.8.6`, `undici ^6.29.2`, and `ip-address ^10.7.4`（lock 当前解析为 `tar 8.1.9` / `follow-redirects 1.16.3` / `body-parser 1.20.9` / `qs 6.17.2` / `semver 7.8.6` / `undici 6.29.2`；frontend 仅 override `follow-redirects ^1.16.3`）。`npm audit --omit=dev` high findings dropped from 10 to 3 and moderate from 2 to 0 across the three workspaces.
- 2026-12-16 (round 2): upgraded `zod` 3.25.76 to 4.6.7 in `backend` and `packages/contracts`, removed the unused `openai` dependency (the only transitive consumer of zod 3), and migrated zod 4 breaking usages (`required_error` / `invalid_type_error` / `errorMap` to `error`, `ZodError.errors` to `.issues`, strict unknown-key messages via the object error map, `z.record(key, value)`, `.default({})` to `.prefault({})`) across backend source and the runtime env validator. `npm audit --omit=dev` now reports **0 vulnerabilities** in `backend`, `frontend` and `packages/contracts`; backend typecheck, full tests, quality gate, build and health:fresh were re-run after the migration. Re-run after any dependency change.

## Database Backups

- Store backups outside the Git worktree in an access-controlled backup directory.
- Preserve the matching Secret encryption Keyring separately; encrypted database values cannot be restored without it.
- On Windows, restrict backup access to the service account and designated administrators with `icacls`.
- On Linux, use a dedicated owner and permissions no broader than `0600` for files and `0700` for directories.
- Test restoration against isolated copies before deployment.
- Never use a production backup as an automated test fixture.
- Use `npm run database:backup:create -- --confirm-quiesced --output <absolute-directory>` instead of copying a live `.db` file. The command uses SQLite Online Backup and includes committed WAL data.
- Backups also include the file assets under the data volume: uploaded materials (`MATERIAL_UPLOAD_DIR`), writable config (`LLM_PROVIDERS_CONFIG` / `MCP_CONFIG_PATH` directories), and prompt snapshots (`PROMPTS_DIR`). Database files, logs, temporary/backup directories (including `prompts/backups/`) and symlinks/junctions are excluded; override the default roots with `WENFLOW_BACKUP_ASSET_ROOTS="name=path,..."` if needed.
- Verify every backup in isolation with `npm run database:backup:verify -- <backup-set-directory>`. Verification covers database integrity/migrations/Keyring plus the size and SHA-256 of every file asset (`manifest.json` v2 `files[]`/`assetRoots[]`). Legacy v1 DB-only manifests remain verifiable and restorable (databases only).
- Restore only in a confirmed quiesced window (`--confirm-quiesced`), with current database roles and asset-root names matching the manifest. File assets are restored atomically per file before database replacement; restoration overwrites backed-up files but does not delete files added after the backup. Legacy v1 restores leave file assets untouched.
- A backup manifest stores only Keyring SHA-256 fingerprints and logical asset root names + relative paths. It never exports the Keyring or host absolute paths, so the actual Keyring must remain in a separate encrypted backup.
- The SQLite files (main + System; optionally telemetry) are individually consistent but not a cross-database atomic snapshot, and file assets are not part of a cross-resource transaction with the databases. Stop writes before confirming `--confirm-quiesced`.

Audit sensitive runtime paths with `npm run permissions:audit`. Repair is never automatic; after saving the existing ACL and confirming `WENFLOW_SERVICE_ACCOUNT`, run `npm run permissions:repair` explicitly.

The legacy local MCP filesystem tool is retired (2026-12-06); the MCP gateway rejects local tools with `MCP_LOCAL_TOOL_RETIRED`, and material ingestion uses the native upload/parse pipeline instead. It enforces authentication, request size limits and storage boundaries on the server side.

## Reporting

Report suspected vulnerabilities privately to the repository owner. Do not open a public issue containing credentials, user data, database extracts, or exploitable details.
