import { afterEach, describe, expect, it } from 'vitest';
import { API } from '../../../shared/api.ts';
import type { FortuneoImport, FortuneoReport } from '../../../shared/schemas.ts';
import { FakeGateway } from '../testing/fake-gateway.ts';
import { openDatabase } from '../db/database.ts';
import { createDesk } from '../desk.ts';
import { buildServer } from '../server.ts';
import { fortuneoReport } from './fortuneo-statement.ts';
import { createFortuneoStore } from './fortuneo-store.ts';
import { SIMULATED_NOW } from '../test-fixtures.ts';

const TITRES = ["libellé;Opération;Place;Date;Qté;Prix d'éxé;Montant brut;Courtage;Montant net;Devise", 'TESTCO;Achat comptant;PAR;05/01/2026;10;100,00;-1000,00;-2,00;-1002,00;EUR'].join('\n');
const CASH = ['Date opération;Date valeur;libellé;Débit;Crédit', '02/01/2026;02/01/2026;Versement especes;;5000,00'].join('\n');
const DEGIRO_TRANSACTIONS = [
  "Date,Heure,Produit,Code ISIN,Place boursière sectionnée,Lieu d'exécution,Quantité,Cours,,Montant devise locale,,Montant EUR,Taux de change,Frais conversion AutoFX,Frais de courtage et/ou de parties,Montant négocié EUR,ID Ordre,",
  '01-09-2026,10:00,TESTCO,FR0000000001,EAM,XAMS,-4,"150,00",EUR,"600,00",EUR,"600,00",,,"-2,00","598,00",o1,',
  '05-01-2026,10:00,TESTCO,FR0000000001,EAM,XAMS,10,"100,00",EUR,"-1000,00",EUR,"-1000,00",,,"-2,00","-1002,00",o2,',
].join('\n');

const closers: (() => unknown)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

describe('Fortuneo statements through the routes', () => {
  it('imports each statement once, reads the report from them, refuses what is not one, and takes one out', async () => {
    const lists = openDatabase(':memory:');
    const desk = createDesk(openDatabase(':memory:'), new FakeGateway({ now: () => SIMULATED_NOW, tickMs: 0 }), () => SIMULATED_NOW, { lists });
    const app = buildServer({ ...desk, allowedHosts: new Set(['localhost']), logger: false });
    closers.push(() => app.close());
    const post = (name: string, content: string, broker = 'fortuneo') => app.inject({ method: 'POST', url: `${API.statements}/${broker}/files`, payload: { name, content } });

    expect((await app.inject(`${API.statements}/fortuneo`)).json<FortuneoReport>()).toMatchObject({ files: [], operations: 0 });
    expect((await app.inject(`${API.statements}/boursorama`)).statusCode).toBe(400);
    const titres = await post('HistoriqueOperationsPEATitres.csv', TITRES);
    expect(titres.statusCode).toBe(201);
    expect(titres.json<FortuneoImport>()).toMatchObject({ added: true, report: { positions: [{ symbol: 'TESTCO', qty: 10 }] } });
    // The same again: kept once.
    const again = await post('copy.csv', TITRES);
    expect(again.statusCode).toBe(200);
    expect(again.json<FortuneoImport>()).toMatchObject({ added: false, report: { files: [{ name: 'HistoriqueOperationsPEATitres.csv' }] } });
    expect((await post('cash.csv', CASH)).json<FortuneoImport>().report).toMatchObject({ cash: 5000 - 1002, totals: { deposits: 5000 } });

    const csv = await app.inject(`${API.statements}/fortuneo/operations.csv`);
    expect(csv.statusCode).toBe(200);
    expect(csv.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(csv.headers['content-disposition']).toBe('attachment; filename="PEA-Fortuneo-operations-2026-01-02-2026-01-05.csv"');
    expect(csv.body.split('\r\n')).toEqual([
      '\uFEFFDate;Date valeur;Relevé;Opération;Valeur;Place;Quantité;Prix;Montant brut;Courtage;Montant net;Devise',
      '02/01/2026;02/01/2026;Espèces;Versement especes;;;;;;;5000;EUR',
      '05/01/2026;;Titres;Achat comptant;TESTCO;PAR;10;100;-1000;-2;-1002;EUR',
      '',
    ]);

    // The desk's own export, imported again: nothing new.
    const exported = await post('export.csv', csv.body);
    expect(exported.statusCode).toBe(200);
    expect(exported.json<FortuneoImport>().added).toBe(false);
    // Kept in the desk's format.
    expect(lists.prepare<[], { content: string }>('SELECT content FROM fortuneo_file ORDER BY imported_at, rowid').all().every((f) => f.content.startsWith('\uFEFFDate;Date valeur;Relevé'))).toBe(true);

    const refused = await post('notes.txt', 'rien à voir');
    expect(refused.statusCode).toBe(400);
    expect(refused.json().error).toMatch(/notes\.txt n'est pas un relevé \(Fortuneo/);
    expect((await post('', TITRES)).statusCode).toBe(400);

    const [first] = (await app.inject(`${API.statements}/fortuneo`)).json<FortuneoReport>().files;
    // Each broker apart: a DeGiro statement does not show at Fortuneo, nor is a Fortuneo file taken out from DeGiro.
    expect((await post('Transactions.csv', DEGIRO_TRANSACTIONS, 'degiro')).statusCode).toBe(201);
    expect((await app.inject(`${API.statements}/fortuneo`)).json<FortuneoReport>().files).toHaveLength(2);
    expect((await app.inject(`${API.statements}/degiro`)).json<FortuneoReport>()).toMatchObject({ files: [{ kind: 'titres', rows: 2 }], positions: [{ symbol: 'TESTCO', qty: 6 }] });
    expect((await app.inject({ method: 'DELETE', url: `${API.statements}/degiro/files/${first!.id}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'DELETE', url: `${API.statements}/fortuneo/files/${first!.id}` })).json<FortuneoReport>()).toMatchObject({ files: [{ kind: 'cash' }], positions: [] });
    expect((await app.inject({ method: 'DELETE', url: `${API.statements}/fortuneo/files/${first!.id}` })).statusCode).toBe(404);
    // In the lists' database, common to both accounts.
    expect(lists.prepare('SELECT count(*) AS n FROM fortuneo_file').get()).toEqual({ n: 2 });
  });

  it('turns the statements kept as Fortuneo wrote them into its own format, once, the report unchanged', () => {
    const lists = openDatabase(':memory:');
    lists.prepare("INSERT INTO fortuneo_file (id, name, sha256, content, imported_at) VALUES ('raw', 'titres.csv', 'x', ?, 1)").run(TITRES);
    const before = fortuneoReport(lists.prepare('SELECT id, name, content, imported_at AS importedAt FROM fortuneo_file').all() as never);
    const store = createFortuneoStore(lists);
    const [kept] = store.all('fortuneo');
    expect(kept!.content.startsWith('\uFEFFDate;Date valeur;Relevé')).toBe(true);
    expect(fortuneoReport(store.all('fortuneo'))).toMatchObject({ positions: before.positions, totals: before.totals, files: [{ kind: 'titres', rows: 1 }] });
  });
});
