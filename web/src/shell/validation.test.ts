// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { wordValidation } from './validation.ts';

it('words the form checks in English whatever the browser, and lets a corrected field through', () => {
  wordValidation();
  document.body.innerHTML = '<form><input required></form>';
  const form = document.querySelector('form')!;
  const field = document.querySelector('input')!;
  expect(form.reportValidity()).toBe(false);
  expect(field.validationMessage).toBe('Fill in this field.');
  field.value = 'typed';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  expect(form.reportValidity()).toBe(true);
});
