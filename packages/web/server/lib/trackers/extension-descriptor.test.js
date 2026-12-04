import { describe, expect, test } from 'bun:test';

import { compileTrackerUrlTemplate, identifierPatternOf } from './extension-descriptor.js';

describe('link templates', () => {
  test('an identifier has one shape per kind', () => {
    expect('ABC-12').toMatch(new RegExp(identifierPatternOf('key-number')));
    expect('ABC').not.toMatch(new RegExp(identifierPatternOf('key-number')));
    expect('ABC-12345678901234567').not.toMatch(new RegExp(identifierPatternOf('key-number')));
    expect('123456').toMatch(new RegExp(identifierPatternOf('number')));
    expect('abc_DEF-1').toMatch(new RegExp(identifierPatternOf('short-code')));
  });

  test('a path template names {id} once and matches the item and anything below it', () => {
    const pattern = compileTrackerUrlTemplate('/tasks/{id}', 'key-number');
    expect(pattern.path).toBe('^/tasks/([A-Za-z][A-Za-z0-9_]{0,31}-\\d{1,16})(?:/|$)');
    expect(pattern.query).toBeUndefined();
    expect('/tasks/ABC-12/comments'.match(new RegExp(pattern.path))[1]).toBe('ABC-12');
    expect(new RegExp(pattern.path).test('/other/ABC-12')).toBe(false);
    // A wildcard segment takes anything but a slash.
    expect(new RegExp(compileTrackerUrlTemplate('/{segments+}/{id}', 'number').path).test('/a/b/c/42')).toBe(true);
  });

  test('a query template is "?name={id}" with no {id} in the path', () => {
    const pattern = compileTrackerUrlTemplate('/search?q={id}', 'number');
    expect(pattern).toEqual({ path: '^/search(?:/|$)', query: { name: 'q' } });
    expect(compileTrackerUrlTemplate('/?q={id}', 'number')).toEqual({ path: '^/$', query: { name: 'q' } });
  });

  test('what the compiler refuses', () => {
    // The compiler reports through its `fail` callback; upstream's own throws, as this one does.
    const refuse = (template) => {
      try {
        compileTrackerUrlTemplate(template, 'number', (reason) => { throw new Error(reason); });
        return 'accepted';
      } catch (error) {
        return error.message;
      }
    };
    expect(refuse('tasks/{id}')).toBe('link template must be a path');
    expect(refuse('/tasks')).toBe('link template names {id} once');
    expect(refuse('/tasks/{id}/{id}')).toBe('link template names {id} once');
    expect(refuse('/a/{segments+}/b/{segments+}/{id}')).toBe('link template uses {segments+} more than once');
    expect(refuse('/tasks/{id}/../x')).toBe('link template has an invalid segment: ..');
    expect(refuse('/tasks/{id}?q={id}')).toBe('a query template is "?name={id}" with no {id} in the path');
    expect(refuse('/tasks?q=ABC')).toBe('a query template is "?name={id}" with no {id} in the path');
  });
});
