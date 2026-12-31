/**
 * Real MediaDevices, WebRTC-ready stream management, and capability detection
 * for the NEXORA AI Advanced Live Control Panel.
 * Zero simulation: every state reflects actual browser/hardware MediaStream tracks.
 */

export type CameraFacing = 'front' | 'back';
export type CameraMode = 'off' | 'front' | 'back' | 'dual';
export type PlatformKind = 'desktop' | 'android-native' | 'android-browser' | 'ios-browser';

export interface LivePlatformCapabilities {
  platform: PlatformKind;
  hasGetUserMedia: boolean;
  hasGetDisplayMedia: boolean;
  hasNativeAndroidScreenShare: boolean;
  canShareScreen: boolean;
  supportsSystemAudioHint: boolean;
  screenShareLimitationNote: string | null;
}

export interface VideoDeviceSummary {
  deviceId: string;
  label: string;
  facing: CameraFacing | 'unknown';
}

export interface CameraInventory {
  devices: VideoDeviceSummary[];
  hasFront: boolean;
  hasBack: boolean;
  canAttemptDual: boolean;
}

export interface NexoraAndroidScreenBridge {
  isSupported?: () => boolean;
  startScreenShare?: () => void;
  stopScreenShare?: () => void;
}

declare global {
  interface Window {
    NexoraAndroidScreenShare?: NexoraAndroidScreenBridge;
    __nexoraNativeScreenFrame?: (base64Jpeg: string) => void;
    __nexoraNativeScreenState?: (state: 'active' | 'stopped' | 'denied' | 'error', message?: string) => void;
  }
}

export function getNativeAndroidScreenBridge(): NexoraAndroidScreenBridge | null {
  if (typeof window === 'undefined') return null;
  const bridge = window.NexoraAndroidScreenShare;
  if (!bridge || typeof bridge.startScreenShare !== 'function') return null;
  if (typeof bridge.isSupported === 'function' && !bridge.isSupported()) return null;
  return bridge;
}

export function detectLivePlatformCapabilities(): LivePlatformCapabilities {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return {
      platform: 'desktop',
      hasGetUserMedia: false,
      hasGetDisplayMedia: false,
      hasNativeAndroidScreenShare: false,
      canShareScreen: false,
      supportsSystemAudioHint: false,
      screenShareLimitationNote: 'Live media devices require a browser environment.',
    };
  }

  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const isIos =
    /iPhone|iPad|iPod/i.test(ua) ||
    (navigator.platform === 'MacIntel' && (navigator.maxTouchPoints || 0) > 1);
  const nativeBridge = getNativeAndroidScreenBridge();
  const hasGetUserMedia = typeof navigator.mediaDevices?.getUserMedia === 'function';
  const hasGetDisplayMedia = typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  let platform: PlatformKind = 'desktop';
  if (nativeBridge) platform = 'android-native';
  else if (isAndroid) platform = 'android-browser';
  else if (isIos) platform = 'ios-browser';

  const canShareScreen = Boolean(nativeBridge) || hasGetDisplayMedia;
  const supportsSystemAudioHint = platform === 'desktop' && hasGetDisplayMedia;

  let screenShareLimitationNote: string | null = null;
  if (!canShareScreen) {
    if (platform === 'ios-browser') {
      screenShareLimitationNote =
        'iPhone and iPad browsers do not allow web screen sharing. Use your Back Camera to show your screen or desk instead.';
    } else if (platform === 'android-browser') {
      screenShareLimitationNote =
        'Mobile Android browsers do not expose screen capture directly. Use the NEXORA Android app (MediaProjection), Chrome Desktop, or your Back Camera instead.';
    } else {
      screenShareLimitationNote =
        'This browser does not support screen sharing. Open NEXORA AI in Chrome, Edge, or Firefox on desktop over HTTPS.';
    }
  }

  return {
    platform,
    hasGetUserMedia,
    hasGetDisplayMedia,
    hasNativeAndroidScreenShare: Boolean(nativeBridge),
    canShareScreen,
    supportsSystemAudioHint,
    screenShareLimitationNote,
  };
}

export function stopMediaStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.onended = null;
      track.onmute = null;
      track.onunmute = null;
      track.stop();
    } catch {
      // Ignore already-stopped tracks
    }
  }
}

