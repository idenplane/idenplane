<?php

$config = [
    'baseurlpath' => 'http://localhost:3007/simplesaml/',
    'certdir' => '/tmp/interop-saml/cert/',
    'cachedir' => '/tmp/interop-saml/cache/',
    'metadatadir' => '/tmp/interop-saml/metadata/',
    'metadata.sources' => [['type' => 'flatfile']],
    'secretsalt' => hash_file('sha256', '/tmp/interop-saml/cert/sp.key'),
    'auth.adminpassword' => 'Saml-dummy-42!',
    'admin.protectindexpage' => false,
    'technicalcontact_name' => 'Interop',
    'technicalcontact_email' => 'interop@example.test',
    'module.enable' => ['admin' => true, 'core' => true, 'saml' => true],
    'store.type' => 'phpsession',
    // To the PHP server's output, which the CI job collects on failure.
    'logging.handler' => 'errorlog',
    'logging.level' => SimpleSAML\Logger::DEBUG,
    'showerrors' => true,
    'session.cookie.secure' => true,
    'session.cookie.samesite' => 'None',
    'trusted.url.domains' => ['localhost', 'idenplane.localhost'],
];
