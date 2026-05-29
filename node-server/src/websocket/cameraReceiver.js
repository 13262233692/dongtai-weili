import WebSocket from 'ws';
import { EventEmitter } from 'events';
import { config } from '../config/index.js';

export class CameraReceiver extends EventEmitter {
  constructor() {
    super();
    this.ws = null;
    this.isConnected = false;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = 10;
    this.reconnectDelay = 2000;
    this.frameCount = 0;
    this.skippedFrameCount = 0;

    this.paused = false;
    this.skipRate = 0;
    this.skipCounter = 0;
    this.downstreamBackpressure = 0;

    this.maxBufferSize = 10 * 1024 * 1024;
    this.bufferMonitorInterval = null;
    this.lastFrameTime = 0;
    this.frameRate = 0;
    this.effectiveFrameRate = 0;

    this.stats = {
      receivedFrames: 0,
      processedFrames: 0,
      skippedFrames: 0,
      droppedFrames: 0,
      reconnects: 0,
      last100Latencies: [],
    };
  }

  connect() {
    console.log(`[CameraReceiver] 连接到相机: ${config.cameraWsUrl}`);

    try {
      this.ws = new WebSocket(config.cameraWsUrl, {
        perMessageDeflate: false,
        maxPayload: 50 * 1024 * 1024,
      });
    } catch (error) {
      console.error('[CameraReceiver] WebSocket 创建失败:', error.message);
      this.scheduleReconnect();
      return;
    }

    this.ws.on('open', () => {
      this.isConnected = true;
      this.reconnectAttempts = 0;
      console.log('[CameraReceiver] 已连接到实验相机');
      this.emit('connected');
      this._startBufferMonitor();
    });

    this.ws.on('message', (data) => {
      this.frameCount++;
      this.stats.receivedFrames++;

      const now = Date.now();
      if (this.lastFrameTime > 0) {
        const instantRate = 1000 / (now - this.lastFrameTime);
        this.frameRate = this.frameRate * 0.9 + instantRate * 0.1;
      }
      this.lastFrameTime = now;

      if (this.paused) {
        this.stats.droppedFrames++;
        if (this.stats.droppedFrames % 100 === 0) {
          console.warn(
            `[CameraReceiver] 接收已暂停, 丢弃 ${this.stats.droppedFrames} 帧`
          );
        }
        return;
      }

      if (this.skipRate > 0) {
        this.skipCounter += this.skipRate;
        if (this.skipCounter < 1.0) {
          this.skippedFrameCount++;
          this.stats.skippedFrames++;
          return;
        }
        this.skipCounter -= 1.0;
      }

      if (this.downstreamBackpressure > 0) {
        const dropProbability = Math.min(0.9, this.downstreamBackpressure * 0.5);
        if (Math.random() < dropProbability) {
          this.stats.droppedFrames++;
          return;
        }
      }

      const frameId = this.frameCount;
      const timestamp = now;

      const frame = {
        id: frameId,
        timestamp,
        data: Buffer.isBuffer(data) ? data : Buffer.from(data),
        metadata: {
          receivedAt: timestamp,
          frameRate: this.frameRate,
        },
      };

      this.stats.processedFrames++;
      this.effectiveFrameRate = this.effectiveFrameRate * 0.9 +
                               (1000 / Math.max(1, now - (this.lastProcessedTime || now))) * 0.1;
      this.lastProcessedTime = now;

      if (this.frameCount % 60 === 0) {
        const total = this.stats.processedFrames + this.stats.skippedFrames + this.stats.droppedFrames;
        const effectiveRate = total > 0 ? (this.stats.processedFrames / total * 100) : 100;
        console.log(
          `[CameraReceiver] 已接收 ${this.frameCount} 帧 | ` +
          `输入: ${this.frameRate.toFixed(1)} FPS | ` +
          `输出: ${this.effectiveFrameRate.toFixed(1)} FPS | ` +
          `有效率: ${effectiveRate.toFixed(1)}%`
        );
      }

      this.emit('frame', frame);
    });

    this.ws.on('error', (error) => {
      console.error('[CameraReceiver] 连接错误:', error.message);
      this.emit('error', error);
      this._stopBufferMonitor();
    });

    this.ws.on('close', (code, reason) => {
      this.isConnected = false;
      this._stopBufferMonitor();

      if (code === 1006) {
        console.error(
          `[CameraReceiver] 连接异常关闭 (1006) - ` +
          `可能原因: 缓冲满载、网络中断或对端崩溃`
        );
        this.emit('abnormalClosure', { code, reason, frameCount: this.frameCount });
      } else {
        console.log(`[CameraReceiver] 连接关闭 (code=${code}, reason=${reason})`);
      }

      this.emit('disconnected', { code, reason });
      this.scheduleReconnect();
    });
  }

