import { TestBed } from '@angular/core/testing';
import { createClient } from '@supabase/supabase-js';
import { SupabaseService } from '../supabase/supabase.service';
import { AuthService } from './auth.service';

describe('Supabase SDK default email redirects', () => {
  beforeEach(() => localStorage.clear());

  it.each(['signup', 'recover'] as const)(
    'uses the verifier created by %s to exchange the default link code',
    async (operation) => {
      const user = { id: 'fixture', email_confirmed_at: '2026-01-01' };
      const token =
        'fixture.' + btoa(JSON.stringify({ session_id: 'fixture-session' })) + '.fixture';
      const authFetch = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        const body = JSON.parse(String(init?.body));
        if (url.pathname.endsWith('/' + operation)) {
          expect(url.searchParams.get('redirect_to')).toMatch(/\/auth\/callback$/);
          expect(body.code_challenge).toEqual(expect.any(String));
          return Response.json(operation === 'signup' ? { user } : {});
        }
        expect(url.searchParams.get('grant_type')).toBe('pkce');
        expect(body).toEqual({ auth_code: 'fixture-code', code_verifier: expect.any(String) });
        return Response.json({
          user,
          access_token: token,
          refresh_token: 'fixture-refresh',
          token_type: 'bearer',
          expires_in: 3600,
        });
      });
      const entries = new Map<string, string>();
      const client = createClient('https://fixture.supabase.co', 'sb_publishable_fixture', {
        global: { fetch: authFetch },
        auth: {
          flowType: 'pkce',
          detectSessionInUrl: false,
          autoRefreshToken: false,
          storage: {
            getItem: (key) => entries.get(key) ?? null,
            setItem: (key, value) => {
              entries.set(key, value);
            },
            removeItem: (key) => {
              entries.delete(key);
            },
          },
        },
      });
      TestBed.configureTestingModule({
        providers: [{ provide: SupabaseService, useValue: { client, configured: true } }],
      });
      const auth = TestBed.inject(AuthService);
      await auth.ready;
      if (operation === 'signup') {
        await auth.signUp('Test Name', 'person@example.test', 'test password');
      } else {
        await auth.forgotPassword('person@example.test');
      }
      expect(await auth.confirmLink(new URLSearchParams('code=fixture-code'))).toBe(
        operation === 'signup' ? 'signed-in' : 'recovery',
      );
      expect(auth.needsPasswordReset()).toBe(operation === 'recover');
      expect(authFetch).toHaveBeenCalledTimes(2);
    },
  );
});
