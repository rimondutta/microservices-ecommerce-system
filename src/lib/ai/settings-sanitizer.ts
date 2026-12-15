import { decryptApiKey, encryptApiKey, isMaskedKey, maskApiKey } from '@/lib/ai/crypto';
import { cleanEnv } from '@/lib/env';
import type { IAiSettings } from '@/models/AiSettings';

/**
 * Resolves the new encrypted database value for a provider key on PUT.
 * Preserves existing encrypted DB value when the admin submits a masked placeholder or blank value.
 */
export function resolveUpdatedProviderKey(params: {
  incomingKey: unknown;
  existingEncryptedKey?: string;
  clearKey?: boolean;
  providerLabel: string;
}): string {
  if (params.clearKey === true) {
    return '';
  }

  const existing = params.existingEncryptedKey || '';
  if (typeof params.incomingKey !== 'string') {
    return existing;
  }

  const incoming = params.incomingKey.trim();
  if (!incoming || isMaskedKey(incoming)) {
    return existing;
  }

  if (incoming.includes('@')) {
    throw new Error(
      `Invalid ${params.providerLabel} API Key: The submitted value looks like a browser login credential or email.`
    );
  }

  return encryptApiKey(incoming);
}

/**
 * Formats AI settings for Admin HTTP responses.
 * SECURITY: Never returns plaintext decrypted API keys or server .env secrets.
 */
export function formatSafeAiSettingsResponse(settings: Partial<IAiSettings> | null | undefined) {
  const geminiDecrypted = decryptApiKey(settings?.gemini?.apiKey);
  const openrouterDecrypted = decryptApiKey(settings?.openrouter?.apiKey);
  const customDecrypted = decryptApiKey(settings?.custom?.apiKey);

  const envGemini = cleanEnv(process.env.GEMINI_API_KEY);
  const envOpenrouter = cleanEnv(process.env.OPENROUTER_API_KEY);

  const effectiveGemini = geminiDecrypted || envGemini || '';
  const effectiveOpenrouter = openrouterDecrypted || envOpenrouter || '';
  const effectiveCustom = customDecrypted || '';

  return {
    isChatbotEnabled: settings?.isChatbotEnabled !== false,
    isOrderAgentEnabled: Boolean(settings?.isOrderAgentEnabled),
    isSuggestionsEnabled: Boolean(settings?.isSuggestionsEnabled),
    activeProvider: settings?.activeProvider || 'gemini',
    fallbackProvider: settings?.fallbackProvider || 'none',
    gemini: {
      apiKey: maskApiKey(effectiveGemini),
      isConfigured: Boolean(effectiveGemini),
      model: settings?.gemini?.model || 'gemini-3-flash-preview',
      hasEnvFallback: Boolean(envGemini),
    },
    openrouter: {
      apiKey: maskApiKey(effectiveOpenrouter),
      isConfigured: Boolean(effectiveOpenrouter),
      model: settings?.openrouter?.model || 'openrouter/free',
      hasEnvFallback: Boolean(envOpenrouter),
    },
    custom: {
      apiKey: maskApiKey(effectiveCustom),
      isConfigured: Boolean(effectiveCustom),
      model: settings?.custom?.model || 'gpt-4o-mini',
      baseUrl: settings?.custom?.baseUrl || '',
      headers: settings?.custom?.headers || '',
      temperature: settings?.custom?.temperature ?? 0.3,
      maxTokens: settings?.custom?.maxTokens ?? 800,
    },
    storeName: settings?.storeName || 'Toy Hourse',
    systemPromptExtra: settings?.systemPromptExtra || '',
    globalTemperature: settings?.globalTemperature ?? 0.15,
    strictLanguage: settings?.strictLanguage !== false,
    orderAgent: {
      buttonText: settings?.orderAgent?.buttonText || 'Order with AI',
      agentName: settings?.orderAgent?.agentName || 'Toy Hourse AI Assistant',
      agentTone: settings?.orderAgent?.agentTone || 'professional',
      promptExtra: settings?.orderAgent?.promptExtra || '',
      deliveryNote:
        settings?.orderAgent?.deliveryNote ||
        'Inside Dhaka ৳70, Outside Dhaka ৳130. Cash on Delivery (COD). 2-4 business days.',
      autoCreateOrder: settings?.orderAgent?.autoCreateOrder !== false,
    },
    chatbot: {
      botName: settings?.chatbot?.botName || 'Toy Hourse AI',
      welcomeMessage:
        settings?.chatbot?.welcomeMessage ||
        'Hello! Welcome to Toy Hourse. Ask me anything to find the best toys for your child or for any store information.',
      placeholder: settings?.chatbot?.placeholder || 'Search toys or type a question...',
      quickPrompts:
        Array.isArray(settings?.chatbot?.quickPrompts) &&
        settings.chatbot.quickPrompts.length > 0
          ? settings.chatbot.quickPrompts
          : [
              'Popular Toys',
              'Toys for 1-3 Years',
              'Delivery Charges & Time',
              'Cash on Delivery Info',
            ],
      supportPhone: settings?.chatbot?.supportPhone || '',
      deliveryInsideDhaka: settings?.chatbot?.deliveryInsideDhaka ?? 70,
      deliveryOutsideDhaka: settings?.chatbot?.deliveryOutsideDhaka ?? 130,
      deliveryTime:
        settings?.chatbot?.deliveryTime ||
        'Inside Dhaka 24-48 hours, Outside Dhaka 2-3 days',
      returnPolicy:
        settings?.chatbot?.returnPolicy || '7-day easy return and replacement policy',
      primaryColor: settings?.chatbot?.primaryColor || '#7C3AED',
      position: settings?.chatbot?.position || 'bottom-right',
      badgeText: settings?.chatbot?.badgeText || 'Live Support',
    },
  };
}
