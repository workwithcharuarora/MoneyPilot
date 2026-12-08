import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { AuthService } from './auth.service';

const workspacePaths = new Set([
  'dashboard',
  'accounts',
  'transactions',
  'budgets',
  'bills',
  'goals',
  'reports',
  'settings',
  'onboarding',
]);

export function isWorkspaceUrl(value: string | null): value is string {
  if (!value || /[\\\u0000-\u0020\u007f]/.test(value)) return false;
  const match = /^\/([a-z]+)(?:[?#]|$)/.exec(value);
  return !!match && workspacePaths.has(match[1]);
}

export function safeReturnUrl(value: string | null): string {
  return isWorkspaceUrl(value) ? value : '/dashboard';
}

export const requireAuth: CanActivateFn = async (_, state) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.ready;
  if (auth.needsPasswordReset()) return router.createUrlTree(['/reset-password']);
  return (
    auth.signedIn() || router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } })
  );
};

export const guestsOnly: CanActivateFn = async (route) => {
  const auth = inject(AuthService);
  const router = inject(Router);
  await auth.ready;
  if (auth.needsPasswordReset()) return router.createUrlTree(['/reset-password']);
  return !auth.signedIn() || router.parseUrl(safeReturnUrl(route.queryParamMap.get('returnUrl')));
};
