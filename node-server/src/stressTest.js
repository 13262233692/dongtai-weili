import WebSocket, { WebSocketServer } from 'ws';
import http from 'http';
import express from 'express';
import crypto from 'crypto';

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/camera' });

const PORT = 8080;
const FRAME_WIDTH = 640;
const FRAME_HEIGHT = 480;

let frameCount = 0;
let startTime = 0;
let targetFPS = 60;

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
  console.log('[StressTest] 客户端已连接 - 开始压力测试');
  frameCount = 0;
  startTime = Date.now();

  const frameInterval = 1000 / targetFPS;
  let lastFrameTime = 0;

  const sendLoop = () => {
    if (ws.readyState !== WebSocket.OPEN) {
      console.log('[StressTest] 客户端已断开');
      return;
    }

    const now = Date.now();
    const elapsed = now - lastFrameTime;

    if (elapsed >= frameInterval) {
      const frame = generateMockFrame();
      frameCount++;

      try {
        ws.send(frame);
      } catch (e) {
        console.error('[StressTest] 发送失败:', e.message);
      }

      lastFrameTime = now;

      if (frameCount % (targetFPS * 5) === 0) {
        const actualFPS = frameCount / ((now - startTime) / 1000);
        const bufferSize = ws.bufferedAmount;
        console.log(
          `[StressTest] 已发送 ${frameCount} 帧 | ` +
          `目标: ${targetFPS} FPS | ` +
          `实际: ${actualFPS.toFixed(1)} FPS | ` +
          `缓冲: ${(bufferSize / 1024 / 1024).toFixed(2)} MB`
        );
      }
    }

    setImmediate(sendLoop);
  };

  sendLoop();

  ws.on('close', (code) => {
    const duration = (Date.now() - startTime) / 1000;
    const actualFPS = frameCount / duration;
    console.log('='.repeat(60));
    console.log('  压力测试结果');
    console.log('='.repeat(60));
    console.log(`断开代码: ${code}`);
    console.log(`总帧数: ${frameCount}`);
    console.log(`持续时间: ${duration.toFixed(1)}s`);
    console.log(`平均帧率: ${actualFPS.toFixed(1)} FPS`);
    console.log(`目标帧率: ${targetFPS} FPS`);
    console.log(
      `稳定性: ${code === 1000 ? '正常关闭' :
                code === 1006 ? '异常断开 - 需要检查缓冲' :
                `代码 ${code}`}`
    );
    console.log('='.repeat(60));
  });
});

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    connected_clients: wss.clients.size,
    frame_count: frameCount,
    target_fps: targetFPS,
  });
});

app.post('/set-fps', express.json(), (req, res) => {
  const { fps } = req.body;
  if (fps && fps > 0 && fps <= 120) {
    targetFPS = fps;
    res.json({ success: true, target_fps: targetFPS });
    console.log(`[StressTest] 目标帧率设置为: ${targetFPS} FPS`);
  } else {
    res.status(400).json({ error: 'Invalid FPS. Range: 1-120' });
  }
});

server.listen(PORT, () => {
  console.log('='.repeat(60));
  console.log('  压力测试 - 模拟高帧率相机');
  console.log('='.repeat(60));
  console.log(`WebSocket 地址: ws://localhost:${PORT}/camera`);
  console.log(`帧尺寸: ${FRAME_WIDTH}x${FRAME_HEIGHT}`);
  console.log(`初始目标帧率: ${targetFPS} FPS`);
  console.log('');
  console.log('控制接口:');
  console.log('  POST /set-fps  { "fps": 30 }  - 调整发送帧率');
  console.log('  GET  /health                  - 服务状态');
  console.log('');
  console.log('测试步骤:');
  console.log('  1. 启动 Python 服务: ./start-python.sh');
  console.log('  2. 启动本服务:   npm run stress-test');
  console.log('  3. 启动 Node.js:  ./start-node.sh');
  console.log('  4. 观察日志，验证在高帧率下是否稳定运行');
  console.log('  5. 逐步提高帧率 (POST /set-fps) 直到极限');
  console.log('='.repeat(60));
  console.log('等待客户端连接...');
});
