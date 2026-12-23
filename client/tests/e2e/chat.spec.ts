import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const USER_A = process.env.E2E_USER_A ?? '';
const PASS_A = process.env.E2E_PASS_A ?? '';
const USER_B = process.env.E2E_USER_B ?? '';
const PASS_B = process.env.E2E_PASS_B ?? '';
const HAS_E2E_CREDS = Boolean(USER_A && PASS_A && USER_B && PASS_B);

async function loginAccount(page: Page, user: string, password: string): Promise<void> {
  await page.goto('/');
  await page.getByTestId('login-username').fill(user);
  await page.getByTestId('login-password').fill(password);
  await page.getByTestId('login-submit').click();

  // If Setup screen appears on a fresh test device, skip restore to enter chat
  const skipBtn = page.getByRole('button', { name: /Пропустить/i });
  const input = page.getByTestId('message-input');
  await Promise.race([
    input.waitFor({ state: 'visible', timeout: 25_000 }),
    skipBtn.waitFor({ state: 'visible', timeout: 25_000 }),
  ]);
  if (await skipBtn.isVisible()) {
    await skipBtn.click();
    await input.waitFor({ state: 'visible', timeout: 15_000 });
  }
}

test.describe('Gaziva E2EE 1:1 chat scenarios', () => {
  test.skip(
    !HAS_E2E_CREDS,
    'Set E2E_USER_A, E2E_PASS_A, E2E_USER_B, E2E_PASS_B against a live Matrix dev homeserver to run E2E tests.',
  );

  let contextA: BrowserContext;
  let contextB: BrowserContext;
  let pageA: Page;
  let pageB: Page;

  test.beforeAll(async ({ browser }) => {
    contextA = await browser.newContext();
    contextB = await browser.newContext();
    pageA = await contextA.newPage();
    pageB = await contextB.newPage();

    await Promise.all([
      loginAccount(pageA, USER_A, PASS_A),
      loginAccount(pageB, USER_B, PASS_B),
    ]);
  });

  test.afterAll(async () => {
    await contextA?.close();
    await contextB?.close();
  });

  test('1. A sends encrypted message and B receives it decrypted within 3s', async () => {
    const phrase = `gaziva-e2e-msg-${Date.now()}`;
    await pageA.getByTestId('message-input').fill(phrase);
    await pageA.getByTestId('send-button').click();

    await expect(pageB.getByText(phrase)).toBeVisible({ timeout: 3_000 });
  });

  test('2. B reads timeline and A sees double-check read status', async () => {
    const phrase = `gaziva-e2e-read-${Date.now()}`;
    await pageA.getByTestId('message-input').fill(phrase);
    await pageA.getByTestId('send-button').click();

    await expect(pageB.getByText(phrase)).toBeVisible({ timeout: 5_000 });
    await pageB.bringToFront();

    const bubbleA = pageA
      .locator('[data-testid="message-bubble"][data-own="true"]')
      .filter({ hasText: phrase });
    await expect(bubbleA).toHaveAttribute('data-status', 'read', {
      timeout: 8_000,
    });
  });

  test('3. A types and B sees typing indicator', async () => {
    const inputA = pageA.getByTestId('message-input');
    await inputA.click();
    await inputA.type('печатаю тест', { delay: 60 });

    await expect(pageB.getByTestId('typing-indicator')).toBeVisible({
      timeout: 5_000,
    });
    await inputA.fill('');
  });

  test('4. A sends 2 messages while offline and B gets exactly 2 without duplicates on reconnect', async () => {
    const stamp = Date.now();
    const msg1 = `gaziva-offline-1-${stamp}`;
    const msg2 = `gaziva-offline-2-${stamp}`;

    await contextA.setOffline(true);

    await pageA.getByTestId('message-input').fill(msg1);
    await pageA.getByTestId('send-button').click();
    await pageA.getByTestId('message-input').fill(msg2);
    await pageA.getByTestId('send-button').click();

    await expect(pageA.getByText(msg1)).toBeVisible();
    await expect(pageA.getByText(msg2)).toBeVisible();

    await contextA.setOffline(false);

    await expect(pageB.getByText(msg1)).toBeVisible({ timeout: 12_000 });
    await expect(pageB.getByText(msg2)).toBeVisible({ timeout: 12_000 });

    // Confirm zero duplicates after sync settles
    await pageB.waitForTimeout(1_500);
    await expect(pageB.getByText(msg1)).toHaveCount(1);
    await expect(pageB.getByText(msg2)).toHaveCount(1);
  });
});
