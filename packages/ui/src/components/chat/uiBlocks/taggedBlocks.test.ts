import { beforeAll, describe, expect, test } from 'bun:test';
import { fenceReplyUiBlocks, fenceUiBlocks, loadProgramCheck, replyUiBlockProgram } from './taggedBlocks';

describe('fenceUiBlocks', () => {
  beforeAll(async () => { await loadProgramCheck(); });

  test('a tag on its own lines becomes a fence', () => {
    expect(fenceUiBlocks('Picks:\n<openui-lang>\nroot = Stack([a])\na = Text("x")\n</openui-lang>\nMore.'))
      .toBe('Picks:\n```openui-lang\nroot = Stack([a])\na = Text("x")\n```\nMore.');
  });

  test('a tag that shares lines with the program keeps every line of it', () => {
    expect(fenceUiBlocks('<openui-lang> root = Stack([a])\na = Text("x") </openui-lang> After'))
      .toBe('```openui-lang\n root = Stack([a])\na = Text("x") \n```\nAfter');
  });

  test('an unclosed tag while streaming is an unclosed fence', () => {
    expect(fenceUiBlocks('<openui-lang>\nroot = Stack([')).toBe('```openui-lang\nroot = Stack([');
  });

  test('a tag inside code or mid-sentence stays text', () => {
    const text = 'Write `<openui-lang>` like this:\n```md\n<openui-lang>\nroot = Stack([])\n</openui-lang>\n```\nSee <openui-lang> above.';
    expect(fenceUiBlocks(text)).toBe(text);
  });

  test('a fence opened as openui becomes an openui-lang fence', () => {
    expect(fenceUiBlocks('Path:\n```openui\nroot = Stack([a])\na = Text("x")\n```'))
      .toBe('Path:\n```openui-lang\nroot = Stack([a])\na = Text("x")\n```');
    expect(fenceUiBlocks('```openui\r\nroot = Stack([])\r\n```')).toBe('```openui-lang\nroot = Stack([])\r\n```');
    expect(fenceUiBlocks('~~~~ openui \nroot = Stack([')).toBe('~~~~openui-lang\nroot = Stack([');
    expect(fenceUiBlocks('```openui\nopenui-lang\nroot = Stack([])\n```'))
      .toBe('```openui-lang\nopenui-lang\nroot = Stack([])\n```');
    expect(fenceUiBlocks('> ```openui\n> openui-lang\n> root = Stack([])\n> ```'))
      .toBe('> ```openui-lang\n> openui-lang\n> root = Stack([])\n> ```');
  });

  test('an openui fence inside another fence stays as written', () => {
    const text = '````md\n```openui\nroot = Stack([])\n```\n````';
    expect(fenceUiBlocks(text)).toBe(text);
  });

  test('a bare fence containing a valid program becomes an openui-lang fence', () => {
    expect(fenceUiBlocks('```\n  root = Stack([])\n```')).toBe('```openui-lang\n  root = Stack([])\n```');
    expect(fenceUiBlocks('```\nroot=Stack([a])\na = Text("x")\n```'))
      .toBe('```openui-lang\nroot=Stack([a])\na = Text("x")\n```');
  });

  test('a language written on the first line inside a plain fence moves to the fence', () => {
    expect(fenceUiBlocks('```\nopenui-lang\nroot = Stack([a])\na = Text("x")\n```'))
      .toBe('```openui-lang\nroot = Stack([a])\na = Text("x")\n```');
    expect(fenceUiBlocks('```\nopenui-lang\nroot = Stack([')).toBe('```openui-lang\nroot = Stack([');
    expect(fenceUiBlocks('```\n\nopenui-lang\nroot = Stack([])\n```'))
      .toBe('```openui-lang\n\nroot = Stack([])\n```');
    expect(fenceUiBlocks('```\nopenui-lang\n# Picks\nroot = Stack([])\n```'))
      .toBe('```openui-lang\n# Picks\nroot = Stack([])\n```');
  });

  test('a closed program that defines a child before root keeps its old parser fallback', () => {
    const body = 'openui-lang\na = Text("x")\nroot = Stack([a])';
    expect(fenceUiBlocks(`\`\`\`\n${body}\n\`\`\``)).toBe(`\`\`\`openui-lang\n${body}\n\`\`\``);
  });

  test('fenceReplyUiBlocks marks body-label recovery so replyUiBlockProgram strips only the label', () => {
    const body = 'root = Stack([])';
    const original = `openui-lang\n${body}`;
    const fenced = fenceReplyUiBlocks(`\`\`\`\n${original}\n\`\`\``);
    expect(fenced).toBe(`\`\`\`openui-lang oc-recovered-body-label\n${original}\n\`\`\``);
    expect(replyUiBlockProgram(original, 'oc-recovered-body-label')).toBe(body);
    expect(replyUiBlockProgram(original, undefined)).toBe(original);
  });

  test('a language line over a program with an extension component moves to the fence', () => {
    expect(fenceUiBlocks('```\nopenui-lang\nroot = Stack([chart])\nchart = DeskChart("{}")\n```'))
      .toBe('```openui-lang\nroot = Stack([chart])\nchart = DeskChart("{}")\n```');
  });

  test('a recovered fence keeps the broken program for the renderer to diagnose', () => {
    const program = '// Picks\nroot = Stack([missing])';
    expect(fenceUiBlocks(`\`\`\`\nopenui-lang\n${program}\n\`\`\``))
      .toBe(`\`\`\`openui-lang\n${program}\n\`\`\``);
  });

  test('a language line over prose or in a labelled fence stays as written', () => {
    for (const text of [
      '```\nopenui-lang\nJust prose\n```',
      '```text\nopenui-lang\nroot = Stack([])\n```',
      '````md\n```\nopenui-lang\nroot = Stack([])\n```\n````',
      '> ```\n> openui-lang\n> root = Stack([])\n> ```',
      '- ```\n  openui-lang\n  root = Stack([])\n  ```',
    ]) {
      expect(fenceUiBlocks(text)).toBe(text);
    }
  });
});
