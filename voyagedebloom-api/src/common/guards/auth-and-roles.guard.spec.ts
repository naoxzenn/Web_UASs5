import {
  type ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { UserRole } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { JwtAuthGuard } from './jwt-auth.guard.js';
import { RolesGuard } from './roles.guard.js';

function createHttpContext(headers: Record<string, string> = {}, user?: unknown) {
  const request: Record<string, unknown> = { headers, user };
  const ctx = {
    getHandler: () => ({}),
    getClass: () => ({}),
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
  return { ctx, request };
}

describe('JwtAuthGuard & RolesGuard', () => {
  const jwtService = new JwtService({});
  const configService = {
    get: vi.fn(() => 'access-secret-key-min-16-chars'),
  } as unknown as ConfigService;

  it('allows @Public() routes without Authorization header', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(true),
    } as unknown as Reflector;
    const guard = new JwtAuthGuard(jwtService, reflector, configService);
    const { ctx } = createHttpContext();

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });

  it('rejects missing or invalid bearer tokens with UnauthorizedException', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const guard = new JwtAuthGuard(jwtService, reflector, configService);

    await expect(guard.canActivate(createHttpContext().ctx)).rejects.toThrow(
      UnauthorizedException,
    );
    await expect(
      guard.canActivate(
        createHttpContext({ authorization: 'Bearer invalid.jwt.token' }).ctx,
      ),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('attaches authenticated user from valid access JWT', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const guard = new JwtAuthGuard(jwtService, reflector, configService);

    const token = await jwtService.signAsync(
      {
        sub: 'u-1',
        email: 'partner@example.com',
        role: UserRole.PARTNER,
        partnerId: 'p-1',
      },
      { secret: 'access-secret-key-min-16-chars', expiresIn: '15m' },
    );

    const { ctx, request } = createHttpContext({
      authorization: `Bearer ${token}`,
    });

    await expect(guard.canActivate(ctx)).resolves.toBe(true);
    expect(request.user).toEqual({
      id: 'u-1',
      email: 'partner@example.com',
      role: UserRole.PARTNER,
      partnerId: 'p-1',
    });
  });

  it('enforces role-based authorization in RolesGuard', () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue([UserRole.ADMIN]),
    } as unknown as Reflector;
    const rolesGuard = new RolesGuard(reflector);

    expect(() =>
      rolesGuard.canActivate(
        createHttpContext({}, { id: 'u-1', role: UserRole.CUSTOMER }).ctx,
      ),
    ).toThrow(ForbiddenException);

    expect(
      rolesGuard.canActivate(
        createHttpContext({}, { id: 'u-2', role: UserRole.ADMIN }).ctx,
      ),
    ).toBe(true);
  });
});
