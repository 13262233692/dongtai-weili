import axios from 'axios';
import { EventEmitter } from 'events';
import { config } from '../config/index.js';

export class StiffnessService extends EventEmitter {
  constructor() {
    super();
    this.client = axios.create({
      baseURL: config.pythonApiUrl,
      timeout: config.processingTimeout * 3,
      headers: {
        'Content-Type': 'application/octet-stream',
      },
      maxBodyLength: Infinity,
      maxContentLength: Infinity,
    });

    this.cachedResult = null;
    this.cacheTimestamp = 0;
    this.cacheTTL = 500;
    this.isComputing = false;
    this.lastFrameData = null;
    this.lastFrameId = 0;
    this.lastFrameTimestamp = 0;
    this.computeCount = 0;
  }

  updateLatestFrame(frame) {
    this.lastFrameData = frame.data;
    this.lastFrameId = frame.id;
    this.lastFrameTimestamp = frame.timestamp;
  }

  async getStiffness(options = {}) {
    const {
      forceRefresh = false,
      gridResolution = 64,
      zRangeUm = 20.0,
    } = options;

    const now = Date.now();
    const cacheAge = now - this.cacheTimestamp;

    if (
      !forceRefresh &&
      this.cachedResult &&
      cacheAge < this.cacheTTL
    ) {
      return {
        ...this.cachedResult,
        fromCache: true,
        cacheAgeMs: cacheAge,
      };
    }

    if (this.isComputing) {
      if (this.cachedResult) {
        return {
          ...this.cachedResult,
          fromCache: true,
          cacheAgeMs: cacheAge,
          computing: true,
        };
      }

      return {
        success: false,
        error: 'Stiffness computation in progress, no cached data available',
        computing: true,
      };
    }

    if (!this.lastFrameData) {
      return {
        success: false,
        error: 'No frame data available yet',
      };
    }

    return this._computeStiffness(gridResolution, zRangeUm);
  }

  async _computeStiffness(gridResolution, zRangeUm) {
    this.isComputing = true;

    try {
      const response = await this.client.post('/stiffness', this.lastFrameData, {
        headers: {
          'X-Frame-Id': this.lastFrameId.toString(),
          'X-Frame-Timestamp': this.lastFrameTimestamp.toString(),
          'Content-Type': 'application/octet-stream',
        },
        responseType: 'json',
      });

      const result = response.data;

      if (result.success) {
        this.cachedResult = result;
        this.cacheTimestamp = Date.now();
        this.computeCount++;

        this.emit('stiffnessUpdated', {
          frameId: this.lastFrameId,
          computeCount: this.computeCount,
          particleCount: result.detected_particles || 0,
          stiffnessKxx: result.stiffness_xy?.kxx_center,
          stiffnessKyy: result.stiffness_xy?.kyy_center,
          stiffnessKz: result.stiffness_z?.kz_center,
        });

        if (this.computeCount % 10 === 0) {
          console.log(
            `[StiffnessService] 已完成 ${this.computeCount} 次刚度计算, ` +
            `粒子数: ${result.detected_particles || 0}`
          );
        }
      }

      return {
        ...result,
        fromCache: false,
      };

    } catch (error) {
      console.error(
        `[StiffnessService] 刚度计算失败: ${error.message}`
      );

      if (this.cachedResult) {
        return {
          ...this.cachedResult,
          fromCache: true,
          error: error.message,
        };
      }

      return {
        success: false,
        error: error.message,
      };
    } finally {
      this.isComputing = false;
    }
  }

