// Informational only: sum the same net amounts shown in the customer statement.
export function summarizeManualSettlements(sales = []) {
  return sales.reduce((summary, sale) => {
    if (sale.manualSettled === true) {
      summary.count += 1;
      summary.total += Number(sale.netTotal);
    }
    return summary;
  }, { count: 0, total: 0 });
}
