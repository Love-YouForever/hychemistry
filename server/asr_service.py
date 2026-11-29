"""服务器端语音识别（ASR）：把浏览器采集的 PCM 音频转成文字。

用途：微信内置浏览器、部分手机浏览器不支持 Web Speech API，
前端在这些环境里改为「录音上传到本接口识别」，保证语音输入可用。

实现：复用 DashScope（与 TTS 相同的 ws_url 与 API Key），
调用 Paraformer 实时语音识别模型，同步返回识别文本。
"""

from __future__ import annotations

import io
import json
import os
import time
import uuid
import wave

from websockets.sync.client import connect

# 缺省复用 TTS 的 DashScope Key；需要单独配置时可设 ASR_API_KEY
ASR_API_KEY = os.getenv("ASR_API_KEY") or os.getenv("TTS_API_KEY", "")
ASR_WS_URL = os.getenv("ASR_WS_URL", "wss://dashscope.aliyuncs.com/api-ws/v1/inference")
ASR_MODEL = os.getenv("ASR_MODEL", "paraformer-realtime-v2")

# 16kHz mono s16le：3200 字节 = 100ms
_CHUNK = 3200


def recognize_pcm(pcm: bytes, sample_rate: int = 16000) -> str:
    """识别一段 16bit 单声道 PCM 音频，返回识别文本。"""
    if not ASR_API_KEY:
        raise ValueError("ASR_API_KEY / TTS_API_KEY missing")
    if not pcm:
        raise ValueError("empty audio")

    task_id = str(uuid.uuid4())
    run_payload = {
        "header": {
            "action": "run-task",
            "task_id": task_id,
            "streaming": "duplex",
        },
        "payload": {
            "task_group": "audio",
            "task": "asr",
            "function": "recognition",
            "model": ASR_MODEL,
            "parameters": {
                "format": "pcm",
                "sample_rate": sample_rate,
                "language_hints": ["zh", "en"],
            },
            "input": {},
        },
    }
    finish_payload = {
        "header": {
            "action": "finish-task",
            "task_id": task_id,
            "streaming": "duplex",
        },
        "payload": {"input": {}},
    }

    # 同一句可能多次推送中间结果，用 begin_time 去重，避免重复拼接
    sentences: dict = {}

    with connect(
        ASR_WS_URL,
        additional_headers={"Authorization": f"bearer {ASR_API_KEY}"},
        open_timeout=15,
        close_timeout=5,
        max_size=None,
    ) as ws:
        ws.send(json.dumps(run_payload, ensure_ascii=False))

        while True:
            msg = ws.recv()
            if isinstance(msg, bytes):
                continue
            event = json.loads(msg)
            name = event.get("header", {}).get("event")
            if name == "task-started":
                break
            if name == "task-failed":
                raise RuntimeError(str(event))

        for offset in range(0, len(pcm), _CHUNK):
            ws.send(pcm[offset:offset + _CHUNK])
            time.sleep(0.01)  # 轻微限速，避免瞬时灌入过快被服务端限流
        ws.send(json.dumps(finish_payload, ensure_ascii=False))

        while True:
            msg = ws.recv()
            if isinstance(msg, bytes):
                continue
            event = json.loads(msg)
            name = event.get("header", {}).get("event")
            if name == "result-generated":
                output = event.get("payload", {}).get("output", {}) or {}
                sentence = output.get("sentence", {}) or {}
                text = sentence.get("text") or (
                    sentence.get("transcription_result") or {}
                ).get("text") or ""
                if text:
                    key = sentence.get("begin_time")
                    sentences[key if key is not None else len(sentences)] = text
            elif name == "task-finished":
                break
            elif name == "task-failed":
                raise RuntimeError(str(event))

    return "".join(sentences[k] for k in sorted(sentences)).strip()


def recognize_audio(data: bytes, sample_rate: int = 16000) -> str:
    """识别原始 PCM 或 WAV（RIFF）音频。"""
    if data[:4] == b"RIFF":
        with wave.open(io.BytesIO(data)) as wav:
            if wav.getnchannels() != 1 or wav.getsampwidth() != 2:
                raise ValueError("wav must be mono 16bit")
            return recognize_pcm(wav.readframes(wav.getnframes()), wav.getframerate())
    return recognize_pcm(data, sample_rate)
