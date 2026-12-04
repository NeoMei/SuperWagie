const BYTE_ORDER_MARK = '\uFEFF';

export const stripByteOrderMark = (text) => (text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text);

export const parseJsonFileText = (text) => JSON.parse(stripByteOrderMark(text));
