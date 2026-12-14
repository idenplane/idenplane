import { createServer } from 'node:http';

const signOut = new URL('/oauth2/sign_out', 'http://oauth2-proxy.localhost:3004');
signOut.searchParams.set('rd', process.env.INTEROP_LOGOUT_URL);

createServer((request, response) => {
  response.setHeader('Content-Type', 'text/html; charset=utf-8');
  if (request.url === '/signed-out') {
    response.end('<h1>Signed out</h1><a href="/">Sign in</a>');
    return;
  }

  // Text in the document comes from request headers, so escape it as HTML.
  const header = (name) => String(request.headers[name] ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  response.end(`<h1>Protected upstream</h1>
    <p>X-Forwarded-Email: ${header('x-forwarded-email')}</p>
    <p>X-Forwarded-User: ${header('x-forwarded-user')}</p>
    <p>X-Forwarded-Preferred-Username: ${header('x-forwarded-preferred-username')}</p>
    <a href="${signOut.pathname}${signOut.search}">Sign out</a>`);
// Not 4190: it is on the Fetch standard's blocked-port list, so Node's fetch refuses it.
}).listen(4280, '0.0.0.0');
