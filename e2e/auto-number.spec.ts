import { expect, test } from '@playwright/test';
import { expectNoSidewaysScroll, newApp, openBuild, editFields, signUp, inMain } from './steps.ts';

test('an automatic number field gives each new record its number from a form', async ({ page, request }, info) => {
  await signUp(page, request, info);
  await newApp(page, info, 'Shop');

  await openBuild(page);
  await page.getByRole('button', { name: 'New table' }).click();
  await page.getByLabel('Table name').fill('Orders');
  await page.getByRole('button', { name: 'Create' }).click();
  await editFields(page, 'Orders');

  // The text field gives the record something to type.
  await page.getByRole('button', { name: 'Add field' }).click();
  let dialog = page.getByRole('dialog', { name: 'Add field' });
  await dialog.getByLabel('Field name').fill('Supplier');
  await dialog.getByLabel('Kind').selectOption({ label: 'Text' });
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();

  // The number: PO-, four digits, starting at 1001, with the example shown as it is set.
  await page.getByRole('button', { name: 'Add field' }).click();
  dialog = page.getByRole('dialog', { name: 'Add field' });
  await dialog.getByLabel('Field name').fill('PO number');
  await dialog.getByLabel('Kind').selectOption({ label: 'Automatic number' });
  await dialog.getByLabel('Start of the number').fill('PO-');
  await dialog.getByLabel('Next number').fill('1001');
  await expect(dialog.getByText('The next record gets PO-1001')).toBeVisible();
  await expectNoSidewaysScroll(page, info);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog).toBeHidden();

  // Two records through the form; the number is not typed, it shows as given when saved.
  for (const supplier of ['Acme', 'Birch']) {
    await page.getByRole('button', { name: 'New record' }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+\/records\/new$/);
    await expect(page.getByText('Given when saved')).toBeVisible();
    await page.getByLabel('Supplier', { exact: true }).fill(supplier);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(/\/tables\/[^/]+$/);
  }

  await expect(inMain(page).getByText('PO-1001')).toBeVisible();
  await expect(inMain(page).getByText('PO-1002')).toBeVisible();
  await page.reload();
  await expect(inMain(page).getByText('PO-1001')).toBeVisible();
  await expect(inMain(page).getByText('PO-1002')).toBeVisible();
});
