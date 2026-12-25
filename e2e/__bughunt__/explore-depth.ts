import { expect, type Page } from '@playwright/test';
import { openDepthOptions } from '../helpers';

/** B221: pick the intended drawn layer, then close the popover before a map click. */
export async function setExplorationDepth(page: Page, depth: number): Promise<void> {
  await openDepthOptions(page);
  const slider = page.getByTestId('global-depth-slider');
  await expect(slider).toBeVisible();
  await slider.fill(String(depth));
  await expect(slider).toHaveValue(String(depth));
  await expect(page.getByTestId('global-depth-readout')).toContainText(`深さ: ${depth}`);
  const button = page.getByTestId('option-depth-button');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
}
