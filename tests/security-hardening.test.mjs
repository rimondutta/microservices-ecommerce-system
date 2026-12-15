import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const validationPkg = require('../packages/validation/dist/index.js');

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * Compiles and executes a real workspace TypeScript module in-memory with
 * controlled mocks for external Next.js / DB / Redis boundaries.
 */
function loadTsModule(relPath, customMocks = {}) {
  const fullPath = path.resolve(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    fileName: fullPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      resolveJsonModule: true,
    },
  });

  const moduleObj = { exports: {} };
  const dir = path.dirname(fullPath);

  function customRequire(specifier) {
    if (Object.prototype.hasOwnProperty.call(customMocks, specifier)) {
      return customMocks[specifier];
    }
    if (specifier === '@toyhourse/validation') {
      return validationPkg;
    }
    if (specifier.startsWith('@/')) {
      const targetBase = path.resolve(ROOT, 'src', specifier.slice(2));
      for (const candidate of [`${targetBase}.ts`, `${targetBase}.tsx`, path.join(targetBase, 'index.ts')]) {
        if (fs.existsSync(candidate)) {
          return loadTsModule(path.relative(ROOT, candidate), customMocks);
        }
      }
    }
    if (specifier.startsWith('./') || specifier.startsWith('../')) {
      const targetBase = path.resolve(dir, specifier);
      for (const candidate of [targetBase, `${targetBase}.ts`, `${targetBase}.tsx`, path.join(targetBase, 'index.ts')]) {
        if (fs.existsSync(candidate)) {
          return loadTsModule(path.relative(ROOT, candidate), customMocks);
        }
      }
    }
    return require(specifier);
  }

  const fn = new vm.Script(
    `(function (exports, require, module, __filename, __dirname) {\n${transpiled.outputText}\n})`,
    { filename: fullPath }
  ).runInThisContext();

  fn(moduleObj.exports, customRequire, moduleObj, fullPath, dir);
  return moduleObj.exports;
}

test('SEC-04: AI API Key Encryption fails closed and supports v2 + legacy key rotation', async (t) => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAiKey = process.env.AI_SETTINGS_ENCRYPTION_KEY;
  const prevNextAuth = process.env.NEXTAUTH_SECRET;
  const prevJwt = process.env.JWT_SECRET;
  const prevAuthSecret = process.env.AUTH_SECRET;
  const prevSecret = process.env.SECRET;

  try {
    const aiCrypto = loadTsModule('src/lib/ai/crypto.ts');

    await t.test('fails closed in production when no encryption secret is configured', () => {
      process.env.NODE_ENV = 'production';
      delete process.env.AI_SETTINGS_ENCRYPTION_KEY;
      delete process.env.NEXTAUTH_SECRET;
      delete process.env.AUTH_SECRET;
      delete process.env.JWT_SECRET;
      delete process.env.SECRET;

      assert.throws(() => aiCrypto.encryptApiKey('sk-or-v1-secret-value'), /Missing or weak encryption secret/);
    });

    await t.test('encrypts with v2 AES-256-GCM random salt/IV and decrypts across rotated secrets', () => {
      process.env.NODE_ENV = 'production';
      process.env.AI_SETTINGS_ENCRYPTION_KEY = 'primary-rotation-secret-32-bytes!';
      process.env.NEXTAUTH_SECRET = 'legacy-previous-secret-32-bytes!!';

      const plaintext = 'AIzaSyTestSecretKeyValue123456';
      const ct1 = aiCrypto.encryptApiKey(plaintext);
      const ct2 = aiCrypto.encryptApiKey(plaintext);

      assert.ok(ct1.startsWith('v2:'), 'Must emit versioned v2 format');
      assert.notEqual(ct1, ct2, 'Random salt & IV must never produce identical ciphertexts');
      assert.equal(aiCrypto.decryptApiKey(ct1), plaintext);

      // Legacy 3-part AES-256-GCM ciphertext signed under NEXTAUTH_SECRET still decrypts
      const legacyKey = crypto.createHash('sha256').update(process.env.NEXTAUTH_SECRET).digest();
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', legacyKey, iv, { authTagLength: 16 });
      const encrypted = cipher.update(plaintext, 'utf8', 'hex') + cipher.final('hex');
      const authTag = cipher.getAuthTag().toString('hex');
      const legacyCiphertext = `${iv.toString('hex')}:${authTag}:${encrypted}`;

      assert.equal(aiCrypto.decryptApiKey(legacyCiphertext), plaintext);
    });
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevAiKey !== undefined) process.env.AI_SETTINGS_ENCRYPTION_KEY = prevAiKey; else delete process.env.AI_SETTINGS_ENCRYPTION_KEY;
    if (prevNextAuth !== undefined) process.env.NEXTAUTH_SECRET = prevNextAuth; else delete process.env.NEXTAUTH_SECRET;
    if (prevJwt !== undefined) process.env.JWT_SECRET = prevJwt; else delete process.env.JWT_SECRET;
    if (prevAuthSecret !== undefined) process.env.AUTH_SECRET = prevAuthSecret; else delete process.env.AUTH_SECRET;
    if (prevSecret !== undefined) process.env.SECRET = prevSecret; else delete process.env.SECRET;
  }
});