export function mapMediaError(err: unknown, resource: 'microphone' | 'camera' | 'screen'): string {
  const name = err instanceof DOMException ? err.name : err instanceof Error ? err.name : '';
  const label = resource === 'microphone' ? 'Microphone' : resource === 'camera' ? 'Camera' : 'Screen sharing';

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    if (resource === 'screen') {
      return 'Screen sharing was cancelled or permission was denied.';
    }
    return `${label} permission was denied. Allow ${resource} access in your browser settings.`;
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return `No ${resource} was detected on this device.`;
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return `${label} is already in use by another app or tab.`;
  }
  if (name === 'OverconstrainedError') {
    return `The requested ${resource} mode is not available on this device.`;
  }
  if (name === 'SecurityError') {
    return `${label} requires HTTPS in a top-level browser tab.`;
  }
  if (name === 'AbortError') {
    return `${label} request was cancelled.`;
  }
  if (name === 'NotSupportedError' || name === 'TypeError') {
    return `${label} is not supported in this browser.`;
  }
  return `Could not start ${label.toLowerCase()}. Please check permissions and try again.`;
}

function inferCameraFacing(label: string): CameraFacing | 'unknown' {
  const lower = (label || '').toLowerCase();
  if (/(back|rear|environment|world|wide|telephoto|main)/.test(lower)) return 'back';
  if (/(front|user|facetime|selfie|integrated|webcam)/.test(lower)) return 'front';
  return 'unknown';
}

export async function enumerateCameraInventory(): Promise<CameraInventory> {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.enumerateDevices !== 'function') {
    return { devices: [], hasFront: false, hasBack: false, canAttemptDual: false };
  }
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    const videos: VideoDeviceSummary[] = all
      .filter((d) => d.kind === 'videoinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `Camera ${idx + 1}`,
        facing: inferCameraFacing(d.label || ''),
      }));

    const hasFront = videos.some((v) => v.facing === 'front') || videos.length >= 1;
    const hasBack = videos.some((v) => v.facing === 'back') || videos.length >= 2;
    return {
      devices: videos,
      hasFront,
      hasBack,
      canAttemptDual: videos.length >= 2,
    };
  } catch {
    return { devices: [], hasFront: false, hasBack: false, canAttemptDual: false };
  }
}

export async function requestMicrophoneStream(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    throw new DOMException('Microphone API unavailable', 'NotSupportedError');
  }
  return navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
    video: false,
  });
}

export async function requestCameraStream(
  facing: CameraFacing,
  preferredDeviceId?: string,
  strictFacing = false,
): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getUserMedia !== 'function') {
    throw new DOMException('Camera API unavailable', 'NotSupportedError');
  }

  if (preferredDeviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({
        video: {
          deviceId: { exact: preferredDeviceId },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
    } catch {
      // Fall through to facingMode constraint
    }
  }

  const facingMode = facing === 'back' ? 'environment' : 'user';
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { exact: facingMode },
        width: { ideal: 1280 },
        height: { ideal: 720 },
      },
      audio: false,
    });
  } catch (err) {
    if (strictFacing) {
      throw err;
    }
    return navigator.mediaDevices.getUserMedia({
      video: {
        facingMode: { ideal: facingMode },
        width: { ideal: 640 },
        height: { ideal: 480 },
      },
      audio: false,
    });
  }
}

export async function requestDualCameraStreams(): Promise<{
  front: MediaStream;
  back: MediaStream;
}> {
  const inventory = await enumerateCameraInventory();
  const frontDevice = inventory.devices.find((d) => d.facing === 'front');
  const backDevice = inventory.devices.find((d) => d.facing === 'back');

  let front: MediaStream | null = null;
  let back: MediaStream | null = null;

  try {
    back = await requestCameraStream('back', backDevice?.deviceId);
    const backSettingsId = back.getVideoTracks()[0]?.getSettings?.().deviceId;

    // Pick a distinct front device ID if available so we never open the same sensor twice
    const candidateFrontId =
      frontDevice?.deviceId && frontDevice.deviceId !== backSettingsId
        ? frontDevice.deviceId
        : inventory.devices.find((d) => d.deviceId && d.deviceId !== backSettingsId)?.deviceId;

    front = await requestCameraStream('front', candidateFrontId);
    const frontSettingsId = front.getVideoTracks()[0]?.getSettings?.().deviceId;

    if (backSettingsId && frontSettingsId && backSettingsId === frontSettingsId) {
      stopMediaStream(front);
      stopMediaStream(back);
      throw new DOMException(
        'This device only permits one active camera at a time.',
        'NotSupportedError',
      );
    }

    return { front, back };
  } catch (err) {
    stopMediaStream(front);
    stopMediaStream(back);
    throw err;
  }
}

