import { Location } from '@angular/common';
import { Component, HostListener, inject, OnDestroy, OnInit, signal } from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute, Router, RouterLink } from '@angular/router';
import { safeReturnUrl } from '../../core/auth/auth.guards';
import {
  authErrorCode,
  authErrorMessage,
  AuthService,
  googleErrorMessage,
} from '../../core/auth/auth.service';

const googleReturnKey = 'moneypilot-google-return';
const googleReturnWindow = 15 * 60_000;

type Mode = 'login' | 'signup' | 'verify' | 'forgot' | 'reset' | 'callback';

const copy = {
  login: ['Log in', 'Welcome back. Log in to your MoneyPilot workspace.', 'Log in'],
  signup: ['Create your account', 'Get started with a free MoneyPilot account.', 'Sign up'],
  verify: [
    'Check your inbox',
    'Open the verification link in the same browser where you signed up or requested a resend.',
    'Resend verification email',
  ],
  forgot: [
    'Forgot your password?',
    'Enter your email to request a password reset link.',
    'Send reset link',
  ],
  reset: [
    'Reset your password',
    'Choose a new password for your MoneyPilot account.',
    'Save new password',
  ],
  callback: ['Checking your link', 'MoneyPilot is validating your email link.', ''],
} satisfies Record<Mode, string[]>;

