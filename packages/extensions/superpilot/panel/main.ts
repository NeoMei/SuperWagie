import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { setPanelLocale, t } from './i18n.ts';
import { XIAOMEIBEN_DATA_URL, XIAOMEIBEN_POSES } from './xiaomeiben-asset.ts';
import {
  XIAOMEIBEN_VIDEO_B64,
  XIAOMEIBEN_VIDEO_HEIGHT,
  XIAOMEIBEN_VIDEO_SEGMENTS,
  XIAOMEIBEN_VIDEO_WIDTH,
} from './xiaomeiben-video-asset.ts';
// Preload all 8 real XiaoMeiBen poses as instant fallback until the stacked-alpha video renders its first frame
if ('Image' in globalThis) {
  for (const url of Object.values(XIAOMEIBEN_POSES)) { const im = new Image(); im.src = url; }
}
type XmbPoseKey = keyof typeof XIAOMEIBEN_VIDEO_SEGMENTS;
const resolveXmbPoseKey = (pose: string): XmbPoseKey => {
  if (pose === 'talk') return 'talk';
  if (pose === 'listen') return 'listen';
  if (pose === 'thinking' || pose === 'tilt') return 'thinking';
  if (pose === 'goggles') return 'goggles';
  if (pose === 'happy') return 'happy';
  if (pose === 'shock') return 'shock';
  if (pose === 'doze') return 'doze';
  return 'idle';
};

let xmbVideoEl: HTMLVideoElement | null = null;
let xmbVideoUrl: string | null = null;
let xmbSegKey: XmbPoseKey = 'idle';
let xmbVideoReady = false;
let xmbRafId = 0;
let xmbBoundCanvas: HTMLCanvasElement | null = null;
let xmbGl: WebGLRenderingContext | null = null;
let xmbTex: WebGLTexture | null = null;

const ensureXmbVideo = (): HTMLVideoElement | null => {
  if (xmbVideoEl) return xmbVideoEl;
  if (!('document' in globalThis) || !('URL' in globalThis) || !('Blob' in globalThis)) return null;
  const bin = atob(XIAOMEIBEN_VIDEO_B64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  xmbVideoUrl = URL.createObjectURL(new Blob([bytes], { type: 'video/mp4' }));
  const vid = document.createElement('video');
  vid.src = xmbVideoUrl;
  vid.muted = true;
  vid.playsInline = true;
  vid.preload = 'auto';
  xmbVideoEl = vid;
  return vid;
};

const disposeXmbGl = (): void => {
  if (xmbRafId) {
    cancelAnimationFrame(xmbRafId);
    xmbRafId = 0;
  }
  if (xmbGl) {
    try {
      xmbGl.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {}
  }
  xmbGl = null;
  xmbTex = null;
  xmbBoundCanvas = null;
};

const pauseXmbVideo = (): void => {
  if (xmbRafId) {
    cancelAnimationFrame(xmbRafId);
    xmbRafId = 0;
  }
  if (xmbVideoEl && !xmbVideoEl.paused) {
    try {
      xmbVideoEl.pause();
    } catch {}
  }
};

const ensureXmbGl = (canvas: HTMLCanvasElement): WebGLRenderingContext | null => {
  if (xmbBoundCanvas === canvas && xmbGl) return xmbGl;
  if (xmbGl && xmbBoundCanvas !== canvas) {
    disposeXmbGl();
  }
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true });
  if (!gl) return null;
  const vsSrc = 'attribute vec2 a;varying vec2 v;void main(){v=vec2((a.x+1.)*.5,(1.-a.y)*.5);gl_Position=vec4(a,0.,1.);}';
  const fsSrc = 'precision mediump float;uniform sampler2D u;varying vec2 v;void main(){vec3 c=texture2D(u,vec2(v.x,v.y*.5)).rgb;float a=texture2D(u,vec2(v.x,.5+v.y*.5)).r;a=smoothstep(.04,.96,a);gl_FragColor=vec4(clamp(c,0.,1.)*a,a);}';
  const makeShader = (type: number, src: string): WebGLShader | null => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    return shader;
  };
  const vs = makeShader(gl.VERTEX_SHADER, vsSrc);
  const fs = makeShader(gl.FRAGMENT_SHADER, fsSrc);
  const prog = gl.createProgram();
  if (!vs || !fs || !prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'a');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.clearColor(0, 0, 0, 0);
  xmbBoundCanvas = canvas;
  xmbGl = gl;
  xmbTex = tex;
  return gl;
};

const tickXmbVideo = (): void => {
  xmbRafId = 0;
  if (document.hidden || activeTab !== 'main' || lastRenderedPersona !== 'female') {
    pauseXmbVideo();
    return;
  }
  const canvas = document.querySelector<HTMLCanvasElement>('canvas.sp-xmb-cv');
  const vid = ensureXmbVideo();
  if (!canvas || !vid) return;
  const seg = XIAOMEIBEN_VIDEO_SEGMENTS[xmbSegKey];
  if (vid.readyState >= 2) {
    if (vid.currentTime >= seg[1] || vid.currentTime < seg[0] - 0.12) {
      vid.currentTime = seg[0];
    }
    const gl = ensureXmbGl(canvas);
    if (gl && xmbTex) {
      gl.bindTexture(gl.TEXTURE_2D, xmbTex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vid);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      if (!xmbVideoReady) {
        xmbVideoReady = true;
      }
      if (canvas.classList.contains('sp-xmb-hidden')) {
        canvas.classList.remove('sp-xmb-hidden');
      }
      const fallback = document.querySelector('img.sp-xmb-img');
      if (fallback && !fallback.classList.contains('sp-xmb-hidden')) {
        fallback.classList.add('sp-xmb-hidden');
      }
    }
  }
  xmbRafId = requestAnimationFrame(tickXmbVideo);
};

const ensureXmbVideoRunning = (): void => {
  if (document.hidden || activeTab !== 'main') {
    pauseXmbVideo();
    return;
  }
  const vid = ensureXmbVideo();
  if (!vid) return;
  if (vid.paused) {
    void vid.play().catch(() => {});
  }
  if (!xmbRafId) {
    xmbRafId = requestAnimationFrame(tickXmbVideo);
  }
};

window.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    pauseXmbVideo();
  } else if (activeTab === 'main' && lastRenderedPersona === 'female') {
    ensureXmbVideoRunning();
  }
});
window.addEventListener('pagehide', () => {
  pauseXmbVideo();
  disposeXmbGl();
  if (xmbVideoUrl) {
    URL.revokeObjectURL(xmbVideoUrl);
    xmbVideoUrl = null;
  }
});
import {
  ALL_PILOT_MODES,
  parsePilotStatus,
  type DetectedWindowInfo,
  type PilotExecutionMode,
  type PilotMascotPersona,
  type PilotFeedItem,
  type PilotRoutingPolicy,
  type PilotStatusView,
} from './model.ts';

const host = connectHost();
const root = document.querySelector<HTMLElement>('#root');
if (!root) throw new Error('missing root element');

const SVG = {
  eye: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>`,
  micHero: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="19" x2="12" y2="22"/></svg>`,
  micSmall: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1.5px"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="19" x2="12" y2="22"/></svg>`,
  hangupHero: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="3.5"/></svg>`,
  gear: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.77 1.02 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>`,
  target: `<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/></svg>`,
  refresh: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><polyline points="21 3 21 8 16 8"/></svg>`,
  shield: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/></svg>`,
  bolt: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-1px"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  keyboard: `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="6" y1="9" x2="6.01" y2="9"/><line x1="10" y1="9" x2="10.01" y2="9"/><line x1="14" y1="9" x2="14.01" y2="9"/><line x1="18" y1="9" x2="18.01" y2="9"/><line x1="8" y1="15" x2="16" y2="15"/></svg>`,
  speakerOn: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/></svg>`,
  speakerOff: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`,
  pinCorner: `<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><rect x="12.5" y="11.5" width="5.5" height="5.5" rx="1.2" fill="currentColor"/></svg>`,
};

type MascotPose = 'derp' | 'slurp' | 'tilt' | 'doze' | 'goggles' | 'happy' | 'shock' | 'listen' | 'talk' | 'thinking';

