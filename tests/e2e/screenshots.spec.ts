import { expect, test } from '@playwright/test';

const shot = (name: string): string => `docs/screenshots/${name}.png`;

test('screenshots @screenshots', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 1000 });
  await page.goto('/');
  await expect(page.locator('#views button')).toHaveCount(5);
  await page.screenshot({ path: shot('1-main') });

  await page.locator('#view-protan').click();
  await expect(page.locator('#stage')).toHaveAttribute('aria-label', /Protan/);
  await page.screenshot({ path: shot('2-protan-view') });

  await page.locator('#repair').click();
  await expect(page.locator('#stage')).toHaveAttribute('aria-label', /repaired/);
  await page.screenshot({ path: shot('3-repaired'), fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('#views button')).toHaveCount(5);
  await page.screenshot({ path: shot('4-mobile'), fullPage: true });
});
