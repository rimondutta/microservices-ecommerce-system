import { BadGatewayException, ConflictException, HttpException } from '@nestjs/common';
import {
  CORRELATION_ID_HEADER,
  INTERNAL_SERVICE_TOKEN_HEADER,
  type ReserveInventoryRequest,
} from '@toyhourse/contracts';
import { getCorrelationId } from '@toyhourse/observability';
import {
  INTERNAL_TIMESTAMP_HEADER,
  signInternalServiceToken,
} from '@toyhourse/service-kit';
import type { OrderEnv } from '../config/order.env.js';
import type { CatalogProductView } from './pricing.helper.js';

export interface OrderDownstreamGateway {
  fetchCatalogProducts(productIds: string[]): Promise<Map<string, CatalogProductView>>;
  reserveInventory(request: ReserveInventoryRequest): Promise<{
    success: boolean;
    idempotent: boolean;
    reservationId: string;
    orderId: string;
    expiresAt: string;
  }>;
  commitInventory(orderId: string): Promise<{ success: boolean }>;
  releaseInventory(orderId: string, reason: string): Promise<{ success: boolean }>;
}

export class HttpOrderDownstreamGateway implements OrderDownstreamGateway {
  constructor(private readonly env: OrderEnv) {}

  private async postJson<T>(baseUrl: string, path: string, body: unknown): Promise<T> {
    const correlationId = getCorrelationId() || `ord-${Date.now()}`;
    const { token, timestamp } = signInternalServiceToken({
      secret: this.env.INTERNAL_SERVICE_SECRET,
      method: 'POST',
      path,
      correlationId,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);

    try {
      const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [CORRELATION_ID_HEADER]: correlationId,
          [INTERNAL_SERVICE_TOKEN_HEADER]: token,
          [INTERNAL_TIMESTAMP_HEADER]: timestamp,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: Record<string, unknown> = {};
      if (text) {
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = { message: text };
        }
      }

      if (!response.ok) {
        const message =
          (typeof parsed.error === 'string' && parsed.error) ||
          (typeof parsed.message === 'string' && parsed.message) ||
          `Downstream error (${response.status})`;
        if (response.status === 409) {
          throw new ConflictException(message);
        }
        throw new HttpException(message, response.status);
      }

      return parsed as T;
    } catch (err) {
      if (err instanceof HttpException) throw err;
      throw new BadGatewayException(
        err instanceof Error ? err.message : 'Downstream service unavailable'
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  async fetchCatalogProducts(
    productIds: string[]
  ): Promise<Map<string, CatalogProductView>> {
    const data = await this.postJson<{ products?: CatalogProductView[] }>(
      this.env.CATALOG_SERVICE_URL,
      '/api/catalog/internal/products/batch',
      { productIds }
    );

    const map = new Map<string, CatalogProductView>();
    for (const product of data.products ?? []) {
      map.set(String(product._id), product);
    }
    return map;
  }

  async reserveInventory(request: ReserveInventoryRequest) {
    return this.postJson<{
      success: boolean;
      idempotent: boolean;
      reservationId: string;
      orderId: string;
      expiresAt: string;
    }>(this.env.INVENTORY_SERVICE_URL, '/api/inventory/internal/reserve', request);
  }

  async commitInventory(orderId: string) {
    return this.postJson<{ success: boolean }>(
      this.env.INVENTORY_SERVICE_URL,
      '/api/inventory/internal/commit',
      { orderId }
    );
  }

  async releaseInventory(orderId: string, reason: string) {
    return this.postJson<{ success: boolean }>(
      this.env.INVENTORY_SERVICE_URL,
      '/api/inventory/internal/release',
      { orderId, reason }
    );
  }
}
