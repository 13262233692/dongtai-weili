import WebSocket, { WebSocketServer } from 'ws';
import http from 'http';
import express from 'express';
import crypto from 'crypto';

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/camera' });

const PORT = 8080;
const FRAME_INTERVAL = 33;
const FRAME_WIDTH = 640;
const FRAME_HEIGHT = 480;

let frameCount = 0;

function generateMockFrame() {
  const particles = 5 + Math.floor(Math.random() * 10);
  const frame = Buffer.alloc(FRAME_WIDTH * FRAME_HEIGHT * 3);

  for (let i = 0; i < frame.length; i += 3) {
    const noise = Math.floor(Math.random() * 20);
    frame[i] = 200 + noise;
    frame[i + 1] = 200 + noise;
    frame[i + 2] = 200 + noise;
  }

  for (let p = 0; p < particles; p++) {
    const cx = Math.floor(Math.random() * FRAME_WIDTH);
    const cy = Math.floor(Math.random() * FRAME_HEIGHT);
    const radius = 5 + Math.floor(Math.random() * 15);

    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < FRAME_WIDTH && y >= 0 && y < FRAME_HEIGHT) {
          const dist = Math.sqrt(dx * dx + dy * dy);
          if (dist <= radius) {
            const idx = (y * FRAME_WIDTH + x) * 3;
            const darkness = Math.floor((1 - dist / radius) * 150);
            frame[idx] = Math.max(0, frame[idx] - darkness);
            frame[idx + 1] = Math.max(0, frame[idx + 1] - darkness);
            frame[idx + 2] = Math.max(0, frame[idx + 2] - darkness);
          }
        }
      }
    }
  }

  return frame;
}

wss.on('connection', (ws) => {
  console.log('[MockCamera] 客户端已连接');
  frameCount = 0;

  const interval = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      const frame = generateMockFrame();
      frameCount++;
      ws.send(frame);

      if (frameCount % 30 === 0) {
        console.log(`[MockCamera] 已发送 ${frameCount} 帧`);
      }
    } else {
      clearInterval(interval);
    }
  }, FRAME_INTERVAL);

  ws.on('close', () => {
    console.log('[MockCamera] 客户端已断开');
    clearInterval(interval);
  });
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    connected_clients: wss.clients.size,
    frame_count: frameCount,
  });
});

server.listen(PORT, () => {
  console.log('='.repeat(60));
  console.log('  模拟实验相机服务器');
  console.log('='.repeat(60));
  console.log(`WebSocket 地址: ws://localhost:${PORT}/camera`);
  console.log(`帧尺寸: ${FRAME_WIDTH}x${FRAME_HEIGHT}`);
  console.log(`帧率: ~${Math.floor(1000 / FRAME_INTERVAL)} FPS`);
  console.log('='.repeat(60));
  console.log('等待客户端连接...');
});