const buildMascotCharacterSvg = (prefix: string): string => {
  const id = (n: string) => `${prefix}-${n}`;
  return `
<svg class="sp-mascot-svg" data-pose="derp" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="${escapeHtml(t('mascotMaleName'))}">
  <defs>
    <radialGradient id="${id('shadow')}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#1C0D06" stop-opacity="0.28"/>
      <stop offset="62%" stop-color="#1C0D06" stop-opacity="0.10"/>
      <stop offset="100%" stop-color="#1C0D06" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="${id('head')}" cx="36%" cy="25%" r="74%" fx="32%" fy="20%">
      <stop offset="0%" stop-color="#FF9152"/>
      <stop offset="34%" stop-color="#FA5415"/>
      <stop offset="76%" stop-color="#E03C05"/>
      <stop offset="100%" stop-color="#B02702"/>
    </radialGradient>
    <linearGradient id="${id('torso')}" x1="64" y1="87" x2="64" y2="107" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#9A2002"/>
      <stop offset="34%" stop-color="#DF3B06"/>
      <stop offset="100%" stop-color="#B82A02"/>
    </linearGradient>
    <linearGradient id="${id('horn-l')}" x1="10" y1="14" x2="32" y2="48" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFAD7A"/>
      <stop offset="34%" stop-color="#FA5819"/>
      <stop offset="80%" stop-color="#CE3304"/>
      <stop offset="100%" stop-color="#961F02"/>
    </linearGradient>
    <linearGradient id="${id('horn-r')}" x1="118" y1="14" x2="96" y2="48" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFA46E"/>
      <stop offset="38%" stop-color="#F65012"/>
      <stop offset="82%" stop-color="#C72F03"/>
      <stop offset="100%" stop-color="#911E02"/>
    </linearGradient>
    <linearGradient id="${id('horn-hi')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF7F0" stop-opacity="0.82"/>
      <stop offset="65%" stop-color="#FFC7A3" stop-opacity="0.32"/>
      <stop offset="100%" stop-color="#FFC7A3" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="${id('mane')}" x1="20" y1="14" x2="32" y2="88" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FF783D"/>
      <stop offset="35%" stop-color="#F0450A"/>
      <stop offset="80%" stop-color="#C62E03"/>
      <stop offset="100%" stop-color="#992002"/>
    </linearGradient>
    <linearGradient id="${id('ear-in')}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFE9DC"/>
      <stop offset="58%" stop-color="#FFB594"/>
      <stop offset="100%" stop-color="#E67347"/>
    </linearGradient>
    <radialGradient id="${id('snout')}" cx="44%" cy="26%" r="72%">
      <stop offset="0%" stop-color="#FFB085"/>
      <stop offset="44%" stop-color="#FF7A42"/>
      <stop offset="85%" stop-color="#EC4F14"/>
      <stop offset="100%" stop-color="#C83704"/>
    </radialGradient>
    <radialGradient id="${id('blush')}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#FF261B" stop-opacity="0.44"/>
      <stop offset="60%" stop-color="#FF4733" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#FF4733" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${id('blaze')}" x1="64" y1="27" x2="64" y2="63" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="72%" stop-color="#FFF5EC"/>
      <stop offset="100%" stop-color="#FFDEC7"/>
    </linearGradient>
    <radialGradient id="${id('sclera')}" cx="40%" cy="35%" r="65%">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="68%" stop-color="#FFFDFB"/>
      <stop offset="89%" stop-color="#F4DFD2"/>
      <stop offset="100%" stop-color="#DC9F82"/>
    </radialGradient>
    <radialGradient id="${id('iris')}" cx="44%" cy="36%" r="62%">
      <stop offset="0%" stop-color="#2E1F1B"/>
      <stop offset="52%" stop-color="#120F13"/>
      <stop offset="84%" stop-color="#57260E"/>
      <stop offset="100%" stop-color="#241109"/>
    </radialGradient>
    <linearGradient id="${id('lid')}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#F75214"/>
      <stop offset="75%" stop-color="#D63804"/>
      <stop offset="100%" stop-color="#9E2202"/>
    </linearGradient>
    <linearGradient id="${id('tooth')}" x1="66" y1="83.5" x2="66" y2="94" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#DFC1AC"/>
      <stop offset="22%" stop-color="#FFFDFB"/>
      <stop offset="65%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#F3E1D0"/>
    </linearGradient>
    <radialGradient id="${id('tongue')}" cx="40%" cy="32%" r="68%">
      <stop offset="0%" stop-color="#FECDD3"/>
      <stop offset="42%" stop-color="#FB7185"/>
      <stop offset="88%" stop-color="#E11D48"/>
      <stop offset="100%" stop-color="#9F1239"/>
    </radialGradient>
    <linearGradient id="${id('goggle-frame')}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#7D8696"/>
      <stop offset="26%" stop-color="#3B414C"/>
      <stop offset="74%" stop-color="#1A1D23"/>
      <stop offset="100%" stop-color="#4E5665"/>
    </linearGradient>
    <linearGradient id="${id('goggle-bezel')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#E2E8F0"/>
      <stop offset="50%" stop-color="#64748B"/>
      <stop offset="100%" stop-color="#CBD5E1"/>
    </linearGradient>
    <radialGradient id="${id('lens')}" cx="34%" cy="28%" r="74%">
      <stop offset="0%" stop-color="#ECFEFF"/>
      <stop offset="30%" stop-color="#38BDF8"/>
      <stop offset="76%" stop-color="#0284C7"/>
      <stop offset="100%" stop-color="#082F49"/>
    </radialGradient>
    <linearGradient id="${id('hoof')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#6E240C"/>
      <stop offset="48%" stop-color="#3B1004"/>
      <stop offset="100%" stop-color="#1C0601"/>
    </linearGradient>
    <radialGradient id="${id('gold-tag')}" cx="35%" cy="30%" r="68%">
      <stop offset="0%" stop-color="#FEF9C3"/>
      <stop offset="45%" stop-color="#F59E0B"/>
      <stop offset="100%" stop-color="#B45309"/>
    </radialGradient>
    <linearGradient id="${id('drool')}" x1="53" y1="82" x2="54" y2="105" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#F0FBFF" stop-opacity="0.88"/>
      <stop offset="48%" stop-color="#BAE6FD" stop-opacity="0.82"/>
      <stop offset="86%" stop-color="#38BDF8" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#0284C7" stop-opacity="0.85"/>
    </linearGradient>
    <radialGradient id="${id('snot')}" cx="34%" cy="30%" r="70%">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92"/>
      <stop offset="38%" stop-color="#E0F2FE" stop-opacity="0.62"/>
      <stop offset="78%" stop-color="#38BDF8" stop-opacity="0.52"/>
      <stop offset="93%" stop-color="#F472B6" stop-opacity="0.44"/>
      <stop offset="100%" stop-color="#0284C7" stop-opacity="0.72"/>
    </radialGradient>
  </defs>

  <ellipse class="sp-m-shadow" cx="64" cy="120.5" rx="28.5" ry="4.2" fill="url(#${id('shadow')})"/>

  <g class="sp-hoof-l">
    <path d="M44.5 96.5 C44 101.5, 43.5 105, 43.5 107.5 L55.5 107.5 C55.5 105, 55 101.5, 54.5 96.5 Z" fill="#BF2E03"/>
    <path d="M43.2 106 C42.8 110.5, 44.2 115, 47.6 115.2 L48.7 111.3 L50.3 111.3 L51.4 115.2 C54.8 115, 56.2 110.5, 55.8 106 Z" fill="url(#${id('hoof')})"/>
    <path d="M44.9 107.3 C44.7 109.8, 45.3 112.3, 46.6 113.2" fill="none" stroke="#FFFFFF" stroke-opacity="0.35" stroke-width="1.2" stroke-linecap="round"/>
  </g>
  <g class="sp-hoof-r">
    <path d="M73.5 96.5 C73 101.5, 72.5 105, 72.5 107.5 L84.5 107.5 C84.5 105, 84 101.5, 83.5 96.5 Z" fill="#BF2E03"/>
    <path d="M72.2 106 C71.8 110.5, 73.2 115, 76.6 115.2 L77.7 111.3 L79.3 111.3 L80.4 115.2 C83.8 115, 85.2 110.5, 84.8 106 Z" fill="url(#${id('hoof')})"/>
    <path d="M73.9 107.3 C73.7 109.8, 74.3 112.3, 75.6 113.2" fill="none" stroke="#FFFFFF" stroke-opacity="0.32" stroke-width="1.2" stroke-linecap="round"/>
  </g>

  <path d="M41.5 87 C40.5 98.5, 48.5 104.5, 64 104.5 C79.5 104.5, 87.5 98.5, 86.5 87 Z" fill="url(#${id('torso')})"/>
  <ellipse cx="64" cy="99.4" rx="11.5" ry="4.2" fill="#FFA072" opacity="0.40"/>
  <path d="M42.2 89.8 Q64 97.8 85.8 89.8" fill="none" stroke="#1F242D" stroke-width="3.8" stroke-linecap="round"/>
  <path d="M43.5 89.2 Q64 97.0 84.5 89.2" fill="none" stroke="#94A3B8" stroke-opacity="0.48" stroke-width="0.95" stroke-linecap="round"/>
  <circle cx="64" cy="95.8" r="4.3" fill="url(#${id('gold-tag')})" stroke="#78350F" stroke-width="0.8"/>
  <circle cx="62.7" cy="94.4" r="1.15" fill="#FFFBEB" opacity="0.92"/>
  <path d="M62.6 97.0 H65.4" fill="none" stroke="#78350F" stroke-width="0.9" stroke-linecap="round"/>

  <g class="sp-head-rig">
    <g>
      <path d="M32.5 36.2 C20.2 35.8, 16.4 27.6, 23.0 21.8 C27.4 17.8, 25.2 12.2, 19.2 14.0 C6.8 17.8, 4.8 38.8, 17.6 46.5 C23.0 49.7, 29.2 49.5, 34.0 47.6 Z" fill="url(#${id('horn-l')})"/>
      <path d="M21.4 15.8 C11.8 19.2, 10.2 34.0, 19.4 42.2" fill="none" stroke="url(#${id('horn-hi')})" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M95.5 36.2 C107.8 35.8, 111.6 27.6, 105.0 21.8 C100.6 17.8, 102.8 12.2, 108.8 14.0 C121.2 17.8, 123.2 38.8, 110.4 46.5 C105.0 49.7, 98.8 49.5, 94.0 47.6 Z" fill="url(#${id('horn-r')})"/>
      <path d="M106.6 15.8 C116.0 19.2, 117.6 33.6, 109.0 41.8" fill="none" stroke="url(#${id('horn-hi')})" stroke-width="2.1" stroke-linecap="round"/>
    </g>

    <path d="M29.5 52 C19.5 54, 15.2 62.2, 23.8 64.2 C15.5 68.4, 14.0 77.5, 24.4 77.8 C19.2 82.8, 21.8 89.2, 32.5 85.5 Z" fill="url(#${id('mane')})"/>
    <path d="M25.6 56.4 C20.8 58.0, 19.4 61.2, 23.2 62.6" fill="none" stroke="#FFA478" stroke-opacity="0.45" stroke-width="1.2" stroke-linecap="round"/>
    <path d="M98.5 56 C105.5 58.5, 107.2 65.5, 100.8 67.2 C106.2 71.2, 105.5 78.2, 97.5 78.5 Z" fill="url(#${id('mane')})"/>

    <g class="sp-ear-l">
      <path d="M34 34.5 C29.8 20.2, 37.4 9.8, 43.8 10.8 C49.4 11.8, 52.2 22.4, 48.8 33.5 Z" fill="url(#${id('head')})"/>
      <path d="M37.4 31.2 C35.2 22.2, 39.6 14.8, 43.2 15.6 C46.4 16.4, 47.6 23.6, 45.4 31 Z" fill="url(#${id('ear-in')})"/>
      <path d="M42.8 16.6 C40.8 20.6, 40.5 25.6, 41.5 29.8" fill="none" stroke="#D95326" stroke-opacity="0.28" stroke-width="1.05" stroke-linecap="round"/>
    </g>
    <g class="sp-ear-r">
      <path d="M94 34.5 C98.2 20.2, 90.6 9.8, 84.2 10.8 C78.6 11.8, 75.8 22.4, 79.2 33.5 Z" fill="url(#${id('head')})"/>
      <path d="M90.6 31.2 C92.8 22.2, 88.4 14.8, 84.8 15.6 C81.6 16.4, 80.4 23.6, 82.6 31 Z" fill="url(#${id('ear-in')})"/>
      <path d="M85.2 16.6 C87.2 20.6, 87.5 25.6, 86.5 29.8" fill="none" stroke="#D95326" stroke-opacity="0.28" stroke-width="1.05" stroke-linecap="round"/>
    </g>

    <path d="M64 25.5 C84.5 25.5, 96.8 35.8, 99.2 54.2 C101.6 72.4, 95.8 93.2, 64 94.8 C32.2 93.2, 26.4 72.4, 28.8 54.2 C31.2 35.8, 43.5 25.5, 64 25.5 Z" fill="url(#${id('head')})"/>
    <path d="M33.4 48.5 C35.4 35.0, 46.2 28.4, 60.5 27.6" fill="none" stroke="#FFF4EB" stroke-opacity="0.52" stroke-width="2.0" stroke-linecap="round"/>
    <ellipse cx="35.8" cy="69.5" rx="9.2" ry="6.6" fill="url(#${id('blush')})"/>
    <ellipse cx="92.2" cy="70.0" rx="9.2" ry="6.6" fill="url(#${id('blush')})"/>

    <path d="M63.6 27.8 C67.4 38.8, 70.4 48.8, 64.2 61.2 C58.2 49.0, 59.8 38.8, 63.6 27.8 Z" fill="url(#${id('blaze')})"/>
    <path d="M51.0 27.8 C50.8 20.0, 58.0 13.8, 64.2 18.6 C66.2 12.2, 74.8 12.6, 73.4 19.5 C78.0 19.4, 79.5 24.8, 76.0 28.6 C72.0 31.6, 67.4 31.0, 64.5 28.6 C61.2 31.4, 55.2 31.2, 51.0 27.8 Z" fill="url(#${id('mane')})"/>
    <path d="M55.2 22.6 C57.0 18.6, 61.2 17.6, 63.6 20.0" fill="none" stroke="#FFB28A" stroke-opacity="0.58" stroke-width="1.3" stroke-linecap="round"/>
    <path d="M66.8 17.2 C68.4 14.6, 71.6 14.8, 71.8 17.8" fill="none" stroke="#FFB28A" stroke-opacity="0.52" stroke-width="1.15" stroke-linecap="round"/>

    <g class="sp-eye-open">
      <g class="sp-eyes-blink">
        <circle cx="47.2" cy="59.6" r="12.5" fill="#8C1D02" opacity="0.32"/>
        <circle cx="80.8" cy="61.0" r="10.4" fill="#8C1D02" opacity="0.32"/>
        <circle cx="47.2" cy="58.5" r="11.9" fill="url(#${id('sclera')})" stroke="#7C1D02" stroke-opacity="0.48" stroke-width="0.95"/>
        <circle cx="80.8" cy="60.0" r="9.8" fill="url(#${id('sclera')})" stroke="#7C1D02" stroke-opacity="0.48" stroke-width="0.95"/>
        <g class="sp-pupils">
          <circle cx="51.8" cy="57.6" r="5.5" fill="url(#${id('iris')})"/>
          <circle cx="51.8" cy="57.6" r="3.0" fill="#08080C"/>
          <path d="M48.8 60.3 A4.3 4.3 0 0 0 54.8 60.3" fill="none" stroke="#FB923C" stroke-opacity="0.50" stroke-width="1.2" stroke-linecap="round"/>
          <ellipse cx="53.8" cy="55.3" rx="2.05" ry="1.6" transform="rotate(-22 53.8 55.3)" fill="#FFFFFF"/>
          <circle cx="49.5" cy="59.9" r="0.9" fill="#FFFFFF" opacity="0.86"/>
          <circle cx="76.8" cy="61.3" r="4.6" fill="url(#${id('iris')})"/>
          <circle cx="76.8" cy="61.3" r="2.5" fill="#08080C"/>
          <path d="M74.2 63.5 A3.6 3.6 0 0 0 79.4 63.5" fill="none" stroke="#FB923C" stroke-opacity="0.50" stroke-width="1.1" stroke-linecap="round"/>
          <ellipse cx="78.5" cy="59.3" rx="1.7" ry="1.35" transform="rotate(-22 78.5 59.3)" fill="#FFFFFF"/>
          <circle cx="74.9" cy="63.2" r="0.78" fill="#FFFFFF" opacity="0.86"/>
        </g>
        <g class="sp-pupils-shock">
          <circle cx="48.5" cy="58.5" r="2.6" fill="#09090D"/>
          <circle cx="49.4" cy="57.5" r="0.95" fill="#FFFFFF"/>
          <circle cx="79.5" cy="60.0" r="2.3" fill="#09090D"/>
          <circle cx="80.3" cy="59.1" r="0.85" fill="#FFFFFF"/>
        </g>
        <g class="sp-eyelids-doze">
          <path d="M35.0 58.8 A12.2 12.2 0 0 1 59.4 58.8 Q47.2 63.2 35.0 58.8 Z" fill="url(#${id('lid')})"/>
          <path d="M35.6 59.0 Q47.2 63.6 58.8 59.0" fill="none" stroke="#591202" stroke-width="2.1" stroke-linecap="round"/>
          <path d="M70.7 60.2 A10.1 10.1 0 0 1 90.9 60.2 Q80.8 64.0 70.7 60.2 Z" fill="url(#${id('lid')})"/>
          <path d="M71.3 60.4 Q80.8 64.4 90.3 60.4" fill="none" stroke="#591202" stroke-width="2.0" stroke-linecap="round"/>
        </g>
      </g>
    </g>

    <g class="sp-eye-happy">
      <path d="M37.5 59.5 Q47.2 49.5 56.8 59.5" fill="none" stroke="#8C1D02" stroke-opacity="0.30" stroke-width="4.6" stroke-linecap="round"/>
      <path d="M37.5 58.5 Q47.2 48.5 56.8 58.5" fill="none" stroke="#4D0F01" stroke-width="3.0" stroke-linecap="round"/>
      <path d="M39.2 57.0 Q47.2 49.5 55.0 57.0" fill="none" stroke="#FFB38A" stroke-opacity="0.45" stroke-width="1.0" stroke-linecap="round"/>
      <path d="M72.2 60.8 Q80.8 51.8 89.4 60.8" fill="none" stroke="#8C1D02" stroke-opacity="0.30" stroke-width="4.4" stroke-linecap="round"/>
      <path d="M72.2 59.8 Q80.8 50.8 89.4 59.8" fill="none" stroke="#4D0F01" stroke-width="2.8" stroke-linecap="round"/>
      <path d="M73.8 58.4 Q80.8 51.8 87.8 58.4" fill="none" stroke="#FFB38A" stroke-opacity="0.45" stroke-width="0.95" stroke-linecap="round"/>
    </g>

    <ellipse cx="64" cy="83.2" rx="25.4" ry="13.8" fill="#8A1C02" opacity="0.28"/>
    <path d="M38.2 78.2 C38.2 68.6, 49.0 65.0, 64 65.0 C79.0 65.0, 89.8 68.6, 89.8 78.2 C89.8 88.4, 78.8 92.8, 64 92.8 C49.2 92.8, 38.2 88.4, 38.2 78.2 Z" fill="url(#${id('snout')})"/>
    <ellipse cx="63" cy="68.8" rx="13.5" ry="3.0" fill="#FFF5ED" opacity="0.34"/>

    <g transform="rotate(-14 53.5 73.6)">
      <ellipse cx="53.5" cy="74.1" rx="3.2" ry="4.2" fill="#FFCBB0" opacity="0.52"/>
      <ellipse cx="53.5" cy="73.6" rx="2.6" ry="3.6" fill="#541203"/>
      <ellipse cx="53.8" cy="74.3" rx="1.6" ry="2.1" fill="#2B0701"/>
    </g>
    <g transform="rotate(14 74.5 73.6)">
      <ellipse cx="74.5" cy="74.1" rx="3.2" ry="4.2" fill="#FFCBB0" opacity="0.52"/>
      <ellipse cx="74.5" cy="73.6" rx="2.6" ry="3.6" fill="#541203"/>
      <ellipse cx="74.2" cy="74.3" rx="1.6" ry="2.1" fill="#2B0701"/>
    </g>

    <g class="sp-mouth-grin">
      <g class="sp-tooth" transform="rotate(2.5 66.2 87.5)">
        <path d="M61.6 83.6 H71.0 V89.8 C71.0 91.5, 69.6 92.8, 67.9 92.8 H64.7 C63.0 92.8, 61.6 91.5, 61.6 89.8 Z" fill="url(#${id('tooth')})" stroke="#8C2203" stroke-opacity="0.52" stroke-width="0.85" stroke-linejoin="round"/>
        <rect x="63.1" y="85.2" width="2.0" height="5.6" rx="1" fill="#FFFFFF" opacity="0.88"/>
      </g>
      <g class="sp-tongue">
        <path d="M48.8 81.2 C46.2 84.8, 48.2 90.2, 53.0 89.6 C56.8 89.1, 58.6 85.8, 57.6 83.2 Z" fill="url(#${id('tongue')})" stroke="#881337" stroke-opacity="0.45" stroke-width="0.8"/>
        <path d="M52.8 83.2 Q51.6 86.2 52.2 87.8" fill="none" stroke="#9F1239" stroke-opacity="0.45" stroke-width="0.9" stroke-linecap="round"/>
        <ellipse cx="50.4" cy="86.8" rx="1.3" ry="0.8" transform="rotate(-20 50.4 86.8)" fill="#FFFFFF" opacity="0.72"/>
      </g>
      <g class="sp-drool-wrap">
        <g class="sp-drool">
          <path d="M51.6 82.4 C51.8 88.2, 50.9 93.0, 49.8 96.5 C48.5 100.2, 50.2 103.6, 53.3 103.6 C56.4 103.6, 58.1 100.2, 56.8 96.5 C55.7 93.0, 54.8 88.2, 55.0 82.4 Z" fill="url(#${id('drool')})" stroke="#0284C7" stroke-opacity="0.32" stroke-width="0.75"/>
          <path d="M52.5 85.0 L52.1 93.2" fill="none" stroke="#FFFFFF" stroke-opacity="0.65" stroke-width="1.0" stroke-linecap="round"/>
          <path d="M51.7 96.6 C51.0 98.6, 51.4 101.0, 52.9 101.7" fill="none" stroke="#FFFFFF" stroke-opacity="0.95" stroke-width="1.35" stroke-linecap="round"/>
          <circle cx="54.7" cy="99.0" r="0.85" fill="#FFFFFF" opacity="0.80"/>
        </g>
        <g class="sp-drool-drip">
          <circle cx="53.3" cy="106.8" r="2.3" fill="url(#${id('drool')})" stroke="#0284C7" stroke-opacity="0.30" stroke-width="0.7"/>
          <circle cx="52.5" cy="106.0" r="0.85" fill="#FFFFFF" opacity="0.94"/>
        </g>
      </g>
      <path d="M47.8 80.5 Q64 88.4 80.2 79.6" fill="none" stroke="#591202" stroke-width="2.45" stroke-linecap="round"/>
      <path d="M45.8 78.8 Q46.8 81.2 49.0 81.6" fill="none" stroke="#591202" stroke-width="1.65" stroke-linecap="round"/>
      <path d="M82.0 78.0 Q81.0 80.4 78.8 80.8" fill="none" stroke="#591202" stroke-width="1.65" stroke-linecap="round"/>
    </g>

    <g class="sp-mouth-open">
      <ellipse cx="64" cy="84.8" rx="8.8" ry="6.4" fill="#3B0802" stroke="#591202" stroke-width="1.6"/>
      <path d="M57.6 87.8 Q64 84.2 70.4 87.8 A8.2 5.6 0 0 1 57.6 87.8 Z" fill="url(#${id('tongue')})"/>
      <path d="M60.8 78.8 H67.6 V83.2 C67.6 84.3, 66.7 85.2, 65.6 85.2 H62.8 C61.7 85.2, 60.8 84.3, 60.8 83.2 Z" fill="url(#${id('tooth')})"/>
    </g>

    <g class="sp-mouth-focus">
      <path d="M62.5 82.8 H69.2 V87.4 C69.2 88.6, 68.2 89.5, 67.0 89.5 H64.7 C63.5 89.5, 62.5 88.6, 62.5 87.4 Z" fill="url(#${id('tooth')})" stroke="#8C2203" stroke-opacity="0.5" stroke-width="0.8"/>
      <path d="M51.5 81.2 Q57.8 85.6 64 81.6 Q70.2 85.6 76.5 81.2" fill="none" stroke="#591202" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round"/>
    </g>

    <g class="sp-goggles">
      <path d="M29.8 41.6 Q64 36.4 98.2 41.6" fill="none" stroke="#6E1600" stroke-opacity="0.26" stroke-width="4.6" stroke-linecap="round"/>
      <rect x="34.6" y="32.6" width="25.2" height="16.0" rx="8" fill="#6E1600" opacity="0.24"/>
      <rect x="68.6" y="32.6" width="25.2" height="16.0" rx="8" fill="#6E1600" opacity="0.24"/>
      <path d="M29.0 39.8 Q64 34.5 99.0 39.8" fill="none" stroke="#232730" stroke-width="4.0" stroke-linecap="round"/>
      <path d="M29.8 38.8 Q64 33.5 98.2 38.8" fill="none" stroke="#94A3B8" stroke-opacity="0.48" stroke-width="0.95" stroke-linecap="round"/>
      <rect x="58.2" y="36.0" width="11.6" height="4.6" rx="2" fill="url(#${id('goggle-frame')})" stroke="#94A3B8" stroke-width="0.7"/>
      <rect x="34.0" y="30.4" width="25.5" height="16.4" rx="8.2" fill="url(#${id('goggle-frame')})" stroke="#14161B" stroke-width="0.9"/>
      <rect x="36.2" y="32.4" width="21.1" height="12.4" rx="6.2" fill="url(#${id('lens')})" stroke="url(#${id('goggle-bezel')})" stroke-width="1.15"/>
      <path class="sp-lens-glint" d="M38.8 35.3 C41.2 33.7, 45.8 33.5, 49.2 34.7 L44.2 42.1 C40.8 41.7, 38.4 39.1, 38.8 35.3 Z" fill="#FFFFFF" opacity="0.48"/>
      <circle cx="52.4" cy="35.7" r="1.3" fill="#FFFFFF" opacity="0.90"/>
      <rect x="68.5" y="30.4" width="25.5" height="16.4" rx="8.2" fill="url(#${id('goggle-frame')})" stroke="#14161B" stroke-width="0.9"/>
      <rect x="70.7" y="32.4" width="21.1" height="12.4" rx="6.2" fill="url(#${id('lens')})" stroke="url(#${id('goggle-bezel')})" stroke-width="1.15"/>
      <path class="sp-lens-glint" d="M73.3 35.3 C75.7 33.7, 80.3 33.5, 83.7 34.7 L78.7 42.1 C75.3 41.7, 72.9 39.1, 73.3 35.3 Z" fill="#FFFFFF" opacity="0.48"/>
      <circle cx="86.9" cy="35.7" r="1.3" fill="#FFFFFF" opacity="0.90"/>
    </g>

    <g class="sp-prop-snot">
      <g class="sp-snot-ball">
        <circle cx="42.5" cy="75.8" r="9.4" fill="url(#${id('snot')})" stroke="#38BDF8" stroke-opacity="0.72" stroke-width="0.85"/>
        <ellipse cx="39.2" cy="72.0" rx="2.7" ry="1.55" transform="rotate(-32 39.2 72.0)" fill="#FFFFFF" opacity="0.94"/>
        <circle cx="46.0" cy="79.2" r="1.15" fill="#FFFFFF" opacity="0.70"/>
      </g>
      <g class="sp-zzz">
        <path d="M97 19 H104 L97 27 H104.5" fill="none" stroke="#0284C7" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
        <path d="M107 8 H112.5 L107 14.5 H113" fill="none" stroke="#38BDF8" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
    </g>

    <g class="sp-prop-question">
      <path d="M96.5 9.5 C96.5 5.2, 104.5 5.0, 104.5 9.6 C104.5 12.6, 100.5 13.3, 100.5 16.0" fill="none" stroke="#F59E0B" stroke-width="2.9" stroke-linecap="round"/>
      <circle cx="100.5" cy="20.4" r="1.7" fill="#F59E0B"/>
    </g>

    <g class="sp-prop-stars">
      <path d="M27 11 L28.7 15.5 L33.2 17.2 L28.7 18.9 L27 23.4 L25.3 18.9 L20.8 17.2 L25.3 15.5 Z" fill="#F59E0B"/>
      <path d="M101 8 L102.4 11.8 L106.2 13.2 L102.4 14.6 L101 18.4 L99.6 14.6 L95.8 13.2 L99.6 11.8 Z" fill="#FB923C"/>
      <circle cx="19" cy="9" r="1.7" fill="#FBBF24"/>
    </g>

    <g class="sp-prop-shock">
      <path d="M58 5 L60 12 M68 4 L67 11.5 M77 7 L73.5 13" fill="none" stroke="#F59E0B" stroke-width="2.5" stroke-linecap="round"/>
    </g>

    <g>
      <rect x="96.8" y="57.5" width="5.6" height="11.5" rx="2.8" transform="rotate(6 99.6 63.2)" fill="url(#${id('goggle-frame')})" stroke="#0F172A" stroke-width="0.8"/>
      <path d="M99.4 65.5 C103.4 76.8, 95.4 84.2, 84.2 84.8" fill="none" stroke="#1E222B" stroke-width="2.5" stroke-linecap="round"/>
      <path d="M99.1 65.2 C102.9 76.2, 95.2 83.5, 84.4 84.1" fill="none" stroke="#CBD5E1" stroke-opacity="0.58" stroke-width="0.85" stroke-linecap="round"/>
      <rect x="78.0" y="81.6" width="7.6" height="5.8" rx="2.9" fill="#18181B" stroke="#475569" stroke-width="0.75"/>
      <circle class="sp-mic-led" cx="81.8" cy="84.5" r="2.1" fill="#F59E0B"/>
      <circle cx="81.1" cy="83.8" r="0.75" fill="#FFFFFF" opacity="0.88"/>
    </g>
  </g>
</svg>`;
};

