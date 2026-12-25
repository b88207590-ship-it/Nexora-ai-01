import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import * as THREE from 'three';
import type { LiveConnectionState } from '../types';

interface LiveOrbCanvasProps {
  state: LiveConnectionState;
  audioLevelRef: MutableRefObject<number>;
}

/**
 * Full-screen quad ray-projected dark burgundy glass energy sphere anchored on
 * #1D1015 / #421B29 with voice-reactive #702B40 / #A64C61 / #D28B96 / #F1DDE0 silk light.
 */
const ORB_VERTEX_SHADER = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const ORB_FRAGMENT_SHADER = `
  precision highp float;

  uniform float uTime;
  uniform float uAudio;
  uniform float uEnergy;
  uniform float uFlowSpeed;
  uniform float uSwirl;
  uniform float uDim;
  uniform vec2 uResolution;
  varying vec2 vUv;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }

  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash21(i);
    float b = hash21(i + vec2(1.0, 0.0));
    float c = hash21(i + vec2(0.0, 1.0));
    float d = hash21(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }

  float fbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
    for (int i = 0; i < 3; i++) {
      v += a * noise(p);
      p = rot * p * 2.02;
      a *= 0.5;
    }
    return v;
  }

  vec2 rotate2d(vec2 p, float a) {
    float c = cos(a);
    float s = sin(a);
    return vec2(p.x * c - p.y * s, p.x * s + p.y * c);
  }

  void main() {
    vec2 uv = (vUv - 0.5) * 2.0;
    float aspect = uResolution.x / max(uResolution.y, 1.0);
    if (aspect >= 1.0) {
      uv.x *= aspect;
    } else {
      uv.y /= aspect;
    }

    // Responsive sphere radius that breathes organically with live audio
    float radius = 0.72 + uAudio * 0.045 + sin(uTime * 1.15) * 0.012;
    float r = length(uv);

    // Subtle feathered outer ambient halo fading cleanly into pure black
    float outerHaloDist = max(r - radius, 0.0);
    float haloMask = exp(-outerHaloDist * 14.0) * smoothstep(radius + 0.32, radius - 0.01, r);

    vec2 dir = uv / max(r, 1e-4);
    float angleNorm = clamp(0.5 + 0.5 * dir.x, 0.0, 1.0);
    // Official NEXORA AI burgundy palette in sRGB 0..1
    vec3 colBg        = vec3(0.114, 0.063, 0.082); // #1D1015
    vec3 colSurface   = vec3(0.259, 0.106, 0.161); // #421B29
    vec3 colAccent    = vec3(0.439, 0.169, 0.251); // #702B40
    vec3 colHighlight = vec3(0.651, 0.298, 0.380); // #A64C61
    vec3 colRose      = vec3(0.824, 0.545, 0.588); // #D28B96
    vec3 colText      = vec3(0.945, 0.867, 0.878); // #F1DDE0

    // Circumferential burgundy Fresnel rim grading
    float topMask = smoothstep(0.15, 0.95, dir.y);
    float botMask = smoothstep(0.15, 0.95, -dir.y);
    vec3 rimColor = mix(colHighlight, colRose, smoothstep(-0.82, 0.82, dir.x));
    rimColor = mix(rimColor, colText, smoothstep(0.45, 1.0, dir.x) * smoothstep(-0.3, 0.65, dir.y) * 0.42);
    rimColor = mix(rimColor, colAccent, topMask * 0.42);
    rimColor = mix(rimColor, colRose, botMask * 0.28);

    if (r > radius) {
      vec3 glowOut = rimColor * haloMask * (0.22 + uAudio * 0.24) * uEnergy;
      float alpha = clamp(length(glowOut) * 1.4, 0.0, 1.0);
      gl_FragColor = vec4(glowOut, alpha);
      return;
    }

    // Normalized sphere coordinates & spherical normal
    vec2 s = uv / radius;
    float r2 = dot(s, s);
    float z = sqrt(max(1.0 - r2, 0.0));
    vec3 normal = normalize(vec3(s, z));
    float ndv = clamp(normal.z, 0.0, 1.0);

    // Anti-aliased soft edge mask
    float edgeAA = smoothstep(1.0, 0.982, length(s));

    // Dynamic liquid ribbon angle & gentle voice-driven curvature
    float tiltAngle = 0.44 + sin(uTime * 0.5) * 0.06 + uSwirl;
    vec2 p = rotate2d(s, -tiltAngle);

    float t = uTime * uFlowSpeed;
    float waveAmp = 0.042 + uAudio * 0.14;
    float wave1 = sin(p.x * 2.15 - t * 1.1) * waveAmp;
    float wave2 = sin(p.x * 3.6 + t * 0.8) * (waveAmp * 0.38);
    float organic = (fbm(vec2(p.x * 1.65 - t * 0.32, p.y * 1.3 + t * 0.2)) - 0.5) * (0.07 + uAudio * 0.15);

    // Subtle S-fold across the glass interior
    float spineY = wave1 + wave2 + organic + (p.x * p.x * p.x) * 0.09;
    float d = p.y - spineY;

    // Taper smoothly toward edges so the silk wave melts into the glass rim
    float edgeTaper = smoothstep(1.06, 0.28, abs(p.x));

    // Silky feathered fold (soft volumetric veil below seam, delicate upper sheen)
    float spineGlow = exp(-pow(abs(d) / (0.07 + uAudio * 0.045), 1.35)) * edgeTaper;
    float coreHighlight = exp(-pow(abs(d) / (0.022 + uAudio * 0.018), 1.6)) * smoothstep(0.95, 0.12, abs(p.x));
    float lowerSilk = exp(-pow(max(-d, 0.0) / (0.28 + uAudio * 0.12), 1.32)) * smoothstep(0.12, -0.04, d);
    float upperWhisper = exp(-pow(max(d, 0.0) / (0.16 + uAudio * 0.09), 1.6)) * smoothstep(-0.04, 0.02, d);

    // Burgundy tonal sweep: #421B29 -> #702B40 -> #A64C61 -> #D28B96 -> #F1DDE0
    float xSweep = smoothstep(-0.92, 0.90, s.x + organic * 0.75);
    vec3 ribbonColor = mix(colAccent, colHighlight, smoothstep(0.10, 0.52, xSweep));
    ribbonColor = mix(ribbonColor, colRose, smoothstep(0.48, 0.88, xSweep));

    // Lush burgundy velvet silk clouds sweeping inside the glass sphere
    vec2 leftCloudUv = s - vec2(-0.54, -0.16 + sin(t * 0.65) * 0.05);
    float leftCloud = exp(-dot(leftCloudUv * vec2(1.25, 1.95), leftCloudUv * vec2(1.25, 1.95)) * (3.4 - uAudio * 0.8));

    vec2 rightCloudUv = s - vec2(0.52, 0.06 + cos(t * 0.6) * 0.05);
    float rightCloud = exp(-dot(rightCloudUv * vec2(1.3, 1.75), rightCloudUv * vec2(1.3, 1.75)) * (3.3 - uAudio * 0.8));

    // Secondary soft inner bottom reflection arc
    float lowerArc = pow(1.0 - ndv, 2.3) * smoothstep(0.28, -0.92, s.y);

    // Deep dark burgundy glass interior anchored on #1D1015
    vec3 interior = colBg * 0.58 + colSurface * 0.22;

    // Blend light volumes softly inside the glass sphere
    vec3 waveLight = vec3(0.0);
    waveLight += mix(colAccent, colHighlight, xSweep) * (lowerSilk * (0.72 + uAudio * 0.28));
    waveLight += mix(colHighlight, colRose, xSweep) * (upperWhisper * (0.36 + uAudio * 0.22));
    waveLight += ribbonColor * (spineGlow * (0.78 + uAudio * 0.34));
    waveLight += mix(colRose, colText, smoothstep(0.22, 0.86, xSweep)) * (coreHighlight * (0.58 + uAudio * 0.32));
    waveLight += colHighlight * leftCloud * (0.64 + uAudio * 0.24);
    waveLight += colRose * rightCloud * (0.52 + uAudio * 0.24);

    // Keep upper dome deeply glossy so the burgundy silk wave breathes cleanly
    float voidMask = smoothstep(0.05, 0.56, d);
    waveLight *= mix(1.0, 0.28, voidMask * (1.0 - uAudio * 0.28));

    // Glass Fresnel rim (soft inner glow + crisp edge)
    float fresnelSoft  = pow(1.0 - ndv, 2.4);
    float fresnelMid   = pow(1.0 - ndv, 5.0);
    float fresnelRazor = pow(1.0 - ndv, 11.0);

    vec3 glassRim = rimColor * (fresnelSoft * 0.30 + fresnelMid * 0.56 + fresnelRazor * 0.90);
    glassRim += rimColor * lowerArc * 0.22;

    // Combine inside sphere
    vec3 color = interior + (waveLight + glassRim) * uEnergy;

    // Filmic roll-off keeps bright silk smooth without harsh clipping
    color = color / (1.0 + color * 0.22);
    color = mix(color, color * vec3(0.76, 0.62, 0.68), uDim);

    // Subtle dithering prevents gradient banding on OLED / Android displays
    color += (hash21(gl_FragCoord.xy + fract(uTime)) - 0.5) * 0.005;

    gl_FragColor = vec4(max(color, 0.0), edgeAA);
  }
`;

