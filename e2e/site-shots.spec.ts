// Makes the pictures of the three templates the home page shows. Not part of the suite: run it by itself when a
// template's look changes, with `SITE_SHOTS=1 npx playwright test site-shots --project=phone`, and commit what it writes.
import { expect, test } from '@playwright/test';
import { newApp, signUp } from './steps.ts';

test.skip(!process.env.SITE_SHOTS, 'run with SITE_SHOTS=1 to make the site\'s pictures');
test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 2 });

for (const [id, template] of [['equipment', 'Equipment and work orders'], ['farm-units', 'Farm units and yield'], ['load-sheets', 'Load sheets']] as const) {
  test(`the ${template} template as the app draws it`, async ({ page, request }, info) => {
    test.setTimeout(90_000);
    // The account's name shows on the page: an invented one, since the pictures are public.
    await signUp(page, request, info, 'Example Farm');
    await newApp(page, info, template, template);
    await expect(page.getByRole('heading', { name: 'Chosen reports' })).toBeAttached();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `../web/public/site/${id}.png` });
  });
}
