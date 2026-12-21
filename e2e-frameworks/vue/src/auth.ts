import { IdenplaneClient } from 'idenplane-vue';
import { clientId, postLogoutRedirectUri, redirectUri } from './registration';

export const idenplane = new IdenplaneClient({
  url: import.meta.env.VITE_IDENPLANE_URL,
  realm: import.meta.env.VITE_IDENPLANE_REALM,
  clientId,
  redirectUri,
  postLogoutRedirectUri,
  scopes: ['openid', 'profile', 'email', 'roles'],
  storage: 'sessionStorage',
});
