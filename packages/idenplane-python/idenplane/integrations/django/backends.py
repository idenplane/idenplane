from __future__ import annotations

from typing import Any

from asgiref.sync import sync_to_async
from django.contrib.auth import get_user_model
from django.contrib.auth.backends import ModelBackend
from django.core.exceptions import FieldDoesNotExist, ValidationError
from django.db import IntegrityError, transaction
from django.http import HttpRequest
from django.utils import timezone

from idenplane.integrations.django import conf
from idenplane.integrations.django.models import Identity
from idenplane.oidc import SignInError, SignInResult


class IdenplaneBackend(ModelBackend):
    """Signs in the user linked to an Idenplane identity (``iss`` + ``sub``)
    and grants the permissions of their roles.

    Subclass it to fill your user model: override :meth:`create_user` or
    :meth:`update_user`, and put the subclass in ``AUTHENTICATION_BACKENDS``.
    """

    def authenticate(
        self, request: HttpRequest | None, idenplane: SignInResult | None = None, **_: Any
    ) -> Any:
        """The user of a completed sign-in, created at their first one.

        Raises:
            SignInError: The user is not linked and may not be created.
        """
        if idenplane is None:
            return None
        with transaction.atomic():
            identity = self._identity(idenplane)
            user = identity.user
            if not self.user_can_authenticate(user):
                return None
            identity.roles = {
                "realm": idenplane.roles.realm_roles,
                "clients": {
                    client_id: idenplane.roles.client_roles(client_id)
                    for client_id in idenplane.roles.get("resource_access") or {}
                },
            }
            identity.last_sign_in = timezone.now()
            identity.save(update_fields=["roles", "last_sign_in"])
            self.update_user(user, idenplane)
            self._set_flags(user, identity)
        return user

    # ── Users ──────────────────────────────────────────────────────

    def _identity(self, result: SignInResult) -> Any:
        linked = Identity.objects.select_related("user").filter(
            issuer=result.issuer, subject=result.subject
        )
        identity = linked.first()
        if identity is not None:
            return identity
        if not conf.get("CREATE_USERS"):
            raise SignInError("user_not_linked", f"no user is linked to {result.subject}")
        try:
            with transaction.atomic():
                return Identity.objects.create(
                    user=self.create_user(result), issuer=result.issuer, subject=result.subject
                )
        except IntegrityError as exc:
            # Another request of the same user came first, or a field of the
            # user model is taken. Never take over the user that has it.
            identity = linked.first()
            if identity is None:
                raise SignInError("user_conflict", f"could not create the user: {exc}") from exc
            return identity

    def create_user(self, result: SignInResult) -> Any:
        """Create the Django user of an identity that signs in for the first time.

        A user who already has the username is left alone: the new one gets a
        username with a suffix. When the user model signs in by email, that
        is refused instead; link such a user with ``idenplane_link_user``.
        """
        model = get_user_model()
        user = model()
        name = model.USERNAME_FIELD
        if name == model.get_email_field_name():
            email = _verified_email(result)
            if email is None:
                raise SignInError("email_not_verified", "the user has no verified email address")
            if model._default_manager.filter(**{f"{name}__iexact": email}).exists():
                raise SignInError("user_conflict", "another user has this email address")
            setattr(user, name, email)
        else:
            setattr(user, name, self._free_username(result))
        user.set_unusable_password()
        user.save()
        return user

    def update_user(self, user: Any, result: SignInResult) -> None:
        """Copy the profile to the user, at every sign-in.

        Copies the names, and the email address only when Idenplane has
        verified it and no other user has it: apps send password resets there.
        """
        values = {
            "first_name": result.claims.get("given_name"),
            "last_name": result.claims.get("family_name"),
        }
        model = type(user)
        email_field = model.get_email_field_name()
        email = _verified_email(result)
        if email is not None and email_field != model.USERNAME_FIELD:
            others = model._default_manager.exclude(pk=user.pk)
            if not others.filter(**{f"{email_field}__iexact": email}).exists():
                values[email_field] = email
        changed = []
        for name, value in values.items():
            try:
                max_length = model._meta.get_field(name).max_length
            except FieldDoesNotExist:
                continue
            if not isinstance(value, str) or (max_length and len(value) > max_length):
                continue
            if getattr(user, name) != value:
                setattr(user, name, value)
                changed.append(name)
        if changed:
            user.save(update_fields=changed)

    def _free_username(self, result: SignInResult) -> str:
        model = get_user_model()
        field = model._meta.get_field(model.USERNAME_FIELD)
        limit = field.max_length or 150
        wanted = result.claims.get("preferred_username")
        try:
            name = model.normalize_username(wanted) if isinstance(wanted, str) else ""
            field.run_validators(name)
        except ValidationError:
            name = ""
        name = (name or f"user-{result.subject[:8]}")[:limit]
        taken = model._default_manager.filter(**{f"{field.name}__iexact": name}).exists()
        # The whole subject, so that the suffix is free as well.
        return (
            f"{name[: max(limit - len(result.subject) - 1, 0)]}-{result.subject}"[:limit]
            if taken
            else name
        )

    def _set_flags(self, user: Any, identity: Identity) -> None:
        changed = []
        for flag, setting in (("is_staff", "STAFF_ROLES"), ("is_superuser", "SUPERUSER_ROLES")):
            roles = conf.get(setting)
            if roles is None:
                continue
            value = any(_has_role(identity.roles, role) for role in roles)
            if getattr(user, flag) != value:
                setattr(user, flag, value)
                changed.append(flag)
        if changed:
            user.save(update_fields=changed)

    # ── Permissions ────────────────────────────────────────────────

    def get_role_permissions(self, user_obj: Any) -> set[str]:
        """The permissions ``ROLE_PERMISSIONS`` gives the user's roles, as of
        their last sign-in."""
        if not user_obj.is_active or user_obj.is_anonymous:
            return set()
        if not hasattr(user_obj, "_idenplane_perm_cache"):
            mapping = conf.get("ROLE_PERMISSIONS")
            held = (
                list(
                    Identity.objects.filter(
                        user=user_obj, issuer=conf.oidc_client().issuer
                    ).values_list("roles", flat=True)
                )
                if mapping
                else []
            )
            user_obj._idenplane_perm_cache = {
                permission
                for roles in held
                for role, permissions in mapping.items()
                if _has_role(roles, role)
                for permission in permissions
            }
        permissions: set[str] = user_obj._idenplane_perm_cache
        return permissions

    def get_all_permissions(self, user_obj: Any, obj: Any = None) -> set[str]:
        permissions: set[str] = super().get_all_permissions(user_obj, obj=obj)
        return permissions if obj is not None else permissions | self.get_role_permissions(user_obj)

    async def aget_all_permissions(self, user_obj: Any, obj: Any = None) -> set[str]:
        return await sync_to_async(self.get_all_permissions)(user_obj, obj)


def _has_role(held: Any, role: str | tuple[str, str]) -> bool:
    if isinstance(role, tuple):
        client_id, name = role
        return name in held.get("clients", {}).get(client_id, [])
    return role in held.get("realm", [])


def _verified_email(result: SignInResult) -> str | None:
    email = result.claims.get("email")
    verified = result.claims.get("email_verified") is True
    return email if verified and isinstance(email, str) and email else None
