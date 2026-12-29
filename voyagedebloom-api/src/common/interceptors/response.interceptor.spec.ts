import { type CallHandler, type ExecutionContext } from '@nestjs/common';
import { lastValueFrom, of } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { ResponseInterceptor } from './response.interceptor.js';

describe('ResponseInterceptor', () => {
  const interceptor = new ResponseInterceptor();
  const mockContext = {} as ExecutionContext;

  it('wraps raw data in standard success envelope', async () => {
    const next: CallHandler = { handle: () => of({ status: 'ok' }) };
    const result = await lastValueFrom(interceptor.intercept(mockContext, next));

    expect(result).toEqual(
      expect.objectContaining({
        success: true,
        data: { status: 'ok' },
      }),
    );
  });

  it('does not double-wrap responses that already have success boolean', async () => {
    const preWrapped = { success: true, data: 'already-wrapped' };
    const next: CallHandler = { handle: () => of(preWrapped) };
    const result = await lastValueFrom(interceptor.intercept(mockContext, next));

    expect(result).toEqual(preWrapped);
  });
});
