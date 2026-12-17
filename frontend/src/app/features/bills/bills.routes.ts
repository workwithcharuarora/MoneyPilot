import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    title: 'Bills | MoneyPilot',
    data: { heading: 'Bills' },
    loadComponent: () => import('../planning/planner').then((m) => m.Planner),
  },
];
