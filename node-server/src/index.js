import express from 'express';
import { CameraReceiver } from './websocket/cameraReceiver.js';
import { FrameForwarder } from './services/frameForwarder.js';
import { HardwareOutput } from './services/hardwareOutput.js';
import { StiffnessService } from './services/stiffnessService.js';
import { config } from './config/index.js';

const app = express();

const cameraReceiver = new CameraReceiver();
const frameForwarder = new FrameForwarder();
const hardwareOutput = new HardwareOutput();
const stiffnessService = new StiffnessService();

app.use(express.json());

app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    camera: cameraReceiver.getStatus(),
    forwarder: frameForwarder.getStats(),
    hardware: {
      connected: hardwareOutput.isConnected,
      outputCount: hardwareOutput.outputCount,
    },
    stiffness: stiffnessService.getStats(),
  });
});

app.get('/stats', (req, res) => {
  res.json({
    camera: cameraReceiver.getStatus(),
    forwarder: frameForwarder.getStats(),
    hardware: {
      connected: hardwareOutput.isConnected,
      outputCount: hardwareOutput.outputCount,
    },
  });
});

app.post('/control/backpressure', (req, res) => {
  const { enabled, level, skipRate } = req.body;

  if (enabled !== undefined) {
    frameForwarder.setBackpressureEnabled(enabled);
  }

  if (level !== undefined) {
    cameraReceiver.setBackpressureLevel(level);
  }

  if (skipRate !== undefined) {
    cameraReceiver.setSkipRate(skipRate);
  }

  res.json({
    success: true,
    currentState: {
      backpressureEnabled: frameForwarder.backpressure.enabled,
      backpressureLevel: cameraReceiver.downstreamBackpressure,
      skipRate: cameraReceiver.skipRate,
      recommendedRate: frameForwarder.recommendedRate,
    },
  });
});

app.post('/control/clear-queue', (req, res) => {
  const cleared = frameForwarder.clearQueue();
  res.json({ success: true, clearedFrames: cleared });
});

app.post('/control/pause-camera', (req, res) => {
  cameraReceiver.pause();
  res.json({ success: true, paused: true });
});

app.post('/control/resume-camera', (req, res) => {
  cameraReceiver.resume();
  res.json({ success: true, paused: false });
});

app.get('/api/stiffness', async (req, res) => {
  try {
    const {
      force_refresh: forceRefresh,
      grid_resolution: gridResolution,
      z_range_um: zRangeUm,
    } = req.query;

    const result = await stiffnessService.getStiffness({
      forceRefresh: forceRefresh === 'true',
      gridResolution: gridResolution ? parseInt(gridResolution, 10) : 64,
      zRangeUm: zRangeUm ? parseFloat(zRangeUm) : 20.0,
    });

    const formatted = stiffnessService.formatForThreeJS(result);
    res.json(formatted);
  } catch (error) {
    res.status(500).json({
      error: 'Failed to compute stiffness',
      message: error.message,
    });
  }
});

app.get('/api/stiffness/raw', async (req, res) => {
  try {
    const result = await stiffnessService.getStiffness({
      forceRefresh: req.query.force_refresh === 'true',
      gridResolution: req.query.grid_resolution ? parseInt(req.query.grid_resolution, 10) : 64,
      zRangeUm: req.query.z_range_um ? parseFloat(req.query.z_range_um) : 20.0,
    });

    res.json(result);
  } catch (error) {
    res.status(500).json({
      error: 'Failed to compute stiffness',
      message: error.message,
    });
  }
});

