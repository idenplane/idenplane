import { AsyncPipe } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, inject } from '@angular/core';
import type { Routes } from '@angular/router';
import { authGuard, IDENPLANE_CONFIG } from 'idenplane-angular';
import type { UserInfo } from 'idenplane-sdk';
import { forkJoin } from 'rxjs';

// The root component displays the sign-in controls on all public routes.
@Component({ standalone: true, template: '' })
class PublicPage {}

@Component({
  standalone: true,
  imports: [AsyncPipe],
  template: `
    <h2>Dashboard</h2>
    @if (data$ | async; as data) {
      <p>Subject <code data-testid="subject">{{ data.profile.sub }}</code></p>
      <p>{{ data.asset.message }}</p>
    }
  `,
})
class Dashboard {
  private readonly http = inject(HttpClient);
  private readonly config = inject(IDENPLANE_CONFIG);
  readonly data$ = forkJoin({
    profile: this.http.get<UserInfo>(
      `${this.config.url}/realms/${this.config.realm}/protocol/openid-connect/userinfo`,
    ),
    asset: this.http.get<{ message: string }>('/assets/x.json'),
  });
}

export const routes: Routes = [
  { path: '', component: PublicPage, pathMatch: 'full' },
  { path: 'login', component: PublicPage },
  { path: 'callback', component: PublicPage },
  { path: 'signed-out', component: PublicPage },
  { path: 'dashboard', component: Dashboard, canActivate: [authGuard] },
];
