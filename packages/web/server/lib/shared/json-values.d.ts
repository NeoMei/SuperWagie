type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
type JsonObject = { [key: string]: JsonValue | undefined };

export declare const stripByteOrderMark: (text: string) => string;
export declare const parseJsonFileText: (text: string) => JsonValue;
