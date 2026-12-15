import { assertSafeExternalUrl, sanitizeCustomHeaders } from '@toyhourse/validation';
import { AIProvider, GenerateOptions } from './types';

export interface CustomProviderConfig {
  apiKey?: string;
  model: string;
  baseUrl: string;
  headers?: string;
  temperature?: number;
  maxTokens?: number;
}

const MAX_RESPONSE_BYTES = 256 * 1024;

export class CustomProvider implements AIProvider {
  private config: CustomProviderConfig;

  constructor(config: CustomProviderConfig) {
    this.config = config;
  }

  async generate(options: GenerateOptions): Promise<string> {
    const rawBaseUrl = (this.config.baseUrl || '').trim().replace(/\/+$/, '');
    if (!rawBaseUrl) {
      throw new Error('Custom provider Base URL is required');
    }

    const endpoint = rawBaseUrl.endsWith('/chat/completions')
      ? rawBaseUrl
      : `${rawBaseUrl}/chat/completions`;

    // Enforce SSRF & DNS rebinding protection before outbound fetch
    const validatedUrl = await assertSafeExternalUrl(endpoint, {
      requireHttps: process.env.NODE_ENV === 'production',
    });

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };

      if (this.config.headers) {
        const sanitizedExtra = sanitizeCustomHeaders(this.config.headers);
        Object.assign(headers, sanitizedExtra);
      }

      if (this.config.apiKey) {
        headers['Authorization'] = `Bearer ${this.config.apiKey}`;
      }

      const messages: Array<{ role: string; content: string }> = [];

      if (options.system) {
        messages.push({ role: 'system', content: options.system });
      }

      for (const msg of options.messages) {
        messages.push({ role: msg.role, content: msg.content });
      }

      const bodyPayload: Record<string, unknown> = {
        model: this.config.model || 'gpt-4o-mini',
        messages,
        temperature: options.temperature ?? this.config.temperature ?? 0.3,
        max_tokens: options.maxTokens ?? this.config.maxTokens ?? 1024,
      };

      if (options.jsonMode) {
        bodyPayload.response_format = { type: 'json_object' };
      }

      const response = await fetch(validatedUrl.toString(), {
        method: 'POST',
        headers,
        body: JSON.stringify(bodyPayload),
        redirect: 'error',
        signal: controller.signal,
      });

      const contentLength = Number(response.headers.get('content-length') || 0);
      if (contentLength > MAX_RESPONSE_BYTES) {
        throw new Error('Custom AI provider response exceeded maximum size limit');
      }

      const rawText = await response.text();
      if (Buffer.byteLength(rawText, 'utf8') > MAX_RESPONSE_BYTES) {
        throw new Error('Custom AI provider response exceeded maximum size limit');
      }

      if (!response.ok) {
        throw new Error(`Custom AI provider error (${response.status})`);
      }

      const data = JSON.parse(rawText) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;

      if (!content) {
        throw new Error('Custom AI provider returned an empty response');
      }

      return content;
    } catch (err: unknown) {
      if ((err as Error)?.name === 'AbortError') {
        throw new Error('Custom AI provider request timed out (15s)');
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
    }
  }
}
