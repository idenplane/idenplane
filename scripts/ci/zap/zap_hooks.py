# Hooks for ZAP's packaged scans (run-zap.sh passes --hook to the API scan).
#
# zap_pre_shutdown records, for every SQL Injection (40018) alert, in the JSON
# file named by $ZAP_ALERT_RESPONSES:
#   - status: the HTTP status of the response the alert was raised on, which
#     ZAP's JSON report does not carry;
#   - replay: for a boolean-based alert, the "AND true" and "AND false"
#     requests sent again, twice each, straight to the app (see
#     sqli-boolean.mjs for what the gate concludes from them).
# If anything goes wrong here, nothing (or less) is recorded, and the gate
# keeps the alerts open.
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

PLUGINS = {'40018'}
BOOLEAN = re.compile(
    r'^The page results were successfully manipulated using the boolean '
    r'conditions \[(.+?)\] and \[(.+)\]$')
# ISO-8601 instants, such as the "timestamp" of the app's error bodies.
INSTANT = re.compile(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})')
SKIP_HEADERS = {'host', 'content-length', 'connection', 'accept-encoding'}


def _status(response_header):
    parts = (response_header or '').split(None, 2)
    if len(parts) >= 2 and parts[1].isdigit():
        return int(parts[1])
    return None


def _encodings(value):
    return [value, json.dumps(value)[1:-1],
            urllib.parse.quote_plus(value), urllib.parse.quote(value, safe='')]


def _swap(text, a, b):
    """text with every encoding of a replaced by the same encoding of b."""
    for ea, eb in zip(_encodings(a), _encodings(b)):
        if ea and ea in text:
            return text.replace(ea, eb)
    return None


def _normalize(body, values):
    body = INSTANT.sub('', body)
    for v in values:
        for e in _encodings(v):
            if e:
                body = body.replace(e, '')
    return body


def _send(method, url, headers, body):
    req = urllib.request.Request(url, data=body.encode() if body else None,
                                 method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, r.read().decode('utf-8', 'replace')
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode('utf-8', 'replace')


def _replay(alert, message):
    """Send the true and false requests again; None if they can't be rebuilt."""
    other = alert.get('other') or alert.get('otherinfo') or ''
    m = BOOLEAN.match(other.splitlines()[0] if other else '')
    if not m:
        return None
    true_value, false_value = m.group(1), m.group(2)
    lines = (message.get('requestHeader') or '').replace('\r\n', '\n').split('\n')
    method, url = lines[0].split(' ')[0:2]
    headers = {}
    for line in lines[1:]:
        if ':' in line:
            name, value = line.split(':', 1)
            if name.strip().lower() not in SKIP_HEADERS:
                headers[name.strip()] = value.strip()
    auth = os.environ.get('ZAP_AUTH_HEADER')
    if auth and os.environ.get('ZAP_AUTH_HEADER_VALUE'):
        headers[auth] = os.environ['ZAP_AUTH_HEADER_VALUE']
    body = message.get('requestBody') or ''
    false_url = _swap(url, true_value, false_value)
    false_body = _swap(body, true_value, false_value)
    if false_url is None and false_body is None:
        return None
    variants = {'true': (url, body),
                'false': (false_url or url, false_body if false_body is not None else body)}
    sent = []
    for name in ('true', 'false', 'true', 'false'):
        status, text = _send(method, variants[name][0], headers, variants[name][1])
        sent.append((name, status, _normalize(text, [true_value, false_value])))
    return {
        'statuses': [s for _, s, _ in sent],
        'same': len({(s, t) for _, s, t in sent}) == 1,
    }


def zap_pre_shutdown(zap):
    out = os.environ.get('ZAP_ALERT_RESPONSES')
    if not out:
        return
    try:
        records = []
        for alert in zap.alert.alerts():
            if alert.get('pluginId') not in PLUGINS:
                continue
            message = zap.core.message(alert.get('messageId'))
            record = {
                'pluginId': alert.get('pluginId'),
                'method': alert.get('method'),
                'uri': alert.get('url'),
                'param': alert.get('param'),
                'attack': alert.get('attack'),
                'status': _status(message.get('responseHeader')),
            }
            try:
                replay = _replay(alert, message)
                if replay is not None:
                    record['replay'] = replay
            except Exception as e:  # keep the status; the alert stays open
                print('Could not replay alert %s: %s' % (alert.get('id'), e))
            records.append(record)
        with open(out, 'w') as f:
            json.dump(records, f, indent=1)
        print('Recorded the responses of %d alert(s) in %s' % (len(records), out))
    except Exception as e:  # never fail the scan over this
        print('Could not record the alert responses: %s' % e)
