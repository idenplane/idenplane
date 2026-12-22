import { AsyncPipe } from '@angular/common';
import { Component, inject } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { RouterLink, RouterOutlet } from '@angular/router';
import { AuthService } from 'idenplane-angular';
import { appConfig } from './app/app.config';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [AsyncPipe, RouterLink, RouterOutlet],
  template: `
    <main>
      <h1>Idenplane Angular</h1>
      @if (auth.authError$ | async; as error) {
        <p role="alert">{{ error.message }}</p>
      } @else if (auth.isLoading$ | async) {
        <p>Loading...</p>
      } @else if (auth.isAuthenticated$ | async) {
        <p>Signed in as <strong data-testid="email">{{ (auth.user$ | async)?.email }}</strong></p>
        <a routerLink="/dashboard">Dashboard</a>
        <button type="button" (click)="auth.logout()">Sign Out</button>
      } @else {
        <p>Signed out</p>
        <button type="button" (click)="auth.login()">Sign In</button>
      }
      <router-outlet />
    </main>
  `,
  styles: `
    main { max-width: 36rem; margin: 4rem auto; padding: 0 1rem; font: 1rem/1.5 system-ui; }
    a { margin-right: 1rem; }
    button { padding: .4rem .8rem; font: inherit; cursor: pointer; }
  `,
})
class AppComponent {
  readonly auth = inject(AuthService);
}

async function start() {
  const response = await fetch('/config.json');
  if (!response.ok) throw new Error(`Cannot load the public client configuration (HTTP ${response.status})`);
  await bootstrapApplication(AppComponent, appConfig(await response.json()));
}

void start();
