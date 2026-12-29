import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { setPanelLocale, t } from './i18n.ts';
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

type MascotPose = 'derp' | 'slurp' | 'tilt' | 'doze' | 'goggles' | 'happy' | 'shock' | 'listen' | 'talk';

const buildMascotCharacterSvg = (prefix: string): string => {
  const id = (n: string) => `${prefix}-${n}`;
  return `
<svg class="sp-mascot-svg" data-pose="derp" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="小傻犇领航员">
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

const buildFemaleMascotCharacterSvg = (prefix: string): string => {
  const id = (n: string) => `${prefix}-${n}`;
  return `
<svg class="sp-mascot-svg sp-mascot-female" data-pose="derp" viewBox="0 0 128 128" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label="小美犇领航员">
  <defs>
    <radialGradient id="${id('shadow')}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#220C06" stop-opacity="0.34"/>
      <stop offset="65%" stop-color="#220C06" stop-opacity="0.12"/>
      <stop offset="100%" stop-color="#220C06" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="${id('skin')}" cx="38%" cy="24%" r="76%">
      <stop offset="0%" stop-color="#FFF9F5"/>
      <stop offset="50%" stop-color="#FFE6D6"/>
      <stop offset="86%" stop-color="#F2B89A"/>
      <stop offset="100%" stop-color="#DA8E6E"/>
    </radialGradient>
    <linearGradient id="${id('leg-f')}" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#E69B7B"/>
      <stop offset="30%" stop-color="#FFF3EA"/>
      <stop offset="62%" stop-color="#FFE4D3"/>
      <stop offset="100%" stop-color="#D98B6B"/>
    </linearGradient>
    <linearGradient id="${id('leg-b')}" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#D98B6D"/>
      <stop offset="40%" stop-color="#F8CEB8"/>
      <stop offset="76%" stop-color="#E9AB8E"/>
      <stop offset="100%" stop-color="#C97C5E"/>
    </linearGradient>
    <radialGradient id="${id('hair')}" cx="34%" cy="18%" r="80%">
      <stop offset="0%" stop-color="#FFC291"/>
      <stop offset="28%" stop-color="#FF7036"/>
      <stop offset="68%" stop-color="#DA390A"/>
      <stop offset="100%" stop-color="#8C1A03"/>
    </radialGradient>
    <linearGradient id="${id('hair-back')}" x1="64" y1="10" x2="64" y2="96" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#F86930"/>
      <stop offset="46%" stop-color="#C83208"/>
      <stop offset="100%" stop-color="#6B1302"/>
    </linearGradient>
    <linearGradient id="${id('hair-hi')}" x1="0%" y1="0%" x2="100%" y2="0%">
      <stop offset="0%" stop-color="#FFF8F0" stop-opacity="0"/>
      <stop offset="50%" stop-color="#FFF8F0" stop-opacity="0.82"/>
      <stop offset="100%" stop-color="#FFF8F0" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="${id('horn')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF0E0"/>
      <stop offset="36%" stop-color="#FF8C52"/>
      <stop offset="78%" stop-color="#D93D0A"/>
      <stop offset="100%" stop-color="#8C1E03"/>
    </linearGradient>
    <linearGradient id="${id('suit')}" x1="48" y1="42" x2="80" y2="80" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FF8E58"/>
      <stop offset="38%" stop-color="#F04712"/>
      <stop offset="78%" stop-color="#CB2C06"/>
      <stop offset="100%" stop-color="#8E1902"/>
    </linearGradient>
    <linearGradient id="${id('suit-hi')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFF3EA" stop-opacity="0.62"/>
      <stop offset="55%" stop-color="#FFA578" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#FFA578" stop-opacity="0"/>
    </linearGradient>
    <linearGradient id="${id('cream')}" x1="50" y1="41" x2="78" y2="58" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="68%" stop-color="#FFF4EC"/>
      <stop offset="100%" stop-color="#F0CBB4"/>
    </linearGradient>
    <linearGradient id="${id('boot')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#6F3224"/>
      <stop offset="44%" stop-color="#2E1009"/>
      <stop offset="100%" stop-color="#140503"/>
    </linearGradient>
    <linearGradient id="${id('bow')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FFE0EA"/>
      <stop offset="46%" stop-color="#FB7185"/>
      <stop offset="100%" stop-color="#BE123C"/>
    </linearGradient>
    <radialGradient id="${id('iris')}" cx="44%" cy="32%" r="72%">
      <stop offset="0%" stop-color="#5C200A"/>
      <stop offset="40%" stop-color="#2D0D04"/>
      <stop offset="76%" stop-color="#EA580C"/>
      <stop offset="100%" stop-color="#FED7AA"/>
    </radialGradient>
    <radialGradient id="${id('blush')}" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="#FB7185" stop-opacity="0.54"/>
      <stop offset="66%" stop-color="#FDA4AF" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#FDA4AF" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${id('goggle-frame')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FCE7F3"/>
      <stop offset="46%" stop-color="#D98A8C"/>
      <stop offset="100%" stop-color="#5D3A34"/>
    </linearGradient>
    <radialGradient id="${id('lens')}" cx="34%" cy="28%" r="74%">
      <stop offset="0%" stop-color="#ECFEFF"/>
      <stop offset="30%" stop-color="#38BDF8"/>
      <stop offset="76%" stop-color="#0284C7"/>
      <stop offset="100%" stop-color="#082F49"/>
    </radialGradient>
    <linearGradient id="${id('gold')}" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#FEF9C3"/>
      <stop offset="45%" stop-color="#F59E0B"/>
      <stop offset="100%" stop-color="#B45309"/>
    </linearGradient>
    <linearGradient id="${id('ear-in')}" x1="0%" y1="0%" x2="0%" y2="100%">
      <stop offset="0%" stop-color="#FFF2EC"/>
      <stop offset="62%" stop-color="#FDA4AF"/>
      <stop offset="100%" stop-color="#E11D48"/>
    </linearGradient>
  </defs>

  <ellipse class="sp-m-shadow" cx="63" cy="123.5" rx="22" ry="3.2" fill="url(#${id('shadow')})"/>

  <!-- Sweeping glossy long wavy hair flowing gracefully off to the right behind her waist -->
  <g class="sp-hair-back">
    <path d="M51 16 C40 22, 36 36, 40 50 C41 55, 38 60, 40 65 C43 60, 46 54, 48 48 L79 44 C85 50, 88 58, 86 68 C84 74, 80 78, 82 82 C90 77, 97 66, 97 52 C97 34, 88 18, 74 14 C65 11, 56 12, 51 16 Z" fill="url(#${id('hair-back')})"/>
    <!-- Swept silky ponytail curve highlighting open waist/hip silhouette on the left! -->
    <path d="M84 26 C100 31, 108 47, 102 67 C98 78, 90 84, 83 84 C88 76, 92 64, 90 50 C88 40, 85 33, 81 29 Z" fill="url(#${id('hair-back')})"/>
    <path d="M93 38 C99 49, 98 64, 90 77" fill="none" stroke="#FFC4A0" stroke-opacity="0.46" stroke-width="1.5" stroke-linecap="round"/>
  </g>

  <!-- Supporting right-side long sculpted leg (slightly angled back for chic S-curve) -->
  <g class="sp-hoof-r">
    <path d="M64.8 70.5 C71.2 71.2, 74.8 77.6, 73.6 87.2 C72.6 93.4, 71.0 98.4, 71.4 103.8 C71.8 107.6, 71.4 111.0, 70.4 113.5 H66.2 C66.2 108.5, 65.8 104.2, 65.0 99.6 C64.2 94.8, 64.4 89.2, 63.8 83.8 C63.2 78.2, 61.6 73.8, 64.8 70.5 Z" fill="url(#${id('leg-b')})"/>
    <!-- Subtle inner thigh / knee shading -->
    <path d="M70.6 78.0 C72.0 82.8, 71.2 88.6, 69.6 93.8" fill="none" stroke="#FFF7F0" stroke-opacity="0.40" stroke-width="1.3" stroke-linecap="round"/>
    <!-- Sleek heeled knee-boot (back leg) -->
    <path d="M65.8 102.0 C68.0 101.2, 70.6 101.4, 72.0 102.8 C72.4 108.2, 71.6 114.0, 73.2 117.4 C74.4 119.8, 75.6 121.0, 74.4 122.0 C72.6 122.6, 69.8 122.6, 68.4 121.4 L68.0 119.2 L66.6 122.0 H64.8 L65.2 116.8 C65.4 112.2, 65.6 107.2, 65.8 102.0 Z" fill="url(#${id('boot')})"/>
    <path d="M65.6 102.6 Q68.8 101.2 72.0 103.0" fill="none" stroke="url(#${id('gold')})" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M70.2 105.0 C70.4 110.2, 70.4 114.6, 71.4 118.0" fill="none" stroke="#FFFFFF" stroke-opacity="0.34" stroke-width="1.15" stroke-linecap="round"/>
  </g>

  <!-- Foreground sculpted left leg (popped hip, curved outer thigh -> slim knee -> sleek tapered calf -> glossy heeled boot!) -->
  <g class="sp-hoof-l">
    <path d="M49.0 69.2 C45.2 76.2, 46.2 86.2, 50.2 94.8 C52.4 99.6, 53.6 104.2, 53.4 108.8 H58.6 C59.4 103.8, 60.8 98.4, 60.6 93.2 C60.4 88.2, 61.6 82.8, 62.6 77.6 C63.6 72.6, 60.2 68.2, 54.8 68.0 C52.0 67.9, 50.2 68.2, 49.0 69.2 Z" fill="url(#${id('leg-f')})"/>
    <!-- Soft silky thigh & shin highlights accentuating sculpted leg contour -->
    <path d="M51.4 76.8 C49.6 82.8, 50.8 89.2, 53.4 94.6" fill="none" stroke="#FFF9F4" stroke-opacity="0.50" stroke-width="1.7" stroke-linecap="round"/>
    <ellipse cx="54.2" cy="94.2" rx="1.8" ry="2.5" fill="#FFF7F0" opacity="0.34"/>
    <!-- Subtle inner shadow defining shapely thigh gap -->
    <path d="M60.8 78.6 C61.2 84.0, 60.2 89.8, 59.6 94.4" fill="none" stroke="#C97758" stroke-opacity="0.42" stroke-width="1.1" stroke-linecap="round"/>
    <!-- Sleek thigh-hugging/mid-calf glossy heeled pilot boot -->
    <path d="M52.8 103.2 C55.0 101.8, 58.2 101.8, 59.8 103.6 C59.6 109.2, 58.6 115.2, 56.2 118.8 C54.8 121.0, 52.4 122.4, 50.2 122.2 C48.4 122.0, 48.2 120.4, 49.6 118.8 C51.2 117.0, 52.2 114.4, 52.6 111.0 C52.8 108.4, 52.8 105.6, 52.8 103.2 Z" fill="url(#${id('boot')})"/>
    <!-- Elegant thin stiletto heel -->
    <path d="M56.2 117.8 L56.8 122.4 H58.4 L58.2 116.8 Z" fill="#1D0804"/>
    <path d="M52.6 103.6 Q56.2 101.8 60.0 103.8" fill="none" stroke="url(#${id('gold')})" stroke-width="1.65" stroke-linecap="round"/>
    <path d="M54.2 105.8 C54.0 110.8, 53.0 115.6, 50.8 119.4" fill="none" stroke="#FFFFFF" stroke-opacity="0.46" stroke-width="1.35" stroke-linecap="round"/>
  </g>

  <!-- Graceful slender left arm resting confidently on the popped hip curve -->
  <g class="sp-arm-l">
    <path d="M52.2 44.2 C45.2 46.8, 40.4 53.2, 42.6 59.2 C44.2 63.4, 47.4 66.2, 51.4 67.6 L52.6 64.6 C49.4 63.2, 47.2 60.8, 46.4 58.0 C45.4 54.4, 48.4 50.2, 53.2 48.2 Z" fill="url(#${id('skin')})" stroke="#DA9274" stroke-opacity="0.45" stroke-width="0.5"/>
    <path d="M53.0 42.8 C48.4 44.2, 45.4 47.2, 44.4 50.6 L49.6 52.8 C51.0 50.2, 52.8 47.6, 54.2 45.0 Z" fill="url(#${id('cream')})" stroke="#DEB098" stroke-width="0.6"/>
  </g>

  <!-- Graceful slender right arm raised playfully waving -->
  <g class="sp-arm-r">
    <path d="M72.6 44.2 C79.8 46.2, 86.2 44.0, 90.2 37.6 C91.2 35.8, 93.4 36.6, 92.6 38.6 C88.6 47.6, 81.0 51.6, 71.8 48.6 Z" fill="url(#${id('skin')})" stroke="#DA9274" stroke-opacity="0.45" stroke-width="0.5"/>
    <circle cx="91.8" cy="37.2" r="2.1" fill="url(#${id('skin')})"/>
    <path d="M71.8 42.8 C76.0 44.2, 78.8 47.0, 79.8 50.4 L74.4 52.0 C73.2 49.4, 71.8 47.0, 70.6 44.8 Z" fill="url(#${id('cream')})" stroke="#DEB098" stroke-width="0.6"/>
  </g>

  <!-- Slender neck & delicate collarbone -->
  <rect x="59.4" y="36.4" width="6.2" height="7.4" rx="3.0" fill="url(#${id('skin')})"/>
  <path d="M59.4 38.8 Q62.5 41.4 65.6 38.8" fill="#E39A7A" opacity="0.34"/>

  <!-- Hourglass S-curve tailored pilot outfit: crisp ivory collar top + cinched waist + sleek sculpted hip-hugging skirt! -->
  <!-- Full graceful hourglass outer silhouette (cinched narrow waist -> lush feminine hip flare!) -->
  <path d="M52.8 43.2 C55.6 41.4, 69.8 41.4, 72.4 43.2 C75.2 46.0, 74.0 51.4, 69.4 55.2 C67.6 56.8, 67.4 58.6, 68.8 60.8 C73.4 64.6, 76.2 70.6, 74.6 76.2 C66.8 79.4, 52.2 78.6, 46.8 74.6 C45.4 69.0, 48.2 62.6, 53.6 59.8 C55.6 58.4, 56.0 56.6, 54.4 54.8 C50.8 50.8, 50.0 45.8, 52.8 43.2 Z" fill="url(#${id('suit')})" stroke="#8A1C03" stroke-opacity="0.38" stroke-width="0.75"/>
  <!-- Sculpted glossy highlight curves defining bust, narrow waist & hip roundness -->
  <path d="M52.6 48.8 C54.8 46.4, 59.4 46.4, 62.2 49.0 C65.2 46.4, 69.8 46.4, 72.2 48.8" fill="none" stroke="#FFE6D5" stroke-opacity="0.58" stroke-width="1.35" stroke-linecap="round"/>
  <path d="M50.0 64.8 C48.2 68.6, 48.6 72.2, 51.4 74.6" fill="none" stroke="url(#${id('suit-hi')})" stroke-width="3.4" stroke-linecap="round"/>
  <path d="M71.2 63.6 C73.6 67.2, 74.0 71.2, 71.8 74.2" fill="none" stroke="#FFB892" stroke-opacity="0.46" stroke-width="2.0" stroke-linecap="round"/>
  <!-- Chic ivory pilot shoulder yoke & V-lapel -->
  <path d="M52.6 43.2 C55.4 41.2, 70.0 41.2, 72.6 43.2 C72.6 45.6, 68.2 48.4, 62.6 48.6 C57.0 48.4, 52.6 45.6, 52.6 43.2 Z" fill="url(#${id('cream')})" stroke="#DDA88E" stroke-width="0.65"/>
  <!-- Cute rose-pink ribbon tie + gold wing brooch -->
  <path d="M62.6 42.6 L59.4 46.4 L62.6 48.0 L65.8 46.4 Z" fill="url(#${id('bow')})" stroke="#9F1239" stroke-opacity="0.38" stroke-width="0.5"/>
  <circle cx="62.6" cy="44.2" r="1.45" fill="url(#${id('gold')})"/>
  <!-- Sleek angled waist belt accentuating slim waist -->
  <path d="M54.2 58.6 Q61.8 61.2 68.8 59.0" fill="none" stroke="#26100B" stroke-width="2.8" stroke-linecap="round"/>
  <rect x="59.0" y="58.0" width="5.2" height="3.2" rx="0.95" transform="rotate(3 61.6 59.6)" fill="url(#${id('gold')})" stroke="#78350F" stroke-width="0.6"/>
  <!-- Subtle tailored side notch & crisp ivory hem trim showcasing the sculpted thigh -->
  <path d="M57.6 77.6 L59.2 71.8 L61.0 77.6" fill="url(#${id('leg-f')})"/>
  <path d="M47.0 73.6 Q53.4 76.8 58.2 77.0 M60.8 77.0 Q67.6 77.4 74.2 75.2" fill="none" stroke="#FFF6EE" stroke-width="1.65" stroke-linecap="round" opacity="0.95"/>

  <!-- Head Rig (sleeker refined proportions matching graceful figure!) -->
  <g class="sp-head-rig">
    <!-- Signature curved coral-orange ox-horse horns -->
    <g>
      <path d="M46.6 15.8 C39.4 13.8, 37.8 8.0, 42.2 4.6 C44.2 3.0, 42.8 0.4, 39.6 1.8 C33.0 4.6, 32.4 15.4, 40.0 19.8 C43.0 21.4, 45.8 20.8, 48.0 19.6 Z" fill="url(#${id('horn')})"/>
      <path d="M40.4 3.2 C35.6 5.8, 35.0 13.4, 40.4 17.6" fill="none" stroke="#FFF8F0" stroke-opacity="0.72" stroke-width="1.35" stroke-linecap="round"/>
      <path d="M78.6 15.8 C85.8 13.8, 87.4 8.0, 83.0 4.6 C81.0 3.0, 82.4 0.4, 85.6 1.8 C92.2 4.6, 92.8 15.4, 85.2 19.8 C82.2 21.4, 79.4 20.8, 77.2 19.6 Z" fill="url(#${id('horn')})"/>
      <path d="M84.8 3.2 C89.6 5.8, 90.2 13.4, 84.8 17.6" fill="none" stroke="#FFF8F0" stroke-opacity="0.64" stroke-width="1.25" stroke-linecap="round"/>
    </g>

    <!-- Cute delicate ears -->
    <g class="sp-ear-l">
      <path d="M47.0 19.4 C43.4 13.0, 45.6 7.0, 49.4 7.4 C52.6 7.8, 54.4 13.4, 52.8 19.2 Z" fill="url(#${id('hair')})"/>
      <path d="M48.2 17.8 C46.2 13.6, 47.6 9.8, 49.6 10.0 C51.4 10.4, 52.6 14.0, 51.2 17.6 Z" fill="url(#${id('ear-in')})"/>
    </g>
    <g class="sp-ear-r">
      <path d="M78.2 19.4 C81.8 13.0, 79.6 7.0, 75.8 7.4 C72.6 7.8, 70.8 13.4, 72.4 19.2 Z" fill="url(#${id('hair')})"/>
      <path d="M77.0 17.8 C79.0 13.6, 77.6 9.8, 75.6 10.0 C73.8 10.4, 72.6 14.0, 74.0 17.6 Z" fill="url(#${id('ear-in')})"/>
    </g>

    <!-- Pretty graceful oval face (slightly tapered chin = refined anime beauty!) -->
    <path d="M62.6 11.4 C73.6 11.4, 79.4 18.8, 78.6 27.6 C77.8 35.6, 69.8 39.6, 62.6 39.6 C55.4 39.6, 47.4 35.6, 46.6 27.6 C45.8 18.8, 51.6 11.4, 62.6 11.4 Z" fill="url(#${id('skin')})" stroke="#DF9B7E" stroke-opacity="0.45" stroke-width="0.6"/>
    <!-- Soft peach blush -->
    <ellipse cx="51.6" cy="31.2" rx="4.2" ry="2.2" fill="url(#${id('blush')})"/>
    <ellipse cx="73.6" cy="31.2" rx="4.2" ry="2.2" fill="url(#${id('blush')})"/>

    <!-- Expressive jewel-like eyes with sleek winged eyeliner -->
    <g class="sp-eye-open">
      <g class="sp-eyes-blink">
        <ellipse cx="55.0" cy="27.2" rx="4.8" ry="5.1" fill="#FFFFFF" stroke="#6D2812" stroke-opacity="0.28" stroke-width="0.5"/>
        <ellipse cx="70.2" cy="27.2" rx="4.8" ry="5.1" fill="#FFFFFF" stroke="#6D2812" stroke-opacity="0.28" stroke-width="0.5"/>
        <g class="sp-pupils">
          <ellipse cx="55.4" cy="27.4" rx="3.7" ry="4.1" fill="url(#${id('iris')})"/>
          <circle cx="55.4" cy="27.2" r="1.9" fill="#1C0904"/>
          <path d="M52.9 29.6 Q55.4 31.2 57.9 29.6" fill="none" stroke="#FEF08A" stroke-opacity="0.68" stroke-width="1.0" stroke-linecap="round"/>
          <ellipse cx="56.8" cy="25.4" rx="1.45" ry="1.25" transform="rotate(-18 56.8 25.4)" fill="#FFFFFF"/>
          <circle cx="54.0" cy="29.2" r="0.65" fill="#FFF7ED" opacity="0.92"/>
          <ellipse cx="69.8" cy="27.4" rx="3.7" ry="4.1" fill="url(#${id('iris')})"/>
          <circle cx="69.8" cy="27.2" r="1.9" fill="#1C0904"/>
          <path d="M67.3 29.6 Q69.8 31.2 72.3 29.6" fill="none" stroke="#FEF08A" stroke-opacity="0.68" stroke-width="1.0" stroke-linecap="round"/>
          <ellipse cx="71.2" cy="25.4" rx="1.45" ry="1.25" transform="rotate(-18 71.2 25.4)" fill="#FFFFFF"/>
          <circle cx="68.4" cy="29.2" r="0.65" fill="#FFF7ED" opacity="0.92"/>
        </g>
        <g class="sp-pupils-shock">
          <circle cx="55.2" cy="27.4" r="1.4" fill="#1C0904"/>
          <circle cx="70.0" cy="27.4" r="1.4" fill="#1C0904"/>
        </g>
        <g class="sp-eyelids-doze">
          <path d="M50.2 27.4 A4.8 4.8 0 0 1 59.8 27.4 Q55.0 30.2 50.2 27.4 Z" fill="#F7C7AE"/>
          <path d="M50.0 27.6 Q55.0 30.6 60.0 27.6" fill="none" stroke="#3D1306" stroke-width="1.5" stroke-linecap="round"/>
          <path d="M65.4 27.4 A4.8 4.8 0 0 1 75.0 27.4 Q70.2 30.2 65.4 27.4 Z" fill="#F7C7AE"/>
          <path d="M65.2 27.6 Q70.2 30.6 75.2 27.6" fill="none" stroke="#3D1306" stroke-width="1.5" stroke-linecap="round"/>
        </g>
        <!-- Sleek winged cat-eye eyeliner -->
        <path d="M49.0 25.0 C51.0 22.2, 55.8 21.6, 59.8 24.0 C56.0 22.6, 51.8 23.0, 50.0 25.4 Z" fill="#2A0E06"/>
        <path d="M49.6 24.6 Q48.2 23.6 47.6 22.6" fill="none" stroke="#2A0E06" stroke-width="1.1" stroke-linecap="round"/>
        <path d="M76.2 25.0 C74.2 22.2, 69.4 21.6, 65.4 24.0 C69.2 22.6, 73.4 23.0, 75.2 25.4 Z" fill="#2A0E06"/>
        <path d="M75.6 24.6 Q77.0 23.6 77.6 22.6" fill="none" stroke="#2A0E06" stroke-width="1.1" stroke-linecap="round"/>
      </g>
    </g>

    <g class="sp-eye-happy">
      <path d="M50.8 27.8 Q55.0 22.8 59.2 27.8" fill="none" stroke="#3D1306" stroke-width="1.9" stroke-linecap="round"/>
      <path d="M66.0 27.8 Q70.2 22.8 74.4 27.8" fill="none" stroke="#3D1306" stroke-width="1.9" stroke-linecap="round"/>
    </g>

    <path d="M51.6 20.6 Q55.2 19.2 58.6 20.4" fill="none" stroke="#9A2D0C" stroke-width="0.95" stroke-linecap="round" opacity="0.72"/>
    <path d="M66.6 20.4 Q70.0 19.2 73.6 20.6" fill="none" stroke="#9A2D0C" stroke-width="0.95" stroke-linecap="round" opacity="0.72"/>
    <circle cx="62.6" cy="31.0" r="0.65" fill="#DA8E70"/>

    <!-- Confident sweet rosy lips -->
    <g class="sp-mouth-grin">
      <path d="M58.8 33.8 Q62.6 36.8 66.4 33.8" fill="none" stroke="#BE123C" stroke-width="1.4" stroke-linecap="round"/>
      <path d="M60.2 34.4 Q62.6 36.2 65.0 34.4 Z" fill="#FB7185" opacity="0.82"/>
      <g class="sp-drool-wrap" opacity="0"></g>
      <g class="sp-tongue" opacity="0"></g>
    </g>
    <g class="sp-mouth-open">
      <ellipse cx="62.6" cy="34.8" rx="3.0" ry="2.2" fill="#9F1239" stroke="#5A1C0A" stroke-width="0.7"/>
      <path d="M60.4 35.6 Q62.6 34.2 64.8 35.6 A2.6 1.6 0 0 1 60.4 35.6 Z" fill="#FDA4AF"/>
    </g>
    <g class="sp-mouth-focus">
      <path d="M60.0 34.4 Q62.6 35.2 65.2 34.4" fill="none" stroke="#BE123C" stroke-width="1.35" stroke-linecap="round"/>
    </g>

    <!-- Soft wispy layered bangs + cheek-framing silky locks -->
    <path d="M44.6 26.4 C44.2 15.0, 52.0 8.6, 62.6 8.6 C73.2 8.6, 81.0 15.0, 80.6 26.4 C79.0 20.6, 75.8 16.4, 71.8 14.6 C70.2 18.6, 67.0 21.0, 63.8 21.6 C64.2 18.2, 63.4 15.4, 62.0 13.8 C59.8 18.0, 56.6 20.8, 52.8 21.4 C53.4 18.4, 52.8 16.2, 51.6 14.8 C48.8 17.4, 46.2 21.2, 44.6 26.4 Z" fill="url(#${id('hair')})"/>
    <path d="M45.8 22.8 C43.4 30.0, 43.8 38.6, 47.6 45.2 C47.6 41.0, 48.0 34.6, 48.4 28.4 Z" fill="url(#${id('hair')})"/>
    <path d="M79.4 22.8 C81.8 30.0, 81.4 38.6, 77.6 45.2 C77.6 41.0, 77.2 34.6, 76.8 28.4 Z" fill="url(#${id('hair')})"/>
    <path d="M50.4 14.2 Q62.6 9.6 74.8 14.2" fill="none" stroke="url(#${id('hair-hi')})" stroke-width="2.6" stroke-linecap="round"/>

    <!-- Delicate rose-pink bow by her horn -->
    <g transform="translate(49.8,10.8) rotate(-18)">
      <path d="M0 0 C-3.8 -3.6, -8.2 -1.8, -7.2 1.8 C-6.4 4.2, -2.6 3.2, 0 1.0 Z" fill="url(#${id('bow')})" stroke="#9F1239" stroke-width="0.5"/>
      <path d="M0 0 C3.8 -3.6, 8.2 -1.8, 7.2 1.8 C6.4 4.2, 2.6 3.2, 0 1.0 Z" fill="url(#${id('bow')})" stroke="#9F1239" stroke-width="0.5"/>
      <circle cx="0" cy="0.4" r="1.7" fill="#FFF1F2" stroke="#BE123C" stroke-width="0.5"/>
    </g>

    <!-- Slim rose-gold & aqua pilot goggles -->
    <g class="sp-goggles">
      <path d="M47.2 16.0 Q62.6 13.6 78.0 16.0" fill="none" stroke="#4E342E" stroke-width="2.0" stroke-linecap="round"/>
      <rect x="50.4" y="11.2" width="10.6" height="6.8" rx="3.4" fill="url(#${id('goggle-frame')})" stroke="#4E342E" stroke-width="0.6"/>
      <rect x="51.4" y="12.0" width="8.6" height="5.2" rx="2.6" fill="url(#${id('lens')})"/>
      <path class="sp-lens-glint" d="M52.6 13.0 C54.0 12.2, 56.0 12.2, 57.6 13.0 L55.0 16.2 C53.4 16.0, 52.2 14.8, 52.6 13.0 Z" fill="#FFFFFF" opacity="0.58"/>
      <rect x="64.2" y="11.2" width="10.6" height="6.8" rx="3.4" fill="url(#${id('goggle-frame')})" stroke="#4E342E" stroke-width="0.6"/>
      <rect x="65.2" y="12.0" width="8.6" height="5.2" rx="2.6" fill="url(#${id('lens')})"/>
      <path class="sp-lens-glint" d="M66.4 13.0 C67.8 12.2, 69.8 12.2, 71.4 13.0 L68.8 16.2 C67.2 16.0, 66.0 14.8, 66.4 13.0 Z" fill="#FFFFFF" opacity="0.58"/>
      <rect x="61.0" y="13.6" width="3.2" height="1.8" rx="0.9" fill="url(#${id('goggle-frame')})"/>
    </g>

    <!-- Delicate earpiece mic -->
    <g>
      <rect x="77.2" y="26.8" width="2.8" height="5.6" rx="1.4" fill="url(#${id('goggle-frame')})" stroke="#4E342E" stroke-width="0.5"/>
      <path d="M78.4 31.2 C79.8 35.6, 75.8 38.4, 69.8 38.0" fill="none" stroke="#3E2723" stroke-width="1.25" stroke-linecap="round"/>
      <rect x="66.6" y="36.4" width="4.0" height="2.8" rx="1.4" fill="#231815" stroke="#FDA4AF" stroke-width="0.45"/>
      <circle class="sp-mic-led" cx="68.6" cy="37.8" r="1.1" fill="#F59E0B"/>
    </g>

    <!-- Shared pose props -->
    <g class="sp-prop-snot"><g class="sp-zzz"><path d="M88 12 H93 L88 17 H93.5" fill="none" stroke="#38BDF8" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M96 4 H100 L96 8 H100.5" fill="none" stroke="#7DD3FC" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></g></g>
    <g class="sp-prop-question"><path d="M90 7 C90 4, 95 3.8, 95 7 C95 9.2, 92.5 9.8, 92.5 11.4" fill="none" stroke="#FB7185" stroke-width="2.0" stroke-linecap="round"/><circle cx="92.5" cy="14.4" r="1.2" fill="#FB7185"/></g>
    <g class="sp-prop-stars"><path d="M24 12 L25.5 15.5 L29 17 L25.5 18.5 L24 22 L22.5 18.5 L19 17 L22.5 15.5 Z" fill="#F59E0B"/><path d="M100 8 L101.4 11.2 L104.6 12.6 L101.4 14 L100 17.2 L98.6 14 L95.4 12.6 L98.6 11.2 Z" fill="#FB7185"/><circle cx="17" cy="9" r="1.3" fill="#FBBF24"/></g>
    <g class="sp-prop-shock"><path d="M56 1 L58 6 M65 0 L64 5.5 M73 3 L70 7" fill="none" stroke="#FB7185" stroke-width="1.9" stroke-linecap="round"/></g>
  </g>
</svg>`;
};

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
.sp-mascot-svg.sp-mascot-female{transform:scale(1.1);transform-origin:64px 66px}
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
let lastRenderedFeedKey = '';
let lastRenderedMonitorKey = '';
let lastRenderedSettingsKey = '';
let lastRenderedPersona: PilotMascotPersona | null = null;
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
  { pose: 'derp', ms: 4400, mood: '发呆流哈喇子中 · 戳我试试' },
  { pose: 'slurp', ms: 2600, mood: '吸溜~ 把哈喇子舔回去' },
  { pose: 'tilt', ms: 3800, mood: '歪头偷瞄你在干啥…' },
  { pose: 'goggles', ms: 3200, mood: '拉下护目镜假装很专业' },
  { pose: 'doze', ms: 4500, mood: '犯困打盹…呼噜吹个鼻涕泡' },
  { pose: 'happy', ms: 3100, mood: '开心晃牛角踢踏小分蹄~' },
];

const POKE_REACTIONS: Array<{ pose: MascotPose; quip: string }> = [
  { pose: 'shock', quip: '咴？！吓得俺大门牙都差点蹦出来！' },
  { pose: 'happy', quip: '嘿嘿~ 挠痒痒好舒服呀！' },
  { pose: 'goggles', quip: '别闹，拉下护目镜严肃执勤中！' },
  { pose: 'slurp', quip: '吸溜~ 哈喇子差点滴你鼠标上！' },
  { pose: 'tilt', quip: '嗯？有啥活儿要派给小傻犇吗？' },
  { pose: 'doze', quip: '困死啦…让俺再吹个鼻涕泡~' },
];

const computeActiveMascotState = (view: PilotStatusView | null): { pose: MascotPose; mood: string } => {
  if (pokePose && pokeQuip) {
    return { pose: pokePose, mood: pokeQuip };
  }
  const voiceLive = Boolean(view?.micActive);
  const transcribing = voiceLive && Boolean(view?.voiceTelemetry.transcribing);
  const speaking = Boolean(view?.ttsSpeaking) || (voiceLive && (Boolean(view?.voiceTelemetry.speechActive) || transcribing));
  if (busyAction === 'recognize' || busyAction === 'chat' || busyAction === 'highlight' || view?.agentLoopStep) {
    return {
      pose: 'goggles',
      mood: view?.agentLoopStep || '拉下护目镜专注执行中…',
    };
  }
  if (Date.now() < celebrateUntil) {
    return { pose: 'happy', mood: '搞定啦！得意晃晃小牛角~' };
  }
  if (speaking) {
    return {
      pose: 'talk',
      mood: transcribing ? t('voiceTranscribingStatus') : t('mascotMoodSpeaking'),
    };
  }
  if (voiceLive) {
    return { pose: 'listen', mood: t('mascotMoodListening') };
  }
  if (view?.watchActive) {
    return { pose: 'goggles', mood: t('mascotMoodWatching') };
  }
  const step = IDLE_THEATER_STEPS[idleStepIndex % IDLE_THEATER_STEPS.length];
  return { pose: step.pose, mood: step.mood };
};

const syncAllMascotPoses = (): void => {
  const { pose, mood } = computeActiveMascotState(statusView);
  document.querySelectorAll<SVGElement>('.sp-mascot-svg').forEach((svg) => {
    if (svg.getAttribute('data-pose') !== pose) {
      svg.setAttribute('data-pose', pose);
    }
  });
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

const loadStatus = async (): Promise<void> => {
  try {
    const res = await host.request({ method: 'GET', path: '/api/superpilot/status' });
    if (res.status < 400) {
      const parsed = parsePilotStatus(res.body);
      if (parsed) {
        statusView = parsed;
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
    const msg = err instanceof Error ? err.message : String(err);
    if (isNetworkDisconnectError(msg)) {
      connectionLost = true;
      lastError = null;
    } else {
      lastError = msg;
    }
  }
  render();
};

const runAction = async (
  name: string,
  apiPath: string,
  payload?: Record<string, unknown>,
  scrollStreamToBottom = false,
): Promise<void> => {
  const isPreemptive = name === 'estop' || name === 'voice-stop' || name === 'chat';
  if (busyAction && !isPreemptive) return;
  busyAction = name;
  lastError = null;
  render();
  try {
    const res = await host.request({
      method: 'POST',
      path: apiPath,
      body: payload ? JSON.stringify(payload) : undefined,
    });
    if (res.status >= 400) {
      throw new Error(`HTTP ${res.status}`);
    }
    connectionLost = false;
    const updated = parsePilotStatus(res.body);
    if (updated) {
      statusView = updated;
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
    const msg = err instanceof Error ? err.message : String(err);
    if (isNetworkDisconnectError(msg)) {
      connectionLost = true;
    } else {
      lastError = msg;
      void host.toast({ kind: 'error', message: t('actionFailed') }).catch(() => {});
    }
  } finally {
    busyAction = null;
    render(scrollStreamToBottom);
  }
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
    view.feed.map((f) => [f.id, f.approvalState, f.text.length]),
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
      streamEl.innerHTML = `
        <div class="welcome">
          <div style="width:76px;height:76px">${buildMascotCharacterSvg('spw')}</div>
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

  if (!voiceStageMounted) {
    voiceStageMounted = true;
    voiceStageEl.innerHTML = `
      <div class="mascot-bar">
        <div class="mascot-left" data-act="poke-mascot" title="戳一戳小傻犇换个动作！">
          <div id="sp-mascot-av" class="mascot-avatar">${buildMascotCharacterSvg('spd')}</div>
          <div class="mascot-meta">
            <div id="sp-mascot-name" class="mascot-name">小傻犇领航员</div>
            <div id="sp-mascot-mood" class="mascot-mood"></div>
          </div>
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex:none">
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

  const interruptPill = document.getElementById('sp-interrupt-pill') as HTMLButtonElement | null;
  if (interruptPill) {
    interruptPill.classList.toggle('hidden', !isAgentBusy);
    interruptPill.title = t('interruptTitle');
    interruptPill.textContent = t('interruptNow');
  }

  const activePersona: PilotMascotPersona = view.mascotPersona === 'female' ? 'female' : 'male';
  if (lastRenderedPersona !== activePersona) {
    lastRenderedPersona = activePersona;
    const avNode = document.getElementById('sp-mascot-av');
    if (avNode) {
      avNode.innerHTML = activePersona === 'female' ? buildFemaleMascotCharacterSvg('spf') : buildMascotCharacterSvg('spd');
    }
    const nameNode = document.getElementById('sp-mascot-name');
    if (nameNode) {
      nameNode.textContent = activePersona === 'female' ? '小美犇领航员' : '小傻犇领航员';
    }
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
    floatPill.innerHTML = `${SVG.pinCorner}<span>${escapeHtml(view.mascotVisible ? '悬浮开' : '悬浮关')}</span>`;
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
      heroBtn.disabled = false;
      heroBtn.innerHTML = `${SVG.hangupHero}<span>${escapeHtml(t('stopVoiceHero'))}</span>`;
    }
  } else {
    autoHidePref = view.autoHideOnStart;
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
    view.probes,
  ]);
  if (settingsKey !== lastRenderedSettingsKey) {
    lastRenderedSettingsKey = settingsKey;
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
        <div class="meta">${escapeHtml(t('unihubManaged'))}（GUI识图打点: ${escapeHtml(view.fastModel)} · CUA规划推理: ${escapeHtml(view.verifyModel || view.fastModel)} · ASR: ${escapeHtml(view.asrModel)} · TTS: ${escapeHtml(view.ttsModel)}）</div>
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
          <input type="checkbox" class="sw" data-toggle="mcp" ${view.mcpEnabled ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('watchScreen'))}</span>
          <input type="checkbox" class="sw" data-toggle="watch" ${view.watchActive ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('liveMic'))}</span>
          <input type="checkbox" class="sw" data-toggle="mic" ${view.micActive ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
        </div>
        <div class="row between">
          <span class="sec-title">${escapeHtml(t('ttsToggleLabel'))}</span>
          <input type="checkbox" class="sw" data-toggle="tts" ${view.ttsEnabled ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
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
        <div class="sec-title">${escapeHtml(t('driversTitle'))}</div>
        ${probesHtml}
      </div>
    `;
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

  const personaBtn = target.closest<HTMLButtonElement>('button[data-persona]');
  if (personaBtn && !personaBtn.disabled) {
    const persona: PilotMascotPersona = personaBtn.dataset.persona === 'female' ? 'female' : 'male';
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
  }
});

let pollTimer: ReturnType<typeof setInterval> | null = null;
let timerTick: ReturnType<typeof setInterval> | null = null;

host.onReady((context: HostReadyContext) => {
  applyHostReady(context, document.documentElement);
  setPanelLocale(context.locale);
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
