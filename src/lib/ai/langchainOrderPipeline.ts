import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, BaseMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import { RunnableLambda } from '@langchain/core/runnables';
import { ChatGoogleGenerativeAI } from '@langchain/google-genai';
import { ChatOpenAI } from '@langchain/openai';
import { assertSafeExternalUrl, sanitizeCustomHeaders } from '@toyhourse/validation';
import { decryptApiKey } from '@/lib/ai/crypto';
import { AiTurnResponse, AiTurnResponseSchema } from '@/lib/ai/prompts';
import { generateAI } from '@/lib/ai/providers';
import { cleanEnv } from '@/lib/env';
import type { IAiSettings } from '@/models/AiSettings';

const MAX_CUSTOM_RESPONSE_BYTES = 256 * 1024;
const DEFAULT_LLM_TIMEOUT_MS = 18_000;

const GEMINI_DEFAULT_MODEL = 'gemini-3-flash-preview';
const GEMINI_INVALID_MODELS = new Set([
  'gemini-1.0-pro',
  'gemini-pro',
  'gemini-ultra',
  'gemini-1.5-pro',
  'gemini-1.5-flash',
]);
const GEMINI_FALLBACK_MODELS = [
  'gemini-3-flash-preview',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.0-flash',
];

const OPENROUTER_DEFAULT_FREE_MODEL = 'openrouter/free';
const OPENROUTER_DEPRECATED_SLUGS = new Set([
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemini-2.0-flash-exp:free',
  'deepseek/deepseek-chat:free',
  'openrouter/auto:free',
  'google/gemini-flash-1.5',
]);
const OPENROUTER_FREE_FALLBACK_CHAIN = [
  'baidu/ernie-5.5-flash-preview:free',
  'nvidia/nemotron-3.5-lightning:free',
  'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
  'openrouter/free',
];

export interface LangChainModelCandidate {
  name: string;
  providerType: 'gemini' | 'openrouter' | 'custom';
  modelId: string;
  build: () => Promise<BaseChatModel>;
}

/**
 * Normalizes deprecated or malformed Gemini / OpenRouter model slugs.
 */
export function normalizeModelId(
  providerType: 'gemini' | 'openrouter' | 'custom',
  rawModel?: string
): string {
  const clean = (rawModel || '').trim();
  if (providerType === 'gemini') {
    const stripped = clean.replace(/^models\//, '');
    if (!stripped || GEMINI_INVALID_MODELS.has(stripped)) {
      return GEMINI_DEFAULT_MODEL;
    }
    return stripped;
  }
  if (providerType === 'openrouter') {
    if (!clean || OPENROUTER_DEPRECATED_SLUGS.has(clean)) {
      return OPENROUTER_DEFAULT_FREE_MODEL;
    }
    return clean;
  }
  return clean || 'gpt-4o-mini';
}

/**
 * Extracts raw JSON from markdown-wrapped or </think>-prefixed LLM outputs.
 */
export function extractJsonFromRawOutput(raw: string): string {
  if (!raw) return '';
  let text = raw;
  if (text.includes('</think>')) {
    const parts = text.split('</think>');
    const after = parts[parts.length - 1].trim();
    if (after) text = after;
  }

  let cleaned = text.replace(/^```(?:json)?\s*/im, '').replace(/```\s*$/m, '').trim();
  if (!cleaned.startsWith('{')) {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start !== -1 && end !== -1 && end > start) {
      cleaned = cleaned.slice(start, end + 1);
    }
  }
  return cleaned;
}

/**
 * Extracts text or OpenRouter reasoning JSON from a LangChain AIMessage.
 */
function extractAiMessagePayload(aiMessage: unknown): string {
  if (!aiMessage || typeof aiMessage !== 'object') return '';
  const msg = aiMessage as {
    content?: unknown;
    additional_kwargs?: Record<string, unknown>;
  };

  let text = '';
  if (typeof msg.content === 'string') {
    text = msg.content.trim();
  } else if (Array.isArray(msg.content)) {
    text = msg.content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('')
      .trim();
  }

  if (text) return text;

  const reasoningRaw =
    msg.additional_kwargs?.reasoning_content ??
    msg.additional_kwargs?.reasoning ??
    '';
  if (typeof reasoningRaw === 'string' && reasoningRaw.includes('"reply"')) {
    return extractJsonFromRawOutput(reasoningRaw);
  }

  return '';
}

