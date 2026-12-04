# Hooks for ZAP's packaged scans (run-zap.sh passes --hook to the API scan).
#
# zap_pre_shutdown records, for every SQL Injection (40018) alert, the HTTP
# status of the response the alert was raised on, in the JSON file named by
# $ZAP_ALERT_RESPONSES. ZAP's JSON report does not carry it, and gate.mjs
# needs it to tell a comparison against a throttled (429) response from an
# injection (see sqli-throttled.mjs). If anything goes wrong here, the file is
# not written and the gate keeps every 40018 alert open.
import json
import os

PLUGINS = {'40018'}


def _status(response_header):
    parts = (response_header or '').split(None, 2)
    if len(parts) >= 2 and parts[1].isdigit():
        return int(parts[1])
    return None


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
            records.append({
                'pluginId': alert.get('pluginId'),
                'method': alert.get('method'),
                'uri': alert.get('url'),
                'param': alert.get('param'),
                'attack': alert.get('attack'),
                'status': _status(message.get('responseHeader')),
            })
        with open(out, 'w') as f:
            json.dump(records, f, indent=1)
        print('Recorded the response status of %d alert(s) in %s' % (len(records), out))
    except Exception as e:  # never fail the scan over this
        print('Could not record the alert responses: %s' % e)
