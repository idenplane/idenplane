# Angular AOT check

A minimal Angular application that CI builds for production against the packed
`idenplane-sdk` and `idenplane-angular` tarballs. It is not published and is not
an example to copy: see the [Angular guide](../../docs/docs/guides/sdks/angular.mdx).

The "Angular SDK production build" job in `.github/workflows/ci.yml`:

1. packs both SDKs,
2. runs `npm ci` here, so every Angular dependency comes from `package-lock.json`,
3. unpacks the two tarballs into `node_modules`,
4. writes `src/app/app.config.ts` and `src/app/nav.component.ts` from the quick
   start snippets in the Angular guide,
5. runs `ng build --configuration production` and loads the result in Chromium.

A JIT-only SDK build passes unit tests and fails here, which is the reason the
job exists. To move to a newer Angular, update the versions in `package.json`,
run `npm install --package-lock-only`, and let the job run.
