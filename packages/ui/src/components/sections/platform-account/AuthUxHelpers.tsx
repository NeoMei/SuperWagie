import React from 'react';

export const OtpCodeInput: React.FC<{
  id: string;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  required?: boolean;
  ariaLabel?: string;
  length?: number;
}> = ({ id, inputRef, value, onChange, disabled, required, ariaLabel, length = 6 }) => {
  const [focused, setFocused] = React.useState(false);
  const chars = Array.from(value).slice(0, length);
  const activeIndex = Math.min(chars.length, length - 1);

  return (
    <div className="relative flex w-full items-center gap-1.5">
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        aria-label={ariaLabel}
        value={value}
        disabled={disabled}
        required={required}
        maxLength={length}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(event) => {
          const digits = event.target.value.replace(/\s+/g, '').slice(0, length);
          onChange(digits);
        }}
        className="absolute inset-0 z-10 h-full w-full cursor-text opacity-0 disabled:cursor-not-allowed"
      />
      {Array.from({ length }).map((_, index) => {
        const char = chars[index] ?? '';
        const isActive = focused && !disabled && index === activeIndex;
        return (
          <div
            key={index}
            aria-hidden="true"
            className={`flex h-11 flex-1 items-center justify-center rounded-xl border text-base font-semibold tabular-nums transition-all ${
              disabled
                ? 'border-border/60 bg-muted/40 text-muted-foreground/60'
                : isActive
                  ? 'border-primary bg-background text-foreground ring-2 ring-primary/15 dark:bg-surface-elevated'
                  : char
                    ? 'border-border bg-background text-foreground dark:bg-surface-elevated/95'
                    : 'border-border/80 bg-background/80 text-muted-foreground/40 dark:bg-surface-elevated/80'
            }`}
          >
            {char || (isActive ? <span className="h-4 w-0.5 rounded-full bg-primary" /> : null)}
          </div>
        );
      })}
    </div>
  );
};
