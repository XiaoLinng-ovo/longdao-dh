"""Loopback OpenAI-compatible speech gateway: faster-whisper + sherpa Kokoro."""
import asyncio
import io
import json
import logging
import os
import hashlib
import tempfile
import secrets
import threading
import time
import sqlite3
import re
from contextlib import asynccontextmanager, contextmanager, closing
from pathlib import Path
from typing import Literal

import numpy as np
import soundfile as sf
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, UploadFile
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field

STATE = Path(__file__).resolve().parents[2] / '.local' / 'speech-gateway'
ASR_ID = 'faster-whisper-large-v3-turbo'
ASR_FALLBACK_ID = 'faster-whisper-small'
TTS_ID = 'kokoro-zh'
RECOGNITION_POLICY = 'blind-beam8-word-evidence-v1'
GATEWAY_REVISION = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
# Speaker IDs are pinned to sherpa's kokoro-int8-multi-lang-v1_1 package.
VOICES = {'zf_001': 3, 'zf_002': 4, 'zf_003': 5, 'zm_009': 58, 'zm_010': 59}
MAX_UPLOAD = 32 * 1024 * 1024
MAX_VIDEO_BYTES = 250 * 1024 * 1024
lock = threading.Lock()
asr = None
asr_model_id = None
asr_secondary = None
asr_secondary_id = None
ocr = None
tts = None
log = logging.getLogger('speech-gateway')
PROCESS_INSTANCE = secrets.token_hex(16)
process_lock_held = False


@contextmanager
def gateway_process_lock():
    """The OS releases this lock on process death; elapsed time alone is not proof."""
    global process_lock_held
    STATE.mkdir(parents=True, exist_ok=True)
    with open(STATE / 'gateway-process.lock', 'a+b') as handle:
        handle.seek(0, 2)
        if handle.tell() == 0:
            handle.write(b'\0')
            handle.flush()
        handle.seek(0)
        if os.name == 'nt':
            import msvcrt
            try:
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError as error:
                raise RuntimeError('Another speech gateway owns this state directory') from error
        else:
            import fcntl
            try:
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                raise RuntimeError('Another speech gateway owns this state directory') from error
        process_lock_held = True
        try:
            yield
        finally:
            process_lock_held = False
            handle.seek(0)
            if os.name == 'nt':
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _job_key(value):
    if not isinstance(value, str) or not re.fullmatch(r'[a-f0-9]{64}', value):
        raise HTTPException(400, '无效的识别幂等键')
    return value


@contextmanager
def _job_database():
    STATE.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(STATE / 'transcription-jobs.sqlite3', timeout=10)) as db:
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('CREATE TABLE IF NOT EXISTS jobs (key TEXT PRIMARY KEY, binding TEXT NOT NULL, status TEXT NOT NULL, result TEXT, http_status INTEGER, updated REAL NOT NULL)')
        if 'owner' not in [row[1] for row in db.execute('PRAGMA table_info(jobs)')]:
            db.execute('ALTER TABLE jobs ADD COLUMN owner TEXT')
        with db:
            db.execute("DELETE FROM jobs WHERE status IN ('succeeded','failed') AND updated < ?", (time.time() - 7 * 86400,))
        yield db


def _claim_job(key, binding):
    with _job_database() as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            row = db.execute('SELECT binding,status,result,http_status FROM jobs WHERE key=?', (key,)).fetchone()
            if row:
                if row[0] != binding:
                    raise HTTPException(409, '识别幂等键对应的音轨或配置已变化')
                db.commit()
                return {'status': row[1], 'result': json.loads(row[2]) if row[2] else None, 'http_status': row[3]}
            if db.execute('SELECT count(*) FROM jobs').fetchone()[0] >= 10000:
                raise HTTPException(503, '识别结果账本容量已满，请清理过期记录')
            db.execute("INSERT INTO jobs(key,binding,status,updated,owner) VALUES(?,?,'running',?,?)", (key, binding, time.time(), PROCESS_INSTANCE))
            db.commit()
            return None
        except Exception:
            db.rollback()
            raise