/**
 * Builds an SSRF-protected fetch wrapper for custom OpenAI-compatible AI endpoints.
 */
export function createSsrfGuardedFetch(requireHttps: boolean): typeof fetch {
  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const validatedUrl = await assertSafeExternalUrl(rawUrl, { requireHttps });

    const res = await fetch(validatedUrl.toString(), {
      ...init,
      redirect: 'error',
    });

    const contentLength = Number(res.headers.get('content-length') || 0);
    if (contentLength > MAX_CUSTOM_RESPONSE_BYTES) {
      throw new Error('Custom AI provider response exceeded maximum size limit');
    }

    return res;
  };
}

/**
 * Normalizes chat history into alternating Human/AI messages starting with HumanMessage
 * (required by Gemini v1beta API, which rejects conversations starting with 'model').
 */
export function normalizeLangChainHistory(
  history: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>
): BaseMessage[] {
  const raw = history
    .filter(
      (m): m is { role: 'user' | 'assistant'; content: string } =>
        (m.role === 'user' || m.role === 'assistant') && Boolean(m.content?.trim())
    )
    .slice(-10);

  const merged: Array<{ role: 'user' | 'assistant'; content: string }> = [];
  for (const msg of raw) {
    const clean = msg.content.trim();
    if (!clean) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.role === msg.role) {
      prev.content = `${prev.content}\n${clean}`;
    } else {
      merged.push({ role: msg.role, content: clean });
    }
  }

  // Gemini strict requirement: first non-system turn must be user/human
  if (merged.length > 0 && merged[0].role === 'assistant') {
    merged.unshift({
      role: 'user',
      content: 'এই পণ্যটি অর্ডার করার জন্য কথা বলছি।',
    });
  }

  // Ensure the final message in history is assistant so the appended current userMessage alternates cleanly
  if (merged.length > 0 && merged[merged.length - 1].role === 'user') {
    merged.pop();
  }

  return merged.map((m) =>
    m.role === 'user' ? new HumanMessage(m.content) : new AIMessage(m.content)
  );
}

/**
 * Builds an ordered list of LangChain chat model candidates (primary, intra-provider fallbacks, cross-provider fallback).
 */
