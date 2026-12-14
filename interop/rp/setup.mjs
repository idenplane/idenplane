export function relyingParty(app, clientSecret) {
  if (!clientSecret) throw new Error(`The relying party has no client secret for ${app.name}`);
  return {
    host: [
      process.execPath,
      ['interop/rp/server.mjs', app.name],
      { ...process.env, INTEROP_CLIENT_SECRET: clientSecret },
      app.origin,
    ],
  };
}
