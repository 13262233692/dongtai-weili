import axios from 'axios';
import { EventEmitter } from 'events';
import { config } from '../config/index.js';

export class FrameForwarder extends EventEmitter {
  constructor() {
    super();
    this.frameQueue = [];
    this.isProcessing = false;
    this.processedCount = 0;
    this.failedCount = 0;
    this.droppedCount = 0;
    this.consecutiveErrors = 0;

    this.currentLoad = 0;
    this.recommendedRate = 1.0;
    this.avgLatency = 0;
    this.pendingRequests = 0;
    this.maxConcurrentRequests = 8;

    this.backpressure = config.backpressure;
    this.sendInterval = 0;
    this.lastSendTime = 0;
    this.frameSkipCounter = 0;

    this.latencyHistory = [];
    this.maxLatencyHistory = 50;

    this.client = axios.create({
      baseURL: config.pythonApiUrl,
      timeout: config.processingTimeout,
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
      maxRedirects: 0,
    });

    this.client.interceptors.response.use(
      (response) => {
        this._updateLoadMetrics(response);
        return response;
      },
      (error) => {
        if (error.response) {
          this._updateLoadMetrics(error.response);
        }
        return Promise.reject(error);
      }
    );
  }

  async enqueueFrame(frame) {
    const queueSize = this.frameQueue.length + this.pendingRequests;
    const maxTotal = config.frameQueueSize + this.maxConcurrentRequests;

    if (this.backpressure.enabled) {
      const loadFactor = Math.max(this.currentLoad, queueSize / maxTotal);

      if (loadFactor > this.backpressure.threshold) {
        this._dropFrame(frame, loadFactor);
        return;
      }

      if (this.recommendedRate < 1.0) {
        this.frameSkipCounter += this.recommendedRate;
        if (this.frameSkipCounter < 1.0) {
          this._dropFrame(frame, -1);
          return;
        }
        this.frameSkipCounter -= 1.0;
      }
    }

    if (queueSize >= maxTotal) {
      this._dropFrame(frame, queueSize / maxTotal);
      return;
    }

    this.frameQueue.push(frame);
    this._processQueue();
  }

  _dropFrame(frame, loadFactor) {
    this.droppedCount++;
    const reason = loadFactor === -1 ? 'rate_limit' :
                   loadFactor > 0.95 ? 'queue_full' : 'backpressure';

    if (this.droppedCount % 30 === 0 || this.droppedCount < 10) {
      console.warn(
        `[FrameForwarder] 丢弃帧 #${frame.id}, ` +
        `原因: ${reason}, ` +
        `负载: ${(loadFactor * 100).toFixed(0)}%, ` +
        `已丢弃: ${this.droppedCount}`
      );
    }

    this.emit('frameDropped', {
      frameId: frame.id,
      reason,
      loadFactor,
      droppedCount: this.droppedCount,
    });
  }

  async _processQueue() {
    if (this.isProcessing) {
      return;
    }

    this.isProcessing = true;

    try {
      while (this.frameQueue.length > 0 && this.pendingRequests < this.maxConcurrentRequests) {
        if (this.backpressure.enabled && this.recommendedRate < 0.1) {
          await new Promise(resolve => setTimeout(resolve, 50));
          continue;
        }

        const frame = this.frameQueue.shift();
        this._sendFrameAsync(frame);

        if (this.sendInterval > 0) {
          const now = Date.now();
          const elapsed = now - this.lastSendTime;
          if (elapsed < this.sendInterval) {
            await new Promise(resolve =>
              setTimeout(resolve, this.sendInterval - elapsed)
            );
          }
          this.lastSendTime = Date.now();
        }
      }
    } finally {
      this.isProcessing = false;
    }

    if (this.frameQueue.length > 0 && this.pendingRequests < this.maxConcurrentRequests) {
      setImmediate(() => this._processQueue());
    }
  }

