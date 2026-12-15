import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify } from 'jose';
import type { GatewayEnv } from '../config/gateway.env.js';
import { GATEWAY_ENV } from '../security/rate-limiter.service.js';

export interface VerifiedJwtUser {
  id: string;
  email: string;
  role: string;
  name?: string;
}

@Injectable()
export class JwtVerifierService {
  private readonly secretBytes: Uint8Array;

  constructor(@Inject(GATEWAY_ENV) env: GatewayEnv) {
    this.secretBytes = new TextEncoder().encode(env.JWT_SECRET);
  }

  async verifyBearerToken(authHeader: string | undefined): Promise<VerifiedJwtUser | null> {
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return null;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) return null;

    try {
      const { payload } = await jwtVerify(token, this.secretBytes);
      const id = typeof payload.id === 'string' ? payload.id : '';
      const email = typeof payload.email === 'string' ? payload.email : '';
      const role = typeof payload.role === 'string' ? payload.role : 'customer';
      const name = typeof payload.name === 'string' ? payload.name : undefined;

      if (!id || !email) return null;
      return { id, email, role, name };
    } catch {
      return null;
    }
  }
}
