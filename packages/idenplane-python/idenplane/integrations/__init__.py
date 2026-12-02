"""Framework integrations for :mod:`idenplane.verify`.

- :mod:`idenplane.integrations.fastapi` (``pip install "idenplane[fastapi]"``)
- :mod:`idenplane.integrations.flask` (``pip install "idenplane[flask]"``)

For another framework, call :meth:`idenplane.verify.TokenVerifier.authorize`
with the request's ``Authorization`` header and answer the
:class:`idenplane.verify.AuthorizationError` it raises.
"""
