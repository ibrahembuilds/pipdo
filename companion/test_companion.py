import unittest
from unittest.mock import patch
from threading import Thread
from urllib.request import Request, urlopen
from urllib.error import HTTPError
import pipdo
import json

class TestCompanion(unittest.TestCase):
    def test_read_only_session(self):
        with pipdo.ThreadingHTTPServer(('127.0.0.1', 0), pipdo.App) as server:
            server.authority = '127.0.0.1:' + str(server.server_port)
            origin = 'http://' + server.authority
            Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.shutdown)
            def post(path, data, token=pipdo.TOKEN):
                req = Request(origin + path, json.dumps(data).encode(), {'Origin': origin, 'X-Pipdo': token})
                with urlopen(req, timeout=4) as res:
                    return json.load(res)
            with self.assertRaises(HTTPError) as denied:
                post('/ask', {}, 'invalid')
            self.assertEqual(denied.exception.code,403)
            tags = {'models': [{'name':'local'}, {'name':'remote','remote_host':'example.com'}]}
            with patch('pipdo.ollama', side_effect=[tags, tags, {'message':{'content':'File menu'}}]) as fake:
                self.assertEqual(post('/models',{}), {'models':['local']})
                self.assertEqual(post('/ask', {'image':'/9j/', 'model':'local', 'question':'Where?', 'guide':True}), {'answer':'File menu'})
                self.assertIn('numbered steps',fake.call_args.args[1]['messages'][0]['content'])
            server.shutdown()

if __name__ == '__main__':
    unittest.main()
