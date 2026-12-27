import { describe, expect, test } from 'bun:test';
import { EditorState } from '@codemirror/state';
import { linkEndSeparator, markLinkEnd } from '../linkEnd';

const typeAtCaret = (state: EditorState, text: string): EditorState => {
    const pos = state.selection.main.head;
    return state.update({
        changes: { from: pos, to: pos, insert: text },
        selection: { anchor: pos + text.length },
        userEvent: 'input.type',
    }).state;
};

describe('linkEndSeparator', () => {
    test('inserts a separating space when prose is typed directly after an attached issue link', () => {
        const link = 'https://github.com/org/repo/issues/42';
        let state = EditorState.create({
            doc: `${link} next`,
            selection: { anchor: link.length },
            extensions: [linkEndSeparator],
        });
        state = state.update({ effects: markLinkEnd.of(link.length) }).state;

        state = typeAtCaret(state, 'p');
        state = typeAtCaret(state, 'l');
        expect(state.doc.toString()).toBe(`${link} pl next`);
    });

    test('lets sentence punctuation sit flush after the link, and separates if prose continues without a space', () => {
        const link = 'https://github.com/org/repo/issues/42';
        let state = EditorState.create({
            doc: link,
            selection: { anchor: link.length },
            extensions: [linkEndSeparator],
        });
        state = state.update({ effects: markLinkEnd.of(link.length) }).state;

        state = typeAtCaret(state, ',');
        expect(state.doc.toString()).toBe(`${link},`);

        state = typeAtCaret(state, 'x');
        expect(state.doc.toString()).toBe(`${link} ,x`);
    });
});