const buildFemaleMascotCharacterSvg = (_prefix: string): string =>
  `<div class="sp-f-stage" data-pose="derp"><canvas class="sp-mascot-svg sp-mascot-female sp-xmb-cv${xmbVideoReady ? '' : ' sp-xmb-hidden'}" width="${XIAOMEIBEN_VIDEO_WIDTH}" height="${XIAOMEIBEN_VIDEO_HEIGHT}" data-pose="derp" aria-label="${escapeHtml(t('mascotFemaleName'))}"></canvas><img class="sp-mascot-svg sp-mascot-female sp-xmb-img${xmbVideoReady ? ' sp-xmb-hidden' : ''}" data-pose="derp" src="${XIAOMEIBEN_DATA_URL}" alt="${escapeHtml(t('mascotFemaleName'))}" draggable="false" /><div class="sp-f-fx"><span class="fx-i fx-sa">✦</span><div class="fx-i fx-eq"><i></i><i></i><i></i></div><span class="fx-i fx-na">♪</span><div class="fx-i fx-sc"></div><div class="fx-i fx-th"><i></i><i></i><i></i></div><span class="fx-i fx-ht">♥</span><span class="fx-i fx-sh">!</span><span class="fx-i fx-z">Z</span></div></div>`;

const css = `
*{box-sizing:border-box}
html,body,#root{margin:0;height:100%;background:var(--oc-bg);color:var(--oc-fg);font-family:var(--oc-font);font-size:13px;line-height:1.45}
body{overflow:hidden;overflow-wrap:anywhere}
button,select,input{font:inherit;color:inherit}
.shell{display:flex;flex-direction:column;height:100%;width:100%;overflow:hidden}
.topbar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 13px;border-bottom:1px solid var(--oc-border);background:var(--oc-elevated);flex:none}
.brand{display:flex;align-items:center;gap:7px;min-width:0}
.title{font-size:13.5px;font-weight:600;white-space:nowrap}
.pill-state{font-size:11px;padding:1px 7px;border-radius:999px;background:var(--oc-muted-surface);color:var(--oc-muted);white-space:nowrap}
.pill-state.live{background:color-mix(in srgb,var(--oc-success) 16%,transparent);color:var(--oc-success);font-weight:600}
.top-acts{display:flex;align-items:center;gap:5px;flex:none}
.mode-top-select{height:25px;padding:0 7px;border:1px solid var(--oc-border);border-radius:999px;background:var(--oc-bg);font-size:11px;cursor:pointer}
.icon-pill{height:25px;padding:0 9px;border:1px solid var(--oc-border);border-radius:999px;background:var(--oc-bg);font-size:11.5px;cursor:pointer;display:inline-flex;align-items:center;gap:4px;white-space:nowrap}
.icon-pill:hover:not(:disabled){background:var(--oc-hover)}
.icon-pill:disabled{opacity:.45;cursor:default}
.dot{width:7px;height:7px;border-radius:50%;flex:none}
.dot.ok{background:var(--oc-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-success) 16%,transparent)}
.dot.warn{background:var(--oc-warning);box-shadow:0 0 0 3px color-mix(in srgb,var(--oc-warning) 16%,transparent)}
.dot.off{background:var(--oc-muted)}
.dot.err{background:var(--oc-error)}
.banner{padding:6px 14px;font-size:11.5px;background:color-mix(in srgb,var(--oc-warning) 14%,var(--oc-elevated));color:var(--oc-warning-text);border-bottom:1px solid var(--oc-border);flex:none}
.banner:empty{display:none}

/* Compact Live Screen Perception Strip */
.monitor{padding:9px 13px;border-bottom:1px solid var(--oc-border);background:color-mix(in srgb,var(--oc-elevated) 60%,var(--oc-bg));flex:none}
.mon-body{display:flex;gap:10px;align-items:center}
.thumb-box{width:88px;height:56px;border-radius:7px;border:1px solid var(--oc-border);background:var(--oc-bg);overflow:hidden;flex:none;position:relative;cursor:pointer;display:flex;align-items:center;justify-content:center;text-align:center;padding:3px}
.thumb-box img{width:100%;height:100%;object-fit:cover;display:block}
.thumb-badge{position:absolute;bottom:2px;right:2px;font-size:9px;padding:0 4px;border-radius:3px;background:rgb(0 0 0/.68);color:#fff}
.mon-info{display:flex;flex-direction:column;gap:5px;min-width:0;flex:1}
.focus-line{font-size:11.5px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.win-chips{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
.win-chip{height:20px;padding:0 6px;border:1px solid var(--oc-border);border-radius:5px;background:var(--oc-bg);font-size:10.5px;cursor:pointer;max-width:142px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.win-chip:hover{background:var(--oc-hover);border-color:var(--oc-primary)}

/* Recognition & Voice Stream */
.stream{flex:1;overflow-y:auto;padding:12px 13px;display:flex;flex-direction:column;gap:10px}
.welcome{margin:auto 0;padding:18px 15px;border:1px dashed var(--oc-border);border-radius:12px;background:var(--oc-elevated);display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px}
.welcome-orb{width:42px;height:42px;border-radius:50%;background:color-mix(in srgb,var(--oc-primary) 14%,transparent);color:var(--oc-primary);display:flex;align-items:center;justify-content:center}
.welcome-title{font-size:14px;font-weight:600}
.welcome-desc{font-size:12px;color:var(--oc-muted);max-width:300px}

.msg-row{display:flex;flex-direction:column;gap:3px}
.msg-row.user{align-items:flex-end}
.msg-row.assistant{align-items:flex-start}
.bubble-user{max-width:86%;padding:7px 11px;border-radius:12px 12px 3px 12px;background:var(--oc-primary);color:var(--oc-primary-fg);font-size:12.5px;white-space:pre-wrap}
.bubble-user.live-partial{opacity:.94;background:color-mix(in srgb,var(--oc-primary) 78%,var(--oc-elevated));border:1px dashed color-mix(in srgb,var(--oc-primary-fg) 48%,transparent)}
.bubble-sub{font-size:10.5px;color:var(--oc-muted)}
.card-msg{width:100%;padding:10px 12px;border-radius:11px;border:1px solid var(--oc-border);background:var(--oc-elevated);display:flex;flex-direction:column;gap:7px}
.card-msg.approval{border-color:color-mix(in srgb,var(--oc-warning) 55%,var(--oc-border))}
.card-msg.voice-ev{padding:7px 11px;background:color-mix(in srgb,var(--oc-success) 8%,var(--oc-elevated));border-color:color-mix(in srgb,var(--oc-success) 30%,var(--oc-border))}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.lane-tag{font-size:10.5px;font-weight:600;padding:1px 7px;border-radius:6px;background:var(--oc-muted-surface);color:var(--oc-muted)}
.lane-tag.rec{background:color-mix(in srgb,var(--oc-primary) 15%,transparent);color:var(--oc-fg)}
.card-text{font-size:12.5px;white-space:pre-wrap;line-height:1.5}
.card-thumb{width:100%;max-height:142px;object-fit:cover;border-radius:7px;border:1px solid var(--oc-border);cursor:pointer}

/* Goofy-Yet-Exquisitely-Crafted 7-Pose Designer Vinyl "小傻犇 Pilot" Mascot Card */
.mascot-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 11px;border-radius:13px;background:var(--oc-bg);border:1px solid var(--oc-border);position:relative}
.mascot-left{display:flex;align-items:center;gap:10px;min-width:0;cursor:pointer}
.mascot-avatar{width:62px;height:62px;flex:none;position:relative;display:flex;align-items:center;justify-content:center;border-radius:14px;background:radial-gradient(circle at 50% 44%,color-mix(in srgb,var(--oc-primary) 11%,transparent),transparent 74%)}
.sp-mascot-svg{width:100%;height:100%;overflow:visible;filter:drop-shadow(0 3px 6px rgb(0 0 0/.14));animation:spBob 2.5s ease-in-out infinite}
.voice-dock.live-call .sp-mascot-svg{animation:spBobFast 1.08s ease-in-out infinite}
.voice-dock.live-call .sp-mic-led{fill:#22C55E}
.mascot-avatar.poked .sp-mascot-svg,.sp-mascot-svg[data-pose="shock"]{animation:spHop .48s cubic-bezier(.2,.9,.3,1.2)}
@keyframes spBob{0%,100%{transform:translateY(0) rotate(-.8deg)}50%{transform:translateY(-4px) rotate(1.2deg)}}
@keyframes spBobFast{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-4px) scale(1.035)}}
@keyframes spHop{0%{transform:translateY(0)}32%{transform:translateY(-13px) scale(1.08) rotate(-6deg)}68%{transform:translateY(2px) scale(.95,1.04)}100%{transform:translateY(0)}}
.sp-m-shadow{transform-origin:64px 120.5px;animation:spShadow 2.5s ease-in-out infinite}
@keyframes spShadow{0%,100%{transform:scaleX(1);opacity:1}50%{transform:scaleX(.86);opacity:.72}}
.sp-head-rig{transform-origin:64px 90px;transition:transform .34s cubic-bezier(.3,1.3,.35,1)}
.sp-goggles{transform-origin:64px 38px;transform:rotate(-5.5deg);transition:transform .32s cubic-bezier(.3,1.3,.35,1)}
.sp-ear-l{transform-origin:42px 33px;animation:spEarL 3.2s ease-in-out infinite}
.sp-ear-r{transform-origin:86px 33px;animation:spEarR 2.7s ease-in-out infinite}
.voice-dock.live-call .sp-ear-l,.voice-dock.live-call .sp-ear-r,.sp-mascot-svg[data-pose="listen"] .sp-ear-l,.sp-mascot-svg[data-pose="listen"] .sp-ear-r{animation-duration:.65s}
@keyframes spEarL{0%,84%,100%{transform:rotate(0)}90%{transform:rotate(-12deg)}95%{transform:rotate(4deg)}}
@keyframes spEarR{0%,76%,100%{transform:rotate(0)}83%{transform:rotate(13deg)}90%{transform:rotate(-4deg)}}
.sp-eyes-blink{transform-origin:64px 59px;animation:spBlink 4.2s infinite}
@keyframes spBlink{0%,93%,98%,100%{transform:scaleY(1)}95.5%{transform:scaleY(.08)}}
.sp-pupils{transition:transform .28s ease;animation:spDerp 5.4s ease-in-out infinite}
@keyframes spDerp{0%,100%{transform:translate(0,0)}30%{transform:translate(2.2px,-1.5px)}65%{transform:translate(-2.2px,1.2px)}}
.sp-tooth{transform-origin:66px 84px}
.sp-drool{transform-origin:53.3px 82.6px;animation:spDroolYoYo 3.3s ease-in-out infinite}
@keyframes spDroolYoYo{0%,100%{transform:scaleY(.45)}58%{transform:scaleY(1.16)}70%{transform:scaleY(1.24)}86%{transform:scaleY(.32)}}
.sp-drool-drip{animation:spDripFall 3.3s ease-in infinite}
@keyframes spDripFall{0%,64%{opacity:0;transform:translateY(0) scale(.6)}70%{opacity:1;transform:translateY(1px) scale(1)}92%{opacity:0;transform:translateY(13px) scale(.75)}100%{opacity:0}}
.sp-hoof-l{transform-origin:49.5px 98px;animation:spKickL 1.6s ease-in-out infinite}
.sp-hoof-r{transform-origin:78.5px 98px;animation:spKickR 1.6s ease-in-out infinite .8s}
@keyframes spKickL{0%,100%{transform:rotate(0)}50%{transform:rotate(14deg) translateY(-1.8px)}}
@keyframes spKickR{0%,100%{transform:rotate(0)}50%{transform:rotate(-14deg) translateY(-1.8px)}}

/* Multi-Expression & Multi-Action Pose States */
.sp-eye-happy,.sp-pupils-shock,.sp-eyelids-doze,.sp-tongue,.sp-mouth-open,.sp-mouth-focus,.sp-prop-snot,.sp-prop-question,.sp-prop-stars,.sp-prop-shock{display:none}

/* Pose: slurp (吸溜哈喇子舔嘴) */
.sp-mascot-svg[data-pose="slurp"] .sp-drool-wrap{display:none}
.sp-mascot-svg[data-pose="slurp"] .sp-tongue{display:inline;transform-origin:53px 83px;animation:spLick .55s ease-in-out infinite}
.sp-mascot-svg[data-pose="slurp"] .sp-pupils{animation:none;transform:translate(-2.6px,2.4px)}
@keyframes spLick{0%,100%{transform:rotate(-6deg) scale(1)}50%{transform:rotate(10deg) scale(1.08,.92)}}

/* Pose: tilt (歪头冒问号偷瞄) */
.sp-mascot-svg[data-pose="tilt"] .sp-head-rig{transform:rotate(9.5deg)}
.sp-mascot-svg[data-pose="tilt"] .sp-pupils{animation:spPeek 1.8s ease-in-out infinite}
.sp-mascot-svg[data-pose="tilt"] .sp-drool-wrap{display:none}
.sp-mascot-svg[data-pose="tilt"] .sp-prop-question{display:inline;transform-origin:100px 18px;animation:spPopQ 1.3s ease-in-out infinite}
@keyframes spPeek{0%,100%{transform:translate(3.4px,-1.6px)}50%{transform:translate(-3px,-1.2px)}}
@keyframes spPopQ{0%,100%{transform:translateY(0) rotate(-4deg)}50%{transform:translateY(-3.5px) rotate(6deg)}}

/* Pose: doze (犯困半眯眼吹七彩鼻涕泡) */
.sp-mascot-svg[data-pose="doze"]{animation:spSleepBob 3.6s ease-in-out infinite}
.sp-mascot-svg[data-pose="doze"] .sp-head-rig{transform:translateY(2.5px) rotate(-3.5deg)}
.sp-mascot-svg[data-pose="doze"] .sp-eyes-blink{animation:none}
.sp-mascot-svg[data-pose="doze"] .sp-eyelids-doze{display:inline}
.sp-mascot-svg[data-pose="doze"] .sp-mouth-grin{display:none}
.sp-mascot-svg[data-pose="doze"] .sp-mouth-open{display:inline}
.sp-mascot-svg[data-pose="doze"] .sp-prop-snot{display:inline}
.sp-mascot-svg[data-pose="doze"] .sp-snot-ball{transform-origin:51px 74px;animation:spSnotBreath 2.4s ease-in-out infinite}
.sp-mascot-svg[data-pose="doze"] .sp-zzz{animation:spZzzFloat 2.4s ease-in-out infinite}
.sp-mascot-svg[data-pose="doze"] .sp-hoof-l,.sp-mascot-svg[data-pose="doze"] .sp-hoof-r{animation-duration:3.4s}
@keyframes spSleepBob{0%,100%{transform:translateY(0)}50%{transform:translateY(2px)}}
@keyframes spSnotBreath{0%,100%{transform:scale(.52)}55%{transform:scale(1.12)}80%{transform:scale(.95)}}
@keyframes spZzzFloat{0%,100%{transform:translate(0,1px);opacity:.55}50%{transform:translate(2px,-4px);opacity:1}}

/* Pose: goggles (拉下护目镜认真巡检/盯屏) */
.sp-mascot-svg[data-pose="goggles"] .sp-eye-open{display:none}
.sp-mascot-svg[data-pose="goggles"] .sp-goggles{transform:translateY(19.5px) rotate(0deg)}
.mascot-avatar.female{width:64px;height:102px;background:radial-gradient(circle at 50% 35%,color-mix(in srgb,var(--oc-primary) 14%,transparent),transparent 76%)}
.sp-f-stage{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:visible}
.sp-xmb-hidden{display:none!important}
.sp-mascot-svg.sp-mascot-female{width:100%;height:100%;object-fit:contain;pointer-events:none;filter:drop-shadow(0 4px 10px rgb(0 0 0/.22));transform-origin:center bottom;transition:filter .25s ease}
.sp-mascot-svg.sp-mascot-female[data-pose="listen"]{filter:drop-shadow(0 0 8px rgb(34 197 94/.55))}
.sp-mascot-svg.sp-mascot-female[data-pose="talk"]{filter:drop-shadow(0 0 10px rgb(34 197 94/.78))}
.sp-mascot-svg.sp-mascot-female[data-pose="thinking"]{filter:drop-shadow(0 0 9px rgb(251 191 36/.68))}
.sp-mascot-svg.sp-mascot-female[data-pose="goggles"]{filter:drop-shadow(0 0 10px rgb(56 189 248/.72))}
.sp-mascot-svg.sp-mascot-female[data-pose="happy"]{filter:drop-shadow(0 0 10px rgb(251 113 133/.78))}
.sp-mascot-svg.sp-mascot-female[data-pose="shock"]{filter:drop-shadow(0 0 11px rgb(251 146 60/.88))}
.sp-mascot-svg.sp-mascot-female[data-pose="doze"]{filter:drop-shadow(0 4px 10px rgb(125 211 252/.32))}
@keyframes spFBob{0%,100%{transform:translateY(0)}50%{transform:translateY(-2px)}}
@keyframes spFTilt{0%,100%{transform:rotate(0)}40%,65%{transform:translateY(-2px) rotate(4.5deg)}}
@keyframes spFListen{0%,100%{transform:scale(1)}50%{transform:translateY(-3px) scale(1.03)}}
@keyframes spFTalk{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px) scale(1.02)}}
@keyframes spFThink{0%,100%{transform:rotate(-2.5deg)}50%{transform:rotate(2.5deg)}}
@keyframes spFHappy{0%,100%{transform:translateY(0)}45%{transform:translateY(-7px) scale(1.05)}}
@keyframes spFShock{0%{transform:scale(1)}30%{transform:translateY(-8px) scale(1.1,.92)}100%{transform:translateY(0) scale(1)}}
@keyframes spFDoze{0%,100%{transform:rotate(-3deg)}50%{transform:translateY(2px) rotate(-1.5deg)}}
.sp-f-fx{position:absolute;inset:0;pointer-events:none;z-index:3}
.sp-f-fx .fx-i{position:absolute;opacity:0}
.sp-f-fx .fx-sa{top:6px;left:0;font-size:10px;color:#F59E0B}
.sp-f-stage[data-pose="derp"] .fx-sa,.sp-f-stage[data-pose="tilt"] .fx-sa{animation:spFxTw 2.5s ease-in-out infinite}
.sp-f-fx .fx-eq{top:2px;right:-2px;display:flex;align-items:flex-end;gap:1.5px;height:12px}
.sp-f-fx .fx-eq i{display:block;width:2.5px;border-radius:2px;background:#22C55E;height:4px}
.sp-f-stage[data-pose="listen"] .fx-eq,.sp-f-stage[data-pose="talk"] .fx-eq{opacity:1}
.sp-f-stage[data-pose="listen"] .fx-eq i:nth-child(1),.sp-f-stage[data-pose="talk"] .fx-eq i:nth-child(1){animation:spFxB .55s ease-in-out infinite}
.sp-f-stage[data-pose="listen"] .fx-eq i:nth-child(2),.sp-f-stage[data-pose="talk"] .fx-eq i:nth-child(2){animation:spFxB .42s ease-in-out .12s infinite}
.sp-f-stage[data-pose="listen"] .fx-eq i:nth-child(3),.sp-f-stage[data-pose="talk"] .fx-eq i:nth-child(3){animation:spFxB .6s ease-in-out .22s infinite}
.sp-f-fx .fx-na{top:10px;left:-2px;font-size:12px;color:#22C55E;font-weight:700}
.sp-f-stage[data-pose="talk"] .fx-na{animation:spFxUp 1.2s ease-out infinite}
.sp-f-fx .fx-sc{left:2px;right:2px;top:10px;height:2px;background:#38BDF8;box-shadow:0 0 8px #38BDF8}
.sp-f-stage[data-pose="goggles"] .fx-sc{animation:spFxSc 1.5s ease-in-out infinite}
.sp-f-fx .fx-th{top:0;right:-2px;display:flex;gap:2px;padding:2px 4px;border-radius:999px;background:rgba(28,25,23,.85);border:1px solid #FBBF24}
.sp-f-fx .fx-th i{width:3.5px;height:3.5px;border-radius:50%;background:#FCD34D}
.sp-f-stage[data-pose="thinking"] .fx-th{opacity:1}
.sp-f-stage[data-pose="thinking"] .fx-th i:nth-child(1){animation:spFxD .9s ease-in-out infinite}
.sp-f-stage[data-pose="thinking"] .fx-th i:nth-child(2){animation:spFxD .9s ease-in-out .16s infinite}
.sp-f-stage[data-pose="thinking"] .fx-th i:nth-child(3){animation:spFxD .9s ease-in-out .32s infinite}
.sp-f-fx .fx-ht{top:6px;left:0;font-size:12px;color:#FB7185}
.sp-f-stage[data-pose="happy"] .fx-ht{animation:spFxUp 1.1s ease-out infinite}
.sp-f-fx .fx-sh{top:-2px;right:2px;font-size:14px;font-weight:800;color:#F97316}
.sp-f-stage[data-pose="shock"] .fx-sh{animation:spFxTw .5s ease-out infinite}
.sp-f-fx .fx-z{top:4px;right:0;font-size:11px;font-weight:800;color:#38BDF8}
.sp-f-stage[data-pose="doze"] .fx-z{animation:spFxUp 2.1s ease-in-out infinite}
@keyframes spFxTw{0%,100%{opacity:0;transform:scale(.5)}50%{opacity:1;transform:scale(1.15)}}
@keyframes spFxB{0%,100%{height:4px}50%{height:12px}}
@keyframes spFxUp{0%{opacity:0;transform:translateY(4px)}30%{opacity:1}100%{opacity:0;transform:translateY(-14px)}}
@keyframes spFxSc{0%{opacity:0;top:10px}20%,80%{opacity:.95}100%{opacity:0;top:90px}}
@keyframes spFxD{0%,100%{opacity:.4;transform:translateY(0)}50%{opacity:1;transform:translateY(-2.5px)}}
.sp-mascot-svg.sp-mascot-female .sp-head-rig{transform-origin:62.6px 39px}
.sp-mascot-svg.sp-mascot-female .sp-goggles{transform-origin:62.6px 15px;transform:rotate(0deg)}
.sp-mascot-svg.sp-mascot-female .sp-ear-l{transform-origin:49px 17px}
.sp-mascot-svg.sp-mascot-female .sp-ear-r{transform-origin:76px 17px}
.sp-mascot-svg.sp-mascot-female .sp-eyes-blink{transform-origin:62.6px 27px}
.sp-mascot-svg.sp-mascot-female .sp-hoof-l{transform-origin:55px 72px}
.sp-mascot-svg.sp-mascot-female .sp-hoof-r{transform-origin:69px 72px}
.sp-mascot-svg.sp-mascot-female[data-pose="goggles"] .sp-goggles{transform:translateY(12.6px) rotate(0deg)}
.sp-mascot-svg.sp-mascot-female[data-pose="shock"] .sp-goggles{transform:translateY(-2.5px) rotate(5deg)}
.sp-mascot-svg[data-pose="goggles"] .sp-lens-glint{animation:spLensSweep 1.35s ease-in-out infinite}
.sp-mascot-svg[data-pose="goggles"] .sp-mouth-grin{display:none}
.sp-mascot-svg[data-pose="goggles"] .sp-mouth-focus{display:inline}
@keyframes spLensSweep{0%,100%{transform:translateX(-1.5px);opacity:.42}50%{transform:translateX(3px);opacity:.86}}

/* Pose: happy (弯眼得意晃牛角踢踏舞) */
.sp-mascot-svg[data-pose="happy"] .sp-eye-open{display:none}
.sp-mascot-svg[data-pose="happy"] .sp-eye-happy{display:inline}
.sp-mascot-svg[data-pose="happy"] .sp-drool-wrap{display:none}
.sp-mascot-svg[data-pose="happy"] .sp-prop-stars{display:inline;transform-origin:64px 16px;animation:spTwinkle .9s ease-in-out infinite}
.sp-mascot-svg[data-pose="happy"] .sp-head-rig{animation:spHappySway .85s ease-in-out infinite}
.sp-mascot-svg[data-pose="happy"] .sp-hoof-l,.sp-mascot-svg[data-pose="happy"] .sp-hoof-r{animation-duration:.62s}
@keyframes spHappySway{0%,100%{transform:rotate(-6deg)}50%{transform:rotate(6deg)}}
@keyframes spTwinkle{0%,100%{transform:scale(.88);opacity:.75}50%{transform:scale(1.12);opacity:1}}

/* Pose: shock (被戳受惊瞪眼炸毛) */
.sp-mascot-svg[data-pose="shock"] .sp-eyes-blink{animation:none}
.sp-mascot-svg[data-pose="shock"] .sp-pupils{display:none}
.sp-mascot-svg[data-pose="shock"] .sp-pupils-shock{display:inline}
.sp-mascot-svg[data-pose="shock"] .sp-mouth-grin{display:none}
.sp-mascot-svg[data-pose="shock"] .sp-mouth-open{display:inline}
.sp-mascot-svg[data-pose="shock"] .sp-goggles{transform:translateY(-3.5px) rotate(7.5deg)}
.sp-mascot-svg[data-pose="shock"] .sp-prop-shock{display:inline}

/* Pose: listen & talk (语音聆听竖耳 / 播报说话张合嘴) */
.sp-mascot-svg[data-pose="listen"] .sp-drool-wrap{display:none}
.sp-mascot-svg[data-pose="listen"] .sp-head-rig{transform:rotate(-2.5deg)}
.sp-mascot-svg[data-pose="talk"] .sp-drool-wrap{display:none}
.sp-mascot-svg[data-pose="talk"] .sp-mouth-grin{animation:spTalkClosed .34s steps(1,end) infinite}
.sp-mascot-svg[data-pose="talk"] .sp-mouth-open{display:inline;animation:spTalkOpen .34s steps(1,end) infinite}
@keyframes spTalkClosed{0%,49%{opacity:0}50%,100%{opacity:1}}
@keyframes spTalkOpen{0%,49%{opacity:1}50%,100%{opacity:0}}
.mascot-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.mascot-name{font-size:12px;font-weight:600;display:flex;align-items:center;gap:5px}
.mascot-mood{font-size:11px;color:var(--oc-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.float-pill{height:27px;padding:0 9px;border-radius:999px;border:1px solid var(--oc-border);background:var(--oc-elevated);font-size:11px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;flex:none}
.float-pill:hover:not(:disabled){background:var(--oc-hover)}
.float-pill.on{border-color:color-mix(in srgb,var(--oc-primary) 55%,var(--oc-border));background:color-mix(in srgb,var(--oc-primary) 13%,transparent);color:var(--oc-fg);font-weight:600}
.float-pill.interrupt{border-color:#d94236;background:#d94236;color:#fff;font-weight:600}
.float-pill.interrupt:hover{filter:brightness(1.08)}
.autohide-row{display:flex;align-items:center;justify-content:center;gap:6px;font-size:11px;color:var(--oc-muted);cursor:pointer;user-select:none}
.autohide-row input{accent-color:var(--oc-primary);margin:0;cursor:pointer}

/* HERO VOICE COMPANION DOCK (Prominent Start / Stop Voice Stage) */
.voice-dock{flex:none;padding:12px 14px 13px;border-top:1px solid var(--oc-border);background:var(--oc-elevated);display:flex;flex-direction:column;gap:9px}
.voice-dock.live-call{background:color-mix(in srgb,var(--oc-success) 6%,var(--oc-elevated));border-top-color:color-mix(in srgb,var(--oc-success) 35%,var(--oc-border))}
.voice-hint{font-size:11.5px;color:var(--oc-muted);text-align:center}

.voice-live-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;border-radius:9px;background:var(--oc-bg);border:1px solid color-mix(in srgb,var(--oc-success) 35%,var(--oc-border))}
.wave-wrap{display:flex;align-items:center;gap:8px;min-width:0}
.wave-bars{display:flex;align-items:center;gap:2.5px;height:18px}
.wave-bar{width:3px;border-radius:2px;background:var(--oc-success);animation:spWave 1.05s ease-in-out infinite}
.wave-bar:nth-child(1){height:7px;animation-delay:0s}
.wave-bar:nth-child(2){height:14px;animation-delay:.15s}
.wave-bar:nth-child(3){height:18px;animation-delay:.3s}
.wave-bar:nth-child(4){height:11px;animation-delay:.45s}
.wave-bar:nth-child(5){height:16px;animation-delay:.2s}
.wave-bar:nth-child(6){height:8px;animation-delay:.35s}
@keyframes spWave{0%,100%{transform:scaleY(.45);opacity:.65}50%{transform:scaleY(1);opacity:1}}
.voice-live-text{font-size:12px;font-weight:600;color:var(--oc-success);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.voice-timer{font-family:var(--oc-mono);font-size:12px;font-weight:600;color:var(--oc-fg);flex:none}

.hero-voice-btn{width:100%;height:50px;border:none;border-radius:13px;display:flex;align-items:center;justify-content:center;gap:9px;font-size:15px;font-weight:600;letter-spacing:.01em;cursor:pointer;transition:transform .08s,filter .15s}
.hero-voice-btn:active:not(:disabled){transform:scale(.99)}
.hero-voice-btn:disabled{opacity:.5;cursor:default}
.hero-voice-btn.start{background:var(--oc-primary);color:var(--oc-primary-fg);box-shadow:0 4px 14px color-mix(in srgb,var(--oc-primary) 28%,transparent)}
.hero-voice-btn.start:hover:not(:disabled){filter:brightness(1.05)}
.hero-voice-btn.stop{background:#d94236;color:#fff;box-shadow:0 4px 14px rgb(217 66 54/.28)}
.hero-voice-btn.stop:hover:not(:disabled){filter:brightness(1.06)}

.dock-subrow{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:0 2px}
.sub-link{border:none;background:transparent;padding:2px 5px;font-size:11.5px;color:var(--oc-muted);cursor:pointer;display:inline-flex;align-items:center;gap:4px;border-radius:5px}
.sub-link:hover{color:var(--oc-fg);background:var(--oc-hover)}

/* Collapsed-by-default Secondary Text Fallback Bar */
.text-drawer{display:flex;gap:6px;align-items:center;padding-top:2px}
.text-input-slim{flex:1;height:32px;padding:0 10px;border:1px solid var(--oc-border);border-radius:8px;background:var(--oc-bg);font-size:12px;outline:none}
.text-input-slim:focus{border-color:var(--oc-primary)}
.send-slim{height:32px;padding:0 11px;border:1px solid var(--oc-border);border-radius:8px;background:var(--oc-bg);font-size:12px;font-weight:600;cursor:pointer;flex:none}
.send-slim:hover:not(:disabled){background:var(--oc-hover)}

/* Settings Drawer */
.settings-pane{flex:1;overflow-y:auto;padding:12px 14px;display:flex;flex-direction:column;gap:10px}
.card{display:flex;flex-direction:column;gap:8px;padding:11px 12px;border:1px solid var(--oc-border);border-radius:9px;background:var(--oc-elevated)}
.row{display:flex;align-items:center;gap:7px;min-width:0}
.row.between{justify-content:space-between}
.sec-title{font-size:12px;font-weight:600}
.meta{font-size:11.5px;color:var(--oc-muted)}
.acts{display:flex;flex-wrap:wrap;gap:6px}
.btn{height:26px;padding:0 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);font-size:11.5px;cursor:pointer;white-space:nowrap}
.btn:hover:not(:disabled){background:var(--oc-hover)}
.btn.pri{background:var(--oc-primary);border-color:transparent;color:var(--oc-primary-fg);font-weight:600}
.btn.danger{color:var(--oc-error-text);border-color:color-mix(in srgb,var(--oc-error-text) 32%,var(--oc-border))}
.sw{appearance:none;flex:none;width:31px;height:18px;margin:0;border-radius:9px;background:var(--oc-muted-surface);position:relative;cursor:pointer}
.sw::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--oc-elevated);transition:left .15s}
.sw:checked{background:var(--oc-success)}
.sw:checked::after{left:15px}
.mode-list{display:flex;flex-direction:column;gap:5px}
.mode-btn{display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg);text-align:left;font-size:11.5px;cursor:pointer}
.mode-btn.active{border-color:var(--oc-primary);background:color-mix(in srgb,var(--oc-primary) 12%,transparent);font-weight:600}
.probe{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border:1px solid var(--oc-border);border-radius:7px;background:var(--oc-bg)}
.hidden{display:none!important}
`;

