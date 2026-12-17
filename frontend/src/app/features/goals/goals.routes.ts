import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    title: 'Goals | MoneyPilot',
    data: { section: 'goals', heading: 'Goals' },
    loadComponent: () => import('../planning/planning').then((m) => m.Planning),
  },
];