test('SEC-01: AI Settings Sanitizer never leaks raw DB or .env keys', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAiKey = process.env.AI_SETTINGS_ENCRYPTION_KEY;
  const prevGemini = process.env.GEMINI_API_KEY;
  const prevOpenRouter = process.env.OPENROUTER_API_KEY;

  try {
    process.env.NODE_ENV = 'production';
    process.env.AI_SETTINGS_ENCRYPTION_KEY = 'sanitizer-test-encryption-key-32';
    const rawDbOpenRouter = 'sk-or-v1-live-db-secret-99887766';
    const rawEnvGemini = 'AIzaSyEnvFallbackSecretValue1234';
    process.env.GEMINI_API_KEY = rawEnvGemini;
    delete process.env.OPENROUTER_API_KEY;

    const aiCrypto = loadTsModule('src/lib/ai/crypto.ts');
    const sanitizer = loadTsModule('src/lib/ai/settings-sanitizer.ts');

    const encryptedOpenRouter = aiCrypto.encryptApiKey(rawDbOpenRouter);
    const safeResponse = sanitizer.formatSafeAiSettingsResponse({
      activeProvider: 'openrouter',
      openrouter: { apiKey: encryptedOpenRouter, model: 'openrouter/free' },
      gemini: { apiKey: '', model: 'gemini-3-flash-preview' },
    });

    const serialized = JSON.stringify(safeResponse);
    assert.equal(serialized.includes(rawDbOpenRouter), false, 'Raw DB key must never appear in HTTP payload');
    assert.equal(serialized.includes(rawEnvGemini), false, 'Raw .env key must never appear in HTTP payload');
    assert.equal(safeResponse.openrouter.isConfigured, true);
    assert.equal(safeResponse.gemini.isConfigured, true);
    assert.ok(safeResponse.openrouter.apiKey.includes('••••') || safeResponse.openrouter.apiKey.includes('****'));

    // Submitting masked placeholder back on PUT preserves existing ciphertext without overwriting
    const preserved = sanitizer.resolveUpdatedProviderKey({
      incomingKey: safeResponse.openrouter.apiKey,
      existingEncryptedKey: encryptedOpenRouter,
      providerLabel: 'OpenRouter',
    });
    assert.equal(preserved, encryptedOpenRouter);
    assert.equal(aiCrypto.decryptApiKey(preserved), rawDbOpenRouter);

    // Rejects browser autofill credential strings containing '@'
    assert.throws(
      () =>
        sanitizer.resolveUpdatedProviderKey({
          incomingKey: 'admin@toyhourse.com',
          existingEncryptedKey: encryptedOpenRouter,
          providerLabel: 'OpenRouter',
        }),
      /Invalid OpenRouter API Key/
    );
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevAiKey !== undefined) process.env.AI_SETTINGS_ENCRYPTION_KEY = prevAiKey; else delete process.env.AI_SETTINGS_ENCRYPTION_KEY;
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini; else delete process.env.GEMINI_API_KEY;
    if (prevOpenRouter !== undefined) process.env.OPENROUTER_API_KEY = prevOpenRouter; else delete process.env.OPENROUTER_API_KEY;
  }
});