function detectSoftwareGl(): boolean {
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') || probe.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export function LiveOrbCanvas({ state, audioLevelRef }: LiveOrbCanvasProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const stateRef = useRef<LiveConnectionState>(state);
  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    stateRef.current = state;
  }, [state]);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        alpha: true,
        powerPreference: 'default',
      });
    } catch {
      setWebglFailed(true);
      return;
    }

    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setClearColor(0x1d1015, 0);

    const width = Math.max(container.clientWidth, 1);
    const height = Math.max(container.clientHeight, 1);
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const quadGeo = new THREE.PlaneGeometry(2, 2);
    const orbMat = new THREE.ShaderMaterial({
      vertexShader: ORB_VERTEX_SHADER,
      fragmentShader: ORB_FRAGMENT_SHADER,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      uniforms: {
        uTime: { value: 0 },
        uAudio: { value: 0 },
        uEnergy: { value: 1.05 },
        uFlowSpeed: { value: 0.72 },
        uSwirl: { value: 0.0 },
        uDim: { value: 0.0 },
        uResolution: { value: new THREE.Vector2(width, height) },
      },
    });
    const quadMesh = new THREE.Mesh(quadGeo, orbMat);
    scene.add(quadMesh);

    const handleResize = () => {
      if (!container) return;
      const w = Math.max(container.clientWidth, 1);
      const h = Math.max(container.clientHeight, 1);
      renderer.setSize(w, h);
      orbMat.uniforms.uResolution.value.set(w, h);
    };
    const ro = new ResizeObserver(handleResize);
    ro.observe(container);

    let smoothedAudio = 0;
    let smoothedEnergy = 1.05;
    let smoothedFlow = 0.72;
    let smoothedSwirl = 0;
    let smoothedDim = 0;
    let elapsed = 0;
    let lastNow = performance.now();
    let frameId = 0;
    let disposed = false;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync && gl.deleteSync) gl.deleteSync(sync);
          return;
        }
        const st =
          sync && gl.getSyncParameter ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync && gl.deleteSync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const now = performance.now();
      const dt = Math.min((now - lastNow) / 1000, 0.05);
      lastNow = now;
      elapsed += dt;

      const curState = stateRef.current;
      const rawAudio = Math.min(1, Math.max(0, audioLevelRef.current));
      const fastDamp = 1 - Math.exp(-9 * dt);
      smoothedAudio += (rawAudio - smoothedAudio) * fastDamp;

      let targetEnergy = 1.06;
      let targetFlow = 0.72;
      let targetSwirl = 0.0;
      let targetDim = 0.0;

      if (curState === 'speaking') {
        targetEnergy = 1.30 + smoothedAudio * 0.28;
        targetFlow = 1.65 + smoothedAudio * 0.85;
        targetSwirl = Math.sin(elapsed * 1.4) * 0.24;
      } else if (curState === 'thinking') {
        targetEnergy = 1.20;
        targetFlow = 2.05;
        targetSwirl = Math.sin(elapsed * 2.1) * 0.35;
      } else if (curState === 'listening') {
        targetEnergy = 1.12 + smoothedAudio * 0.32;
        targetFlow = 0.88 + smoothedAudio * 0.75;
        targetSwirl = Math.sin(elapsed * 0.75) * 0.12;
      } else if (curState === 'connecting') {
        targetEnergy = 0.96 + 0.14 * Math.sin(elapsed * 2.4);
        targetFlow = 1.25;
        targetSwirl = Math.sin(elapsed * 1.2) * 0.2;
      } else if (curState === 'muted') {
        targetEnergy = 0.80;
        targetFlow = 0.30;
        targetDim = 0.35;
      } else if (curState === 'error' || curState === 'ended') {
        targetEnergy = 0.95;
        targetFlow = 0.42;
        targetDim = 0.14;
      }

      const slowDamp = 1 - Math.exp(-4 * dt);
      smoothedEnergy += (targetEnergy - smoothedEnergy) * slowDamp;
      smoothedFlow += (targetFlow - smoothedFlow) * slowDamp;
      smoothedSwirl += (targetSwirl - smoothedSwirl) * slowDamp;
      smoothedDim += (targetDim - smoothedDim) * slowDamp;

      orbMat.uniforms.uTime.value = elapsed;
      orbMat.uniforms.uAudio.value = smoothedAudio;
      orbMat.uniforms.uEnergy.value = smoothedEnergy;
      orbMat.uniforms.uFlowSpeed.value = smoothedFlow;
      orbMat.uniforms.uSwirl.value = smoothedSwirl;
      orbMat.uniforms.uDim.value = smoothedDim;

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    if (isSoftwareGl) {
      tick();
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      ro.disconnect();
      quadGeo.dispose();
      orbMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [audioLevelRef]);

  if (webglFailed) {
    return (
      <div
        data-testid="live-orb-fallback"
        className="relative flex h-64 w-64 items-center justify-center rounded-full sm:h-72 sm:w-72"
        style={{
          background:
            'radial-gradient(circle at 24% 58%, rgba(166, 76, 97, 0.78) 0%, transparent 48%), radial-gradient(circle at 78% 42%, rgba(210, 139, 150, 0.58) 0%, transparent 46%), linear-gradient(155deg, #1D1015 24%, #421B29 44%, #702B40 58%, #A64C61 70%, #1D1015 88%)',
          boxShadow:
            'inset 0 0 28px rgba(210, 139, 150, 0.55), inset -8px -4px 32px rgba(166, 76, 97, 0.5), 0 0 48px rgba(166, 76, 97, 0.34)',
          border: '1.5px solid rgba(210, 139, 150, 0.72)',
        }}
      />
    );
  }

  return (
    <div
      ref={mountRef}
      data-testid="live-orb-canvas"
      className="h-full w-full max-w-[460px] max-h-[460px]"
    />
  );
}