  async _sendFrameAsync(frame) {
    this.pendingRequests++;

    try {
      const result = await this.sendFrameToPython(frame);
      this.consecutiveErrors = 0;
      this.processedCount++;

      this.emit('result', {
        frameId: frame.id,
        frameTimestamp: frame.timestamp,
        result,
        processedAt: Date.now(),
        latency: Date.now() - frame.timestamp,
      });

      if (this.processedCount % 60 === 0) {
        const dropRate = this.droppedCount / (this.processedCount + this.droppedCount) * 100;
        console.log(
          `[FrameForwarder] 已处理 ${this.processedCount} 帧 | ` +
          `失败 ${this.failedCount} | ` +
          `丢弃 ${this.droppedCount} (${dropRate.toFixed(1)}%) | ` +
          `负载 ${(this.currentLoad * 100).toFixed(0)}% | ` +
          `速率 ${this.recommendedRate.toFixed(2)}x`
        );
      }
    } catch (error) {
      this.consecutiveErrors++;
      this.failedCount++;

      if (error.response && error.response.status === 503) {
        this.currentLoad = 1.0;
        this.recommendedRate = Math.max(0.1, this.recommendedRate * 0.5);
        console.warn(
          `[FrameForwarder] Python 服务过载 (503), ` +
          `降低发送速率到 ${this.recommendedRate.toFixed(2)}x`
        );
      }

      if (this.consecutiveErrors >= 5) {
        console.error(
          `[FrameForwarder] 连续错误 ${this.consecutiveErrors} 次, ` +
          `暂停处理 100ms`
        );
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      this.emit('error', {
        frameId: frame.id,
        error: error.message,
        statusCode: error.response ? error.response.status : null,
      });
    } finally {
      this.pendingRequests--;

      if (this.frameQueue.length > 0 && !this.isProcessing) {
        setImmediate(() => this._processQueue());
      }
    }
  }

  async sendFrameToPython(frame) {
    const response = await this.client.post('/process', frame.data, {
      headers: {
        'X-Frame-Id': frame.id.toString(),
        'X-Frame-Timestamp': frame.timestamp.toString(),
      },
      responseType: 'json',
    });

    return response.data;
  }

  _updateLoadMetrics(response) {
    try {
      const load = parseFloat(response.headers['x-server-load']);
      const rate = parseFloat(response.headers['x-recommended-rate']);
      const latency = parseFloat(response.headers['x-processing-time']);

      if (!isNaN(load) && load >= 0 && load <= 1) {
        this.currentLoad = this.currentLoad * 0.7 + load * 0.3;
      }

      if (!isNaN(rate) && rate > 0 && rate <= 1) {
        this.recommendedRate = this.recommendedRate * 0.8 + rate * 0.2;
      }

      if (!isNaN(latency) && latency > 0) {
        this.latencyHistory.push(latency);
        if (this.latencyHistory.length > this.maxLatencyHistory) {
          this.latencyHistory.shift();
        }
        this.avgLatency = this.latencyHistory.reduce((a, b) => a + b, 0) /
                         this.latencyHistory.length;

        if (this.avgLatency > 500) {
          this.recommendedRate = Math.max(0.2, this.recommendedRate * 0.95);
        }
      }

      const pending = parseInt(response.headers['x-pending-tasks']);
      if (!isNaN(pending) && pending >= 0) {
        if (pending > 24) {
          this.maxConcurrentRequests = Math.max(2, this.maxConcurrentRequests - 1);
        } else if (pending < 8 && this.avgLatency < 100) {
          this.maxConcurrentRequests = Math.min(16, this.maxConcurrentRequests + 1);
        }
      }
    } catch (e) {
    }
  }

  async checkPythonHealth() {
    try {
      const response = await this.client.get('/health');
      return response.data;
    } catch (error) {
      console.error('[FrameForwarder] Python 服务健康检查失败:', error.message);
      return null;
    }
  }

  async getLoadStatus() {
    try {
      const response = await this.client.get('/load');
      return response.data;
    } catch (error) {
      return null;
    }
  }

  getStats() {
    const dropRate = this.processedCount + this.droppedCount > 0
      ? this.droppedCount / (this.processedCount + this.droppedCount) * 100
      : 0;

    return {
      queueSize: this.frameQueue.length,
      maxQueueSize: config.frameQueueSize,
      pendingRequests: this.pendingRequests,
      maxConcurrentRequests: this.maxConcurrentRequests,
      processedCount: this.processedCount,
      failedCount: this.failedCount,
      droppedCount: this.droppedCount,
      dropRatePercent: dropRate,
      currentLoad: this.currentLoad,
      recommendedRate: this.recommendedRate,
      avgLatencyMs: this.avgLatency,
      consecutiveErrors: this.consecutiveErrors,
      backpressureEnabled: this.backpressure.enabled,
      isProcessing: this.isProcessing,
    };
  }

  setBackpressureEnabled(enabled) {
    this.backpressure.enabled = enabled;
    console.log(`[FrameForwarder] 背压控制: ${enabled ? '开启' : '关闭'}`);
  }

  clearQueue() {
    const cleared = this.frameQueue.length;
    this.frameQueue = [];
    this.droppedCount += cleared;
    console.log(`[FrameForwarder] 已清空队列，丢弃 ${cleared} 帧`);
    return cleared;
  }
}
