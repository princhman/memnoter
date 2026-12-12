export async function newDocument(page, label) {
  await page.getByRole('button', { name: 'Create or add files', exact: true }).click();
  await page.getByRole('menuitem', { name: label, exact: true }).click();
}
