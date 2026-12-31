"""Django integration: browser sign-in with Idenplane.

Install with ``pip install "idenplane[django]"``, then in ``settings.py``::

    INSTALLED_APPS = [..., "idenplane.integrations.django"]
    MIDDLEWARE = [
        ...,
        "django.contrib.auth.middleware.AuthenticationMiddleware",
        "idenplane.integrations.django.middleware.SignInMiddleware",
    ]
    AUTHENTICATION_BACKENDS = ["idenplane.integrations.django.backends.IdenplaneBackend"]
    LOGIN_URL = "idenplane:login"

    IDENPLANE = {
        "ISSUER": "https://auth.example.com/realms/my-realm",
        "CLIENT_ID": "my-app",
        "CLIENT_SECRET": os.environ["IDENPLANE_CLIENT_SECRET"],
        "ROLE_PERMISSIONS": {"editor": ["blog.change_post"]},
    }

and in ``urls.py``::

    path("auth/", include("idenplane.integrations.django.urls"))

Run ``manage.py migrate`` and ``manage.py check``. Views that need a recent or
a stronger sign-in use :func:`idenplane.integrations.django.decorators.sign_in_required`.
See https://docs.idenplane.com/guides/sdks/python-django.
"""
