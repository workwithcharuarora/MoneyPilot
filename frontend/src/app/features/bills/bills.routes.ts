import { Routes } from '@angular/router';
export const routes: Routes = [
  {
    path: '',
    title: 'Bills | MoneyPilot',
    data: { section: 'bills', heading: 'Bills' },
    loadComponent: () => import('../planning/planning').then((m) => m.Planning),
  },
];