test('SEC-02: SSRF & Custom AI Provider header/DNS/redirect guards', async (t) => {
  await t.test('blocks private IPs, metadata endpoints, Docker hosts, and DNS rebinding', async () => {
    await assert.rejects(
      () => validationPkg.assertSafeExternalUrl('http://127.0.0.1:4001/v1', { requireHttps: true }),
      /Blocked unsafe or non-public external URL/
    );
    await assert.rejects(
      () => validationPkg.assertSafeExternalUrl('https://169.254.169.254/latest/meta-data', { requireHttps: true }),
      /Blocked unsafe or non-public external URL/
    );
    await assert.rejects(
      () => validationPkg.assertSafeExternalUrl('https://[::1]/v1', { requireHttps: true }),
      /Blocked unsafe or non-public external URL/
    );
    await assert.rejects(
      () => validationPkg.assertSafeExternalUrl('https://auth-service:4001/internal', { requireHttps: true }),
      /Blocked unsafe or non-public external URL/
    );
    await assert.rejects(
      () =>
        validationPkg.assertSafeExternalUrl('https://rebind.attacker.example/v1', {
          requireHttps: true,
          lookupFn: async () => [{ address: '10.24.0.8', family: 4 }],
        }),
      /private or reserved IP/i
    );
  });

  await t.test('rejects dangerous override headers and CRLF injection', () => {
    assert.throws(
      () => validationPkg.sanitizeCustomHeaders('{"x-internal-service-token":"forged"}'),
      /is not permitted in custom provider configuration/
    );
    assert.throws(
      () => validationPkg.sanitizeCustomHeaders('{"Host":"internal.svc"}'),
      /is not permitted in custom provider configuration/
    );
    assert.throws(
      () => validationPkg.sanitizeCustomHeaders('{"X-Title":"ok\\r\\nX-Injected: 1"}'),
      /Invalid value for header/
    );
    const clean = validationPkg.sanitizeCustomHeaders('{"X-Title":"Toy Hourse","HTTP-Referer":"https://toyhourse.com"}');
    assert.deepEqual(clean, { 'X-Title': 'Toy Hourse', 'HTTP-Referer': 'https://toyhourse.com' });
  });

  await t.test('CustomProvider fails closed before fetch on SSRF URL', async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      const { CustomProvider } = loadTsModule('src/lib/ai/providers/custom.ts');
      const provider = new CustomProvider({
        baseUrl: 'https://192.168.1.50/v1',
        model: 'gpt-4o-mini',
        apiKey: 'secret',
      });
      await assert.rejects(
        () => provider.generate({ messages: [{ role: 'user', content: 'hi' }] }),
        /Blocked unsafe or non-public external URL/
      );
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
    }
  });
});

test('SEC-03: Password complexity, single-use CSPRNG invite tokens, and HTTPS origin enforcement', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevNextAuthUrl = process.env.NEXTAUTH_URL;
  const prevSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;

  try {
    const sec = loadTsModule('src/lib/security/password.ts');

    assert.equal(sec.validateAdminPasswordStrength('Short1!').valid, false);
    assert.equal(sec.validateAdminPasswordStrength('alllowercase123!').valid, false);
    assert.equal(sec.validateAdminPasswordStrength('StrongAdmin#2026').valid, true);

    const t1 = sec.createSingleUseInviteToken(24);
    const t2 = sec.createSingleUseInviteToken(24);
    assert.equal(t1.rawToken.length, 64);
    assert.notEqual(t1.rawToken, t2.rawToken);
    assert.equal(sec.hashInviteToken(t1.rawToken), t1.tokenHash);
    assert.ok(t1.expiresAt.getTime() > Date.now());

    process.env.NODE_ENV = 'production';
    process.env.NEXTAUTH_URL = 'http://insecure.toyhourse.com';
    assert.throws(() => sec.resolveAppOriginUrl(), /must use HTTPS/);

    process.env.NEXTAUTH_URL = 'https://toyhourse.com/';
    assert.equal(sec.resolveAppOriginUrl(), 'https://toyhourse.com');
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevNextAuthUrl !== undefined) process.env.NEXTAUTH_URL = prevNextAuthUrl; else delete process.env.NEXTAUTH_URL;
    if (prevSiteUrl !== undefined) process.env.NEXT_PUBLIC_SITE_URL = prevSiteUrl; else delete process.env.NEXT_PUBLIC_SITE_URL;
  }
});

