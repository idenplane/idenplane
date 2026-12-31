from __future__ import annotations

import uuid

from django.conf import settings
from django.db import models


class Identity(models.Model):
    """Links a Django user to an Idenplane user by issuer and subject, the
    only pair that never changes or gets reused (never by email)."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="idenplane_identities"
    )
    issuer = models.CharField(max_length=255)
    subject = models.CharField(max_length=255)
    # {"realm": [...], "clients": {client_id: [...]}}, as of the last sign-in.
    roles = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_sign_in = models.DateTimeField(null=True, blank=True)

    class Meta:
        verbose_name = "Idenplane identity"
        verbose_name_plural = "Idenplane identities"
        constraints = [
            models.UniqueConstraint(fields=["issuer", "subject"], name="idenplane_identity_unique")
        ]

    def __str__(self) -> str:
        return f"{self.subject} at {self.issuer}"


class SignInSession(models.Model):
    """One browser signed in through Idenplane.

    The Django session holds only this row's id. SignInMiddleware signs the
    browser out once the row is gone, which is how a back-channel logout ends
    a session whatever SESSION_ENGINE stores it, signed cookies included.
    """

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    identity = models.ForeignKey(Identity, on_delete=models.CASCADE, related_name="sessions")
    sid = models.CharField(max_length=255, blank=True, db_index=True)
    acr = models.CharField(max_length=255, blank=True)
    auth_time = models.BigIntegerField(null=True, blank=True)
    # The ID token's iat: a logout token ends the sessions issued before it.
    issued_at = models.BigIntegerField()
    # Sent back as id_token_hint at sign-out. It grants no access.
    id_token = models.TextField(blank=True)
    expires_at = models.DateTimeField(db_index=True)

    class Meta:
        verbose_name = "Idenplane sign-in session"

    def __str__(self) -> str:
        return str(self.id)
