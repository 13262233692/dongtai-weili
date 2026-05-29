import { EventEmitter } from 'events';
import { SerialPort } from 'serialport';
import { config } from '../config/index.js';

export class HardwareOutput extends EventEmitter {
  constructor() {
    super();
    this.port = null;
    this.isConnected = false;
    this.outputCount = 0;
  }

  async connect() {
    if (this.isConnected) {
      return;
    }

    try {
      this.port = new SerialPort({
        path: config.hardware.serialPort,
        baudRate: config.hardware.baudRate,
        autoOpen: false,
      });

      this.port.on('open', () => {
        this.isConnected = true;
        console.log('[HardwareOutput] 已连接到硬件设备');
        this.emit('connected');
      });

      this.port.on('error', (error) => {
        console.error('[HardwareOutput] 串口错误:', error.message);
        this.emit('error', error);
      });

      this.port.on('close', () => {
        this.isConnected = false;
        console.log('[HardwareOutput] 硬件连接已关闭');
        this.emit('disconnected');
      });

      await new Promise((resolve, reject) => {
        this.port.open((error) => {
          if (error) reject(error);
          else resolve();
        });
      });
    } catch (error) {
      console.warn(
        '[HardwareOutput] 无法连接硬件设备，将使用模拟模式:',
        error.message
      );
      this.isConnected = false;
      this.port = null;
    }
  }

  async sendHologramPhase(hologramData) {
    this.outputCount++;

    const payload = this.formatPayload(hologramData);

    if (this.isConnected && this.port) {
      try {
        await this.writeToSerial(payload);
      } catch (error) {
        console.error(
          '[HardwareOutput] 写入硬件失败，切换到模拟模式:',
          error.message
        );
        this.isConnected = false;
        this.simulateOutput(hologramData);
      }
    } else {
      this.simulateOutput(hologramData);
    }

    this.emit('output', {
      frameId: hologramData.frameId,
      outputCount: this.outputCount,
      timestamp: Date.now(),
      payloadSize: payload.length,
    });

    if (this.outputCount % 30 === 0) {
      console.log(
        `[HardwareOutput] 已输出 ${this.outputCount} 个全息相位图 (${
          this.isConnected ? '硬件模式' : '模拟模式'
        })`
      );
    }
  }

  formatPayload(hologramData) {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(hologramData.frameId || 0, 0);
    header.writeUInt32BE(hologramData.timestamp || Date.now(), 4);

    let phaseData;
    if (hologramData.phase_map && typeof hologramData.phase_map === 'string') {
      phaseData = Buffer.from(hologramData.phase_map, 'base64');
    } else if (hologramData.phase_map instanceof Buffer) {
      phaseData = hologramData.phase_map;
    } else if (Array.isArray(hologramData.phase_map)) {
      phaseData = Buffer.from(new Float32Array(hologramData.phase_map).buffer);
    } else {
      phaseData = Buffer.alloc(0);
    }

    const metadata = Buffer.from(
      JSON.stringify({
        detected_particles: hologramData.detected_particles || 0,
        particle_positions: hologramData.particle_positions || [],
      })
    );

    const metadataLength = Buffer.alloc(4);
    metadataLength.writeUInt32BE(metadata.length, 0);

    return Buffer.concat([
      Buffer.from('HOLO'),
      header,
      metadataLength,
      metadata,
      phaseData,
    ]);
  }

  async writeToSerial(data) {
    return new Promise((resolve, reject) => {
      this.port.write(data, (error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  }

  simulateOutput(hologramData) {
    if (this.outputCount % 60 === 0) {
      console.log(
        `[HardwareOutput][模拟] 帧 #${hologramData.frameId || 'N/A'}, ` +
          `检测到 ${hologramData.detected_particles || 0} 个微粒, ` +
          `相位图尺寸: ${
            hologramData.phase_map
              ? Buffer.from(hologramData.phase_map, 'base64').length
              : 0
          } bytes`
      );
    }
  }

  disconnect() {
    if (this.port && this.port.isOpen) {
      this.port.close();
    }
    this.isConnected = false;
  }
}
