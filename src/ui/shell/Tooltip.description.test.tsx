// @vitest-environment jsdom

import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { Tooltip } from './Tooltip';

describe('Tooltip description', () => {
  it('adds its own guide without replacing the descriptions on either trigger', () => {
    const { getByText } = render(
      <>
        <p id="existing">existing description</p>
        <Tooltip text="first guide"><button aria-describedby="existing">first</button></Tooltip>
        <Tooltip text="second guide"><button disabled>second</button></Tooltip>
      </>,
    );
    const [firstGuide, secondGuide] = screen.getAllByTestId('tooltip-bubble');
    const first = getByText('first');
    const second = getByText('second');
    expect(firstGuide?.id).toBeTruthy();
    expect(secondGuide?.id).toBeTruthy();
    expect(firstGuide?.id).not.toBe(secondGuide?.id);
    expect(first.getAttribute('aria-describedby')).toBe(`existing ${firstGuide?.id}`);
    expect(second.getAttribute('aria-describedby')).toBe(secondGuide?.id);
    expect(firstGuide?.hidden).toBe(true);
    expect(secondGuide?.hidden).toBe(true);
    fireEvent.focus(first);
    expect(firstGuide?.hidden).toBe(false);
    expect(secondGuide?.hidden).toBe(true);
  });
});
