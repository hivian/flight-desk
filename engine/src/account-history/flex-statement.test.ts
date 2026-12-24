import { describe, expect, it } from 'vitest';
import { readAnswer, readExecutions, readStatement } from './flex-statement.ts';

// Shaped as IBKR sends them, account number replaced.
const SENT = `<FlexStatementResponse timestamp='07 November, 2026 10:12 AM EST'>
<Status>Success</Status>
<ReferenceCode>1234567890</ReferenceCode>
<Url>https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService/GetStatement</Url>
</FlexStatementResponse>`;
const PENDING = `<FlexStatementResponse timestamp='07 November, 2026 10:12 AM EST'>
<Status>Warn</Status>
<ErrorCode>1019</ErrorCode>
<ErrorMessage>Statement generation in progress. Please try again shortly.</ErrorMessage>
</FlexStatementResponse>`;
const EXPIRED = `<FlexStatementResponse timestamp='07 November, 2026 10:12 AM EST'>
<Status>Fail</Status>
<ErrorCode>1012</ErrorCode>
<ErrorMessage>Token has expired.</ErrorMessage>
</FlexStatementResponse>`;
const STATEMENT = `<FlexQueryResponse queryName="Desk" type="AF">
<FlexStatements count="1">
<FlexStatement accountId="DU000000" fromDate="20261102" toDate="20261106" period="LastBusinessWeek" whenGenerated="20261107;101215">
<EquitySummaryInBase>
<EquitySummaryByReportDateInBase accountId="DU000000" acctAlias="" model="" currency="EUR" reportDate="20261104" cash="10000" stock="40100" total="50100" />
<EquitySummaryByReportDateInBase accountId="DU000000" acctAlias="" model="" currency="EUR" reportDate="20261103" cash="10000" stock="40000" total="50000" />
<EquitySummaryByReportDateInBase accountId="DU000000" acctAlias="" model="" currency="EUR" reportDate="20261105" cash="11000" stock="40300" total="51300" />
</EquitySummaryInBase>
<CashTransactions>
<CashTransaction accountId="DU000000" currency="USD" fxRateToBase="0.9" description="CASH RECEIPTS" dateTime="20261105;101500" reportDate="20261105" amount="1000" type="Deposits/Withdrawals" />
<CashTransaction accountId="DU000000" currency="EUR" fxRateToBase="1" description="AAPL CASH DIVIDEND" dateTime="20261105" reportDate="20261105" amount="12" type="Dividends" />
<CashTransaction accountId="DU000000" currency="USD" fxRateToBase="0.9" description="USD DEBIT INT" dateTime="20261104" reportDate="20261104" amount="-20" type="Broker Interest Paid" />
<CashTransaction accountId="DU000000" currency="USD" fxRateToBase="0.9" description="AAPL COMM" dateTime="20261104" reportDate="20261104" amount="-1" type="Commissions" />
<CashTransaction accountId="DU000000" currency="EUR" fxRateToBase="1" description="?" dateTime="20261104" reportDate="20261104" amount="-3" type="Something New" />
</CashTransactions>
</FlexStatement>
</FlexStatements>
</FlexQueryResponse>`;

describe('readAnswer', () => {
  it('reads the reference of a request, a statement still in progress, and a refusal', () => {
    expect(readAnswer(SENT)).toEqual({ status: 'ok', reference: '1234567890' });
    expect(readAnswer(PENDING)).toEqual({ status: 'pending' });
    expect(readAnswer(EXPIRED)).toEqual({ status: 'failed', code: '1012', message: 'Token has expired.' });
  });
});

describe('readStatement', () => {
  it('reads the value of each day in order, the deposits apart from the interest and dividends, all in the base currency', () => {
    const unknown: string[] = [];
    expect(readStatement(STATEMENT, (type) => unknown.push(type))).toEqual([
      { day: '2026-11-03', nav: 50_000, flows: 0, other: 0 },
      // 20 $ of interest at 0.9; the commission is in the trades already, the unknown type is left out and named.
      { day: '2026-11-04', nav: 50_100, flows: 0, other: -18 },
      { day: '2026-11-05', nav: 51_300, flows: 900, other: 12 },
    ]);
    expect(unknown).toEqual(['Something New']);
  });

  it('counts a cash move once when the query gives it in detail and in sum', () => {
    const both = STATEMENT.replace('</CashTransactions>', '<CashTransaction currency="EUR" fxRateToBase="1" reportDate="20261105" amount="900" type="Deposits/Withdrawals" levelOfDetail="SUMMARY" /></CashTransactions>');
    expect(readStatement(both)).toEqual(readStatement(STATEMENT));
  });

  it('names the missing section and the unreadable date format', () => {
    expect(() => readStatement('<FlexQueryResponse></FlexQueryResponse>')).toThrow(/The Flex report lacks the Net Asset Value \(NAV\) Summary in Base section: add it to the query\./);
    expect(() => readStatement(STATEMENT.replaceAll('reportDate="20261104"', 'reportDate="11/04/2026"'))).toThrow(/yyyyMMdd/);
  });
});

