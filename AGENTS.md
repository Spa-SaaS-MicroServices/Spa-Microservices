# Instructions for coding agents

## Read first

1. `README.md`, `docs/01-business-baseline.md` (FR, rules, source evidence, P0/P1/P2).
2. `docs/02-architecture.md` (service/data/security ownership).
3. `docs/contracts/README.md`, own `*-service.openapi.yaml`, `docs/contracts/events.md`.
4. `docs/03-web-apps.md`, `docs/04-development-and-testing.md` relevant sections.
5. `CONTRIBUTING.md`, especially “Thay đổi database khi triển khai” (ADR13), own service AGENTS if present; assigned task/AC from project owner.

## Boundaries

- Inside each service, preserve the source's useful layering: `domain/` pure TypeScript (no NestJS/TypeORM), `application/` use cases and ports, `infrastructure/` adapters/database/migrations/seeds, `presentation/` thin controllers and transport DTOs. Dependencies point inward. Do not import persistence into domain/application. Use parameterized SQL for locking/aggregation; no concatenated user input. All schema changes go through reviewed migrations, never synchronize.

- Source `D:/DUT/3. PBL6/Spa-SaaS` is READ ONLY. Do not run installs/migrations/format/git changes there. Do not copy business code.
- Work only in your assigned service directory, assigned UI feature directories, and own contract file. Platform/root/router/compose/CI/lockfile/generator changes belong to Member-1; propose a patch/PR, do not edit concurrently.
- Never import another service's code/entities/repositories or JOIN another database. HTTP/event communication only via docs contracts. `packages/contracts/generated` contains transport types only.
- P0 only unless assigned otherwise. No invented business rules/endpoints/events. P1/P2 require updated contract/data/test/task first. If sources conflict, use the explicit resolution in baseline; if unresolved, stop dependent code and report the concrete discrepancy.
- Baseline 1.0.1 is FROZEN as of 2026-11-15 by the project owner request. Implement the accepted P0 rules/contracts now; day1 is onboarding/validation, not another approval gate. Do not ask members to reselect architecture or wait for other services: use the provided contracts, generated types, mocks and fake ports. [đã chốt] marks a target design decision, not source implementation evidence. API/event or semantic changes require a versioned PR reviewed by affected producer/consumer owners, with docs/examples/types/tests/tasks synchronized. Internal DB-only changes follow ADR13 and do not automatically bump API/event versions.
- Each schema change follows ADR13 / CONTRIBUTING: classify DB1 internal, DB2 data/invariant sensitive, or DB3 external contract/ownership. Internal DB changes preserving behavior do not require a new API/event version or all members to wait. Contract/semantic changes need affected producer/consumer review and synchronized version/docs/types/tests/tasks.
- Migration filenames use a unique 13-digit epoch-millisecond timestamp per service; TypeORM class ends with the same timestamp. Do not use 14-digit calendar strings. Never edit migrations merged to develop or applied on a shared DB; append a reviewed migration instead.
- Keep synchronize=false, migrationsRun=false, migration transaction mode each, runtime role NOBYPASSRLS and separate migration credentials. Never modify another service DB or migration history. Generate/review SQL before execution; test on own disposable DB. Apply to shared/demo data only as the designated runner from a reviewed commit with the recovery plan appropriate to DB1/2/3. Never auto-reset volumes or auto-revert shared data.
- For NOT NULL/rename/drop/type/backfill, follow expand→backfill→verify→contract or an explicitly reviewed local maintenance window. Do not fill historical price/rate/money with invented defaults or current master values; preserve append-only ledgers, audit and published snapshots. Check old queued events/replay compatibility. A down() restoring schema does not restore deleted data.
- Update the affected service model through the shared-doc writer (Member-1); do not silently let model/code diverge. If a new invariant or data-repair decision is missing, stop only that dependent change and report it; continue unaffected work with the current contract/mock. Audit/history/outbox/inbox follow architecture; never run down -v without explicit authorization.
- Enforce JWT, role, tenant/customer/branch at EACH service. Do not trust client identity headers. Validate internal calls too. Do not put secrets in fixtures/docs/PR/logs.

## Execution and validation

`pnpm install --frozen-lockfile`; `docker compose up -d --build`; `pnpm mock` for contract examples. Read local guide for dev compiler/start split and DB credentials. No business seed exists in initial scaffold.

Before PR: format:check, check:contracts, check:boundaries, typecheck, test, build. Add meaningful domain/unit, Postgres integration/RLS/concurrency and contract tests as assigned. Existing root tests cover scaffold ONLY. No health-only evidence for business completion. Do not add fake endpoints returning example payloads to production services.

Update docs/contracts and tests in same PR when semantics change; retain source evidence and identify accepted target changes with their ADR and reason. Put new change proposals in PRs; do not mix pending alternatives into the frozen baseline. Report commands actually run and failures/limitations honestly. Keep Vietnamese UI/error messages; English service/file/endpoint/event/variable names. Never push or create GitHub issues/Projects unless the user authorizes that stage.
