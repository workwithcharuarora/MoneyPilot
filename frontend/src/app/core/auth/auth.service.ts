import { computed, DestroyRef, inject, Injectable, signal } from '@angular/core';
import type { Session } from '@supabase/supabase-js';
import { SupabaseService } from '../supabase/supabase.service';

const siteOrigin = 'https://moneypilot-finance.netlify.app';
const resendDelay = 60_000;
const recoveryKey = 'moneypilot-recovery';
const recoveryWindow = 15 * 60_000;

export class AuthFlowError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly supabase = inject(SupabaseService);
  private readonly destroy = inject(DestroyRef);
  private readonly session = signal<Session | null>(null);
  private readonly restoring = signal(true);
  private readonly recovery = signal(this.readRecovery());
  private readonly resendTimes = new Map<string, number>();
  private readonly resending = new Set<string>();
  readonly configured = this.supabase.configured;
  readonly loading = this.restoring.asReadonly();
  readonly needsPasswordReset = computed(
    () => !!this.session() && this.recovery()?.userId === this.session()?.user.id,
  );
  readonly signedIn = computed(
    () => !!this.session()?.user.email_confirmed_at && !this.needsPasswordReset(),
  );
  readonly ready: Promise<void>;
  private callback?: Promise<'email' | 'recovery'>;

  constructor() {
    this.ready = this.restore();
  }

  private get auth() {
    if (!this.configured) throw new AuthFlowError('auth_unavailable');
    return this.supabase.client.auth;
  }

  private async restore() {
    try {
      if (!this.configured) return;
      let changed = false;
      const { data } = this.auth.onAuthStateChange((event, session) => {
        if (event === 'INITIAL_SESSION' && changed) return;
        if (event !== 'INITIAL_SESSION') changed = true;
        if (event === 'SIGNED_OUT') this.setRecovery(null);
        this.session.set(session);
      });
      this.destroy.onDestroy(() => data.subscription.unsubscribe());
      const { data: restored, error } = await this.auth.getSession();
      if (!changed) this.session.set(error ? null : restored.session);
    } catch {
      this.session.set(null);
    } finally {
      this.restoring.set(false);
    }
  }

  private callbackUrl() {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);
    return new URL('/auth/callback', local ? window.location.origin : siteOrigin).href;
  }

  async signUp(fullName: string, email: string, password: string) {
    const { data, error } = await this.auth.signUp({
      email,
      password,
      options: { data: { full_name: fullName.trim() }, emailRedirectTo: this.callbackUrl() },
    });
    if (error) throw error;
    if (data.session) {
      await this.signOut();
      throw new AuthFlowError('verification_required');
    }
    this.resendTimes.set(email.toLowerCase(), Date.now() + resendDelay);
  }

  async signIn(email: string, password: string) {
    const { data, error } = await this.auth.signInWithPassword({ email, password });
    if (error) throw error;
    if (!data.session?.user.email_confirmed_at) {
      await this.signOut();
      throw new AuthFlowError('email_not_confirmed');
    }
    this.setRecovery(null);
    this.session.set(data.session);
  }

  async signOut() {
    const { error } = await this.auth.signOut({ scope: 'local' });
    if (error) throw error;
    this.setRecovery(null);
    this.session.set(null);
  }

  resendWait(email: string) {
    return Math.max(
      0,
      Math.ceil(((this.resendTimes.get(email.toLowerCase()) ?? 0) - Date.now()) / 1000),
    );
  }

  async resend(email: string) {
    const key = email.toLowerCase();
    if (this.resendWait(email) || this.resending.has(key))
      throw new AuthFlowError('over_email_send_rate_limit');
    this.resending.add(key);
    try {
      const { error } = await this.auth.resend({
        type: 'signup',
        email,
        options: { emailRedirectTo: this.callbackUrl() },
      });
      if (error) throw error;
      this.resendTimes.set(key, Date.now() + resendDelay);
    } catch (error) {
      if (authErrorCode(error).includes('rate_limit'))
        this.resendTimes.set(key, Date.now() + resendDelay);
      throw error;
    } finally {
      this.resending.delete(key);
    }
  }

  async forgotPassword(email: string) {
    const { error } = await this.auth.resetPasswordForEmail(email, {
      redirectTo: this.callbackUrl(),
    });
    if (error && authErrorCode(error) !== 'user_not_found') throw error;
  }

  confirmLink(params: URLSearchParams) {
    if (this.callback) return this.callback;
    this.callback = this.verifyLink(params).finally(() => {
      this.callback = undefined;
    });
    return this.callback;
  }

  private async verifyLink(params: URLSearchParams): Promise<'email' | 'recovery'> {
    const token_hash = params.get('token_hash');
    const type = params.get('type');
    if (
      params.has('error') ||
      params.has('error_code') ||
      !token_hash ||
      (type !== 'email' && type !== 'recovery')
    ) {
      throw new AuthFlowError('otp_expired');
    }
    const { data, error } = await this.auth.verifyOtp({ token_hash, type });
    if (error) throw error;
    if (!data.session?.user.email_confirmed_at) throw new AuthFlowError('otp_expired');
    this.setRecovery(
      type === 'recovery'
        ? { userId: data.session.user.id, expires: Date.now() + recoveryWindow }
        : null,
    );
    this.session.set(data.session);
    return type;
  }

  async resetPassword(password: string) {
    const grant = this.recovery();
    if (!this.needsPasswordReset() || !grant || grant.expires <= Date.now()) {
      throw new AuthFlowError('otp_expired');
    }
    const { error } = await this.auth.updateUser({ password });
    if (error) throw error;
    await this.signOut();
  }

  private readRecovery(): { userId: string; expires: number } | null {
    try {
      return JSON.parse(sessionStorage.getItem(recoveryKey) ?? 'null');
    } catch {
      return null;
    }
  }

  private setRecovery(grant: ReturnType<AuthService['readRecovery']>) {
    this.recovery.set(grant);
    try {
      if (grant) sessionStorage.setItem(recoveryKey, JSON.stringify(grant));
      else sessionStorage.removeItem(recoveryKey);
    } catch {
      // Recovery remains available in this tab until reload.
    }
  }
}

export function authErrorCode(error: unknown): string {
  return (error as { code?: string } | null)?.code ?? '';
}

export function authErrorMessage(error: unknown): string {
  switch (authErrorCode(error)) {
    case 'auth_unavailable':
      return 'Authentication is unavailable here. Try again on the configured MoneyPilot site.';
    case 'invalid_credentials':
      return 'The email or password is incorrect.';
    case 'email_not_confirmed':
      return 'Confirm your email before logging in.';
    case 'verification_required':
      return 'Registration is temporarily unavailable. Email verification must be enabled.';
    case 'over_email_send_rate_limit':
    case 'over_request_rate_limit':
      return 'Too many requests. Wait a minute and try again.';
    case 'otp_expired':
    case 'session_not_found':
    case 'refresh_token_not_found':
      return 'This link or session has expired. Request a new link or log in again.';
    case 'weak_password':
      return 'Choose a stronger password and try again.';
    case 'same_password':
      return 'Choose a password different from your current password.';
    default:
      return 'We couldn’t complete the request. Check your connection and try again.';
  }
}
