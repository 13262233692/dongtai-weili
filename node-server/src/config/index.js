import dotenv from 'dotenv';

dotenv.config();

export const config = {
  port: parseInt(process.env.PORT || '3000', 10),
  cameraWsUrl: process.env.CAMERA_WS_URL || 'ws://localhost:8080/camera',
  pythonApiUrl: process.env.PYTHON_API_URL || 'http://localhost:8000',
  hardware: {
    serialPort: process.env.HARDWARE_SERIAL_PORT || '/dev/ttyUSB0',
    baudRate: parseInt(process.env.HARDWARE_BAUD_RATE || '115200', 10),
  },
  frameQueueSize: parseInt(process.env.FRAME_QUEUE_SIZE || '60', 10),
  processingTimeout: parseInt(process.env.PROCESSING_TIMEOUT || '5000', 10),
  backpressure: {
    enabled: process.env.BACKPRESSURE_ENABLED !== 'false',
    threshold: parseFloat(process.env.BACKPRESSURE_THRESHOLD || '0.8'),
    dropStrategy: process.env.BACKPRESSURE_DROP_STRATEGY || 'oldest',
    adaptiveBatching: process.env.ADAPTIVE_BATCHING !== 'false',
    minBatchSize: parseInt(process.env.MIN_BATCH_SIZE || '1', 10),
    maxBatchSize: parseInt(process.env.MAX_BATCH_SIZE || '8', 10),
  },
};
