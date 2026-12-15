import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const validationPkg = require('../packages/validation/dist/index.js');

const ROOT = path.resolve(import.meta.dirname, '..');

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

test('LangChain Order Pipeline: builds primary/fallback candidates and guards custom fetch against SSRF', async () => {
  const prevAiKey = process.env.AI_SETTINGS_ENCRYPTION_KEY;
  const prevNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  process.env.AI_SETTINGS_ENCRYPTION_KEY = 'langchain-test-encryption-key-32!';

  try {
    const aiCrypto = loadTsModule('src/lib/ai/crypto.ts');
    const pipeline = loadTsModule('src/lib/ai/langchainOrderPipeline.ts');

    // 1. JSON fence + </think> extraction
    const extracted = pipeline.extractJsonFromRawOutput(
      '<think>internal reasoning</think>\n```json\n{"reply":"স্বাগতম!","intent":"provide_info","extracted":{"phone":"01711223344"}}\n```'
    );
    assert.equal(JSON.parse(extracted).extracted.phone, '01711223344');

    // 2. Deprecated model slug normalization
    assert.equal(pipeline.normalizeModelId('gemini', 'gemini-1.5-flash'), 'gemini-3-flash-preview');
    assert.equal(pipeline.normalizeModelId('openrouter', 'meta-llama/llama-3.3-70b-instruct:free'), 'openrouter/free');

    // 3. Gemini strict history normalization (must begin with HumanMessage and alternate cleanly)
    const normalizedHistory = pipeline.normalizeLangChainHistory([
      { role: 'assistant', content: 'আসসালামু আলাইকুম!' },
      { role: 'assistant', content: 'মোবাইল নম্বর দিন।' },
      { role: 'user', content: 'দাম কত?' },
    ]);
    assert.equal(normalizedHistory[0].getType(), 'human');
    assert.equal(normalizedHistory[1].getType(), 'ai');
    assert.equal(normalizedHistory.length, 2, 'Strips trailing human msg so current turn alternates cleanly');

    // 4. Candidate ordering (Gemini active + sibling flashes + OpenRouter explicit fallback + free pool)
    const candidates = pipeline.resolveLangChainCandidates(
      {
        activeProvider: 'gemini',
        fallbackProvider: 'openrouter',
        gemini: { apiKey: aiCrypto.encryptApiKey('AIzaTestKey1234567890'), model: 'gemini-1.5-flash' },
        openrouter: { apiKey: aiCrypto.encryptApiKey('sk-or-test-key-1234567890'), model: 'openrouter/free' },
      },
      0.15
    );
    assert.equal(candidates[0].name, 'gemini');
    assert.equal(candidates[0].modelId, 'gemini-3-flash-preview');
    assert.ok(candidates.some((c) => c.name === 'openrouter (fallback)'));
    assert.ok(candidates.some((c) => c.modelId === 'baidu/ernie-5.5-flash-preview:free'));

    // 3. SSRF-guarded custom fetch blocks loopback & metadata IPs before outbound fetch
    const safeFetch = pipeline.createSsrfGuardedFetch(true);
    await assert.rejects(() => safeFetch('https://127.0.0.1/v1/chat/completions'), /Blocked unsafe or non-public external URL/);
    await assert.rejects(() => safeFetch('https://169.254.169.254/latest/meta-data'), /Blocked unsafe or non-public external URL/);

    // 4. Custom candidate fails closed on unsafe custom baseUrl when built
    const customCandidates = pipeline.resolveLangChainCandidates(
      {
        activeProvider: 'custom',
        fallbackProvider: 'none',
        custom: { baseUrl: 'https://10.0.0.5:8080/v1', model: 'llama', apiKey: '' },
      },
      0.2
    );
    await assert.rejects(() => customCandidates[0].build(), /Blocked unsafe or non-public external URL/);
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevAiKey !== undefined) process.env.AI_SETTINGS_ENCRYPTION_KEY = prevAiKey;
    else delete process.env.AI_SETTINGS_ENCRYPTION_KEY;
  }
});

test('Generative UI Contracts & Action Schemas validate interactive widgets cleanly', () => {
  const typesMod = loadTsModule('src/lib/ai/orderAgentTypes.ts');

  assert.equal(
    typesMod.OrderAgentActionSchema.safeParse({
      type: 'select_variant',
      variationId: 'var-1',
      variationLabel: 'লাল রঙ',
    }).success,
    true
  );

  assert.equal(
    typesMod.OrderAgentActionSchema.safeParse({
      type: 'set_quantity',
      quantity: 3,
    }).success,
    true
  );

  assert.equal(
    typesMod.OrderAgentActionSchema.safeParse({
      type: 'set_quantity',
      quantity: 25,
    }).success,
    false,
    'Rejects quantity exceeding max cap (10)'
  );

  assert.equal(
    typesMod.OrderAgentActionSchema.safeParse({
      type: 'confirm_order',
    }).success,
    true
  );
});

