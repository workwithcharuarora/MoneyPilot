import { Routes } from '@angular/router';
import { guestsOnly, requireAuth } from './core/auth/auth.guards';

const authPage = () => import('./features/auth/auth-page').then((m) => m.AuthPage);

export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./layouts/public-layout').then((m) => m.PublicLayout),
    children: [
      {
        path: '',
        pathMatch: 'full',
        title: 'MoneyPilot — Track Today. Plan Tomorrow.',
        loadComponent: () => import('./features/landing/landing').then((m) => m.Landing),
      },
      {
        path: 'login',
        canActivate: [guestsOnly],
        loadChildren: () => import('./features/login/login.routes').then((m) => m.routes),
      },
      {
        path: 'registration',
        canActivate: [guestsOnly],
        loadChildren: () =>
          import('./features/registration/registration.routes').then((m) => m.routes),
      },
      { path: 'signup', pathMatch: 'full', redirectTo: 'registration' },
      {
        path: 'verify-email',
        title: 'Verify Email | MoneyPilot',
        data: { mode: 'verify' },
        loadComponent: authPage,
      },
      {
        path: 'forgot-password',
        title: 'Forgot Password | MoneyPilot',
        data: { mode: 'forgot' },
        loadComponent: authPage,
      },
      {
        path: 'reset-password',
        title: 'Reset Password | MoneyPilot',
        data: { mode: 'reset' },
        loadComponent: authPage,
      },
      {
        path: 'auth/callback',
        title: 'Email Link | MoneyPilot',
        data: { mode: 'callback' },
        loadComponent: authPage,
      },
      {
        path: 'onboarding',
        canActivate: [requireAuth],
        loadChildren: () => import('./features/onboarding/onboarding.routes').then((m) => m.routes),
      },
    ],
  },
  {
    path: '',
    loadComponent: () =>
      import('./layouts/authenticated-layout').then((m) => m.AuthenticatedLayout),
    canActivateChild: [requireAuth],
    children: [
      {
        path: 'dashboard',
        loadChildren: () => import('./features/dashboard/dashboard.routes').then((m) => m.routes),
      },
      {
        path: 'accounts',
        loadChildren: () => import('./features/accounts/accounts.routes').then((m) => m.routes),
      },
      {
        path: 'transactions',
        loadChildren: () =>
          import('./features/transactions/transactions.routes').then((m) => m.routes),
      },
      {
        path: 'budgets',
        loadChildren: () => import('./features/budgets/budgets.routes').then((m) => m.routes),
      },
      {
        path: 'bills',
        loadChildren: () => import('./features/bills/bills.routes').then((m) => m.routes),
      },
      {
        path: 'goals',
        loadChildren: () => import('./features/goals/goals.routes').then((m) => m.routes),
      },
      {
        path: 'reports',
        loadChildren: () => import('./features/reports/reports.routes').then((m) => m.routes),
      },
      {
        path: 'settings',
        loadChildren: () => import('./features/settings/settings.routes').then((m) => m.routes),
      },
    ],
  },
  {
    path: '**',
    title: 'Page not found | MoneyPilot',
    data: { heading: 'Page not found' },
    loadComponent: () => import('./shared/placeholder-page').then((m) => m.PlaceholderPage),
  },
];