def _finish_job(key, status, result, http_status=200):
    with _job_database() as db, db:
        db.execute("UPDATE jobs SET status=?,result=?,http_status=?,updated=? WHERE key=? AND status='running' AND owner=?",
            (status, json.dumps(result, ensure_ascii=False), http_status, time.time(), key, PROCESS_INSTANCE))


def recover_interrupted_jobs():
    if not process_lock_held:
        raise RuntimeError('Interrupted jobs require the exclusive gateway process lock')
    with _job_database() as db, db:
        result = json.dumps({'detail': '网关进程已中断，原识别未完成', 'code': 'SPEECH_PROCESS_INTERRUPTED'}, ensure_ascii=False)
        return db.execute("UPDATE jobs SET status='failed',result=?,http_status=503,updated=? WHERE status='running' AND (owner IS NULL OR owner<>?)",
            (result, time.time(), PROCESS_INSTANCE)).rowcount


def load_models():
    global asr, asr_model_id, asr_secondary, asr_secondary_id, ocr, tts
    from faster_whisper import WhisperModel
    import sherpa_onnx
    model_id = ASR_ID if (STATE / 'models' / ASR_ID / 'model.bin').is_file() else ASR_FALLBACK_ID
    asr = WhisperModel(str(STATE / 'models' / model_id), device='cpu', compute_type='int8', cpu_threads=4, num_workers=1, local_files_only=True)
    asr_model_id = model_id
    asr_secondary = None
    asr_secondary_id = None
    if os.environ.get('SPEECH_SECONDARY_ASR') == 'true':
        secondary_id = ASR_FALLBACK_ID if model_id == ASR_ID else ASR_ID
        if (STATE / 'models' / secondary_id / 'model.bin').is_file():
            try:
                asr_secondary = WhisperModel(str(STATE / 'models' / secondary_id), device='cpu', compute_type='int8', cpu_threads=4, num_workers=1, local_files_only=True)
                asr_secondary_id = secondary_id
            except Exception:
                log.exception('Optional secondary ASR unavailable; primary recognition remains usable')
    try:
        from rapidocr_onnxruntime import RapidOCR
        ocr = RapidOCR(intra_op_num_threads=2, inter_op_num_threads=1)
    except Exception:
        # OCR is an enhancement; speech recognition remains usable when its optional
        # package has not been installed yet.
        log.exception('OCR model unavailable; subtitle extraction is disabled')
    base = STATE / 'models' / 'kokoro-int8-multi-lang-v1_1'
    if os.name == 'nt':
        # espeak-ng uses narrow Windows paths. A junction avoids duplicating weights.
        import _winapi
        alias = Path(tempfile.gettempdir()) / ('longdao-speech-' + hashlib.sha256(str(STATE).encode()).hexdigest()[:12])
        if not str(alias).isascii():
            raise RuntimeError('Set TEMP to an ASCII path for the Windows speech runtime')
        if alias.exists():
            if alias.resolve() != base.resolve():
                raise RuntimeError('Speech model junction points to an unexpected location')
        else:
            _winapi.CreateJunction(str(base), str(alias))
        base = alias
    config = sherpa_onnx.OfflineTtsConfig(model=sherpa_onnx.OfflineTtsModelConfig(
        kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
            model=str(base / 'model.int8.onnx'), voices=str(base / 'voices.bin'),
            tokens=str(base / 'tokens.txt'), data_dir=str(base / 'espeak-ng-data'),
            lexicon=','.join(str(base / name) for name in ['lexicon-us-en.txt', 'lexicon-zh.txt'])),
        num_threads=4, provider='cpu'), max_num_sentences=1, rule_fsts=','.join(str(base / name) for name in ['date-zh.fst', 'number-zh.fst', 'phone-zh.fst']))
    if not config.validate():
        raise RuntimeError('Kokoro model configuration is invalid')
    tts = sherpa_onnx.OfflineTts(config)
    # Inference warmup is opt-in; restarting the service must not execute model tests.
    if os.environ.get('SPEECH_WARMUP') == 'true':
        list(asr.transcribe(np.zeros(16000, dtype=np.float32), language='zh', beam_size=1, vad_filter=True)[0])
        tts.generate(text='语音服务已就绪。', sid=3, speed=1.0)


