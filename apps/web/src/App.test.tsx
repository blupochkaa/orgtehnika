import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('App', () => {
  it('renders the project title and scaffold message', () => {
    const markup = renderToStaticMarkup(<App />);

    expect(markup).toContain('<h1>Система учёта использования оргтехники</h1>');
    expect(markup).toContain('<p>Начальный каркас проекта.</p>');
  });
});