export function resolveLangChainCandidates(
  settings: Partial<IAiSettings> | null,
  temperature: number
): LangChainModelCandidate[] {
  const candidates: LangChainModelCandidate[] = [];
  const seen = new Set<string>();
  const activeName = settings?.activeProvider || 'gemini';
  const fallbackName = settings?.fallbackProvider || 'none';

  const geminiKey =
    decryptApiKey(settings?.gemini?.apiKey) || cleanEnv(process.env.GEMINI_API_KEY);
  const configuredGeminiModel = normalizeModelId('gemini', settings?.gemini?.model);

  const openrouterKey =
    decryptApiKey(settings?.openrouter?.apiKey) || cleanEnv(process.env.OPENROUTER_API_KEY);
  const configuredOpenrouterModel = normalizeModelId(
    'openrouter',
    settings?.openrouter?.model || cleanEnv(process.env.OPENROUTER_MODEL)
  );

  const customUrl = (settings?.custom?.baseUrl || '').trim();
  const customKey = decryptApiKey(settings?.custom?.apiKey);

  const pushGemini = (modelId: string, label: string) => {
    if (!geminiKey) return;
    const dedupeKey = `gemini:${modelId}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    candidates.push({
      name: label,
      providerType: 'gemini',
      modelId,
      build: async () =>
        new ChatGoogleGenerativeAI({
          apiKey: geminiKey,
          model: modelId,
          temperature,
          maxOutputTokens: 1200,
        }),
    });
  };

  const pushOpenRouter = (modelId: string, label: string) => {
    if (!openrouterKey) return;
    const dedupeKey = `openrouter:${modelId}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);

    const isFree = modelId === 'openrouter/free' || modelId.endsWith(':free');
    const isPaidJson =
      !isFree && modelId !== 'openrouter/auto' && modelId !== 'openrouter/free';
    const appOrigin = cleanEnv(process.env.NEXT_PUBLIC_SITE_URL) || 'https://toyhourse.com';

    candidates.push({
      name: label,
      providerType: 'openrouter',
      modelId,
      build: async () =>
        new ChatOpenAI({
          apiKey: openrouterKey,
          model: modelId,
          temperature,
          maxTokens: isFree ? 2400 : 1200,
          timeout: 11_000,
          useResponsesApi: false,
          modelKwargs: {
            ...(isFree ? { reasoning: { effort: 'low' } } : {}),
            ...(isPaidJson ? { response_format: { type: 'json_object' } } : {}),
          },
          configuration: {
            baseURL: 'https://openrouter.ai/api/v1',
            defaultHeaders: {
              'HTTP-Referer': appOrigin,
              'X-Title': 'Toy Hourse AI Order Agent',
            },
          },
        }),
    });
  };

  const pushCustom = (label: string) => {
    if (!customUrl) return;
    const modelId = normalizeModelId('custom', settings?.custom?.model);
    const dedupeKey = `custom:${modelId}`;
    if (seen.has(dedupeKey)) return;
    seen.add(dedupeKey);
    candidates.push({
      name: label,
      providerType: 'custom',
      modelId,
      build: async () => {
        const requireHttps = process.env.NODE_ENV === 'production';
        const normalizedBase = customUrl.replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
        await assertSafeExternalUrl(normalizedBase, { requireHttps });
        const safeHeaders = settings?.custom?.headers
          ? sanitizeCustomHeaders(settings.custom.headers)
          : {};

        return new ChatOpenAI({
          apiKey: customKey || 'unused',
          model: modelId,
          temperature: settings?.custom?.temperature ?? temperature,
          maxTokens: settings?.custom?.maxTokens ?? 900,
          timeout: DEFAULT_LLM_TIMEOUT_MS,
          useResponsesApi: false,
          configuration: {
            baseURL: normalizedBase,
            defaultHeaders: safeHeaders,
            fetch: createSsrfGuardedFetch(requireHttps),
          },
        });
      },
    });
  };

  const pushProviderChain = (provider: 'gemini' | 'openrouter' | 'custom', isFallback: boolean) => {
    if (provider === 'gemini') {
      pushGemini(
        configuredGeminiModel,
        isFallback ? 'gemini (fallback)' : 'gemini'
      );
      for (const fallbackModel of GEMINI_FALLBACK_MODELS) {
        if (fallbackModel !== configuredGeminiModel) {
          pushGemini(fallbackModel, `gemini (${fallbackModel})`);
        }
      }
    } else if (provider === 'openrouter') {
      pushOpenRouter(
        configuredOpenrouterModel,
        isFallback ? 'openrouter (fallback)' : 'openrouter'
      );
      const isFreePool =
        configuredOpenrouterModel === 'openrouter/free' ||
        configuredOpenrouterModel.endsWith(':free');
      if (isFreePool) {
        for (const freeSlug of OPENROUTER_FREE_FALLBACK_CHAIN) {
          if (freeSlug !== configuredOpenrouterModel) {
            pushOpenRouter(freeSlug, `openrouter (${freeSlug})`);
          }
        }
      }
    } else if (provider === 'custom') {
      pushCustom(isFallback ? 'custom (fallback)' : 'custom');
    }
  };

  pushProviderChain(activeName, false);

  if (fallbackName !== 'none' && fallbackName !== activeName) {
    pushProviderChain(fallbackName as 'gemini' | 'openrouter' | 'custom', true);
  } else if (activeName !== 'openrouter' && openrouterKey) {
    pushProviderChain('openrouter', true);
  } else if (activeName === 'openrouter' && geminiKey) {
    pushProviderChain('gemini', true);
  }

  return candidates;
}

function parseValidatedTurnText(rawText: string): AiTurnResponse | null {
  const cleanJson = extractJsonFromRawOutput(rawText);

  if (cleanJson.startsWith('{')) {
    try {
      const parsedJson = JSON.parse(cleanJson);
      const validated = AiTurnResponseSchema.safeParse(parsedJson);
      if (validated.success) {
        return validated.data;
      }
      if (
        parsedJson?.reply &&
        typeof parsedJson.reply === 'string' &&
        parsedJson.reply.trim().length > 3
      ) {
        return {
          reply: parsedJson.reply.trim(),
          intent: (parsedJson.intent as AiTurnResponse['intent']) || 'ask_question',
          extracted: parsedJson.extracted || {},
        };
      }
    } catch {
      // fall through
    }
  }

  if (
    /[\u0980-\u09FF]/.test(cleanJson) &&
    cleanJson.length > 5 &&
    !cleanJson.startsWith('{') &&
    !cleanJson.startsWith('<')
  ) {
    return {
      reply: cleanJson.trim(),
      intent: 'ask_question',
      extracted: {},
    };
  }

  return null;
}