const styleEl = document.createElement('style');
styleEl.textContent = css;
document.head.append(styleEl);

root.innerHTML = `
  <div class="shell">
    <header id="sp-topbar" class="topbar">
      <div class="brand">
        <span id="sp-dot" class="dot off"></span>
        <span id="sp-title" class="title"></span>
        <span id="sp-pill" class="pill-state"></span>
      </div>
      <div id="sp-top-main-acts" class="top-acts">
        <select id="sp-mode-select" class="mode-top-select"></select>
        <button type="button" id="sp-scan-btn" class="icon-pill" data-act="recognize"></button>
        <button type="button" id="sp-gear-btn" class="icon-pill" data-tab="settings"></button>
      </div>
      <div id="sp-top-settings-acts" class="top-acts hidden">
        <button type="button" id="sp-back-btn" class="icon-pill" data-tab="main"></button>
      </div>
    </header>
    <div id="sp-banner" class="banner"></div>
    <section id="sp-monitor" class="monitor"></section>
    <main id="sp-stream" class="stream"></main>
    <section id="sp-settings" class="settings-pane hidden"></section>
    <footer id="sp-voice-dock" class="voice-dock">
      <div id="sp-voice-stage"></div>
      <div id="sp-text-drawer" class="text-drawer hidden">
        <input type="text" id="sp-input" class="text-input-slim" />
        <button type="button" id="sp-send" class="send-slim"></button>
      </div>
      <div class="dock-subrow">
        <button type="button" id="sp-kb-toggle" class="sub-link"></button>
        <button type="button" id="sp-clear-btn" class="sub-link"></button>
      </div>
    </footer>
  </div>
`;

