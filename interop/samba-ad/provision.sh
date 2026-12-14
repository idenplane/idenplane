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
exec samba --foreground --no-process-group --debug-stdout \
  --option='acl_xattr:security_acl_name=user.NTACL'
