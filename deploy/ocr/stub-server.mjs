// 本地调试专用 OCR 桩：仅返回固定文本行，验证「上传票据 → multipart → 6 字段归一化」链路。
// 生产与真实识别请使用 deploy/Dockerfile.ocr 的自部署 PaddleOCR（--profile ocr）。
import { createServer } from 'node:http';

const SAMPLE_LINES = [
  { text: '林老师好，品牌视觉方案终稿已经交付', confidence: 0.95 },
  { text: '金额 ¥8,600，9月12日到期', confidence: 0.92 },
  { text: '「这周走完流程」', confidence: 0.85 }
];
const PORT = Number(process.env.PORT || 8080);

createServer((req, res) => {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ status: 'ok', provider: 'debug_ocr_stub' }));
    return;
  }
  if (req.method === 'POST' && req.url === '/ocr') {
    let size = 0;
    req.on('data', (chunk) => { size += chunk.length; });
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ provider: 'debug_ocr_stub', lines: SAMPLE_LINES }));
    });
    return;
  }
  res.writeHead(404, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ code: 'NOT_FOUND' }));
}).listen(PORT, '0.0.0.0');
