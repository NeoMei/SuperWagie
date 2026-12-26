import { connectHost, type HostReadyContext } from '@openchamber/sdk';
import { applyHostReady } from '@openchamber/sdk/ui';
import { setPanelLocale, t } from './i18n.ts';
import {
  ALL_PILOT_MODES,
  parsePilotStatus,
  type DetectedWindowInfo,
  type PilotExecutionMode,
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

const MASCOT_CHARACTER_SVG = `
<svg class="sp-mascot-svg" viewBox="0 0 100 98" aria-label="小傻犇领航员">
  <ellipse class="sp-m-shadow" cx="50" cy="93" rx="22" ry="3.5" fill="currentColor" opacity=".14"/>
  <rect class="sp-hoof-l" x="35" y="77" width="9.5" height="13" rx="4.8" fill="#C93805"/>
  <rect class="sp-hoof-r" x="55.5" y="77" width="9.5" height="13" rx="4.8" fill="#C93805"/>
  <path d="M25 35 C8 34, 6 14, 22 10 C26 9, 27 14, 22 17 C15 20, 17 28, 28 28 Z" fill="#FA4E0E" stroke="#B83204" stroke-width="1.5"/>
  <path d="M75 35 C92 34, 94 14, 78 10 C74 9, 73 14, 78 17 C85 20, 83 28, 72 28 Z" fill="#FA4E0E" stroke="#B83204" stroke-width="1.5"/>
  <g class="sp-ear-l">
    <path d="M28 31 C24 17, 33 9, 39 14 C43 18, 42 27, 38 31 Z" fill="#FA4E0E" stroke="#B83204" stroke-width="1.5"/>
    <path d="M31 27 C29 20, 34 15, 37 18 C39 20, 38 25, 36 28 Z" fill="#FFD7C4"/>
  </g>
  <g class="sp-ear-r">
    <path d="M72 31 C76 17, 67 9, 61 14 C57 18, 58 27, 62 31 Z" fill="#FA4E0E" stroke="#B83204" stroke-width="1.5"/>
    <path d="M69 27 C71 20, 66 15, 63 18 C61 20, 62 25, 64 28 Z" fill="#FFD7C4"/>
  </g>
  <path d="M22 44 C13 46, 11 54, 19 54 C12 58, 12 66, 21 64 C16 69, 18 75, 25 71 Z" fill="#E04008"/>
  <rect x="21" y="24" width="58" height="57" rx="27" fill="#FA4E0E" stroke="#B83204" stroke-width="1.8"/>
  <path d="M49 27 L54 42 L46 42 Z" fill="#FFFDF9" opacity=".93"/>
  <g class="sp-goggles" transform="rotate(-5 50 34)">
    <path d="M22 34 Q50 29 78 34" stroke="#262930" stroke-width="3.1" fill="none"/>
    <rect x="28" y="26" width="19" height="13" rx="6" fill="#67E8F9" stroke="#262930" stroke-width="2.3"/>
    <rect x="53" y="26" width="19" height="13" rx="6" fill="#67E8F9" stroke="#262930" stroke-width="2.3"/>
    <line x1="32" y1="29" x2="37" y2="35" stroke="#FFF" stroke-width="1.6" stroke-linecap="round"/>
    <line x1="57" y1="29" x2="62" y2="35" stroke="#FFF" stroke-width="1.6" stroke-linecap="round"/>
  </g>
  <g class="sp-eyes-blink">
    <circle cx="38" cy="49" r="10" fill="#FFF" stroke="#8C2503" stroke-width="1.4"/>
    <circle cx="63" cy="50" r="8.2" fill="#FFF" stroke="#8C2503" stroke-width="1.4"/>
    <g class="sp-pupils">
      <circle cx="41.2" cy="48.5" r="4.3" fill="#1E1E24"/>
      <circle cx="42.6" cy="47" r="1.5" fill="#FFF"/>
      <circle cx="60" cy="50.8" r="3.6" fill="#1E1E24"/>
      <circle cx="61.2" cy="49.5" r="1.3" fill="#FFF"/>
    </g>
  </g>
  <ellipse cx="51" cy="66.5" rx="20" ry="12" fill="#FF6E33"/>
  <ellipse cx="44" cy="63" rx="2.5" ry="3.3" transform="rotate(-12 44 63)" fill="#FFFDF9"/>
  <ellipse cx="58" cy="63" rx="2.5" ry="3.3" transform="rotate(12 58 63)" fill="#FFFDF9"/>
  <rect class="sp-tooth" x="49.5" y="70" width="7.5" height="7" rx="2" fill="#FFFDF9" stroke="#B83204" stroke-width="1.1"/>
  <path d="M39 68.5 Q51 74.5 63 68.5" stroke="#FFFDF9" stroke-width="2.4" stroke-linecap="round" fill="none"/>
  <path d="M40.2 69.8 Q43.2 72.6 46.4 70.7" fill="#BAE6FD" stroke="#0284C7" stroke-width=".9" stroke-linecap="round"/>
  <g class="sp-drool">
    <path d="M41.7 70.9 L41.9 81.2 C40.2 82.9, 40.5 86.5, 43.2 86.5 C45.9 86.5, 46.2 82.9, 44.5 81.2 L44.7 70.9 Z" fill="#7DD3FC" stroke="#0284C7" stroke-width="1.15" stroke-linejoin="round"/>
    <circle cx="42.3" cy="83.5" r="1.1" fill="#FFF"/>
  </g>
  <circle class="sp-drool-drip" cx="43.2" cy="87.8" r="2.1" fill="#7DD3FC" stroke="#0284C7" stroke-width="1"/>
  <path d="M78 52 Q83 65 67 69.5" stroke="#262930" stroke-width="2.1" stroke-linecap="round" fill="none"/>
  <circle class="sp-mic-led" cx="66" cy="69.5" r="3.1" fill="#F59E0B" stroke="#18181B" stroke-width="1"/>
</svg>`;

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
.bubble-sub{font-size:10.5px;color:var(--oc-muted)}
.card-msg{width:100%;padding:10px 12px;border-radius:11px;border:1px solid var(--oc-border);background:var(--oc-elevated);display:flex;flex-direction:column;gap:7px}
.card-msg.approval{border-color:color-mix(in srgb,var(--oc-warning) 55%,var(--oc-border))}
.card-msg.voice-ev{padding:7px 11px;background:color-mix(in srgb,var(--oc-success) 8%,var(--oc-elevated));border-color:color-mix(in srgb,var(--oc-success) 30%,var(--oc-border))}
.card-head{display:flex;align-items:center;justify-content:space-between;gap:6px}
.lane-tag{font-size:10.5px;font-weight:600;padding:1px 7px;border-radius:6px;background:var(--oc-muted-surface);color:var(--oc-muted)}
.lane-tag.rec{background:color-mix(in srgb,var(--oc-primary) 15%,transparent);color:var(--oc-fg)}
.card-text{font-size:12.5px;white-space:pre-wrap;line-height:1.5}
.card-thumb{width:100%;max-height:142px;object-fit:cover;border-radius:7px;border:1px solid var(--oc-border);cursor:pointer}

/* Goofy Animated "小傻犇 Pilot" Mascot Card inside Panel */
.mascot-bar{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 10px;border-radius:12px;background:var(--oc-bg);border:1px solid var(--oc-border);position:relative}
.mascot-left{display:flex;align-items:center;gap:9px;min-width:0;cursor:pointer}
.mascot-avatar{width:56px;height:56px;flex:none;position:relative;display:flex;align-items:center;justify-content:center}
.sp-mascot-svg{width:56px;height:56px;overflow:visible;animation:spBob 2.4s ease-in-out infinite}
.voice-dock.live-call .sp-mascot-svg{animation:spBobFast 1.05s ease-in-out infinite}
.voice-dock.live-call .sp-mic-led{fill:#22C55E}
.mascot-avatar.poked .sp-mascot-svg{animation:spHop .45s cubic-bezier(.2,.9,.3,1.2)}
@keyframes spBob{0%,100%{transform:translateY(0) rotate(-1deg)}50%{transform:translateY(-4.5px) rotate(1.5deg)}}
@keyframes spBobFast{0%,100%{transform:translateY(0) scale(1)}50%{transform:translateY(-4px) scale(1.04)}}
@keyframes spHop{0%{transform:translateY(0)}35%{transform:translateY(-13px) scale(1.08) rotate(-7deg)}70%{transform:translateY(2px) scale(.96,1.04)}100%{transform:translateY(0)}}
.sp-ear-l{transform-origin:34px 28px;animation:spEarL 3.1s ease-in-out infinite}
.sp-ear-r{transform-origin:66px 28px;animation:spEarR 2.6s ease-in-out infinite}
.voice-dock.live-call .sp-ear-l,.voice-dock.live-call .sp-ear-r{animation-duration:.65s}
@keyframes spEarL{0%,84%,100%{transform:rotate(0)}90%{transform:rotate(-13deg)}95%{transform:rotate(5deg)}}
@keyframes spEarR{0%,76%,100%{transform:rotate(0)}83%{transform:rotate(14deg)}90%{transform:rotate(-4deg)}}
.sp-eyes-blink{transform-origin:50px 49px;animation:spBlink 4s infinite}
@keyframes spBlink{0%,93%,98%,100%{transform:scaleY(1)}95.5%{transform:scaleY(.1)}}
.sp-pupils{animation:spDerp 5.2s ease-in-out infinite}
@keyframes spDerp{0%,100%{transform:translate(0,0)}30%{transform:translate(2px,-1.5px)}65%{transform:translate(-2px,1px)}}
.voice-dock.live-call .sp-tooth{animation:spChatter .38s ease-in-out infinite}
@keyframes spChatter{0%,100%{transform:translateY(0)}50%{transform:translateY(1.8px)}}
.sp-drool{transform-origin:43px 70.8px;animation:spDroolYoYo 3.2s ease-in-out infinite}
.voice-dock.live-call .sp-drool{animation:spDroolSlurp 1.1s ease-in-out infinite}
@keyframes spDroolYoYo{0%,100%{transform:scaleY(.42)}58%{transform:scaleY(1.18)}70%{transform:scaleY(1.26)}85%{transform:scaleY(.3)}}
@keyframes spDroolSlurp{0%,100%{transform:scaleY(.28)}50%{transform:scaleY(.65)}}
.sp-drool-drip{animation:spDripFall 3.2s ease-in infinite}
.voice-dock.live-call .sp-drool-drip{opacity:0;animation:none}
@keyframes spDripFall{0%,64%{opacity:0;transform:translateY(0) scale(.6)}70%{opacity:1;transform:translateY(1px) scale(1)}92%{opacity:0;transform:translateY(12px) scale(.75)}100%{opacity:0}}
.sp-hoof-l{transform-origin:40px 80px;animation:spKickL 1.5s ease-in-out infinite}
.sp-hoof-r{transform-origin:60px 80px;animation:spKickR 1.5s ease-in-out infinite .75s}
@keyframes spKickL{0%,100%{transform:rotate(0)}50%{transform:rotate(15deg) translateY(-2px)}}
@keyframes spKickR{0%,100%{transform:rotate(0)}50%{transform:rotate(-15deg) translateY(-2px)}}
.mascot-meta{display:flex;flex-direction:column;gap:2px;min-width:0}
.mascot-name{font-size:12px;font-weight:600;display:flex;align-items:center;gap:5px}
.mascot-mood{font-size:11px;color:var(--oc-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.float-pill{height:27px;padding:0 9px;border-radius:999px;border:1px solid var(--oc-border);background:var(--oc-elevated);font-size:11px;font-weight:500;cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;flex:none}
.float-pill:hover:not(:disabled){background:var(--oc-hover)}
.float-pill.on{border-color:color-mix(in srgb,var(--oc-primary) 55%,var(--oc-border));background:color-mix(in srgb,var(--oc-primary) 13%,transparent);color:var(--oc-fg);font-weight:600}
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
let lastFeedCount = 0;
let isImeComposing = false;
let localVoiceStartMs: number | null = null;
let autoHidePref = false;
let pokeQuip: string | null = null;
let pokeTimer: ReturnType<typeof setTimeout> | null = null;
const POKE_QUIPS = [
  '吸溜~ 哈喇子差点滴你键盘上！',
  '咴~ 别戳俺的大门牙！',
  '点下面开始语音伴侣，俺飘去右下角陪你！',
  '俺两只眼睛各看各的，盯屏更全面！',
];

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
  if (busyAction) return;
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
  const disabled = Boolean(busyAction);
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

  // 4. Recognition & Voice Timeline
  const feedKey = JSON.stringify(
    view.feed.map((f) => [f.id, f.approvalState, f.text.length]),
  ) + `|${disabled}`;

  if (feedKey !== lastRenderedFeedKey) {
    const wasNearBottom =
      streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight < 60;
    const prevTop = streamEl.scrollTop;
    const addedNew = view.feed.length > lastFeedCount;
    lastFeedCount = view.feed.length;
    lastRenderedFeedKey = feedKey;

    if (view.feed.length === 0) {
      streamEl.innerHTML = `
        <div class="welcome">
          <div style="width:76px;height:76px">${MASCOT_CHARACTER_SVG}</div>
          <div class="welcome-title">${escapeHtml(t('emptyWelcomeTitle'))}</div>
          <div class="welcome-desc">${escapeHtml(t('emptyWelcomeDesc'))}</div>
        </div>
      `;
    } else {
      streamEl.innerHTML = view.feed.map((item) => renderFeedItem(item, disabled)).join('');
    }

    if (forceScrollBottom || addedNew || wasNearBottom) {
      streamEl.scrollTop = streamEl.scrollHeight;
    } else {
      streamEl.scrollTop = prevTop;
    }
  }

  // 5. HERO VOICE COMPANION DOCK + Animated "小傻犇 Pilot" Mascot Bar!
  voiceDockEl.classList.toggle('live-call', voiceLive);
  const transcribing = voiceLive && Boolean(view.voiceTelemetry.transcribing);
  const speaking = voiceLive && (Boolean(view.voiceTelemetry.speechActive) || transcribing);
  const moodText = pokeQuip
    ? pokeQuip
    : view.agentLoopStep
      ? view.agentLoopStep
      : transcribing
        ? t('voiceTranscribingStatus')
        : speaking
          ? t('mascotMoodSpeaking')
          : voiceLive
            ? t('mascotMoodListening')
            : view.watchActive
              ? t('mascotMoodWatching')
              : t('mascotMoodIdle');

  const mascotHeaderHtml = `
    <div class="mascot-bar">
      <div class="mascot-left" data-act="poke-mascot">
        <div id="sp-mascot-av" class="mascot-avatar">${MASCOT_CHARACTER_SVG}</div>
        <div class="mascot-meta">
          <div class="mascot-name">小傻犇领航员</div>
          <div class="mascot-mood">${escapeHtml(moodText)}</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:5px;flex:none">
        <button type="button" class="float-pill ${view.ttsEnabled ? 'on' : ''}" data-act="toggle-tts" title="${escapeHtml(t('ttsToggleLabel'))}" ${disabled ? 'disabled' : ''}>
          ${view.ttsEnabled ? SVG.speakerOn : SVG.speakerOff}
          <span>${escapeHtml(view.ttsEnabled ? t('ttsShortOn') : t('ttsShortOff'))}</span>
        </button>
        <button type="button" class="float-pill ${view.mascotVisible ? 'on' : ''}" data-act="toggle-mascot" ${disabled ? 'disabled' : ''}>
          ${SVG.pinCorner}
          <span>${escapeHtml(view.mascotVisible ? '悬浮开' : '悬浮关')}</span>
        </button>
      </div>
    </div>
  `;

  if (voiceLive) {
    const elapsed = formatElapsed(localVoiceStartMs ?? view.voiceSessionStartedAt);
    voiceStageEl.innerHTML = `
      ${mascotHeaderHtml}
      <div style="height:8px"></div>
      <div class="voice-live-bar">
        <div class="wave-wrap">
          <div class="wave-bars">
            <span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span>
            <span class="wave-bar"></span><span class="wave-bar"></span><span class="wave-bar"></span>
          </div>
          <span class="voice-live-text">${escapeHtml(transcribing ? t('voiceTranscribingStatus') : speaking ? t('voiceSpeakingStatus') : t('voiceListeningStatus'))}</span>
        </div>
        <span class="voice-timer">${elapsed}</span>
      </div>
      <div style="height:8px"></div>
      <button type="button" class="hero-voice-btn stop" data-act="voice-stop" ${disabled ? 'disabled' : ''}>
        ${SVG.hangupHero}
        <span>${escapeHtml(t('stopVoiceHero'))}</span>
      </button>
    `;
  } else {
    autoHidePref = view.autoHideOnStart;
    voiceStageEl.innerHTML = `
      ${mascotHeaderHtml}
      <div style="height:7px"></div>
      <label class="autohide-row">
        <input type="checkbox" data-toggle="autohide" ${autoHidePref ? 'checked' : ''} />
        <span>${escapeHtml(t('autoHideLabel'))}</span>
      </label>
      <div style="height:7px"></div>
      <button type="button" class="hero-voice-btn start" data-act="voice-start" ${disabled ? 'disabled' : ''}>
        ${SVG.micHero}
        <span>${escapeHtml(t('startVoiceHero'))}</span>
      </button>
    `;
  }

  // Collapsed-by-default Secondary Text Input Drawer
  textDrawerEl.classList.toggle('hidden', !showTextFallback);
  kbToggleEl.innerHTML = `${SVG.keyboard}<span>${escapeHtml(showTextFallback ? t('hideTextFallback') : t('toggleTextFallback'))}</span>`;
  clearBtnEl.textContent = view.feed.length > 0 ? t('clearChat') : '';
  clearBtnEl.style.display = view.feed.length > 0 ? 'inline-flex' : 'none';
  if (inputEl.placeholder !== t('inputPlaceholder')) {
    inputEl.placeholder = t('inputPlaceholder');
  }
  sendBtnEl.textContent = t('sendBtn');
  sendBtnEl.disabled = disabled;

  // 6. Settings Drawer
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
        <span class="meta">${escapeHtml(view.fastModel)}</span>
      </div>
      <div class="meta">${escapeHtml(t('subtitle'))}</div>
      <div class="meta">${escapeHtml(t('unihubManaged'))}（VLM: ${escapeHtml(view.fastModel)} · ASR: ${escapeHtml(view.asrModel)} · TTS: ${escapeHtml(view.ttsModel)}）</div>
      <div class="acts">
        <button type="button" class="btn pri" data-act="start" ${disabled ? 'disabled' : ''}>${escapeHtml(view.running ? t('restartDaemon') : t('startDaemon'))}</button>
        ${view.running ? `<button type="button" class="btn" data-act="stop" ${disabled ? 'disabled' : ''}>${escapeHtml(t('stopDaemon'))}</button>` : ''}
        <button type="button" class="btn" data-act="hud" ${disabled ? 'disabled' : ''}>${escapeHtml(t('testHud'))}</button>
        <button type="button" class="btn danger" data-act="estop" ${disabled ? 'disabled' : ''}>${escapeHtml(t('emergencyStop'))}</button>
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

const submitFallbackNote = async (): Promise<void> => {
  const text = inputEl.value.trim();
  if (!text || busyAction) return;
  inputEl.value = '';
  await runAction('chat', '/api/superpilot/chat', { text, attachScreen: true }, true);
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

  const actEl = target.closest<HTMLElement>('[data-act]');
  if (!actEl || (actEl instanceof HTMLButtonElement && actEl.disabled)) return;
  const act = actEl.dataset.act;
  const hostUrl = safeReferrerOrigin();
  if (act === 'poke-mascot') {
    pokeQuip = POKE_QUIPS[Math.floor(Math.random() * POKE_QUIPS.length)];
    render();
    const av = document.getElementById('sp-mascot-av');
    av?.classList.remove('poked');
    void av?.offsetWidth;
    av?.classList.add('poked');
    if (pokeTimer) clearTimeout(pokeTimer);
    pokeTimer = setTimeout(() => {
      pokeQuip = null;
      render();
    }, 2800);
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
    void runAction('start', statusView?.running ? '/api/superpilot/daemon/restart' : '/api/superpilot/daemon/start');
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
  if (pollTimer) return;
  void loadStatus();
  // Adaptive fast poll: 360ms during active voice sessions so spoken transcripts print immediately; 2.8s when idle
  let lastIdlePollAt = 0;
  pollTimer = setInterval(() => {
    if (busyAction || document.hidden) return;
    const now = Date.now();
    if (statusView?.micActive || (now - lastIdlePollAt >= 2_800)) {
      lastIdlePollAt = now;
      void loadStatus();
    }
  }, 360);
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
