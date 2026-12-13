import { Component } from '@angular/core';
import { bootstrapApplication } from '@angular/platform-browser';
import { RouterOutlet } from '@angular/router';
// CI writes these two files from the snippets in docs/docs/guides/sdks/angular.mdx.
import { appConfig } from './app/app.config';
import { NavComponent } from './app/nav.component';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [NavComponent, RouterOutlet],
  template: '<app-nav /><router-outlet />',
})
class AppComponent {}

bootstrapApplication(AppComponent, appConfig).catch(error => console.error(error));
