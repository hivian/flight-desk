import { readFileSync } from 'node:fs';
import { readEngineConfig } from './config.ts';
import { setDeskPassword } from './settings/desk-auth.ts';
import { messageOf } from '../../shared/errors.ts';

// Sets the desk's password from the machine's terminal, read on standard input so that it never shows nor lands in the
// shell's history: read -rs p && printf '%s' "$p" | npm run -s set-password; unset p
const password = readFileSync(0, 'utf8').replace(/\r?\n$/, '');
const { authPath } = readEngineConfig(process.env);
try {
  setDeskPassword(authPath, password);
  console.log(`Mot de passe du poste enregistré (${authPath}). Les sessions ouvertes restent valides jusqu'à leur expiration.`);
} catch (failure) {
  console.error(messageOf(failure));
  process.exit(1);
}