const dotEl = document.getElementById('sp-dot')!;
const titleEl = document.getElementById('sp-title')!;
const pillEl = document.getElementById('sp-pill')!;
const topMainActsEl = document.getElementById('sp-top-main-acts')!;
const topSettingsActsEl = document.getElementById('sp-top-settings-acts')!;
const modeSelectEl = document.getElementById('sp-mode-select') as HTMLSelectElement;
const scanBtnEl = document.getElementById('sp-scan-btn') as HTMLButtonElement;
const gearBtnEl = document.getElementById('sp-gear-btn') as HTMLButtonElement;
const backBtnEl = document.getElementById('sp-back-btn') as HTMLButtonElement;
const bannerEl = document.getElementById('sp-banner')!;
const monitorEl = document.getElementById('sp-monitor')!;
const streamEl = document.getElementById('sp-stream')!;
const settingsEl = document.getElementById('sp-settings')!;
const voiceDockEl = document.getElementById('sp-voice-dock')!;
const voiceStageEl = document.getElementById('sp-voice-stage')!;
const textDrawerEl = document.getElementById('sp-text-drawer')!;
const kbToggleEl = document.getElementById('sp-kb-toggle') as HTMLButtonElement;
const clearBtnEl = document.getElementById('sp-clear-btn') as HTMLButtonElement;
const inputEl = document.getElementById('sp-input') as HTMLInputElement;
const sendBtnEl = document.getElementById('sp-send') as HTMLButtonElement;

