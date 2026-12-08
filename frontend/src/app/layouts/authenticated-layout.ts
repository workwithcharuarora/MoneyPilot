import { Component, inject, signal } from '@angular/core';
import { Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { authErrorMessage, AuthService } from '../core/auth/auth.service';
import { ThemeSelect } from '../shared/theme-select';
@Component({
  styles:
    '.workspace-logout { border: 0; cursor: pointer; margin-block: 1rem; } .workspace-logout:focus-visible { outline: 3px solid #bc7623; outline-offset: 3px; }',
  imports: [RouterLink, RouterLinkActive, RouterOutlet, ThemeSelect],
  template: `<div class="app-shell">
    <aside>
      <a class="brand" routerLink="/">MoneyPilot.</a>
      <p class="eyebrow">WORKSPACE PREVIEW</p>
      <nav aria-label="Workspace navigation">
        @for (item of pages; track item) {
          <a [routerLink]="'/' + item.toLowerCase()" routerLinkActive="active">{{ item }}</a>
        }
      </nav>
      <app-theme-select />
      <button
        class="button small workspace-logout"
        type="button"
        [disabled]="busy()"
        (click)="logout()"
      >
        {{ busy() ? 'Logging out…' : 'Log out' }}
      </button>
      @if (error()) {
        <p role="alert">{{ error() }}</p>
      }
    </aside>
    <main id="main" tabindex="-1">
      <div class="notice">Workspace preview · Financial features are coming later.</div>
      <router-outlet />
    </main>
  </div>`,
})
export class AuthenticatedLayout {
  private readonly auth = inject(AuthService);
  private readonly router = inject(Router);
  readonly busy = signal(false);
  readonly error = signal('');

  async logout() {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set('');
    try {
      await this.auth.signOut();
      await this.router.navigateByUrl('/login', { replaceUrl: true });
    } catch (error) {
      this.error.set(authErrorMessage(error));
    } finally {
      this.busy.set(false);
    }
  }

  readonly pages = [
    'Dashboard',
    'Accounts',
    'Transactions',
    'Budgets',
    'Bills',
    'Goals',
    'Reports',
    'Settings',
  ];
}
