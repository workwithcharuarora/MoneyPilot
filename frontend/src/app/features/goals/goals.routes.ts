import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    title: 'Goals | MoneyPilot',
    data: { heading: 'Goals' },
    loadComponent: () => import('../planning/planner').then((m) => m.Planner),
  },
];
