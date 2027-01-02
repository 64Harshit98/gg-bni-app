import { describe, expect, it } from 'vitest';
import { authRetryDelayMs, isTransientAuthError } from './authErrors';

describe('isTransientAuthError', () => {
  it('treats network and offline failures as transient', () => {
    expect(isTransientAuthError({ code: 'auth/network-request-failed' })).toBe(true);
    expect(isTransientAuthError({ code: 'unavailable', message: 'x' })).toBe(true);
    expect(isTransientAuthError({ code: 'deadline-exceeded' })).toBe(true);
    expect(isTransientAuthError(new Error('Failed to get document because the client is offline.'))).toBe(true);
  });

  it('does not treat real auth or permission failures as transient', () => {
    expect(isTransientAuthError({ code: 'permission-denied' })).toBe(false);
    expect(isTransientAuthError({ code: 'auth/user-token-expired' })).toBe(false);
    expect(isTransientAuthError({ code: 'auth/user-disabled' })).toBe(false);
    expect(isTransientAuthError(new Error('boom'))).toBe(false);
    expect(isTransientAuthError(null)).toBe(false);
    expect(isTransientAuthError('offline')).toBe(false);
  });
});

describe('authRetryDelayMs', () => {
  it('backs off and caps at 30s', () => {
    expect(authRetryDelayMs(0)).toBe(2000);
    expect(authRetryDelayMs(1)).toBe(4000);
    expect(authRetryDelayMs(3)).toBe(16000);
    expect(authRetryDelayMs(4)).toBe(30000);
    expect(authRetryDelayMs(20)).toBe(30000);
  });
});