@Component({
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './auth-page.html',
  styleUrl: './auth-page.css',
})
export class AuthPage implements OnInit, OnDestroy {
  readonly auth = inject(AuthService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  private readonly location = inject(Location);
  private readonly fb = inject(FormBuilder).nonNullable;
  readonly mode: Mode = this.route.snapshot.data['mode'];
  readonly returnUrl = safeReturnUrl(this.route.snapshot.queryParamMap.get('returnUrl'));
  readonly returnQuery = { returnUrl: this.returnUrl };
  readonly copy = copy[this.mode];
  readonly busy = signal(false);
  readonly error = signal('');
  readonly status = signal(
    this.route.snapshot.queryParamMap.get('reason') === 'expired'
      ? 'Your session ended. Log in to continue.'
      : history.state?.passwordUpdated
        ? 'Your password was updated. Log in with your new password.'
        : '',
  );
  readonly googlePending = signal(false);
  readonly googleCallback =
    this.mode === 'callback' && this.route.snapshot.queryParamMap.get('source') === 'google';
  readonly googleDestination = signal('/dashboard');
  readonly callbackFailed = signal(false);
  readonly wait = signal(0);
  readonly form = this.fb.group({
    name: [
      '',
      this.mode === 'signup'
        ? [Validators.required, Validators.pattern(/\S/), Validators.maxLength(120)]
        : [],
    ],
    email: [
      '',
      ['signup', 'login', 'forgot', 'verify'].includes(this.mode)
        ? [Validators.required, Validators.email, Validators.maxLength(254)]
        : [],
    ],
    password: [
      '',
      this.mode === 'login'
        ? [Validators.required]
        : ['signup', 'reset'].includes(this.mode)
          ? [Validators.required, Validators.minLength(8)]
          : [],
    ],
  });
  private timer?: ReturnType<typeof setInterval>;

  ngOnInit() {
    if (this.mode === 'verify') {
      const email = history.state?.email;
      if (typeof email === 'string') this.form.controls.email.setValue(email);
      const update = () =>
        this.wait.set(this.auth.resendWait(this.form.controls.email.value.trim()));
      update();
      this.timer = setInterval(update, 1000);
    }
    if (this.mode === 'callback') void this.handleCallback();
  }

  ngOnDestroy() {
    clearInterval(this.timer);
  }

  invalid(field: keyof AuthPage['form']['controls']) {
    const control = this.form.controls[field];
    return control.touched && control.invalid;
  }

  async submit() {
    if (this.busy()) return;
    const { name, email, password } = this.form.getRawValue();
    const address = email.trim();
    this.form.controls.email.setValue(address);
    this.form.markAllAsTouched();
    if (this.form.invalid) return;
    this.busy.set(true);
    this.error.set('');
    this.status.set('');
    try {
      switch (this.mode) {
        case 'signup':
          await this.auth.signUp(name, address, password);
          await this.router.navigate(['/verify-email'], {
            state: { email: address },
            queryParams: this.returnQuery,
          });
          break;
        case 'login':
          await this.auth.signIn(address, password);
          await this.router.navigateByUrl(this.returnUrl, { replaceUrl: true });
          break;
        case 'verify':
          await this.auth.resend(address);
          this.status.set(
            'If this address has a pending registration, a new verification email is on its way.',
          );
          break;
        case 'forgot':
          await this.auth.forgotPassword(address);
          this.status.set(
            'If there’s an account for this address, a password reset email is on its way. Open the link in this same browser.',
          );
          break;
        case 'reset':
          await this.auth.resetPassword(password);
          await this.router.navigate(['/login'], {
            replaceUrl: true,
            state: { passwordUpdated: true },
          });
          break;
      }
    } catch (error) {
      if (this.mode === 'login' && authErrorCode(error) === 'email_not_confirmed') {
        await this.router.navigate(['/verify-email'], {
          state: { email: address },
          queryParams: this.returnQuery,
        });
      } else {
        this.error.set(authErrorMessage(error));
      }
    } finally {
      if (this.mode === 'verify') this.wait.set(this.auth.resendWait(address));
      this.busy.set(false);
    }
  }

  async continueWithGoogle() {
    if (this.busy() || !this.auth.configured) return;
    this.busy.set(true);
    this.googlePending.set(true);
    this.error.set('');
    this.status.set('Opening Google sign-in…');
    try {
      try {
        sessionStorage.setItem(
          googleReturnKey,
          JSON.stringify({
            path: this.returnUrl,
            expires: Date.now() + googleReturnWindow,
          }),
        );
      } catch {
        // If tab storage is unavailable, the callback can still use the dashboard.
      }
      await this.auth.signInWithGoogle();
    } catch (error) {
      this.consumeGoogleDestination();
      this.clearGooglePending();
      this.error.set(googleErrorMessage(error));
    }
  }

  @HostListener('window:pageshow', ['$event'])
  onPageShow(event: PageTransitionEvent) {
    if (event.persisted && this.googlePending()) {
      this.consumeGoogleDestination();
      this.clearGooglePending();
    }
  }

  private clearGooglePending() {
    this.googlePending.set(false);
    this.busy.set(false);
    this.status.set('');
  }

  private consumeGoogleDestination(): string {
    try {
      const raw = sessionStorage.getItem(googleReturnKey);
      sessionStorage.removeItem(googleReturnKey);
      const destination = JSON.parse(raw ?? 'null');
      if (typeof destination?.path === 'string' && destination.expires > Date.now()) {
        return safeReturnUrl(destination.path);
      }
    } catch {
      // Fall back for unavailable storage or malformed data.
    }
    return '/dashboard';
  }

  async leaveRecovery() {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      await this.auth.signOut();
      await this.router.navigateByUrl('/forgot-password', { replaceUrl: true });
    } catch (error) {
      this.error.set(authErrorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  private async handleCallback() {
    if (this.googleCallback) this.googleDestination.set(this.consumeGoogleDestination());
    const snapshot = this.route.snapshot;
    const params = new URLSearchParams();
    for (const key of ['code', 'sb_flow_id', 'error', 'error_code']) {
      for (const value of snapshot.queryParamMap.getAll(key)) params.append(key, value);
    }
    const fragment = new URLSearchParams(snapshot.fragment ?? '');
    for (const key of ['error', 'error_code']) {
      if (fragment.has(key) && !params.has(key)) params.set(key, fragment.get(key)!);
    }
    this.location.replaceState('/auth/callback');
    try {
      await this.auth.ready;
      const type = await this.auth.confirmLink(params);
      await this.router.navigateByUrl(
        type === 'recovery' ? '/reset-password' : this.googleDestination(),
        {
          replaceUrl: true,
        },
      );
    } catch (error) {
      this.error.set(this.googleCallback ? googleErrorMessage(error) : authErrorMessage(error));
      this.callbackFailed.set(true);
    }
  }
}
