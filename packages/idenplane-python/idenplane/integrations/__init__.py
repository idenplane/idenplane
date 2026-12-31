"""Framework integrations.

Browser sign-in, on :mod:`idenplane.oidc`:

- :mod:`idenplane.integrations.django` (``pip install "idenplane[django]"``)

Access tokens for APIs, on :mod:`idenplane.verify`:

- :mod:`idenplane.integrations.fastapi` (``pip install "idenplane[fastapi]"``)
- :mod:`idenplane.integrations.flask` (``pip install "idenplane[flask]"``)

For an API in another framework, call :meth:`idenplane.verify.TokenVerifier.authorize`
with the request's ``Authorization`` header and answer the
:class:`idenplane.verify.AuthorizationError` it raises.
"""