const TRADES = `<Trades>
<Trade assetCategory="STK" symbol="AAPL" currency="USD" fxRateToBase="0.92" buySell="BUY" quantity="20" tradePrice="182.4" dateTime="20261105;103015" ibCommission="-1" ibCommissionCurrency="USD" ibExecID="0000e0d5.1.01.01" ibOrderID="111" orderReference="" levelOfDetail="EXECUTION" />
<Trade assetCategory="STK" symbol="AIR" currency="EUR" fxRateToBase="1" buySell="SELL" quantity="-30" tradePrice="150.1" dateTime="20261105;040501" ibCommission="-3" ibCommissionCurrency="EUR" ibExecID="0000e0d5.2.01.01" ibOrderID="112" orderReference="desk-7" levelOfDetail="EXECUTION" />
<Trade assetCategory="OPT" symbol="AAPL 261120C00190000" currency="USD" fxRateToBase="0.92" buySell="BUY" quantity="1" tradePrice="2" dateTime="20261105;103015" ibExecID="0000e0d5.3.01.01" levelOfDetail="EXECUTION" />
<Trade assetCategory="STK" symbol="AAPL" currency="USD" fxRateToBase="0.92" buySell="BUY (Ca.)" quantity="20" tradePrice="182.4" dateTime="20261105;103015" ibExecID="0000e0d5.4.01.01" levelOfDetail="EXECUTION" />
<Trade assetCategory="STK" symbol="AAPL" currency="USD" fxRateToBase="0.92" buySell="BUY" quantity="20" tradePrice="182.4" dateTime="20261105;103015" levelOfDetail="ORDER" />
</Trades>`;

describe('readExecutions', () => {
  it('reads the shares fills of the Trades section, times in US Eastern, commissions in the base currency', () => {
    expect(readExecutions(TRADES)).toEqual([
      {
        execId: '0000e0d5.1.01.01',
        permId: 111,
        orderRef: null,
        symbol: 'AAPL',
        currency: 'USD',
        side: 'BUY',
        qty: 20,
        price: 182.4,
        // 10:30:15 in New York is 15:30:15 UTC in November.
        executedAt: Date.UTC(2026, 10, 5, 15, 30, 15),
        fxToBase: 0.92,
        commission: 0.92,
      },
      {
        execId: '0000e0d5.2.01.01',
        permId: 112,
        orderRef: 'desk-7',
        symbol: 'AIR',
        currency: 'EUR',
        side: 'SELL',
        qty: 30,
        price: 150.1,
        executedAt: Date.UTC(2026, 10, 5, 9, 5, 1),
        fxToBase: 1,
        commission: 3,
      },
    ]);
  });

  it('names a stock as the desk does, and reads a London price in pence by its proceeds in pounds', () => {
    const london = `<Trades>
<Trade assetCategory="STK" symbol="VOD" currency="GBP" fxRateToBase="1.16" buySell="BUY" quantity="1000" tradePrice="120" proceeds="-1200" dateTime="20261105;103015" ibCommission="-3" ibCommissionCurrency="GBP" ibExecID="v.1" ibOrderID="113" levelOfDetail="EXECUTION" />
<Trade assetCategory="STK" symbol="CSPX" currency="GBP" fxRateToBase="1.16" buySell="BUY" quantity="10" tradePrice="520" proceeds="-5200" dateTime="20261105;103015" ibCommission="-3" ibCommissionCurrency="GBP" ibExecID="v.2" ibOrderID="114" levelOfDetail="EXECUTION" />
<Trade assetCategory="STK" symbol="NESN" currency="CHF" fxRateToBase="1.06" buySell="SELL" quantity="-5" tradePrice="80" proceeds="400" dateTime="20261105;103015" ibCommission="-5" ibCommissionCurrency="CHF" ibExecID="v.3" ibOrderID="115" levelOfDetail="EXECUTION" />
</Trades>`;
    expect(readExecutions(london).map(({ symbol, currency, price, fxToBase, commission }) => ({ symbol, currency, price, fxToBase, commission }))).toEqual([
      // 1 000 shares at 120 p: 1 200 £, 1 392 €; its commission in pounds.
      { symbol: 'VOD.GBP', currency: 'GBX', price: 120, fxToBase: expect.closeTo(0.0116), commission: expect.closeTo(3.48) },
      // A London listing priced in pounds stays in pounds.
      { symbol: 'CSPX.GBP', currency: 'GBP', price: 520, fxToBase: 1.16, commission: expect.closeTo(3.48) },
      { symbol: 'NESN.CHF', currency: 'CHF', price: 80, fxToBase: 1.06, commission: expect.closeTo(5.3) },
    ]);
  });
});
