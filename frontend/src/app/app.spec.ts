import { Location } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import { App } from './app';
import { routes } from './app.routes';
import { AuthService } from './core/auth/auth.service';
import { safeReturnUrl } from './core/auth/auth.guards';
import { SupabaseService } from './core/supabase/supabase.service';

const verified = { user: { id: 'test-user', email_confirmed_at: '2026-01-01' } } as Session;
const recoverySession = {
  ...verified,
  access_token: 'mock.' + btoa(JSON.stringify({ session_id: 'recovery-session' })) + '.mock',
};
const email = 'example@example.test';
const password = 'test password';

describe('MoneyPilot routes and authentication', () => {
  let emit: (event: AuthChangeEvent, session: Session | null) => void;
  const api = {
    onAuthStateChange: vi.fn(),
    getSession: vi.fn(),
    signUp: vi.fn(),
    signInWithPassword: vi.fn(),
    signInWithOAuth: vi.fn(),
    resend: vi.fn(),
    exchangeCodeForSession: vi.fn(),
    resetPasswordForEmail: vi.fn(),
    updateUser: vi.fn(),
    signOut: vi.fn(),
  };
  const response = (session: Session | null = null) => ({ data: { session }, error: null });
  const navigate = (url: string) => RouterTestingHarness.create(url);
  const currentUrl = () => TestBed.inject(Router).url;

  beforeEach(() => {
    vi.resetAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: () => ({ matches: false, addEventListener: () => {} }),
    });
    api.onAuthStateChange.mockImplementation((callback) => {
      emit = callback;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    api.getSession.mockResolvedValue(response());
    TestBed.configureTestingModule({
      providers: [
        provideRouter(routes),
        { provide: SupabaseService, useValue: { configured: true, client: { auth: api } } },
      ],
    });
  });

  it('preserves the landing page and all required sections', async () => {
    const page = (await navigate('/')).routeNativeElement!;
    expect(page.textContent).toContain('Make sense of today.');
    for (const id of ['features', 'how-it-works', 'privacy', 'faqs', 'dashboard-preview'])
      expect(page.querySelector('#' + id)).toBeTruthy();
    expect(page.textContent).toContain('fictional');
  });

  it.each([
    'onboarding',
    'dashboard',
    'accounts',
    'transactions',
    'budgets',
    'bills',
    'goals',
    'reports',
    'settings',
  ])('protects /%s and preserves the return URL', async (path) => {
    const target = '/' + path + '?view=monthly#summary';
    await navigate(target);
    const url = TestBed.inject(Router).parseUrl(currentUrl());
    expect(currentUrl()).toMatch(/^\/login\?/);
    expect(url.queryParamMap.get('returnUrl')).toBe(target);
  });

  it.each([
    '//external.test',
    '/\\external.test',
    '/login',
    'https://external.test',
    '/%2f%2fexternal.test',
  ])('rejects unsafe or looping return URL %s', (url) =>
    expect(safeReturnUrl(url)).toBe('/dashboard'),
  );

  it('waits for session restoration before resolving protected navigation', async () => {
    let resolve!: (value: ReturnType<typeof response>) => void;
    api.getSession.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const auth = TestBed.inject(AuthService);
    expect(auth.loading()).toBe(true);
    const harness = navigate('/dashboard');
    resolve(response(verified));
    expect((await harness).routeNativeElement?.querySelector('h1')?.textContent).toBe('Dashboard');
    expect(auth.loading()).toBe(false);
    expect(auth.signedIn()).toBe(true);
    emit('TOKEN_REFRESHED', verified);
    expect(auth.signedIn()).toBe(true);
    emit('SIGNED_OUT', null);
    expect(auth.signedIn()).toBe(false);
  });

  it('redirects an open protected page when the session expires', async () => {
    api.getSession.mockResolvedValue(response(verified));
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await TestBed.inject(Router).navigateByUrl('/onboarding');
    expect(currentUrl()).toBe('/onboarding');
    emit('SIGNED_OUT', null);
    fixture.detectChanges();
    await vi.waitFor(() =>
      expect(currentUrl()).toContain('/login?returnUrl=%2Fonboarding&reason=expired'),
    );
  });

  it('keeps the current session when logout fails', async () => {
    api.getSession.mockResolvedValue(response(verified));
    api.signOut.mockResolvedValue({ error: { code: 'network_error' } });
    const auth = TestBed.inject(AuthService);
    await auth.ready;
    await expect(auth.signOut()).rejects.toMatchObject({ code: 'network_error' });
    expect(auth.signedIn()).toBe(true);
  });

  it('redirects authenticated users away from login and signup', async () => {
    api.getSession.mockResolvedValue(response(verified));
    const harness = await navigate('/login?returnUrl=%2Freports');
    expect(currentUrl()).toBe('/reports');
    await harness.navigateByUrl('/signup');
    expect(currentUrl()).toBe('/dashboard');
  });

  it('denies an unconfirmed restored session', async () => {
    api.getSession.mockResolvedValue(response({ user: { id: 'test-user' } } as Session));
    await navigate('/dashboard');
    expect(currentUrl()).toMatch(/^\/login\?/);
  });

  function fill(harness: RouterTestingHarness, fields: Record<string, string>) {
    const page = harness.routeNativeElement!;
    for (const [id, value] of Object.entries(fields)) {
      const input = page.querySelector<HTMLInputElement>('#auth-' + id)!;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return page.querySelector('form')!;
  }

  it('registers with full_name and prevents duplicate submissions and rapid resend', async () => {
    api.signUp.mockResolvedValue(response());
    const harness = await navigate('/registration');
    const form = fill(harness, { name: ' Test Person ', email, password });
    form.dispatchEvent(new Event('submit'));
    form.dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(currentUrl()).toMatch(/^\/verify-email/));
    expect(api.signUp).toHaveBeenCalledExactlyOnceWith({
      email,
      password,
      options: {
        data: { full_name: 'Test Person' },
        emailRedirectTo: expect.stringMatching(/\/auth\/callback$/),
      },
    });
    const auth = TestBed.inject(AuthService);
    await expect(auth.resend(email)).rejects.toMatchObject({ code: 'over_email_send_rate_limit' });
    expect(api.resend).not.toHaveBeenCalled();
  });

  it('resends an eligible verification email using Supabase signup resend', async () => {
    api.resend.mockResolvedValue({ error: null });
    const auth = TestBed.inject(AuthService);
    await auth.resend(email);
    expect(api.resend).toHaveBeenCalledExactlyOnceWith({
      type: 'signup',
      email,
      options: { emailRedirectTo: expect.stringMatching(/\/auth\/callback$/) },
    });
    expect(auth.resendWait(email)).toBeGreaterThan(0);
  });

  it('validates the signup form before submitting', async () => {
    const harness = await navigate('/signup');
    fill(harness, { name: ' ', email: 'invalid', password: 'short' }).dispatchEvent(
      new Event('submit'),
    );
    harness.detectChanges();
    expect(api.signUp).not.toHaveBeenCalled();
    expect(harness.routeNativeElement?.querySelectorAll('[aria-invalid="true"]')).toHaveLength(3);
  });

  it('logs in to the preserved route and logs out through the workspace', async () => {
    api.signInWithPassword.mockResolvedValue(response(verified));
    api.signOut.mockResolvedValue({ error: null });
    const harness = await navigate('/accounts');
    fill(harness, { email, password }).dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(currentUrl()).toBe('/accounts'));
    harness.detectChanges();
    const button =
      harness.routeNativeElement!.querySelector<HTMLButtonElement>('.workspace-logout')!;
    button.click();
    await vi.waitFor(() => expect(currentUrl()).toBe('/login'));
    expect(api.signInWithPassword).toHaveBeenCalledExactlyOnceWith({ email, password });
    expect(api.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
    expect(TestBed.inject(AuthService).signedIn()).toBe(false);
  });

  it.each([
    ['invalid_credentials', 'The email or password is incorrect.'],
    ['', 'Check your connection'],
  ])('shows a safe login error for %s', async (code, message) => {
    api.signInWithPassword.mockResolvedValue({ error: { code, message: 'Raw vendor error' } });
    const harness = await navigate('/login');
    fill(harness, { email, password }).dispatchEvent(new Event('submit'));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement?.querySelector('[role="alert"]')?.textContent).toContain(
        message,
      );
    });
    expect(currentUrl()).toBe('/login');
  });

  it('sends unconfirmed logins to verification', async () => {
    api.signInWithPassword.mockResolvedValue({ error: { code: 'email_not_confirmed' } });
    const harness = await navigate('/login');
    fill(harness, { email, password }).dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(currentUrl()).toMatch(/^\/verify-email/));
  });

  const googleSession = {
    ...verified,
    user: { ...verified.user, app_metadata: { provider: 'google' } },
  };
  const oauthStarted = { data: { url: 'https://auth.example.test/authorize' }, error: null };

  function googleButton(harness: RouterTestingHarness) {
    return harness.routeNativeElement!.querySelector<HTMLButtonElement>('.google-button')!;
  }

  it.each(['/login', '/registration'])('starts Google OAuth from %s only once', async (url) => {
    api.signInWithOAuth.mockResolvedValue(oauthStarted);
    const harness = await navigate(url);
    expect(googleButton(harness).textContent).toContain('Continue with Google');
    googleButton(harness).click();
    googleButton(harness).click();
    fill(harness, { email, password }).dispatchEvent(new Event('submit'));
    expect(api.signInWithOAuth).toHaveBeenCalledExactlyOnceWith({
      provider: 'google',
      options: { redirectTo: window.location.origin + '/auth/callback?source=google' },
    });
    expect(api.signInWithPassword).not.toHaveBeenCalled();
    expect(api.signUp).not.toHaveBeenCalled();
    harness.detectChanges();
    expect(googleButton(harness).disabled).toBe(true);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    harness.detectChanges();
    expect(googleButton(harness).disabled).toBe(false);
  });

  it('preserves the guarded destination through the Google PKCE callback', async () => {
    api.signInWithOAuth.mockResolvedValue(oauthStarted);
    api.exchangeCodeForSession.mockResolvedValue(response(googleSession));
    const harness = await navigate('/transactions?view=recent#summary');
    googleButton(harness).click();
    await harness.navigateByUrl('/auth/callback?source=google&code=fixture-code');
    await vi.waitFor(() => expect(currentUrl()).toBe('/transactions?view=recent#summary'));
    expect(api.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('fixture-code', undefined);
    expect(TestBed.inject(AuthService).signedIn()).toBe(true);
    expect(TestBed.inject(Location).path(true)).not.toContain('fixture-code');
    expect(sessionStorage.getItem('moneypilot-google-return')).toBeNull();
  });

  it.each([
    ['https://external.test', Date.now() + 60_000],
    ['/reports', 0],
  ])('uses the dashboard for an unsafe or expired Google destination', async (path, expires) => {
    sessionStorage.setItem('moneypilot-google-return', JSON.stringify({ path, expires }));
    api.exchangeCodeForSession.mockResolvedValue(response(googleSession));
    await navigate('/auth/callback?source=google&code=fixture-code');
    await vi.waitFor(() => expect(currentUrl()).toBe('/dashboard'));
  });

  it('restores a saved Google session before protected navigation', async () => {
    api.getSession.mockResolvedValue(response(googleSession));
    const harness = await navigate('/accounts');
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Accounts');
    expect(TestBed.inject(AuthService).signedIn()).toBe(true);
    expect(api.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it('shows a retryable Google initiation error without exposing the vendor message', async () => {
    api.signInWithOAuth.mockResolvedValue({ error: { message: 'private vendor details' } });
    const harness = await navigate('/login');
    googleButton(harness).click();
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement?.querySelector('[role="alert"]')?.textContent).toContain(
        'We couldn’t complete Google sign-in',
      );
    });
    expect(googleButton(harness).disabled).toBe(false);
    expect(harness.routeNativeElement?.textContent).not.toContain('private vendor details');
  });

  it.each([
    ['error=access_denied&error_description=private', null, 'canceled'],
    ['code=fixture-code', 'flow_state_expired', 'expired'],
    ['code=first&code=second', null, 'invalid'],
  ])('handles Google callback errors and offers a safe retry', async (query, code, message) => {
    if (code) api.exchangeCodeForSession.mockResolvedValue({ error: { code } });
    const harness = await navigate('/auth/callback?source=google&' + query);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement?.querySelector('[role="alert"]')?.textContent).toContain(
        message,
      );
    });
    if (!code) expect(api.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(harness.routeNativeElement?.textContent).not.toContain('private');
    expect(TestBed.inject(Location).path(true)).toBe('/auth/callback');
    expect(TestBed.inject(AuthService).signedIn()).toBe(false);
  });

  it('exchanges the default verification code and replaces the callback route', async () => {
    sessionStorage.setItem(
      'moneypilot-google-return',
      JSON.stringify({ path: '/reports', expires: Date.now() + 60_000 }),
    );
    api.exchangeCodeForSession.mockResolvedValue(response(verified));
    await navigate('/auth/callback?code=synthetic');
    await vi.waitFor(() => expect(currentUrl()).toBe('/dashboard'));
    expect(api.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('synthetic', undefined);
    expect(TestBed.inject(Location).path()).toBe('/dashboard');
  });

  it.each([
    ['/auth/callback#access_token=synthetic&type=recovery', 'invalid'],
    ['/auth/callback?code=first&code=second', 'invalid'],
    ['/auth/callback#error=access_denied&error_code=otp_expired', 'expired'],
    ['/auth/callback?error=access_denied&error_code=otp_expired', 'expired'],
  ])('handles an unusable callback %s without exchanging credentials', async (url, message) => {
    const harness = await navigate(url);
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement?.querySelector('[role="alert"]')?.textContent).toContain(
        message,
      );
    });
    expect(TestBed.inject(Location).path(true)).toBe('/auth/callback');
    expect(api.exchangeCodeForSession).not.toHaveBeenCalled();
    expect(TestBed.inject(AuthService).signedIn()).toBe(false);
  });

  it('shows how to recover when the PKCE verifier is missing on another browser', async () => {
    api.exchangeCodeForSession.mockResolvedValue({
      error: { code: 'pkce_code_verifier_not_found' },
    });
    const harness = await navigate('/auth/callback?code=synthetic');
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement?.querySelector('[role="alert"]')?.textContent).toContain(
        'same browser',
      );
    });
    expect(harness.routeNativeElement?.querySelector('a[href="/forgot-password"]')).toBeTruthy();
    expect(TestBed.inject(Location).path()).toBe('/auth/callback');
    expect(TestBed.inject(AuthService).signedIn()).toBe(false);
  });

  it('does not treat a callback query type as proof of password recovery', async () => {
    api.exchangeCodeForSession.mockResolvedValue(response(verified));
    const harness = await navigate('/auth/callback?code=synthetic&type=recovery');
    await vi.waitFor(() => expect(currentUrl()).toBe('/dashboard'));
    await harness.navigateByUrl('/reset-password');
    expect(harness.routeNativeElement?.querySelector('form')).toBeNull();
    await expect(TestBed.inject(AuthService).resetPassword(password)).rejects.toMatchObject({
      code: 'otp_expired',
    });
    expect(api.updateUser).not.toHaveBeenCalled();
  });

  it('requests password recovery without revealing whether the email exists', async () => {
    api.resetPasswordForEmail.mockResolvedValue({ error: { code: 'user_not_found' } });
    const harness = await navigate('/forgot-password');
    fill(harness, { email }).dispatchEvent(new Event('submit'));
    await vi.waitFor(() => {
      harness.detectChanges();
      expect(harness.routeNativeElement?.querySelector('[role="status"]')?.textContent).toContain(
        'If there’s an account',
      );
    });
    expect(api.resetPasswordForEmail).toHaveBeenCalledExactlyOnceWith(email, {
      redirectTo: expect.stringMatching(/\/auth\/callback$/),
    });
  });

  it('requires a recovery link even with an ordinary signed-in session', async () => {
    api.getSession.mockResolvedValue(response(verified));
    const harness = await navigate('/reset-password');
    expect(harness.routeNativeElement?.querySelector('form')).toBeNull();
    expect(api.updateUser).not.toHaveBeenCalled();
  });

  it('uses a recovery link for password reset and signs out the recovery session', async () => {
    api.exchangeCodeForSession.mockImplementation(async () => {
      emit('PASSWORD_RECOVERY', recoverySession);
      return response(recoverySession);
    });
    api.updateUser.mockResolvedValue({ error: null });
    api.signOut.mockResolvedValue({ error: null });
    const harness = await navigate('/auth/callback?code=synthetic&sb_flow_id=test-flow');
    expect(api.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith('synthetic', {
      flowId: 'test-flow',
    });
    await vi.waitFor(() => expect(currentUrl()).toBe('/reset-password'));
    await harness.navigateByUrl('/onboarding');
    expect(currentUrl()).toBe('/reset-password');
    fill(harness, { password }).dispatchEvent(new Event('submit'));
    await vi.waitFor(() => expect(currentUrl()).toBe('/login'));
    expect(api.updateUser).toHaveBeenCalledExactlyOnceWith({ password });
    expect(api.signOut).toHaveBeenCalledExactlyOnceWith({ scope: 'local' });
  });

  it('does not apply a recovery grant to another session for the same user', async () => {
    const auth = TestBed.inject(AuthService);
    await auth.ready;
    emit('PASSWORD_RECOVERY', recoverySession);
    expect(auth.needsPasswordReset()).toBe(true);
    emit('SIGNED_IN', {
      ...verified,
      access_token: 'mock.' + btoa(JSON.stringify({ session_id: 'normal-session' })) + '.mock',
    });
    expect(auth.needsPasswordReset()).toBe(false);
    await expect(auth.resetPassword(password)).rejects.toMatchObject({ code: 'otp_expired' });
    expect(api.updateUser).not.toHaveBeenCalled();
  });

  it('handles unknown routes', async () => {
    const harness = await navigate('/missing');
    expect(harness.routeNativeElement?.querySelector('h1')?.textContent).toBe('Page not found');
  });
});
