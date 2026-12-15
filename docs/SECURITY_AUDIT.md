# Security Audit Baseline (Phase 0 Discovery)

This document catalogs every verified security vulnerability, control status, and required remediation discovered during Phase 0 inspection of the Next.js Storefront/Monolith (`src/`), NestJS + Fastify Microservices (`apps/`), and Shared Packages (`packages/`).

---

## 1. Critical & High Vulnerabilities (Active in Legacy Monolith Routes)

| ID | Severity | Component / File | Finding | Remediation Target |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-01** | **High** | `src/app/api/admin/ai-settings/route.ts` | `GET` and `PUT` decrypt `gemini.apiKey`, `openrouter.apiKey`, and `custom.apiKey` (plus fallback `process.env.GEMINI_API_KEY` / `OPENROUTER_API_KEY`) and return raw plaintext keys to the browser. | Return `maskApiKey(...)` + `isConfigured` only; preserve existing encrypted DB keys when masked placeholders are submitted. |
| **SEC-02** | **High** | `src/app/api/chat/route.ts`, `src/app/api/admin/ai-settings/test/route.ts`, `src/lib/ai/providers/custom.ts` | Custom AI provider `baseUrl` is passed to `fetch` / OpenAI SDK without SSRF IP/DNS validation (`127.0.0.1`, `169.254.169.254`, private CIDRs, Docker internal hostnames) and `custom.headers` JSON merges arbitrary headers without allowlist or CRLF sanitization. | Validate HTTPS/public DNS targets using DNS resolution + CIDR check (`@toyhourse/validation`), disable unsafe redirects, bound timeouts/response sizes, and restrict custom headers via strict allowlist. |

---

## 2. Medium Vulnerabilities

| ID | Severity | Component / File | Finding | Remediation Target |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-03** | **Medium** | `src/app/api/admin/invite/route.ts`, `src/app/api/admin/users/route.ts` | `generateTempPassword()` uses `Math.random()`; `POST`/`PATCH` return `tempPassword` in JSON on email failure; email links fall back to stale domain `flexwear-three.vercel.app`; `admin/users` accepts 6-character minimum admin passwords. | Replace `Math.random()` with CSPRNG (`crypto.randomBytes` / `crypto.randomInt`), issue hashed single-use expiring invite/reset tokens, never return raw passwords/tokens in HTTP responses, require >=12-char admin passwords, and remove stale domain. |
| **SEC-04** | **Medium** | `src/lib/ai/crypto.ts` | Contains hardcoded `APP_FALLBACK_SALT` used when `AI_SETTINGS_ENCRYPTION_KEY`, `NEXTAUTH_SECRET`, and `JWT_SECRET` are unset. | Fail closed in `NODE_ENV === 'production'` when strong encryption/session secrets are absent; keep backwards-compatible decryption for existing encrypted records (`v1:`/`iv:tag:cipher` migration-safe). |
| **SEC-05** | **Medium** | `src/app/api/admin/products/import-csv/route.ts`, `src/lib/csvHelper.ts` | `GET` sample CSV download has no admin authorization; `POST` reads full CSV into memory without upload byte size or row limits; `escapeCsvCell` does not sanitize leading spreadsheet formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`). | Require admin/manager session on `GET` & `POST`, cap upload size & max row count, use chunked bulkWrites, validate rows with strict schema, and neutralize formula prefixes in `escapeCsvCell`. |
| **SEC-06** | **Medium** | `src/app/api/products/route.ts` | Hardcodes `'Access-Control-Allow-Origin': '*'` on both public `GET` and authenticated admin `POST` responses. | Replace static `CORS_HEADERS` with `getCorsHeaders(req)` / `handleCorsPreflight(req)` matching API Gateway allowlist policy. |

---

## 3. Low / Configuration & Hardening Items

| ID | Severity | Component / File | Finding | Remediation Target |
| :--- | :--- | :--- | :--- | :--- |
| **SEC-07** | **Low** | `src/proxy.ts` | `/api/auth/mobile/google` is omitted from `SENSITIVE_AUTH_PREFIXES` (`5/min` brute-force auth limiter) in monolith middleware (`api-gateway` already protects it on `auth` tier). | Add `/api/auth/mobile/google` and `/api/admin/invite` to `SENSITIVE_AUTH_PREFIXES`. |
| **SEC-08** | **Low** | `src/app/api/store/products/test/route.ts` | Test route still returns HTTP 200 (unlike `src/app/api/debug/route.ts`, which returns 404). | Return 404 in production or remove cleanly if unused. |
| **SEC-09** | **Low** | `next.config.ts` | Enforces `X-Frame-Options: DENY`, `frame-ancestors 'none'`, `object-src 'none'`, HSTS, and drops `unsafe-eval` in prod; retains `script-src 'unsafe-inline'` for inline Meta Pixel + ISR compatibility. | Document & verify strict CSP + Report-Only compatibility without breaking ISR. |
| **SEC-10** | **Low** | `.env` & ESLint baseline | `.env` currently has non-HTTPS `NEXTAUTH_URL` and omits Stripe secrets; `pnpm run lint` reports 31 pre-existing UI errors / 28 warnings in untouched frontend files. | Document cloud HTTPS/Stripe pre-launch checklist; ensure all touched routes & packages maintain 0 ESLint errors. |

---

## 4. Verified Secure Controls Already Present

- `api-gateway` (`4000`) strips external `x-internal-*` headers, verifies Bearer JWTs via `jose`, enforces origin allowlists, rate-limits with Redis/fallback, and signs downstream internal requests (`signInternalServiceToken`).
- All 8 extracted NestJS microservices (`4001`–`4008`) enforce `InternalGatewayGuard` (`timingSafeEqual` HMAC + 60s timestamp skew) and `AdminRoleGuard`, bind Compose ports to `127.0.0.1`, run non-root (`UID 1001`), and log through redacting `StructuredLogger`.
- `order-service`, `inventory-service`, and `payment-service` calculate prices server-side, reserve stock atomically with `$gte`, verify raw Stripe webhook HMAC signatures, and deduplicate webhook `event.id`s.
