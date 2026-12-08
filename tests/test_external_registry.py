"""自定义镜像清单里出现外部 registry 时，入队前给出明确提示。"""
import unittest
from unittest.mock import patch

from tests.fake_redis import FakeRedis
from tests.test_app_logic import ap

EXTERNAL = ('dfcloud-image-registry-vpc.cn-beijing.cr.aliyuncs.com/'
            'dev/fauths:feature-6814-cas-logout-v7.1.826')


class ExternalRegistryGuardTest(unittest.TestCase):
    def setUp(self):
        self.redis = FakeRedis()
        patcher = patch.object(ap, 'redis_client', self.redis)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.client = ap.app.test_client()

    def _post(self, payload):
        return self.client.post('/build', json=payload)

    def test_rejects_external_registry(self):
        resp = self._post({'mode': 'custom', 'images': [EXTERNAL]})
        self.assertEqual(resp.status_code, 400)
        body = resp.get_json()
        self.assertFalse(body['success'])
        self.assertEqual(body['external_images'], [EXTERNAL])
        self.assertIn('默认仓库', body['message'])

    def test_allows_external_with_opt_in(self):
        resp = self._post({'mode': 'custom', 'images': [EXTERNAL],
                           'allow_external_registry': True})
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.get_json()['success'])

    def test_internal_short_name_still_works(self):
        resp = self._post({'mode': 'custom',
                           'images': ['fauths:feature-6814-cas-logout-v7.1.826']})
        self.assertEqual(resp.status_code, 200)
        self.assertTrue(resp.get_json()['success'])

    def test_legacy_get_custom_builds_use_the_same_registry_rules(self):
        base = {'series': 'v7', 'images': EXTERNAL}
        denied = self.client.get('/build', query_string=base)
        self.assertEqual(denied.status_code, 400)
        self.assertEqual(denied.get_json()['external_images'], [EXTERNAL])
        self.assertEqual(self.redis.llen(ap.build_queue_key()), 0)
        for query in (dict(base, allow_external_registry='true'), dict(base, images='agent:v1')):
            with self.client.get('/build', query_string=query, buffered=False) as response:
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.mimetype, 'text/event-stream')
            self.assertIsNotNone(self.redis.rpop(ap.build_queue_key()))