  scheduleReconnect() {
    this.stats.reconnects++;

    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      console.error('[CameraReceiver] 达到最大重连次数，停止重连');
      this.emit('maxReconnectAttemptsReached');
      return;
    }

    this.reconnectAttempts++;
    const delay = this.reconnectDelay * Math.min(this.reconnectAttempts, 5);

    console.log(
      `[CameraReceiver] ${delay}ms 后尝试重连 (${this.reconnectAttempts}/${this.maxReconnectAttempts})`
    );

    setTimeout(() => {
      if (!this.isConnected) {
        this.connect();
      }
    }, delay);
  }

  pause() {
    if (!this.paused) {
      this.paused = true;
      console.log('[CameraReceiver] 帧接收已暂停');
      this.emit('paused');
    }
  }

  resume() {
    if (this.paused) {
      this.paused = false;
      console.log('[CameraReceiver] 帧接收已恢复');
      this.emit('resumed');
    }
  }

  setSkipRate(rate) {
    this.skipRate = Math.max(0, Math.min(10, rate));
    console.log(
      `[CameraReceiver] 帧跳过率设置为: ${this.skipRate.toFixed(2)} ` +
      `(每 ${1 / (1 - Math.min(0.9, rate / (rate + 1))).toFixed(1)} 帧处理 1 帧)`
    );
    this.emit('skipRateChanged', this.skipRate);
  }

  setBackpressureLevel(level) {
    const clampedLevel = Math.max(0, Math.min(1, level));
    if (Math.abs(clampedLevel - this.downstreamBackpressure) > 0.1) {
      this.downstreamBackpressure = clampedLevel;
      console.log(
        `[CameraReceiver] 下游背压级别: ${(this.downstreamBackpressure * 100).toFixed(0)}%`
      );

      if (this.downstreamBackpressure > 0.8) {
        this.setSkipRate(Math.min(2, this.downstreamBackpressure * 3));
      } else if (this.downstreamBackpressure > 0.5) {
        this.setSkipRate(this.downstreamBackpressure);
      } else if (this.downstreamBackpressure < 0.2 && this.skipRate > 0) {
        this.setSkipRate(0);
      }
    }
  }

  getStatus() {
    const total = this.stats.processedFrames + this.stats.skippedFrames + this.stats.droppedFrames;
    return {
      connected: this.isConnected,
      paused: this.paused,
      frameCount: this.frameCount,
      frameRate: this.frameRate,
      effectiveFrameRate: this.effectiveFrameRate,
      skipRate: this.skipRate,
      backpressureLevel: this.downstreamBackpressure,
      bufferSize: this.ws ? this.ws.bufferedAmount : 0,
      stats: {
        ...this.stats,
        effectiveRate: total > 0 ? this.stats.processedFrames / total * 100 : 100,
      },
    };
  }

  _startBufferMonitor() {
    this._stopBufferMonitor();
    this.bufferMonitorInterval = setInterval(() => {
      if (this.ws && this.isConnected) {
        const bufferSize = this.ws.bufferedAmount;

        if (bufferSize > this.maxBufferSize * 0.8) {
          console.warn(
            `[CameraReceiver] WebSocket 缓冲接近满载: ${(bufferSize / 1024 / 1024).toFixed(2)}MB, ` +
            `启用背压控制`
          );
          this.setBackpressureLevel(Math.min(1, bufferSize / this.maxBufferSize));
        } else if (bufferSize < this.maxBufferSize * 0.3 && this.downstreamBackpressure > 0.3) {
          this.setBackpressureLevel(bufferSize / this.maxBufferSize);
        }

        if (bufferSize > this.maxBufferSize) {
          console.error(
            `[CameraReceiver] WebSocket 缓冲溢出 (${(bufferSize / 1024 / 1024).toFixed(2)}MB), ` +
            `即将可能发生 1006 断开`
          );
          this.emit('bufferOverflow', { bufferSize, maxSize: this.maxBufferSize });
          this.pause();
          setTimeout(() => this.resume(), 500);
        }
      }
    }, 100);
  }

  _stopBufferMonitor() {
    if (this.bufferMonitorInterval) {
      clearInterval(this.bufferMonitorInterval);
      this.bufferMonitorInterval = null;
    }
  }

  disconnect() {
    this._stopBufferMonitor();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.isConnected = false;
  }
}
