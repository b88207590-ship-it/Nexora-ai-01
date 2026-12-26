const os = require('node:os');
const WebSocket = require('ws');
const { desktopCapturer } = require('electron');
const { executeValidatedStep } = require('./actionExecutor');

class SkyBridgeClient {
  constructor({ serverWsUrl, deviceToken, onStatus }) {
    this.serverWsUrl = serverWsUrl;
    this.deviceToken = deviceToken;
    this.onStatus = onStatus;
    this.ws = null;
    this.sessionActive = false;
    this.previewEnabled = true;
    this.frameTimer = null;
    this.stopped = false;
    this.reconnectMs = 1500;
  }

  connect() {
    if (this.stopped) return;
    this.onStatus?.('Connecting to NEXORA SKY…');
    const url = new URL(this.serverWsUrl);
    url.searchParams.set('token', this.deviceToken);
    url.searchParams.set('role', 'desktop');
    url.searchParams.set('os', `${os.platform()} ${os.release()}`);
    url.searchParams.set('version', '1.1.0');

    this.ws = new WebSocket(url.toString());

    this.ws.on('open', () => {
      this.reconnectMs = 1500;
      this.onStatus?.('Connected · Waiting for Start Session');
    });

    this.ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type === 'settings_update' && msg.settings) {
        this.previewEnabled = msg.settings.liveScreenUnderstanding !== false;
        if (!this.previewEnabled) this.stopFrameLoop();
        else if (this.sessionActive) this.startFrameLoop();
      } else if (msg.type === 'session_start' || msg.type === 'session_resume') {
        this.sessionActive = true;
        if (this.previewEnabled) this.startFrameLoop();
        this.onStatus?.('Session active · Ready for desktop commands');
      } else if (msg.type === 'session_pause') {
        this.sessionActive = false;
        this.stopFrameLoop();
        this.onStatus?.('Session paused');
      } else if (msg.type === 'session_stop' || msg.type === 'emergency_stop') {
        this.sessionActive = false;
        this.stopFrameLoop();
        this.onStatus?.(msg.type === 'emergency_stop' ? 'Emergency Stop triggered' : 'Session stopped');
      } else if (msg.type === 'execute_action' && this.sessionActive) {
        try {
          const result = await executeValidatedStep(msg.step, (cursorPayload) => {
            this.send({ type: 'cursor', ...cursorPayload });
          });
          this.send({
            type: 'action_result',
            taskId: msg.taskId,
            stepId: msg.step.id,
            ok: true,
            message: typeof result === 'string' ? result : result.message,
            activeApp: typeof result === 'object' ? result.activeApp : undefined,
            activeUrl: typeof result === 'object' ? result.activeUrl : undefined,
          });
        } catch (err) {
          this.send({
            type: 'action_result',
            taskId: msg.taskId,
            stepId: msg.step.id,
            ok: false,
            message: err instanceof Error ? err.message : 'Action failed',
          });
        }
      }
    });

    this.ws.on('close', () => {
      this.sessionActive = false;
      this.stopFrameLoop();
      this.onStatus?.('Disconnected · Reconnecting…');
      if (!this.stopped) {
        setTimeout(() => this.connect(), this.reconnectMs);
        this.reconnectMs = Math.min(15000, this.reconnectMs * 1.6);
      }
    });

    this.ws.on('error', () => {
      // Handled by close retry
    });
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
    }
  }

  startFrameLoop() {
    this.stopFrameLoop();
    // Ephemeral screen frames sent strictly in memory during an active session (1 frame / 1.2s JPEG)
    this.frameTimer = setInterval(async () => {
      if (!this.sessionActive || !this.previewEnabled || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      try {
        const sources = await desktopCapturer.getSources({
          types: ['screen'],
          thumbnailSize: { width: 1280, height: 720 },
        });
        const primary = sources[0];
        if (!primary) return;
        const jpegBuffer = primary.thumbnail.toJPEG(64);
        this.send({
          type: 'frame',
          mimeType: 'image/jpeg',
          data: jpegBuffer.toString('base64'),
        });
      } catch {
        // Screen permission revoked or display asleep
      }
    }, 1200);
  }

  stopFrameLoop() {
    if (this.frameTimer) {
      clearInterval(this.frameTimer);
      this.frameTimer = null;
    }
  }

  emergencyStop() {
    this.sessionActive = false;
    this.stopFrameLoop();
    this.send({ type: 'manual_input' });
    this.onStatus?.('Stopped by local emergency shortcut');
  }

  close() {
    this.stopped = true;
    this.stopFrameLoop();
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // Ignore
      }
    }
  }
}

module.exports = { SkyBridgeClient };
