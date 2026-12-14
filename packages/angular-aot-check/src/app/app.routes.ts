import { Component } from '@angular/core';
import { Routes } from '@angular/router';
import { authGuard } from 'idenplane-angular';

@Component({ standalone: true, template: '' })
class Page {}

export const routes: Routes = [
  { path: '', component: Page, pathMatch: 'full' },
  { path: 'login', component: Page },
  { path: 'callback', component: Page },
  { path: 'dashboard', component: Page, canActivate: [authGuard] },
];
