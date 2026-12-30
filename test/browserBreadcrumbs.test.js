import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let crumbs;
let listeners;
let install;
const original = { warn: console.warn, error: console.error };

beforeEach(async () => {
  vi.resetModules();
  crumbs = [];
  listeners = {};
  console.error = vi.fn();
  console.warn = vi.fn();
  vi.stubGlobal('window', {
    fetch: vi.fn().mockResolvedValue({ status: 200 }),
    history: { pushState() {}, replaceState() {} },
    addEventListener() {},
  });
  vi.stubGlobal('document', { addEventListener: (type, fn) => { listeners[type] = fn; } });
  vi.stubGlobal('XMLHttpRequest', class {
    open() {}

    send() { this.done(); }

    addEventListener(_, fn) { this.done = fn; this.status = 200; }
  });
  install = async (config = {}) => {
    const { installBreadcrumbs } = await import('../src/browser/breadcrumbs.js');
    installBreadcrumbs({ config, addBreadcrumb: (c) => crumbs.push(c) });
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  Object.assign(console, original);
});

describe('browser breadcrumbs', () => {
  it('scrubs objects passed to the console before turning them into text', async () => {
    await install();
    console.error('login failed', { password: 'hunter2', id: 3 });
    console.error('password', 'hunter2');

    expect(crumbs[0].message).toBe('login failed {"password":"[Filtered]","id":3}');
    expect(crumbs[1].message).toBe('password [Filtered]');
  });

  it('honors sanitize: false', async () => {
    await install({ sanitize: false });
    console.error('x', { password: 'hunter2' });
    expect(crumbs[0].message).toBe('x {"password":"hunter2"}');
  });

  it('describes clicks without the visible text', async () => {
    await install();
    const cell = { tagName: 'TD', id: 'row-1', className: 'cell big wide', innerText: 'Ana López 032180000118359719', closest: () => null };
    listeners.click({ target: cell });
    listeners.click({ target: { ...cell, closest: () => ({ getAttribute: () => 'Pay' }) } });

    expect(crumbs.map((c) => c.message)).toEqual(['td#row-*.cell.big', 'td#row-*.cell.big "Pay"']);
  });

  it('records the URL of fetch(new URL()), Request and string without its query', async () => {
    await install();
    await window.fetch(new URL('https://api.test/a?token=1'));
    await window.fetch({ url: 'https://api.test/b?token=1', method: 'POST' });
    await window.fetch('/c?token=1');

    expect(crumbs.map((c) => c.data.url)).toEqual(['https://api.test/a', 'https://api.test/b', '/c']);
    expect(crumbs[1].message).toBe('POST https://api.test/b → 200');
  });

  it('cleans XHR and navigation URLs', async () => {
    await install();
    const xhr = new XMLHttpRequest();
    xhr.open('GET', new URL('https://api.test/a?token=1'));
    xhr.send();
    window.history.pushState({}, '', '/reset?code=123');

    expect(crumbs[0].data.url).toBe('https://api.test/a');
    expect(crumbs[1]).toMatchObject({ message: '→ /reset', data: { to: '/reset' } });
  });
});