@asynccontextmanager
async def lifespan(app):
    global PROCESS_INSTANCE
    if not (STATE / 'gateway-token.key').is_file():
        raise RuntimeError('Run prepare.py first')
    app.state.token = (STATE / 'gateway-token.key').read_text(encoding='utf-8').strip()
    if len(app.state.token) < 24:
        raise RuntimeError('Invalid gateway token')
    with gateway_process_lock():
        PROCESS_INSTANCE = secrets.token_hex(16)
        interrupted = recover_interrupted_jobs()
        if interrupted:
            log.warning('Reconciled %s interrupted transcription jobs', interrupted)
        await asyncio.to_thread(load_models)
        yield


app = FastAPI(title='Local Speech Gateway', lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


async def authenticate(authorization: str = Header(default='')):
    if not secrets.compare_digest(authorization, 'Bearer ' + app.state.token):
        raise HTTPException(401, '语音网关认证失败')


# Bound both declared and chunked request bodies before multipart decoding.
class BodyLimit:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope['type'] != 'http':
            return await self.app(scope, receive, send)
        size = 0
        async def bounded_receive():
            nonlocal size
            message = await receive()
            if message['type'] == 'http.request':
                size += len(message.get('body', b''))
                if size > MAX_VIDEO_BYTES + 1024 * 1024:
                    raise HTTPException(413, '请求体不能超过 250MB')
            return message
        await self.app(scope, bounded_receive, send)

app.add_middleware(BodyLimit)


@contextmanager
def inference():
    if not lock.acquire(blocking=False):
        raise HTTPException(429, '本地语音服务正在处理其他任务，请稍后重试', headers={'Retry-After': '5'})
    try:
        yield
    except HTTPException:
        raise
    except Exception:
        log.exception('Speech inference failed')
        raise HTTPException(500, '本地语音推理失败，请检查语音网关日志')
    finally:
        lock.release()


@app.get('/health')
def health():
    return {'service': 'local-speech-gateway', 'alive': True}


@app.get('/ready', dependencies=[Depends(authenticate)])
def ready():
    valid = asr is not None and tts is not None
    return JSONResponse({'ready': valid, 'recognition_policy': RECOGNITION_POLICY, 'revision': GATEWAY_REVISION, 'transcription': asr is not None, 'speech': tts is not None, 'ocr': ocr is not None, 'transcription_model': asr_model_id, 'busy': lock.locked(), 'device': 'cpu', 'compute_type': 'int8'}, status_code=200 if valid else 503)


@app.get('/v1/models', dependencies=[Depends(authenticate)])
def models():
    data = []
    for name in [ASR_ID, ASR_FALLBACK_ID]:
        if name == asr_model_id and asr is not None:
            data.append({'id': name, 'object': 'model', 'owned_by': 'local', 'capability': 'transcription'})
    if asr_secondary is not None and asr_secondary_id is not None:
        data.append({'id': asr_secondary_id, 'object': 'model', 'owned_by': 'local', 'capability': 'transcription', 'fallback_for': asr_model_id, 'revision': GATEWAY_REVISION})
    data.append({'id': TTS_ID, 'object': 'model', 'owned_by': 'local', 'capability': 'speech'})
    if ocr is not None:
        data.append({'id': 'rapidocr-zh', 'object': 'model', 'owned_by': 'local', 'capability': 'subtitle-ocr'})
    return {'object': 'list', 'data': data}


@app.get('/v1/audio/voices', dependencies=[Depends(authenticate)])
def voices():
    return {'model': TTS_ID, 'voices': [{'id': name, 'language': 'zh', 'gender': 'female' if name.startswith('zf') else 'male'} for name in VOICES]}


@app.get('/v1/audio/transcriptions/{job_key}', dependencies=[Depends(authenticate)])
def transcription_result(job_key: str):
    key = _job_key(job_key)
    with _job_database() as db:
        row = db.execute('SELECT status,result,http_status FROM jobs WHERE key=?', (key,)).fetchone()
    if not row:
        raise HTTPException(404, '未找到此识别请求')
    return JSONResponse({'status': row[0], 'result': json.loads(row[1]) if row[1] else None, 'http_status': row[2]},
        headers={'Cache-Control': 'no-store'})


@app.post('/v1/audio/transcriptions', dependencies=[Depends(authenticate)])
def transcribe(file: UploadFile = File(...), model: str = Form(...), response_format: str = Form('verbose_json'), language: str = Form('zh'), prompt: str = Form(''), x_idempotency_key: str = Header(default='')):
    key = x_idempotency_key if isinstance(x_idempotency_key, str) else ''
    if not key:
        return _transcribe(file, model, response_format, language, prompt)
    _job_key(key)
    audio = file.file.read(MAX_UPLOAD + 1)
    if not audio or len(audio) > MAX_UPLOAD:
        raise HTTPException(413, '请上传不超过 32MB 的有效音频')
    file.file.seek(0)
    binding = hashlib.sha256(audio + json.dumps([model, response_format, language, prompt], ensure_ascii=False).encode()).hexdigest()
    prior = _claim_job(key, binding)
    if prior:
        if prior['status'] == 'succeeded':
            return prior['result']
        if prior['status'] == 'failed':
            raise HTTPException(prior['http_status'], prior['result']['detail'])
        raise HTTPException(409, '此识别请求仍在运行，请查询已有结果，不要重复提交')
    try:
        result = _transcribe(file, model, response_format, language, prompt)
        _finish_job(key, 'succeeded', result)
        return result
    except HTTPException as error:
        _finish_job(key, 'failed', {'detail': error.detail}, error.status_code)
        raise
    except Exception:
        _finish_job(key, 'failed', {'detail': '本地识别执行失败'}, 500)
        raise


def _transcribe(file, model, response_format, language, prompt):
    selected = asr if model == asr_model_id else asr_secondary if model == asr_secondary_id else None
    if model not in [ASR_ID, ASR_FALLBACK_ID] or selected is None:
        raise HTTPException(400, '未知转写模型')
    if response_format != 'verbose_json':
        raise HTTPException(400, '请选择 verbose_json，保留分段时间戳')
    if language not in ['zh', 'en', 'auto'] or len(prompt) > 500:
        raise HTTPException(400, '语言或提示词参数无效')
    with inference():
        started = time.perf_counter()
        audio = file.file.read(MAX_UPLOAD + 1)
        if not audio or len(audio) > MAX_UPLOAD:
            raise HTTPException(413, '请上传不超过 32MB 的有效音频')
        from faster_whisper.audio import decode_audio
        try:
            samples = decode_audio(io.BytesIO(audio), sampling_rate=16000)
        except Exception:
            raise HTTPException(422, '音频无法解码，请检查原视频音轨')
        duration = len(samples) / 16000
        if duration <= 0 or duration > 600:
            raise HTTPException(422, '本地转写支持不超过 10 分钟的音频')
        # Verification must decode the audio, not complete the expected script.
        segments, info = selected.transcribe(samples, language=None if language == 'auto' else language, initial_prompt=prompt or None,
            beam_size=8, temperature=0.0, word_timestamps=True, vad_filter=True, condition_on_previous_text=False)
        result = []
        previous_end = 0.0
        for segment in segments:
            text = segment.text.strip()
            start = max(previous_end, float(segment.start))
            end = min(duration, float(segment.end))
            if text and end > start:
                result.append({'id': len(result), 'start': round(start, 3), 'end': round(end, 3), 'text': text,
                    'avg_logprob': segment.avg_logprob, 'no_speech_prob': segment.no_speech_prob,
                    'compression_ratio': segment.compression_ratio,
                    'words': [{'word': w.word, 'start': max(start, min(end, float(w.start))),
                        'end': max(start, min(end, float(w.end))), 'probability': float(w.probability)} for w in segment.words or []]})
                previous_end = end
            if len(result) > 500:
                raise HTTPException(422, '转写分段超过平台上限，请缩短音频')
        if not result:
            raise HTTPException(422, '未检测到可识别口播，请确认原片有清晰人声')
        elapsed = round(time.perf_counter() - started, 3)
        log.info('ASR duration=%.2fs elapsed=%.2fs segments=%d', duration, elapsed, len(result))
        return {'task': 'transcribe', 'model': model, 'language': info.language, 'language_probability': info.language_probability,
            'recognition_policy': 'blind-beam8-word-evidence-v1', 'duration': duration,
            'text': ''.join(s['text'] for s in result), 'segments': result, 'inference_seconds': elapsed}


def _normalize_ocr_text(value: str):
    return ''.join(value.replace(' ', '').replace('\u3000', '').split()).strip('，。！？、:：;；,.!?')


@app.post('/v1/video/subtitles', dependencies=[Depends(authenticate)])
def video_subtitles(file: UploadFile = File(...), sample_interval: float = Form(0.5), x_idempotency_key: str = Header(default='')):
    key = x_idempotency_key if isinstance(x_idempotency_key, str) else ''
    if not key:
        return _video_subtitles(file, sample_interval)
    _job_key(key)
    video = file.file.read(MAX_VIDEO_BYTES + 1)
    if not video or len(video) > MAX_VIDEO_BYTES:
        raise HTTPException(413, '视频文件不能超过 250MB')
    file.file.seek(0)
    binding = hashlib.sha256(video + json.dumps(['subtitle-ocr-v1', sample_interval]).encode()).hexdigest()
    prior = _claim_job(key, binding)
    if prior:
        if prior['status'] == 'succeeded':
            return prior['result']
        if prior['status'] == 'failed':
            raise HTTPException(prior['http_status'], prior['result']['detail'])
        raise HTTPException(409, '此字幕请求仍在运行，请查询已有结果，不要重复提交')
    try:
        result = _video_subtitles(file, sample_interval)
        _finish_job(key, 'succeeded', result)
        return result
    except HTTPException as error:
        _finish_job(key, 'failed', {'detail': error.detail}, error.status_code)
        raise
    except Exception:
        _finish_job(key, 'failed', {'detail': '本地字幕执行失败'}, 500)
        raise


@app.get('/v1/video/subtitles/{job_key}', dependencies=[Depends(authenticate)])
def subtitle_result(job_key: str):
    return transcription_result(job_key)


def _video_subtitles(file, sample_interval):
    if ocr is None:
        raise HTTPException(503, '本地字幕 OCR 未安装，请运行 speech:setup 更新语音网关依赖')
    if sample_interval < 0.25 or sample_interval > 2:
        raise HTTPException(400, '字幕采样间隔必须在 0.25 到 2 秒之间')
    with inference():
        started = time.perf_counter()
        video = file.file.read(MAX_VIDEO_BYTES + 1)
        if not video or len(video) > MAX_VIDEO_BYTES:
            raise HTTPException(413, '视频文件不能超过 250MB')
        container = None
        try:
            import av
            container = av.open(io.BytesIO(video), mode='r')
            stream = next((item for item in container.streams if item.type == 'video'), None)
            if stream is None or not stream.duration or not stream.time_base:
                raise ValueError('视频没有有效画面或时长')
            duration = float(stream.duration * stream.time_base)
            if duration <= 0 or duration > 600:
                raise ValueError('视频时长无效或超过 10 分钟')
            hits = []
            next_sample = 0.0
            sample_count = 0
            decoded_to = 0.0
            frame_period = 1 / float(stream.average_rate) if stream.average_rate else 0
            for frame in container.decode(stream):
                timestamp = float(frame.time or 0)
                if not np.isfinite(timestamp) or timestamp < 0 or timestamp > duration + 0.25:
                    raise ValueError('视频帧时间戳无效')
                decoded_to = max(decoded_to, timestamp + frame_period)
                if timestamp + 0.001 < next_sample:
                    continue
                sample_count += 1
                if sample_count > 1201:
                    raise ValueError('字幕采样数量超过上限')
                next_sample = timestamp + sample_interval
                image = frame.to_ndarray(format='bgr24')
                height = image.shape[0]
                # Most short-video captions are in the lower third. Scan that region
                # first to avoid mistaking product labels for spoken subtitles.
                crop = image[int(height * 0.4):int(height * 0.93)]
                result, _ = ocr(crop)
                texts = []
                for item in result or []:
                    if len(item) < 3:
                        continue
                    text, score = str(item[1]).strip(), float(item[2])
                    normalized = _normalize_ocr_text(text)
                    if normalized and score >= 0.45:
                        texts.append((normalized, score))
                text = ''.join(item[0] for item in texts)
                if len(text) > 500:
                    raise ValueError('单帧字幕超过证据上限')
                if text:
                    hits.append({'timestamp': round(timestamp, 3), 'text': text, 'confidence': round(sum(item[1] for item in texts) / len(texts), 3)})
            if not sample_count or decoded_to < duration - 0.25:
                raise ValueError('视频未完整解码至片尾')
        except HTTPException:
            raise
        except Exception as error:
            log.exception('Subtitle OCR failed')
            raise HTTPException(422, '视频字幕无法读取：' + str(error)[:160])
        finally:
            if container is not None:
                container.close()

        cues = []
        for hit in hits:
            if cues and hit['text'] == cues[-1]['text'] and hit['timestamp'] - cues[-1]['end'] <= sample_interval * 1.6:
                cues[-1]['end'] = round(min(duration, hit['timestamp'] + sample_interval), 3)
                cues[-1]['confidence'] = max(cues[-1]['confidence'], hit['confidence'])
            else:
                cues.append({'start': hit['timestamp'], 'end': round(min(duration, hit['timestamp'] + sample_interval), 3), 'text': hit['text'], 'confidence': hit['confidence']})
        # Drop one-frame noise and merge short OCR glitches into their neighbors.
        cues = [cue for cue in cues if cue['end'] - cue['start'] >= sample_interval * 0.75 and len(cue['text']) >= 2]
        elapsed = round(time.perf_counter() - started, 3)
        log.info('OCR duration=%.2fs elapsed=%.2fs cues=%d', duration, elapsed, len(cues))
        return {'task': 'subtitle-ocr', 'duration': duration, 'model': 'rapidocr-zh', 'segments': cues, 'inference_seconds': elapsed,
            'coverage': {'version': 1, 'complete': True, 'processedSeconds': round(min(duration, decoded_to), 3),
                'sampleInterval': sample_interval, 'sampleCount': sample_count, 'region': 'lower-40-93-percent'}}


class SpeechRequest(BaseModel):
    model_config = ConfigDict(extra='forbid')
    model: str
    input: str = Field(min_length=1, max_length=1200)
    voice: str = 'zf_001'
    response_format: Literal['wav'] = 'wav'
    speed: float = Field(default=1.0, ge=0.75, le=1.5)


@app.post('/v1/audio/speech', dependencies=[Depends(authenticate)])
def speech(body: SpeechRequest):
    if body.model != TTS_ID or body.voice not in VOICES:
        raise HTTPException(400, '配音模型或中文音色无效')
    if not body.input.strip():
        raise HTTPException(400, '配音文本不能为空')
    with inference():
        started = time.perf_counter()
        audio = tts.generate(text=body.input.strip(), sid=VOICES[body.voice], speed=body.speed)
        if not len(audio.samples):
            raise HTTPException(422, '没有生成有效配音')
        output = io.BytesIO()
        sf.write(output, audio.samples, audio.sample_rate, format='WAV', subtype='PCM_16')
        data = output.getvalue()
        if len(data) > 16 * 1024 * 1024:
            raise HTTPException(422, '配音结果超过 16MB，请缩短单镜头文案')
        elapsed = time.perf_counter() - started
        log.info('TTS duration=%.2fs elapsed=%.2fs', len(audio.samples) / audio.sample_rate, elapsed)
        return Response(data, media_type='audio/wav', headers={'X-Inference-Seconds': f'{elapsed:.3f}', 'Cache-Control': 'no-store'})
