import { t } from '../../../shared/text.ts';

// A browser words its own form checks in its own language: the desk says them in English, as the rest.
const wordingOf = ({ validity, minLength }: HTMLInputElement) => {
  if (validity.valueMissing) return 'Fill in this field.';
  return validity.tooShort ? t('At least {min} characters.', { min: minLength }) : 'Check this value.';
};

export function wordValidation(): void {
  const listen = (event: string, told: (field: HTMLInputElement) => void) =>
    document.addEventListener(event, ({ target }) => target instanceof HTMLElement && 'setCustomValidity' in target && told(target as HTMLInputElement), true);
  listen('invalid', (field) => {
    field.setCustomValidity('');
    if (!field.validity.valid) field.setCustomValidity(wordingOf(field));
  });
  listen('input', (field) => field.setCustomValidity(''));
}
