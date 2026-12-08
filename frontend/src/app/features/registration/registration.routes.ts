import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    title: 'Sign Up | MoneyPilot',
    data: { mode: 'signup' },
    loadComponent: () => import('../auth/auth-page').then((m) => m.AuthPage),
  },
];