let statusView: PilotStatusView | null = null;
let activeTab: 'main' | 'settings' = 'main';
let showTextFallback = false;
let busyAction: string | null = null;
let connectionLost = false;
let lastError: string | null = null;
let autoRecognizedOnce = false;
let renderedLocale = '';
let lastRenderedFeedKey = '';
let lastRenderedMonitorKey = '';
let lastRenderedSettingsKey = '';
let lastRenderedPersona: PilotMascotPersona | null = null;
let statusSyncEpoch = 0;
const readCachedPersona = (): PilotMascotPersona => {
  try {
    return window.localStorage.getItem('superpilot.mascotPersona') === 'female' ? 'female' : 'male';
  } catch {
    return 'male';
  }
};
const writeCachedPersona = (p: PilotMascotPersona): void => {
  try {
    window.localStorage.setItem('superpilot.mascotPersona', p);
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
};
let lastFeedCount = 0;
let isImeComposing = false;
let localVoiceStartMs: number | null = null;
let autoHidePref = false;
let pokeQuip: string | null = null;
let pokePose: MascotPose | null = null;
let pokeIndex = 0;
let pokeTimer: ReturnType<typeof setTimeout> | null = null;
let celebrateUntil = 0;
let idleStepIndex = 0;
let idleTheaterTimer: ReturnType<typeof setTimeout> | null = null;
let voiceStageMounted = false;

const IDLE_THEATER_STEPS: Array<{ pose: MascotPose; ms: number; mood: string }> = [
  { pose: 'derp', ms: 4400, mood: 'mood1' },
  { pose: 'slurp', ms: 2600, mood: 'mood2' },
  { pose: 'tilt', ms: 3800, mood: 'mood3' },
  { pose: 'goggles', ms: 3200, mood: 'mood4' },
  { pose: 'doze', ms: 4500, mood: 'mood5' },
  { pose: 'happy', ms: 3100, mood: 'mood6' },
];

const POKE_REACTIONS: Array<{ pose: MascotPose; quip: string }> = [
  { pose: 'shock', quip: 'quip1' },
  { pose: 'happy', quip: 'quip2' },
  { pose: 'goggles', quip: 'quip3' },
  { pose: 'slurp', quip: 'quip4' },
  { pose: 'tilt', quip: 'quip5' },
  { pose: 'doze', quip: 'quip6' },
];

interface MascotMoodState {
  pose: MascotPose;
  mood: string;
}

const computeActiveMascotState = (view: PilotStatusView | null): MascotMoodState => {
  if (pokePose && pokeQuip) {
    return { pose: pokePose, mood: t(pokeQuip) };
  }
  const voiceLive = Boolean(view?.micActive);
  const transcribing = voiceLive && Boolean(view?.voiceTelemetry.transcribing);
  const speaking = Boolean(view?.ttsSpeaking) || (voiceLive && (Boolean(view?.voiceTelemetry.speechActive) || transcribing));
  if (busyAction === 'recognize' || busyAction === 'chat' || busyAction === 'highlight' || view?.agentLoopStep) {
    return {
      pose: 'goggles',
      mood: view?.agentLoopStep || t('acting'),
    };
  }
  if (Date.now() < celebrateUntil) {
    return { pose: 'happy', mood: t('celebrating') };
  }
  if (transcribing) {
    return { pose: 'thinking', mood: t('voiceTranscribingStatus') };
  }
  if (speaking) {
    return { pose: 'talk', mood: t('mascotMoodSpeaking') };
  }
  if (voiceLive) {
    return { pose: 'listen', mood: t('mascotMoodListening') };
  }
  if (view?.watchActive) {
    return { pose: 'goggles', mood: t('mascotMoodWatching') };
  }
  const step = IDLE_THEATER_STEPS[idleStepIndex % IDLE_THEATER_STEPS.length];
  return { pose: step.pose, mood: t(step.mood) };
};

const syncAllMascotPoses = (): void => {
  const { pose, mood } = computeActiveMascotState(statusView);
  document.querySelectorAll<Element>('.sp-mascot-svg, .sp-f-stage').forEach((svg) => {
    if (svg.getAttribute('data-pose') !== pose) {
      svg.setAttribute('data-pose', pose);
    }
  });
  const fCanvas = document.querySelector<HTMLCanvasElement>('canvas.sp-xmb-cv');
  const fImg = document.querySelector('img.sp-xmb-img');
  if (fCanvas || fImg instanceof HTMLImageElement) {
    const nextKey = resolveXmbPoseKey(pose);
    if (nextKey !== xmbSegKey) {
      xmbSegKey = nextKey;
      const vid = ensureXmbVideo();
      if (vid && vid.readyState >= 1) {
        vid.currentTime = XIAOMEIBEN_VIDEO_SEGMENTS[nextKey][0];
      }
    }
    if (fImg instanceof HTMLImageElement) {
      const nextSrc = XIAOMEIBEN_POSES[nextKey] || XIAOMEIBEN_DATA_URL;
      if (fImg.getAttribute('data-xmb-key') !== nextKey) {
        fImg.setAttribute('data-xmb-key', nextKey);
        fImg.src = nextSrc;
      }
    }
    if (fCanvas) {
      ensureXmbVideoRunning();
    }
  } else if (xmbVideoEl && !xmbVideoEl.paused) {
    xmbVideoEl.pause();
    if (xmbRafId) {
      cancelAnimationFrame(xmbRafId);
      xmbRafId = 0;
    }
  }
  const moodNode = document.getElementById('sp-mascot-mood');
  if (moodNode && moodNode.textContent !== mood) {
    moodNode.textContent = mood;
  }
};

const scheduleNextIdleTheaterStep = (): void => {
  if (idleTheaterTimer) clearTimeout(idleTheaterTimer);
  const step = IDLE_THEATER_STEPS[idleStepIndex % IDLE_THEATER_STEPS.length];
  idleTheaterTimer = setTimeout(() => {
    if (!document.hidden) {
      idleStepIndex = (idleStepIndex + 1) % IDLE_THEATER_STEPS.length;
      syncAllMascotPoses();
    }
    scheduleNextIdleTheaterStep();
  }, step.ms);
};

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const formatRichText = (text: string): string =>
  escapeHtml(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');

const formatElapsed = (startIsoOrMs: string | number | null): string => {
  const startMs =
    typeof startIsoOrMs === 'number'
      ? startIsoOrMs
      : startIsoOrMs
        ? Date.parse(startIsoOrMs)
        : Date.now();
  const totalSec = Math.max(0, Math.floor((Date.now() - (Number.isFinite(startMs) ? startMs : Date.now())) / 1000));
  const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const ss = String(totalSec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
};

const dotTone = (view: PilotStatusView | null): string => {
  if (busyAction === 'restart') return 'ok';
  if (!view || connectionLost) return 'warn';
  if (view.readiness === 'ready') return 'ok';
  if (view.readiness === 'permissions_required') return 'warn';
  if (view.readiness === 'binary_missing') return 'err';
  return 'off';
};

const statePillText = (view: PilotStatusView | null): string => {
  if (!view) return '…';
  if (view.micActive) return t('stateListening');
  if (view.watchActive) return t('stateWatching');
  if (view.readiness === 'ready') return t('stateReady');
  if (view.readiness === 'permissions_required') return t('statePermNeeded');
  if (view.readiness === 'binary_missing') return t('stateMissing');
  if (view.readiness === 'enterprise_blocked') return t('stateEnterprise');
  return t('stateStopped');
};

const safeReferrerOrigin = (): string => {
  try {
    if (!document.referrer) return '';
    const u = new URL(document.referrer);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.origin : '';
  } catch {
    return '';
  }
};
const isNetworkDisconnectError = (msg: string): boolean =>
  /request failed|failed to fetch|load failed|networkerror/i.test(msg);

let statusPollInFlight = false;
let actionSeq = 0;

const loadStatus = async (): Promise<void> => {
  if (statusPollInFlight) return;
  statusPollInFlight = true;
  const seq = statusSyncEpoch;
  try {
    const res = await host.request({ method: 'GET', path: '/api/superpilot/status' });
    if (seq !== statusSyncEpoch) return;
    if (res.status < 400) {
      const parsed = parsePilotStatus(res.body);
      if (parsed) {
        statusView = parsed;
        writeCachedPersona(parsed.mascotPersona === 'female' ? 'female' : 'male');
        if (parsed.micActive && !localVoiceStartMs) {
          localVoiceStartMs = parsed.voiceSessionStartedAt ? Date.parse(parsed.voiceSessionStartedAt) : Date.now();
        } else if (!parsed.micActive) {
          localVoiceStartMs = null;
        }
        connectionLost = false;
        lastError = null;
        render();
        if (!autoRecognizedOnce && parsed.readiness === 'ready' && !parsed.perception) {
          autoRecognizedOnce = true;
          void runAction('auto-recognize', '/api/superpilot/recognize', { recordInFeed: true });
        }
        return;
      }
    }
    lastError = `HTTP ${res.status}`;
  } catch (err) {
    if (seq !== statusSyncEpoch) return;
    const msg = err instanceof Error ? err.message : String(err);
    if (isNetworkDisconnectError(msg)) {
      connectionLost = true;
      lastError = null;
    } else {
      lastError = msg;
    }
  } finally {
    statusPollInFlight = false;
  }
  render();
};

const runAction = async (
  name: string,
  apiPath: string,
  payload?: Record<string, unknown>,
  scrollStreamToBottom = false,
): Promise<{ ok: boolean; raw: Record<string, unknown> | null }> => {
  const isPreemptive = name === 'estop' || name === 'voice-stop' || name === 'chat';
  if (busyAction && !isPreemptive) return { ok: false, raw: null };
  const myEpoch = ++statusSyncEpoch;
  const myToken = ++actionSeq;
  busyAction = name;
  lastError = null;
  render();
  let ok = false;
  let raw: Record<string, unknown> | null = null;
  try {
    const res = await host.request({
      method: 'POST',
      path: apiPath,
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (res.status >= 400) {
      throw new Error(`HTTP ${res.status}`);
    }
    ok = true;
    try {
      const parsedJson = res.body ? JSON.parse(res.body) : null;
      if (parsedJson && typeof parsedJson === 'object' && !Array.isArray(parsedJson)) {
        raw = parsedJson as Record<string, unknown>;
      }
    } catch {}
    if (myEpoch !== statusSyncEpoch) {
      return { ok, raw };
    }
    connectionLost = false;
    const updated = parsePilotStatus(res.body);
    if (updated) {
      statusSyncEpoch += 1;
      statusView = updated;
      writeCachedPersona(updated.mascotPersona === 'female' ? 'female' : 'male');
      if (updated.micActive && !localVoiceStartMs) {
        localVoiceStartMs = updated.voiceSessionStartedAt ? Date.parse(updated.voiceSessionStartedAt) : Date.now();
      } else if (!updated.micActive) {
        localVoiceStartMs = null;
      }
    } else {
      await loadStatus();
    }
    if (name === 'restart' && statusView?.running) {
      void host.toast({ kind: 'success', message: t('toastRestarted') }).catch(() => {});
    } else if (name === 'start' && statusView?.running) {
      void host.toast({ kind: 'success', message: t('toastStarted') }).catch(() => {});
    } else if (name === 'stop' && !statusView?.running) {
      void host.toast({ kind: 'info', message: t('toastStopped') }).catch(() => {});
    }
  } catch (err) {
    if (myEpoch === statusSyncEpoch) {
      const msg = err instanceof Error ? err.message : String(err);
      if (isNetworkDisconnectError(msg)) {
        connectionLost = true;
      } else {
        lastError = msg;
        lastRenderedSettingsKey = '';
        void host.toast({ kind: 'error', message: t('actionFailed') }).catch(() => {});
      }
    }
  } finally {
    if (myToken === actionSeq) {
      busyAction = null;
      render(scrollStreamToBottom);
    }
  }
  return { ok, raw };
};

const renderWindowChips = (windows: DetectedWindowInfo[]): string => {
  if (!windows.length) return '';
  return `<div class="win-chips">
    ${windows
      .slice(0, 3)
      .map((w) => {
        const label = `${w.owner_name}${w.window_title && !w.masked ? ` · ${w.window_title.slice(0, 9)}` : ''}`;
        return `<button type="button" class="win-chip" data-highlight-win="${escapeHtml(w.owner_name)}" title="${escapeHtml(t('clickToHighlight'))} ${escapeHtml(label)}">${SVG.target} ${escapeHtml(label)}</button>`;
      })
      .join('')}
  </div>`;
};

const renderFeedItem = (item: PilotFeedItem, disabled: boolean): string => {
  if (item.kind === 'user') {
    return `<div class="msg-row user">
      <div class="bubble-user">${item.viaVoice ? `${SVG.micSmall} ` : ''}${escapeHtml(item.text)}</div>
      ${item.viaVoice ? `<span class="bubble-sub">${escapeHtml(t('viaVoiceTag'))}</span>` : ''}
    </div>`;
  }

  if (item.kind === 'voice_event') {
    return `<div class="msg-row assistant">
      <div class="card-msg voice-ev">
        <div class="card-head">
          <span class="lane-tag rec">${SVG.micSmall} ${escapeHtml(item.lane || 'Voice')}</span>
        </div>
        <div class="card-text">${formatRichText(item.text)}</div>
      </div>
    </div>`;
  }

  if (item.kind === 'recognition') {
    return `<div class="msg-row assistant">
      <div class="card-msg">
        <div class="card-head">
          <span class="lane-tag rec">${SVG.eye} ${escapeHtml(item.title || t('monitorTitle'))}</span>
          ${item.resolution ? `<span class="bubble-sub">${escapeHtml(item.resolution)}</span>` : ''}
        </div>
        ${item.thumbnailDataUrl ? `<img class="card-thumb" data-act="recognize" src="${item.thumbnailDataUrl}" alt="screen" />` : ''}
        <div class="card-text">${formatRichText(item.text)}</div>
        ${item.windows?.length ? renderWindowChips(item.windows) : ''}
      </div>
    </div>`;
  }

  if (item.kind === 'approval') {
    const state = item.approvalState || 'pending';
    return `<div class="msg-row assistant">
      <div class="card-msg approval">
        <div class="card-head">
          <span class="lane-tag">${SVG.shield} ${escapeHtml(item.lane || 'SafetyGate')}</span>
          ${state !== 'pending' ? `<span class="bubble-sub">${escapeHtml(t(`${state}Badge`))}</span>` : ''}
        </div>
        <div class="card-text">${formatRichText(item.text)}</div>
        ${
          state === 'pending' && item.ticketId
            ? `<div class="acts">
                <button type="button" class="btn pri" data-approve-ticket="${escapeHtml(item.ticketId)}" ${disabled ? 'disabled' : ''}>${escapeHtml(t('approveBtn'))}</button>
                <button type="button" class="btn" data-reject-ticket="${escapeHtml(item.ticketId)}" ${disabled ? 'disabled' : ''}>${escapeHtml(t('rejectBtn'))}</button>
              </div>`
            : ''
        }
      </div>
    </div>`;
  }

  if (item.kind === 'workspace') {
    return `<div class="msg-row assistant">
      <div class="card-msg">
        <div class="card-head">
          <span class="lane-tag">${SVG.bolt} ${escapeHtml(item.lane || 'Workspace')}</span>
        </div>
        <div class="card-text">${formatRichText(item.text)}</div>
        ${
          item.composeText
            ? `<div class="acts">
                <button type="button" class="btn pri" data-compose="${escapeHtml(item.composeText)}">↗ ${escapeHtml(t('composeToMain'))}</button>
              </div>`
            : ''
        }
      </div>
    </div>`;
  }

  return `<div class="msg-row assistant">
    <div class="card-msg">
      <div class="card-head">
        <span class="lane-tag">${SVG.bolt} ${escapeHtml(item.lane || 'SuperPilot')}</span>
        ${item.tierBadge ? `<span class="bubble-sub">${escapeHtml(item.tierBadge)}</span>` : ''}
      </div>
      <div class="card-text">${formatRichText(item.text)}</div>
    </div>
  </div>`;
};

function render(forceScrollBottom = false): void {
  const view = statusView;
  const disabled = Boolean(busyAction && busyAction !== 'chat');
  const isAgentBusy = Boolean(view?.agentLoopStep || view?.ttsSpeaking || busyAction === 'chat');
  const voiceLive = Boolean(view?.micActive);

  // 1. Topbar (in-place updates so `<select>` never flickers)
  dotEl.className = `dot ${dotTone(view)}`;
  titleEl.textContent = activeTab === 'settings' ? t('settingsTitle') : t('title');
  pillEl.textContent = statePillText(view);
  pillEl.className = `pill-state ${voiceLive ? 'live' : ''}`;
  pillEl.classList.toggle('hidden', activeTab === 'settings');

  topMainActsEl.classList.toggle('hidden', activeTab === 'settings');
  topSettingsActsEl.classList.toggle('hidden', activeTab !== 'settings');

  const desiredOptions = ALL_PILOT_MODES.map(
    (m) => `<option value="${m}">${escapeHtml(t(`modeShort_${m}`))}</option>`,
  ).join('');
  if (modeSelectEl.innerHTML !== desiredOptions) {
    modeSelectEl.innerHTML = desiredOptions;
  }
  if (view && modeSelectEl.value !== view.mode) {
    modeSelectEl.value = view.mode;
  }
  modeSelectEl.disabled = disabled;
  modeSelectEl.setAttribute('aria-label', t('modeTitle'));
  inputEl.setAttribute('aria-label', t('inputPlaceholder'));
  scanBtnEl.innerHTML = `${SVG.eye}<span>${escapeHtml(t('btnScanShort'))}</span>`;
  scanBtnEl.disabled = disabled;
  gearBtnEl.innerHTML = `${SVG.gear}<span>${escapeHtml(t('btnSettingsShort'))}</span>`;
  backBtnEl.textContent = `← ${t('backToMain')}`;

  // 2. Banner
  if (connectionLost) {
    bannerEl.textContent = t('reconnecting');
  } else if (lastError) {
    bannerEl.textContent = lastError;
  } else {
    bannerEl.textContent = '';
  }

  const showMain = activeTab === 'main';
  monitorEl.classList.toggle('hidden', !showMain);
  streamEl.classList.toggle('hidden', !showMain);
  voiceDockEl.classList.toggle('hidden', !showMain);
  settingsEl.classList.toggle('hidden', showMain);

  if (!view) {
    monitorEl.innerHTML = `<div class="meta">Loading SuperPilot…</div>`;
    return;
  }

  // 3. Compact Live Screen Perception Strip
  const p = view.perception;
  const front = p?.frontmostWindow;
  const focusText = front
    ? `${front.owner_name}${front.window_title ? ` · ${front.window_title}` : ''}`
    : t('noFrameYet');
  const monitorKey = JSON.stringify([
    t('focusWindow'),
    focusText,
    p?.thumbnailDataUrl?.length ?? 0,
    p?.thumbnailDataUrl?.slice(-32) ?? '',
    p?.width ?? 0,
    p?.height ?? 0,
    p?.activeWindows ?? [],
    p?.maskedWindows ?? view.maskedWindows,
  ]);
  if (monitorKey !== lastRenderedMonitorKey) {
    lastRenderedMonitorKey = monitorKey;
    monitorEl.innerHTML = `
      <div class="mon-body">
        <div class="thumb-box" data-act="recognize" title="${escapeHtml(t('btnScanShort'))}">
          ${
            p?.thumbnailDataUrl
              ? `<img src="${p.thumbnailDataUrl}" alt="live screen" /><span class="thumb-badge">${p.width}×${p.height}</span>`
              : `<span class="meta" style="font-size:10px">${SVG.refresh}</span>`
          }
        </div>
        <div class="mon-info">
          <div class="focus-line" title="${escapeHtml(focusText)}">${escapeHtml(t('focusWindow'))}：${escapeHtml(focusText)}</div>
          ${
            p?.activeWindows?.length
              ? renderWindowChips(p.activeWindows)
              : `<div class="meta" style="font-size:11px">${
                  (p?.maskedWindows ?? view.maskedWindows) > 0
                    ? `${escapeHtml(t('privacyMasked'))}: ${p?.maskedWindows ?? view.maskedWindows}`
                    : escapeHtml(t('privacyClean'))
                }</div>`
          }
        </div>
      </div>
    `;
  }

  // 4. Recognition & Voice Timeline (including real-time ~280ms streaming partial transcript bubble!)
  const partialSpeech = voiceLive ? view.voiceTelemetry.partialTranscript : null;
  const livePartialBubbleText = voiceLive
    ? (partialSpeech
        || (view.voiceTelemetry.transcribing ? t('voiceTranscribingStatus') : null)
        || (view.voiceTelemetry.speechActive ? t('voiceSpeakingStatus') : null))
    : null;
  const feedKey = JSON.stringify(
    view.feed.map((f) => [f.id, f.approvalState, f.text, f.ok, f.lane, f.ticketId]),
  ) + `|${disabled}|${livePartialBubbleText || ''}`;

  if (feedKey !== lastRenderedFeedKey) {
    const wasNearBottom =
      streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 60;
    const prevTop = streamEl.scrollTop;
    const addedNew = view.feed.length > lastFeedCount && lastFeedCount > 0;
    lastFeedCount = view.feed.length;
    lastRenderedFeedKey = feedKey;
    if (addedNew) {
      celebrateUntil = Date.now() + 2600;
    }

    const partialRowHtml = livePartialBubbleText
      ? `<div class="msg-row user">
          <div class="bubble-user live-partial">${SVG.micSmall} ${escapeHtml(livePartialBubbleText)}</div>
          <span class="bubble-sub">${escapeHtml(t('livePartialTag'))}</span>
        </div>`
      : '';

    if (view.feed.length === 0 && !partialRowHtml) {
      const welcomePersona: PilotMascotPersona = view.mascotPersona === 'female' || view.mascotPersona === 'male'
        ? view.mascotPersona
        : readCachedPersona();
      streamEl.innerHTML = `
        <div class="welcome">
          <div style="width:76px;height:76px">${welcomePersona === 'female' ? `<img src="${XIAOMEIBEN_POSES.idle}" alt="${escapeHtml(t('mascotFemaleName'))}" style="width:76px;height:76px;object-fit:contain" />` : buildMascotCharacterSvg('spw')}</div>
          <div class="welcome-title">${escapeHtml(t('emptyWelcomeTitle'))}</div>
          <div class="welcome-desc">${escapeHtml(t('emptyWelcomeDesc'))}</div>
        </div>
      `;
    } else {
      streamEl.innerHTML = view.feed.map((item) => renderFeedItem(item, disabled)).join('') + partialRowHtml;
    }

    if (forceScrollBottom || addedNew || Boolean(livePartialBubbleText) || wasNearBottom) {
      streamEl.scrollTop = streamEl.scrollHeight;
    } else {
      streamEl.scrollTop = prevTop;
    }
  }

  // 5. HERO VOICE COMPANION DOCK + Persistent Non-Resetting Animated "小傻犇 Pilot" Mascot Bar!
  voiceDockEl.classList.toggle('live-call', voiceLive);
  const transcribing = voiceLive && Boolean(view.voiceTelemetry.transcribing);
  const speaking = voiceLive && (Boolean(view.voiceTelemetry.speechActive) || transcribing);

  const activePersona: PilotMascotPersona = view.mascotPersona === 'female' || view.mascotPersona === 'male'
    ? view.mascotPersona
    : readCachedPersona();

  if (!voiceStageMounted) {
    voiceStageMounted = true;
    lastRenderedPersona = activePersona;
    const initFemale = activePersona === 'female';
    voiceStageEl.innerHTML = `
      <div class="mascot-bar">
        <div class="mascot-left" data-act="poke-mascot" title="${initFemale ? t('pokeFemale') : t('pokeMale')}">
          <div id="sp-mascot-av" class="mascot-avatar${initFemale ? ' female' : ''}">${initFemale ? buildFemaleMascotCharacterSvg('spf') : buildMascotCharacterSvg('spd')}</div>
          <div class="mascot-meta">
            <div id="sp-mascot-name" class="mascot-name">${initFemale ? t('mascotFemaleName') : t('mascotMaleName')}</div>
            <div id="sp-mascot-mood" class="mascot-mood"></div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex:none">
          <button type="button" id="sp-undo-pill" class="float-pill hidden" data-act="undo"></button>
          <button type="button" id="sp-interrupt-pill" class="float-pill interrupt hidden" data-act="estop"></button>
          <button type="button" id="sp-persona-pill" class="float-pill" data-act="toggle-persona"></button>
          <button type="button" id="sp-tts-pill" class="float-pill" data-act="toggle-tts"></button>
          <button type="button" id="sp-float-pill" class="float-pill" data-act="toggle-mascot"></button>
        </div>
      </div>
      <div style="height:7px"></div>
      <div id="sp-live-bar-wrap" class="hidden">
        <div class="voice-live-bar">
          <div class="wave-wrap">
            <div class="wave-bars">
              <span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span>
              <span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span>
            </div>
            <span id="sp-voice-live-txt" class="voice-live-text"></span>
          </div>
          <span class="voice-timer">00:00</span>
        </div>
        <div style="height:8px"></div>
      </div>
      <div id="sp-autohide-wrap">
        <label class="autohide-row">
          <input type="checkbox" id="sp-autohide-cb" data-toggle="autohide" />
          <span id="sp-autohide-lbl"></span>
        </label>
        <div style="height:7px"></div>
      </div>
      <button type="button" id="sp-hero-voice-btn" class="hero-voice-btn start" data-act="voice-start"></button>
    `;
  }

  const undoPill = document.getElementById('sp-undo-pill') as HTMLButtonElement | null;
  if (undoPill) {
    undoPill.classList.toggle('hidden', !view.canUndo);
    undoPill.disabled = disabled;
    undoPill.title = view.lastUndoSummary
      ? `${t('undoTitle')} (${view.lastUndoSummary})`
      : t('undoTitle');
    undoPill.textContent = t('undoShort');
  }

  const interruptPill = document.getElementById('sp-interrupt-pill') as HTMLButtonElement | null;
  if (interruptPill) {
    interruptPill.classList.toggle('hidden', !isAgentBusy);
    interruptPill.title = t('interruptTitle');
    interruptPill.textContent = t('interruptNow');
  }

  if (lastRenderedPersona !== activePersona) {
    disposeXmbGl();
    if (activePersona !== 'female') {
      pauseXmbVideo();
    }
    lastRenderedPersona = activePersona;
    const avNode = document.getElementById('sp-mascot-av');
    if (avNode) {
      avNode.classList.toggle('female', activePersona === 'female');
      avNode.innerHTML = activePersona === 'female' ? buildFemaleMascotCharacterSvg('spf') : buildMascotCharacterSvg('spd');
    }
    const nameNode = document.getElementById('sp-mascot-name');
    if (nameNode) {
      nameNode.textContent = activePersona === 'female' ? t('mascotFemaleName') : t('mascotMaleName');
    }
    const leftNode = voiceStageEl.querySelector<HTMLElement>('.mascot-left');
    if (leftNode) {
      leftNode.title = activePersona === 'female' ? t('pokeFemale') : t('pokeMale');
    }
  }
  if (activeTab !== 'main' || activePersona !== 'female') {
    pauseXmbVideo();
  }
  const personaPillEl = document.getElementById('sp-persona-pill');
  if (personaPillEl instanceof HTMLButtonElement) {
    personaPillEl.className = `float-pill ${activePersona === 'female' ? 'on' : ''}`;
    personaPillEl.title = t('personaLabel');
    personaPillEl.disabled = disabled;
    personaPillEl.textContent = activePersona === 'female' ? `👧 ${t('personaShortFemale')}` : `👦 ${t('personaShortMale')}`;
  }

  const ttsPill = document.getElementById('sp-tts-pill') as HTMLButtonElement | null;
  if (ttsPill) {
    ttsPill.className = `float-pill ${view.ttsEnabled ? 'on' : ''}`;
    ttsPill.title = t('ttsToggleLabel');
    ttsPill.disabled = disabled;
    ttsPill.innerHTML = `${view.ttsEnabled ? SVG.speakerOn : SVG.speakerOff}<span>${escapeHtml(view.ttsEnabled ? t('ttsShortOn') : t('ttsShortOff'))}</span>`;
  }

  const floatPill = document.getElementById('sp-float-pill') as HTMLButtonElement | null;
  if (floatPill) {
    floatPill.className = `float-pill ${view.mascotVisible ? 'on' : ''}`;
    floatPill.disabled = disabled;
    floatPill.innerHTML = `${SVG.pinCorner}<span>${escapeHtml(view.mascotVisible ? t('mascotFloatOn') : t('mascotFloatOff'))}</span>`;
  }

  const liveBarWrap = document.getElementById('sp-live-bar-wrap');
  const autohideWrap = document.getElementById('sp-autohide-wrap');
  const heroBtn = document.getElementById('sp-hero-voice-btn') as HTMLButtonElement | null;

  if (voiceLive) {
    liveBarWrap?.classList.remove('hidden');
    autohideWrap?.classList.add('hidden');
    const liveTxt = document.getElementById('sp-voice-live-txt');
    if (liveTxt) {
      liveTxt.textContent = partialSpeech
        ? `🎙 “${partialSpeech}”`
        : transcribing
          ? t('voiceTranscribingStatus')
          : speaking
            ? t('voiceSpeakingStatus')
            : t('voiceListeningStatus');
    }
    const timerNode = voiceStageEl.querySelector('.voice-timer');
    if (timerNode) {
      timerNode.textContent = formatElapsed(localVoiceStartMs ?? view.voiceSessionStartedAt);
    }
    if (heroBtn) {
      heroBtn.className = 'hero-voice-btn stop';
      heroBtn.dataset.act = 'voice-stop';
      heroBtn.disabled = busyAction === 'voice-stop';
      heroBtn.innerHTML = `${SVG.hangupHero}<span>${escapeHtml(t('stopVoiceHero'))}</span>`;
    }
  } else {
    if (busyAction !== 'mascot-pref') {
      autoHidePref = view.autoHideOnStart;
    }
    liveBarWrap?.classList.add('hidden');
    autohideWrap?.classList.remove('hidden');
    const cb = document.getElementById('sp-autohide-cb') as HTMLInputElement | null;
    if (cb) cb.checked = autoHidePref;
    const lbl = document.getElementById('sp-autohide-lbl');
    if (lbl) lbl.textContent = t('autoHideLabel');
    if (heroBtn) {
      heroBtn.className = 'hero-voice-btn start';
      heroBtn.dataset.act = 'voice-start';
      heroBtn.disabled = disabled;
      heroBtn.innerHTML = `${SVG.micHero}<span>${escapeHtml(t('startVoiceHero'))}</span>`;
    }
  }

  syncAllMascotPoses();

  // Collapsed-by-default Secondary Text Input Drawer
  textDrawerEl.classList.toggle('hidden', !showTextFallback);
  kbToggleEl.innerHTML = `${SVG.keyboard}<span>${escapeHtml(showTextFallback ? t('hideTextFallback') : t('toggleTextFallback'))}</span>`;
  clearBtnEl.textContent = view.feed.length > 0 ? t('clearChat') : '';
  clearBtnEl.style.display = view.feed.length > 0 ? 'inline-flex' : 'none';
  if (inputEl.placeholder !== t('inputPlaceholder')) {
    inputEl.placeholder = t('inputPlaceholder');
  }
  sendBtnEl.textContent = t('sendBtn');
  sendBtnEl.disabled = false;

  // 6. Settings Drawer (key-diffed so background polls never tear down switches/buttons or trigger CSS transition flashes)
  const settingsKey = JSON.stringify([
    t('title'),
    disabled,
    busyAction,
    view.running,
    view.version,
    view.fastModel,
    view.verifyModel,
    view.asrModel,
    view.ttsModel,
    view.mcpEnabled,
    view.watchActive,
    view.micActive,
    view.ttsEnabled,
    view.mascotPersona,
    view.routingPolicy,
    view.localEngines,
    view.mode,
    view.memoryTurns,
    view.memoryTokens,
    view.memoryBudget,
    view.storedFrames,
    view.maskedWindows,
    view.governance,
    view.mediumRiskCountdownSec,
    view.diagnostics,
    view.probes,
  ]);
  if (settingsKey !== lastRenderedSettingsKey) {
    lastRenderedSettingsKey = settingsKey;
    const prevBlockInput = document.getElementById('sp-block-app-input') as HTMLInputElement | null;
    const savedBlockDraft = prevBlockInput ? prevBlockInput.value : '';
    const savedBlockFocused = Boolean(prevBlockInput && document.activeElement === prevBlockInput);
    const savedBlockSelStart = savedBlockFocused ? prevBlockInput?.selectionStart ?? null : null;
    const savedBlockSelEnd = savedBlockFocused ? prevBlockInput?.selectionEnd ?? null : null;
    const startBtnLabel =
      busyAction === 'restart'
        ? t('restartingDaemon')
        : busyAction === 'start'
          ? t('startingDaemon')
          : view.running
            ? t('restartDaemon')
            : t('startDaemon');
    const stopBtnLabel = busyAction === 'stop' ? t('stoppingDaemon') : t('stopDaemon');

    const modesHtml = ALL_PILOT_MODES.map((m) => {
      const active = view.mode === m ? 'active' : '';
      return `<button type="button" class="mode-btn ${active}" data-mode="${m}" ${disabled ? 'disabled' : ''}>
        <span>${escapeHtml(t(`mode_${m}`))}</span>
        <span>${view.mode === m ? '●' : ''}</span>
      </button>`;
    }).join('');

    const probesHtml = view.probes
      .map(
        (pr) => `<div class="probe">
        <div class="row between">
          <span class="sec-title">${escapeHtml(pr.label)}</span>
          <span class="dot ${pr.status === 'ok' ? 'ok' : pr.status === 'err' ? 'err' : 'warn'}"></span>
        </div>
        <div class="meta">${escapeHtml(pr.message)}</div>
      </div>`,
      )
      .join('');

    settingsEl.innerHTML = `
      <div class="card">
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('title'))}${view.version ? ` · v${escapeHtml(view.version)}` : ''}</span>
          <span class="meta">🎯 ${escapeHtml(view.fastModel)}${view.verifyModel && view.verifyModel !== view.fastModel ? ` · 🧠 ${escapeHtml(view.verifyModel)}` : ''}</span>
        </div>
        <div class="meta">${escapeHtml(t('subtitle'))}</div>
        <div class="meta">${escapeHtml(t('unihubManaged'))} · ${escapeHtml(t('visionLabel'))} ${escapeHtml(view.fastModel)} · ${escapeHtml(t('plannerLabel'))} ${escapeHtml(view.verifyModel || view.fastModel)} · ${escapeHtml(t('speechInputLabel'))} ${escapeHtml(view.asrModel)} · ${escapeHtml(t('speechOutputLabel'))} ${escapeHtml(view.ttsModel)}</div>
        <div class="acts">
          <button type="button" class="btn pri" data-act="start" ${disabled ? 'disabled' : ''}>${escapeHtml(startBtnLabel)}</button>
          ${view.running || busyAction === 'restart' ? `<button type="button" class="btn" data-act="stop" ${disabled ? 'disabled' : ''}>${escapeHtml(stopBtnLabel)}</button>` : ''}
          <button type="button" class="btn" data-act="hud" ${disabled ? 'disabled' : ''}>${escapeHtml(t('testHud'))}</button>
          <button type="button" class="btn danger" data-act="estop">${escapeHtml(t('emergencyStop'))}</button>
        </div>
      </div>

      <div class="card">
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('mcpMount'))}</span>
          <input type="checkbox" class="sw" data-toggle="mcp" aria-label="${escapeHtml(t('mcpMount'))}" ${view.mcpEnabled ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('watchScreen'))}</span>
          <input type="checkbox" class="sw" data-toggle="watch" aria-label="${escapeHtml(t('watchScreen'))}" ${view.watchActive ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('liveMic'))}</span>
          <input type="checkbox" class="sw" data-toggle="mic" aria-label="${escapeHtml(t('liveMic'))}" ${view.micActive ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('ttsToggleLabel'))}</span>
          <input type="checkbox" class="sw" data-toggle="tts" aria-label="${escapeHtml(t('ttsToggleLabel'))}" ${view.ttsEnabled ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="sec-title" style="margin-top:4px">${escapeHtml(t('personaLabel'))}</div>
        <div class="mode-list">
          <button type="button" class="mode-btn ${view.mascotPersona !== 'female' ? 'active' : ''}" data-persona="male" ${disabled ? 'disabled' : ''}>
            <span>${escapeHtml(t('personaMale'))}</span>
            <span>${view.mascotPersona !== 'female' ? '●' : ''}</span>
          </button>
          <button type="button" class="mode-btn ${view.mascotPersona === 'female' ? 'active' : ''}" data-persona="female" ${disabled ? 'disabled' : ''}>
            <span>${escapeHtml(t('personaFemale'))}</span>
            <span>${view.mascotPersona === 'female' ? '●' : ''}</span>
          </button>
        </div>
        <div class="meta">${escapeHtml(t('hotkeyHint'))}</div>
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('routingTitle'))}</div>
        <div class="mode-list">
          <button type="button" class="mode-btn ${view.routingPolicy === 'local_first' ? 'active' : ''}" data-routing="local_first" ${disabled ? 'disabled' : ''}>
            <span>${escapeHtml(t('routing_local_first'))}</span>
            <span>${view.routingPolicy === 'local_first' ? '●' : ''}</span>
          </button>
          <button type="button" class="mode-btn ${view.routingPolicy === 'cloud_only' ? 'active' : ''}" data-routing="cloud_only" ${disabled ? 'disabled' : ''}>
            <span>${escapeHtml(t('routing_cloud_only'))}</span>
            <span>${view.routingPolicy === 'cloud_only' ? '●' : ''}</span>
          </button>
        </div>
        <div class="probe">
          <div class="row between">
            <span class="meta">${escapeHtml(t('localVisionBadge'))}</span>
            <span class="bubble-sub">${escapeHtml(view.localEngines.visionAneReady ? t('localReadyTag') : t('localCloudFallbackTag'))}</span>
          </div>
          <div class="row between">
            <span class="meta">${escapeHtml(t('localAsrBadge'))}</span>
            <span class="bubble-sub">${escapeHtml(
              view.localEngines.senseVoiceDownloading
                ? `${view.localEngines.senseVoiceProgress ?? 0}%`
                : view.localEngines.tinyAsrReady
                  ? `TinyASR · ${t('localReadyTag')}`
                  : view.localEngines.senseVoiceReady
                    ? t('localReadyTag')
                    : t('localCloudFallbackTag'),
            )}</span>
          </div>
          <div class="row between">
            <span class="meta">${escapeHtml(t('localTtsBadge'))}</span>
            <span class="bubble-sub">${escapeHtml(
              view.localEngines.kokoroTtsDownloading
                ? `${view.localEngines.kokoroTtsProgress ?? 0}%`
                : view.localEngines.kokoroTtsReady
                  ? t('localReadyTag')
                  : t('localCloudFallbackTag'),
            )}</span>
          </div>
        </div>
        ${
          !view.localEngines.senseVoiceReady || !view.localEngines.kokoroTtsReady
            ? `<div class="acts">
                <button type="button" class="btn" data-act="prepare-local" ${
                  disabled || view.localEngines.senseVoiceDownloading || view.localEngines.kokoroTtsDownloading
                    ? 'disabled'
                    : ''
                }>${escapeHtml(
                  view.localEngines.senseVoiceDownloading || view.localEngines.kokoroTtsDownloading
                    ? t('preparingLocalBtn')
                    : t('prepareLocalBtn'),
                )}</button>
              </div>`
            : ''
        }
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('modeTitle'))}</div>
        <div class="mode-list">${modesHtml}</div>
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('memoryTitle'))}</div>
        <div class="meta">
          Turns: ${view.memoryTurns} · Tokens: ${view.memoryTokens} / ${view.memoryBudget}
          · Ring Frames: ${view.storedFrames} · Masked Windows: ${view.maskedWindows}
        </div>
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('governanceTitle'))}</div>
        <div class="row between">
          <span class="meta">${escapeHtml(t('singleDisplayLabel'))}</span>
          <input type="checkbox" class="sw" data-toggle="single-display" aria-label="${escapeHtml(t('singleDisplayLabel'))}" ${view.governance.sharedDisplayId !== null ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="meta">${escapeHtml(t('countdownLabel'))}</span>
          <input type="checkbox" class="sw" data-toggle="med-countdown" aria-label="${escapeHtml(t('countdownLabel'))}" ${view.mediumRiskCountdownSec > 0 ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="meta" style="margin-top:6px">${escapeHtml(t('neverTouchLabel'))}</div>
        <div class="acts" style="margin-top:4px">
          ${view.governance.neverTouchApps
            .map(
              (app) => `<button type="button" class="btn" data-remove-block="${escapeHtml(app)}" ${disabled ? 'disabled' : ''}>${escapeHtml(app)} ×</button>`,
            )
            .join('')}
        </div>
        <div class="row" style="gap:6px;margin-top:6px">
          <input type="text" id="sp-block-app-input" class="text-input-slim" style="flex:1;min-width:0;padding:5px 8px;font-size:11px" placeholder="${escapeHtml(t('neverTouchPlaceholder'))}" aria-label="${escapeHtml(t('neverTouchLabel'))}" />
          <button type="button" class="btn" data-act="add-block-app" ${disabled ? 'disabled' : ''}>${escapeHtml(t('addBlockBtn'))}</button>
        </div>
      </div>

      <div class="card">
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('diagnosticsTitle'))} (${view.diagnostics.length}/20)</span>
          ${view.diagnostics.length > 0 ? `<button type="button" class="btn" data-act="clear-diagnostics" ${disabled ? 'disabled' : ''}>${escapeHtml(t('clearDiagnosticsBtn'))}</button>` : ''}
        </div>
        ${
          view.diagnostics.length === 0
            ? `<div class="meta">${escapeHtml(t('diagnosticsEmpty'))}</div>`
            : view.diagnostics
                .slice()
                .reverse()
                .map(
                  (d) => `<div class="probe">
              <div class="row between">
                <span class="meta">${escapeHtml(d.lane)} · ${escapeHtml(d.target || '-')}</span>
                <span class="bubble-sub">${d.ok ? '✓' : '✕'} ${d.durationMs}ms${d.frameAgeMs !== null ? ` · age ${d.frameAgeMs}ms` : ''}</span>
              </div>
            </div>`,
                )
                .join('')
        }
      </div>

      <div class="card">
        <div class="sec-title">${escapeHtml(t('driversTitle'))}</div>
        ${probesHtml}
      </div>
    `;
    const nextBlockInput = document.getElementById('sp-block-app-input') as HTMLInputElement | null;
    if (nextBlockInput && savedBlockDraft) {
      nextBlockInput.value = savedBlockDraft;
    }
    if (nextBlockInput && savedBlockFocused) {
      nextBlockInput.focus();
      if (savedBlockSelStart !== null && savedBlockSelEnd !== null) {
        try {
          nextBlockInput.setSelectionRange(savedBlockSelStart, savedBlockSelEnd);
        } catch {}
      }
    }
  }
}

const submitFallbackNote = async (): Promise<void> => {
  const text = inputEl.value.trim();
  if (!text) return;
  inputEl.value = '';
  await runAction('chat', '/api/superpilot/chat', { text, attachScreen: true, async: true }, true);
};

inputEl.addEventListener('compositionstart', () => {
  isImeComposing = true;
});
inputEl.addEventListener('compositionend', () => {
  isImeComposing = false;
});
inputEl.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !isImeComposing && !ev.isComposing) {
    ev.preventDefault();
    void submitFallbackNote();
  } else if (ev.key === 'Escape') {
    showTextFallback = false;
    render();
  }
});
sendBtnEl.addEventListener('click', () => {
  void submitFallbackNote();
});
kbToggleEl.addEventListener('click', () => {
  showTextFallback = !showTextFallback;
  render();
  if (showTextFallback) {
    inputEl.focus();
  }
});
clearBtnEl.addEventListener('click', () => {
  void runAction('clear-feed', '/api/superpilot/feed/clear');
});
modeSelectEl.addEventListener('change', () => {
  const mode = modeSelectEl.value as PilotExecutionMode;
  void runAction(`mode:${mode}`, '/api/superpilot/mode', { mode });
});

root.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  const tabBtn = target.closest<HTMLButtonElement>('button[data-tab]');
  if (tabBtn) {
    activeTab = tabBtn.dataset.tab === 'settings' ? 'settings' : 'main';
    render();
    return;
  }

  const winChip = target.closest<HTMLButtonElement>('button[data-highlight-win]');
  if (winChip && winChip.dataset.highlightWin) {
    void runAction('highlight', '/api/superpilot/highlight', {
      queryText: winChip.dataset.highlightWin,
    });
    return;
  }

  const approveBtn = target.closest<HTMLButtonElement>('button[data-approve-ticket]');
  if (approveBtn && approveBtn.dataset.approveTicket) {
    void runAction(
      'approve',
      '/api/superpilot/approve',
      { ticketId: approveBtn.dataset.approveTicket, approve: true },
      true,
    );
    return;
  }

  const rejectBtn = target.closest<HTMLButtonElement>('button[data-reject-ticket]');
  if (rejectBtn && rejectBtn.dataset.rejectTicket) {
    void runAction(
      'reject',
      '/api/superpilot/approve',
      { ticketId: rejectBtn.dataset.rejectTicket, approve: false },
      true,
    );
    return;
  }

  const composeBtn = target.closest<HTMLButtonElement>('button[data-compose]');
  if (composeBtn && composeBtn.dataset.compose) {
    void host
      .compose({ text: composeBtn.dataset.compose })
      .then(() => host.toast({ kind: 'success', message: t('toastComposed') }))
      .catch(() => {});
    return;
  }

  const modeBtn = target.closest<HTMLButtonElement>('button[data-mode]');
  if (modeBtn && !modeBtn.disabled) {
    const mode = modeBtn.dataset.mode as PilotExecutionMode;
    void runAction(`mode:${mode}`, '/api/superpilot/mode', { mode });
    return;
  }

  const routingBtn = target.closest<HTMLButtonElement>('button[data-routing]');
  if (routingBtn && !routingBtn.disabled) {
    const policy = routingBtn.dataset.routing as PilotRoutingPolicy;
    void runAction(`routing:${policy}`, '/api/superpilot/routing-policy', { policy });
    return;
  }

  const removeBlockBtn = target.closest<HTMLButtonElement>('button[data-remove-block]');
  if (removeBlockBtn && removeBlockBtn.dataset.removeBlock && !removeBlockBtn.disabled) {
    void runAction('governance', '/api/superpilot/governance', {
      removeNeverTouch: removeBlockBtn.dataset.removeBlock,
    });
    return;
  }

  const personaBtn = target.closest<HTMLButtonElement>('button[data-persona]');
  if (personaBtn && !personaBtn.disabled) {
    const persona: PilotMascotPersona = personaBtn.dataset.persona === 'female' ? 'female' : 'male';
    writeCachedPersona(persona);
    if (statusView) statusView = { ...statusView, mascotPersona: persona };
    void runAction(`persona:${persona}`, '/api/superpilot/mascot', { persona, visible: Boolean(statusView?.mascotVisible) });
    return;
  }

  const actEl = target.closest<HTMLElement>('[data-act]');
  if (!actEl || (actEl instanceof HTMLButtonElement && actEl.disabled)) return;
  const act = actEl.dataset.act;
  const hostUrl = safeReferrerOrigin();
  if (act === 'poke-mascot') {
    const reaction = POKE_REACTIONS[pokeIndex % POKE_REACTIONS.length];
    pokeIndex += 1;
    pokePose = reaction.pose;
    pokeQuip = reaction.quip;
    syncAllMascotPoses();
    const av = document.getElementById('sp-mascot-av');
    av?.classList.remove('poked');
    void av?.offsetWidth;
    av?.classList.add('poked');
    if (pokeTimer) clearTimeout(pokeTimer);
    pokeTimer = setTimeout(() => {
      pokePose = null;
      pokeQuip = null;
      av?.classList.remove('poked');
      syncAllMascotPoses();
    }, 3000);
  } else if (act === 'toggle-persona') {
    const nextPersona: PilotMascotPersona = statusView?.mascotPersona === 'female' ? 'male' : 'female';
    writeCachedPersona(nextPersona);
    if (statusView) statusView = { ...statusView, mascotPersona: nextPersona };
    void runAction(`persona:${nextPersona}`, '/api/superpilot/mascot', {
      persona: nextPersona,
      visible: Boolean(statusView?.mascotVisible),
      hostUrl,
    });
  } else if (act === 'toggle-tts') {
    void runAction('tts', '/api/superpilot/tts', {
      enable: !statusView?.ttsEnabled,
    });
  } else if (act === 'toggle-mascot') {
    void runAction('mascot', '/api/superpilot/mascot', {
      visible: !statusView?.mascotVisible,
      hostUrl,
    });
  } else if (act === 'voice-start') {
    localVoiceStartMs = Date.now();
    void runAction(
      'voice-start',
      '/api/superpilot/voice-session',
      { active: true, hideHost: autoHidePref, hostUrl },
      true,
    );
  } else if (act === 'voice-stop') {
    localVoiceStartMs = null;
    void runAction('voice-stop', '/api/superpilot/voice-session', { active: false, hostUrl }, true);
  } else if (act === 'recognize') {
    void runAction('recognize', '/api/superpilot/recognize', { recordInFeed: true }, true);
  } else if (act === 'refresh') {
    void loadStatus();
  } else if (act === 'start') {
    const isRestart = Boolean(statusView?.running);
    void runAction(
      isRestart ? 'restart' : 'start',
      isRestart ? '/api/superpilot/daemon/restart' : '/api/superpilot/daemon/start',
    );
  } else if (act === 'stop') {
    void runAction('stop', '/api/superpilot/daemon/stop');
  } else if (act === 'undo') {
    void runAction('undo', '/api/superpilot/undo', {}, true).then(({ ok, raw }) => {
      if (ok && raw?.undone === true) {
        void host.toast({ kind: 'success', message: t('toastUndone') }).catch(() => {});
      } else if (ok) {
        void host.toast({ kind: 'info', message: String(raw?.detail || t('actionFailed')) }).catch(() => {});
      }
    });
  } else if (act === 'add-block-app') {
    const inp = document.getElementById('sp-block-app-input') as HTMLInputElement | null;
    const name = inp?.value.trim() || '';
    if (name) {
      if (inp) inp.value = '';
      void runAction('governance', '/api/superpilot/governance', { addNeverTouch: name });
    }
  } else if (act === 'clear-diagnostics') {
    void runAction('clear-diagnostics', '/api/superpilot/diagnostics/clear');
  } else if (act === 'estop') {
    void runAction('estop', '/api/superpilot/emergency-stop');
  } else if (act === 'prepare-local') {
    void runAction('prepare-local', '/api/superpilot/local-models/prepare', { target: 'all' });
  } else if (act === 'hud') {
    void runAction('hud', '/api/superpilot/hud', {
      op: 'circle',
      x: 540,
      y: 360,
      radius: 48,
      label: 'SuperPilot Ready',
      ttl_ms: 2500,
    });
  }
});

