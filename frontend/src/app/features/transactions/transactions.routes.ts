import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    title: 'Transactions | MoneyPilot',
    data: { heading: 'Transactions' },
    loadComponent: () => import('./transactions').then((m) => m.Transactions),
  },
];
