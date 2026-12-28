import { expect, type Locator, type Page } from '@playwright/test'

type Field =
  | 'List'
  | 'Save in list'
  | 'Move to list'
  | 'Destination list'
  | 'Existing task'
  | 'Calendar time zone'
  | 'Tag for this view'

export const pickerButton = (scope: Page | Locator, field: Field) =>
  scope.getByRole('button', { name: new RegExp('^' + field + ' · ') })

export async function openPicker(scope: Page | Locator, field: Field) {
  const trigger = pickerButton(scope, field)
  await trigger.click()
  return trigger.page().getByRole('dialog', { name: field, exact: true })
}

export async function pickOption(scope: Page | Locator, field: Field, name: string) {
  const picker = await openPicker(scope, field)
  if (field === 'Calendar time zone') await picker.getByRole('combobox').fill(name)
  await picker.getByRole('option', { name, exact: true }).click()
}

export async function expectChoices(scope: Page | Locator, field: Field, choices: string[]) {
  const picker = await openPicker(scope, field)
  await expect(picker.getByRole('option')).toHaveText(choices)
  await picker.page().keyboard.press('Escape')
  await expect(picker).toHaveCount(0)
}