/**
 * Single-call LangChain LCEL invocation:
 * Builds `[SystemMessage, ...alternatingHistory, HumanMessage]`, invokes the ChatModel,
 * extracts structured JSON cleanly without broken OpenAPI/tool-calling schemas.
 */
async function invokeSingleLangChainTurn(
  model: BaseChatModel,
  systemPrompt: string,
  lcHistory: BaseMessage[],
  userMessage: string,
  timeoutMs: number
): Promise<AiTurnResponse | null> {
  const strictSystem = `${systemPrompt}\n\nCRITICAL: Respond with ONLY a valid JSON object matching the exact output schema (starting with { and ending with }). No markdown fences or commentary outside the JSON.`;

  const messages: BaseMessage[] = [
    new SystemMessage(strictSystem),
    ...lcHistory,
    new HumanMessage(userMessage),
  ];

  const outputParser = new RunnableLambda({
    func: (aiMsg: unknown) => {
      const rawText = extractAiMessagePayload(aiMsg);
      return parseValidatedTurnText(rawText);
    },
  });

  const chain = model.pipe(outputParser);
  return chain.invoke(messages, { timeout: timeoutMs });
}

export interface LangChainTurnResult {
  parsed: AiTurnResponse | null;
  provider: string;
  fallbackUsed: boolean;
}

/**
 * Runs an order-agent turn through the configured LangChain chat models with fast model
 * rotation, cross-provider failover, and generateAI() safety-net fallback.
 */
export async function runLangChainOrderTurn(params: {
  settings: Partial<IAiSettings> | null;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  userMessage: string;
  temperature: number;
}): Promise<LangChainTurnResult> {
  const candidates = resolveLangChainCandidates(params.settings, params.temperature);
  const lcHistory = normalizeLangChainHistory(params.history);
  const deadline = Date.now() + 28_000;

  for (let i = 0; i < candidates.length; i++) {
    const remaining = deadline - Date.now();
    if (remaining < 1500) break;

    const candidate = candidates[i];
    const hasMore = i < candidates.length - 1;
    const attemptTimeout = hasMore ? Math.min(remaining, 11_000) : remaining;

    try {
      const model = await candidate.build();
      const parsed = await invokeSingleLangChainTurn(
        model,
        params.systemPrompt,
        lcHistory,
        params.userMessage,
        attemptTimeout
      );
      if (parsed) {
        return {
          parsed,
          provider: candidate.name,
          fallbackUsed: i > 0,
        };
      }
      console.warn(`[langchainOrderPipeline] "${candidate.name}" returned empty/unparseable JSON`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[langchainOrderPipeline] Provider "${candidate.name}" failed: ${msg.slice(0, 180)}`);
      // Stop rotating same provider on invalid API key (401/403)
      if (/\(401\)|\(403\)|API key not valid/i.test(msg)) {
        const nextDiffIndex = candidates.findIndex(
          (c, idx) => idx > i && c.providerType !== candidate.providerType
        );
        if (nextDiffIndex === -1) break;
        i = nextDiffIndex - 1;
      }
    }
  }

  // Last-resort safety net using legacy direct REST provider bundle
  try {
    const legacyRaw = await generateAI({
      system: params.systemPrompt,
      messages: [
        ...params.history.slice(-10),
        { role: 'user', content: params.userMessage },
      ],
      jsonMode: true,
      temperature: params.temperature,
      timeoutMs: 14_000,
    });
    const parsedLegacy = parseValidatedTurnText(legacyRaw);
    if (parsedLegacy) {
      return {
        parsed: parsedLegacy,
        provider: 'provider-fallback',
        fallbackUsed: true,
      };
    }
  } catch (fallbackErr) {
    console.warn(
      '[langchainOrderPipeline] Safety-net generateAI() fallback failed:',
      fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr)
    );
  }

  return {
    parsed: null,
    provider: candidates[0]?.name || 'none',
    fallbackUsed: false,
  };
}
