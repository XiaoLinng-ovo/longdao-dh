"""Gateway protocol tests: no model weights, network or real inference."""
import importlib.util
import io
import sys
import unittest
import tempfile
import json
import hashlib
from pathlib import Path
from types import SimpleNamespace, ModuleType
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('speech_gateway_mock_target', ROOT / 'services/speech-gateway/gateway.py')
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class SpeechGatewayMockTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.model = Mock()
        self.model.transcribe.return_value = (iter([SimpleNamespace(start=0.1, end=1.8, text='识别内容',
            avg_logprob=-0.2, no_speech_prob=0.01, compression_ratio=1.1,
            words=[SimpleNamespace(word='识别内容', start=0.1, end=1.8, probability=0.95)])]),
            SimpleNamespace(language='zh', language_probability=0.99))
        audio = ModuleType('faster_whisper.audio')
        audio.decode_audio = Mock(return_value=[0] * 32000)
        self.patches = [patch.object(gateway, 'asr', self.model), patch.object(gateway, 'asr_model_id', gateway.ASR_ID),
            patch.object(gateway, 'STATE', Path(temporary.name)),
            patch.dict(sys.modules, {'faster_whisper.audio': audio})]
        for item in self.patches:
            item.start()
            self.addCleanup(item.stop)

    def transcribe(self):
        return gateway.transcribe(file=SimpleNamespace(file=io.BytesIO(b'mock-wav')), model=gateway.ASR_ID,
            response_format='verbose_json', language='zh', prompt='')

    def test_blind_deterministic_decoding_and_word_evidence(self):
        result = self.transcribe()
        options = self.model.transcribe.call_args.kwargs
        self.assertEqual(options['language'], 'zh')
        self.assertEqual(options['beam_size'], 8)
        self.assertEqual(options['temperature'], 0.0)
        self.assertTrue(options['word_timestamps'])
        self.assertFalse(options['condition_on_previous_text'])
        self.assertIsNone(options['initial_prompt'])
        self.assertEqual(result['segments'][0]['words'][0]['probability'], 0.95)
        self.assertEqual(result['segments'][0]['avg_logprob'], -0.2)
        self.assertEqual(result['language_probability'], 0.99)

    def test_only_loaded_asr_is_advertised(self):
        ids = [m['id'] for m in gateway.models()['data'] if m['capability'] == 'transcription']
        self.assertEqual(ids, [gateway.ASR_ID])
        with patch.object(gateway, 'asr', None):
            self.assertFalse(any(m['capability'] == 'transcription' for m in gateway.models()['data']))

    def test_explicitly_loaded_secondary_is_local_scoped_and_uses_its_own_model(self):
        secondary = Mock()
        secondary.transcribe.return_value = self.model.transcribe.return_value
        with patch.object(gateway, 'asr_secondary', secondary), patch.object(gateway, 'asr_secondary_id', gateway.ASR_FALLBACK_ID):
            advertised = next(model for model in gateway.models()['data'] if model['id'] == gateway.ASR_FALLBACK_ID)
            self.assertEqual(advertised['owned_by'], 'local')
            self.assertEqual(advertised['fallback_for'], gateway.ASR_ID)
            self.assertEqual(advertised['revision'], gateway.GATEWAY_REVISION)
            result = gateway.transcribe(file=SimpleNamespace(file=io.BytesIO(b'local-audio')), model=gateway.ASR_FALLBACK_ID,
                response_format='verbose_json', language='zh', prompt='', x_idempotency_key='2' * 64)
            self.assertEqual(result['model'], gateway.ASR_FALLBACK_ID)
            self.model.transcribe.assert_not_called()
            secondary.transcribe.assert_called_once()
            with self.assertRaises(gateway.HTTPException) as error:
                gateway.transcribe(file=SimpleNamespace(file=io.BytesIO(b'local-audio')), model=gateway.ASR_ID,
                    response_format='verbose_json', language='zh', prompt='', x_idempotency_key='2' * 64)
            self.assertEqual(error.exception.status_code, 409)

    def test_unknown_model_never_starts_inference(self):
        with self.assertRaises(gateway.HTTPException) as error:
            gateway.transcribe(file=SimpleNamespace(file=io.BytesIO(b'mock')), model=gateway.ASR_FALLBACK_ID,
                response_format='verbose_json', language='zh', prompt='')
        self.assertEqual(error.exception.status_code, 400)
        self.model.transcribe.assert_not_called()

    def test_empty_recognition_is_not_success(self):
        self.model.transcribe.return_value = (iter([]), SimpleNamespace(language='zh', language_probability=1))
        with self.assertRaises(gateway.HTTPException) as error:
            self.transcribe()
        self.assertEqual(error.exception.status_code, 422)

    def subtitle_fixture(self, tail=1.96):
        frames = [SimpleNamespace(time=i / 25, to_ndarray=lambda **kwargs: gateway.np.zeros((100, 100, 3), dtype=gateway.np.uint8)) for i in range(round(tail * 25) + 1)]
        container = Mock()
        container.streams = [SimpleNamespace(type='video', duration=2, time_base=1, average_rate=25)]
        container.decode.return_value = iter(frames)
        module = ModuleType('av')
        module.open = Mock(return_value=container)
        return module, container

    def test_subtitles_save_full_scan_and_idempotently_replay_without_inference(self):
        module, container = self.subtitle_fixture()
        recognizer = Mock(return_value=([[None, '商品展示', 0.95]], None))
        with patch.dict(sys.modules, {'av': module}), patch.object(gateway, 'ocr', recognizer):
            def request():
                return gateway.video_subtitles(SimpleNamespace(file=io.BytesIO(b'video')), 0.5, '1' * 64)
            first = request()
            count = recognizer.call_count
            self.assertEqual(first['coverage']['processedSeconds'], 2)
            self.assertEqual(first['coverage']['sampleCount'], 4)
            self.assertTrue(first['coverage']['complete'])
            self.assertEqual(first['segments'][0]['text'], '商品展示')
            self.assertEqual(request(), first)
            self.assertEqual(recognizer.call_count, count)
            self.assertEqual(json.loads(gateway.subtitle_result('1' * 64).body)['result'], first)
            container.close.assert_called_once()

    def test_subtitle_missing_tail_is_not_complete_and_always_closes_decoder(self):
        module, container = self.subtitle_fixture(tail=0.5)
        with patch.dict(sys.modules, {'av': module}), patch.object(gateway, 'ocr', Mock(return_value=([], None))):
            with self.assertRaises(gateway.HTTPException) as error:
                gateway.video_subtitles(SimpleNamespace(file=io.BytesIO(b'video')), 0.5, '')
            self.assertEqual(error.exception.status_code, 422)
            container.close.assert_called_once()

    def test_empty_subtitle_hits_are_valid_observations_not_no_speech(self):
        module, _ = self.subtitle_fixture()
        with patch.dict(sys.modules, {'av': module}), patch.object(gateway, 'ocr', Mock(return_value=([], None))):
            result = gateway.video_subtitles(SimpleNamespace(file=io.BytesIO(b'video')), 0.5, '')
            self.assertEqual(result['segments'], [])
            self.assertTrue(result['coverage']['complete'])
            self.assertNotIn('noSpeech', result)

    def request(self, key, audio=b'mock-wav'):
        return gateway.transcribe(file=SimpleNamespace(file=io.BytesIO(audio)), model=gateway.ASR_ID,
            response_format='verbose_json', language='zh', prompt='', x_idempotency_key=key)

    def test_idempotent_replay_and_query_never_recompute_success(self):
        key = 'a' * 64
        first = self.request(key)
        self.assertEqual(self.request(key), first)
        self.assertEqual(self.model.transcribe.call_count, 1)
        saved = json.loads(gateway.transcription_result(key).body)
        self.assertEqual(saved['status'], 'succeeded')
        self.assertEqual(saved['result'], first)

    def test_same_key_different_audio_is_rejected_before_inference(self):
        key = 'b' * 64
        self.request(key)
        with self.assertRaises(gateway.HTTPException) as error:
            self.request(key, b'different-audio')
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.model.transcribe.call_count, 1)

    def test_running_job_can_be_queried_but_not_resubmitted(self):
        key = 'c' * 64
        binding = hashlib.sha256(b'mock-wav' + json.dumps([gateway.ASR_ID, 'verbose_json', 'zh', ''], ensure_ascii=False).encode()).hexdigest()
        gateway._claim_job(key, binding)
        with self.assertRaises(gateway.HTTPException) as error:
            self.request(key)
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(json.loads(gateway.transcription_result(key).body)['status'], 'running')
        self.model.transcribe.assert_not_called()

    def test_failed_request_remains_queryable_without_silent_retry(self):
        self.model.transcribe.return_value = (iter([]), SimpleNamespace(language='zh', language_probability=1))
        key = 'd' * 64
        for _ in range(2):
            with self.assertRaises(gateway.HTTPException) as error:
                self.request(key)
            self.assertEqual(error.exception.status_code, 422)
        self.assertEqual(self.model.transcribe.call_count, 1)
        self.assertEqual(json.loads(gateway.transcription_result(key).body)['status'], 'failed')

    def test_crash_recovery_requires_exclusive_os_lock_and_preserves_success(self):
        success_key = 'e' * 64
        self.request(success_key)
        interrupted_key = 'f' * 64
        gateway._claim_job(interrupted_key, 'binding')
        with gateway._job_database() as db, db:
            db.execute("UPDATE jobs SET owner='dead-process' WHERE key=?", (interrupted_key,))
        with self.assertRaises(RuntimeError):
            gateway.recover_interrupted_jobs()
        with gateway.gateway_process_lock():
            self.assertEqual(gateway.recover_interrupted_jobs(), 1)
            with self.assertRaises(RuntimeError):
                with gateway.gateway_process_lock():
                    self.fail('A second gateway acquired the same state directory')
        failed = json.loads(gateway.transcription_result(interrupted_key).body)
        self.assertEqual(failed['status'], 'failed')
        self.assertEqual(failed['result']['code'], 'SPEECH_PROCESS_INTERRUPTED')
        self.assertEqual(json.loads(gateway.transcription_result(success_key).body)['status'], 'succeeded')
        self.assertEqual(self.model.transcribe.call_count, 1)

    def test_live_owner_is_not_recovered_and_old_owner_cannot_finish(self):
        key = '0' * 64
        gateway._claim_job(key, 'binding')
        with gateway.gateway_process_lock():
            self.assertEqual(gateway.recover_interrupted_jobs(), 0)
        with patch.object(gateway, 'PROCESS_INSTANCE', 'obsolete'):
            gateway._finish_job(key, 'succeeded', {'text': 'stale'})
        self.assertEqual(json.loads(gateway.transcription_result(key).body)['status'], 'running')

    def test_legacy_sqlite_without_owner_is_upgraded_and_reconciled(self):
        import sqlite3
        path = gateway.STATE / 'transcription-jobs.sqlite3'
        with gateway.closing(sqlite3.connect(path)) as db, db:
            db.execute('CREATE TABLE jobs (key TEXT PRIMARY KEY,binding TEXT NOT NULL,status TEXT NOT NULL,result TEXT,http_status INTEGER,updated REAL NOT NULL)')
            db.execute("INSERT INTO jobs(key,binding,status,updated) VALUES(?,?,'running',?)", ('1' * 64, 'binding', 0))
        with gateway.gateway_process_lock():
            self.assertEqual(gateway.recover_interrupted_jobs(), 1)
        self.assertEqual(json.loads(gateway.transcription_result('1' * 64).body)['status'], 'failed')


if __name__ == '__main__':
    unittest.main()
