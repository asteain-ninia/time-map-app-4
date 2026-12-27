import { expect, type Page } from '@playwright/test';
import { openDepthOptions, settleRender } from '../helpers';

/** B221: pick the intended drawn layer, then close the popover before a map click. */
export async function setExplorationDepth(page: Page, depth: number): Promise<void> {
  // On a narrow window the affiliation tool folds the depth button into the option bar's overflow (≫) panel.
  const overflow = page.getByTestId('option-bar-overflow');
  // Right after a tool switch the bar still shows the previous layout, so the button can look unfolded.
  await settleRender(page);
  const folded = !(await page.getByTestId('option-depth-button').isVisible());
  if (folded) {
    await overflow.click();
    await expect(page.getByTestId('option-bar-overflow-panel')).toBeVisible();
  }
  await openDepthOptions(page);
  const slider = page.getByTestId('global-depth-slider');
  await expect(slider).toBeVisible();
  await slider.fill(String(depth));
  await expect(slider).toHaveValue(String(depth));
  await expect(page.getByTestId('global-depth-readout')).toContainText(`深さ: ${depth}`);
  const button = page.getByTestId('option-depth-button');
  await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'false');
  if (folded) {
    await overflow.click();
    await expect(page.getByTestId('option-bar-overflow-panel')).toBeHidden();
  }
}
