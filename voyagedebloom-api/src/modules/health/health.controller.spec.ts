import { describe, expect, it, vi } from 'vitest';
import type { PrismaService } from '../../database/prisma.service.js';
import { HealthController } from './health.controller.js';

describe('HealthController', () => {
  it('returns connected when database is healthy', async () => {
    const prisma = { isHealthy: vi.fn().mockResolvedValue(true) } as unknown as PrismaService;
    const controller = new HealthController(prisma);

    const res = await controller.check();
    expect(res.status).toBe('ok');
    expect(res.service).toBe('voyagedebloom-api');
    expect(res.database).toBe('connected');
  });

  it('returns disconnected when database is unreachable', async () => {
    const prisma = { isHealthy: vi.fn().mockResolvedValue(false) } as unknown as PrismaService;
    const controller = new HealthController(prisma);

    const res = await controller.check();
    expect(res.status).toBe('ok');
    expect(res.database).toBe('disconnected');
  });
});
