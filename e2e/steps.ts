import { expect, type APIRequestContext, type Locator, type Page, type TestInfo } from '@playwright/test';

// The steps the browser tests share: what each does is stated at the step.

export const isPhone = (info: TestInfo) => info.project.name.startsWith('phone');

/** On a phone the page itself must never scroll sideways; only the grid's own box may. */
export async function expectNoSidewaysScroll(page: Page, info: TestInfo) {
  if (!isPhone(info)) return;
  const { scrollWidth, clientWidth } = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(scrollWidth, `page scrolls sideways at ${page.url()}`).toBeLessThanOrEqual(clientWidth);
}

export async function shot(page: Page, info: TestInfo, step: string) {
  await page.screenshot({ path: `screenshots/${info.project.name}-${step}.png`, fullPage: true });
}

export const PASSWORD = 'correct horse 1';

/** Signs up a new account (named `accountName`), follows the emailed link and signs in: the page is then on `Your apps`. Answers the email. */
export async function signUp(page: Page, request: APIRequestContext, info: TestInfo, accountName = 'Calaway Farms') {
  const email = `owner+${info.project.name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.com`;
  const password = PASSWORD;

  // Sign up, then follow the emailed link.
  await page.goto('/signup');
  await expectNoSidewaysScroll(page, info);
  await page.getByLabel('Business name').fill(accountName);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign up' }).click();
  await expect(page.getByRole('status')).toContainText('Check your email');
  await expectNoSidewaysScroll(page, info);

  const mailResponse = await request.get(`/api/dev/last-email?to=${encodeURIComponent(email)}`);
  expect(mailResponse.ok()).toBe(true);
  const mail = (await mailResponse.json()) as { to: string; subject: string; text: string };
  const link = mail.text.match(/https?:\S+/)?.[0];
  expect(link).toBeTruthy();
  await page.goto(link!);
  await expect(page.getByRole('status')).toContainText('Your email is verified');
  await expectNoSidewaysScroll(page, info);

  // Sign in.
  await page.getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await expectNoSidewaysScroll(page, info);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Your apps' })).toBeVisible();
  return email;
}

/** Makes an app on the new-app page, from a template when one is named, and waits for its page. With `name` null the name the page holds is kept (a template offers one). Answers the app's name and its address. */
export async function newApp(page: Page, info: TestInfo, name: string | null, template?: string) {
  await page.getByRole('link', { name: 'New app' }).click();
  await expect(page.getByRole('heading', { name: 'New app' })).toBeVisible();
  if (template) await press(info, page.getByRole('radio', { name: template, exact: true }));
  else await expect(page.getByRole('radio', { name: 'Start empty' })).toBeChecked();
  if (name !== null) await page.getByLabel('App name').fill(name);
  await expectNoSidewaysScroll(page, info);
  // Each choice is a full tap target as a whole block, and so are the name and Create.
  if (isPhone(info)) await expectTall(page.locator('label.choice').or(page.getByLabel('App name')).or(page.getByRole('button', { name: 'Create' })));
  await shot(page, info, template ? `app-new-${template.toLowerCase().replaceAll(' ', '-')}` : 'app-new');
  const made = await page.getByLabel('App name').inputValue();
  await press(info, page.getByRole('button', { name: 'Create' }));
  await expect(page.getByRole('button', { name: `Rename app ${made}` })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
  return { name: made, url: page.url() };
}

/** The least height of a control on this screen: 36 px at a desk with a fine pointer, a full 48 px tap target everywhere else. */
export async function tapMin(page: Page): Promise<number> {
  return (await page.evaluate(() => window.matchMedia('(min-width: 1024px) and (pointer: fine)').matches)) ? 36 : 48;
}

/** Every control a locator finds is a full tap target (36 px at a desk with a fine pointer), and it finds some. */
export async function expectTall(controls: Locator) {
  // A page drawn after a read has them once it has been read.
  await expect(controls.first()).toBeVisible();
  expect(await controls.count()).toBeGreaterThan(0);
  const min = await tapMin(controls.first().page());
  for (const control of await controls.all()) expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(min);
}

/**
 * A tap on a phone, a click on a desktop. On a phone what is tapped must be a full tap target first: at least 48 px
 * tall, a tick or a choice measured by the label a thumb presses. `notAControl` names why a target is left out of that
 * (something that is not a control a thumb presses, such as a link inside a sentence).
 */
export async function press(info: TestInfo, target: Locator, options: { notAControl?: string } = {}) {
  if (isPhone(info)) {
    if (options.notAControl === undefined) {
      await expect(target).toBeVisible();
      // A press often follows a click that changes the page, and the page it leaves can hold a control of the same name that
      // is still drawn when it is found and gone when it is measured. A detached element has no height, so it is found again.
      let height: number | null = null;
      for (let tries = 0; height === null && tries < 5; tries++) {
        height = await target.evaluate((el) => {
          if (!el.isConnected) return null;
          const tick = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio');
          return ((tick ? el.closest('label') : null) ?? el).getBoundingClientRect().height;
        });
      }
      expect(height, 'a control tapped on a phone is at least 48 px tall').toBeGreaterThanOrEqual(48);
    }
    await target.tap();
  } else await target.click();
}

/** Picks a record in a link field of the form on screen, as the form tests do. */
export async function pick(page: Page, info: TestInfo, field: string, record: string) {
  await page.getByLabel(`Search for ${field}`).fill(record);
  await press(info, page.locator('.link-results').getByRole('button', { name: record, exact: true }));
  await expect(page.getByRole('group', { name: field }).getByRole('link', { name: record })).toBeVisible();
}

/** The page's own area, apart from the band and the rail of an app's pages at a desk: a locator that names something on the page is made here so it never finds a link of the rail of the same name. */
export const inMain = (page: Page): Locator => page.getByRole('main');

/** The rail down the side of an app's pages, at desk width only. */
export const appRail = (page: Page): Locator => page.getByRole('navigation', { name: 'This app' });