root.addEventListener('keydown', (event) => {
  if (event.key !== 'Enter' || event.isComposing) return;
  const target = event.target;
  if (target instanceof HTMLInputElement && target.id === 'sp-block-app-input') {
    event.preventDefault();
    const name = target.value.trim();
    if (name) {
      target.value = '';
      void runAction('governance', '/api/superpilot/governance', { addNeverTouch: name });
    }
  }
});

root.addEventListener('change', (event) => {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  const toggle = target.dataset.toggle;
  if (toggle === 'mcp') {
    void runAction('mcp', '/api/superpilot/mcp-sync', { enabled: target.checked });
  } else if (toggle === 'watch') {
    void runAction('watch', '/api/superpilot/watch', { enable: target.checked });
  } else if (toggle === 'mic') {
    void runAction('mic', '/api/superpilot/mic', { enable: target.checked });
  } else if (toggle === 'tts') {
    void runAction('tts', '/api/superpilot/tts', { enable: target.checked });
  } else if (toggle === 'autohide') {
    autoHidePref = target.checked;
    void runAction('mascot-pref', '/api/superpilot/mascot', {
      visible: Boolean(statusView?.mascotVisible),
      autoHide: autoHidePref,
    });
  } else if (toggle === 'single-display') {
    void runAction('governance', '/api/superpilot/governance', {
      sharedDisplayId: target.checked ? 'main' : null,
    });
  } else if (toggle === 'med-countdown') {
    void runAction('governance', '/api/superpilot/governance', {
      mediumRiskCountdownSec: target.checked ? 3 : 0,
    });
  }
});

