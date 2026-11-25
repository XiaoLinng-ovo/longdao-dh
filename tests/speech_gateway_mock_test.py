"""Gateway protocol tests: no model weights, network or real inference."""
import importlib.util
import io
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace, ModuleType
from unittest.mock import Mock, patch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('speech_gateway_mock_target', ROOT / 'services/speech-gateway/gateway.py')
gateway = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gateway)


class SpeechGatewayMockTests(unittest.TestCase):
    def setUp(self):
        self.model = Mock()
        self.model.transcribe.return_value = (iter([SimpleNamespace(start=0.1, end=1.8, text='识别内容',
            avg_logprob=-0.2, no_speech_prob=0.01, compression_ratio=1.1,
            words=[SimpleNamespace(word='识别内容', start=0.1, end=1.8, probability=0.95)])]),
            SimpleNamespace(language='zh', language_probability=0.99))
        audio = ModuleType('faster_whisper.audio')
        audio.decode_audio = Mock(return_value=[0] * 32000)
        self.patches = [patch.object(gateway, 'asr', self.model), patch.object(gateway, 'asr_model_id', gateway.ASR_ID),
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


if __name__ == '__main__':
    unittest.main()