test('OrderAgent Generative UI Block Builder emits typed UI blocks per state', () => {
  const noopSchema = function Schema() {};
  const agentMod = loadTsModule('src/lib/ai/orderAgent.ts', {
    '@/lib/db': async () => ({}),
    '@/models/Product': {},
    '@/models/Coupon': {},
    '@/models/Settings': {},
    '@/models/AiSettings': {},
    '@/models/AiOrderSession': {},
    '@/lib/pricing': { calculateOrderPricing: async () => ({}) },
    '@/lib/orderService': { createStoreOrder: async () => ({}) },
    '@/lib/ai/suggestions': { getProductSuggestions: async () => [] },
    mongoose: {
      Types: { ObjectId: { isValid: () => true } },
      models: {},
      model: () => ({}),
      Schema: noopSchema,
    },
  });

  const sampleProduct = {
    _id: { toString: () => '65a111111111111111111111' },
    title: 'ম্যাজিক বিল্ডিং ব্লক সেট',
    price: 850,
    inventory: 8,
    hasVariations: true,
    images: [{ url: 'https://res.cloudinary.com/demo/image/upload/sample.jpg' }],
    variants: [
      { _id: { toString: () => 'v1' }, combinationLabel: '৬০ পিস সেট', price: 850, stock: 5, isActive: true },
      { _id: { toString: () => 'v2' }, combinationLabel: '১২০ পিস সেট', price: 1450, stock: 0, isActive: true },
    ],
  };

  const variationBlocks = agentMod.buildStepGenerativeUiBlocks({
    step: 'variation',
    product: sampleProduct,
    hasActiveVariations: true,
    collected: { quantity: 1, shippingZone: 'inside_dhaka' },
    shippingRates: { insideDhakaFee: 70, outsideDhakaFee: 130 },
  });
  assert.equal(variationBlocks[0].type, 'variant_selector');
  assert.equal(variationBlocks[0].variants.length, 2);
  assert.equal(variationBlocks[0].variants[0].isAvailable, true);
  assert.equal(variationBlocks[0].variants[1].isAvailable, false);

  const qtyBlocks = agentMod.buildStepGenerativeUiBlocks({
    step: 'quantity',
    product: sampleProduct,
    hasActiveVariations: true,
    collected: { variationId: 'v1', variationLabel: '৬০ পিস সেট', quantity: 2, shippingZone: 'inside_dhaka' },
    shippingRates: { insideDhakaFee: 70, outsideDhakaFee: 130 },
  });
  assert.equal(qtyBlocks[0].type, 'quantity_picker');
  assert.equal(qtyBlocks[0].maxQuantity, 5);
  assert.equal(qtyBlocks[0].unitPrice, 850);

  const addrBlocks = agentMod.buildStepGenerativeUiBlocks({
    step: 'address',
    product: sampleProduct,
    hasActiveVariations: true,
    collected: { variationId: 'v1', quantity: 2, shippingZone: 'outside_dhaka' },
    shippingRates: { insideDhakaFee: 70, outsideDhakaFee: 130 },
  });
  assert.deepEqual(
    addrBlocks.map((b) => b.type),
    ['address_quick_form', 'delivery_zone_coupon']
  );

  const summary = {
    title: sampleProduct.title,
    quantity: 2,
    unitPrice: 850,
    subtotal: 1700,
    shippingCost: 70,
    totalAmount: 1770,
    shippingZone: 'inside_dhaka',
    shippingAddress: 'মিরপুর ১০, ঢাকা',
    customerName: 'আরিফ',
    customerPhone: '01711223344',
    paymentMethod: 'ক্যাশ অন ডেলিভারি (COD)',
  };

  const reviewBlocks = agentMod.buildStepGenerativeUiBlocks({
    step: 'review',
    product: sampleProduct,
    hasActiveVariations: true,
    collected: { variationId: 'v1', quantity: 2, shippingZone: 'inside_dhaka' },
    shippingRates: { insideDhakaFee: 70, outsideDhakaFee: 130 },
    summary,
  });
  assert.deepEqual(
    reviewBlocks.map((b) => b.type),
    ['delivery_zone_coupon', 'order_review_card']
  );

  const doneBlocks = agentMod.buildStepGenerativeUiBlocks({
    step: 'done',
    product: sampleProduct,
    hasActiveVariations: true,
    collected: { variationId: 'v1', quantity: 2, shippingZone: 'inside_dhaka' },
    shippingRates: { insideDhakaFee: 70, outsideDhakaFee: 130 },
    summary,
    orderId: '65b222222222222222222222',
    suggestions: [{ _id: 's1', title: 'Toy 2', slug: 'toy-2', price: 500, reason: 'Best seller' }],
  });
  assert.deepEqual(
    doneBlocks.map((b) => b.type),
    ['order_confirmed_receipt', 'product_suggestions']
  );
  assert.equal(doneBlocks[0].invoiceUrl, '/invoice/65b222222222222222222222');
});
