import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    title: 'Budgets | MoneyPilot',
    data: { section: 'budgets', heading: 'Budgets' },
    loadComponent: () => import('../planning/planning').then((m) => m.Planning),
  },
];
