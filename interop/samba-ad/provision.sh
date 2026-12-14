#!/bin/sh
set -eu

# Provision an isolated AD using Samba's own tools. Use a user xattr for the
# disposable sysvol so provisioning can run on the container filesystem.
if [ ! -f /var/lib/samba/private/sam.ldb ]; then
  rm -f /etc/samba/smb.conf
  samba-tool domain provision --server-role=dc --realm=INTEROP.TEST \
    --domain=INTEROP --host-name=dc --dns-backend=NONE \
    --adminpass="$INTEROP_AD_ADMIN" \
    --option='acl_xattr:security_acl_name=user.NTACL'
fi
# Active Directory accepts an account's previous password for an hour
# after a change (old password allowed period, 60 minutes by default),
# LDAP simple binds included. The test checks that the old one is refused
# right away, so the grace period is off here.
exec samba --foreground --no-process-group --debug-stdout \
  --option='acl_xattr:security_acl_name=user.NTACL' \
  --option='old password allowed period=0'
