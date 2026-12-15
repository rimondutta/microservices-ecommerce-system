import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectToDatabase from '@/lib/db';
import AiSettings, { IAiSettings } from '@/models/AiSettings';
import { invalidateCache } from '@/lib/cache';
import {
  formatSafeAiSettingsResponse,
  resolveUpdatedProviderKey,
} from '@/lib/ai/settings-sanitizer';
import { assertSafeExternalUrl, sanitizeCustomHeaders } from '@toyhourse/validation';

export async function GET() {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !['admin', 'manager'].includes(session.user?.role)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    await connectToDatabase();
    let settings = (await AiSettings.findOne({ key: 'global' }).lean()) as IAiSettings | null;

    if (!settings) {
      settings = (await AiSettings.create({ key: 'global' })) as IAiSettings;
    }

    return NextResponse.json({
      settings: formatSafeAiSettingsResponse(settings),
    });
  } catch (error: unknown) {
    console.error('[GET /api/admin/ai-settings] Error:', error);
    return NextResponse.json(
      { error: 'Failed to fetch AI settings' },
      { status: 500 }
    );
  }
}

export async function PUT(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !['admin', 'manager'].includes(session.user?.role)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json();

    // Validate custom provider endpoint URL & headers against SSRF and header injection
    let validatedCustomBaseUrl = '';
    if (typeof body.custom?.baseUrl === 'string' && body.custom.baseUrl.trim()) {
      const parsed = await assertSafeExternalUrl(body.custom.baseUrl, {
        requireHttps: process.env.NODE_ENV === 'production',
      });
      validatedCustomBaseUrl = parsed.toString().replace(/\/+$/, '');
    }

    let sanitizedCustomHeadersJson = '';
    if (body.custom?.headers) {
      const safeHeaders = sanitizeCustomHeaders(body.custom.headers);
      sanitizedCustomHeadersJson =
        Object.keys(safeHeaders).length > 0 ? JSON.stringify(safeHeaders) : '';
    }

    await connectToDatabase();
    const existingSettings = (await AiSettings.findOne({ key: 'global' }).lean()) as IAiSettings | null;

    let geminiEncryptedKey: string;
    let openrouterEncryptedKey: string;
    let customEncryptedKey: string;

    try {
      geminiEncryptedKey = resolveUpdatedProviderKey({
        incomingKey: body.gemini?.apiKey,
        existingEncryptedKey: existingSettings?.gemini?.apiKey,
        clearKey: body.gemini?.clearKey,
        providerLabel: 'Gemini',
      });
      openrouterEncryptedKey = resolveUpdatedProviderKey({
        incomingKey: body.openrouter?.apiKey,
        existingEncryptedKey: existingSettings?.openrouter?.apiKey,
        clearKey: body.openrouter?.clearKey,
        providerLabel: 'OpenRouter',
      });
      customEncryptedKey = resolveUpdatedProviderKey({
        incomingKey: body.custom?.apiKey,
        existingEncryptedKey: existingSettings?.custom?.apiKey,
        clearKey: body.custom?.clearKey,
        providerLabel: 'Custom',
      });
    } catch (keyErr: unknown) {
      return NextResponse.json(
        { error: keyErr instanceof Error ? keyErr.message : 'Invalid API key payload' },
        { status: 400 }
      );
    }

    const updateDoc = {
      isChatbotEnabled: body.isChatbotEnabled !== false,
      isOrderAgentEnabled: Boolean(body.isOrderAgentEnabled),
      isSuggestionsEnabled: Boolean(body.isSuggestionsEnabled),
      activeProvider: ['gemini', 'openrouter', 'custom'].includes(body.activeProvider)
        ? body.activeProvider
        : 'gemini',
      fallbackProvider: ['gemini', 'openrouter', 'custom', 'none'].includes(
        body.fallbackProvider
      )
        ? body.fallbackProvider
        : 'none',
      gemini: {
        apiKey: geminiEncryptedKey,
        model: body.gemini?.model || 'gemini-3-flash-preview',
      },
      openrouter: {
        apiKey: openrouterEncryptedKey,
        model:
          body.openrouter?.model === 'meta-llama/llama-3.3-70b-instruct:free'
            ? 'openrouter/free'
            : body.openrouter?.model || 'openrouter/free',
      },
      custom: {
        apiKey: customEncryptedKey,
        model: body.custom?.model || 'gpt-4o-mini',
        baseUrl: validatedCustomBaseUrl,
        headers: sanitizedCustomHeadersJson,
        temperature: Number(body.custom?.temperature ?? 0.3),
        maxTokens: Number(body.custom?.maxTokens ?? 800),
      },
      storeName: body.storeName?.trim() || 'Toy Hourse',
      systemPromptExtra: body.systemPromptExtra?.trim() || '',
      globalTemperature: Number(body.globalTemperature ?? 0.15),
      strictLanguage: body.strictLanguage !== false,
      orderAgent: {
        buttonText: body.orderAgent?.buttonText?.trim() || 'Order with AI',
        agentName: body.orderAgent?.agentName?.trim() || 'Toy Hourse AI Assistant',
        agentTone: ['professional', 'friendly', 'concise'].includes(
          body.orderAgent?.agentTone
        )
          ? body.orderAgent.agentTone
          : 'professional',
        promptExtra: body.orderAgent?.promptExtra?.trim() || '',
        deliveryNote:
          body.orderAgent?.deliveryNote?.trim() ||
          'Inside Dhaka ৳70, Outside Dhaka ৳130. Cash on Delivery (COD). 2-4 business days.',
        autoCreateOrder: body.orderAgent?.autoCreateOrder !== false,
      },
      chatbot: {
        botName: body.chatbot?.botName?.trim() || 'Toy Hourse AI',
        welcomeMessage: body.chatbot?.welcomeMessage?.trim() || '',
        placeholder:
          body.chatbot?.placeholder?.trim() || 'Search toys or type a question...',
        quickPrompts: Array.isArray(body.chatbot?.quickPrompts)
          ? body.chatbot.quickPrompts
              .map((q: string) => String(q).trim())
              .filter(Boolean)
          : [],
        supportPhone: body.chatbot?.supportPhone?.trim() || '',
        deliveryInsideDhaka: Number(body.chatbot?.deliveryInsideDhaka ?? 70),
        deliveryOutsideDhaka: Number(body.chatbot?.deliveryOutsideDhaka ?? 130),
        deliveryTime: body.chatbot?.deliveryTime?.trim() || '',
        returnPolicy: body.chatbot?.returnPolicy?.trim() || '',
        primaryColor: body.chatbot?.primaryColor?.trim() || '#7C3AED',
        position:
          body.chatbot?.position === 'bottom-left' ? 'bottom-left' : 'bottom-right',
        badgeText: body.chatbot?.badgeText?.trim() || 'Live Support',
      },
    };

    const saved = (await AiSettings.findOneAndUpdate(
      { key: 'global' },
      { $set: updateDoc },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    ).lean()) as IAiSettings;

    await invalidateCache('ai:order-agent:available').catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'AI settings saved successfully!',
      settings: formatSafeAiSettingsResponse(saved),
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Failed to save settings';
    const isClientValidation =
      message.includes('Blocked unsafe') ||
      message.includes('Custom headers') ||
      message.includes('Header "') ||
      message.includes('private or reserved IP') ||
      message.includes('resolve external hostname');
    if (!isClientValidation) {
      console.error('[PUT /api/admin/ai-settings] Error:', error);
    }
    return NextResponse.json(
      { error: isClientValidation ? message : 'Failed to save settings' },
      { status: isClientValidation ? 400 : 500 }
    );
  }
}