let pollTimer: ReturnType<typeof setInterval> | null = null;
let timerTick: ReturnType<typeof setInterval> | null = null;

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  const locale = setPanelLocale(context.locale);
  if (renderedLocale !== locale) {
    renderedLocale = locale;
    lastRenderedFeedKey = lastRenderedSettingsKey = lastRenderedMonitorKey = '';
    lastRenderedPersona = null;
  }
  render();
  scheduleNextIdleTheaterStep();
  if (pollTimer) return;
  void loadStatus();
  // Adaptive fast poll: 280ms during active voice sessions OR in-flight thinking/speaking so steps stream live & stay interruptible; 2.8s when idle
  let lastIdlePollAt = 0;
  pollTimer = setInterval(() => {
    if (document.hidden || (busyAction && busyAction !== 'chat')) return;
    const now = Date.now();
    if (
      statusView?.micActive
      || Boolean(statusView?.agentLoopStep)
      || Boolean(statusView?.ttsSpeaking)
      || (now - lastIdlePollAt >= 2_800)
    ) {
      lastIdlePollAt = now;
      void loadStatus();
    }
  }, 280);
  // 1s local clock tick so the voice call timer (`00:01`, `00:02`...) updates smoothly
  timerTick = setInterval(() => {
    if (statusView?.micActive && !busyAction && activeTab === 'main') {
      const timerNode = voiceStageEl.querySelector('.voice-timer');
      if (timerNode) {
        timerNode.textContent = formatElapsed(localVoiceStartMs ?? statusView.voiceSessionStartedAt);
      }
    }
  }, 1_000);
  void timerTick;
});
