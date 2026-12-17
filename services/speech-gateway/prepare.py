"""Download pinned upstream weights; runtime never downloads models."""
import hashlib, json, os, tarfile, urllib.request
from pathlib import Path
ROOT = Path(__file__).resolve().parents[2]
STATE = ROOT / '.local' / 'speech-gateway'
MODELS = STATE / 'models'
ASR_REPO = 'dropbox-dash/faster-whisper-large-v3-turbo'
ASR_ORIGIN = os.environ.get('SPEECH_MODEL_ORIGIN', 'https://huggingface.co').rstrip('/')
REVISION = '0a363e9161cbc7ed1431c9597a8ceaf0c4f78fcf'
ASR_SHA = 'e76620f83d5f5b69efd3d87e3dc180c1bd21df9fbebacfd4335e5e1efcc018da'
KOKORO_SHA = 'a1e94694776049035c4f2c6529f003aaece993c76aae9a78995831c3c4dcafc6'

def download(url, target, sha=None):
    target.parent.mkdir(parents=True, exist_ok=True)
    if target.exists() and (not sha or hashlib.file_digest(target.open('rb'), 'sha256').hexdigest() == sha):
        return
    temporary = target.with_suffix(target.suffix + '.part')
    print('Downloading ' + target.name, flush=True)
    with urllib.request.urlopen(url, timeout=60) as response, temporary.open('wb') as output:
        while chunk := response.read(1024 * 1024):
            output.write(chunk)
    if sha and hashlib.file_digest(temporary.open('rb'), 'sha256').hexdigest() != sha:
        raise RuntimeError('Checksum mismatch: ' + target.name)
    temporary.replace(target)

if __name__ == '__main__':
    import secrets
    STATE.mkdir(parents=True, exist_ok=True)
    token = STATE / 'gateway-token.key'
    if not token.exists():
        token.write_text(secrets.token_urlsafe(32), encoding='utf-8')
    archive = MODELS / 'kokoro-int8-multi-lang-v1_1.tar.bz2'
    download('https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/' + archive.name, archive, KOKORO_SHA)
    if not (MODELS / 'kokoro-int8-multi-lang-v1_1' / 'model.int8.onnx').exists():
        print('Extracting Kokoro', flush=True)
        with tarfile.open(archive) as package:
            package.extractall(MODELS, filter='data')
    model_id = 'faster-whisper-large-v3-turbo'
    for name in ['config.json', 'model.bin', 'tokenizer.json', 'vocabulary.json', 'preprocessor_config.json', 'README.md']:
        download(ASR_ORIGIN + '/' + ASR_REPO + '/resolve/' + REVISION + '/' + name, MODELS / model_id / name, ASR_SHA if name == 'model.bin' else None)
    licenses = STATE / 'licenses'
    for name, url in {
        'kokoro-model-card.md': ASR_ORIGIN + '/hexgrad/Kokoro-82M-v1.1-zh/raw/main/README.md',
        'sherpa-onnx-LICENSE': 'https://raw.githubusercontent.com/k2-fsa/sherpa-onnx/master/LICENSE',
        'faster-whisper-LICENSE': 'https://raw.githubusercontent.com/SYSTRAN/faster-whisper/master/LICENSE',
    }.items():
        download(url, licenses / name)
    (STATE / 'model-versions.json').write_text(json.dumps({'asr_model': model_id, 'asr_repository': ASR_REPO, 'asr_revision': REVISION, 'asr_sha256': ASR_SHA, 'kokoro_sha256': KOKORO_SHA}, indent=2))
    print('Models prepared. Token stored locally (not printed).', flush=True)
