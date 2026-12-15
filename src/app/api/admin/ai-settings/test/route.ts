import { NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import connectToDatabase from '@/lib/db';
import AiSettings, { IAiSettings } from '@/models/AiSettings';
import { decryptApiKey, isMaskedKey } from '@/lib/ai/crypto';
import { cleanEnv } from '@/lib/env';
import { assertSafeExternalUrl, sanitizeCustomHeaders } from '@toyhourse/validation';
import { GeminiProvider } from '@/lib/ai/providers/gemini';
import { OpenRouterProvider } from '@/lib/ai/providers/openrouter';
import { CustomProvider } from '@/lib/ai/providers/custom';
import { AIProvider } from '@/lib/ai/providers/types';

export async function POST(req: Request) {
  try {
    const session = await getServerSession(authOptions);
    if (!session || !['admin', 'manager'].includes(session.user?.role)) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const body = await req.json().catch(() => ({}));
    const { provider = 'gemini', apiKey, model, baseUrl, headers } = body;

    await connectToDatabase();
    const settings = (await AiSettings.findOne({ key: 'global' }).lean()) as IAiSettings | null;

    let targetProvider: AIProvider | null = null;

    if (provider === 'gemini') {
      let resolvedKey = apiKey && !isMaskedKey(apiKey) && apiKey.trim() !== '' ? apiKey.trim() : '';
      if (!resolvedKey) {
        resolvedKey = decryptApiKey(settings?.gemini?.apiKey) || cleanEnv(process.env.GEMINI_API_KEY);
      }
      if (!resolvedKey) {
        return NextResponse.json(
          { success: false, error: 'Gemini API Key not found. Please provide an API key.' },
          { status: 400 }
        );
      }
      targetProvider = new GeminiProvider(resolvedKey, model || settings?.gemini?.model || 'gemini-3-flash-preview');
    } else if (provider === 'openrouter') {
      let resolvedKey = apiKey && !isMaskedKey(apiKey) && apiKey.trim() !== '' ? apiKey.trim() : '';
      if (!resolvedKey) {
        resolvedKey = decryptApiKey(settings?.openrouter?.apiKey) || cleanEnv(process.env.OPENROUTER_API_KEY);
      }
      if (!resolvedKey) {
        return NextResponse.json(
          { success: false, error: 'OpenRouter API Key not found. Please provide an API key.' },
          { status: 400 }
        );
      }
      targetProvider = new OpenRouterProvider(
        resolvedKey,
        model || settings?.openrouter?.model || 'openrouter/free'
      );
    } else if (provider === 'custom') {
      let resolvedKey = apiKey && !isMaskedKey(apiKey) && apiKey.trim() !== '' ? apiKey.trim() : '';
      if (!resolvedKey) {
        resolvedKey = decryptApiKey(settings?.custom?.apiKey) || '';
      }
      const resolvedUrl = baseUrl || settings?.custom?.baseUrl || '';
      if (!resolvedUrl) {
        return NextResponse.json(
          { success: false, error: 'Base URL is required for Custom Provider.' },
          { status: 400 }
        );
      }
      await assertSafeExternalUrl(resolvedUrl, {
        requireHttps: process.env.NODE_ENV === 'production',
      });
      const rawHeaders = headers || settings?.custom?.headers;
      const safeHeadersObj = rawHeaders ? sanitizeCustomHeaders(rawHeaders) : {};
      targetProvider = new CustomProvider({
        apiKey: resolvedKey,
        baseUrl: resolvedUrl,
        model: model || settings?.custom?.model || 'gpt-4o-mini',
        headers: Object.keys(safeHeadersObj).length > 0 ? JSON.stringify(safeHeadersObj) : '',
      });
    }

    if (!targetProvider) {
      return NextResponse.json(
        { success: false, error: 'Invalid provider configuration.' },
        { status: 400 }
      );
    }

    const testReply = await targetProvider.generate({
      system: 'You are a test assistant. Reply with a short polite confirmation in English (maximum 1 sentence).',
      messages: [{ role: 'user', content: 'Hi, are you ready?' }],
      temperature: 0.1,
      maxTokens: 400,
    });

    return NextResponse.json({
      success: true,
      message: 'Connection successful! Provider is responding properly.',
      reply: testReply,
    });
  } catch (error: unknown) {
    const msg = error instanceof Error ? error.message : 'Connection test failed.';
    const isBlockedInput =
      msg.includes('Blocked unsafe') ||
      msg.includes('Custom headers') ||
      msg.includes('Header "') ||
      msg.includes('private or reserved IP') ||
      msg.includes('resolve external hostname') ||
      msg.includes('Invalid value');
    if (!isBlockedInput) {
      console.error('[POST /api/admin/ai-settings/test] Error:', msg);
    }
    return NextResponse.json(
      {
        success: false,
        error: `Connection test failed: ${msg}`,
      },
      { status: isBlockedInput ? 400 : 500 }
    );
  }
}

