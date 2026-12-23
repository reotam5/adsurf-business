"""Offline health-probe regressions. No network, Docker or production writes."""

import importlib.util, io, json, pathlib, unittest, urllib.error, urllib.request
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('health_receiver', pathlib.Path(__file__).with_name('server.py'))
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


class Response(io.BytesIO):
    def __init__(self, body=b'', status=200):
        super().__init__(body)
        self.status = status


class HealthTests(unittest.TestCase):
    def response(self, url, api=b'{"ok":true}', web_status=200):
        return Response(api if url.endswith('/api/health') else b'<!doctype html>', 200 if url.endswith('/api/health') else web_status)

    def test_honest_user_agent_passes_bot_filter(self):
        seen = []

        def origin(request, timeout):
            # Reproduce the observed filter: default Python UA fails, honest identifier passes.
            url = request.full_url if isinstance(request, urllib.request.Request) else request
            if not isinstance(request, urllib.request.Request) or request.get_header('User-agent') != 'AdSurfReleaseHealth/1.0':
                raise urllib.error.HTTPError(url, 403, 'Forbidden', {}, None)
            self.assertEqual(timeout, 5)
            seen.append(url)
            return self.response(url)

        with self.assertRaises(urllib.error.HTTPError):
            origin('https://adsurf.store/api/health', 5)
        with patch.object(r.urllib.request, 'urlopen', side_effect=origin), patch.object(r.time, 'sleep') as sleep:
            self.assertTrue(r.healthy())
            sleep.assert_not_called()
        self.assertEqual(seen, ['https://adsurf.store/api/health', 'https://adsurf.store/'])

    def test_api_failures_exhaust_exact_retry_budget(self):
        for body in [b'{"ok":false}', b'{"ok":"true"}', b'{}', b'not json']:
            with (
                self.subTest(body=body),
                patch.object(r.urllib.request, 'urlopen', side_effect=lambda request, timeout: self.response(request.full_url, api=body)),
                patch.object(r.time, 'sleep') as sleep,
            ):
                self.assertFalse(r.healthy())
                self.assertEqual(sleep.call_count, 30)
                self.assertTrue(all(c.args == (2,) for c in sleep.call_args_list))

    def test_homepage_must_be_exact_200(self):
        with patch.object(r.urllib.request, 'urlopen', side_effect=lambda request, timeout: self.response(request.full_url, web_status=202)), patch.object(r.time, 'sleep') as sleep:
            self.assertFalse(r.healthy())
            self.assertEqual(sleep.call_count, 30)

    def test_access_denied_not_healthy(self):
        denied = urllib.error.HTTPError('https://adsurf.store/api/health', 403, 'Forbidden', {}, None)
        with patch.object(r.urllib.request, 'urlopen', side_effect=denied) as urlopen, patch.object(r.time, 'sleep') as sleep:
            self.assertFalse(r.healthy())
            self.assertEqual(urlopen.call_count, 30)
            self.assertEqual(sleep.call_count, 30)

    def test_transient_dns_or_502_is_retried(self):
        for error in [urllib.error.URLError('temporary DNS failure'), urllib.error.HTTPError('https://adsurf.store/', 502, 'Bad Gateway', {}, None)]:
            responses = [Response(b'{"ok":true}'), error, Response(b'{"ok":true}'), Response(b'<!doctype html>')]
            with self.subTest(error=error), patch.object(r.urllib.request, 'urlopen', side_effect=responses) as urlopen, patch.object(r.time, 'sleep') as sleep:
                self.assertTrue(r.healthy())
                self.assertEqual(urlopen.call_count, 4)
                sleep.assert_called_once_with(2)


if __name__ == '__main__':
    unittest.main()
