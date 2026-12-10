import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from zap_hooks import _pii_only_in_verify_hashes, zap_pre_shutdown


# A published payment test number embedded in a synthetic SHA-256 hex value.
EVIDENCE = '4111111111111111'
DIGEST = 'abc' * 8 + EVIDENCE + 'bcd' * 8
VERIFY = 'http://zap-app:3000/admin/realms/zapapi/admin-events/verify'


def verification(head=DIGEST, **fields):
    return json.dumps({
        'ok': True,
        'checked': 10,
        'pending': 0,
        'anchor': {'seq': 0, 'hash': '0' * 64},
        'head': {'seq': 10, 'hash': head},
        'firstBreak': None,
        'verifiedAt': '2026-12-10T12:10:00.000Z',
        **fields,
    }, separators=(',', ':'))


class PiiProofTest(unittest.TestCase):
    def test_only_inside_audit_hash(self):
        self.assertTrue(_pii_only_in_verify_hashes(EVIDENCE, verification()))
        self.assertTrue(_pii_only_in_verify_hashes(
            EVIDENCE, verification(anchor={'seq': 0, 'hash': DIGEST})))

    def test_keeps_unproven_matches_open(self):
        for body in (
            verification(firstBreak={'message': EVIDENCE}),
            verification(firstBreak={'message': '&#52;' + EVIDENCE[1:]}),
            verification(head='a' * 64, other={'hash': DIGEST}),
            verification(head='a' + EVIDENCE + 'b'),
            verification(head='abc' * 8 + '1' + EVIDENCE + 'bc' + 'bcd' * 7),
            verification()[:-1] + ',"head":{"seq":10,"hash":"' + EVIDENCE + '"}}',
            '{',
        ):
            with self.subTest(body=body):
                self.assertFalse(_pii_only_in_verify_hashes(EVIDENCE, body))

    def test_hook_records_context_for_the_original_verify_message(self):
        zap = Mock()
        zap.alert.alerts.return_value = [
            {'id': '123', 'pluginId': '10062', 'method': 'GET',
             'url': VERIFY, 'evidence': EVIDENCE, 'messageId': '27'},
            {'id': '124', 'pluginId': '10062', 'method': 'GET',
             'url': VERIFY + '/other', 'evidence': EVIDENCE, 'messageId': '28'},
        ]
        zap.core.message.return_value = {
            'responseHeader': 'HTTP/1.1 200 OK\r\n',
            'responseBody': verification(),
        }
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / 'api-alert-responses.json'
            with patch.dict(os.environ, {'ZAP_ALERT_RESPONSES': str(output)}):
                zap_pre_shutdown(zap)
            records = json.loads(output.read_text())
        zap.core.message.assert_called_once_with('27')
        self.assertEqual(len(records), 1)
        self.assertEqual(records[0]['id'], '123')
        self.assertEqual(records[0]['evidence'], EVIDENCE)
        self.assertIs(records[0]['hashOnly'], True)
        self.assertNotIn('responseBody', records[0])


if __name__ == '__main__':
    unittest.main()
