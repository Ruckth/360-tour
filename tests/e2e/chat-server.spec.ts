import { expect, test } from './fixtures';
const localIntegration = process.env.E2E_MODE === 'integration' && process.env.E2E_CHAT_LOCAL === '1';
test.describe('durable web chat on an isolated local backend', () => {
  test.skip(!localIntegration, 'Requires an explicitly running isolated local Convex and Next server');
  test.beforeEach(async ({ baseURL }) => {
    expect(['localhost', '127.0.0.1']).toContain(new URL(baseURL!).hostname);
  });
  test('restores the server transcript after refresh without a browser transcript cache', async ({ page }) => {
    await page.goto('/en/chat');
    const notice = page.getByRole('button', { name: 'I understand', exact: true });
    if (await notice.isVisible()) await notice.click();
    const decline = page.getByRole('button', { name: 'No thanks', exact: true });
    if (await decline.isVisible()) await decline.click();
    const input = page.getByRole('textbox', { name: 'Ask a question', exact: true }).last();
    await expect(input).toBeEnabled();
    await input.fill('What time is check-in?');
    await input.press('Enter');
    await expect(page.getByText(/Check-in is from/)).toBeVisible();
    const before = await page.locator('[data-testid="chat-panel"]').innerText();
    await page.reload();
    await expect(page.getByText('What time is check-in?', { exact: true })).toBeVisible();
    await expect(page.getByText(/Check-in is from/)).toBeVisible();
    const cacheKeys = await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('sv_chat_messages:')));
    expect(cacheKeys).toEqual([]);
    await page.locator('[data-testid="chat-messages"]').evaluateAll(nodes => { for (const node of nodes) node.scrollTop = 0; });
    expect(before).toContain('What time is check-in?');
  });
  // On a slow phone the next answer can be there before the page is done with the last scroll or the keyboard.
  for (const slow of [false, true]) test(`shows a tapped answer from its start on a phone${slow ? ', also a slow one' : ''}`, async ({ page }) => {
    if (slow) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 6 });
    if (slow) await page.addInitScript(() => {
      const told = new WeakSet<Event>();
      document.addEventListener('scroll', event => {
        if (told.has(event) || !(event.target instanceof HTMLElement)) return;
        event.stopImmediatePropagation();
        const again = new Event('scroll'), { target } = event;
        told.add(again);
        setTimeout(() => target.dispatchEvent(again), 1500);
      }, true);
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/en/chat');
    const messages = page.getByTestId('chat-messages');
    // The answer brings the booking card, which is taller than the space left on a phone.
    const chip = messages.getByRole('button', { name: 'What will my stay cost?', exact: true });
    await expect(chip).toBeEnabled();
    await chip.click();
    await expect(messages.getByText('Our direct rates per night:')).toBeInViewport();
    await expect(messages.getByRole('button', { name: 'Book', exact: true })).toBeVisible();
    await expect(messages.getByText('Our direct rates per night:')).toBeInViewport();
    // The next question comes into view too, though the transcript was not at its end.
    const input = page.getByRole('textbox', { name: 'Ask a question', exact: true });
    await input.fill('What time is check-in?');
    await input.press('Enter');
    await expect(messages.getByText('What time is check-in?', { exact: true })).toBeInViewport();
    await expect(messages.getByText(/Check-in is from/)).toBeInViewport();
  });
  test('the arrow over a villa picture takes a guest on a short phone to the end of the card', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 700 });
    await page.goto('/en/chat');
    const messages = page.getByTestId('chat-messages');
    const chip = messages.getByRole('button', { name: 'What will my stay cost?', exact: true });
    await expect(chip).toBeEnabled();
    await chip.click();
    const book = messages.getByRole('button', { name: 'Book', exact: true });
    await expect(book).toBeVisible();
    await expect(book).not.toBeInViewport();
    await page.getByRole('button', { name: 'Scroll to bottom', exact: true }).click();
    await expect(book).toBeInViewport();
  });
  test('keeps IME composition and multiline drafts from submitting early', async ({ page }) => {
    await page.goto('/en/chat');
    const notice = page.getByRole('button', { name: 'I understand', exact: true });
    if (await notice.isVisible()) await notice.click();
    const decline = page.getByRole('button', { name: 'No thanks', exact: true });
    if (await decline.isVisible()) await decline.click();
    const input = page.getByRole('textbox', { name: 'Ask a question', exact: true }).last();
    await expect(input).toBeEnabled();
    await input.fill('เช็คอิน');
    await input.dispatchEvent('compositionstart');
    await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true });
    await expect(input).toHaveValue('เช็คอิน');
    await input.dispatchEvent('compositionend');
    await input.press('Shift+Enter');
    await expect(input).toHaveValue(/เช็คอิน/);
  });
  test('recovers the old browser after handoff rotation while keeping its unsent draft', async ({ page }) => {
    await page.goto('/en/chat');
    const notice = page.getByRole('button', { name: 'I understand', exact: true });
    if (await notice.isVisible()) await notice.click();
    const decline = page.getByRole('button', { name: 'No thanks', exact: true });
    if (await decline.isVisible()) await decline.click();
    const input = page.getByRole('textbox', { name: 'Ask a question', exact: true });
    await expect(input).toBeEnabled();
    await input.fill('Keep my unsent draft');
    const rotated = await page.evaluate(async (backendUrl) => {
      const sessionId = localStorage.getItem('sv_chat_session_id')!;
      const guestToken = localStorage.getItem(`sv_chat_session_id:token:${sessionId}`)!;
      const mutation = async (path: string, args: Record<string, string>) => {
        const response = await fetch(backendUrl + '/api/mutation', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, args, format: 'json' }) });
        const result = await response.json();
        if (result.status !== 'success') throw new Error('Local handoff failed');
        return result.value;
      };
      const token = await mutation('messaging/chat:createBrowserHandoff', { sessionId, guestToken });
      const claimed = await mutation('messaging/chat:claimBrowserHandoff', { token });
      return !!claimed?.guestToken && claimed.guestToken !== guestToken;
    }, process.env.NEXT_PUBLIC_CONVEX_URL!);
    expect(rotated).toBe(true);
    await expect(input).toHaveValue('Keep my unsent draft');
    await expect(input).toBeEnabled();
    await expect.poll(() => page.evaluate(() => !!localStorage.getItem('sv_chat_session_id'))).toBe(true);
  });

});
