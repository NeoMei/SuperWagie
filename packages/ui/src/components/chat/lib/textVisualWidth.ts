/**
 * Visual advance units of a UTF-16 code unit: East Asian wide/fullwidth
 * glyphs take roughly twice the width of ASCII prose characters.
 */
export const charVisualUnits = (code: number): number => {
    if (code < 0x1100) return 1;
    if (
        (code <= 0x115f)
        || (code >= 0x2e80 && code <= 0x9fff)
        || (code >= 0xac00 && code <= 0xd7af)
        || (code >= 0xf900 && code <= 0xfaff)
        || (code >= 0xfe10 && code <= 0xfe6f)
        || (code >= 0xff00 && code <= 0xff60)
        || (code >= 0xffe0 && code <= 0xffe6)
    ) {
        return 2;
    }
    return 1;
};

export const textVisualUnits = (text: string): number => {
    let units = 0;
    for (let index = 0; index < text.length; index += 1) {
        units += charVisualUnits(text.charCodeAt(index));
    }
    return units;
};
