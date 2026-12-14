<?php

$config = [
    'admin' => ['core:AdminPassword'],
    'interop' => [
        'saml:SP',
        'entityID' => 'http://saml.localhost:3007/simplesaml/module.php/saml/sp/metadata.php/interop',
        'idp' => 'http://idenplane.localhost:3000/realms/interop',
        'privatekey' => 'sp.key',
        'certificate' => 'sp.crt',
        'sign.authnrequest' => true,
        'sign.logout' => true,
        'redirect.sign' => true,
        'redirect.validate' => true,
        'signature.algorithm' => 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
        'NameIDPolicy' => [
            'Format' => 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
            'AllowCreate' => true,
        ],
    ],
];
