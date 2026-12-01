import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { CaretRightIcon, WarningIcon } from './icons';

describe('vendored icons', () => {
  afterEach(cleanup);

  it('defaults to 1em, the regular weight, and currentColor like Phosphor', () => {
    render(<CaretRightIcon role="img" aria-label="Expand" />);
    const icon = screen.getByRole('img', { name: 'Expand' });
    expect(icon).toHaveAttribute('width', '1em');
    expect(icon).toHaveAttribute('height', '1em');
    expect(icon).toHaveAttribute('fill', 'currentColor');
    expect(icon).toHaveAttribute('viewBox', '0 0 256 256');
    expect(icon.querySelector('path')?.getAttribute('d')).toMatch(/^M181\.66,133\.66l-80,80a8,8,0,0,1-11\.32/);
  });

  it('switches to the fill paths and applies size and className', () => {
    render(<WarningIcon role="img" aria-label="Exception" weight="fill" size={14} className="text-warning" />);
    const icon = screen.getByRole('img', { name: 'Exception' });
    expect(icon).toHaveAttribute('width', '14');
    expect(icon).toHaveClass('text-warning');
    const filled = icon.querySelector('path')?.getAttribute('d');
    cleanup();
    render(<WarningIcon role="img" aria-label="Exception" />);
    const regular = screen.getByRole('img', { name: 'Exception' }).querySelector('path')?.getAttribute('d');
    expect(filled).toBeTruthy();
    expect(filled).not.toBe(regular);
  });

  it('stays hidden from assistive technology when marked decorative', () => {
    render(<CaretRightIcon aria-hidden="true" data-testid="decorative" />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByTestId('decorative')).toHaveAttribute('aria-hidden', 'true');
  });
});
