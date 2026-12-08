import { Routes } from '@angular/router';

export const routes: Routes = [
  {
    path: '',
    title: 'Login | MoneyPilot',
    data: { mode: 'login' },
    loadComponent: () => import('../auth/auth-page').then((m) => m.AuthPage),
  },
];
