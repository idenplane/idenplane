from __future__ import annotations

from typing import Any

from django.apps import AppConfig
from django.contrib.auth.signals import user_logged_out
from django.core import checks
from django.core.signals import setting_changed


class IdenplaneConfig(AppConfig):
    name = "idenplane.integrations.django"
    label = "idenplane"
    verbose_name = "Idenplane"
    default_auto_field = "django.db.models.BigAutoField"

    def ready(self) -> None:
        from idenplane.integrations.django import conf
        from idenplane.integrations.django.checks import check_settings
        from idenplane.integrations.django.sessions import forget_sign_in

        checks.register(check_settings, checks.Tags.security)
        user_logged_out.connect(forget_sign_in, dispatch_uid="idenplane.forget_sign_in")

        def reset(*, setting: str, **_: Any) -> None:
            if setting == "IDENPLANE":
                conf.oidc_client.cache_clear()

        setting_changed.connect(reset, weak=False, dispatch_uid="idenplane.reset_client")
