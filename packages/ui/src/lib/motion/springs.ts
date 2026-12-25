export type SpringSpec = {
  duration: number;
  bounce: number;
};

const SETTLE_EPSILON = 0.001;

const springPosition = ({ duration, bounce }: SpringSpec, t: number): number => {
  const omega = (2 * Math.PI) / duration;
  const zeta = 1 - Math.min(Math.max(bounce, 0), 0.95);
  if (zeta >= 1) return 1 - (1 + omega * t) * Math.exp(-omega * t);
  const damped = omega * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * omega * t) * (Math.cos(damped * t) + (zeta * omega / damped) * Math.sin(damped * t));
};

const settleTime = (spring: SpringSpec): number => {
  const step = 0.001;
  const limit = spring.duration * 4;
  let settled = limit;
  for (let t = limit; t >= 0; t -= step) {
    if (Math.abs(1 - springPosition(spring, t)) >= SETTLE_EPSILON) break;
    settled = t;
  }
  return settled;
};

export const springEase = (spring: SpringSpec): ((progress: number) => number) => {
  const settle = settleTime(spring);
  return (progress) => {
    if (progress <= 0) return 0;
    if (progress >= 1) return 1;
    return springPosition(spring, settle * progress);
  };
};

export const parseCssTimeMs = (value: string): number => {
  const match = /^(-?(?:\d+\.?\d*|\.\d+))(ms|s)$/u.exec(value.trim());
  if (!match) return 0;
  const amount = Number.parseFloat(match[1]);
  return match[2] === 's' ? amount * 1000 : amount;
};