app.get('/api/stiffness/physics', async (req, res) => {
  try {
    const result = await stiffnessService.getStiffness({});

    if (!result.success) {
      return res.status(503).json({
        error: result.error || 'No stiffness data available',
      });
    }

    const physics = result.physics || {};
    const stiffnessXY = result.stiffness_xy || {};
    const stiffnessZ = result.stiffness_z || {};

    res.json({
      beam: {
        waist_um: physics.beam_waist_um || 1.0,
        wavelength_um: physics.wavelength_um || 0.6328,
        power_mw: physics.trap_power_mw || 100.0,
        n_medium: physics.n_medium || 1.33,
        rayleigh_range_um: physics.rayleigh_range_um || 0,
      },
      particle: {
        radius_um: physics.particle_radius_um || 0.5,
      },
      stiffness: {
        kxx_pN_per_um: stiffnessXY.kxx_center || 0,
        kyy_pN_per_um: stiffnessXY.kyy_center || 0,
        kxy_pN_per_um: stiffnessXY.kxy_center || 0,
        kz_pN_per_um: stiffnessZ.kz_center || 0,
        principal_kx: stiffnessXY.principal_kx || 0,
        principal_ky: stiffnessXY.principal_ky || 0,
        principal_angle_rad: stiffnessXY.principal_angle_rad || 0,
        eigenvalues: stiffnessXY.eigenvalues || [0, 0],
      },
      kzProfile: {
        kz: stiffnessZ.kz_profile || [],
        z_um: stiffnessZ.z_axis_um || [],
      },
      detectedParticles: result.detected_particles || 0,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.get('/api/stiffness/stats', (req, res) => {
  res.json(stiffnessService.getStats());
});

app.post('/api/stiffness/config', (req, res) => {
  const { cacheTTL } = req.body;
  if (cacheTTL && cacheTTL >= 100) {
    stiffnessService.setCacheTTL(cacheTTL);
  }
  res.json({
    success: true,
    stats: stiffnessService.getStats(),
  });
});

app.post('/api/stiffness/clear-cache', (req, res) => {
  stiffnessService.clearCache();
  res.json({ success: true });
});

cameraReceiver.on('frame', (frame) => {
  frameForwarder.enqueueFrame(frame);
  stiffnessService.updateLatestFrame(frame);
});

cameraReceiver.on('abnormalClosure', (info) => {
  console.error(`[Main] WebSocket 异常断开: 帧 #${info.frameCount}, 原因: ${info.reason}`);
  console.error('[Main] 正在自动重连...');
  frameForwarder.clearQueue();
});

cameraReceiver.on('bufferOverflow', (info) => {
  console.error(
    `[Main] WebSocket 缓冲溢出: ${(info.bufferSize / 1024 / 1024).toFixed(2)}MB > ` +
    `${(info.maxSize / 1024 / 1024).toFixed(2)}MB`
  );
  frameForwarder.clearQueue();
});

frameForwarder.on('result', async (resultData) => {
  const hologramData = {
    frameId: resultData.frameId,
    timestamp: resultData.frameTimestamp,
    ...resultData.result,
  };

  await hardwareOutput.sendHologramPhase(hologramData);
});

frameForwarder.on('frameDropped', ({ frameId, reason, loadFactor }) => {
  if (reason === 'backpressure' || reason === 'queue_full') {
    const receiverLevel = Math.max(
      cameraReceiver.downstreamBackpressure,
      loadFactor * 0.8
    );
    cameraReceiver.setBackpressureLevel(receiverLevel);
  }

  if (reason === 'rate_limit') {
    const stats = frameForwarder.getStats();
    if (stats.dropRatePercent > 50) {
      console.warn(
        `[Main] 高丢弃率 (${stats.dropRatePercent.toFixed(1)}%), ` +
        `建议降低相机帧率或增加工作进程`
      );
    }
  }
});

frameForwarder.on('error', ({ frameId, error, statusCode }) => {
  console.log(`[Main] 帧 #${frameId} 处理错误: ${error}`);

  if (statusCode === 503) {
    cameraReceiver.setBackpressureLevel(0.9);
  }
});

setInterval(async () => {
  const forwarderStats = frameForwarder.getStats();

  if (forwarderStats.dropRatePercent > 30) {
    cameraReceiver.setBackpressureLevel(0.7);
  } else if (forwarderStats.dropRatePercent > 10) {
    cameraReceiver.setBackpressureLevel(0.4);
  } else if (forwarderStats.dropRatePercent < 1 && cameraReceiver.skipRate > 0) {
    cameraReceiver.setBackpressureLevel(Math.max(0, cameraReceiver.downstreamBackpressure - 0.1));
  }

  try {
    const pythonLoad = await frameForwarder.getLoadStatus();
    if (pythonLoad && pythonLoad.load_ratio > 0.9) {
      cameraReceiver.setBackpressureLevel(Math.max(0.8, cameraReceiver.downstreamBackpressure));
    }
  } catch (e) {
  }
}, 1000);

async function startSystem() {
  console.log('='.repeat(60));
  console.log('  动态微粒全息处理系统 - Node.js 服务 v2.0 (高并发版)');
  console.log('='.repeat(60));
  console.log(`服务端口: ${config.port}`);
  console.log(`相机地址: ${config.cameraWsUrl}`);
  console.log(`Python 服务: ${config.pythonApiUrl}`);
  console.log(`硬件端口: ${config.hardware.serialPort}`);
  console.log(`帧队列大小: ${config.frameQueueSize}`);
  console.log(`背压控制: ${config.backpressure.enabled ? '开启' : '关闭'}`);
  if (config.backpressure.enabled) {
    console.log(`背压阈值: ${(config.backpressure.threshold * 100).toFixed(0)}%`);
    console.log(`丢弃策略: ${config.backpressure.dropStrategy}`);
  }
  console.log('='.repeat(60));

  try {
    const pythonHealth = await frameForwarder.checkPythonHealth();
    if (pythonHealth) {
      console.log('[Main] Python 服务状态:');
      console.log(`  - 工作进程: ${pythonHealth.worker_processes}`);
      console.log(`  - 最大并发: ${pythonHealth.max_pending_tasks}`);
      console.log(`  - 当前负载: ${(pythonHealth.current_load * 100).toFixed(1)}%`);
      console.log(`  - 平均延迟: ${pythonHealth.avg_processing_time.toFixed(1)}ms`);
    } else {
      console.warn('[Main] Python 服务未连接，将在帧加入队列等待');
    }
  } catch (error) {
    console.warn('[Main] 检查 Python 服务失败:', error.message);
  }

  await hardwareOutput.connect();

  cameraReceiver.connect();

  app.listen(config.port, () => {
    console.log(`[Main] HTTP 服务运行在 http://localhost:${config.port}`);
    console.log('[Main] 系统启动完成，等待相机帧...');
    console.log('[Main] 控制接口:');
    console.log('  GET  /health                     - 系统健康状态');
    console.log('  GET  /stats                      - 详细统计');
    console.log('  POST /control/backpressure       - 调整背压参数');
    console.log('  POST /control/clear-queue        - 清空帧队列');
    console.log('  POST /control/pause-camera       - 暂停相机接收');
    console.log('  POST /control/resume-camera      - 恢复相机接收');
    console.log('');
    console.log('[Main] 三维势阱刚度可视化接口:');
    console.log('  GET  /api/stiffness              - Three.js 格式刚度面数据');
    console.log('  GET  /api/stiffness/raw          - 原始刚度计算结果');
    console.log('  GET  /api/stiffness/physics      - 物理参数与刚度矩阵');
    console.log('  GET  /api/stiffness/stats        - 刚度服务统计');
    console.log('  POST /api/stiffness/config       - 调整刚度服务配置');
    console.log('  POST /api/stiffness/clear-cache  - 清除刚度缓存');
  });
}

process.on('SIGINT', async () => {
  console.log('\n[Main] 收到关闭信号，正在关闭系统...');
  cameraReceiver.disconnect();
  hardwareOutput.disconnect();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  console.log('\n[Main] 收到终止信号，正在关闭系统...');
  cameraReceiver.disconnect();
  hardwareOutput.disconnect();
  process.exit(0);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('[Main] 未处理的 Promise 拒绝:', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[Main] 未捕获的异常:', error);
  console.error('[Main] 尝试恢复...');
  frameForwarder.clearQueue();
});

startSystem().catch((error) => {
  console.error('[Main] 系统启动失败:', error);
  process.exit(1);
});