export async function requestScreenShareStream(): Promise<{
  stream: MediaStream;
  hasAudioTrack: boolean;
}> {
  if (typeof navigator === 'undefined' || typeof navigator.mediaDevices?.getDisplayMedia !== 'function') {
    throw new DOMException('Screen sharing API unavailable', 'NotSupportedError');
  }

  let stream: MediaStream;
  try {
    // Request video + optional system/tab audio when supported by desktop browsers
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
    });
  } catch (err) {
    const name = err instanceof DOMException ? err.name : '';
    // If user cancelled or explicitly denied permission, do not re-prompt
    if (name === 'NotAllowedError' || name === 'AbortError' || name === 'SecurityError') {
      throw err;
    }
    // Retry video-only for browsers that reject system audio capture
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
    });
  }

  const hasAudioTrack = stream.getAudioTracks().some((t) => t.readyState === 'live');
  return { stream, hasAudioTrack };
}

/**
 * Captures a JPEG base64 frame from a single HTMLVideoElement, or composites
 * Dual Camera (back + front PiP) onto one offscreen canvas for the vision pipeline.
 */
export function captureVisionFrameBase64(params: {
  canvas: HTMLCanvasElement;
  screenVideo: HTMLVideoElement | null;
  frontVideo: HTMLVideoElement | null;
  backVideo: HTMLVideoElement | null;
  screenOn: boolean;
  cameraMode: CameraMode;
  nativeScreenFrameBase64?: string | null;
  maxWidth?: number;
  quality?: number;
}): string | null {
  const {
    canvas,
    screenVideo,
    frontVideo,
    backVideo,
    screenOn,
    cameraMode,
    nativeScreenFrameBase64 = null,
    maxWidth = 720,
    quality = 0.65,
  } = params;

  // Priority 1: Live screen sharing (native Android MediaProjection or Web getDisplayMedia)
  if (screenOn) {
    if (nativeScreenFrameBase64) return nativeScreenFrameBase64;
    if (screenVideo && screenVideo.readyState >= 2 && screenVideo.videoWidth > 0 && screenVideo.videoHeight > 0) {
      const scale = Math.min(1, maxWidth / screenVideo.videoWidth);
      canvas.width = Math.max(1, Math.round(screenVideo.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(screenVideo.videoHeight * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(screenVideo, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const comma = dataUrl.indexOf(',');
      return comma >= 0 ? dataUrl.slice(comma + 1) : null;
    }
    return null;
  }

  // Priority 2: Dual Camera side-by-side composite (Back + Front)
  if (cameraMode === 'dual') {
    const backReady = Boolean(backVideo && backVideo.readyState >= 2 && backVideo.videoWidth > 0);
    const frontReady = Boolean(frontVideo && frontVideo.readyState >= 2 && frontVideo.videoWidth > 0);
    if (!backReady && !frontReady) return null;
    if (backReady && frontReady && backVideo && frontVideo) {
      canvas.width = maxWidth;
      canvas.height = Math.round((maxWidth / 2) * 0.75);
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const halfW = Math.floor(canvas.width / 2);
      ctx.fillStyle = '#1D1015';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(backVideo, 0, 0, halfW, canvas.height);
      ctx.drawImage(frontVideo, halfW, 0, canvas.width - halfW, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const comma = dataUrl.indexOf(',');
      return comma >= 0 ? dataUrl.slice(comma + 1) : null;
    }
  }

  // Priority 3: Single active camera (Back or Front)
  const activeVideo =
    cameraMode === 'front'
      ? frontVideo
      : cameraMode === 'back'
        ? backVideo
        : backVideo || frontVideo;
  if (!activeVideo || activeVideo.readyState < 2 || activeVideo.videoWidth === 0 || activeVideo.videoHeight === 0) {
    return null;
  }
  const scale = Math.min(1, maxWidth / activeVideo.videoWidth);
  canvas.width = Math.max(1, Math.round(activeVideo.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(activeVideo.videoHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(activeVideo, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : null;
}
