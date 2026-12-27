import type { FollowUpBehavior } from '@/stores/messageQueueStore';

export interface EnterKeyPolicyInput {
    isMobile: boolean;
    isDesktopExpanded: boolean;
    enterToSend: boolean;
    enterToSendConfigured: boolean;
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    altKey?: boolean;
    /** Mobile return-key send (enterkeyhint="send"); desktop ignores it. */
    returnKeySends?: boolean;
}

const plainEnterSubmits = (
    input: Pick<EnterKeyPolicyInput, 'isMobile' | 'isDesktopExpanded' | 'enterToSend' | 'enterToSendConfigured' | 'returnKeySends'>,
): boolean => {
    if (input.isMobile) return input.returnKeySends === true;
    if (input.isDesktopExpanded) return false;
    return !input.enterToSendConfigured || input.enterToSend;
};

export const shouldSubmitEnter = (input: EnterKeyPolicyInput): boolean => {
    const isCtrlEnter = input.ctrlKey || input.metaKey;
    if (input.isMobile) return isCtrlEnter || (input.returnKeySends === true && !input.shiftKey && !input.altKey);
    if (input.isDesktopExpanded) return isCtrlEnter;

    const enterSendsByDefault = !input.isMobile;
    if (!input.enterToSendConfigured) {
        return !input.shiftKey && (enterSendsByDefault || isCtrlEnter);
    }
    const sendsWithEnter = input.enterToSend && !input.shiftKey;

    return isCtrlEnter || sendsWithEnter;
};

export const resolveEffectiveFollowUpBehavior = (
    input: EnterKeyPolicyInput,
    defaultBehavior: FollowUpBehavior,
): FollowUpBehavior => {
    const isCtrlEnter = input.ctrlKey || input.metaKey;
    const useAlternate = plainEnterSubmits(input) ? isCtrlEnter : isCtrlEnter && input.shiftKey;
    if (!useAlternate) return defaultBehavior;
    return defaultBehavior === 'steer' ? 'queue' : 'steer';
};

export interface EnterModifierState {
    shiftKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
}

export const restoreDeferredEnterModifiers = (
    event: EnterModifierState,
    modifiers: EnterModifierState,
    preserveShift = true,
): void => {
    if ((preserveShift || modifiers.ctrlKey || modifiers.metaKey) && modifiers.shiftKey) {
        Object.defineProperty(event, 'shiftKey', { value: true });
    }
    if (modifiers.ctrlKey) Object.defineProperty(event, 'ctrlKey', { value: true });
    if (modifiers.metaKey) Object.defineProperty(event, 'metaKey', { value: true });
};