test('SEC-05: CSV Export formula injection protection & parsing', () => {
  const csv = loadTsModule('src/lib/csvHelper.ts');
  assert.equal(csv.escapeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(csv.escapeCsvCell('+1+2'), "'+1+2");
  assert.equal(csv.escapeCsvCell('-5'), "'-5");
  assert.equal(csv.escapeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(csv.escapeCsvCell('\tbad'), "'\tbad");
  assert.equal(csv.escapeCsvCell('Safe Toy Title'), 'Safe Toy Title');
});

test('SEC-06: Strict CORS allowlist rejects untrusted origins', () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevAllowed = process.env.MOBILE_ALLOWED_ORIGINS;
  try {
    process.env.NODE_ENV = 'production';
    process.env.MOBILE_ALLOWED_ORIGINS = 'https://toyhourse.com,https://app.toyhourse.com';

    const { getCorsHeaders } = loadTsModule('src/lib/cors.ts', {
      'next/server': { NextRequest: class {}, NextResponse: class {} },
    });

    const evilReq = { headers: new Headers({ origin: 'https://evil-attacker.com' }) };
    const evilHeaders = getCorsHeaders(evilReq, 'GET, OPTIONS');
    assert.equal(evilHeaders['Access-Control-Allow-Origin'], undefined);
    assert.equal(evilHeaders['Vary'], 'Origin');

    const trustedReq = { headers: new Headers({ origin: 'https://toyhourse.com' }) };
    const trustedHeaders = getCorsHeaders(trustedReq, 'GET, OPTIONS');
    assert.equal(trustedHeaders['Access-Control-Allow-Origin'], 'https://toyhourse.com');
    assert.equal(trustedHeaders['Access-Control-Allow-Credentials'], 'true');
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevAllowed !== undefined) process.env.MOBILE_ALLOWED_ORIGINS = prevAllowed; else delete process.env.MOBILE_ALLOWED_ORIGINS;
  }
});

test('PERF-02: Cache SHA-256 key hashing, single-flight coalescing, and Redis circuit breaker', async () => {
  let redisReads = 0;
  const cache = loadTsModule('src/lib/cache.ts', {
    '@/lib/redis': {
      hasRedis: true,
      redis: {
        async get() {
          redisReads += 1;
          throw new Error('ECONNREFUSED redis down');
        },
        async setex() {
          throw new Error('ECONNREFUSED redis down');
        },
        async del() {
          return 0;
        },
        async scan() {
          return ['0', []];
        },
      },
    },
  });

  // 1. Bounded SHA-256 hash part
  const h1 = cache.hashCacheKeyPart('  Wooden   Puzzle  ');
  const h2 = cache.hashCacheKeyPart('wooden   puzzle');
  assert.equal(h1.length, 16);
  assert.equal(h1, h2);

  // 2. Concurrent callers coalesce to 1 DB call even when Redis fails and opens circuit
  let dbCalls = 0;
  const key = `products:stampede:${Date.now()}`;
  const results = await Promise.all(
    Array.from({ length: 10 }, () =>
      cache.withCache(key, 60, async () => {
        dbCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
        return { total: 42 };
      })
    )
  );

  assert.equal(dbCalls, 1, '10 concurrent callers must coalesce into 1 origin fetch');
  assert.equal(redisReads, 1, 'Circuit breaker trips after Redis error so requests do not stall');
  assert.ok(results.every((r) => r.total === 42));
});
