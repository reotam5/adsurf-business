"""Signed local OIDC fixtures. No GitHub tokens, network, Docker or production."""

import importlib.util, pathlib, time, unittest
from types import SimpleNamespace
from unittest.mock import patch
import jwt
from cryptography.hazmat.primitives.asymmetric import rsa

spec = importlib.util.spec_from_file_location('receiver_oidc', pathlib.Path(__file__).with_name('server.py'))
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class OIDC(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def claims(self):
        now = int(time.time())
        return {
            'iss': 'https://token.actions.githubusercontent.com',
            'aud': 'adsurf-deploy:' + 'b' * 64,
            'exp': now + 120,
            'iat': now - 1,
            'nbf': now - 1,
            'repository': 'reotam5/adsurf-business',
            'repository_id': '1426564554',
            'repository_owner_id': '41591313',
            'environment': 'production',
            'ref': 'refs/heads/main',
            'sha': 'a' * 40,
            'event_name': 'push',
            'workflow_ref': 'reotam5/adsurf-business/.github/workflows/release.yml@refs/heads/main',
            'sub': 'repo:reotam5@41591313/adsurf-business@1426564554:environment:production',
            'run_id': '123',
            'run_attempt': '1',
        }

    def verify(self, claims, signing_key=None):
        token = jwt.encode(claims, signing_key or self.key, algorithm='RS256')
        with patch.object(jwt, 'PyJWKClient') as client:
            client.return_value.get_signing_key_from_jwt.return_value = SimpleNamespace(key=self.key.public_key())
            return m.verify_oidc(token, 'a' * 40, 'b' * 64)

    def test_exact_immutable_production_identity(self):
        self.assertEqual(self.verify(self.claims()), '123-1')

    def test_wrong_identity_fields_rejected(self):
        for field, value in {
            'repository': 'other/repo',
            'repository_id': '1426564555',
            'repository_owner_id': '41591314',
            'environment': 'preview',
            'ref': 'refs/heads/bot/feature',
            'sha': 'c' * 40,
            'event_name': 'workflow_dispatch',
            'workflow_ref': 'other/repo/.github/workflows/release.yml@refs/heads/main',
            'sub': 'repo:reotam5/adsurf-business:environment:production',
        }.items():
            with self.subTest(field=field):
                claims = self.claims()
                claims[field] = value
                with self.assertRaises(ValueError):
                    self.verify(claims)

    def test_missing_identity_fields_rejected(self):
        for field in ['repository_id', 'repository_owner_id', 'environment', 'sub', 'run_id', 'run_attempt']:
            with self.subTest(field=field):
                claims = self.claims()
                claims.pop(field)
                with self.assertRaises((ValueError, jwt.PyJWTError)):
                    self.verify(claims)

    def test_wrong_audience_issuer_and_expiry_rejected(self):
        for field, value in [('aud', 'adsurf-deploy:' + 'c' * 64), ('iss', 'https://attacker.invalid'), ('exp', int(time.time()) - 10)]:
            with self.subTest(field=field):
                claims = self.claims()
                claims[field] = value
                with self.assertRaises(jwt.PyJWTError):
                    self.verify(claims)

    def test_stale_token_rejected(self):
        claims = self.claims()
        claims['iat'] = int(time.time()) - 301
        with self.assertRaises(ValueError):
            self.verify(claims)

    def test_wrong_signature_rejected(self):
        other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        with self.assertRaises(jwt.InvalidSignatureError):
            self.verify(self.claims(), other)

    def test_invalid_run_identity_rejected(self):
        for field in ['run_id', 'run_attempt']:
            claims = self.claims()
            claims[field] = '../123'
            with self.assertRaises(ValueError):
                self.verify(claims)


if __name__ == '__main__':
    unittest.main()
