import { createApp } from 'vue';
import { createRouter, createWebHistory, RouterView } from 'vue-router';
import { createAuthGuard, IdenplanePlugin } from 'idenplane-vue';
import { idenplane } from './auth';
import Callback from './Callback.vue';
import Dashboard from './Dashboard.vue';
import Login from './Login.vue';

const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/login', alias: '/', component: Login },
    { path: '/callback', component: Callback },
    { path: '/dashboard', component: Dashboard, meta: { requiresAuth: true } },
  ],
});
router.beforeEach(createAuthGuard({ loginRoute: '/login' }, idenplane));

const app = createApp(RouterView);
app.use(IdenplanePlugin, { client: idenplane });
app.use(router);
app.mount('#app');
