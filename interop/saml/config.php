<?php

$config = [
    'baseurlpath' => 'http://saml.localhost:3007/simplesaml/',
    'certdir' => '/tmp/interop-saml/cert/',
    'metadatadir' => '/tmp/interop-saml/metadata/',
    'metadata.sources' => [['type' => 'flatfile']],
    'secretsalt' => hash_file('sha256', '/tmp/interop-saml/cert/sp.key'),
    'auth.adminpassword' => 'Saml-dummy-42!',
    'admin.protectindexpage' => false,
    'technicalcontact_name' => 'Interop',
    'technicalcontact_email' => 'interop@example.test',
    'module.enable' => ['admin' => true, 'core' => true, 'saml' => true],
    'store.type' => 'phpsession',
    'session.cookie.secure' => true,
    'session.cookie.samesite' => 'None',
    'trusted.url.domains' => ['saml.localhost', 'idenplane.localhost'],
];
