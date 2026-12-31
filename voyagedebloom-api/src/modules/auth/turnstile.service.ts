import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

interface TurnstileSiteverifyResponse {
  success: boolean;
  challenge_ts?: string;
  hostname?: string;
  action?: string;
  'error-codes'?: string[];
}

const TURNSTILE_VERIFY_URL =
  'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TURNSTILE_TIMEOUT_MS = 5_000;

@Injectable()
export class TurnstileService {
  private readonly logger = new Logger(TurnstileService.name);
  private readonly secretKey?: string;
  private readonly enforce: boolean;
  private readonly allowedHostnames: string[];
  private readonly nodeEnv: string;

  constructor(private readonly configService: ConfigService) {
    this.secretKey = this.configService.get<string>('turnstile.secretKey');
    this.enforce =
      this.configService.get<boolean>('turnstile.enforce') ?? false;
    this.allowedHostnames =
      this.configService.get<string[]>('turnstile.allowedHostnames') ?? [];
    this.nodeEnv =
      this.configService.get<string>('nodeEnv') ?? 'development';
  }

  async verifyOrThrow(options: {
    token?: string;
    remoteIp?: string;
    expectedAction?: string;
  }): Promise<void> {
    const cleanToken = options.token?.trim();

    if (!this.enforce && !cleanToken) {
      return;
    }

    if (this.enforce && !cleanToken) {
      throw new BadRequestException('Bot verification token is required');
    }

    if (!this.secretKey) {
      if (this.enforce || this.nodeEnv === 'production') {
        this.logger.error(
          'Turnstile verification required but TURNSTILE_SECRET_KEY is missing',
        );
        throw new ServiceUnavailableException(
          'Bot verification service is not configured',
        );
      }
      return;
    }

    let response: Response;
    try {
      response = await fetch(TURNSTILE_VERIFY_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(TURNSTILE_TIMEOUT_MS),
        body: JSON.stringify({
          secret: this.secretKey,
          response: cleanToken,
          ...(options.remoteIp ? { remoteip: options.remoteIp } : {}),
        }),
      });
    } catch (error) {
      this.logger.warn(
        `Cloudflare Turnstile request failed: ${
          error instanceof Error ? error.name : 'NetworkError'
        }`,
      );
      throw new ServiceUnavailableException(
        'Bot verification service is temporarily unavailable',
      );
    }

    if (!response.ok) {
      this.logger.warn(
        `Cloudflare Turnstile returned HTTP ${response.status}`,
      );
      throw new ServiceUnavailableException(
        'Bot verification service is temporarily unavailable',
      );
    }

    let payload: TurnstileSiteverifyResponse;
    try {
      payload = (await response.json()) as TurnstileSiteverifyResponse;
    } catch {
      this.logger.warn('Cloudflare Turnstile returned malformed JSON');
      throw new ServiceUnavailableException(
        'Bot verification service returned an invalid response',
      );
    }

    if (!payload || typeof payload.success !== 'boolean') {
      this.logger.warn('Cloudflare Turnstile response missing boolean success');
      throw new ServiceUnavailableException(
        'Bot verification service returned an invalid response',
      );
    }

    if (!payload.success) {
      this.logger.warn(
        `Cloudflare Turnstile verification rejected (action=${options.expectedAction ?? 'none'})`,
      );
      throw new ForbiddenException(
        'Bot verification failed; please retry the challenge',
      );
    }

    if (this.allowedHostnames.length > 0) {
      const responseHost = payload.hostname?.trim().toLowerCase();
      if (!responseHost || !this.allowedHostnames.includes(responseHost)) {
        this.logger.warn('Cloudflare Turnstile hostname mismatch');
        throw new ForbiddenException('Bot verification failed');
      }
    }

    if (
      options.expectedAction &&
      payload.action &&
      payload.action !== options.expectedAction
    ) {
      this.logger.warn('Cloudflare Turnstile action mismatch');
      throw new ForbiddenException('Bot verification failed');
    }
  }
}