  formatForThreeJS(stiffnessData) {
    if (!stiffnessData || !stiffnessData.success) {
      return {
        vertices: [],
        normals: [],
        colors: [],
        indices: [],
        metadata: {
          error: stiffnessData?.error || 'No data available',
        },
      };
    }

    const surface = stiffnessData.surface || [];
    const normals = stiffnessData.normals || [];
    const colors = stiffnessData.colors || [];

    const vertices = new Float32Array(surface.length * 3);
    const normalArray = new Float32Array(normals.length * 3);
    const colorArray = new Float32Array(colors.length * 4);
    const indices = [];

    for (let i = 0; i < surface.length; i++) {
      const p = surface[i];
      vertices[i * 3] = p[0];
      vertices[i * 3 + 1] = p[1];
      vertices[i * 3 + 2] = p[2];
    }

    for (let i = 0; i < normals.length; i++) {
      const n = normals[i];
      normalArray[i * 3] = n[0];
      normalArray[i * 3 + 1] = n[1];
      normalArray[i * 3 + 2] = n[2];
    }

    for (let i = 0; i < colors.length; i++) {
      const c = colors[i];
      colorArray[i * 4] = c[0];
      colorArray[i * 4 + 1] = c[1];
      colorArray[i * 4 + 2] = c[2];
      colorArray[i * 4 + 3] = c[3] !== undefined ? c[3] : 1.0;
    }

    const grid = stiffnessData.grid || {};
    const physics = stiffnessData.physics || {};
    const stiffnessXY = stiffnessData.stiffness_xy || {};
    const stiffnessZ = stiffnessData.stiffness_z || {};

    return {
      vertices: Array.from(vertices),
      normals: Array.from(normalArray),
      colors: Array.from(colorArray),
      vertexCount: surface.length,
      grid: {
        x: grid.x || [],
        y: grid.y || [],
        z: grid.z || [],
        resolution: grid.resolution || 0,
        xRangeUm: grid.x_range_um || 0,
        yRangeUm: grid.y_range_um || 0,
        zRangeUm: grid.z_range_um || 0,
      },
      physics: {
        beamWaistUm: physics.beam_waist_um || 1.0,
        wavelengthUm: physics.wavelength_um || 0.6328,
        trapPowerMw: physics.trap_power_mw || 100,
        nMedium: physics.n_medium || 1.33,
        particleRadiusUm: physics.particle_radius_um || 0.5,
        rayleighRangeUm: physics.rayleigh_range_um || 0,
      },
      stiffness: {
        kxx: stiffnessXY.kxx_center || 0,
        kyy: stiffnessXY.kyy_center || 0,
        kxy: stiffnessXY.kxy_center || 0,
        kz: stiffnessZ.kz_center || 0,
        principalKx: stiffnessXY.principal_kx || 0,
        principalKy: stiffnessXY.principal_ky || 0,
        principalAngleRad: stiffnessXY.principal_angle_rad || 0,
        eigenvalues: stiffnessXY.eigenvalues || [0, 0],
        unit: stiffnessXY.unit || 'pN/um',
      },
      kzProfile: {
        kz: stiffnessZ.kz_profile || [],
        zAxisUm: stiffnessZ.z_axis_um || [],
      },
      potentialCenterSlice: stiffnessData.potential_energy_center_slice || [],
      detectedParticles: stiffnessData.detected_particles || 0,
      particles: stiffnessData.particles || [],
      metadata: {
        frameId: stiffnessData.frame_id,
        frameTimestamp: stiffnessData.frame_timestamp,
        fromCache: stiffnessData.fromCache || false,
        computeCount: this.computeCount,
      },
    };
  }

  getStats() {
    return {
      computeCount: this.computeCount,
      isComputing: this.isComputing,
      hasCachedResult: !!this.cachedResult,
      cacheAgeMs: Date.now() - this.cacheTimestamp,
      cacheTTL: this.cacheTTL,
      lastFrameId: this.lastFrameId,
    };
  }

  setCacheTTL(ttlMs) {
    this.cacheTTL = Math.max(100, ttlMs);
    console.log(`[StiffnessService] 缓存 TTL 设置为 ${this.cacheTTL}ms`);
  }

  clearCache() {
    this.cachedResult = null;
    this.cacheTimestamp = 0;
  }
}
