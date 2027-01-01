"""自部署一次性 OCR 服务（内存处理，不落盘、不记录识别文本）。

仅对 api 的 OcrProvider 适配器提供原始文本行与置信度；
6 字段归一化、低把握标记与 ruleset_version 由 api 的 Parse 模块完成。
"""
import asyncio
import os
from typing import Any

import cv2
import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from paddleocr import PaddleOCR

MAX_IMAGE_BYTES = 5 * 1024 * 1024
_LANG = os.getenv("OCR_LANG", "ch")
_sem = asyncio.Semaphore(int(os.getenv("OCR_CONCURRENCY", "2")))

app = FastAPI(title="PayBuddy Self-Hosted OCR", docs_url=None, redoc_url=None)
_engine: PaddleOCR | None = None


@app.on_event("startup")
def _load() -> None:
    global _engine
    _engine = PaddleOCR(use_angle_cls=True, lang=_LANG, use_gpu=False, show_log=False)


@app.get("/healthz")
def healthz() -> dict[str, str]:
    return {"status": "ok" if _engine is not None else "loading"}


@app.post("/ocr")
async def recognize(image: UploadFile = File(...)) -> dict[str, Any]:
    if _engine is None:
        raise HTTPException(status_code=503, detail="OCR_ENGINE_LOADING")
    data = await image.read(MAX_IMAGE_BYTES + 1)
    if not data or len(data) > MAX_IMAGE_BYTES:
        raise HTTPException(status_code=413, detail="IMAGE_TOO_LARGE")

    arr = np.frombuffer(data, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(status_code=422, detail="INVALID_IMAGE")

    # 图片与识别结果全程仅驻留内存；调用结束即随请求释放，不写日志与磁盘
    async with _sem:
        result = await asyncio.to_thread(_engine.ocr, img, True)
    lines = []
    for block in result or []:
        for _box, (text, confidence) in block or []:
            lines.append({"text": str(text), "confidence": float(confidence)})
    return {"provider": "self_hosted_paddleocr", "lines": lines}
