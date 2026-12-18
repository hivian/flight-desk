import type { BrokerExecution } from '../broker/gateway.ts';
import type { Db } from '../db/database.ts';

export type ExecutionStore = ReturnType<typeof createExecutionStore>;

export function createExecutionStore(db: Db) {
  // A fill already written is left as it is; any other refusal (a constraint) is raised, never hidden: OR IGNORE would
  // drop the fill and let its commission fail the foreign key, blocking every fill of the day with it.
  const insertExecution = db.prepare(
    `INSERT INTO broker_execution
       (exec_id, perm_id, order_ref, symbol, currency, side, qty, price, fx_to_base, executed_at)
     VALUES (@execId, @permId, @orderRef, @symbol, @currency, @side, @qty, @price, @fxToBase, @executedAt)
     ON CONFLICT (exec_id) DO NOTHING`,
  );
  const insertCommission = db.prepare('INSERT INTO broker_commission (exec_id, commission) VALUES (?, ?) ON CONFLICT (exec_id) DO NOTHING');
  const selectAll = db.prepare<[], BrokerExecution>(
    `SELECT e.exec_id AS execId, e.perm_id AS permId, e.order_ref AS orderRef, e.symbol, e.currency, e.side, e.qty, e.price,
            e.fx_to_base AS fxToBase, e.executed_at AS executedAt, c.commission
     FROM broker_execution e LEFT JOIN broker_commission c ON c.exec_id = e.exec_id
     ORDER BY e.executed_at, e.exec_id`,
  );

  const selectFilledBy = db.prepare<[string], { permId: number }>('SELECT perm_id AS permId FROM broker_execution WHERE order_ref = ? LIMIT 1');
  const selectVersion = db.prepare<[], { fills: number; fees: number }>(
    'SELECT (SELECT count(*) FROM broker_execution) AS fills, (SELECT count(*) FROM broker_commission) AS fees',
  );

  return {
    // Changes with each fill and each commission written: what a figure computed from the fills is kept for.
    version: (): string => {
      const { fills, fees } = selectVersion.get()!;
      return `${fills}:${fees}`;
    },
    // The broker's id of an order of the desk that filled, any day: it left, whatever the page knows of it.
    filledBy: (orderRef: string): string | undefined => {
      const row = selectFilledBy.get(orderRef);
      return row && String(row.permId);
    },
    // Reading the same day again is harmless: a fill is written once, its commission once it is known. Returns the
    // fills written now, new to the journal.
    record: db.transaction((executions: readonly BrokerExecution[]): BrokerExecution[] => {
      const added: BrokerExecution[] = [];
      for (const fill of executions) {
        const { commission, ...execution } = fill;
        if (insertExecution.run(execution).changes > 0) added.push(fill);
        if (commission !== null) insertCommission.run(execution.execId, commission);
      }
      return added;
    }),
    all: (): BrokerExecution[] => selectAll.all(),
  };
}
