#!/bin/sh
set -eu

# Use the image's installed SimpleSAMLphp public directory. PHP serves it at
# the same /simplesaml/ prefix used in the browser and the SP metadata.
module=$(find / -path '*/public/module.php' -print -quit 2>/dev/null || true)
if [ -z "$module" ]; then
  echo 'SimpleSAMLphp public/module.php is missing from the image' >&2
  exit 1
fi
mkdir -p /tmp/interop-saml/www /tmp/interop-saml/cert /tmp/interop-saml/metadata
ln -sfn "${module%/*}" /tmp/interop-saml/www/simplesaml
php -r '
    $key = openssl_pkey_new(["private_key_bits" => 2048]);
    $csr = openssl_csr_new(["commonName" => "localhost"], $key, ["digest_alg" => "sha256"]);
    $cert = openssl_csr_sign($csr, null, $key, 2, ["digest_alg" => "sha256"]);
    if (!openssl_pkey_export_to_file($key, "/tmp/interop-saml/cert/sp.key")
        || !openssl_x509_export_to_file($cert, "/tmp/interop-saml/cert/sp.crt")) {
        exit(1);
    }
'
mkdir -p /tmp/interop-saml/sessions /tmp/interop-saml/cache
exec php -d session.save_path=/tmp/interop-saml/sessions -S 0.0.0.0:8080 -t /tmp/interop-saml/www
