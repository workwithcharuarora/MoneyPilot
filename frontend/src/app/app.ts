import { Component, effect, inject } from '@angular/core';
import { Router, RouterOutlet } from '@angular/router';
import { isWorkspaceUrl } from './core/auth/auth.guards';
import { AuthService } from './core/auth/auth.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  template: `
    <a class="skip-link" href="#main">Skip to content</a>
    @if (auth.loading() && !router.lastSuccessfulNavigation()) {
      <main class="wrap" id="main" tabindex="-1"><p role="status">Restoring your session…</p></main>
    }
    <router-outlet />
  `,
})
export class App {
  readonly auth = inject(AuthService);
  readonly router = inject(Router);

  constructor() {
    effect(() => {
      if (
        this.router.currentNavigation() ||
        !this.router.lastSuccessfulNavigation() ||
        this.auth.loading()
      )
        return;
      const url = this.router.url;
      if (!isWorkspaceUrl(url) || this.auth.signedIn()) return;
      if (this.auth.needsPasswordReset()) {
        void this.router.navigateByUrl('/reset-password', { replaceUrl: true });
      } else {
        void this.router.navigate(['/login'], {
          queryParams: { returnUrl: url, reason: 'expired' },
          replaceUrl: true,
        });
      }
    });
  }
}
