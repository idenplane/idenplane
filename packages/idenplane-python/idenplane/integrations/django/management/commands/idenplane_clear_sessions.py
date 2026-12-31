from __future__ import annotations

from typing import Any

from django.core.management.base import BaseCommand
from django.utils import timezone

from idenplane.integrations.django.models import SignInSession


class Command(BaseCommand):
    help = "Delete the records of expired sign-ins. Run it regularly, like clearsessions."

    def handle(self, *args: Any, **options: Any) -> None:
        deleted, _ = SignInSession.objects.filter(expires_at__lt=timezone.now()).delete()
        self.stdout.write(f"{deleted} expired sign-in(s) deleted")
