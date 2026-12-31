from __future__ import annotations

from typing import Any

from django.contrib.auth import get_user_model
from django.core.management.base import BaseCommand, CommandError, CommandParser

from idenplane.integrations.django.conf import oidc_client
from idenplane.integrations.django.models import Identity


class Command(BaseCommand):
    help = "Link an existing Django user to an Idenplane user, by the Idenplane user's ID."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument("username", help="the Django user")
        parser.add_argument("subject", help="the ID of the user in Idenplane (sub)")

    def handle(self, *args: Any, username: str, subject: str, **options: Any) -> None:
        model = get_user_model()
        try:
            user = model._default_manager.get_by_natural_key(username)
        except model.DoesNotExist:
            raise CommandError(f"There is no user {username!r}") from None
        identity, created = Identity.objects.get_or_create(
            issuer=oidc_client().issuer, subject=subject, defaults={"user": user}
        )
        if not created and identity.user_id != user.pk:
            raise CommandError(f"{subject} is already linked to {identity.user.get_username()!r}")
        self.stdout.write(self.style.SUCCESS(f"{username} is linked to {identity}"))
