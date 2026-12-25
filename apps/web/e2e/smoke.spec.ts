import { test, expect } from '@playwright/test';

test.describe('TradeVault smoke flow', () => {
  test('renders TradeVault title and navigates core pages', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/TradeVault/i);
    await expect(page.getByText(/TradeVault/i).first()).toBeVisible();

    // If login screen is visible, continue with default CFO persona
    const signInBtn = page.getByRole('button', { name: /Sign in/i });
    if (await signInBtn.isVisible().catch(() => false)) {
      await signInBtn.click();
    }

    await page.goto('/portfolio');
    await expect(page.getByRole('heading', { name: /Portfolio/i })).toBeVisible();

    await page.goto('/alerts');
    await expect(page.getByRole('heading', { name: /Alerts/i })).toBeVisible();
  });
});
